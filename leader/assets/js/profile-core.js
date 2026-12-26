/*
 * A member's own picture and bio (Android 1.53, members' web 1.42; the web app has the same file as profile.js).
 *
 *   profiles/m<id>       { photo, bio, at }   the picture (320 px, up to about 40 KB) and the bio
 *   config/memberFaces   { faces: { m<id>: small picture }, at }   for the lists; '' = the member wants no picture
 *
 * Only the member can write them; the server checks who writes, the kind, the size and the length (firestore.rules 1.53).
 * Every joined member and the leaders see them. A member who never chose a picture keeps the one the leaders set:
 *
 *   config/faces         { faces: { m<id>: very small picture }, at }   for the lists
 *   memberPhotos/m<id>   { photo, at }   the same in full size, for the profile (rules 1.56; the leader app writes both)
 *
 * With neither: the initials.
 *
 *   ProfileCore.create({ T, esc, core, icon, db, stamp, me, theirs, wait, plain, sheet, crop, key, extra, serving, presence, gotTheirs })
 *     theirs(id) = the leaders' picture of a member; sheet(title, html) → { el, close }; crop = App.cropPhoto;
 *     key = where this device keeps the small pictures; extra() = more cards on "My profile";
 *     serving = ServingCore's parts for that page (serving-core.js); presence = the online dot (presence-core.js);
 *     gotTheirs(faces) = members only: keeps what config/faces has now, for theirs(id).
 */
