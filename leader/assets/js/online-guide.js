/*
 * 1.58: the guide for each post in the Android app: usher/guide (members) and guide/index (leaders, who can
 * change every part). The words and the usher's page are guide-core.js (the same file as web/guide.js).
 * The page is drawn from the phone at once, so it also opens where there is no internet.
 */
(function () {
    'use strict';

    const App = window.App;
    const Core = window.GuideCore;
    const DB = window.DB;
    const { esc, route, redirect, layout, setFlash } = App;
    const O = () => App.Online;
    const I = () => App.Online.internals;
    const icon = (name) => App.icon(name);
    const usher = () => !!(O() && O().usherMode());
    const T = (en, tl) => (App.UsherLang ? App.UsherLang.t(en, tl) : en);

    App.addIcons({ guide: Core.ICON });

    const guide = Core.create({
        T, esc, icon, lang: () => (App.UsherLang ? App.UsherLang.lang() : 'en'), store: 'ushering-guide', guideHref: '#/usher/guide', newHref: '#/usher/new',
        db: async () => { await I().withTimeout(O().ensureFirebase(), 15000); return I().fb.db; },
    });
    const href = (role) => '#/usher/guide' + (role ? '?post=' + encodeURIComponent(role) : '');

    /* ------------------------------------------------------------- members */

    route('usher/guide', async ({ query }) => {
        if (!usher()) return redirect('usher/join');
        const role = String(query.post || '').slice(0, 80);
        const title = T('Post guide', 'Gabay sa post');
        guide.refresh().then((changed) => {
            const box = document.querySelector('[data-uh-page="guide"]');
            if (changed && box && box.getAttribute('data-role') === role) guide.redraw(box, role);
        }).catch((e) => console.warn(e));
        return I().usherPage(title, `<div class="uh-home" data-uh-page="guide" data-role="${esc(role)}">${guide.page(role)}</div>`, { back: 'usher/home', bandTitle: title });
    }, { public: true });

    /** 1.60: what a new usher reads before the first duty. */
    route('usher/new', async () => {
        if (!usher()) return redirect('usher/join');
        const title = T('For new ushers', 'Para sa bagong usher');
        guide.refresh().then((changed) => {
            const box = document.querySelector('[data-uh-page="new"]');
            if (changed && box) box.innerHTML = guide.newPage();
        }).catch((e) => console.warn(e));
        return I().usherPage(title, `<div class="uh-home" data-uh-page="new">${guide.newPage()}</div>`, { back: 'usher/home', bandTitle: title });
    }, { public: true });
    guide.newBack(() => { location.hash = '#/usher/home'; });

    /* ------------------------------------------------------------- leaders */

    function signedIn() {
        const user = I().currentUser && I().currentUser();
        return !!(I().fb.db && user && !window.AccountCore.isMember(user) && I().onlineEnabled());
    }

    /** Every part, in order: the three for all, then each post of the ministry. */
    function parts() {
        const saved = guide.saved();
        const names = { before: 'Before the service', during: 'During the service', after: 'After the service' };
        const list = Core.GENERAL.map((key) => ({ key, name: names[key] }));
        for (const p of Core.posts(saved)) list.push({ key: p.key, name: p.name, post: true });
        for (const r of DB.all("SELECT role_name FROM roles WHERE is_active = 1 AND category = 'Ushering Post' ORDER BY id")) {
            const key = Core.keyOf(r.role_name);
            const known = list.find((p) => p.key === key);
            if (known) known.name = r.role_name;
            else list.push({ key, name: r.role_name, post: true });
        }
        for (const key of Object.keys(Core.NEW)) list.push({ key, name: Core.NEW[key][0], fresh: true });
        return list.map((p) => Object.assign(p, { words: Core.part(saved, p.key) }));
    }

    route('guide/index', async () => {
        let problem = '';
        await I().withTimeout(O().ensureFirebase(), 15000).catch(() => {});
        const ready = signedIn();
        if (ready) {
            try { await I().withTimeout(guide.refresh(), 15000); } catch (error) {
                console.warn(error);
                problem = error && error.code === 'permission-denied' ? 'Publish the 1.58 Firestore rules first. Until then ushers see the guide below, but it can’t be changed.' : I().plain(error);
            }
        }
        const can = ready && !problem;
        const card = (p, i) => {
            const w = p.words;
            const [first, ...rest] = w ? Core.steps(w.tl || w.en) : [];
            const all = w ? (p.post ? rest : [first, ...rest]) : [];
            return `<section class="card gd-edit" aria-labelledby="gd-${i}"><h3 id="gd-${i}">${esc(p.name)}</h3>
                ${!w ? '<p>No guide yet. Ushers on this post only see what every post does.</p>' : `${p.post ? `<p class="gd-lead" lang="tl">${esc(first)}</p>` : ''}
                <div lang="tl">${Core.listHtml(all, esc)}</div>`}
                ${can ? `<details><summary>${w ? 'Change' : 'Write the guide'}<span class="sr-only">: ${esc(p.name)}</span></summary>
                <form method="post" data-action="guide/save"><input type="hidden" name="key" value="${esc(p.key)}"><input type="hidden" name="name" value="${p.post ? esc(p.name) : ''}">
                    <p class="form-help">One step on each line.${p.post ? ' The first line says what the post is for.' : ''}${p.fresh ? ' To give a line a title, write it first with a colon: “Monday: Check the schedule.”' : ''}</p>
                    <label for="gd-tl-${i}">Taglish</label>
                    <textarea id="gd-tl-${i}" name="tl" lang="tl" maxlength="${Core.MAX}" required>${esc(w ? w.tl : '')}</textarea>
                    <label for="gd-en-${i}">English</label>
                    <textarea id="gd-en-${i}" name="en" maxlength="${Core.MAX}">${esc(w ? w.en : '')}</textarea>
                    <p class="form-help">For ushers who chose English. Leave it empty to show them the Taglish text.</p>
                    <button type="submit" class="button button-block" data-busy-label="Saving…">Save</button></form>
                ${w && w.own ? `<form method="post" data-action="guide/reset" data-confirm="${Core.PARTS[p.key] ? 'Your changes to this part are replaced by the text the app came with.' : 'Ushers on this post will only see what every post does.'}" data-confirm-title="${Core.PARTS[p.key] ? 'Use the original text?' : 'Remove this guide?'}" data-confirm-ok="${Core.PARTS[p.key] ? 'Use the original' : 'Remove'}" data-confirm-danger><input type="hidden" name="key" value="${esc(p.key)}">
                    <button type="submit" class="button-ghost button-block">${Core.PARTS[p.key] ? 'Use the original text' : 'Remove this guide'}</button></form>` : ''}</details>` : ''}
            </section>`;
        };
        const list = parts();
        return layout('Post guide', `
            <div class="page-header"><h1>Post guide</h1>
                <p class="page-desc">What ushers do before, during and after the service. They open it from their duty with “Ano ang gagawin ko?”. New ushers also get a page to read before their first duty.</p></div>
            ${!ready ? '<div class="notice-warn" role="status"><p>To change the guide, sign in to the online account first. <a href="#/online/index">Online &amp; notifications</a></p></div>' : ''}
            ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
            <div class="gd-page"><div class="gd-col"><div class="dash-section-head"><h2>Each post</h2></div>${list.map((p, i) => (p.post ? card(p, i) : '')).join('')}
            <div class="dash-section-head"><h2>For new ushers</h2></div>${list.map((p, i) => (p.fresh ? card(p, i) : '')).join('')}</div>
            <div class="gd-col"><div class="dash-section-head"><h2>For every post</h2></div>${list.map((p, i) => (p.post || p.fresh ? '' : card(p, i))).join('')}</div></div>`, { parent: 'index' });
    });

    /** Changes one part online: value = its words, or null = back to the built-in ones. */
    async function write(key, value) {
        if (!signedIn()) throw new Error('Sign in to the online account first.');
        const stamp = I().serverTime();
        const by = I().currentUser().uid;
        /* Only this part is sent, so two leaders who change different parts keep both. */
        await I().withTimeout(I().fb.db.doc('config/guide').set({ parts: { [key]: value || window.firebase.firestore.FieldValue.delete() }, at: stamp, by }, { merge: true }), 20000);
        const next = Object.assign({}, guide.saved());
        if (value) next[key] = value; else delete next[key];
        guide.keep(next);
    }
    const goodKey = (key) => Core.GENERAL.includes(key) || !!Core.NEW[key] || (/^post:./.test(key) && key.length <= 90);

    route('guide/save', async ({ post }) => {
        try {
            const key = String(post.key || '');
            if (!goodKey(key)) throw new Error('Not found.');
            const before = Core.part(guide.saved(), key);
            const tl = Core.clean(post.tl);
            const en = Core.clean(post.en);
            if (!tl) throw new Error('Write the Taglish text.');
            await write(key, { tl, en, name: String(post.name || '').slice(0, 80) });
            const old = before && en && tl !== before.tl && en === before.en;
            setFlash('success', old ? 'Saved. The English text is still the old one: change it too, or leave it empty.' : 'Saved. Ushers see it the next time they open the guide.');
        } catch (error) {
            console.warn(error);
            setFlash('error', error && error.code === 'permission-denied' ? 'Not saved. Publish the 1.58 Firestore rules first.' : I().plain(error));
        }
        return redirect('guide/index');
    }, { post: true });

    route('guide/reset', async ({ post }) => {
        try {
            const key = String(post.key || '');
            if (!goodKey(key)) throw new Error('Not found.');
            await write(key, null);
            setFlash('success', Core.PARTS[key] ? 'The original text is back.' : 'Removed.');
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
        }
        return redirect('guide/index');
    }, { post: true });

    App.OnlineGuide = { newCard: guide.newCard, link: (role) => guide.link(href(role)), menuEntry: () => `<a class="button-secondary button-block" href="${href()}" data-sheet-close>${icon('guide')}<span class="button-label">${T('Guide for each post', 'Gabay sa bawat post')}</span></a>
        <a class="button-secondary button-block" href="#/usher/new" data-sheet-close>${icon('user')}<span class="button-label">${T('For new ushers', 'Para sa bagong usher')}</span></a>` };
}());
