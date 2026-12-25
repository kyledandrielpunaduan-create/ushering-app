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
    const T = (en, tl) => App.UsherLang.t(en, tl);
    const usher = () => O().usherMode();
    const PENDING_KEY = 'ushering-pending-photo-member';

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
    });

    /** For the pictures of the leader app's own lists: they change by themselves too. */
    const mark = (id, letters) => (Number(id) ? ` data-face="${Number(id)}" data-letters="${esc(letters)}"` : '');

    route('usher/profile', async () => {
        if (!usher() || !I().usherInfo()) return redirect('usher/join');
        const words = T('My profile', 'Profile ko');
        return I().usherPage(words, '<div class="uh-home pf-page" data-uh-page="profile" data-pf-page></div>', { bell: true, tab: 'profile', hello: words });
    }, { public: true });

    /* ------------------------------------------- the leader's Member page */

    /** The bio, and the picture in its full size. */
    async function fill() {
        for (const box of document.querySelectorAll('[data-bio-of]')) {
            const id = Number(box.dataset.bioOf);
            box.removeAttribute('data-bio-of');
            try {
                const data = await core.read(id);
                const src = core.chosen(id) ? window.BoardCore.safeFace(data.photo) : '';
                const img = src && document.querySelector(`.profile-avatar-button [data-face="${id}"]`);
                if (img && img.tagName === 'IMG') { img.dataset.small = core.face(id); img.src = src; }
                box.querySelector('p').textContent = data.bio || '';
                box.hidden = !data.bio;
            } catch (error) {
                console.warn(error); // offline, or older online rules: the page is as before
            }
        }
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
        if (I().fb.db && user && (usher() ? info && info.uid === user.uid : !user.isAnonymous)) core.start();
        if (I().fb.db) fill();
        const page = document.querySelector('#app [data-pf-page]');
        if (page && !page.firstChild) {
            O().ensureFirebase().catch((error) => console.warn(error)).then(async () => {
                if (!page.isConnected) return;
                core.start();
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

    document.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.matches('[data-pf-file]')) { try { localStorage.setItem(PENDING_KEY, 'me'); } catch (_) { /* private mode */ } }
    });
    document.addEventListener('change', (event) => {
        if (event.target.matches('[data-pf-file]')) { try { localStorage.removeItem(PENDING_KEY); } catch (_) { /* private mode */ } }
    }, true);

    App.Profiles = Object.assign(core, { mark, removed, clean, takePending });
}());
