/*
 * Members' own picture and bio in the Android app and the leader app (1.53). What they are, and "My profile"
 * itself, is in profile-core.js; here it is connected to the pages of this app.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, redirect, icon } = App;
    const O = () => App.Online;
    const I = () => O().internals;
    const usher = () => O().usherMode();
    const T = (en, tl) => (usher() ? App.UsherLang.t(en, tl) : en); // the leader's pages are always in English
    const PENDING_KEY = 'ushering-pending-photo-member';

    const serving = window.ServingCore.create({
        T, esc, icon, key: 'ushering-my-serving',
        pill: (tone, text) => App.OnlineHome.pill(tone, text),
        day: (date) => App.OnlineHome.day(date),
        today: () => I().todayIso(),
        db: () => I().fb.db,
        me: () => (usher() ? Number((I().usherInfo() || {}).memberId) || 0 : 0),
    });

    /* The online dot (presence-core.js). A leader sees the members' dots and has none. */
    const presence = window.PresenceCore.create({
        T, styles: { group: 'usher-lang', button: 'usher-lang-btn' },
        db: () => I().fb.db,
        rt: () => I().realtime(),
        uid: () => { const u = I().currentUser && I().currentUser(); return (u && u.uid) || ''; },
        me: () => (usher() ? Number((I().usherInfo() || {}).memberId) || 0 : 0),
        leader: () => !usher(),
        wait: (promise, ms) => I().withTimeout(promise, ms),
    });

    const core = window.ProfileCore.create({
        T, esc, icon, core: window.BoardCore,
        key: 'ushering-member-faces',
        db: () => I().fb.db,
        stamp: () => I().serverTime(),
        me: () => { const i = I().usherInfo() || {}; return { id: Number(i.memberId), name: i.name }; },
        theirs: (id) => (usher() ? App.OnlineBoard.faces()['m' + Number(id)] : App.leaderPhotoUrl(Number(id))),
        wait: (promise, ms) => I().withTimeout(promise, ms),
        plain: (error) => I().plain(error),
        sheet: (title, html) => ({ el: App.openSheet({ title, id: 'profile-sheet', className: 'uh-menu pf-sheet', html }), close: () => App.closeSheet() }),
        crop: (file, options) => App.cropPhoto(file, options),
        confirm: (options) => App.confirm(options),
        serving,
        presence,
        gotTheirs: (faces) => { if (usher()) App.OnlineBoard.faces(faces); },
    });

    /** For the pictures of the leader app's own lists: they change by themselves too. */
    const mark = (id, letters) => (Number(id) ? ` data-face="${Number(id)}" data-letters="${esc(letters)}"` : '');

    route('usher/profile', async () => {
        if (!usher() || !I().usherInfo()) return redirect('usher/join');
        const words = T('My profile', 'Profile ko');
        return I().usherPage(words, '<div class="uh-home pf-page" data-uh-page="profile" data-pf-page></div>', { bell: true, tab: 'profile', hello: words });
    }, { public: true });

    /* ------------------------------------------- the leader's Member page */

    /* Followed while the Member page is open, so a change shows by itself. */
    let followed = [];
    function follow(box, path, draw) {
        let last;
        /* With metadata: when there is nothing online, a page opened again hears that only as "no longer from the cache". */
        const off = I().fb.db.doc(path).onSnapshot({ includeMetadataChanges: true }, (snap) => {
            if (!box.isConnected || (!snap.exists && snap.metadata.fromCache)) return;
            const now = JSON.stringify(snap.data() || null);
            if (now !== last && draw(snap) !== false) last = now;
        }, (error) => console.warn(error)); // older online rules: the page is as before
        followed.push({ box, off });
    }

    /** The bio, and the picture in its full size. */
    function drawBio(box, id, data) {
        const src = core.chosen(id) ? window.BoardCore.safeFace(data.photo) : '';
        const face = src && document.querySelector(`.profile-avatar-button [data-face="${id}"]`);
        const img = face && core.pictureIn(face);
        if (img) { img.dataset.small = core.face(id); img.src = src; }
        box.querySelector('p').textContent = data.bio || '';
        box.hidden = !data.bio;
    }

    function fill() {
        followed = followed.filter((x) => x.box.isConnected || x.off());
        for (const box of document.querySelectorAll('[data-bio-of]')) {
            const id = Number(box.dataset.bioOf);
            box.removeAttribute('data-bio-of');
            follow(box, 'profiles/m' + id, (snap) => drawBio(box, id, snap.data() || {}));
        }
        for (const box of document.querySelectorAll('[data-note-of]')) {
            const note = { id: Number(box.dataset.noteOf), first: box.dataset.first, box };
            box.removeAttribute('data-note-of');
            /* Not while it is being edited: saving then tells what another leader wrote (editNote). */
            follow(box, 'memberNotes/m' + note.id, (snap) => (document.getElementById('note-sheet') ? false : drawNote(note, noteText(snap))));
        }
    }

    /* The note the member reads. It is separate from "Notes", which only leaders see. */
    const NOTE_MOST = 300;
    const noteRef = (id) => I().fb.db.doc('memberNotes/m' + id);
    const noteText = (snap) => (snap.exists && snap.data().text) || '';

    function drawNote(note, text) {
        note.text = text;
        note.box.innerHTML = `<h2 class="profile-notes-title">Director’s note for ${esc(note.first)}</h2>
            <p class="form-help pf-note-who">${esc(note.first)} and the leaders see this. It is not the bio: only ${esc(note.first)} can write that.</p>
            ${text ? '<p class="profile-bio"></p>' : ''}<button type="button" class="button-secondary">${text ? 'Edit' : 'Write a note'}</button>`;
        if (text) note.box.querySelector('.profile-bio').textContent = text;
        note.box.querySelector('button').addEventListener('click', () => editNote(note));
        note.box.hidden = false;
    }

    function editNote(note) {
        const left = (n) => `${NOTE_MOST - n} characters left`;
        const sheet = App.openSheet({
            title: `Director’s note for ${note.first}`, id: 'note-sheet', className: 'pf-note-sheet',
            html: `<form data-guard data-stays><label class="sr-only" for="note-text">Note</label><textarea id="note-text" rows="4" maxlength="${NOTE_MOST}" aria-describedby="note-left note-help">${esc(note.text)}</textarea>
                <p class="form-help" id="note-left">${left(note.text.length)}</p>
                <p class="form-help" id="note-help">${esc(note.first)} and the leaders see this in the app. Leave it empty to remove it.</p>
                <div class="notice-danger" role="alert" hidden></div>
                <button type="submit" class="button button-block">Save note</button></form>`,
        });
        const form = sheet.querySelector('form');
        const area = form.querySelector('textarea');
        const problem = form.querySelector('[role="alert"]');
        area.focus();
        area.addEventListener('input', () => { form.querySelector('#note-left').textContent = left(area.value.length); });
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            event.stopPropagation();
            const button = form.querySelector('.button');
            const text = area.value.replace(/\r\n?/g, '\n').trim();
            if (!text && note.text && !(await App.confirm({ title: 'Remove this note?', message: `${note.first} and the other leaders will no longer see it.`, ok: 'Remove', danger: true }))) return;
            button.disabled = true;
            problem.hidden = true;
            try {
                if (navigator.onLine === false) throw new Error('No internet connection. Try again.');
                await I().withTimeout(I().fb.db.runTransaction(async (t) => {
                    const now = noteText(await t.get(noteRef(note.id)));
                    if (now !== note.text) {
                        note.text = now;
                        throw new Error(now ? `Another leader changed this note to: “${now}” Save again to use yours.` : 'Another leader removed this note. Save again to use yours.');
                    }
                    if (text) t.set(noteRef(note.id), { text, by: I().currentUser().uid, at: I().serverTime() });
                    else t.delete(noteRef(note.id));
                }), 20000);
                form.removeAttribute('data-dirty');
                App.closeSheet();
                drawNote(note, text);
                App.toast(text ? 'Note saved.' : 'Note removed.', { kind: 'success' });
            } catch (error) {
                console.warn(error);
                problem.textContent = error.code === 'permission-denied' ? 'The online setup does not take these notes yet. Publish the newest Firestore rules first.' : I().plain(error);
                problem.hidden = false;
                button.disabled = false;
            }
        }, true);
    }

    /*
     * A deleted member's picture and bio go too, but only when "Undo" is long gone: the ids wait here, and the next
     * publish after ten minutes takes them away.
     */
    const GONE_KEY = 'ushering-profiles-gone';
    const gone = () => { try { return JSON.parse(localStorage.getItem(GONE_KEY) || '[]') || []; } catch (_) { return []; } };
    const setGone = (list) => { try { localStorage.setItem(GONE_KEY, JSON.stringify(list)); } catch (_) { /* full */ } };
    const removed = (id) => setGone(gone().filter((x) => x.id !== Number(id)).concat({ id: Number(id), at: Date.now() }));
    async function clean() {
        const list = gone().filter((x) => !DB.value('SELECT 1 FROM members WHERE id = :id', { id: x.id })); // back again: undone
        const due = list.filter((x) => Date.now() - x.at > 10 * 60000);
        for (const x of due) {
            if (core.chosen(x.id) !== null) await I().withTimeout(I().fb.db.doc('config/memberFaces').update({ ['faces.m' + x.id]: window.firebase.firestore.FieldValue.delete() }), 15000);
            await I().withTimeout(I().fb.db.doc('profiles/m' + x.id).delete(), 15000);
            await I().withTimeout(I().fb.db.doc('memberNotes/m' + x.id).delete(), 15000);
            await presence.drop(null, x.id);
        }
        setGone(list.filter((x) => !due.includes(x)));
    }

    /* ------------------------------------------------------------- start */

    /** Android closed the app while the camera was open: "My profile" opens again with that picture. */
    let pending = null;
    let checked = false;
    function takePending(blob) {
        pending = blob;
        if (App.currentRoute().path === 'usher/profile') onRender(); else App.navigate('usher/profile');
        return true;
    }

    function onRender() {
        const user = I().currentUser && I().currentUser();
        const info = usher() ? I().usherInfo() : null;
        if (I().fb.db && user && (usher() ? info && info.uid === user.uid : !window.AccountCore.isMember(user))) {
            core.start();
            presence.start();
            if (usher()) serving.start();
        }
        if (I().fb.db) fill();
        const page = document.querySelector('#app [data-pf-page]');
        if (page && !page.firstChild) {
            O().ensureFirebase().catch((error) => console.warn(error)).then(async () => {
                if (!page.isConnected) return;
                core.start();
                presence.start();
                serving.start();
                await core.show(page);
                if (pending) { const blob = pending; pending = null; core.take(blob); }
            });
        }
        if (usher() && !checked) {
            checked = true;
            try { if (localStorage.getItem(PENDING_KEY) === 'me') App.checkPendingPhoto(); } catch (_) { /* private mode */ }
        }
    }
    document.addEventListener('ushering-render', onRender);
    document.addEventListener('ushering-online-ready', onRender); // the page on the screen may be older than the connection

    document.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.matches('[data-pf-file]')) { try { localStorage.setItem(PENDING_KEY, 'me'); } catch (_) { /* private mode */ } }
    });
    document.addEventListener('change', (event) => {
        if (event.target.matches('[data-pf-file]')) { try { localStorage.removeItem(PENDING_KEY); } catch (_) { /* private mode */ } }
    }, true);

    App.MyServing = serving;
    App.Presence = presence;
    App.Profiles = Object.assign(core, { mark, removed, clean, takePending });
}());
