/*
 * Shared interface pieces for version 1.3: toasts, dialogs, sheets, sharing,
 * theme, dates, status pills and the current-event helpers.
 *
 * Loaded after core.js and before the page scripts. Everything is attached to
 * window.App, and every listener is registered once on document, so nothing
 * here depends on page markup that only exists after a render.
 */
(function () {
    'use strict';

    const App = window.App || (window.App = {});

    /* ------------------------------------------------------------ helpers */

    const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };

    /** htmlspecialchars(), from core when it is there. */
    function esc(value) {
        if (typeof App.esc === 'function') return App.esc(value);
        return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (c) => ENTITIES[c]);
    }

    /** filter_var(FILTER_VALIDATE_INT): core's when it is there, else the same rule here. */
    function toInt(value) {
        if (typeof App.toInt === 'function') return App.toInt(value);
        if (typeof value === 'number') return Number.isInteger(value) ? value : null;
        if (typeof value !== 'string') return null;
        const trimmed = value.trim();
        return /^[+-]?\d+$/.test(trimmed) ? parseInt(trimmed, 10) : null;
    }

    const pad = (n) => String(n).padStart(2, '0');
    const plural = (count, one, many) => (count === 1 ? one : (many || one + 's'));

    function icon(name) {
        return typeof App.icon === 'function' ? App.icon(name) : '';
    }

    /** In-app link to a route with ?event_id= (core's link() when it is there). */
    function eventLink(route, id) {
        if (typeof App.link === 'function') return App.link(route, { event_id: id });
        return href(`${route}?event_id=${id}`);
    }

    /** "#/members/index" from "members/index"; full hrefs pass through. */
    function href(target) {
        const value = String(target || 'index');
        if (/^(#|[a-z][a-z0-9+.-]*:)/i.test(value)) return value;
        return '#/' + value.replace(/^\/+/, '');
    }

    /** Route path of the page on screen, e.g. "availability/index". */
    function currentPath() {
        if (typeof App.currentRoute === 'function') {
            try {
                const route = App.currentRoute();
                if (route && route.path) return route.path;
            } catch (_) { /* fall back to the hash */ }
        }
        return location.hash.replace(/^#\/?/, '').split('?')[0] || 'index';
    }

    function storageGet(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }

    function storageSet(key, value) {
        try {
            if (value === null || value === undefined) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
        } catch (_) { /* private mode: the setting lasts for this visit only */ }
    }

    const dbReady = () => typeof window.DB !== 'undefined' && window.DB && typeof window.DB.one === 'function';

    /** Runs a query, or returns the fallback when the database isn't open (yet). */
    function safely(fn, fallback) {
        if (!dbReady()) return fallback;
        try { return fn(); } catch (error) {
            console.warn(error);
            return fallback;
        }
    }

    function todayIso() {
        if (window.DB && typeof window.DB.today === 'function') return window.DB.today();
        const d = new Date();
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    /* ------------------------------------------------------------- layout */

    const PHONE_QUERY = '(max-width: 720px), (max-height: 500px)';

    /** True on phone layouts (a sideways phone included), as in the CSS breakpoints. */
    function isPhone() {
        return !!(window.matchMedia && window.matchMedia(PHONE_QUERY).matches);
    }

    /* ------------------------------------------------------ native bridge */

    /** The bridge object when this build of the Android app has the method, else null. */
    function bridge(name) {
        const b = window.AndroidBridge;
        return b && typeof b[name] === 'function' ? b : null;
    }

    /* Promises waiting for an answer from native code, by id. */
    const pending = new Map();
    let sequence = 0;

    function waitFor(kind, cleanup) {
        const id = `${kind}-${++sequence}-${Date.now().toString(36)}`;
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        pending.set(id, { resolve, cleanup: cleanup || null });
        return { id, promise };
    }

    function settle(id, value) {
        const key = String(id);
        const entry = pending.get(key);
        if (!entry) return false;
        pending.delete(key);
        if (entry.cleanup) {
            try { entry.cleanup(); } catch (_) { /* ignore */ }
        }
        entry.resolve(value);
        return true;
    }

    function toBase64(bytes) {
        if (typeof bytes === 'string') return bytes;
        const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        if (window.DB && typeof window.DB.bytesToBase64 === 'function') return window.DB.bytesToBase64(data);
        let binary = '';
        for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
        return btoa(binary);
    }

    function toBytes(data) {
        if (data instanceof Uint8Array) return data;
        if (data instanceof ArrayBuffer) return new Uint8Array(data);
        if (typeof data === 'string') {
            if (window.DB && typeof window.DB.base64ToBytes === 'function') return window.DB.base64ToBytes(data);
            const binary = atob(data);
            const out = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
            return out;
        }
        return new Uint8Array(0);
    }

    /* -------------------------------------------------------------- toast */

    const TOAST_KINDS = ['success', 'error', 'info'];
    const TOAST_ICONS = { success: 'check', error: 'alert', info: 'info' };
    const TOAST_MIN_VISIBLE = 2000;
    const TOAST_ERROR_MIN_VISIBLE = 4000;
    /* An error the person has started fixing (typing in the form) goes once seen this long. */
    const TOAST_ERROR_SEEN = 1500;
    /* A plain message that waited this long in the queue is old news and is skipped. */
    const TOAST_STALE = 10000;

    let toastHost = null;
    let currentToast = null;
    const toastQueue = [];
    /* The short pause between one toast leaving and the next one showing. */
    let nextToastTimer = null;

    function getToastHost() {
        if (toastHost && toastHost.isConnected) return toastHost;
        toastHost = document.createElement('div');
        toastHost.className = 'toast-host';
        document.body.appendChild(toastHost);
        return toastHost;
    }

    /**
     * Snackbar at the bottom of the screen, above the bottom tabs. One shows at
     * a time; the rest wait in a queue. Success and info hide by themselves
     * (5 s, or 8 s with an action); errors stay until dismissed or replaced.
     * App.toast(message, {kind, action: {label, onClick}, duration}) → handle
     * with dismiss().
     */
    function toast(message, options) {
        let opts = options;
        let text = message;
        if (message && typeof message === 'object') {
            opts = message;
            text = message.message;
        }
        if (typeof opts === 'string') opts = { kind: opts };
        opts = opts || {};
        const kind = TOAST_KINDS.includes(opts.kind) ? opts.kind : 'info';
        const action = opts.action && opts.action.label ? opts.action : null;
        let duration = opts.duration;
        if (duration === undefined || duration === null) duration = kind === 'error' ? 0 : (action ? 8000 : 5000);
        if (!Number.isFinite(duration) || duration < 0) duration = 0;
        const spec = { message: String(text === null || text === undefined ? '' : text), kind, action, duration, element: null, dismissed: false, route: location.hash, createdAt: Date.now() };
        const handle = {
            dismiss: () => dismissToast(spec),
            get element() { return spec.element; },
        };
        spec.handle = handle;

        /* A sheet whose form was just submitted closes with the result. */
        if (sheetSubmitPending && sheet) {
            sheetSubmitPending = false;
            closeSheet();
        }

        /* The same message twice in a row (a double tap) shows once. */
        if (currentToast && !currentToast.dismissed && currentToast.message === spec.message && currentToast.kind === kind && !toastQueue.length) {
            restartToastTimer(currentToast);
            return currentToast.handle;
        }
        const last = toastQueue[toastQueue.length - 1];
        if (last && last.message === spec.message && last.kind === kind) return last.handle;

        toastQueue.push(spec);
        if (toastQueue.length > 5) toastQueue.splice(0, toastQueue.length - 5);
        if (currentToast) shortenCurrentToast();
        else if (!nextToastTimer) showNextToast();
        return handle;
    }

    function queueNextToast(delay) {
        clearTimeout(nextToastTimer);
        nextToastTimer = setTimeout(showNextToast, delay);
    }

    function showNextToast() {
        clearTimeout(nextToastTimer);
        nextToastTimer = null;
        /* Only ever one on screen. */
        if (currentToast) return;
        let spec = toastQueue.shift();
        while (spec && isStale(spec)) {
            spec.dismissed = true;
            spec = toastQueue.shift();
        }
        if (!spec) {
            document.documentElement.classList.remove('toast-visible', 'toast-persistent');
            document.documentElement.style.removeProperty('--toast-h');
            return;
        }
        currentToast = spec;
        const el = document.createElement('div');
        el.className = `toast toast-${spec.kind}`;
        el.setAttribute('role', spec.kind === 'error' ? 'alert' : 'status');
        el.setAttribute('aria-atomic', 'true');
        const persistent = spec.duration === 0;
        el.innerHTML = `<span class="toast-icon" aria-hidden="true">${icon(TOAST_ICONS[spec.kind])}</span>`
            + `<p class="toast-message">${esc(spec.message)}</p>`
            + (spec.action ? `<button type="button" class="toast-action">${esc(spec.action.label)}</button>` : '')
            + (persistent ? `<button type="button" class="toast-close" aria-label="Dismiss">${icon('x')}</button>` : '');
        spec.element = el;
        spec.shownAt = Date.now();
        getToastHost().appendChild(el);
        document.documentElement.classList.add('toast-visible');
        /* A toast that stays leaves room below the page, so nothing is stuck under it. */
        document.documentElement.classList.toggle('toast-persistent', persistent);
        document.documentElement.style.setProperty('--toast-h', el.offsetHeight + 'px');
        placeToastHost();

        el.addEventListener('click', (event) => {
            const button = event.target instanceof Element ? event.target.closest('button') : null;
            if (!button) return;
            if (button.classList.contains('toast-action')) {
                dismissToast(spec);
                try {
                    const result = spec.action.onClick && spec.action.onClick();
                    if (result && typeof result.catch === 'function') result.catch((error) => console.error(error));
                } catch (error) {
                    console.error(error);
                }
            } else if (button.classList.contains('toast-close')) {
                dismissToast(spec);
            }
        });
        /*
         * Keyboard focus in the toast holds it until focus leaves. (No hover
         * pause: phones have no hover, and a toast held by a resting mouse
         * would keep covering the page.)
         */
        el.addEventListener('focusin', () => holdToast(spec));
        el.addEventListener('focusout', () => setTimeout(() => {
            if (!el.contains(document.activeElement)) releaseToast(spec);
        }, 0));
        el.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                dismissToast(spec);
            }
        });

        restartToastTimer(spec);
        if (toastQueue.length) shortenCurrentToast();
    }

    /* spec.remaining is the time left before the toast hides (Infinity = until dismissed). */
    function scheduleToast(spec) {
        clearTimeout(spec.timer);
        spec.timer = null;
        if (spec.held || spec.dismissed || !Number.isFinite(spec.remaining)) return;
        spec.timerStart = Date.now();
        spec.timer = setTimeout(() => dismissToast(spec), spec.remaining);
    }

    function timeLeft(spec) {
        return spec.timer ? Math.max(0, spec.remaining - (Date.now() - spec.timerStart)) : spec.remaining;
    }

    function restartToastTimer(spec) {
        spec.remaining = spec.duration > 0 ? spec.duration : Infinity;
        scheduleToast(spec);
    }

    function holdToast(spec) {
        if (spec.held) return;
        spec.remaining = timeLeft(spec);
        spec.held = true;
        scheduleToast(spec);
    }

    function releaseToast(spec) {
        if (!spec.held) return;
        spec.held = false;
        if (Number.isFinite(spec.remaining)) spec.remaining = Math.max(spec.remaining, 1500);
        scheduleToast(spec);
    }

    /* Something is waiting: let the current toast go once it has been seen. */
    function shortenCurrentToast() {
        const spec = currentToast;
        if (!spec || spec.dismissed) return;
        const minimum = spec.kind === 'error' ? TOAST_ERROR_MIN_VISIBLE : TOAST_MIN_VISIBLE;
        const left = Math.max(0, spec.shownAt + minimum - Date.now());
        if (timeLeft(spec) > left) {
            spec.remaining = left;
            scheduleToast(spec);
        }
    }

    /* The person is editing the form an error was about: let the error go once it has been seen. */
    function relaxErrorToast() {
        const spec = currentToast;
        if (!spec || spec.dismissed || spec.kind !== 'error' || spec.action || spec.held) return;
        const left = Math.max(0, spec.shownAt + TOAST_ERROR_SEEN - Date.now());
        if (timeLeft(spec) > left) {
            spec.remaining = left;
            scheduleToast(spec);
        }
    }

    /* A message that hides by itself and has no action (no Undo): fine to skip once it's old news. */
    function isPlain(spec) {
        return spec.kind !== 'error' && !spec.action && spec.duration > 0;
    }

    function isStale(spec) {
        return isPlain(spec) && Date.now() - spec.createdAt > TOAST_STALE;
    }

    /*
     * Leaving a page: its errors go (on screen or waiting), and so do plain
     * messages still waiting for their turn, so the next page doesn't show
     * news about the last one. A message with Undo keeps its place.
     */
    function dropStaleToasts() {
        const here = location.hash;
        toastQueue.slice().forEach((spec) => {
            if (spec.route !== here && (spec.kind === 'error' || isPlain(spec))) dismissToast(spec);
        });
        if (currentToast && currentToast.kind === 'error' && currentToast.route !== here) dismissToast(currentToast);
    }

    function dismissToast(spec) {
        if (!spec || spec.dismissed) return;
        spec.dismissed = true;
        clearTimeout(spec.timer);
        const index = toastQueue.indexOf(spec);
        if (index !== -1) {
            toastQueue.splice(index, 1);
            return;
        }
        const wasCurrent = currentToast === spec;
        const el = spec.element;
        const hadFocus = el && el.contains(document.activeElement);
        if (wasCurrent) currentToast = null;
        if (el && el.isConnected) {
            if (reducedMotion()) {
                el.remove();
            } else {
                el.classList.add('is-leaving');
                setTimeout(() => el.remove(), 180);
            }
        }
        if (hadFocus) {
            const main = document.querySelector('#main-content h1[tabindex], #main-content[tabindex]');
            if (main) main.focus({ preventScroll: true });
        }
        if (wasCurrent) queueNextToast(toastQueue.length ? 200 : 0);
    }

    /*
     * A toast never covers an open sheet's rows: it moves just above a bottom
     * sheet (or a centred panel that reaches down to it), or to the top of the
     * screen when the sheet leaves no room above it. Without a sheet the CSS
     * position applies.
     */
    function placeToastHost() {
        const host = toastHost;
        if (!host || !host.isConnected) return;
        host.style.removeProperty('top');
        host.style.removeProperty('bottom');
        const el = currentToast && currentToast.element;
        if (!sheet || !el || !el.isConnected) return;
        const viewH = sheet.root.clientHeight || window.innerHeight;
        /* offsetTop ignores the sheet's slide-in transform: this is where it ends up. */
        const panelTop = sheet.panel.offsetTop;
        const panelBottom = panelTop + sheet.panel.offsetHeight;
        const toastH = el.offsetHeight || 56;
        const toastTop = host.getBoundingClientRect().bottom - toastH;
        if (toastTop >= panelBottom + 8) return;
        if (panelTop >= toastH + 16) {
            host.style.bottom = `${Math.round(viewH - panelTop + 8)}px`;
        } else {
            host.style.top = 'calc(env(safe-area-inset-top, 0px) + 8px)';
            host.style.bottom = 'auto';
        }
    }

    window.addEventListener('resize', () => placeToastHost());

    /** Hides the toast on screen (the next queued one follows). */
    function hideToast() {
        if (currentToast) dismissToast(currentToast);
    }

    /** Drops every queued toast and hides the current one. */
    function clearToasts() {
        toastQueue.splice(0).forEach((spec) => { spec.dismissed = true; });
        hideToast();
    }

    /* ------------------------------------------------------------ dialogs */

    function dialogOptions(options, defaults) {
        const o = typeof options === 'string' ? { message: options } : Object.assign({}, options || {});
        return {
            title: o.title || 'Ushering Ministry',
            message: o.message === undefined || o.message === null ? '' : String(o.message),
            ok: o.ok || defaults.ok,
            cancel: o.cancel || defaults.cancel,
            danger: !!o.danger,
        };
    }

    /*
     * The browser's confirm()/alert() have no title line, so a real title
     * ("Discard changes?") goes above the message instead of being lost.
     */
    function browserDialogText(o) {
        if (o.title && o.title !== 'Ushering Ministry' && o.message) return `${o.title}\n\n${o.message}`;
        return o.message || o.title;
    }

    /**
     * Asks a yes/no question with buttons that name the action: the app's own dialog (confirm-core.js, 1.57), else a
     * native Android one, else the browser's confirm().
     * App.confirm({title, message, ok, cancel, danger}) → Promise<boolean>
     */
    function confirm(options) {
        const o = dialogOptions(options, { ok: 'OK', cancel: 'Cancel' });
        if (window.ConfirmBox && window.ConfirmBox.works) return window.ConfirmBox.ask(o);
        const b = bridge('showDialog');
        if (b) {
            const { id, promise } = waitFor('dialog');
            try {
                b.showDialog(id, JSON.stringify(o));
                return promise.then((which) => which === 'ok');
            } catch (error) {
                console.error(error);
                settle(id, 'cancel');
            }
        }
        return Promise.resolve(window.confirm(browserDialogText(o)));
    }

    /** A message with one button. App.alert({title, message, ok}) → Promise. */
    function alert(options) {
        const o = dialogOptions(options, { ok: 'OK', cancel: '' });
        if (window.ConfirmBox && window.ConfirmBox.works) return window.ConfirmBox.tell(o).then(() => undefined);
        const b = bridge('showDialog');
        if (b) {
            const { id, promise } = waitFor('dialog');
            try {
                /* An empty cancel means no cancel button. */
                b.showDialog(id, JSON.stringify({ title: o.title, message: o.message, ok: o.ok, cancel: '', danger: o.danger, alert: true }));
                return promise.then(() => undefined);
            } catch (error) {
                console.error(error);
                settle(id, 'ok');
            }
        }
        window.alert(browserDialogText(o));
        return Promise.resolve();
    }

    /** Native answer to showDialog: which is "ok" or "cancel". */
    function dialogResult(id, which) {
        settle(id, which === 'ok' ? 'ok' : 'cancel');
    }

    /* ------------------------------------------------------------- sheets */

    const FOCUSABLE = 'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"])';

    let sheet = null;
    let sheetSubmitPending = false;
    let sheetSubmitTimer = null;

    function focusables(container) {
        return Array.from(container.querySelectorAll(FOCUSABLE))
            .filter((el) => !el.closest('[hidden], [inert]') && el.getClientRects().length > 0);
    }

    /**
     * Opens a bottom sheet (phones) or a centred panel (wide screens) with a
     * backdrop. Focus stays inside; Esc, Back, the backdrop and any
     * [data-sheet-close] close it. Returns the sheet element (role=dialog).
     * App.openSheet({title, html, id, label, className, onClose})
     */
    function openSheet(options) {
        const o = options || {};
        let opener = document.activeElement;
        if (sheet) {
            opener = sheet.opener;
            closeSheet({ restoreFocus: false, immediate: true });
        }
        /* A render that is still being reported must not close the new sheet. */
        flushAppObserver();

        const title = o.title ? String(o.title) : '';
        const titleId = `sheet-title-${++sequence}`;
        const root = document.createElement('div');
        root.className = 'sheet-root';
        root.innerHTML = `<div class="sheet-backdrop" data-sheet-close></div>`
            + `<div class="sheet${o.className ? ' ' + esc(o.className) : ''}" role="dialog" aria-modal="true" tabindex="-1" `
            + (title ? `aria-labelledby="${titleId}"` : `aria-label="${esc(o.label || 'Options')}"`) + '>'
            + `<div class="sheet-grab"><span class="sheet-handle" aria-hidden="true"></span>`
            + `<div class="sheet-header"><h2 class="sheet-title" id="${titleId}">${esc(title)}</h2>`
            + `<button type="button" class="sheet-close button-icon" data-sheet-close aria-label="Close">${icon('x')}</button></div></div>`
            + `<div class="sheet-body"></div></div>`;
        const panel = root.querySelector('.sheet');
        if (o.id) panel.id = String(o.id);
        const body = panel.querySelector('.sheet-body');
        if (o.html instanceof Node) body.appendChild(o.html);
        else body.innerHTML = o.html === undefined || o.html === null ? '' : String(o.html);
        document.body.appendChild(root);

        /* Everything behind the sheet is out of reach (TalkBack and keyboard). */
        const inerted = [];
        Array.from(document.body.children).forEach((el) => {
            if (el === root || el === toastHost || el.tagName === 'SCRIPT' || el.hasAttribute('inert')) return;
            el.setAttribute('inert', '');
            inerted.push(el);
        });
        document.documentElement.classList.add('sheet-open');

        sheet = { root, panel, opener: opener instanceof HTMLElement ? opener : null, onClose: o.onClose, inerted, resizer: null };
        /* A toast on screen moves clear of the sheet, and follows it when its content changes size. */
        if (typeof ResizeObserver === 'function') {
            sheet.resizer = new ResizeObserver(() => placeToastHost());
            sheet.resizer.observe(panel);
        }
        placeToastHost();
        const target = panel.querySelector('[data-autofocus], [autofocus]') || panel;
        try { target.focus({ preventScroll: target === panel }); } catch (_) { target.focus(); }
        return panel;
    }

    /** Closes the open sheet; true when one was open. */
    function closeSheet(options) {
        if (!sheet) return false;
        const o = options || {};
        const current = sheet;
        sheet = null;
        sheetSubmitPending = false;
        if (current.resizer) current.resizer.disconnect();
        placeToastHost();
        current.inerted.forEach((el) => el.removeAttribute('inert'));
        document.documentElement.classList.remove('sheet-open');

        const root = current.root;
        const remove = () => { if (root.isConnected) root.remove(); };
        if (o.immediate || reducedMotion()) {
            remove();
        } else {
            root.classList.add('is-closing');
            root.addEventListener('animationend', (event) => {
                if (event.target === current.panel) remove();
            });
            setTimeout(remove, 320);
        }
        if (o.restoreFocus !== false && current.opener && current.opener.isConnected && !current.opener.closest('[inert]')) {
            try { current.opener.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        if (typeof current.onClose === 'function') {
            try { current.onClose(); } catch (error) { console.error(error); }
        }
        return true;
    }

    const isSheetOpen = () => !!sheet;

    /* Drag the handle down to dismiss a bottom sheet. */
    function startSheetDrag(event) {
        if (!sheet || !isPhone()) return;
        const grab = event.target instanceof Element ? event.target.closest('.sheet-grab') : null;
        if (!grab || !sheet.panel.contains(grab) || event.target.closest('button, a, input, select, textarea')) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const panel = sheet.panel;
        const startY = event.clientY;
        const startTime = Date.now();
        let dy = 0;
        panel.classList.add('is-dragging');
        const move = (ev) => {
            dy = Math.max(0, ev.clientY - startY);
            panel.style.transform = `translateY(${dy}px)`;
        };
        const end = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', end);
            window.removeEventListener('pointercancel', end);
            panel.classList.remove('is-dragging');
            const speed = dy / Math.max(1, Date.now() - startTime);
            if (dy > 96 || (dy > 24 && speed > 0.6)) {
                panel.style.setProperty('--sheet-drag', dy + 'px');
                closeSheet();
            } else {
                panel.style.transform = '';
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
    }

    /* ------------------------------------------------------------- sharing */

    function legacyCopy(text) {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;';
        const active = document.activeElement;
        document.body.appendChild(area);
        let ok = false;
        try {
            area.select();
            ok = document.execCommand('copy');
        } catch (_) {
            ok = false;
        }
        area.remove();
        if (active && typeof active.focus === 'function') {
            try { active.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        return ok;
    }

    /**
     * Copies text to the clipboard and says so. App.copy(text, {label, toast})
     * → Promise<boolean>; toast: false for no message, or a message string.
     */
    async function copy(text, options) {
        const o = typeof options === 'string' ? { toast: options } : (options || {});
        const value = String(text === null || text === undefined ? '' : text);
        let ok = false;
        const b = bridge('copyText');
        if (b) {
            try { ok = !!b.copyText(o.label || 'Ushering Ministry', value); } catch (error) { console.error(error); }
        }
        if (!ok && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                /* Some browsers wait on a permission prompt; don't hang on it. */
                ok = await Promise.race([
                    navigator.clipboard.writeText(value).then(() => true, () => false),
                    new Promise((resolve) => setTimeout(() => resolve(false), 1500)),
                ]);
            } catch (_) {
                ok = false;
            }
        }
        if (!ok) ok = legacyCopy(value);
        if (o.toast !== false) {
            if (ok) toast(typeof o.toast === 'string' ? o.toast : 'Copied', { kind: 'success' });
            else toast("The text couldn't be copied on this device.", { kind: 'error' });
        }
        return ok;
    }

    /**
     * Shares text to Messenger, SMS or any app.
     * App.share({title, text}) → Promise<'shown'|'chosen'|'copied'|'cancelled'|'unavailable'>:
     * 'shown' = the Android chooser opened, 'chosen' = the browser share
     * finished, 'copied' = no share sheet here, so the text was copied.
     */
    async function share(options) {
        const o = typeof options === 'string' ? { text: options } : (options || {});
        const title = o.title ? String(o.title) : '';
        const text = o.text === undefined || o.text === null ? '' : String(o.text);
        const b = bridge('shareText');
        if (b) {
            try {
                if (b.shareText(title, text)) return 'shown';
            } catch (error) {
                console.error(error);
            }
        } else if (typeof navigator.share === 'function') {
            try {
                await navigator.share(title ? { title, text } : { text });
                return 'chosen';
            } catch (error) {
                if (error && error.name === 'AbortError') return 'cancelled';
            }
        }
        const copied = await copy(text, { toast: 'Copied. You can paste it into a message.' });
        return copied ? 'copied' : 'unavailable';
    }

    /**
     * Shares a file (a backup, a schedule) through the Android chooser.
     * App.shareFile(bytes, fileName, mime) → Promise<'chosen'|'shown'|'unavailable'>:
     * 'chosen' once the person picked an app, 'shown' when they came back
     * without choosing, 'unavailable' when sharing files isn't possible here.
     */
    async function shareFile(bytes, fileName, mime) {
        const type = mime || 'application/octet-stream';
        const name = String(fileName || 'file');
        const b = bridge('shareFile');
        if (b) {
            /* Native answers "chosen" when an app is picked; coming back without one means "shown". */
            let left = false;
            let backTimer = null;
            let giveUp = null;
            const onLeave = () => { left = true; };
            const onBack = () => {
                if (!left || document.visibilityState === 'hidden') return;
                clearTimeout(backTimer);
                /* The "chosen" callback can arrive just after the app is back. */
                backTimer = setTimeout(() => settle(id, 'shown'), 800);
            };
            const onVisibility = () => (document.visibilityState === 'hidden' ? onLeave() : onBack());
            const { id, promise } = waitFor('share', () => {
                clearTimeout(backTimer);
                clearTimeout(giveUp);
                window.removeEventListener('blur', onLeave);
                window.removeEventListener('focus', onBack);
                document.removeEventListener('visibilitychange', onVisibility);
            });
            window.addEventListener('blur', onLeave);
            window.addEventListener('focus', onBack);
            document.addEventListener('visibilitychange', onVisibility);
            giveUp = setTimeout(() => settle(id, 'shown'), 60000);
            let shown = false;
            try {
                shown = !!b.shareFile(id, toBase64(bytes), name, type);
            } catch (error) {
                console.error(error);
            }
            if (!shown) {
                settle(id, 'unavailable');
                return 'unavailable';
            }
            return promise;
        }
        if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && typeof File === 'function') {
            try {
                const file = new File([toBytes(bytes)], name, { type });
                if (navigator.canShare({ files: [file] })) {
                    try {
                        await navigator.share({ files: [file], title: name });
                        return 'chosen';
                    } catch (error) {
                        return error && error.name === 'AbortError' ? 'shown' : 'unavailable';
                    }
                }
            } catch (_) { /* fall through */ }
        }
        return 'unavailable';
    }

    /** Native: the person picked an app in the share chooser. */
    function shareResult(id, status) {
        settle(id, status ? String(status) : 'chosen');
    }

    /**
     * Native: the file from AndroidBridge.exportFile was saved (true) or not;
     * detail is saved, cancelled, failed or unavailable. Pages can listen for
     * the 'ushering-export-result' event ({detail: {ok, detail}}) or replace
     * this handler; a listener that calls preventDefault() shows its own message.
     */
    function exportResult(ok, detail) {
        const saved = ok === true || ok === 'true';
        const why = detail ? String(detail) : '';
        let handled = false;
        try {
            const event = new CustomEvent('ushering-export-result', { detail: { ok: saved, detail: why }, cancelable: true });
            handled = !window.dispatchEvent(event);
        } catch (_) { /* old WebView without CustomEvent */ }
        if (handled) return;
        if (saved) toast('File saved.', { kind: 'success' });
        /* The person closed the Save screen themselves: nothing to say. */
        else if (why === 'cancelled') return;
        else if (why === 'unavailable') toast('No app on this phone can save files.', { kind: 'error' });
        else toast("The file wasn't saved.", { kind: 'error' });
    }

    function normalizeNumbers(numbers) {
        const list = Array.isArray(numbers) ? numbers : (numbers ? [numbers] : []);
        const out = [];
        list.forEach((n) => {
            const raw = String(n === null || n === undefined ? '' : n).trim();
            const digits = raw.replace(/[^\d]/g, '');
            if (!digits) return;
            const value = (raw.startsWith('+') ? '+' : '') + digits;
            if (!out.includes(value)) out.push(value);
        });
        return out;
    }

    /**
     * Opens the SMS app to one or more numbers with the text filled in.
     * App.composeSms(numbers[], body) → boolean (false when no SMS app).
     */
    function composeSms(numbers, body) {
        const list = normalizeNumbers(numbers);
        const text = body === null || body === undefined ? '' : String(body);
        const b = bridge('composeSms');
        if (b) {
            let ok = false;
            try { ok = !!b.composeSms(JSON.stringify(list), text); } catch (error) { console.error(error); }
            if (!ok) toast('No messaging app was found on this phone.', { kind: 'error' });
            return ok;
        }
        const link = 'sms:' + list.join(',') + (text ? '?body=' + encodeURIComponent(text) : '');
        /* Tests collect the request instead of leaving the page. */
        if (Array.isArray(window.__testSms)) {
            window.__testSms.push({ numbers: list, body: text, href: link });
            return true;
        }
        try {
            window.location.href = link;
            return true;
        } catch (_) {
            return false;
        }
    }

    const HAPTIC_KINDS = ['tap', 'confirm', 'reject', 'long'];

    /** A small vibration: 'tap', 'confirm', 'reject' or 'long'. No-op in a browser. */
    function haptic(kind) {
        const b = bridge('haptic');
        if (!b) return;
        try { b.haptic(HAPTIC_KINDS.includes(kind) ? kind : 'tap'); } catch (_) { /* ignore */ }
    }

    /* ------------------------------------------------------ device unlock */

    /** True when the phone has a PIN, pattern or password (needed for the app lock). */
    function deviceUnlockAvailable() {
        const b = bridge('deviceUnlockAvailable');
        if (b) {
            try { return !!b.deviceUnlockAvailable(); } catch (_) { return false; }
        }
        return window.__testDeviceUnlock === 'ok' || window.__testDeviceUnlock === 'fail';
    }

    /**
     * Asks for the phone's own screen lock (fingerprint, face, PIN...).
     * App.deviceUnlock({title, subtitle}) → Promise<{ok, detail}>
     */
    function deviceUnlock(options) {
        const o = options || {};
        const title = o.title || 'Unlock Ushering Ministry';
        const subtitle = o.subtitle || "Use your phone's screen lock to continue.";
        const b = bridge('requestDeviceUnlock');
        if (b) {
            const { id, promise } = waitFor('unlock');
            try {
                b.requestDeviceUnlock(id, title, subtitle);
            } catch (error) {
                console.error(error);
                settle(id, { ok: false, detail: 'error' });
            }
            return promise;
        }
        if (window.__testDeviceUnlock === 'ok') return Promise.resolve({ ok: true, detail: 'ok' });
        if (window.__testDeviceUnlock === 'fail') return Promise.resolve({ ok: false, detail: 'failed' });
        return Promise.resolve({ ok: false, detail: 'unavailable' });
    }

    /** Native answer to requestDeviceUnlock. */
    function deviceUnlockResult(id, ok, detail) {
        settle(id, { ok: ok === true || ok === 'true', detail: detail === null || detail === undefined ? '' : String(detail) });
    }

    /* -------------------------------------------- show my password (1.44) */

    /** True when this phone can keep a password behind its fingerprint or screen lock (the Android app only). */
    const passwordKeepable = () => !!bridge('revealPassword');

    /** True when this account's password is saved and can be shown. */
    function passwordSaved(userId) {
        const b = bridge('passwordSaved');
        try { return !!b && !!b.passwordSaved(String(userId)); } catch (_) { return false; }
    }

    function savePassword(userId, password) {
        const b = bridge('savePassword');
        try { return !!b && !!b.savePassword(String(userId), password); } catch (_) { return false; }
    }

    function forgetPassword(userId) {
        const b = bridge('forgetPassword');
        try { if (b) b.forgetPassword(String(userId)); } catch (error) { console.error(error); }
    }

    /* Remembers "Turn off" per account, so the next sign-in doesn't save the password again. */
    const passwordOffKey = (userId) => `ushering-password-off-${userId}`;

    function passwordKeepOff(userId) {
        try { return localStorage.getItem(passwordOffKey(userId)) === '1'; } catch (_) { return false; }
    }

    function setPasswordKeepOff(userId, off) {
        try {
            if (off) localStorage.setItem(passwordOffKey(userId), '1');
            else localStorage.removeItem(passwordOffKey(userId));
        } catch (error) { console.error(error); }
    }

    /** 1.45: every password that just signed in, or was just set, is kept by itself unless the leader turned it off. */
    function keepUsedPassword(userId, password) {
        if (!passwordKeepOff(userId)) savePassword(userId, password);
    }

    /** Fingerprint or screen lock, then → Promise<{ok, detail, password}>. */
    function revealPassword(userId) {
        const b = bridge('revealPassword');
        if (!b) return Promise.resolve({ ok: false, detail: 'unavailable', password: '' });
        const { id, promise } = waitFor('password');
        try {
            b.revealPassword(id, String(userId), 'Show my password', "Confirm it's you with your fingerprint or screen lock");
        } catch (error) {
            console.error(error);
            settle(id, { ok: false, detail: 'error', password: '' });
        }
        return promise;
    }

    /** Native answer to revealPassword. */
    function passwordResult(id, ok, detail, password) {
        settle(id, { ok: ok === true, detail: String(detail || ''), password: ok === true ? String(password) : '' });
    }

    /** The password is off the screen: screenshots are allowed again. */
    function passwordHidden() {
        const b = bridge('passwordHidden');
        try { if (b) b.passwordHidden(); } catch (_) { /* ignore */ }
    }

    /* ------------------------------------------------------ notifications */

    const NOTIFY_STATES = ['granted', 'denied', 'blocked'];

    /** 'granted', 'denied' (can still ask) or 'blocked' (only Settings can change it). */
    function notificationStatusNow() {
        const b = bridge('notificationStatus');
        if (b) {
            try {
                const status = String(b.notificationStatus());
                return NOTIFY_STATES.includes(status) ? status : 'denied';
            } catch (_) {
                return 'blocked';
            }
        }
        if (typeof window.__testNotifications === 'string') return window.__testNotifications;
        if (typeof Notification === 'undefined') return 'blocked';
        if (Notification.permission === 'granted') return 'granted';
        return Notification.permission === 'denied' ? 'blocked' : 'denied';
    }

    /** App.notificationStatus() → Promise<'granted'|'denied'|'blocked'> */
    function notificationStatus() {
        return Promise.resolve(notificationStatusNow());
    }

    /** Asks Android for permission to show reminders. → Promise<status> */
    function requestNotifications() {
        const b = bridge('requestNotificationPermission');
        if (b) {
            const { id, promise } = waitFor('notify');
            try {
                b.requestNotificationPermission(id);
            } catch (error) {
                console.error(error);
                settle(id, notificationStatusNow());
            }
            return promise;
        }
        if (typeof window.__testNotifications === 'string') {
            if (typeof window.__testNotificationsAnswer === 'string') window.__testNotifications = window.__testNotificationsAnswer;
            return Promise.resolve(window.__testNotifications);
        }
        if (typeof Notification === 'undefined' || typeof Notification.requestPermission !== 'function') {
            return Promise.resolve(notificationStatusNow());
        }
        return new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                resolve(notificationStatusNow());
            };
            try {
                const result = Notification.requestPermission();
                if (result && typeof result.then === 'function') result.then(finish, finish);
                else finish();
            } catch (_) {
                finish();
            }
            setTimeout(finish, 15000);
        });
    }

    /** Native answer to requestNotificationPermission. */
    function permissionResult(id, status) {
        const value = String(status);
        settle(id, NOTIFY_STATES.includes(value) ? value : notificationStatusNow());
    }

    /* -------------------------------------------------------------- theme */

    const THEME_KEY = 'ushering-theme';
    const THEME_PREFS = ['system', 'light', 'dark'];

    /** 'system' (default), 'light' or 'dark'. */
    function themePref() {
        return window.themeChoice.get(); // index.html: it is needed before the first paint
    }

    function systemIsDark() {
        const b = bridge('isNightMode');
        if (b) {
            try { return !!b.isNightMode(); } catch (_) { /* fall back to the media query */ }
        }
        try {
            return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
        } catch (_) {
            return false;
        }
    }

    /* The resolved surface colour, as rgb() so <meta name="theme-color"> accepts it. */
    function surfaceColour(dark) {
        const probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;background-color:var(--color-surface);';
        (document.body || document.documentElement).appendChild(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        if (!colour || colour === 'transparent' || colour === 'rgba(0, 0, 0, 0)') return dark ? '#1c1b1f' : '#ffffff';
        return colour;
    }

    /**
     * Applies the theme: <html data-theme="light|dark">, the theme-color meta
     * and the Android status and navigation bars. Returns 'light' or 'dark'.
     */
    function applyTheme(systemDark) {
        const pref = themePref();
        const dark = pref === 'dark' || (pref === 'system' && (typeof systemDark === 'boolean' ? systemDark : systemIsDark()));
        const theme = dark ? 'dark' : 'light';
        const root = document.documentElement;
        const changed = root.getAttribute('data-theme') !== theme;
        root.setAttribute('data-theme', theme);
        window.paintScheme(dark);
        let meta = document.querySelector('meta[name="theme-color"]');
        if (!meta) {
            meta = document.createElement('meta');
            meta.setAttribute('name', 'theme-color');
            document.head.appendChild(meta);
        }
        meta.setAttribute('content', surfaceColour(dark));
        const b = bridge('setAppTheme');
        if (b) {
            try { b.setAppTheme(theme); } catch (error) { console.error(error); }
        }
        if (changed) {
            try { window.dispatchEvent(new CustomEvent('ushering-theme-change', { detail: { theme, pref } })); } catch (_) { /* ignore */ }
        }
        return theme;
    }

    /** Saves the theme setting ('system', 'light' or 'dark') and applies it. */
    function setThemePref(pref) {
        const value = THEME_PREFS.includes(pref) ? pref : 'system';
        window.themeChoice.set(value);
        return applyTheme();
    }

    /** Native: the phone's dark mode was switched on or off. */
    function systemThemeChanged(isDark) {
        const dark = isDark === true || isDark === 'true';
        return themePref() === 'system' ? applyTheme(dark) : applyTheme();
    }

    /* -------------------------------------------------------------- dates */

    const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

    /** {date, hasDate, hasTime} from 'YYYY-MM-DD', 'YYYY-MM-DD HH:MM:SS', 'HH:MM[:SS]' or a Date. */
    function parseDateValue(value) {
        if (value instanceof Date) return isNaN(value) ? null : { date: value, hasDate: true, hasTime: true };
        if (typeof value === 'number' && Number.isFinite(value)) return { date: new Date(value), hasDate: true, hasTime: true };
        const text = String(value).trim();
        let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(text);
        if (m) {
            const date = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
            if (date.getMonth() !== +m[2] - 1 || date.getDate() !== +m[3]) return null;
            return { date, hasDate: true, hasTime: m[4] !== undefined };
        }
        m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
        if (m && +m[1] < 24 && +m[2] < 60) {
            const date = new Date();
            date.setHours(+m[1], +m[2], +(m[3] || 0), 0);
            return { date, hasDate: false, hasTime: true };
        }
        return null;
    }

    /**
     * Readable dates (D3). Styles: 'short' "Thu, Sep 24" (year added when it
     * isn't this year), 'medium' "Thu, Sep 24, 2026" (default), 'long'
     * "Thursday, September 24, 2026", 'time' "5:30 PM", 'datetime'
     * "Thu, Sep 24, 2026, 5:30 PM", 'relative' "today", "in 3 days",
     * "9 days ago" (medium beyond two weeks).
     */
    function formatDate(value, style) {
        if (value === null || value === undefined || value === '') return '';
        const parsed = parseDateValue(value);
        if (!parsed) return String(value);
        const { date: d, hasDate, hasTime } = parsed;
        const hours = d.getHours();
        const time = () => `${(hours % 12) || 12}:${pad(d.getMinutes())} ${hours < 12 ? 'AM' : 'PM'}`;
        const dayMonth = () => `${DAY_NAMES[d.getDay()].slice(0, 3)}, ${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
        const medium = () => `${dayMonth()}, ${d.getFullYear()}`;
        if (!hasDate) return time();
        switch (style) {
            case 'short': {
                const year = parseInt(todayIso().slice(0, 4), 10);
                return dayMonth() + (d.getFullYear() !== year ? `, ${d.getFullYear()}` : '');
            }
            case 'long':
                return `${DAY_NAMES[d.getDay()]}, ${MONTH_NAMES[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
            case 'time':
                return hasTime ? time() : '';
            case 'datetime':
                return hasTime ? `${medium()}, ${time()}` : medium();
            case 'relative': {
                const [ty, tm, td] = todayIso().split('-').map(Number);
                const days = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(ty, tm - 1, td)) / 86400000);
                if (days === 0) return 'today';
                if (days === 1) return 'tomorrow';
                if (days === -1) return 'yesterday';
                if (days > 1 && days <= 14) return `in ${days} days`;
                if (days < -1 && days >= -14) return `${-days} days ago`;
                return medium();
            }
            default:
                return medium();
        }
    }

    /* -------------------------------------------------------------- pills */

    const PILL_GLYPHS = { ok: '✓', warn: '!', danger: '✕', muted: '–', info: '•', brand: '♥︎' };

    /** Status pill (D6): tinted, with a small symbol so colour isn't the only cue. */
    function pill(label, tone) {
        const t = Object.prototype.hasOwnProperty.call(PILL_GLYPHS, tone) ? tone : 'muted';
        return `<span class="pill pill-${t}"><span class="pill-glyph" aria-hidden="true">${PILL_GLYPHS[t]}</span>${esc(label)}</span>`;
    }

    const STATUS_TONES = {
        available: 'ok', present: 'ok', served: 'ok', completed: 'ok', approved: 'ok', active: 'ok', full: 'ok',
        late: 'warn', draft: 'warn', 'not submitted': 'warn', replacement: 'warn', 'needs closing': 'warn', 'not recorded': 'warn', open: 'warn',
        unavailable: 'danger', absent: 'danger', 'did not serve': 'danger', cancelled: 'danger',
        excused: 'muted', inactive: 'muted', replaced: 'muted',
        assigned: 'info', upcoming: 'info',
    };

    /** The pill for a known status word (Available, Absent, Approved...). */
    function statusPill(status, label) {
        if (status === null || status === undefined || status === '') return '';
        const key = String(status).trim().toLowerCase();
        return pill(label || status, STATUS_TONES[key] || 'muted');
    }

    /** "2/2 Full" (ok), "1/2 Needs 1" (warn), "0/2 Needs 2" (danger). */
    function fillPill(filled, required) {
        const f = Math.max(0, parseInt(filled, 10) || 0);
        const r = Math.max(0, parseInt(required, 10) || 0);
        if (r === 0) return pill(`${f}/0`, 'muted');
        if (f > r) return pill(`${f}/${r} · ${f - r} extra`, 'warn');
        if (f === r) return pill(`${f}/${r} Full`, 'ok');
        return pill(`${f}/${r} Needs ${r - f}`, f === 0 ? 'danger' : 'warn');
    }

    /** Empty state (D4): icon, a title, a short sentence and the next step. */
    function emptyState(options) {
        const o = options || {};
        const action = o.action && o.action.label ? o.action : null;
        const secondary = o.secondary && o.secondary.label ? o.secondary : null;
        return '<div class="empty-state">'
            + (o.icon ? `<span class="empty-state-icon">${icon(o.icon)}</span>` : '')
            + (o.title ? `<p class="empty-state-title">${esc(o.title)}</p>` : '')
            + (o.text ? `<p class="empty-state-text">${esc(o.text)}</p>` : '')
            + (action ? `<a class="button" href="${esc(href(action.href))}">${esc(action.label)}</a>` : '')
            + (secondary ? `<a class="button-secondary" href="${esc(href(secondary.href))}">${esc(secondary.label)}</a>` : '')
            + '</div>';
    }

    /* -------------------------------------------------------------- icons */

    const UI_ICONS = {
        plus: '<path d="M12 5v14M5 12h14"/>',
        edit: '<path d="M4 20h4L19 9a2.83 2.83 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
        trash: '<path d="M4 7h16M10 11v6m4-6v6"/><path d="m6 7 1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
        share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4m0-11-6.8 4"/>',
        copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
        print: '<path d="M6 9V3h12v6"/><rect x="6" y="14" width="12" height="7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>',
        phone: '<path d="M5 3h3l2 5-2.5 1.5a11 11 0 0 0 7 7L16 14l5 2v3a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2Z"/>',
        sms: '<path d="M6 4h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2Z"/><path d="M8.5 10.5h.01M12.5 10.5h.01M16.5 10.5h.01"/>',
        message: '<path d="M6 4h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2Z"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        x: '<path d="M18 6 6 18M6 6l12 12"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
        search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
        more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
        up: '<path d="M19 12H5m7 7-7-7 7-7"/>',
        'arrow-up': '<path d="M12 19V5m-7 7 7-7 7 7"/>',
        'arrow-down': '<path d="M12 5v14m7-7-7 7-7-7"/>',
        calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
        camera: '<path d="M3 8a2 2 0 0 1 2-2h2.5L9 4h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13" r="3.5"/>',
        user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
        alert: '<path d="M10.3 4.2 2.6 17.5a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 4h.01"/>',
        lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
        moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>',
        bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4Z"/><path d="M10 21h4"/>',
        note: '<path d="M5 3h10l4 4v14H5Z"/><path d="M15 3v4h4M9 12h6m-6 4h6"/>',
        swap: '<path d="M7 4 3 8l4 4"/><path d="M3 8h14m0 12 4-4-4-4"/><path d="M21 16H7"/>',
        star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.4l6.1-.9L12 3Z"/>',
        filter: '<path d="M3 5h18l-7 8v6l-4 2v-8Z"/>',
        home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
        next: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
        down: '<path d="m6 9 6 6 6-6"/>',
        info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    };

    /* True when App.icon already draws this name (core's shell icons stay as core made them). */
    function hasIcon(name) {
        if (typeof App.icon !== 'function') return false;
        try {
            return /<(path|circle|rect|line|polyline|polygon|ellipse|g)\b/.test(String(App.icon(name)));
        } catch (_) {
            return false;
        }
    }

    function registerIcons() {
        if (typeof App.addIcons === 'function') {
            const missing = {};
            Object.keys(UI_ICONS).forEach((name) => {
                if (!hasIcon(name)) missing[name] = UI_ICONS[name];
            });
            App.addIcons(missing);
            return;
        }
        /* Fallback while core has no addIcons: wrap App.icon so the pages still get these. */
        const extra = {};
        Object.keys(UI_ICONS).forEach((name) => {
            if (!hasIcon(name)) extra[name] = UI_ICONS[name];
        });
        const coreIcon = typeof App.icon === 'function' ? App.icon : null;
        const svg = (paths) => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>';
        App.icon = (name) => (Object.prototype.hasOwnProperty.call(extra, name) ? svg(extra[name]) : (coreIcon ? coreIcon(name) : svg('')));
        App.addIcons = (map) => { Object.assign(extra, map || {}); };
    }

    /* ------------------------------------------------------ current event */

    const EVENT_KEY = 'ushering-current-event';
    const EVENT_COLUMNS = 'id, event_type, event_date, start_time, end_time, venue, status, notes';

    /** Remembers the event the leader is working on (null forgets it). */
    function rememberEvent(id) {
        const value = toInt(id);
        storageSet(EVENT_KEY, value ? String(value) : null);
        return value || null;
    }

    /**
     * The event to show when none is chosen: the next open event (today
     * counts), else the latest past one still open, else the latest event
     * (a cancelled one only when nothing else exists).
     */
    function focusEventId() {
        return safely(() => {
            const today = todayIso();
            const next = DB.value(`SELECT id FROM events WHERE status NOT IN ('Completed', 'Cancelled') AND event_date >= :today
                ORDER BY event_date ASC, start_time ASC, id ASC LIMIT 1`, { today });
            if (next) return next;
            const open = DB.value(`SELECT id FROM events WHERE status NOT IN ('Completed', 'Cancelled') AND event_date < :today
                ORDER BY event_date DESC, start_time DESC, id DESC LIMIT 1`, { today });
            if (open) return open;
            /* The latest event, preferring one that wasn't cancelled. */
            return DB.value(`SELECT id FROM events
                ORDER BY CASE WHEN status = 'Cancelled' THEN 1 ELSE 0 END, event_date DESC, start_time DESC, id DESC LIMIT 1`) || null;
        }, null);
    }

    /**
     * Tonight's event for launcher shortcuts and links without an event_id
     * (B10): the event dated today that isn't cancelled; with several, the
     * latest one that has started, else the first. null when nothing is on today.
     */
    function todayEventId() {
        return safely(() => {
            const today = todayIso();
            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
            const started = DB.value(`SELECT id FROM events WHERE event_date = :today AND status <> 'Cancelled'
                AND start_time IS NOT NULL AND start_time <= :time
                ORDER BY start_time DESC, id DESC LIMIT 1`, { today, time });
            if (started) return started;
            return DB.value(`SELECT id FROM events WHERE event_date = :today AND status <> 'Cancelled'
                ORDER BY start_time ASC, id ASC LIMIT 1`, { today }) || null;
        }, null);
    }

    /** The remembered event while it exists and isn't cancelled, else focusEventId(). */
    function currentEventId() {
        const stored = toInt(storageGet(EVENT_KEY) || '');
        if (stored) {
            const exists = safely(() => DB.value("SELECT id FROM events WHERE id = :id AND status <> 'Cancelled'", { id: stored }), null);
            if (exists) return stored;
        }
        return focusEventId();
    }

    /** The page's event: ?event_id= when given, else the current one; remembered. */
    function resolveEventId(query) {
        const explicit = query ? toInt(query.event_id) : null;
        const id = explicit || currentEventId();
        if (id) rememberEvent(id);
        return id || null;
    }

    const STEP_INFO = {
        posts: { next: 'Set up posts', route: (id) => `event_roles/index?event_id=${id}`, tone: 'warn' },
        availability: { next: 'Collect availability', route: (id) => `availability/index?event_id=${id}`, tone: 'warn' },
        assign: { next: 'Assign members', route: (id) => `assignments/index?event_id=${id}`, tone: 'warn' },
        share: { next: 'Share the schedule', route: (id) => `schedule/index?event_id=${id}`, tone: 'info' },
        attendance: { next: 'Record attendance', route: (id) => `attendance/index?event_id=${id}`, tone: 'warn' },
        close: { next: 'Close out the event', route: (id) => `events/view?id=${id}`, tone: 'warn' },
        done: { next: null, route: () => null, tone: 'ok' },
    };

    /**
     * Where an event stands and what to do next (C1, C2, C9).
     * Steps, first match wins: posts (no posts) → availability (upcoming,
     * open slots, too few available-but-unassigned members and some active
     * members haven't answered) → assign (open slots) → attendance (on or
     * after the event day, attendance incomplete) → close (on or after the
     * day, not Completed) → share (upcoming, fully assigned) → done.
     * A completed event only asks for missing attendance; a cancelled one is done.
     */
    function eventProgress(eventId) {
        const id = toInt(eventId);
        if (!id) return null;
        return safely(() => {
            const event = DB.one(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = :id`, { id });
            if (!event) return null;
            const today = todayIso();
            const isToday = event.event_date === today;
            const isPast = event.event_date < today;
            const isUpcoming = !isPast;
            const started = event.event_date <= today;
            const filledStatuses = started ? "'Assigned', 'Served', 'Did Not Serve'" : "'Assigned', 'Served'";

            const posts = DB.all(`
                SELECT er.id, er.required_count,
                       (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = er.id AND a.status IN (${filledStatuses})) AS filled
                FROM event_roles er
                WHERE er.event_id = :id
            `, { id });
            let required = 0;
            let filled = 0;
            let open = 0;
            let openPosts = 0;
            posts.forEach((p) => {
                const need = Math.max(0, p.required_count || 0);
                required += need;
                filled += p.filled || 0;
                if ((p.filled || 0) < need) {
                    open += need - (p.filled || 0);
                    openPosts++;
                }
            });

            const activeMembers = DB.value("SELECT COUNT(*) FROM members WHERE status = 'Active'") || 0;
            const answers = DB.one(`
                SELECT COUNT(*) AS submitted,
                       COALESCE(SUM(CASE WHEN av.status = 'Available' THEN 1 ELSE 0 END), 0) AS available
                FROM availability av
                JOIN members m ON m.id = av.member_id
                WHERE av.event_id = :id AND m.status = 'Active'
            `, { id }) || { submitted: 0, available: 0 };
            const submitted = answers.submitted || 0;
            const available = answers.available || 0;
            const notSubmitted = Math.max(0, activeMembers - submitted);
            const availableUnassigned = DB.value(`
                SELECT COUNT(*)
                FROM availability av
                JOIN members m ON m.id = av.member_id
                WHERE av.event_id = :id AND av.status = 'Available' AND m.status = 'Active'
                  AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.event_id = :id AND a.member_id = av.member_id AND a.status NOT IN ('Replaced', 'Cancelled'))
            `, { id }) || 0;
            const assignedCount = DB.value(`
                SELECT COUNT(DISTINCT member_id) FROM assignments
                WHERE event_id = :id AND status NOT IN ('Replaced', 'Cancelled')
            `, { id }) || 0;
            const attendanceRecorded = DB.value(`
                SELECT COUNT(DISTINCT t.member_id)
                FROM attendance t
                WHERE t.event_id = :id
                  AND t.member_id IN (SELECT member_id FROM assignments WHERE event_id = :id AND status NOT IN ('Replaced', 'Cancelled'))
            `, { id }) || 0;

            const attendanceIncomplete = started && attendanceRecorded < assignedCount;
            /* A completed or cancelled event is closed out: no more planning steps. */
            const closed = event.status === 'Completed' || event.status === 'Cancelled';
            let step;
            if (event.status === 'Cancelled') step = 'done';
            else if (!closed && posts.length === 0) step = 'posts';
            else if (!closed && isUpcoming && open > 0 && availableUnassigned < open && notSubmitted > 0) step = 'availability';
            else if (!closed && open > 0) step = 'assign';
            else if (attendanceIncomplete) step = 'attendance';
            else if (started && !closed) step = 'close';
            else if (isUpcoming && !closed && open === 0) step = 'share';
            else step = 'done';

            const labels = {
                posts: 'No posts set up',
                availability: `Availability ${submitted}/${activeMembers}`,
                assign: `Needs ${open} more`,
                share: 'Fully assigned',
                attendance: `Attendance ${attendanceRecorded}/${assignedCount}`,
                close: 'Needs closing',
                done: event.status === 'Cancelled' ? 'Cancelled' : 'Completed',
            };
            const info = STEP_INFO[step];
            return {
                event,
                posts: posts.length,
                required,
                filled,
                open,
                openPosts,
                activeMembers,
                submitted,
                available,
                notSubmitted,
                availableUnassigned,
                assignedCount,
                attendanceRecorded,
                isToday,
                isPast,
                isUpcoming,
                step,
                stepLabel: labels[step],
                stepTone: step === 'done' && event.status === 'Cancelled' ? 'muted' : info.tone,
                nextLabel: info.next,
                nextRoute: info.route(id),
            };
        }, null);
    }

    /** "Thu, Sep 24 · 5:30 PM · CBM-201" for an event row. */
    function eventSummary(event) {
        if (!event) return '';
        return [formatDate(event.event_date, 'short'), formatDate(event.start_time, 'time'), event.venue]
            .filter((part) => part !== null && part !== undefined && part !== '')
            .join(' · ');
    }

    /**
     * Compact sticky event bar (C11): one button showing "Thu, Sep 24 ·
     * 5:30 PM · CBM-201 ▾" with the event type and status pill under it; it
     * opens the event switcher. App.eventBar(eventId, {route})
     */
    function eventBar(eventId, options) {
        const route = (options && options.route) || currentPath();
        const id = toInt(eventId);
        const event = id ? safely(() => DB.one(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = :id`, { id }), null) : null;
        if (!event) {
            const anyEvent = safely(() => DB.value('SELECT COUNT(*) FROM events'), 0);
            if (!anyEvent) return '';
            return `<div class="event-bar">
        <button type="button" class="event-bar-button" data-event-switch="${esc(route)}" aria-haspopup="dialog">${icon('calendar')}<span class="event-bar-text"><span class="event-bar-when">Choose an event</span></span><span class="event-bar-caret" aria-hidden="true">▾</span></button>
    </div>`;
        }
        /* Lines may only break between the date, the time and the venue. */
        const when = [formatDate(event.event_date, 'short'), formatDate(event.start_time, 'time'), event.venue]
            .filter((part) => part !== null && part !== undefined && part !== '')
            .map((part) => `<span class="event-bar-part">${esc(part)}</span>`)
            .join(' · ');
        return `<div class="event-bar" data-event-bar="${event.id}">
        <button type="button" class="event-bar-button" data-event-switch="${esc(route)}" data-event-id="${event.id}" aria-haspopup="dialog">${icon('calendar')}<span class="event-bar-text"><span class="event-bar-when">${when}</span><span class="event-bar-meta"><span class="event-bar-type">${esc(event.event_type)}</span><span class="event-bar-status">${statusPill(event.status)}</span></span></span><span class="sr-only">, change event</span><span class="event-bar-caret" aria-hidden="true">▾</span></button>
    </div>`;
    }

    function eventSwitchItem(event, route, currentId) {
        const current = event.id === currentId;
        return `<li><a class="list-row event-switch-item" href="${esc(eventLink(route, event.id))}" data-event-pick="${event.id}" data-event-route="${esc(route)}" data-replace${current ?' aria-current="true" data-autofocus' : ''}>
            <span class="list-row-lead">${icon(current ? 'check' : 'calendar')}</span>
            <span class="list-row-main"><span class="list-row-title">${esc([formatDate(event.event_date, 'short'), formatDate(event.start_time, 'time')].filter(Boolean).join(' · '))}</span><span class="list-row-meta">${esc([event.event_type, event.venue].filter(Boolean).join(' · '))}</span></span>
            <span class="list-row-trail">${statusPill(event.status)}</span>
        </a></li>`;
    }

    /** Sheet listing upcoming events, then the last 10 past ones. */
    function openEventSwitcher(route, currentId) {
        const today = todayIso();
        const upcoming = safely(() => DB.all(`SELECT ${EVENT_COLUMNS} FROM events WHERE status <> 'Cancelled' AND event_date >= :today
            ORDER BY event_date ASC, start_time ASC, id ASC`, { today }), []);
        const past = safely(() => DB.all(`SELECT ${EVENT_COLUMNS} FROM events WHERE status <> 'Cancelled' AND event_date < :today
            ORDER BY event_date DESC, start_time DESC, id DESC LIMIT 10`, { today }), []);
        /* The event on screen is always listed, even an older or cancelled one. */
        if (currentId && !upcoming.concat(past).some((e) => e.id === currentId)) {
            const current = safely(() => DB.one(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = :id`, { id: currentId }), null);
            if (current) {
                const list = current.event_date >= today ? upcoming : past;
                const sign = list === upcoming ? 1 : -1;
                list.push(current);
                list.sort((a, b) => sign * (`${a.event_date} ${a.start_time || ''}`.localeCompare(`${b.event_date} ${b.start_time || ''}`) || a.id - b.id));
            }
        }
        let html;
        if (!upcoming.length && !past.length) {
            html = emptyState({ icon: 'calendar', title: 'No events yet', text: 'Create an event to plan its posts, availability and attendance.', action: { label: 'Create event', href: 'events/create' } });
        } else {
            html = (upcoming.length ? `<h3 class="sheet-section-title">Upcoming</h3><ul class="list event-switch-list">${upcoming.map((e) => eventSwitchItem(e, route, currentId)).join('')}</ul>` : '')
                + (past.length ? `<h3 class="sheet-section-title">Past</h3><ul class="list event-switch-list">${past.map((e) => eventSwitchItem(e, route, currentId)).join('')}</ul>` : '')
                + '<p class="sheet-actions"><a class="button-secondary button-block" href="#/events/index">See all events</a></p>';
        }
        return openSheet({ title: 'Choose an event', html, id: 'event-switcher', className: 'event-switcher' });
    }

    /* A pick that core navigates: remember the event when the next page carries it. */
    let arrival = null;

    function rememberOnArrival(id) {
        if (arrival) arrival.cancel();
        if (!id) return;
        const onHash = () => {
            const query = new URLSearchParams(location.hash.split('?')[1] || '');
            if (toInt(query.get('event_id') || '') === id) rememberEvent(id);
            cancel();
        };
        const timer = setTimeout(() => cancel(), 60000);
        function cancel() {
            clearTimeout(timer);
            window.removeEventListener('hashchange', onHash);
            if (arrival && arrival.cancel === cancel) arrival = null;
        }
        arrival = { cancel };
        window.addEventListener('hashchange', onHash);
    }

    /** Full-width "Next: Assign members →" button, or '' when this is the next step. */
    function nextStep(eventId, currentStep) {
        const progress = eventProgress(eventId);
        if (!progress || !progress.nextRoute || progress.step === currentStep) return '';
        return `<div class="next-step" data-next-step="${esc(progress.step)}"><a class="button button-block next-step-button" href="${esc(href(progress.nextRoute))}"><span>Next: ${esc(progress.nextLabel)}</span>${icon('next')}</a></div>`;
    }

    /* ------------------------------------------------------------ members */

    function initials(name) {
        const text = String(name || '').trim();
        if (!text) return '?';
        let words;
        if (text.includes(',')) {
            /* "Last, First M." */
            const [last, rest] = text.split(/,(.*)/s);
            words = [(rest || '').trim().split(/\s+/)[0], last.trim().split(/\s+/)[0]];
        } else {
            const parts = text.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w) && !/^\p{L}\.$/u.test(w));
            words = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
        }
        return words.filter(Boolean).map((w) => w.charAt(0)).join('').toUpperCase() || '?';
    }

    /**
     * The member's photo, or their initials in a circle.
     * App.memberAvatar({id, full_name, photo_updated_at?}, 'small'|'large'|px)
     */
    function memberAvatar(member, size) {
        const m = member || {};
        const id = toInt(m.id !== undefined && m.id !== null ? m.id : m.member_id);
        const name = m.full_name || m.name || m.member_name || '';
        const sizeName = { sm: 'small', lg: 'large' }[size] || size;
        const cls = 'avatar' + (typeof sizeName === 'string' && sizeName ? ' avatar-' + esc(sizeName) : '');
        const px = typeof size === 'number' && size > 0 ? Math.round(size) : 0;
        const style = px ? ` style="width:${px}px;height:${px}px;font-size:${Math.round(px * 0.38)}px"` : '';
        let url = null;
        if (id && typeof App.photoUrl === 'function') {
            let stamp;
            if (Object.prototype.hasOwnProperty.call(m, 'photo_updated_at')) stamp = m.photo_updated_at || null;
            else if (Object.prototype.hasOwnProperty.call(m, 'photo_stamp')) stamp = m.photo_stamp || null;
            try { url = App.photoUrl(id, stamp); } catch (_) { url = null; }
        }
        const mark = App.Profiles && !px ? App.Profiles.mark(id, initials(name)) : '';
        return url
            ? `<img class="${cls}"${mark} src="${esc(url)}" alt=""${style}>`
            : `<span class="${cls} avatar-initials"${mark} aria-hidden="true"${style}>${esc(initials(name))}</span>`;
    }

    /* -------------------------------------------------------- live filter */

    const fold = (value) => String(value === null || value === undefined ? '' : value)
        .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

    function filterInputs(selector) {
        return Array.from(document.querySelectorAll('[data-filter]'))
            .filter((el) => (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && (!selector || el.getAttribute('data-filter') === selector));
    }

    /** The list a chip group filters: data-chip-group="#list", else the nearby search box's. */
    function chipGroupTarget(group) {
        const own = group.getAttribute('data-chip-group') || group.getAttribute('data-filter');
        if (own) return own;
        const scope = group.closest('form, section, .card') || document;
        const input = filterInputs().find((el) => scope.contains(el)) || filterInputs()[0];
        return input ? input.getAttribute('data-filter') : null;
    }

    function parseChip(value) {
        const m = /^\s*([a-z0-9_-]+)\s*=(.*)$/i.exec(value || '');
        if (!m) return null;
        const values = m[2].split('|').map(fold).filter((v) => v !== '' && v !== 'all');
        return values.length ? { attr: m[1].toLowerCase(), values } : null;
    }

    function filterTargets() {
        const set = new Set();
        filterInputs().forEach((el) => set.add(el.getAttribute('data-filter')));
        document.querySelectorAll('[data-chip-group]').forEach((group) => {
            const target = chipGroupTarget(group);
            if (target) set.add(target);
        });
        set.delete('');
        set.delete(null);
        return Array.from(set);
    }

    function findList(selector) {
        try { return document.querySelector(selector); } catch (_) { return null; }
    }

    function singular(noun) {
        if (/ies$/i.test(noun)) return noun.slice(0, -3) + 'y';
        if (/(ss|ch|sh|x)es$/i.test(noun)) return noun.slice(0, -2);
        if (/s$/i.test(noun) && !/ss$/i.test(noun)) return noun.slice(0, -1);
        return noun;
    }

    /** "12 members": the noun comes from data-noun / data-noun-plural or the text already there. */
    function setCount(el, count) {
        let one = el.getAttribute('data-noun');
        let many = el.getAttribute('data-noun-plural');
        if (!one && !many) {
            const m = /^\s*([\d,]+)\s+(.+?)\s*$/.exec(el.textContent || '');
            if (m) {
                const n = parseInt(m[1].replace(/,/g, ''), 10);
                if (n === 1) { one = m[2]; many = m[2] + 's'; } else { many = m[2]; one = singular(m[2]); }
                el.setAttribute('data-noun', one);
                el.setAttribute('data-noun-plural', many);
            }
        }
        if (one && !many) many = one + 's';
        if (many && !one) one = singular(many);
        const text = one ? `${count} ${plural(count, one, many)}` : String(count);
        if (!el.hasAttribute('aria-live')) el.setAttribute('aria-live', 'polite');
        if (el.textContent !== text) el.textContent = text;
    }

    /** Applies the search text and chips to one list. Returns the visible count. */
    function applyList(selector, onlyTarget) {
        const list = findList(selector);
        if (!list) return 0;
        const input = filterInputs(selector)[0] || null;
        const query = input ? input.value : '';
        const tokens = fold(query).split(' ').filter(Boolean);
        const chips = [];
        document.querySelectorAll('[data-chip-group]').forEach((group) => {
            if (chipGroupTarget(group) !== selector) return;
            const pressed = group.querySelector('[data-filter-chip][aria-pressed="true"]');
            const spec = pressed ? parseChip(pressed.getAttribute('data-filter-chip')) : null;
            /* data-search-all: a search looks in every tab, not only the open one. */
            if (spec && !(tokens.length && group.hasAttribute('data-search-all'))) chips.push(spec);
        });
        list.toggleAttribute('data-searching', tokens.length > 0);

        let visible = 0;
        list.querySelectorAll('[data-search]').forEach((item) => {
            if (item.hasAttribute('data-filter-empty')) return;
            const text = fold(item.getAttribute('data-search'));
            let show = tokens.every((t) => text.includes(t));
            if (show) show = chips.every((c) => c.values.includes(fold(item.getAttribute('data-' + c.attr))));
            if (item.hidden === show) item.hidden = !show;
            if (show) visible++;
        });
        list.querySelectorAll('[data-filter-group]').forEach((group) => {
            const any = Array.from(group.querySelectorAll('[data-search]')).some((item) => !item.hidden);
            if (group.hidden === any) group.hidden = !any;
        });

        const empties = Array.from(list.querySelectorAll('[data-filter-empty]'))
            .concat(Array.from(document.querySelectorAll('[data-filter-empty]')).filter((el) => el.getAttribute('data-filter-empty') === selector && !list.contains(el)));
        empties.forEach((el) => {
            const show = visible === 0;
            if (el.hidden === show) el.hidden = !show;
            el.querySelectorAll('[data-filter-query]').forEach((q) => {
                const value = query.trim();
                if (q.textContent !== value) q.textContent = value;
            });
        });

        document.querySelectorAll('[data-filter-count]').forEach((el) => {
            const target = el.getAttribute('data-filter-count');
            if (target) {
                if (target !== selector) return;
            } else if (!onlyTarget) {
                const scope = el.closest('section, .card, form');
                if (!scope || !(scope.contains(list) || scope.contains(input))) return;
            }
            setCount(el, visible);
        });
        return visible;
    }

    /** Re-applies every live filter on the page (pages may call it after their own updates). */
    function applyFilters() {
        const targets = filterTargets();
        targets.forEach((selector) => applyList(selector, targets.length === 1));
        return targets.length;
    }

    /* The filter is kept in this history entry, so Back returns to the same search. */
    let filterSaveTimer = null;

    function saveFilterState() {
        clearTimeout(filterSaveTimer);
        filterSaveTimer = setTimeout(writeFilterState, 250);
    }

    /* Writes a pending save now, before a tap can move to another history entry. */
    function flushFilterState() {
        if (!filterSaveTimer) return;
        clearTimeout(filterSaveTimer);
        writeFilterState();
    }

    function writeFilterState() {
        filterSaveTimer = null;
        try {
            const state = history.state && typeof history.state === 'object' ? Object.assign({}, history.state) : {};
            const filters = {};
            filterTargets().forEach((selector) => {
                const input = filterInputs(selector)[0];
                const chips = [];
                document.querySelectorAll('[data-chip-group]').forEach((group) => {
                    if (chipGroupTarget(group) !== selector) return;
                    const pressed = group.querySelector('[data-filter-chip][aria-pressed="true"]');
                    if (pressed) chips.push(pressed.getAttribute('data-filter-chip'));
                });
                filters[selector] = { q: input ? input.value : '', chips };
            });
            state.uiFilters = filters;
            history.replaceState(state, '');
        } catch (_) { /* history unavailable */ }
    }

    /** Forgets the search and chips kept in this history entry (core: after a form saved and came back). */
    function clearSavedFilters() {
        clearTimeout(filterSaveTimer);
        filterSaveTimer = null;
        try {
            const state = history.state && typeof history.state === 'object' ? Object.assign({}, history.state) : null;
            if (!state || !state.uiFilters) return;
            delete state.uiFilters;
            history.replaceState(state, '');
        } catch (_) { /* history unavailable */ }
    }

    function restoreFilterState() {
        const saved = history.state && typeof history.state === 'object' ? history.state.uiFilters : null;
        if (!saved || typeof saved !== 'object') return;
        Object.keys(saved).forEach((selector) => {
            const entry = saved[selector] || {};
            filterInputs(selector).forEach((input) => {
                if (!input.value && entry.q) input.value = entry.q;
            });
            const chips = Array.isArray(entry.chips) ? entry.chips : [];
            document.querySelectorAll('[data-chip-group]').forEach((group) => {
                if (chipGroupTarget(group) !== selector) return;
                const buttons = Array.from(group.querySelectorAll('[data-filter-chip]'));
                const match = buttons.find((b) => chips.includes(b.getAttribute('data-filter-chip')));
                if (match) buttons.forEach((b) => b.setAttribute('aria-pressed', b === match ? 'true' : 'false'));
            });
        });
    }

    /* ----------------------------------------------- render observation */

    let appObserver = null;

    function handleAppMutations(records, allowClose) {
        const appEl = document.getElementById('app');
        let rendered = false;
        let nested = false;
        records.forEach((r) => {
            if (r.target === appEl) rendered = true;
            else nested = true;
        });
        if (rendered) {
            if (allowClose && sheet) closeSheet({ restoreFocus: false });
            restoreFilterState();
            applyFilters();
        } else if (nested) {
            if (allowClose && sheet && sheetSubmitPending) closeSheet();
            applyFilters();
        }
    }

    function flushAppObserver() {
        if (appObserver) handleAppMutations(appObserver.takeRecords(), false);
    }

    function watchApp() {
        const appEl = document.getElementById('app');
        if (!appEl || typeof MutationObserver === 'undefined') return;
        appObserver = new MutationObserver((records) => handleAppMutations(records, true));
        appObserver.observe(appEl, { childList: true, subtree: true });
    }

    /* ---------------------------------------------------------- listeners */

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;

        if (target.closest('[data-sheet-close]') && sheet && sheet.root.contains(target)) {
            event.preventDefault();
            closeSheet();
            return;
        }

        const pick = target.closest('[data-event-pick]');
        if (pick) {
            const id = toInt(pick.getAttribute('data-event-pick'));
            /*
             * Core usually takes in-app links first (its unsaved-changes check and
             * data-replace). Then the event is remembered once the page changes to
             * it, so "Keep editing" leaves the current event as it was.
             */
            if (event.defaultPrevented) {
                closeSheet();
                rememberOnArrival(id);
                return;
            }
            event.preventDefault();
            const route = pick.getAttribute('data-event-route') || currentPath();
            rememberEvent(id);
            closeSheet({ restoreFocus: false });
            const sameEvent = toInt(new URLSearchParams(location.hash.split('?')[1] || '').get('event_id') || '') === id;
            if (sameEvent && currentPath() === route) return;
            if (typeof App.navigate === 'function') App.navigate(eventLink(route, id), { replace: true });
            else location.replace(eventLink(route, id));
            return;
        }

        const switcher = target.closest('[data-event-switch]');
        if (switcher) {
            event.preventDefault();
            openEventSwitcher(switcher.getAttribute('data-event-switch') || currentPath(), toInt(switcher.getAttribute('data-event-id') || ''));
            return;
        }

        const chip = target.closest('[data-filter-chip]');
        if (chip) {
            const group = chip.closest('[data-chip-group]');
            if (!group) return;
            event.preventDefault();
            group.querySelectorAll('[data-filter-chip]').forEach((c) => c.setAttribute('aria-pressed', c === chip ? 'true' : 'false'));
            const selector = chipGroupTarget(group);
            if (selector) {
                applyList(selector, filterTargets().length === 1);
                saveFilterState();
            }
        }
    });

    document.addEventListener('input', (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (!target.hasAttribute('data-filter')) {
            if (target.closest('form') && !(toastHost && toastHost.contains(target))) relaxErrorToast();
            return;
        }
        const selector = target.getAttribute('data-filter');
        if (!selector) return;
        applyList(selector, filterTargets().length === 1);
        saveFilterState();
    });

    document.addEventListener('keydown', (event) => {
        const target = event.target;
        /* Enter in a live search just closes the keyboard; there is nothing to submit. */
        if (event.key === 'Enter' && target instanceof HTMLInputElement && target.hasAttribute('data-filter')) {
            event.preventDefault();
            target.blur();
            return;
        }
        if (!sheet) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeSheet();
            return;
        }
        if (event.key === 'Tab') {
            const items = focusables(sheet.panel);
            const active = document.activeElement;
            if (toastHost && toastHost.contains(active)) return;
            if (!items.length) {
                event.preventDefault();
                sheet.panel.focus();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            if (!sheet.panel.contains(active)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            } else if (event.shiftKey && (active === first || active === sheet.panel)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus();
            }
        }
    });

    /* A tap that may leave the page saves the search first (capture runs before core). */
    document.addEventListener('click', flushFilterState, true);

    /* A form submitted from a sheet: the sheet closes with its result (data-stays: the form closes it itself). */
    document.addEventListener('submit', (event) => {
        flushFilterState();
        if (!sheet || !(event.target instanceof HTMLFormElement) || !sheet.panel.contains(event.target) || event.target.hasAttribute('data-stays')) return;
        sheetSubmitPending = true;
        clearTimeout(sheetSubmitTimer);
        sheetSubmitTimer = setTimeout(() => { sheetSubmitPending = false; }, 15000);
    }, true);

    document.addEventListener('pointerdown', startSheetDrag);

    /* Leaving the page closes the sheet (this runs before core draws the next page). */
    window.addEventListener('hashchange', () => {
        dropStaleToasts();
        /* A search typed on the page just left belongs to that history entry, not this one. */
        clearTimeout(filterSaveTimer);
        filterSaveTimer = null;
        if (sheet) closeSheet({ restoreFocus: false });
    });

    /* Theme: follow the phone unless the leader picked light or dark. */
    try {
        const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
        const onSchemeChange = () => {
            if (themePref() === 'system' && !bridge('isNightMode')) applyTheme();
        };
        if (media && typeof media.addEventListener === 'function') media.addEventListener('change', onSchemeChange);
        else if (media && typeof media.addListener === 'function') media.addListener(onSchemeChange);
    } catch (_) { /* no media queries */ }

    window.addEventListener('storage', (event) => {
        if (event.key !== THEME_KEY) return;
        window.themeChoice.forgetTab();
        applyTheme();
    });

    /* --------------------------------------------------------------- init */

    registerIcons();
    applyTheme();
    watchApp();

    Object.assign(window.App, {
        isPhone,
        toast,
        hideToast,
        clearToasts,
        confirm,
        alert,
        openSheet,
        closeSheet,
        isSheetOpen,
        share,
        copy,
        shareFile,
        composeSms,
        haptic,
        deviceUnlockAvailable,
        deviceUnlock,
        notificationStatus,
        notificationStatusNow,
        requestNotifications,
        dialogResult,
        shareResult,
        deviceUnlockResult,
        passwordKeepable,
        passwordSaved,
        savePassword,
        forgetPassword,
        passwordKeepOff,
        setPasswordKeepOff,
        keepUsedPassword,
        revealPassword,
        passwordResult,
        passwordHidden,
        permissionResult,
        systemThemeChanged,
        themePref,
        setThemePref,
        applyTheme,
        formatDate,
        pill,
        statusPill,
        fillPill,
        emptyState,
        currentEventId,
        focusEventId,
        todayEventId,
        rememberEvent,
        resolveEventId,
        eventProgress,
        eventSummary,
        eventBar,
        nextStep,
        memberAvatar,
        applyFilters,
        clearSavedFilters,
    });

    /* A default only: core or a page may already have its own export handler. */
    if (typeof window.App.exportResult !== 'function') window.App.exportResult = exportResult;
})();