(function () {
    'use strict';

    const BIO_MAX = 160;
    const FILE_MAX = 10 * 1024 * 1024;
    const PHOTO = { side: 320, most: 56000 };
    const FACE = { side: 96, most: 12000 };
    const TYPES = 'image/jpeg,image/png,image/webp';

    /** The kind of picture by its first bytes: the name of a file can say anything. */
    function kindOf(b) {
        const text = (from, to) => String.fromCharCode(...b.slice(from, to));
        if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
        if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'png';
        return text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP' ? 'webp' : '';
    }

    function image(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('picture'));
            img.src = src;
        });
    }

    /** The picture as a JPEG of that many pixels, saved lighter until it fits the server's limit. */
    function shrink(img, { side, most }) {
        const c = document.createElement('canvas');
        c.width = side;
        c.height = side;
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, side, side);
        for (let q = 0.84; q > 0.1; q -= 0.12) {
            const url = c.toDataURL('image/jpeg', q);
            if (url.length <= most) return url;
        }
        throw new Error('picture');
    }

    /** What is saved of a bio: no spaces around it, and no rows of empty lines. */
    const cleanBio = (text) => String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

    function create(o) {
        const { T, esc, core: B } = o;
        let own = {};
        let stop = null;
        let stopTheirs = null;
        let refused = 0;
        try { own = JSON.parse(localStorage.getItem(o.key) || '{}') || {}; } catch (_) { own = {}; }

        const keyOf = (id) => 'm' + Number(id);
        /** The member's own choice: a picture, '' for none, or null when nothing was chosen. */
        const chosen = (id) => (typeof own[keyOf(id)] === 'string' ? own[keyOf(id)] : null);
        const face = (id) => {
            const mine = chosen(id);
            return B.safeFace(mine !== null ? mine : o.theirs(id));
        };

        /** A round picture or the initials, with the class of the place it is in. It changes by itself when the member does. */
        function avatar(id, name, cls, initials) {
            const src = Number(id) ? face(id) : '';
            const letters = initials || B.initials(name);
            const mark = Number(id) ? ` data-face="${Number(id)}" data-letters="${esc(letters)}"` : '';
            return src ? `<img class="${cls}"${mark} src="${esc(src)}" alt="">` : `<span class="${cls}"${mark} aria-hidden="true">${esc(letters)}</span>`;
        }

        /** The picture itself: it can be in a round box, with the online dot (presence-core.js). */
        const pictureIn = (el) => (el.tagName === 'IMG' ? el : el.querySelector(':scope > img'));

        /** Every picture on the page that is no longer the newest one is put right, without drawing the page again. */
        function repaint() {
            document.querySelectorAll('[data-face]').forEach((el) => {
                const src = face(el.dataset.face);
                const img = pictureIn(el);
                if (src ? img && (img.getAttribute('src') === src || img.dataset.small === src) : !img) return;
                const box = document.createElement('div');
                box.innerHTML = avatar(el.dataset.face, '', el.className.replace(' pf-pic', ''), el.dataset.letters);
                el.replaceWith(box.firstChild);
            });
        }

        function keep(faces) {
            own = faces || {};
            try { localStorage.setItem(o.key, JSON.stringify(own)); } catch (_) { /* full: they are loaded again next time */ }
            repaint();
        }

        /** Hears the small pictures as long as the app is open. Older online rules refuse it: the leaders' pictures stay. */
        function start() {
            /* On every page, not only Home: the app can be opened again on any of them. */
            if (o.gotTheirs && !stopTheirs) {
                stopTheirs = o.db().doc('config/faces').onSnapshot((snap) => {
                    if (!snap.exists) return;
                    o.gotTheirs((snap.data() || {}).faces || {});
                    repaint();
                    showTheirs();
                }, (error) => { console.warn(error); stopTheirs = null; });
            }
            if (stop || Date.now() - refused < 60000) return;
            stop = o.db().doc('config/memberFaces').onSnapshot((snap) => { if (snap.exists) keep((snap.data() || {}).faces); },
                (error) => { console.warn(error); stop = null; refused = Date.now(); });
        }

        /** The member left, or somebody else signs in: nothing of it stays on this device. */
        function forget() {
            if (stop) stop();
            if (stopTheirs) stopTheirs();
            stop = null;
            stopTheirs = null;
            own = {};
            large.clear();
            try { localStorage.removeItem(o.key); } catch (_) { /* private mode */ }
        }

        /* The leaders' picture in full size, as long as the small one stays the same: id -> { small, photo }. */
        const large = new Map();
        const largeOf = (id) => {
            const hit = large.get(Number(id));
            return hit && hit.small === o.theirs(id) ? hit.photo : '';
        };
        /** Reads it when the member has no choice of their own. Older online rules or no copy yet: the small one stays. */
        async function readLarge(id, data) {
            const small = o.theirs(id);
            if (!o.gotTheirs || !small || !data || typeof data.photo === 'string' || largeOf(id)) return;
            try {
                const snap = await o.wait(o.db().doc('memberPhotos/' + keyOf(id)).get(), 12000);
                large.set(Number(id), { small, photo: B.safeFace(snap.exists && snap.data().photo) });
            } catch (error) {
                console.warn(error);
            }
        }

        const NONE = { photo: null, bio: '' };
        async function read(id) {
            const snap = await o.wait(o.db().doc('profiles/' + keyOf(id)).get(), 12000);
            return snap.exists ? Object.assign({}, NONE, snap.data()) : NONE;
        }

        /** change = { bio } or { photo, face }; both places in one batch, so they never differ. */
        async function save(change) {
            if (navigator.onLine === false) throw new Error('No internet connection. Try again.');
            const db = o.db();
            const key = keyOf(o.me().id);
            const batch = db.batch();
            const small = change.face;
            const words = change.bio !== undefined ? { bio: change.bio } : { photo: change.photo };
            batch.set(db.doc('profiles/' + key), Object.assign({ at: o.stamp() }, words), { merge: true });
            if (small !== undefined) batch.set(db.doc('config/memberFaces'), { faces: { [key]: small }, at: o.stamp() }, { merge: true });
            await o.wait(batch.commit(), 25000);
        }

        async function check(file) {
            const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
            if (!kindOf(bytes)) throw new Error(T('Only JPG, PNG or WebP pictures can be used. Choose another one.', 'JPG, PNG, o WebP lang ang puwede. Pumili ng iba.'));
            if (file.size > FILE_MAX) throw new Error(T('That picture is over 10 MB. Choose a smaller one.', 'Lampas sa 10 MB ang picture na iyan. Pumili ng mas maliit.'));
        }

        const cropWords = () => ({
            crop: T('Crop your picture', 'I-crop ang picture'), help: T('Drag to move. Pinch or use the slider to zoom.', 'I-drag para igalaw. I-pinch o gamitin ang slider para mag-zoom.'),
            stage: T('Picture. Drag to move it, pinch to zoom.', 'Picture. I-drag para igalaw, i-pinch para mag-zoom.'), rotate: T('Rotate', 'Paikutin'),
            cancel: T('Cancel', 'Huwag'), done: T('Done', 'Tapos na'), again: T('Crop again', 'I-crop ulit'), preview: T('Your new picture', 'Ang bago mong picture'),
            title: T('Save this picture?', 'I-save ang picture na ito?'), save: T('Save picture', 'I-save'),
            question: T('This is how members and leaders will see it.', 'Ganito ito makikita ng mga member at leader.'),
        });

        const problem = (error) => {
            if (error && error.code === 'permission-denied') return T('The online setup does not take profiles yet. Tell your leader.', 'Hindi pa tumatanggap ng profile ang online setup. Sabihin sa leader mo.');
            if (error && error.message === 'picture') return T('That picture can’t be opened. Choose another one.', 'Hindi mabuksan ang picture na iyan. Pumili ng iba.');
            return o.plain(error);
        };

        /* ------------------------------------------------- "My profile" */

        const page = { el: null, data: null, note: null, editing: false, busy: false, retry: null };
        const name = () => B.niceName(o.me().name);
        const big = (cls) => {
            const { id, name: raw } = o.me();
            const src = page.data && (typeof page.data.photo === 'string' ? B.safeFace(page.data.photo) : largeOf(id));
            return src && chosen(id) !== '' ? `<img class="${cls}" src="${esc(src)}" alt="">` : avatar(id, raw, cls);
        };

        /** "My profile" with the leaders' picture as it is now, in full size once both the small one and the profile are here. */
        async function showTheirs() {
            const { el, data } = page;
            await readLarge(o.me().id, data);
            const now = page.el === el && el && el.isConnected && el.querySelector('.pf-photo > .pf-face');
            if (now) now.outerHTML = big('pf-face');
        }

        function bioHtml() {
            const bio = (page.data && page.data.bio) || '';
            if (!page.editing) {
                return `<p class="pf-text${bio ? '' : ' is-empty'}">${bio ? esc(bio) : T('Nothing here yet. Write something short about yourself.', 'Wala pang laman. Magsulat ng maikli tungkol sa iyo.')}</p>
                    <button type="button" class="button-secondary pf-edit" data-pf="edit"${page.data ? '' : ' disabled'}>${bio ? T('Edit bio', 'I-edit ang bio') : T('Write a bio', 'Magsulat ng bio')}</button>`;
            }
            return `<form class="pf-form" data-pf-form><label class="sr-only" for="pf-bio">Bio</label>
                <textarea id="pf-bio" class="text-input" rows="4" maxlength="${BIO_MAX}" aria-describedby="pf-left">${esc(bio)}</textarea>
                <p class="help" id="pf-left">${left(bio)}</p>
                <div class="pf-buttons"><button type="submit" class="button">${T('Save', 'I-save')}</button>
                    <button type="button" class="button-secondary" data-pf="cancel">${T('Cancel', 'Huwag')}</button></div></form>`;
        }
        const left = (text) => T(`${BIO_MAX - text.length} letters left`, `${BIO_MAX - text.length} letra pa`);

        function draw() {
            if (!page.el || !page.el.isConnected) return;
            const n = page.note;
            page.el.innerHTML = `
                <div class="pf-note" role="status">${n ? `<p class="${n.bad ? 'is-bad' : n.wait ? 'is-wait' : 'is-ok'}">${esc(n.text)}</p>${n.bad && page.retry ? `<button type="button" class="button-secondary" data-pf="retry">${T('Try again', 'Subukan ulit')}</button>` : ''}` : ''}</div>
                <div class="pf-main">
                    <div class="pf-who"><button type="button" class="pf-photo" data-pf="photo" aria-label="${T('Change your picture', 'Palitan ang picture mo')}">${big('pf-face')}<span class="pf-cam" aria-hidden="true">${o.icon('camera')}</span></button>
                        <div class="pf-id"><h2 class="pf-name">${esc(name())}</h2>${o.presence.slot(o.me().id)}</div></div>
                    <section class="uh-card uh-pad pf-bio"><h3>Bio</h3>${bioHtml()}</section>
                    <button type="button" class="button-secondary pf-change" data-pf="photo">${T('Change picture', 'Palitan ang picture')}</button>
                </div>
                ${o.presence.choice('pf-narrow')}
                ${o.serving.slot('note', 'pf-narrow')}
                ${o.serving.slot('stats', 'pf-serving')}
                <div class="pf-side">${o.serving.slot('note', 'pf-wide')}${o.extra ? o.extra() : ''}${o.presence.choice('pf-wide')}
                    <p class="help pf-seen">${T('Your picture and bio are seen by all members and leaders who use the app.', 'Nakikita ng lahat ng member at leader na gumagamit ng app ang picture at bio mo.')}</p></div>`;
            page.el.classList.toggle('is-busy', page.busy);
            if (page.busy) page.el.querySelectorAll('.pf-main button, .pf-main textarea').forEach((el) => { el.disabled = true; });
        }

        /** Fills the page: at once with what this device has, then with what the server has. */
        async function show(el) {
            o.serving.fresh();
            Object.assign(page, { el, data: null, note: null, editing: false, busy: false, retry: null });
            draw();
            try {
                const data = await read(o.me().id);
                if (page.el === el && !page.busy) page.data = data;
            } catch (error) {
                if (page.el !== el) return;
                page.note = { bad: true, text: problem(error) };
                page.retry = () => show(el);
            }
            if (page.el !== el) return;
            draw();
            showTheirs();
        }

        async function send(change, done) {
            const { el } = page;
            Object.assign(page, { busy: true, note: { wait: true, text: T('Saving…', 'Sine-save…') }, retry: null });
            draw();
            try {
                await save(change);
                page.data = Object.assign({}, NONE, page.data, change, { was: undefined });
                if (change.face !== undefined) keep(Object.assign({}, own, { [keyOf(o.me().id)]: change.face }));
                page.editing = false;
                page.note = { text: done };
            } catch (error) {
                console.warn(error);
                page.note = { bad: true, text: problem(error) };
                /* What was cropped or typed is still here. */
                if (change.bio !== undefined) page.data = Object.assign({}, page.data, { bio: change.bio, was: (page.data && page.data.bio) || '' });
                page.retry = () => send(change, done);
            }
            page.busy = false;
            if (page.el === el) draw();
        }

        async function take(file) {
            page.note = null;
            page.retry = null;
            try {
                await check(file);
                const cropped = await o.crop(file, { ask: 'save', words: cropWords() });
                if (!cropped) return;
                const img = await image(cropped);
                await send({ photo: shrink(img, PHOTO), face: shrink(img, FACE) }, T('Your picture is saved.', 'Na-save ang picture mo.'));
            } catch (error) {
                console.warn(error);
                page.note = { bad: true, text: problem(error.code || error.message === 'picture' || /JPG|10 MB/.test(error.message) ? error : new Error('picture')) };
                draw();
            }
        }

        function choose() {
            const GALLERY = '<svg class="icon uh-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>';
            const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
            const pick = (mark, label, more) => `<label class="button-secondary button-block pf-pick">${mark}<span>${label}</span><input type="file" accept="${TYPES}"${more} data-pf-file></label>`;
            const s = o.sheet(T('Your picture', 'Picture mo'), `
                ${touch ? pick(o.icon('camera'), T('Take a picture', 'Kumuha ng picture'), ' capture="user"') : ''}
                ${pick(GALLERY, T('Choose a picture', 'Pumili ng picture'), '')}
                ${face(o.me().id) ? `<button type="button" class="button-ghost button-block pf-remove" data-pf="remove">${T('Remove picture', 'Alisin ang picture')}</button>` : ''}
                <p class="help">${T('JPG, PNG or WebP, up to 10 MB. You can crop it before it is saved.', 'JPG, PNG, o WebP, hanggang 10 MB. Puwede mo itong i-crop bago i-save.')}</p>`);
            s.el.addEventListener('change', (e) => {
                const file = e.target.matches('[data-pf-file]') && e.target.files && e.target.files[0];
                if (!file) return;
                s.close();
                take(file);
            });
            s.el.addEventListener('click', async (e) => {
                if (!e.target.closest('[data-pf="remove"]')) return;
                s.close();
                if (!(await o.confirm({
                    title: T('Remove your picture?', 'Alisin ang picture mo?'),
                    message: T('Everyone sees your initials instead. You can add a picture again at any time.', 'Initials mo na lang ang makikita ng lahat. Puwede kang maglagay ulit ng picture kahit kailan.'),
                    ok: T('Remove', 'Alisin'), cancel: T('Cancel', 'Huwag'), danger: true,
                }))) return;
                send({ photo: '', face: '' }, T('Your picture is removed.', 'Inalis na ang picture mo.'));
            });
        }

        /* ------------------------------------------- somebody's profile */

        /** Picture and bio of a member, from the line-up or a chat. */
        async function person(id, raw) {
            const s = o.sheet(esc(B.niceName(raw)), `<div class="pf-person">${avatar(id, raw, 'pf-face')}${o.presence.slot(id)}<p class="pf-text" role="status">${T('Loading…', 'Naglo-load…')}</p></div>`);
            const text = s.el.querySelector('.pf-text');
            try {
                const data = await read(id);
                await readLarge(id, data);
                const src = chosen(id) ? B.safeFace(data.photo) : chosen(id) === null ? largeOf(id) : '';
                if (src) s.el.querySelector('.pf-face').outerHTML = `<img class="pf-face" src="${esc(src)}" alt="">`;
                text.textContent = data.bio || T('No bio yet.', 'Wala pang bio.');
                text.classList.toggle('is-empty', !data.bio);
            } catch (error) {
                text.textContent = problem(error);
            }
        }

        document.addEventListener('click', async (e) => {
            const el = e.target instanceof Element ? e.target : null;
            const who = el && el.closest('[data-person]');
            if (who) { e.preventDefault(); person(who.dataset.person, who.dataset.name); return; }
            const act = el && page.el && page.el.contains(el) && el.closest('[data-pf]');
            if (!act || page.busy) return;
            const what = act.dataset.pf;
            if (what === 'photo') choose();
            if (what === 'retry' && page.retry) page.retry();
            if (what === 'edit' || what === 'cancel') {
                const typed = what === 'cancel' ? cleanBio(page.el.querySelector('#pf-bio').value) : '';
                const saved = page.data ? (page.data.was !== undefined ? page.data.was : page.data.bio) || '' : '';
                if (what === 'cancel' && typed !== saved && !(await o.confirm({
                    title: T('Discard what you typed?', 'Itapon ang isinulat mo?'), message: T('Your bio is not saved yet.', 'Hindi pa naka-save ang bio mo.'),
                    ok: T('Discard', 'Itapon'), cancel: T('Keep editing', 'Ituloy ang pagsulat'), danger: true,
                }))) return;
                if (!page.el || !page.el.isConnected) return;
                if (what === 'cancel' && page.data && page.data.was !== undefined) page.data = Object.assign({}, page.data, { bio: page.data.was, was: undefined });
                Object.assign(page, { editing: what === 'edit', note: null, retry: null });
                draw();
                const to = page.el.querySelector(what === 'edit' ? '#pf-bio' : '.pf-edit');
                to.focus();
                if (what === 'edit') to.setSelectionRange(to.value.length, to.value.length);
            }
        });
        document.addEventListener('input', (e) => { if (e.target.id === 'pf-bio') document.getElementById('pf-left').textContent = left(e.target.value); });
        document.addEventListener('submit', (e) => {
            if (!e.target.matches('[data-pf-form]')) return;
            e.preventDefault();
            e.stopPropagation();
            const bio = cleanBio(e.target.querySelector('textarea').value);
            send({ bio }, bio ? T('Your bio is saved.', 'Na-save ang bio mo.') : T('Your bio is removed.', 'Inalis na ang bio mo.'));
        }, true);

        return { chosen, face, avatar, pictureIn, repaint, start, forget, read, show, take, person, typing: () => page.editing || page.busy, redraw: draw };
    }

    window.ProfileCore = { create, BIO_MAX, cleanBio, kindOf, image, shrink, PHOTO };
}());
