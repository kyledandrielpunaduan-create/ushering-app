/*
 * Crop and zoom for member photos (version 1.10).
 *
 * After a photo is taken or chosen, a full-screen editor opens: the picture
 * sits behind a round frame, the leader drags it into place and zooms with
 * two fingers, the slider or the mouse wheel, and can turn it a quarter turn.
 * "Done" shows the result and asks before it becomes the member's photo
 * ("Save this photo?"). Cancel or Back closes the editor without a change.
 *
 * App.cropPhoto(blob, { name, ask }) → Promise<data URL | null>
 *   ask: 'save' (the photo is saved at once), 'use' (it is saved with the
 *   form) or 'none' (the page asks by itself).
 * The result is a square JPEG of OUT_SIDE pixels.
 *
 * Version 1.53: members crop their own picture with it too, in the Android app and in their web app (the same
 * file, there without window.App: PhotoCrop.cropPhoto). words = the texts in the member's language.
 */
(function () {
    'use strict';

    const host = window.App || (window.PhotoCrop = {});
    const esc = host.esc || ((v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const WORDS = {
        crop: 'Crop photo', help: 'Drag to move. Pinch or use the slider to zoom.', stage: 'Photo. Drag to move it, pinch to zoom.',
        zoom: 'Zoom', zoomOut: 'Zoom out', zoomIn: 'Zoom in', rotate: 'Rotate', cancel: 'Cancel', done: 'Done', again: 'Crop again',
        preview: 'The cropped photo', bad: 'That file is not a picture this phone can open. Choose a JPEG or PNG photo.',
    };

    const OUT_SIDE = 480;
    const QUALITY = 0.82;
    /* The picture is shrunk to this size first so dragging stays smooth on older phones. */
    const WORK_SIDE = 1600;
    const MAX_ZOOM = 5;

    let editor = null;

    function loadImage(blob) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(blob);
            const img = new Image();
            img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
            img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(WORDS.bad)); };
            img.src = url;
        });
    }

    /** The picture on a canvas of at most WORK_SIDE pixels (white behind see-through parts). */
    async function workCanvas(blob) {
        const img = await loadImage(blob);
        const scale = Math.min(1, WORK_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas;
    }

    const ROTATE_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/></svg>';

    function html(o) {
        const who = o.name ? ` of <strong>${esc(o.name)}</strong>` : '';
        let question = `Save this as the profile photo${who}?`;
        let okLabel = 'Save photo';
        const w = Object.assign({}, WORDS, o.words);
        if (o.ask === 'use') {
            question = `Use this as the photo${who}? It is saved when you save the member.`;
            okLabel = 'Use photo';
        }
        if (w.question) question = esc(w.question);
        if (w.save) okLabel = esc(w.save);
        return `
    <div class="photo-crop" role="dialog" aria-modal="true" aria-labelledby="photo-crop-title">
        <div class="photo-crop-step" data-crop-step="edit">
            <div class="photo-crop-head">
                <h2 class="photo-crop-title" id="photo-crop-title">${esc(w.crop)}</h2>
                <p class="photo-crop-help">${esc(w.help)}</p>
            </div>
            <div class="photo-crop-stage" data-crop-stage aria-label="${esc(w.stage)}">
                <div class="photo-crop-frame" aria-hidden="true"></div>
            </div>
            <div class="photo-crop-tools">
                <button type="button" class="button-icon photo-crop-zoom-btn" data-crop-zoom="-1" aria-label="${esc(w.zoomOut)}">−</button>
                <input type="range" class="photo-crop-slider" data-crop-slider min="0" max="1000" value="0" aria-label="${esc(w.zoom)}">
                <button type="button" class="button-icon photo-crop-zoom-btn" data-crop-zoom="1" aria-label="${esc(w.zoomIn)}">+</button>
                <button type="button" class="button-icon photo-crop-rotate" data-crop-rotate aria-label="${esc(w.rotate)}">${ROTATE_ICON}</button>
            </div>
            <div class="photo-crop-actions">
                <button type="button" class="button-secondary" data-crop-cancel>${esc(w.cancel)}</button>
                <button type="button" class="button" data-crop-done>${esc(w.done)}</button>
            </div>
        </div>
        <div class="photo-crop-step" data-crop-step="ask" hidden>
            <div class="photo-crop-head">
                <h2 class="photo-crop-title">${w.title ? esc(w.title) : (o.ask === 'use' ? 'Use this photo?' : 'Save this photo?')}</h2>
            </div>
            <div class="photo-crop-result"><img class="photo-crop-preview" data-crop-preview alt="${esc(w.preview)}"></div>
            <p class="photo-crop-question">${question}</p>
            <div class="photo-crop-actions">
                <button type="button" class="button-secondary" data-crop-back>${esc(w.again)}</button>
                <button type="button" class="button" data-crop-save>${okLabel}</button>
            </div>
        </div>
    </div>`;
    }

    /* ---------------------------------------------------------- geometry */

    /** Picture size on screen at the current turn (a quarter turn swaps width and height). */
    function turned(state) {
        const w = state.source.width;
        const h = state.source.height;
        return state.rotation % 180 === 0 ? { w, h } : { w: h, h: w };
    }

    function minScale(state) {
        const t = turned(state);
        return state.frame / Math.min(t.w, t.h);
    }

    /** Keeps the frame covered by the picture. */
    function clamp(state) {
        const min = minScale(state);
        state.scale = Math.min(Math.max(state.scale, min), min * MAX_ZOOM);
        const t = turned(state);
        const maxX = Math.max(0, (t.w * state.scale - state.frame) / 2);
        const maxY = Math.max(0, (t.h * state.scale - state.frame) / 2);
        state.x = Math.min(Math.max(state.x, -maxX), maxX);
        state.y = Math.min(Math.max(state.y, -maxY), maxY);
    }

    function render(state) {
        clamp(state);
        const c = state.source;
        c.style.transform = `translate(${state.x}px, ${state.y}px) rotate(${state.rotation}deg) scale(${state.scale})`;
        const min = minScale(state);
        /* The slider is logarithmic so each step feels the same. */
        const pos = Math.log(state.scale / min) / Math.log(MAX_ZOOM);
        state.slider.value = String(Math.round(pos * 1000));
    }

    /** Zooms to a new scale keeping the point (px, py) from the stage centre still. */
    function zoomTo(state, scale, px, py) {
        const old = state.scale;
        const min = minScale(state);
        const next = Math.min(Math.max(scale, min), min * MAX_ZOOM);
        const k = next / old;
        state.x = px - (px - state.x) * k;
        state.y = py - (py - state.y) * k;
        state.scale = next;
        render(state);
    }

    /** Lays out the frame for the stage size; keeps the zoom relative to the smallest. */
    function layoutStage(state) {
        const rect = state.stage.getBoundingClientRect();
        const frame = Math.max(80, Math.floor(Math.min(rect.width, rect.height) - 32));
        const relative = state.frame ? state.scale / minScale(state) : 1;
        const ratio = state.frame ? frame / state.frame : 1;
        state.frame = frame;
        state.frameEl.style.width = frame + 'px';
        state.frameEl.style.height = frame + 'px';
        state.scale = minScale(state) * relative;
        state.x *= ratio;
        state.y *= ratio;
        render(state);
    }

    function output(state) {
        const canvas = document.createElement('canvas');
        canvas.width = OUT_SIDE;
        canvas.height = OUT_SIDE;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, OUT_SIDE, OUT_SIDE);
        ctx.imageSmoothingQuality = 'high';
        ctx.translate(OUT_SIDE / 2, OUT_SIDE / 2);
        ctx.scale(OUT_SIDE / state.frame, OUT_SIDE / state.frame);
        ctx.translate(state.x, state.y);
        ctx.rotate(state.rotation * Math.PI / 180);
        ctx.scale(state.scale, state.scale);
        ctx.drawImage(state.source, -state.source.width / 2, -state.source.height / 2);
        return canvas.toDataURL('image/jpeg', QUALITY);
    }

    /* ---------------------------------------------------------- gestures */

    function pointFromCentre(state, clientX, clientY) {
        const rect = state.stage.getBoundingClientRect();
        return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
    }

    function bindGestures(state) {
        const pointers = new Map();
        let pinch = null;

        const startPinch = () => {
            const [a, b] = Array.from(pointers.values());
            const mid = pointFromCentre(state, (a.x + b.x) / 2, (a.y + b.y) / 2);
            pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: state.scale, mid };
        };

        state.stage.addEventListener('pointerdown', (event) => {
            try { state.stage.setPointerCapture(event.pointerId); } catch (_) { /* a pointer the browser no longer tracks */ }
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointers.size === 2) startPinch();
            event.preventDefault();
        });

        state.stage.addEventListener('pointermove', (event) => {
            const prev = pointers.get(event.pointerId);
            if (!prev) return;
            const now = { x: event.clientX, y: event.clientY };
            if (pointers.size === 1) {
                state.x += now.x - prev.x;
                state.y += now.y - prev.y;
                pointers.set(event.pointerId, now);
                render(state);
                return;
            }
            pointers.set(event.pointerId, now);
            if (pointers.size === 2 && pinch) {
                const [a, b] = Array.from(pointers.values());
                const mid = pointFromCentre(state, (a.x + b.x) / 2, (a.y + b.y) / 2);
                /* Follow the fingers: move with the midpoint, zoom around it. */
                state.x += mid.x - pinch.mid.x;
                state.y += mid.y - pinch.mid.y;
                pinch.mid = mid;
                const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
                zoomTo(state, pinch.scale * dist / pinch.dist, mid.x, mid.y);
            }
        });

        const end = (event) => {
            pointers.delete(event.pointerId);
            pinch = null;
            if (pointers.size === 2) startPinch();
        };
        state.stage.addEventListener('pointerup', end);
        state.stage.addEventListener('pointercancel', end);

        state.stage.addEventListener('wheel', (event) => {
            event.preventDefault();
            const p = pointFromCentre(state, event.clientX, event.clientY);
            zoomTo(state, state.scale * Math.exp(-event.deltaY * 0.0015), p.x, p.y);
        }, { passive: false });

        state.slider.addEventListener('input', () => {
            const min = minScale(state);
            zoomTo(state, min * Math.pow(MAX_ZOOM, Number(state.slider.value) / 1000), 0, 0);
        });
    }

    /* ---------------------------------------------------------- open / close */

    function close(result) {
        if (!editor) return false;
        const current = editor;
        editor = null;
        window.removeEventListener('resize', current.onResize);
        document.removeEventListener('keydown', current.onKey, true);
        current.inerted.forEach((el) => el.removeAttribute('inert'));
        document.documentElement.classList.remove('photo-crop-open');
        current.root.remove();
        if (current.opener && current.opener.isConnected) {
            try { current.opener.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        current.resolve(result === undefined ? null : result);
        return true;
    }

    function showStep(state, name) {
        state.root.querySelectorAll('[data-crop-step]').forEach((el) => { el.hidden = el.getAttribute('data-crop-step') !== name; });
        const button = state.root.querySelector(name === 'ask' ? '[data-crop-save]' : '[data-crop-done]');
        if (button) button.focus({ preventScroll: true });
    }

    /**
     * Opens the editor for a picture. Resolves with the cropped JPEG data URL,
     * or null when the leader cancels. Rejects when the file is not a picture.
     */
    async function cropPhoto(blob, options) {
        const o = Object.assign({ name: '', ask: 'save' }, options || {});
        const source = await workCanvas(blob);
        if (editor) close(null);

        return new Promise((resolve) => {
            const wrap = document.createElement('div');
            wrap.className = 'photo-crop-root';
            wrap.innerHTML = html(o);
            const stage = wrap.querySelector('[data-crop-stage]');
            source.className = 'photo-crop-image';
            source.style.width = source.width + 'px';
            source.style.height = source.height + 'px';
            source.style.marginLeft = (-source.width / 2) + 'px';
            source.style.marginTop = (-source.height / 2) + 'px';
            stage.insertBefore(source, stage.firstChild);
            document.body.appendChild(wrap);

            /* Everything behind the editor is out of reach (TalkBack and keyboard). */
            const inerted = [];
            Array.from(document.body.children).forEach((el) => {
                if (el === wrap || el.tagName === 'SCRIPT' || el.hasAttribute('inert') || el.classList.contains('toast-host') || el.classList.contains('lock-screen')) return;
                el.setAttribute('inert', '');
                inerted.push(el);
            });
            document.documentElement.classList.add('photo-crop-open');

            const state = {
                root: wrap,
                stage,
                source,
                frameEl: wrap.querySelector('.photo-crop-frame'),
                slider: wrap.querySelector('[data-crop-slider]'),
                frame: 0,
                scale: 1,
                x: 0,
                y: 0,
                rotation: 0,
                resolve,
                inerted,
                opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
                onResize: null,
                onKey: null,
            };
            state.onResize = () => layoutStage(state);
            state.onKey = (event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    goBack();
                }
            };
            editor = state;
            window.addEventListener('resize', state.onResize);
            document.addEventListener('keydown', state.onKey, true);
            bindGestures(state);
            layoutStage(state);

            wrap.addEventListener('click', (event) => {
                const t = event.target instanceof Element ? event.target : null;
                if (!t) return;
                if (t.closest('[data-crop-cancel]')) {
                    close(null);
                } else if (t.closest('[data-crop-zoom]')) {
                    const dir = Number(t.closest('[data-crop-zoom]').getAttribute('data-crop-zoom'));
                    zoomTo(state, state.scale * (dir > 0 ? 1.25 : 0.8), 0, 0);
                } else if (t.closest('[data-crop-rotate]')) {
                    const relative = state.scale / minScale(state);
                    state.rotation = (state.rotation + 90) % 360;
                    const { x, y } = state;
                    state.x = -y;
                    state.y = x;
                    state.scale = minScale(state) * relative;
                    render(state);
                } else if (t.closest('[data-crop-done]')) {
                    state.result = output(state);
                    if (o.ask === 'none') {
                        close(state.result);
                        return;
                    }
                    wrap.querySelector('[data-crop-preview]').src = state.result;
                    showStep(state, 'ask');
                } else if (t.closest('[data-crop-back]')) {
                    showStep(state, 'edit');
                } else if (t.closest('[data-crop-save]')) {
                    close(state.result);
                }
            });
            showStep(state, 'edit');
        });
    }

    /** Back or Esc: from the question back to cropping, else cancel. */
    function goBack() {
        if (!editor) return false;
        const ask = editor.root.querySelector('[data-crop-step="ask"]');
        if (ask && !ask.hidden) showStep(editor, 'edit');
        else close(null);
        return true;
    }

    Object.assign(host, {
        cropPhoto,
        isPhotoCropOpen: () => !!editor,
        photoCropBack: goBack,
    });
})();
