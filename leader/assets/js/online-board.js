/*
 * 1.17 — members see what is happening (Kyle, 2026-12-23):
 *   - live board: for the next service, who can serve, who can't, who has not answered, and the
 *     line-up. Members see names and answers only; the reasons stay with the leaders.
 *   - notification bell: one list of announcements, new duties, replacement requests, messages
 *     (members) or answers, replacements and messages (leaders), with a count of what is new.
 *   - the whole schedule for the next 4 weeks.
 *   - announcements from the leaders, with a notification through the relay.
 *
 * Firestore
 *   board/{eventId}      published by the leader phone (addDocs) for the services of the next
 *                        4 weeks: { eventId, date, type, start, venue, status,
 *                        people: { m<memberId>: { n: name, s: 'Available'|'Unavailable'|null,
 *                        by: 'member'|'leader'|'list'|null } } }. A member's phone changes its own
 *                        entry right after an answer (markMine), so the board is live even while
 *                        no leader phone is open.
 *   announcements/{id}   { title, body, by, at, pinned }, written by a leader phone.
 * The rules for both are in firebase/firestore.rules (1.17). Older rules: the board and the
 * announcements are simply not shown.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, redirect, setFlash, field, layout, Session } = App;
    const icon = (name) => App.icon(name);
    const O = () => App.Online;
    const I = () => App.Online.internals;
    const B = () => window.BoardCore;
    const usher = () => !!(O() && O().usherMode());
    /* Member screens follow their Taglish/English choice; the leader's stay English. */
    const T = (en, tl) => (usher() && App.UsherLang ? App.UsherLang.t(en, tl) : en);
    const nice = (name) => B().niceName(name);
    const NEWS_MAX = 30;
    const TITLE_MAX = 80;
    const BODY_MAX = 1000;
    const docId = (eventId, memberId) => Number(eventId) + '_' + Number(memberId);
    if (typeof App.addIcons === 'function') {
        App.addIcons({
            megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1Z"/><path d="M15 8.5a4 4 0 0 1 0 7"/><path d="M18 6a7.5 7.5 0 0 1 0 12"/>',
            question: '<path d="M9 8.5a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 18h.01"/>',
            send: '<path d="m4 12 16-8-6 16-2.5-6.5L4 12Z"/><path d="m11.5 13.5 3-3"/>',
        });
    }

    let memberFaces = {};
    function ctx(me) {
        const u = usher();
        return {
            T, esc, today: I().todayIso(), me: me || 0,
            /* 1.17.1: photos. Leader: from this phone's database. Member: the small copies the leader phone shares. */
            face: u ? (id) => memberFaces['m' + id] || '' : (id) => { try { return App.photoUrl ? App.photoUrl(id) : ''; } catch (_) { return ''; } },
            links: u ? {
                schedule: '#/usher/schedule', news: '#/usher/news', inbox: '#/usher/inbox', home: '#/usher/home',
                proxy: (id) => '#/usher/home?proxy=' + encodeURIComponent(id), chat: (key) => '#/usher/chat?with=' + encodeURIComponent(key),
            } : {
                schedule: '#/schedule/index', news: '#/news/index', inbox: '#/inbox/index', home: '#/index',
                proxy: () => '#/proxies/index', chat: (key) => '#/chats/view?with=' + encodeURIComponent(key),
            },
        };
    }

    async function getQuiet(query, ms) {
        try {
            return await I().withTimeout(query.get(), ms || 10000);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw error;
            return query.get({ source: 'cache' });
        }
    }
    const list = (snap) => {
        const out = [];
        snap.forEach((d) => out.push(Object.assign({ id: d.id }, d.data())));
        return out;
    };

    /* ============================================================ LEADER */

    const accepted = (eventId) => (App.OnlineReply ? App.OnlineReply.accepted(eventId) : new Set());

    /** board/{eventId} for every open service of the next 4 weeks, from this phone's data. */
    function addDocs(docs) {
        const today = I().todayIso();
        const until = B().addDays(today, B().SCHEDULE_DAYS);
        const events = DB.all(`SELECT id, event_type, event_date, start_time, venue, status FROM events
            WHERE event_date >= :today AND event_date <= :until AND status NOT IN ('Cancelled', 'Completed')`, { today, until });
        if (!events.length) return;
        const active = DB.all("SELECT id, full_name FROM members WHERE status = 'Active' ORDER BY full_name");
        for (const e of events) {
            const people = {};
            for (const m of active) people['m' + m.id] = { n: String(m.full_name).slice(0, 80), s: null, by: null };
            const answers = DB.all(`SELECT av.member_id, av.status, av.set_by, m.full_name FROM availability av
                JOIN members m ON m.id = av.member_id WHERE av.event_id = :e`, { e: e.id });
            const said = accepted(e.id);
            for (const a of answers) {
                people['m' + a.member_id] = {
                    n: String(a.full_name).slice(0, 80),
                    s: a.status === 'Unavailable' ? 'Unavailable' : 'Available',
                    by: a.set_by === 'member' || said.has(Number(a.member_id)) ? 'member' : (a.set_by === 'leader' ? 'leader' : 'list'),
                };
                /* 1.21.1: only made assignable by "Mark everyone as Available": no answer yet. */
                if (a.status === 'Available' && people['m' + a.member_id].by === 'list') Object.assign(people['m' + a.member_id], { s: null, by: null });
            }
            docs.set('board/' + e.id, {
                eventId: e.id, date: e.event_date, type: e.event_type, start: e.start_time || null,
                venue: e.venue || '', status: e.status, people,
            });
        }
    }

    /** The next service as the board shows it, from this phone's own data (works offline). */
    function localBoard(eventId) {
        const e = DB.one('SELECT id, event_type, event_date, start_time, venue, status FROM events WHERE id = :id', { id: eventId });
        if (!e) return null;
        const people = {};
        for (const m of DB.all("SELECT id, full_name FROM members WHERE status = 'Active'")) people['m' + m.id] = { n: m.full_name, s: null, by: null };
        const reasons = new Map();
        const said = accepted(e.id);
        for (const a of DB.all(`SELECT av.member_id, av.status, av.reason, av.set_by, m.full_name FROM availability av
            JOIN members m ON m.id = av.member_id WHERE av.event_id = :e`, { e: e.id })) {
            const by = said.has(Number(a.member_id)) ? 'member' : a.set_by || 'list';
            people['m' + a.member_id] = a.status === 'Available' && by === 'list' ? { n: a.full_name, s: null, by: null } : { n: a.full_name, s: a.status, by };
            if (a.status === 'Unavailable' && a.reason) reasons.set(Number(a.member_id), a.reason);
        }
        const roster = DB.all(`SELECT a.member_id, m.full_name, r.role_name FROM assignments a
            JOIN event_roles er ON er.id = a.event_role_id JOIN roles r ON r.id = er.role_id JOIN members m ON m.id = a.member_id
            WHERE a.event_id = :e AND a.status IN ('Assigned', 'Served') ORDER BY er.display_order, a.id`, { e: e.id })
            .map((r) => ({ memberId: r.member_id, name: r.full_name, role: r.role_name }));
        const slots = DB.all(`SELECT er.required_count, r.role_name FROM event_roles er JOIN roles r ON r.id = er.role_id
            WHERE er.event_id = :e ORDER BY er.display_order, er.id`, { e: e.id })
            .map((r) => ({ role: r.role_name, need: Math.max(0, Number(r.required_count) || 0) }));
        return {
            ev: { id: e.id, type: e.event_type, date: e.event_date, start: e.start_time, venue: e.venue, status: e.status, roster, slots },
            board: { people }, reasons,
        };
    }

    /** 1.20: the services of the next 4 weeks for the AI helper's instant answers. No reasons go along. */
    function localFacts() {
        const today = I().todayIso();
        const events = [];
        const boards = new Map();
        for (const e of DB.all(`SELECT id, end_time FROM events WHERE event_date >= :today AND event_date <= :until
            ORDER BY event_date, start_time, id`, { today, until: B().addDays(today, B().SCHEDULE_DAYS) })) {
            const b = localBoard(e.id);
            events.push(Object.assign({}, b.ev, { id: Number(e.id), end: e.end_time || '' }));
            boards.set(Number(e.id), b.board);
        }
        return { events, boards, requests: [] };
    }

    /* --- 1.17.1: members' photos for the line-up (config/faces) --- */

    const FACE_PX = 64;
    const FACE_QUALITY = 0.6;
    const faceCache = new Map(); /* member id -> { stamp, url } */

    function thumb(row) {
        return new Promise((resolve) => {
            const url = URL.createObjectURL(new Blob([row.data], { type: row.mime_type }));
            const img = new Image();
            const done = (out) => { URL.revokeObjectURL(url); resolve(out); };
            img.onload = () => {
                try {
                    const side = Math.min(img.naturalWidth, img.naturalHeight);
                    const c = document.createElement('canvas');
                    c.width = FACE_PX;
                    c.height = FACE_PX;
                    c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, FACE_PX, FACE_PX);
                    done(c.toDataURL('image/jpeg', FACE_QUALITY));
                } catch (_) { done(''); }
            };
            img.onerror = () => done('');
            img.src = url;
        });
    }

    /**
     * Called by syncNow: small copies (64 px, about 2 KB) of the active members' photos in one shared doc,
     * written only when a photo changed (and again once a day, in case another leader phone replaced it).
     */
    async function publishFaces() {
        const db = I().fb.db;
        if (!db) return;
        const faces = {};
        for (const r of DB.all("SELECT p.member_id, p.updated_at FROM member_photos p JOIN members m ON m.id = p.member_id WHERE m.status = 'Active' ORDER BY p.member_id")) {
            const id = Number(r.member_id);
            let hit = faceCache.get(id);
            if (!hit || hit.stamp !== r.updated_at) {
                const row = DB.one('SELECT mime_type, data FROM member_photos WHERE member_id = :id', { id });
                hit = { stamp: r.updated_at, url: row ? await thumb(row) : '' };
                faceCache.set(id, hit);
            }
            if (hit.url) faces['m' + id] = hit.url;
        }
        const user = I().currentUser && I().currentUser();
        const key = 'ushering-faces-published-' + (user ? user.uid : '');
        const sig = String(JSON.stringify(faces).length) + ':' + Object.keys(faces).map((k) => k + faces[k].length + faces[k].slice(-12)).join(',');
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { saved = null; }
        if (saved && saved.sig === sig && Date.now() - saved.at < 24 * 3600 * 1000) return;
        await I().withTimeout(db.doc('config/faces').set({ faces, at: I().serverTime() }), 30000);
        try { localStorage.setItem(key, JSON.stringify({ sig, at: Date.now() })); } catch (_) { /* full */ }
    }

    /** A person's own word on a post: [tone, icon]. A leader's mark is not their word: they still have to accept. */
    function ownWord(v) {
        const said = B().answerOf(v);
        if (said === 'Unavailable') return ['no', 'x'];
        return said === 'Available' && v.by === 'member' ? ['ok', 'availability'] : ['wait', 'question'];
    }

    /** 1.24: for Assignments: memberId → { tone, mark, word, reason } in this service. */
    function postWords(eventId) {
        const b = localBoard(eventId);
        return (memberId) => {
            const [tone, mark] = ownWord(b && b.board.people['m' + Number(memberId)]);
            return { tone, mark, word: { ok: 'Accepted', no: 'Can’t serve', wait: 'No answer yet' }[tone], reason: (tone === 'no' && b.reasons.get(Number(memberId))) || '' };
        };
    }

    /**
     * 1.23: the line-up and the answers of the next service, for the leader's Dashboard. Same data as the
     * members' live board; who can't serve and why is one tap away, on Availability.
     */
    function dashboardLineup(eventId) {
        const b = localBoard(eventId);
        if (!b) return '';
        const c = ctx(0);
        const people = b.board.people;
        const person = (r) => {
            const [tone, mark] = ownWord(people['m' + Number(r.memberId)]);
            const word = { ok: 'Accepted', no: 'Can’t', wait: 'No answer' }[tone];
            const src = B().safeFace(c.face(Number(r.memberId)));
            const face = src ? `<img class="lineup-face" src="${esc(src)}" alt="">` : `<span class="lineup-face" aria-hidden="true">${esc(B().initials(r.name))}</span>`;
            return `<li class="lineup-person" data-tone="${tone}">${face}<span class="lineup-name">${esc(nice(r.name))}</span><span class="lineup-word">${word}</span><span class="lineup-mark">${icon(mark)}</span></li>`;
        };
        const posts = B().posts(b.ev).list.map((p) => {
            const open = p.need - p.people.length;
            return `<li class="lineup-post"><h3 class="lineup-role">${esc(p.role || 'Post')}</h3><ul class="lineup-people">${p.people.map(person).join('')}${open > 0
                ? `<li class="lineup-person is-open"><span class="lineup-face">${icon('plus')}</span><span class="lineup-name">${open} open place${open === 1 ? '' : 's'}</span></li>` : ''}</ul></li>`;
        }).join('');
        const g = B().groups(b.board, 0);
        const total = (list, label, tone, filter) => `<a class="answer-count" data-tone="${tone}" href="${esc(App.link('availability/index', { event_id: eventId, filter }))}"><span class="answer-count-n">${list.length}</span><span>${label}</span></a>`;
        return `${posts ? `<ul class="lineup">${posts}</ul>` : ''}
        ${g.yes.length + g.no.length + g.none.length ? `<div class="answer-counts" role="group" aria-label="Members’ answers">
            ${total(g.yes, 'Can serve', 'ok', 'available')}
            ${total(g.no, 'Can’t serve', 'no', 'unavailable')}
            ${total(g.none, 'No answer', 'wait', 'not_submitted')}
        </div>` : ''}`;
    }

    /* --- announcements (leader) --- */

    function signedInLeader() {
        const user = I().currentUser && I().currentUser();
        return !!(I().fb.db && user && !user.isAnonymous && I().onlineEnabled());
    }

    async function loadNews() {
        await O().ensureFirebase();
        const snap = await getQuiet(I().fb.db.collection('announcements').orderBy('at', 'desc').limit(NEWS_MAX));
        return list(snap);
    }

    const leaderName = () => {
        const u = Session.user;
        const name = (u && (u.fullName || u.full_name)) || 'Leader';
        return String(App.displayName ? App.displayName(name) : name).slice(0, 80);
    };

    route('news/index', async () => {
        let items = [];
        let problem = '';
        const ready = signedInLeader();
        if (ready) {
            try { items = await loadNews(); } catch (error) { console.warn(error); problem = error && error.code === 'permission-denied' ? 'Publish the 1.17 Firestore rules first (Online & notifications shows how).' : I().plain(error); }
        }
        const c = ctx(0);
        const row = (n) => {
            const body = String(n.body || '').trim();
            return `<li class="news-row" id="news-${esc(n.id)}">
                <div class="news-row-head">
                    <div class="dash-row-text"><h3 class="dash-row-title">${esc(n.title)}</h3>
                        <p class="dash-row-meta">${[n.pinned ? '<strong>Pinned</strong>' : '', esc(n.by || ''), esc(B().agoText(c, n.at))].filter(Boolean).join(' · ')}</p></div>
                    <button type="button" class="button-icon" data-news-menu="${esc(n.id)}" data-news-title="${esc(n.title)}" data-news-pinned="${n.pinned ? '1' : ''}" aria-haspopup="dialog" aria-label="Actions for ${esc(n.title)}">${icon('more')}</button>
                </div>
                ${body ? `<p class="news-row-body">${esc(body).replace(/\n/g, '<br>')}</p>` : ''}
            </li>`;
        };
        const posted = items.length
            ? `<ul class="card dash-rows">${B().sortNews(items).map(row).join('')}</ul>`
            : App.emptyState({ icon: 'megaphone', title: 'No announcements yet', text: 'What you post shows here, on the members’ home screen and in their notifications.' });
        return layout('Announcements', `
            <div class="page-header"><h1>Announcements</h1>
                <p class="page-desc">Tell every member at once: uniform, contribution, meetings. It shows on their home screen and in their notifications, and every joined member gets a notification.</p></div>
            ${!ready ? '<div class="notice-warn" role="status"><p>Sign in to the online account first. <a href="#/online/index">Online &amp; notifications</a></p></div>' : ''}
            ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
            ${ready ? `<button type="button" class="button button-block" id="news-new" aria-controls="news-form" aria-expanded="false">${icon('plus')}<span>New announcement</span></button>
            <form method="post" class="card bd-compose" id="news-form" data-action="news/post" hidden>
                <label for="news-title">Title</label>
                <input id="news-title" name="title" type="text" maxlength="${TITLE_MAX}" required placeholder="Uniform payment">
                <label for="news-body">Message</label>
                <textarea id="news-body" name="body" maxlength="${BODY_MAX}" placeholder="Php 250 for the pink/peach uniform, due the first week of January classes."></textarea>
                <label class="check-row bd-pin-row"><input type="checkbox" name="pinned" value="1"><span>Pin to the top</span></label>
                <button type="submit" class="button button-block" data-busy-label="Posting…">${icon('send')}<span class="button-label">Post and notify members</span></button>
                <button type="button" class="button-ghost button-block" id="news-cancel">Cancel</button>
            </form>` : ''}
            ${ready && !problem ? `<section class="news-posted">
                <div class="dash-section-head"><h2>Posted</h2>${items.length ? `<span>${items.length}</span>` : ''}</div>
                ${posted}
            </section>` : ''}`, { parent: 'index' });
    });

    /** "New announcement" and the form take each other's place; what was typed stays after Cancel. */
    function showNewsForm(open) {
        const button = document.getElementById('news-new');
        const form = document.getElementById('news-form');
        if (!button || !form) return;
        button.hidden = open;
        button.setAttribute('aria-expanded', String(open));
        form.hidden = !open;
        (open ? document.getElementById('news-title') : button).focus();
    }

    function openNewsMenu(button) {
        const { newsMenu: id, newsTitle: title, newsPinned: pinned } = button.dataset;
        App.openSheet({
            title,
            id: 'news-sheet',
            html: `<div class="overflow-list">
            <form method="post" data-action="news/pin"><input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="pinned" value="${pinned ? '0' : '1'}">
                <button type="submit" class="overflow-item">${icon('star')}<span class="action-label">${pinned ? 'Unpin' : 'Pin to top'}</span></button></form>
            <form method="post" data-action="news/delete" data-confirm="Members will no longer see this announcement." data-confirm-title="Delete announcement?" data-confirm-ok="Delete" data-confirm-danger><input type="hidden" name="id" value="${esc(id)}">
                <button type="submit" class="overflow-item is-danger">${icon('trash')}<span class="action-label">Delete</span></button></form>
        </div>`,
        });
    }

    document.addEventListener('click', (event) => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest('#news-new')) showNewsForm(true);
        else if (event.target.closest('#news-cancel')) showNewsForm(false);
        else {
            const menu = event.target.closest('[data-news-menu]');
            if (menu) openNewsMenu(menu);
        }
    });

    route('news/post', async ({ post }) => {
        try {
            if (!signedInLeader()) throw new Error('Sign in to the online account first.');
            const title = String(post.title || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
            const body = String(post.body || '').replace(/\r\n/g, '\n').trim().slice(0, BODY_MAX);
            if (!title) throw new Error('Write a title.');
            const ref = I().fb.db.collection('announcements').doc();
            await I().withTimeout(ref.set({ title, body, by: leaderName(), at: I().serverTime(), pinned: post.pinned === '1' }), 20000);
            let sent = { ok: false };
            if (App.OnlineAvail) sent = await App.OnlineAvail.callRelay('announce', ref.id).catch(() => ({ ok: false }));
            setFlash('success', sent.ok ? `Posted. ${sent.sent || 0} phone${sent.sent === 1 ? '' : 's'} notified.` : 'Posted. Members see it in the app (notifications need relay 1.17).');
            bell.cache = null;
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
        }
        return redirect('news/index');
    }, { post: true });

    route('news/pin', async ({ post }) => {
        try {
            const id = field(post.id);
            if (!/^[A-Za-z0-9]{1,40}$/.test(id)) throw new Error('Not found.');
            const ref = I().fb.db.doc('announcements/' + id);
            const snap = await I().withTimeout(ref.get(), 15000);
            if (!snap.exists) throw new Error('Not found.');
            const v = snap.data();
            /* The rules want the time of the change: a pinned one moves to the top again. */
            await I().withTimeout(ref.set({ title: v.title, body: v.body || '', by: v.by || leaderName(), at: I().serverTime(), pinned: post.pinned === '1' }), 15000);
            setFlash('success', post.pinned === '1' ? 'Pinned to the top.' : 'Unpinned.');
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
        }
        return redirect('news/index');
    }, { post: true });

    route('news/delete', async ({ post }) => {
        try {
            const id = field(post.id);
            if (!/^[A-Za-z0-9]{1,40}$/.test(id)) throw new Error('Not found.');
            await I().withTimeout(I().fb.db.doc('announcements/' + id).delete(), 15000);
            setFlash('success', 'Deleted.');
            bell.cache = null;
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
        }
        return redirect('news/index');
    }, { post: true });

    /* --- notification list (leader) --- */

    const leaderStore = () => B().store(window.localStorage, 'ushering-inbox-leader');

    /* Messages and announcements are read from Firebase at most once a minute for the bell. */
    async function leaderRemote(fresh) {
        if (!signedInLeader()) return { chats: [], news: [] };
        if (!fresh && bell.cache && Date.now() - bell.at < 60000) return bell.cache;
        const [chats, news] = await Promise.all([
            App.OnlineChat && App.OnlineChat.unreadChats ? App.OnlineChat.unreadChats().catch(() => []) : [],
            loadNews().catch(() => []),
        ]);
        bell.cache = { chats, news };
        bell.at = Date.now();
        return bell.cache;
    }

    /** all: for the page (every item); without it, the newest 40, which the bell counts. */
    async function leaderFeed(fresh, all) {
        const c = ctx(0);
        const items = [];
        const since = B().addDays(c.today, -14);
        const rows = DB.all(`SELECT av.event_id, av.member_id, av.status, av.reason, av.submitted_at, m.full_name, e.event_type, e.event_date
            FROM availability av JOIN members m ON m.id = av.member_id JOIN events e ON e.id = av.event_id
            WHERE av.set_by = 'member' AND av.submitted_at >= :since AND e.event_date >= :yesterday
            ORDER BY av.submitted_at DESC LIMIT ${all ? 1000 : 40}`, { since, yesterday: B().addDays(c.today, -1) });
        for (const r of rows) {
            items.push({
                key: `av:${r.event_id}:${r.member_id}:${r.status}:${r.submitted_at}`, at: B().ms(r.submitted_at),
                icon: r.status === 'Unavailable' ? '✕' : '✓',
                title: `${nice(r.full_name)} ${r.status === 'Unavailable' ? 'can’t serve' : 'can serve'}`,
                text: `${r.event_type} · ${B().dateText(c, r.event_date)}${r.reason ? ' · ' + r.reason : ''}`,
                href: App.link('availability/index', { event_id: r.event_id }),
                answer: { eventId: r.event_id, type: r.event_type, date: r.event_date, name: nice(r.full_name), can: r.status !== 'Unavailable', reason: r.reason || '' },
            });
        }
        const px = App.OnlineProxy && App.OnlineProxy._state ? Array.from(App.OnlineProxy._state.requests.values()) : [];
        for (const r of px) {
            if (!r || r.date < c.today || !DB.value('SELECT 1 FROM events WHERE id = :e', { e: Number(r.eventId) })) continue;
            const at = B().ms(r.at);
            if (r.status === 'open') items.push({ key: `px:${r.id}:open:${at}`, at, icon: '🙋', title: `${nice(r.memberName)} needs a replacement`, text: `${r.role || ''} · ${r.eventType || ''}`, href: '#/proxies/index' });
            else if (r.status === 'named') items.push({ key: `px:${r.id}:named`, at, icon: '❗', title: `Confirm: ${nice(r.proxyName)} for ${nice(r.memberName)}`, text: `${r.role || ''} · ${r.eventType || ''}`, href: '#/proxies/index' });
            else if (r.status === 'accepted' || r.status === 'done') items.push({ key: `px:${r.id}:ok`, at, icon: '🤝', title: `${nice(r.proxyName)} takes ${nice(r.memberName)}’s post`, text: `${r.role || ''} · ${r.eventType || ''}`, href: '#/proxies/index' });
        }
        if (App.OnlineReply) items.push(...App.OnlineReply.feed());
        const remote = await leaderRemote();
        {
            for (const ch of remote.chats) {
                items.push({ key: `chat:${ch.id}:${B().ms(ch.at)}`, at: B().ms(ch.at), icon: '💬', title: 'Message from ' + ch.name, text: String(ch.text || '').slice(0, 120), href: c.links.chat(ch.other) });
            }
        }
        {
            for (const n of remote.news) {
                if (Date.now() - B().ms(n.at) > 30 * 86400000) continue;
                items.push({ key: 'news:' + n.id, at: B().ms(n.at), icon: '📣', title: 'Announcement: ' + n.title, text: `by ${n.by || 'a leader'}`, href: '#/news/index' });
            }
        }
        items.sort((a, b) => b.at - a.at);
        return all ? items : items.slice(0, 40);
    }

    /* What was new when the page opened keeps its dot when the page is drawn again right after. */
    let justNew = { at: 0, keys: new Set() };

    /* The key says what an item is: [starts with, icon, tone, group]. */
    const INBOX_KINDS = [
        [/^rp:.*:no:/, 'x', 'no', 'todo'],
        [/^rp:.*:yes$/, 'check', 'ok', 'done'],
        [/^rp:/, 'swap', '', 'todo'],
        [/^px:.*:ok$/, 'check', 'ok', 'done'],
        [/^px:/, 'swap', '', 'todo'],
        [/^chat:/, 'message', '', 'todo'],
        [/^news:/, 'megaphone', '', 'news'],
    ];

    /** 1.29: what needs the leader first, then the answers per service, then the rest. */
    function leaderInboxHtml(items, isNew) {
        const c = ctx(0);
        if (!items.length) {
            return App.emptyState({ icon: 'bell', title: 'Nothing new', text: 'Members’ answers, replacements, messages and announcements show here.' });
        }
        const mark = (iconName, tone, fresh) => `<span class="dash-row-icon inbox-icon"${tone ? ` data-tone="${tone}"` : ''}>${icon(iconName)}${fresh ? '<i class="inbox-dot"></i>' : ''}</span>`;
        const words = (title, meta, fresh) => `<span class="dash-row-text"><span class="dash-row-title">${esc(title)}${fresh ? '<span class="sr-only"> (new)</span>' : ''}</span><span class="dash-row-meta">${esc(meta)}</span></span>`;
        const declined = [];
        const groups = { todo: [], done: [], news: [] };
        const services = new Map();
        for (const i of items) {
            if (i.answer) {
                const a = i.answer;
                if (!services.has(a.eventId)) services.set(a.eventId, { id: a.eventId, type: a.type, date: a.date, at: i.at, href: i.href, can: [], cant: [], fresh: false });
                const s = services.get(a.eventId);
                (a.can ? s.can : s.cant).push(a);
                if (isNew(i.key)) s.fresh = true;
                continue;
            }
            const [, iconName, tone, group] = INBOX_KINDS.find(([re]) => re.test(i.key)) || [null, 'bell', '', 'done'];
            const fresh = isNew(i.key);
            /* Someone who can't take a post comes before offers and messages. */
            (tone === 'no' ? declined : groups[group]).push(`<li><a class="dash-row" href="${esc(i.href)}">${mark(iconName, tone, fresh)}${words(i.title.replace(/^Announcement: /, ''), [i.text, B().agoText(c, i.at)].filter(Boolean).join(' · '), fresh)}${icon('chevron')}</a></li>`);
        }
        /* The next service first; a past one last. */
        const past = (s) => (s.date < c.today ? 1 : 0);
        const answers = Array.from(services.values()).sort((a, b) => past(a) - past(b) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((s) => {
            const key = 'inbox:' + s.id;
            const open = App.OnlineReply && App.OnlineReply.parts.isOpen(key);
            const counts = [s.can.length ? `${s.can.length} can serve` : '', s.cant.length ? `${s.cant.length} can’t serve` : '', B().agoText(c, s.at)].filter(Boolean).join(' · ');
            return `<li><details class="inbox-answers" data-fold="${esc(key)}"${open ? ' open' : ''}>
                <summary class="dash-row">${mark(s.can.length ? 'check' : 'x', s.can.length ? 'ok' : 'no', s.fresh)}${words(`${s.type} · ${B().dateText(c, s.date)}`, counts, s.fresh)}${icon('chevron')}</summary>
                <div class="inbox-names">
                    ${s.cant.length ? `<h3>Can’t serve</h3><ul>${s.cant.map((a) => `<li>${esc(a.name)}${a.reason ? ` <span>· ${esc(a.reason)}</span>` : ''}</li>`).join('')}</ul>` : ''}
                    ${s.can.length ? `<h3>Can serve</h3><p>${esc(s.can.map((a) => a.name).join(', '))}</p>` : ''}
                    <a class="button-secondary" href="${esc(s.href)}">Open Availability</a>
                </div>
            </details></li>`;
        });
        const section = (title, rows, count) => (rows.length ? `<section class="inbox-group"><div class="dash-section-head"><h2>${title}</h2>${count ? `<span>${rows.length}</span>` : ''}</div><ul class="card dash-rows">${rows.join('')}</ul></section>` : '');
        return `<div class="inbox-groups">${section('Needs you', declined.concat(groups.todo), true)}${section('Answers', answers)}${section('Replacements found', groups.done)}${section('Announcements', groups.news)}</div>`;
    }

    route('inbox/index', async () => {
        const st = leaderStore();
        const items = await leaderFeed(true, true);
        const kept = Date.now() - justNew.at < 60000 ? justNew.keys : new Set();
        const news = new Set(items.map((i) => i.key).filter((key) => kept.has(key) || !st.isSeen(key)));
        justNew = { at: Date.now(), keys: news };
        const html = leaderInboxHtml(items, (key) => news.has(key));
        st.markAll(items.map((i) => i.key));
        bell.count = 0;
        return layout('Notifications', `
            <div class="page-header"><h1>Notifications</h1>
                <p class="page-desc">What needs you first, then members’ answers and announcements.</p></div>
            ${html}`, { parent: 'index' });
    });

    /* ============================================================ MEMBER */

    function info() { return I().usherInfo(); }

    /** After an answer: the member's own entry on the board of each of these services. Best effort. */
    async function markMine(eventIds, status) {
        const me = info();
        if (!me || !eventIds || !eventIds.length) return;
        const db = I().fb.db;
        const key = 'm' + Number(me.memberId);
        await Promise.all(eventIds.slice(0, 40).map(async (eventId) => {
            try {
                const ref = db.doc('board/' + Number(eventId));
                const snap = await I().withTimeout(ref.get(), 8000);
                if (!snap.exists) return;
                const old = (snap.data().people || {})[key];
                if (old && old.by === 'leader') return;
                const n = String((old && old.n) || me.name || 'Member').slice(0, 80);
                await I().withTimeout(ref.update({ ['people.' + key]: status ? { n, s: status, by: 'member' } : { n, s: null, by: null } }), 8000);
            } catch (error) {
                /* Older rules or no board yet: the leader phone puts the answer on the board when it publishes. */
                console.warn(error);
            }
        }));
    }

    /** Coming services, their boards and the announcements, for the member screens. */
    async function loadShared() {
        const db = I().fb.db;
        const today = I().todayIso();
        const until = B().addDays(today, B().SCHEDULE_DAYS);
        const [evSnap, boardSnap, newsSnap, facesSnap] = await Promise.all([
            getQuiet(db.collection('events').where('date', '>=', today).where('date', '<=', until).orderBy('date').limit(40)).catch(() => null),
            getQuiet(db.collection('board').where('date', '>=', today).limit(40)).catch(() => null),
            getQuiet(db.collection('announcements').orderBy('at', 'desc').limit(NEWS_MAX)).catch(() => null),
            getQuiet(db.doc('config/faces')).catch(() => null),
        ]);
        if (facesSnap && facesSnap.exists) memberFaces = (facesSnap.data() || {}).faces || {};
        const events = evSnap ? list(evSnap).map((e) => Object.assign(e, { id: Number(e.id) })) : [];
        const boards = new Map(boardSnap ? list(boardSnap).map((b) => [Number(b.id), b]) : []);
        const news = newsSnap ? list(newsSnap) : [];
        /* known: the services that exist; null when they could not be read. */
        return { events, boards, news, known: evSnap ? new Set(events.map((e) => e.id)) : null };
    }

    const memberStore = () => B().store(window.localStorage, 'ushering-inbox-member');

    /** Home screen parts: the bell count, the newest announcement and the live board. */
    let homeShown = '';

    function homeCard(me, events, boards, requests) {
        const c = ctx(me.memberId);
        const next = B().nextEvent(events, c.today);
        const v = B().withProxies(next, next ? boards.get(Number(next.id)) : null, requests);
        const action = `<div class="bd-actions"><a class="button-secondary" href="#/usher/schedule">${icon('calendar')}<span class="button-label">${T('Full schedule (4 weeks)', 'Buong schedule (4 linggo)')}</span></a></div>`;
        return B().boardCard(c, v.ev, v.board, { action });
    }

    /** 1.17.1: called by the open home page when it hears a change: only the board is drawn again. */
    function redrawHome(me, events, boards, requests) {
        const el = document.querySelector('#app .bd-card');
        if (el) B().swapCard(el, homeCard(me, events, new Map(boards.map((b) => [Number(b.id), b])), requests));
    }

    async function usherHome(me, duties, events, requests, answers) {
        let shared = { events: [], boards: new Map(), news: [] };
        try { shared = await loadShared(); } catch (error) { console.warn(error); }
        const c = ctx(me.memberId);
        /* The home screen loads the member's answers only when they have duties. */
        let mine = answers;
        if ((!mine || !mine.size) && App.OnlineAvail && App.OnlineAvail.loadAnswers) mine = await App.OnlineAvail.loadAnswers(me).catch(() => new Map());
        const feed = await memberFeed(me, { duties, events, requests, answers: mine, news: shared.news, known: shared.known });
        bell.count = memberStore().unread(feed);
        homeShown = B().homeSig(shared.events, me.memberId);
        const card = homeCard(me, shared.events, shared.boards, requests);
        return {
            top: B().newsCard(c, shared.news) + card,
            known: shared.known || null,
            count: bell.count,
        };
    }

    async function memberFeed(me, src) {
        const c = ctx(me.memberId);
        let chats = [];
        if (App.OnlineChat && App.OnlineChat.unreadChats) chats = await App.OnlineChat.unreadChats().catch(() => []);
        const reqs = src.requests ? Array.from(src.requests.values ? src.requests.values() : src.requests) : [];
        const calls = App.OnlineReply ? await App.OnlineReply.core.feedCalls() : [];
        return B().usherFeed(c, Object.assign({ calls, me: me.memberId, chats: chats.map((x) => Object.assign({ unread: true }, x)), requests: reqs }, src), memberStore());
    }

    function memberGuard() {
        const me = info();
        if (!me || !usher()) return null;
        return me;
    }

    route('usher/schedule', async () => {
        const me = memberGuard();
        if (!me) return redirect('usher/join');
        let body;
        try {
            await I().withTimeout(O().ensureFirebase(), 15000);
            const shared = await loadShared();
            body = B().scheduleHtml(ctx(me.memberId), shared.events, shared.boards);
        } catch (error) {
            console.warn(error);
            body = `<div class="notice-danger" role="alert"><p>${esc(I().plain(error))}</p></div>`;
        }
        return I().usherPage(T('Schedule', 'Schedule'), `
            <h1 class="recovery-title">${T('Schedule', 'Schedule')}</h1>
            <p class="form-help">${T('Every service of the next 4 weeks, who serves where, and how many can serve.', 'Lahat ng service sa susunod na 4 na linggo, kung sino ang naka-assign, at ilan ang puwede.')}</p>
            ${body}`, { back: 'usher/home', bell: true });
    }, { public: true });

    route('usher/news', async () => {
        const me = memberGuard();
        if (!me) return redirect(usher() ? 'usher/join' : 'news/index');
        let body;
        try {
            await I().withTimeout(O().ensureFirebase(), 15000);
            const shared = await loadShared();
            body = B().newsListHtml(ctx(me.memberId), shared.news);
        } catch (error) {
            console.warn(error);
            body = `<div class="notice-danger" role="alert"><p>${esc(I().plain(error))}</p></div>`;
        }
        return I().usherPage(T('Announcements', 'Mga anunsyo'), `
            <h1 class="recovery-title">${T('Announcements', 'Mga anunsyo')}</h1>
            ${body}`, { back: 'usher/home', bell: true });
    }, { public: true });

    route('usher/inbox', async () => {
        const me = memberGuard();
        if (!me) return redirect('usher/join');
        let body;
        try {
            await I().withTimeout(O().ensureFirebase(), 15000);
            const db = I().fb.db;
            const [dutySnap, shared, requests, answers] = await Promise.all([
                getQuiet(db.collection('assignments').where('memberId', '==', me.memberId)),
                loadShared(),
                App.OnlineProxy ? App.OnlineProxy.loadToday().catch(() => new Map()) : new Map(),
                App.OnlineAvail && App.OnlineAvail.loadAnswers ? App.OnlineAvail.loadAnswers(me).catch(() => new Map()) : new Map(),
            ]);
            const duties = list(dutySnap);
            const events = new Map(shared.events.map((e) => [Number(e.id), e]));
            const feed = await memberFeed(me, { duties, events, requests, answers, news: shared.news, known: shared.known });
            const st = memberStore();
            body = B().inboxHtml(ctx(me.memberId), feed, st);
            st.markAll(feed.map((i) => i.key));
            bell.count = 0;
        } catch (error) {
            console.warn(error);
            body = `<div class="notice-danger" role="alert"><p>${esc(I().plain(error))}</p></div>`;
        }
        return I().usherPage(T('Notifications', 'Mga abiso'), `
            <h1 class="recovery-title">${T('Notifications', 'Mga abiso')}</h1>
            ${body}`, { back: 'usher/home', bell: true });
    }, { public: true });

    /* ============================================================== BELL */

    const bell = { count: 0, cache: null, at: 0, running: false };

    /** The bell for the band (members) or the top bar (leaders). */
    function bellHtml(cls) {
        return B().bellHtml(ctx(0), bell.count, cls);
    }

    /** Leader: count what is new after each page, without slowing the page down. */
    async function refreshLeaderBell() {
        if (bell.running || usher() || !Session.user) return;
        bell.running = true;
        try {
            const items = await leaderFeed();
            bell.count = leaderStore().unread(items);
            B().setBell(document, ctx(0), bell.count);
        } catch (error) {
            console.warn(error);
        } finally {
            bell.running = false;
        }
    }
    let bellTimer = null;
    document.addEventListener('ushering-render', () => {
        if (usher()) { B().setBell(document, ctx(0), bell.count); return; }
        clearTimeout(bellTimer);
        bellTimer = setTimeout(() => { refreshLeaderBell(); }, 400);
    });

    App.OnlineBoard = { addDocs, localFacts, dashboardLineup, postWords, markMine, usherHome, publishFaces, homeShown: () => homeShown, redrawHome, bellHtml, loadShared, leaderFeed, memberFeed, _bell: bell, docId };
}());
