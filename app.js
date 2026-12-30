/*
 * Ushering Ministry web app: for ushers whose phone is an iPhone (or any phone without the APK).
 * The usher joins once with the invite code from a leader, sees their duties, and can turn on
 * notifications (iPhone: iOS 16.4 or newer, opened from the Home Screen).
 * The leader's Android app writes assignments/{id}, events/{id} and invites/{code};
 * this app reads its own duties and keeps ushers/{uid} (push token) up to date.
 * Since web-1.8 (same as the Android 1.8 usher screens) it also lets the usher say whether
 * they can serve (availability/{eventId}_{memberId}, away/{id}) and chat with one other
 * person (chats/{a}__{b}); the leaders / the other person get a notification through the
 * relay (Cloudflare Worker) whose address the leader saved in config/relay.
 * Since web-1.14, on the service day: find someone to take my place (proxies/{assignmentId}),
 * in the app or with a Messenger link that ends in #proxy=<assignmentId>.
 * Since web-1.18, on a computer (window 1024 px or wider) the same screens get a wide layout:
 * a menu on the left, chats beside the open chat, a calendar for the days away. The look is in
 * desktop.css, which a phone does not apply; the parts here that need it check wide.matches.
 * Since web-1.19 the AI helper (#ask, ask.js) answers questions through the relay, when it is on;
 * since web-1.20 the common ones are answered here, from the schedule, also offline.
 * Since web-1.22 a phone gets the Home, tabs and menu of the Android app (home.js, home.css); a
 * computer keeps the layout of web-1.18 and does not apply home.css.
 * Since web-1.35 Home opens at once with what it showed last (showSaved), while the schedule is loaded again.
 */
(function () {
    'use strict';

    const APP_VERSION = 'web-1.54';
    const VERSION_KEY = 'usher-web-version';
    const REASONS = ['Work', 'Sick', 'Out of town', 'Family', 'Other'];
    const NOTE_MAX = 120;
    const DAYS_AHEAD = 60;
    const MAX_AWAY_DAYS = 120;
    const TEXT_MAX = 1000;
    const KEY = /^[ml][A-Za-z0-9]{1,40}$/;
    const STORE = 'usher-web';
    const TOKEN_KEY = 'usher-web-token';
    /* web-1.35: what Home showed last, and the small photos in it (see showSaved). */
    const HOME_KEY = 'usher-web-home';
    const FACES_KEY = 'usher-web-faces';
    const NET_MS = 15000;
    const ANDROID_APP_ID = '1:1029249194602:android:09f08bdf9fa6f58c980813';

    const cfg = window.USHER_WEB_CONFIG || {};
    const main = document.getElementById('main');
    let fb = null;
    let flash = null;
    let pendingCode = '';
    let busy = false;
    let screen = 'home';
    let installPrompt = null;
    /* 1.11 (review N2): the result of an answer, shown inside the card that was tapped. */
    let note = null;
    /* web-1.18: the wide layout. #availability is the home screen that shows only the questions there. */
    const wide = window.matchMedia('(min-width: 1024px)');
    let chatCount = 0;
    /* web-1.26, phone: the chats as last loaded { uid, key, chats, people }, and who the open chat is with { key, name }. */
    let chatsKept = null;
    let chatWith = null;
    let unanswered = 0;
    let sideHtml = '';

    /* 1.11: the usher picks Taglish or English (same choice and wording as the Android usher screens). */
    const LANG_KEY = 'ushering-usher-lang';
    function lang() {
        let v = null;
        try { v = localStorage.getItem(LANG_KEY); } catch (_) { /* private mode */ }
        return v === 'en' || v === 'tl' ? v : 'tl';
    }
    const T = (en, tl) => (lang() === 'tl' && tl ? tl : en);
    /* web-1.52: the guide for each post (guide.js, the same file as in the Android app). */
    const guide = window.GuideCore.create({
        T, esc, lang: () => lang(), icon: (name) => HV.icon(name), store: 'usher-web-guide', guideHref: '#guide', newHref: '#new',
        db: async () => { await withTimeout(ensureFirebase().ready, NET_MS); return ensureFirebase().db; },
    });
    guide.newBack(() => { location.hash = ''; });
    const guideHref = (role) => '#guide' + (role ? '=' + encodeURIComponent(role) : '');
    /* web-1.22: the members' Home on a phone (home.js). */
    const HV = window.HomeView && window.BoardCore ? window.HomeView.create({ T, esc, core: window.BoardCore, today: () => todayIso(), me: () => load() || {}, noteLine: () => SV.slot('hero'), guideLink: (role) => guide.link(guideHref(role)), joinLink: () => joinLink(), avatar: (id, name, cls) => PF.avatar(id, name, cls) }) : null;
    const onPhone = () => !!HV && !wide.matches;
    const REASON_TL = { Work: 'Trabaho', Sick: 'May sakit', 'Out of town': 'Wala sa bayan', Family: 'Pamilya', Other: 'Iba pa' };
    function reasonLabel(text) {
        const raw = String(text || '');
        if (lang() !== 'tl') return raw;
        const k = Object.keys(REASON_TL).find((r) => raw === r || raw.startsWith(r + ': '));
        return k ? REASON_TL[k] + raw.slice(k.length) : raw;
    }
    function langSwitch() {
        const cur = lang();
        const b = (v, label) => `<button type="button" class="lang-btn" data-act="lang" data-lang="${v}" aria-pressed="${cur === v}">${label}</button>`;
        return `<div class="lang" role="group" aria-label="${T('Language', 'Wika')}"><span class="lang-label">${T('Language', 'Wika')}:</span>${b('tl', 'Taglish')}${b('en', 'English')}</div>`;
    }

    /* web-1.40: light, dark, or as this device. Only on this device; index.html applies it before the first paint. */
    function themeSwitch() {
        const cur = window.themeChoice.get();
        const b = (v, label) => `<button type="button" class="lang-btn" data-act="theme" data-theme-pref="${v}" aria-pressed="${cur === v}">${label}</button>`;
        return `<div class="lang" role="group" aria-label="${T('Theme', 'Kulay ng app')}"><span class="lang-label">${T('Theme', 'Kulay')}:</span>${b('system', 'System')}${b('light', 'Light')}${b('dark', 'Dark')}</div>`;
    }

    /* ---------------------------------------------------------------- helpers */

    function esc(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function load() {
        try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (_) { return null; }
    }
    function save(v) {
        try {
            if (v) localStorage.setItem(STORE, JSON.stringify(v));
            else {
                [STORE, HOME_KEY, FACES_KEY].forEach((k) => localStorage.removeItem(k));
                PF.forget();
                faces = {};
                SV.forget();
                PR.forget();
            }
        } catch (_) { /* private mode */ }
    }
    function withTimeout(promise, ms, message) {
        let timer;
        return Promise.race([
            promise,
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message || 'No internet connection. Try again.')), ms); }),
        ]).finally(() => clearTimeout(timer));
    }
    /* web-1.27: on a phone the same problem in the member's own language, as on Android (1.42). */
    const PROBLEM_TL = [
        [/^No internet connection\. Joining/, 'Walang internet. Kailangan ng internet para sumali.'],
        [/^No internet connection/, 'Walang internet. Subukan ulit kapag may internet na.'],
        [/^You don’t have access/, 'Walang access ang phone na ito sa schedule. Humingi ng bagong code sa leader mo.'],
        [/^That code was already used/, 'Nagamit na ang code na iyan. Humingi ng bagong code sa leader mo.'],
        [/^That code is not right/, 'Mali ang code. I-check ito, o humingi ng bagong code sa leader mo.'],
        [/^That is a leader code/, 'Code iyan ng leader. Humingi ng code para sa usher.'],
        [/^This app is not set up/, 'Hindi pa naka-set up ang app na ito. Sabihin sa leader mo.'],
        [/^Something went wrong/, 'May naging problema. Subukan ulit.'],
    ];
    function plain(error) {
        const code = error && error.code ? String(error.code) : '';
        let text = (error && error.message) || 'Something went wrong. Try again.';
        if (code.includes('network') || code === 'unavailable') text = 'No internet connection. Try again.';
        else if (code.includes('permission-denied')) text = 'You don’t have access to the schedule. Ask your leader for a new code.';
        const found = onPhone() && PROBLEM_TL.find(([re]) => re.test(text));
        return found ? T(text, found[1]) : text;
    }
    function normalizeCode(v) {
        return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    }
    function showCode(c) {
        return c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c;
    }
    function todayIso() {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function parseDate(iso) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    }
    function dayText(iso) {
        const d = parseDate(iso);
        if (!d) return iso || '';
        const t = parseDate(todayIso());
        const diff = Math.round((d - t) / 86400000);
        const DAYS_TL = ['Linggo', 'Lunes', 'Martes', 'Miyerkules', 'Huwebes', 'Biyernes', 'Sabado'];
        if (diff === 0) return T('Today', 'Ngayong araw');
        if (diff === 1) return T('Tomorrow', 'Bukas');
        if (diff === -1) return T('Yesterday', 'Kahapon');
        if (diff > 1 && diff < 7) return lang() === 'tl' ? 'Sa ' + DAYS_TL[d.getDay()] : d.toLocaleDateString(undefined, { weekday: 'long' });
        return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    }
    function shortDate(iso) {
        const d = parseDate(iso);
        return d ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : (iso || '');
    }
    function timeText(t) {
        const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
        if (!m) return '';
        const h = +m[1];
        return (h % 12 || 12) + ':' + m[2] + (h < 12 ? ' AM' : ' PM');
    }
    function isIos() {
        return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    }
    function isStandalone() {
        return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
    }
    function pushReady() {
        return !!(cfg.vapidKey && cfg.firebase && cfg.firebase.appId);
    }
    function pushSupported() {
        return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    }

    /* ---------------------------------------------------------------- firebase */

    function ensureFirebase() {
        if (fb) return fb;
        if (!window.firebase || !cfg.firebase || !cfg.firebase.projectId) throw new Error('This app is not set up yet. Tell your leader.');
        const options = Object.assign({}, cfg.firebase);
        if (!options.appId) options.appId = ANDROID_APP_ID;
        const app = firebase.initializeApp(options);
        const auth = app.auth();
        const db = app.firestore();
        if (cfg.emulator) {
            auth.useEmulator(cfg.emulator.auth);
            db.useEmulator(cfg.emulator.firestoreHost, cfg.emulator.firestorePort);
        }
        const persisted = db.enablePersistence({ synchronizeTabs: true }).catch(() => { /* another tab or not supported */ });
        const ready = new Promise((resolve) => {
            const stop = auth.onAuthStateChanged((user) => { stop(); resolve(user); });
        });
        fb = { app, auth, db, ready: Promise.all([persisted, ready]) };
        fb.ready.then(startShared);
        return fb;
    }
    function ts() {
        return firebase.firestore.FieldValue.serverTimestamp();
    }

    async function joinWithCode(code) {
        const { auth, db, ready } = ensureFirebase();
        await withTimeout(ready, NET_MS);
        let user = auth.currentUser;
        if (!user) user = (await withTimeout(auth.signInAnonymously(), NET_MS, 'No internet connection. Joining needs the internet once.')).user;
        let invite;
        try {
            invite = await withTimeout(db.doc('invites/' + code).get({ source: 'server' }), NET_MS);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw new Error('That code was already used. Ask your leader for a new code.');
            throw error;
        }
        if (!invite.exists) throw new Error('That code is not right. Check it, or ask your leader for a new code.');
        const v = invite.data();
        if (v.role === 'leader') throw new Error('That is a leader code. Leaders use the Android app. Ask for an usher code.');
        if (v.claimedBy && v.claimedBy !== user.uid) throw new Error('That code was already used. Ask your leader for a new code.');
        const batch = db.batch();
        batch.update(db.doc('invites/' + code), { claimedBy: user.uid, claimedAt: ts() });
        batch.set(db.doc('ushers/' + user.uid), {
            memberId: v.memberId,
            memberName: v.memberName,
            code,
            joinedAt: ts(),
            pushToken: null,
            tokenAt: null,
            platform: 'web',
            appVersion: APP_VERSION,
        });
        await withTimeout(batch.commit(), NET_MS);
        openAsMember(user.uid, v);
        return v;
    }

    /* ---------------------------------------------------------------- username and password (web-1.50, account.js) */

    const DEVICE_KEY = 'usher-web-device';
    function deviceId() {
        let id = null;
        try { id = localStorage.getItem(DEVICE_KEY); } catch (_) { /* private mode */ }
        if (!id) {
            id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => b.toString(36).padStart(2, '0')).join('');
            try { localStorage.setItem(DEVICE_KEY, id); } catch (_) { /* private mode */ }
        }
        return id;
    }
    const AC = window.AccountCore.create({
        T, esc,
        auth: () => fb && fb.auth,
        db: () => ensureFirebase().db,
        now: ts,
        gone: () => firebase.firestore.FieldValue.delete(),
        emailCredential: (email, password) => firebase.auth.EmailAuthProvider.credential(email, password),
        timeout: (promise) => withTimeout(promise, NET_MS),
        relay: (path, body) => relayPost(path, body),
        device: deviceId,
        platform: 'web',
        version: () => APP_VERSION,
    });

    /** What this member picked is also kept online, under their member number: back after a new phone or a new code. */
    const settings = window.SettingsCore.create({
        storage: window.localStorage, now: ts, ref: (key) => ensureFirebase().db.doc('settings/' + key),
        key: () => { const info = load(); const user = fb && fb.auth.currentUser; return info && user && user.uid === info.uid ? 'm' + info.memberId : null; },
        fields: {
            lang: { get: () => localStorage.getItem(LANG_KEY), set: (v) => localStorage.setItem(LANG_KEY, v) },
            theme: { get: () => localStorage.getItem('ushering-theme'), set: (v) => { window.themeChoice.set(v); window.applyTheme(); } },
            inbox: { get: () => { const v = localStorage.getItem('usher-web-inbox'); return v ? window.SettingsCore.joinRead(v, '{}') : null; }, set: (v) => localStorage.setItem('usher-web-inbox', v), join: window.SettingsCore.joinRead },
        },
        changed: (names) => {
            const at = document.activeElement;
            if (names.includes('lang') && !busy && !document.querySelector('dialog[open]') && !(at && /^(INPUT|TEXTAREA)$/.test(at.tagName))) show();
        },
    });
    settings.start();

    const accountName = () => (fb ? AC.username() : '');
    function joinLink() {
        const name = accountName();
        return `${name ? `<p class="uh-join-foot">${T(`Signed in as ${esc(name)}. The code is added to this username.`, `Naka-sign in bilang ${esc(name)}. Idadagdag ang code sa username na ito.`)}</p>` : ''}
            <button type="button" class="button-secondary button-block" data-act="to-signin">${T('I have a username: sign in', 'May username na ako: mag-sign in')}</button>`;
    }
    let accountFirst = false;
    const accountPage = (title, html) => render(`<div class="uh-home uh-join uh-account"><h1>${title}</h1>${langSwitch()}${accountFirst ? '' /* "Welcome" waits for Home */ : flashHtml()}${html}</div>`);
    let signingIn = false;
    function signInScreen(problem, typed) {
        signingIn = true;
        accountPage(T('Sign in as an usher', 'Mag-sign in bilang usher'), `<form data-account="signin" class="uh-card" novalidate>${AC.signInFields(typed, problem)}</form>
            ${AC.forgotHtml()}
            <button type="button" class="button-ghost button-block" data-act="to-code">${T('I have an invite code', 'May invite code ako')}</button>`);
    }
    async function accountScreen(info, problem, typed) {
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
        } catch (error) {
            problem = plain(error);
        }
        if (screen !== 'account') return;
        const name = accountName();
        accountPage(name ? T('My username and password', 'Username at password ko') : T('Make a username and password', 'Gumawa ng username at password'),
            `${name ? `<p class="uh-card uh-account-name">${T('Your username:', 'Username mo:')} <strong>${esc(name)}</strong></p>` : ''}
            <form data-account="${name ? 'change' : 'make'}" class="uh-card" novalidate>${name ? AC.changeFields(problem) : AC.makeFields(typed, problem, info.name)}</form>
            ${name ? AC.forgotHtml() : ''}
            <a class="button-ghost button-block" href="#">${accountFirst && !name ? T('Later', 'Mamaya na') : T('Back', 'Bumalik')}</a>`);
    }
    /** On Home until there is a username. */
    function accountCard() {
        if (!fb || !fb.auth.currentUser || accountName()) return '';
        return `<section class="uh-card uh-state uh-account-card"><h2>${T('Make a username and password', 'Gumawa ng username at password')}</h2>
            <p>${T('So you can come back by yourself after installing the app again or on another phone.', 'Para makabalik ka nang mag-isa kapag na-install ulit ang app o nagpalit ka ng phone.')}</p>
            <a class="button button-block" href="#account">${T('Make one now', 'Gumawa ngayon')}</a></section>`;
    }
    async function accountSubmit(form) {
        if (busy) return;
        const kind = form.getAttribute('data-account');
        const post = Object.fromEntries(new FormData(form));
        const button = form.querySelector('button[type="submit"]');
        const label = button.textContent;
        busy = true;
        button.disabled = true;
        button.textContent = button.getAttribute('data-busy-label');
        const words = (error) => (error.told ? error.message : plain(error));
        try {
            if (kind === 'signin') {
                await withTimeout(ensureFirebase().ready, NET_MS);
                const mine = await AC.signIn(post);
                signingIn = false;
                if (!mine.member) return joinScreen(T('Your username is right, but your leader took you off the schedule. Type a new code from your leader.', 'Tama ang username mo, pero inalis ka ng leader mo sa schedule. I-type ang bagong code mula sa leader mo.'));
                openAsMember(mine.uid, mine.member);
                await settings.sync();
                flash = { kind: 'ok', text: T('Welcome back! Your duties and answers are here.', 'Welcome ulit! Nandito pa ang mga duty at sagot mo.') };
            } else if (kind === 'make') {
                const name = await AC.make(post);
                flash = { kind: 'ok', text: T(`Saved. Your username is ${name}.`, `Na-save na. Ang username mo ay ${name}.`) };
            } else {
                await AC.change(post);
                flash = { kind: 'ok', text: T('Your password was changed.', 'Napalitan na ang password mo.') };
            }
            accountFirst = false;
            history.replaceState(null, '', location.pathname + location.search);
            busy = false;
            await show();
        } catch (error) {
            console.warn(error);
            if (kind === 'signin') signInScreen(words(error), post);
            else accountScreen(load(), words(error), post);
        } finally {
            busy = false;
            if (button.isConnected) { button.disabled = false; button.textContent = label; }
        }
    }
    function openAsMember(uid, v) {
        save({ uid, memberId: v.memberId, name: v.memberName, joinedAt: Date.now() });
        settings.setUp();
        try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* ignore */ }
    }
    /** The line in the menu: may the app be removed from this phone? */
    async function safeLine(el) {
        const sent = await AC.allSent().catch(() => false) && await settings.sync();
        if (!el || !el.isConnected) return;
        el.textContent = (sent ? '' : '⚠ ') + AC.safeText(fb.auth.currentUser, sent).text;
        el.hidden = false;
    }

    /** The services from today on that a member can answer for (DAYS_AHEAD), soonest first. */
    const upcomingEvents = () => getQuiet(ensureFirebase().db.collection('events').where('date', '>=', todayIso()).where('date', '<=', addDays(todayIso(), DAYS_AHEAD)).orderBy('date').limit(40));

    /** The past duties that Home lists, newest first. */
    const pastDuties = (duties) => {
        const key = (d) => d.date + (d.start || '');
        return duties.filter((d) => d.date < todayIso()).sort((a, b) => key(b).localeCompare(key(a))).slice(0, 10);
    };

    /**
     * This member's duties and the services of those that are shown: the coming ones and the last ones.
     * comingJob = upcomingEvents() when the page loads them anyway: those are not asked for one by one.
     */
    async function loadDuties(info, comingJob) {
        const { db } = ensureFirebase();
        const q = db.collection('assignments').where('memberId', '==', info.memberId);
        let snap;
        try {
            snap = await withTimeout(q.get(), 12000);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw error;
            snap = await q.get({ source: 'cache' });
        }
        const duties = [];
        snap.forEach((doc) => duties.push(Object.assign({ id: doc.id }, doc.data())));
        const events = new Map();
        const coming = new Map(docsOf(comingJob ? await comingJob.catch(() => null) : null).map((e) => [Number(e.id), e]));
        const shown = duties.filter((d) => d.date >= todayIso()).concat(pastDuties(duties));
        await Promise.all([...new Set(shown.map((d) => d.eventId))].map(async (id) => {
            if (coming.has(Number(id))) { events.set(id, coming.get(Number(id))); return; }
            const ref = db.doc('events/' + id);
            try {
                const ev = await withTimeout(ref.get(), 8000);
                if (ev.exists) events.set(id, ev.data());
            } catch (_) {
                try {
                    const ev = await ref.get({ source: 'cache' });
                    if (ev.exists) events.set(id, ev.data());
                } catch (__) { /* not cached */ }
            }
        }));
        return { duties, events, fromCache: !!(snap.metadata && snap.metadata.fromCache) };
    }

    async function usherRemoved(uid) {
        try {
            const snap = await withTimeout(ensureFirebase().db.doc('ushers/' + uid).get({ source: 'server' }), 10000);
            return !snap.exists;
        } catch (_) {
            return false;
        }
    }

    /* ---------------------------------------------------------------- notifications */

    async function serviceWorker() {
        return navigator.serviceWorker.register('sw.js', { scope: './' });
    }

    /** Gets this browser's push token and saves it on ushers/{uid}. Needs permission already granted. */
    async function savePushToken(info, force) {
        if (!pushReady() || !pushSupported() || Notification.permission !== 'granted') return null;
        const supported = firebase.messaging.isSupported ? await firebase.messaging.isSupported() : true;
        if (!supported) return null;
        const { app } = ensureFirebase();
        const reg = await serviceWorker();
        await navigator.serviceWorker.ready;
        const token = await withTimeout(app.messaging().getToken({ vapidKey: cfg.vapidKey, serviceWorkerRegistration: reg }), 30000, 'Notifications could not be set up. Check the internet and try again.');
        if (!token) return null;
        let saved = null;
        try { saved = localStorage.getItem(TOKEN_KEY); } catch (_) { /* ignore */ }
        const now = APP_VERSION + ':' + token;
        if (saved !== now || force) {
            await AC.saveToken(info.uid, token);
            try { localStorage.setItem(TOKEN_KEY, now); } catch (_) { /* ignore */ }
        }
        return token;
    }

    async function turnOnNotifications(info) {
        const answer = await Notification.requestPermission();
        if (answer !== 'granted') {
            flash = { kind: 'warn', text: T('Notifications are off. Open this app to see your duties.', 'Naka-off ang notifications. Buksan ang app na ito para makita ang mga duty mo.') };
            return;
        }
        await savePushToken(info, true);
        flash = { kind: 'ok', text: T('Notifications are on. You’ll hear when you’re assigned.', 'Naka-on na ang notifications. Malalaman mo kapag na-assign ka.') };
    }

    function notifyBox() {
        if (isIos() && !isStandalone()) {
            return `<div class="notice notice-warn"><p>${T('<strong>No notifications in Safari.</strong> Add this app to your Home Screen and open it from there to get notifications.', '<strong>Walang notifications sa Safari.</strong> Idagdag ang app na ito sa Home Screen at doon ito buksan para makatanggap ng notifications.')}</p></div>`;
        }
        if (!pushSupported()) {
            return `<div class="notice notice-warn"><p>${T('This phone can’t get notifications from the web app (iPhone needs iOS 16.4 or newer). Open this app now and then to see your duties.', 'Hindi makakatanggap ng notifications ang phone na ito mula sa web app (kailangan ng iOS 16.4 o mas bago sa iPhone). Buksan paminsan-minsan ang app na ito para makita ang mga duty mo.')}</p></div>`;
        }
        if (!pushReady()) {
            return `<div class="notice notice-info"><p>${T('Notifications will be ready soon. For now, open this app to see your duties.', 'Malapit nang gumana ang notifications. Sa ngayon, buksan ang app na ito para makita ang mga duty mo.')}</p></div>`;
        }
        if (Notification.permission === 'denied') {
            return `<div class="notice notice-warn"><p>${T('Notifications are blocked. To turn them on: open <strong>Settings › Notifications › Ushering</strong> and allow notifications.', 'Naka-block ang notifications. Para i-on: buksan ang <strong>Settings › Notifications › Ushering</strong> at payagan ang notifications.')}</p></div>`;
        }
        if (Notification.permission !== 'granted') {
            return `<div class="notice notice-warn"><p>${T('Turn on notifications to hear when you’re assigned.', 'I-on ang notifications para malaman mo kapag na-assign ka.')}</p>
                <button type="button" class="button button-block" data-act="notify">${T('Turn on notifications', 'I-on ang notifications')}</button></div>`;
        }
        return '';
    }

    /* ---------------------------------------------------------------- relay */

    async function relayAddress() {
        const snap = await withTimeout(ensureFirebase().db.doc('config/relay').get(), 8000);
        const url = snap.exists ? String(snap.data().url || '').trim().replace(/\/+$/, '') : '';
        /* web-1.53: the sign-in only goes to the ministry's own Cloudflare account, whatever config/relay says. */
        if (/^https:\/\/[a-z0-9-]+\.kyledandrielpunaduan\.workers\.dev$/.test(url)) return url;
        return cfg.emulator && /^http:\/\/127\.0\.0\.1:\d+$/.test(url) ? url : '';
    }

    /** Asks the relay (Cloudflare Worker) to send a notification. Never throws: → { ok, ... } */
    async function callRelay(type, id, extra) {
        /* web-1.21: a message to many phones goes in parts (the relay's free plan has a limit for each call). */
        const first = await callRelayOnce(type, id, extra);
        let sent = first;
        for (let n = 0; sent.ok && sent.next && n < 10; n += 1) sent = await callRelayOnce(type, id, Object.assign({}, extra, { part: sent.next }));
        return first;
    }
    const callRelayOnce = (type, id, extra) => relayPost('/notify', Object.assign({ type, id }, extra || {}));
    /** Asks the relay something as the one who is signed in. Never throws. */
    async function relayPost(path, data) {
        try {
            const { auth } = ensureFirebase();
            const url = await relayAddress();
            if (!url) return { ok: false, error: 'no-relay' };
            const user = auth.currentUser;
            if (!user) return { ok: false, error: 'not-signed-in' };
            const token = await user.getIdToken();
            const res = await withTimeout(fetch(url + path, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify(data),
            }), 20000);
            const body = await res.json().catch(() => ({}));
            return Object.assign({ ok: res.ok }, body);
        } catch (error) {
            console.warn('relay', error);
            return { ok: false, error: String(error && error.message || error) };
        }
    }

    /** Waits for the server for a while; false = saved in this browser, sent when back online. */
    async function commit(promise) {
        try {
            await withTimeout(promise, 15000, 'timeout');
            return true;
        } catch (error) {
            if (error && error.message === 'timeout') return false;
            throw error;
        }
    }

    async function getQuiet(query) {
        try {
            return await withTimeout(query.get(), 12000);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw error;
            return query.get({ source: 'cache' });
        }
    }

    /** Now as "YYYY-MM-DD HH:MM:SS" in this phone's time. */
    function nowLocal() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }

    function addDays(iso, n) {
        const d = parseDate(iso);
        d.setDate(d.getDate() + n);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    /* ---------------------------------------------------------------- availability */

    const avId = (eventId, memberId) => Number(eventId) + '_' + Number(memberId);

    function reasonPicker(prefix, current) {
        const cur = String(current || '');
        const curPick = REASONS.find((r) => r !== 'Other' && (cur === r || cur.startsWith(r + ': '))) || (cur ? 'Other' : '');
        const curNote = curPick && curPick !== 'Other' ? cur.slice(curPick.length + 2) : (curPick === 'Other' && cur !== 'Other' ? cur : '');
        return `
            <fieldset class="reasons">
                <legend>${T('Why can’t you serve?', 'Bakit hindi ka makakapag-serve?')}</legend>
                ${REASONS.map((r, i) => `<label class="radio-row"><input type="radio" name="reason_pick" value="${esc(r)}" id="${prefix}-r${i}"${curPick === r ? ' checked' : ''}><span>${esc(reasonLabel(r))}</span></label>`).join('')}
            </fieldset>
            <label for="${prefix}-note">${T('Details (optional)', 'Detalye (kung gusto mo)')}</label>
            <input id="${prefix}-note" class="text-input" type="text" name="note" maxlength="${NOTE_MAX}" value="${esc(curNote)}" autocomplete="off" placeholder="${T('e.g. night shift', 'hal. night shift')}">`;
    }

    function reasonFrom(form) {
        const picked = form.querySelector('input[name="reason_pick"]:checked');
        const pick = picked ? picked.value : '';
        const noteEl = form.querySelector('input[name="note"]');
        const note = String(noteEl ? noteEl.value : '').trim().slice(0, NOTE_MAX);
        if (!REASONS.includes(pick)) return null;
        if (pick === 'Other') return note || 'Other';
        return note ? pick + ': ' + note : pick;
    }

    function noteHtml(anchor) {
        if (!note || note.anchor !== anchor) return '';
        return `<p class="notice notice-${note.kind === 'danger' ? 'danger' : 'ok'} card-note" role="${note.kind === 'danger' ? 'alert' : 'status'}">${esc(note.text)}</p>`;
    }

    async function loadAnswers(info) {
        const snap = await getQuiet(ensureFirebase().db.collection('availability').where('memberId', '==', info.memberId));
        const map = new Map();
        snap.forEach((d) => { const v = d.data(); map.set(Number(v.eventId), v); });
        return map;
    }

    /** jobs = { coming: upcomingEvents(), answers: loadAnswers(), away }: the page loads them once for all its parts. */
    async function availabilityHtml(jobs, duties, replies) {
        try {
            const today = todayIso();
            const [evSnap, answers, awaySnap] = await Promise.all([jobs.coming, jobs.answers, jobs.away]);
            const events = [];
            evSnap.forEach((d) => {
                const v = d.data();
                if (v.status === 'Cancelled' || v.status === 'Completed') return;
                events.push(Object.assign({ id: Number(d.id) }, v));
            });
            const aways = [];
            awaySnap.forEach((d) => { const v = d.data(); if (v.to >= today) aways.push(Object.assign({ id: d.id }, v)); });
            aways.sort((a, b) => a.from.localeCompare(b.from));

            /* web-1.23, and since web-1.29 also on a computer: a page of its own (answerPage). */
            if (HV) {
                phoneAvail = { events, answers, aways, fromCache: !!(evSnap.metadata && evSnap.metadata.fromCache) };
                unanswered = events.filter((e) => wordOn(e, answers, duties, replies).s === 'none').length;
                return '';
            }

            /* web-1.21: with a post there, the answer is given once, on the duty card (reply.js). */
            const onDuty = (e) => (replier ? replier.answeredOnDuty((duties || []).find((d) => Number(d.eventId) === e.id && d.status === 'Assigned'), replies) : '');
            const told = (e) => { const d = replies && (duties || []).find((x) => Number(x.eventId) === e.id && x.status === 'Assigned'); return !!d && replies.replies.has(String(d.id)); };
            unanswered = events.filter((e) => !answers.has(e.id) && !told(e)).length;

            const card = (e) => {
                const a = answers.get(e.id);
                const state = a ? (a.status === 'Unavailable' ? 'no' : 'yes') : 'none';
                const pill = state === 'yes' ? `<span class="pill pill-ok">${T('Available', 'Makakapag-serve')}</span>`
                    : (state === 'no' ? `<span class="pill pill-danger">${T('Can’t serve', 'Hindi makakapag-serve')}</span>` : `<span class="pill pill-muted">${T('Not answered', 'Wala pang sagot')}</span>`);
                const locked = a && a.by === 'leader';
                const p = 'av-' + e.id;
                const when = [shortDate(e.date), timeText(e.start), e.venue].filter(Boolean).join(' · ');
                const open = note && note.anchor === p && note.open;
                /* web-1.13 (Kyle's rule): answer before 12:00 AM of the service day; from then until it starts, find your own replacement. */
                const late = nowLocal() >= e.date + ' 00:00:00';
                const deadlineLine = state !== 'no' && !late && e.date <= addDays(today, 6)
                    ? `<p class="help deadline">${T(`Can’t serve? Tell your leaders by ${esc(shortDate(addDays(e.date, -1)))}, 11:59 PM. On the service day itself, you find your own replacement.`, `Hindi makakapag-serve? Sabihan ang mga leader hanggang ${esc(shortDate(addDays(e.date, -1)))}, 11:59 PM. Sa mismong araw ng service, ikaw na ang maghahanap ng kapalit.`)}</p>` : '';
                /* web-1.14: the request itself is in the duty card; here only the way to it. */
                const duty = (duties || []).find((d) => Number(d.eventId) === e.id && d.status === 'Assigned');
                const proxyBox = duty && late && inWindow(e.date, e.start) ? `<div class="notice notice-warn proxy"><p>${T('It’s already the service day and you have a post. If you back out now, find your own replacement.', 'Araw na ng service at may post ka. Kung magba-back out ka ngayon, ikaw na ang maghahanap ng kapalit.')}</p>
                    <button type="button" class="button-secondary button-block" data-act="proxy-go" data-id="${esc(duty.id)}">${T('Go to Find a replacement', 'Pumunta sa Hanap ng kapalit')}</button></div>` : '';
                const there = onDuty(e);
                const answerLine = state === 'yes'
                    ? `<p class="answer is-yes">✓ ${T('Your answer: I can serve', 'Sagot mo: Makakapag-serve ako')}</p>`
                    : (state === 'no' ? `<p class="answer is-no">✕ ${T('Your answer: I can’t serve', 'Sagot mo: Hindi ako makakapag-serve')}${a.reason ? ' · ' + esc(reasonLabel(a.reason)) : ''}</p>` : '');
                return `
                <li class="card avail-item" id="${p}">
                    <p class="duty-date">${esc(dayText(e.date))}</p>
                    <h3 class="duty-title">${esc(e.type || 'Service')} ${pill}</h3>
                    <p class="duty-when">${esc(when)}</p>
                    ${there || (locked && a && a.status === 'Unavailable' && a.reason ? `<p class="avail-reason">${T('Reason:', 'Dahilan:')} ${esc(reasonLabel(a.reason))}</p>` : '')}
                    ${there ? '' : locked ? `<p class="avail-lock">${T('Set by your leader. Talk to your leader if this needs to change.', 'Ang leader mo ang nag-set nito. Kausapin ang leader mo kung kailangang baguhin.')}</p>` : `
                    ${answerLine}
                    ${deadlineLine}
                    ${state === 'no' ? proxyBox : ''}
                    ${noteHtml(p)}
                    <div class="avail-actions">
                        ${state === 'yes' ? '' : `<button type="button" class="button-secondary button-block" data-act="can-serve" data-event="${e.id}" aria-pressed="false">${state === 'no' ? T('Change to: I can serve', 'Palitan: Makakapag-serve ako') : T('I can serve', 'Makakapag-serve ako')}</button>`}
                        <details class="avail-cant"${open ? ' open' : ''}>
                            <summary class="button-secondary button-block">${state === 'no' ? T('Change the reason', 'Palitan ang dahilan') : (state === 'yes' ? T('Change to: I can’t serve…', 'Palitan: Hindi ako makakapag-serve…') : T('I can’t serve…', 'Hindi ako makakapag-serve…'))}</summary>
                            <form class="form avail-form" data-form="cant" data-event="${e.id}" novalidate>
                                ${state === 'no' ? '' : proxyBox}
                                ${reasonPicker(p, a && a.status === 'Unavailable' ? a.reason : '')}
                                <button type="submit" class="button button-block">${T('Send to my leaders', 'Ipadala sa mga leader')}</button>
                            </form>
                        </details>
                    </div>`}
                </li>`;
            };
            const awayRow = (w) => `
                <li class="card away-row">
                    <div><strong>${esc(shortDate(w.from))}${w.to !== w.from ? ' – ' + esc(shortDate(w.to)) : ''}</strong>
                        <p class="help">${esc(reasonLabel(w.reason || ''))}</p></div>
                    <button type="button" class="button-ghost" data-act="away-remove" data-id="${esc(w.id)}">${T('Remove', 'Alisin')}</button>
                </li>`;
            return `
                <div class="avail-main">
                <h2 class="section" id="availability">${T('Can you serve?', 'Makakapag-serve ka ba?')}</h2>
                <p class="help">${T('Tell your leaders ahead of time. They get a notification right away.', 'Sabihan ang mga leader mo nang maaga. Makakatanggap sila agad ng notification.')}</p>
                ${events.length ? `<ul class="duties avail">${events.map(card).join('')}</ul>` : `<p class="empty">${T('No upcoming services yet.', 'Wala pang darating na service.')}</p>`}
                </div>
                <div class="avail-away">
                <h2 class="section">${T('Days you’re away', 'Mga araw na wala ka')}</h2>
                <div id="away-box">
                ${noteHtml('away-box')}
                ${aways.length ? `<ul class="duties away">${aways.map(awayRow).join('')}</ul>` : `<p class="help">${T('Going out of town? Add the days once and every service in them is marked “can’t serve”.', 'Aalis ka ba? Ilagay ang mga araw nang isang beses, at lahat ng service sa mga araw na iyon ay mamarkahang “hindi makakapag-serve”.')}</p>`}
                <details class="card away-add"${note && note.anchor === 'away-box' && note.open ? ' open' : ''}>
                    <summary class="button-secondary button-block">${T('Add days I’m away', 'Ilagay ang mga araw na wala ako')}</summary>
                    <form class="form avail-form" data-form="away" novalidate>
                        <div class="wide-only cal" id="away-cal"></div>
                        <label for="away-from">${T('From', 'Mula')}</label><input id="away-from" class="text-input" type="date" name="from" min="${today}" value="${today}" required>
                        <label for="away-to">${T('To', 'Hanggang')}</label><input id="away-to" class="text-input" type="date" name="to" min="${today}" value="${today}" required>
                        ${reasonPicker('away', '')}
                        <button type="submit" class="button button-block">${T('Send to my leaders', 'Ipadala sa mga leader')}</button>
                    </form>
                </details>
                </div>
                </div>`;
        } catch (error) {
            console.warn(error);
            phoneAvail = { error };
            return `<h2 class="section">${T('Can you serve?', 'Makakapag-serve ka ba?')}</h2><p class="notice notice-warn" role="status">${esc(plain(error))}</p>`;
        }
    }

    /* ------------------------------------------- web-1.23: the Sagot page on a phone */

    let phoneAvail = null;
    /* What was asked on the page: it stays in its place after the tap, until the next visit. */
    let asked = new Set();
    /* The services on the page, for the sheet with the reasons. */
    let shownServices = new Map();

    /**
     * What the member said for one service: { s: 'none' | 'yes' | 'no', duty, onDuty, a }.
     * With a post there, before the service day, the answer is the one to the post (onDuty, reply.js).
     */
    function wordOn(e, answers, duties, replies) {
        const a = answers.get(e.id);
        const duty = (duties || []).find((d) => Number(d.eventId) === e.id && d.status === 'Assigned');
        if (duty && replies && duty.date > todayIso()) {
            return { a, duty, onDuty: true, s: window.ReplyCore.dutyState(replies.replies.get(String(duty.id)), a).s };
        }
        return { a, duty, onDuty: false, s: a ? (a.status === 'Unavailable' ? 'no' : 'yes') : 'none' };
    }

    /** x = { duties, events (Map), people, replies, leaderKey }, the same as on Home. */
    function answerPage(x) {
        const v = phoneAvail || { events: [], answers: new Map(), aways: [] };
        const failed = (html) => ({ answers: html, answersWide: html });
        if (v.error) return failed(HV.failed(plain(v.error)));
        if (v.fromCache && !v.events.length && !x.duties.length) return failed(HV.failed(T('You are offline, and no schedule is saved on this phone yet.', 'Offline ka, at wala pang naka-save na schedule sa phone na ito.')));
        const list = v.events.map((e) => {
            const w = wordOn(e, v.answers, x.duties, x.replies);
            return { e, w, html: answerControls(e, w, v.answers, x) };
        });
        const top = list.filter((i) => i.w.s === 'none' || asked.has(i.e.id));
        const rest = list.filter((i) => !top.includes(i));
        const open = list.filter((i) => i.w.s === 'none').length;
        asked = new Set(top.map((i) => i.e.id));
        shownServices = new Map(list.map((i) => [i.e.id, i]));
        const ask = top.length ? `<section>${HV.head(open ? T('Needs your answer', 'Kailangan ng sagot mo') : T('All answered', 'Nasagot mo na lahat'), open || '')}
                <ul class="uh-card uh-asks">${top.map(({ e, w, html }) => `<li class="uh-ask" id="av-${e.id}">
                    <div class="uh-ask-head"><h3>${esc(HV.day(e.date))}</h3>${wordPill(w)}</div>
                    <p class="uh-ask-meta">${aboutService(e, w)}</p>${html}</li>`).join('')}</ul></section>` : HV.nothingOpen(v.events.length);
        const given = HV.section(T('Your answers', 'Mga nasagot mo na'), rest.map(({ e, w, html }) => HV.line('calendar', esc(HV.day(e.date)),
            `${aboutService(e, w)}<span class="uh-said">${wordPill(w)}</span>`, html, false, 'av-' + e.id)));
        const updated = v.fromCache ? '' : updatedLine();
        return {
            answers: `${ask}
            ${awayPart(v.aways)}
            ${given}
            ${updated}`,
            /* web-1.29, a computer: the services on the left, the calendar beside them. */
            answersWide: `<div class="pc-asks">${ask}${given}${updated}</div><div class="pc-away">${awayPart(v.aways, true)}</div>`,
        };
    }

    /** The answer in words: the same pills as on Home. */
    function wordPill(w) {
        if (w.s === 'none') return HV.pill('wait', T('Not answered', 'Wala pang sagot'));
        if (w.onDuty) return w.s === 'yes' ? HV.pill('ok', T('You accepted', 'Tinanggap mo')) : HV.pill('no', T('You can’t serve', 'Hindi mo kaya'));
        return w.s === 'yes' ? HV.pill('ok', T('Available', 'Puwede ka')) : HV.pill('no', T('Can’t serve', 'Hindi puwede'));
    }
    const aboutService = (e, w) => [w.duty ? `<strong>${T('Your post:', 'May duty ka:')} ${esc(w.duty.role)}</strong>` : esc(e.type || 'Service')]
        .concat([timeText(e.start), e.venue].filter(Boolean).map(esc)).join(' · ');
    /* web-1.13 (Kyle's rule): answer before 12:00 AM of the service day; from then until it starts, find your own replacement. */
    const isLate = (e) => nowLocal() >= e.date + ' 00:00:00';

    /** The buttons of one service. An answer to a post is the box of reply.js; the rest is "Can you serve?". */
    function answerControls(e, w, answers, x) {
        if (w.onDuty) {
            const act = dutyActions(w.duty, x.events.get(w.duty.eventId), false, answers, x.leaderKey, null, x.people, x.replies);
            return act.proxy + act.conflict;
        }
        const { a, s } = w;
        const reason = a && a.status === 'Unavailable' && a.reason ? `<p class="avail-reason">${T('Reason:', 'Dahilan:')} ${esc(reasonLabel(a.reason))}</p>` : '';
        if (a && a.by === 'leader') return `${reason}<p class="uh-lock">${HV.icon('lock')}<span>${T('Set by your leader. Talk to your leader if this needs to change.', 'Ang leader mo ang nag-set nito. Kausapin ang leader mo kung kailangang baguhin.')}</span></p>`;
        const last = esc(shortDate(addDays(e.date, -1)));
        const deadline = s !== 'no' && !isLate(e) && e.date <= addDays(todayIso(), 6)
            ? `<p class="uh-lock">${HV.icon('clock')}<span>${T(`Can’t serve? Tell your leaders by ${last}, 11:59 PM. On the service day itself, you find your own replacement.`, `Hindi makakapag-serve? Sabihan ang mga leader hanggang ${last}, 11:59 PM. Sa mismong araw ng service, ikaw na ang maghahanap ng kapalit.`)}</span></p>` : '';
        const yes = `<button type="button" class="${s === 'none' ? 'button' : 'button-secondary'}" data-act="can-serve" data-event="${e.id}">${s === 'no' ? T('I can after all', 'Puwede na pala ako') : `${HV.icon('check')}${T('I can serve', 'Puwede ako')}`}</button>`;
        const no = `<button type="button" class="button-secondary" data-act="av-why" data-event="${e.id}" aria-haspopup="dialog">${s === 'no' ? T('Change the reason', 'Palitan ang dahilan') : (s === 'yes' ? T('I can’t after all…', 'Hindi na pala ako puwede…') : `${HV.icon('x')}${T('I can’t', 'Hindi puwede')}`)}</button>`;
        return `${reason}${deadline}${s === 'no' ? serviceDayPart(e, w) : ''}${noteHtml('av-' + e.id)}<div class="uh-pair">${s === 'yes' ? '' : yes}${no}</div>`;
    }

    /* web-1.14: the request itself is on the duty on Home; here only the way to it. */
    const serviceDayPart = (e, w) => (w.duty && isLate(e) && inWindow(e.date, e.start) ? `<div class="notice notice-warn proxy" role="note"><p>${T('It’s already the service day and you have a post. If you back out now, find your own replacement.', 'Araw na ng service at may post ka. Kung magba-back out ka ngayon, ikaw na ang maghahanap ng kapalit.')}</p>
            <a class="button-secondary button-block" href="#proxy=${esc(w.duty.id)}">${T('Go to Find a replacement', 'Pumunta sa Hanap ng kapalit')}</a></div>` : '');

    /** "I can't": one tap on the reason sends it. The details are optional and go along when filled in. */
    function openReasons(eventId) {
        const item = shownServices.get(eventId);
        if (!item) return;
        const { e, w } = item;
        const cur = w.a && w.a.status === 'Unavailable' ? String(w.a.reason || '') : '';
        const known = REASONS.find((r) => r !== 'Other' && (cur === r || cur.startsWith(r + ': ')));
        const details = known ? cur.slice(known.length + 2) : (cur === 'Other' ? '' : cur);
        const picked = known || (cur ? 'Other' : '');
        openSheet('uh-why', T('Why can’t you serve?', 'Bakit hindi ka puwede?'), `<p class="help">${esc(HV.day(e.date))} · ${T('Only leaders see the reason.', 'Mga leader lang ang makakakita ng dahilan.')}</p>
            ${serviceDayPart(e, w)}
            <div><label for="why-note">${T('Details (optional)', 'Detalye (kung gusto mo)')}</label>
                <input id="why-note" class="text-input" type="text" maxlength="${NOTE_MAX}" value="${esc(details)}" autocomplete="off" placeholder="${T('e.g. night shift', 'hal. night shift')}"></div>
            <p class="uh-why-lead">${T('Tap the reason to send it:', 'Pindutin ang dahilan para maipadala:')}</p>
            ${REASONS.map((r) => `<button type="button" class="button-secondary button-block" data-why="${esc(r)}"${picked === r ? ' aria-current="true"' : ''}>${esc(reasonLabel(r))}</button>`).join('')}`, (el) => {
            const pick = el.getAttribute('data-why');
            const button = main.querySelector(`[data-act="av-why"][data-event="${eventId}"]`);
            if (!pick || !button) return;
            const more = document.getElementById('why-note').value.trim().slice(0, NOTE_MAX);
            const reason = pick === 'Other' ? more || 'Other' : (more ? pick + ': ' + more : pick);
            availAction(button, T('Sending…', 'Ipinapadala…'), (i) => saveAnswer(i, eventId, 'Unavailable', reason), 'av-' + eventId);
        });
    }

    /** pc: on a computer the form is always open and starts with the calendar. */
    function awayPart(aways, pc) {
        const today = todayIso();
        const row = (w) => `<li><div><strong>${esc(shortDate(w.from))}${w.to !== w.from ? ' – ' + esc(shortDate(w.to)) : ''}</strong><span>${esc(reasonLabel(w.reason || ''))}</span></div>
            <button type="button" class="button-ghost" data-act="away-remove" data-id="${esc(w.id)}">${T('Remove', 'Alisin')}</button></li>`;
        return `<section id="away-box">${HV.head(T('Days you’re away', 'Mga araw na wala ka'))}
            ${noteHtml('away-box')}
            <div class="uh-card">${aways.length ? `<ul class="uh-aways">${aways.map(row).join('')}</ul>` : ''}
                ${pc ? `<div class="pc-away-add" data-auto="1"><p>${T('Add them once: every service in them is marked “can’t serve”.', 'Isang lagay lang: lahat ng service sa mga araw na iyon ay mamarkahang “hindi puwede”.')}</p>` : `<details class="uh-line uh-away-add"${note && note.anchor === 'away-box' && note.open ? ' open' : ''}><summary class="uh-row"><span class="uh-row-icon">${HV.icon('calendar')}</span>
                    <span class="uh-row-text"><strong>${T('Add days I’m away', 'Ilagay ang mga araw na wala ako')}</strong>
                        <span>${T('Add them once: every service in them is marked “can’t serve”.', 'Isang lagay lang: lahat ng service sa mga araw na iyon ay mamarkahang “hindi puwede”.')}</span></span>${HV.icon('chevron')}</summary>`}
                    <form class="form uh-line-body" data-form="away" novalidate>
                        ${pc ? '<div class="cal" id="away-cal"></div>' : ''}<label for="away-from">${T('From', 'Mula')}</label><input id="away-from" class="text-input" type="date" name="from" min="${today}" value="${today}" required>
                        <label for="away-to">${T('To', 'Hanggang')}</label><input id="away-to" class="text-input" type="date" name="to" min="${today}" value="${today}" required>
                        ${reasonPicker('away', '')}
                        <button type="submit" class="button button-block">${T('Send to my leaders', 'Ipadala sa mga leader')}</button>
                    </form>${pc ? '</div>' : '</details>'}</div></section>`;
    }

    async function saveAnswer(info, eventId, status, reason) {
        const { db } = ensureFirebase();
        if (!Number.isSafeInteger(eventId) || eventId <= 0) throw new Error(T('That service was not found.', 'Hindi makita ang service na iyon.'));
        if (status === 'Unavailable' && !reason) throw new Error(T('Choose why you can’t serve.', 'Pumili kung bakit hindi ka makakapag-serve.'));
        const ref = db.doc('availability/' + avId(eventId, info.memberId));
        const ev = await getQuiet(db.doc('events/' + eventId));
        if (!ev.exists) throw new Error(T('That service was not found. Tap Refresh.', 'Hindi makita ang service na iyon. Pindutin ang I-refresh.'));
        let old = null;
        try { old = await getQuiet(ref); } catch (_) { /* not answered yet */ }
        if (old && old.exists && old.data().by === 'leader') throw new Error(T('Your leader already set this one. Talk to your leader if it needs to change.', 'Na-set na ito ng leader mo. Kausapin ang leader mo kung kailangang baguhin.'));
        const e = ev.data();
        const online = await commit(ref.set({
            eventId, memberId: info.memberId, memberName: info.name || '', date: e.date, eventType: e.type || '',
            status, reason: status === 'Unavailable' ? reason : null, by: 'member', fromAway: null, at: ts(),
        }));
        if (!online) return { kind: 'ok', text: T('Saved on this phone. It will be sent when you are online.', 'Na-save sa phone na ito. Ipapadala ito kapag may internet ka na.') };
        await markMine(info, [eventId], status);
        const sent = await callRelay('availability', avId(eventId, info.memberId));
        return { kind: 'ok', text: sent.ok ? T('Sent to your leaders.', 'Naipadala na sa mga leader mo.') : T('Saved. Your leaders will see it in their app.', 'Na-save. Makikita ito ng mga leader mo sa app nila.') };
    }

    /**
     * web-1.53: a member has 20 places for days away (m<id>n0 to n19; the rules allow no other), so nobody can fill the database.
     * A place whose days are over is used again.
     */
    async function awayPlace(db, memberId) {
        const kept = new Map();
        (await getQuiet(db.collection('away').where('memberId', '==', memberId))).forEach((d) => kept.set(d.id, d.data()));
        const ids = Array.from({ length: 20 }, (_, i) => 'm' + Number(memberId) + 'n' + i);
        const id = ids.find((x) => !kept.has(x)) || ids.find((x) => String(kept.get(x).to) < todayIso());
        if (!id) throw new Error(T('You already have 20 entries for days away. Remove one first.', 'May 20 ka nang nakalistang araw na wala ka. Mag-alis muna ng isa.'));
        return db.doc('away/' + id);
    }

    async function saveAway(info, from, to, reason) {
        const re = /^\d{4}-\d{2}-\d{2}$/;
        to = to || from;
        if (!re.test(from) || !re.test(to)) throw new Error(T('Choose the first and last day.', 'Piliin ang unang araw at ang huling araw.'));
        if (to < from) throw new Error(T('The last day is before the first day.', 'Mas maaga ang huling araw kaysa sa unang araw.'));
        if (to < todayIso()) throw new Error(T('Those days are already over.', 'Tapos na ang mga araw na iyon.'));
        if (addDays(from, MAX_AWAY_DAYS) < to) throw new Error(T('Choose ' + MAX_AWAY_DAYS + ' days or fewer.', 'Pumili ng ' + MAX_AWAY_DAYS + ' araw o mas kaunti.'));
        if (!reason) throw new Error(T('Choose why you can’t serve.', 'Pumili kung bakit hindi ka makakapag-serve.'));
        const { db } = ensureFirebase();
        const awayRef = await awayPlace(db, info.memberId);
        const [evSnap, mine] = await Promise.all([
            getQuiet(db.collection('events').where('date', '>=', from).where('date', '<=', to)),
            getQuiet(db.collection('availability').where('memberId', '==', info.memberId)),
        ]);
        const locked = new Set();
        mine.forEach((d) => { const v = d.data(); if (v.by === 'leader') locked.add(Number(v.eventId)); });
        const batch = db.batch();
        const marked = [];
        batch.set(awayRef, { memberId: info.memberId, memberName: info.name || '', from, to, reason, at: ts() });
        evSnap.forEach((d) => {
            const v = d.data();
            const eventId = Number(d.id);
            if (v.status === 'Cancelled' || v.status === 'Completed' || locked.has(eventId)) return;
            batch.set(db.doc('availability/' + avId(eventId, info.memberId)), {
                eventId, memberId: info.memberId, memberName: info.name || '', date: v.date, eventType: v.type || '',
                status: 'Unavailable', reason, by: 'member', fromAway: awayRef.id, at: ts(),
            });
            marked.push(eventId);
        });
        const online = await commit(batch.commit());
        if (!online) return { kind: 'ok', text: T('Saved on this phone. It will be sent when you are online.', 'Na-save sa phone na ito. Ipapadala ito kapag may internet ka na.') };
        await markMine(info, marked, 'Unavailable');
        const sent = await callRelay('away', awayRef.id);
        return { kind: 'ok', text: sent.ok ? T('Sent to your leaders.', 'Naipadala na sa mga leader mo.') : T('Saved. Your leaders will see it in their app.', 'Na-save. Makikita ito ng mga leader mo sa app nila.') };
    }

    async function removeAway(info, id) {
        if (!/^[A-Za-z0-9]{1,40}$/.test(id)) throw new Error(T('Not found.', 'Hindi makita.'));
        const { db } = ensureFirebase();
        const away = await getQuiet(db.doc('away/' + id));
        if (!away.exists || Number(away.data().memberId) !== Number(info.memberId)) throw new Error(T('Not found. Tap Refresh.', 'Hindi makita. Pindutin ang I-refresh.'));
        const mine = await getQuiet(db.collection('availability').where('memberId', '==', info.memberId));
        const batch = db.batch();
        const cleared = [];
        mine.forEach((d) => { const v = d.data(); if (v.fromAway === id && v.by === 'member' && String(v.date) >= todayIso()) { batch.delete(d.ref); cleared.push(Number(v.eventId)); } });
        batch.delete(away.ref);
        const online = await commit(batch.commit());
        if (online) await markMine(info, cleared, null);
        return { kind: 'ok', text: online ? T('Removed.', 'Naalis na.') : T('Removed on this phone. It will be sent when you are online.', 'Naalis sa phone na ito. Ipapadala ito kapag may internet ka na.') };
    }

    /* ---------------------------------------------------------------- replacements (web-1.14) */

    /*
     * Same as the Android usher app (online-proxy.js): on the service day, until it starts, a member
     * who backs out finds their own replacement. proxies/{assignmentId}: open -> accepted (first joined
     * member) or named (someone from Messenger, a leader confirms) -> done. The post stays theirs until then.
     */
    const PROXY_ID = /^[0-9]{1,20}$/;
    let wantedProxy = '';
    /* 1.15: requests opened from a link stay on the page, also when this member was not asked by name. */
    const linked = new Set((() => { try { return JSON.parse(sessionStorage.getItem('usher-proxy-links') || '[]'); } catch (_) { return []; } })());
    function openedLink(id) {
        wantedProxy = id;
        linked.add(id);
        try { sessionStorage.setItem('usher-proxy-links', JSON.stringify([...linked])); } catch (_) { /* private mode */ }
    }
    /** 1.15: is this member asked? No list = every member. */
    const asksMe = (r, me) => !Array.isArray(r.to) || r.to.map(Number).includes(Number(me)) || linked.has(r.id);
    /** 1.52: did this member already accept another post of that service? The schedule has it only once a leader's app
     * records it. had = the services where I have a post in any state: there the schedule itself says it. */
    const tookIn = (requests, me, eventId, had) => Array.from(requests).some((r) => Number(r.proxyId) === Number(me) && Number(r.eventId) === Number(eventId)
        && (r.status === 'accepted' || (r.status === 'done' && !!had && !had.has(Number(eventId)))));
    const chatLink = (key, label, cls) => `<a class="${cls || 'button-secondary'} button-block" href="#chat=${esc(key)}">${label}</a>`;
    const inWindow = (date, start) => date === todayIso() && (!start || nowLocal().slice(11, 16) < String(start).slice(0, 5));
    const whenOf = (d) => [shortDate(d.date), timeText(d.start), d.venue].filter(Boolean).join(' · ');
    const proxyRef = (id) => ensureFirebase().db.doc('proxies/' + id);
    const fromServer = (path) => withTimeout(ensureFirebase().db.doc(path).get({ source: 'server' }), NET_MS);

    /** Today's requests by assignment id; null = the online rules don't have them yet. */
    async function loadProxies() {
        const map = new Map();
        try {
            (await getQuiet(ensureFirebase().db.collection('proxies').where('date', '==', todayIso()))).forEach((d) => map.set(d.id, Object.assign({ id: d.id }, d.data())));
        } catch (error) {
            console.warn(error);
            return null;
        }
        return map;
    }

    function proxyShare(r, withLink) {
        const p = [r.role, r.eventType, whenOf(r)].join(' · ');
        const link = withLink ? location.origin + location.pathname + '#proxy=' + r.id : '';
        const text = T(`Hi! I can’t serve today: ${p}. Can you take my place?${link ? ` Tap this to accept: ${link}` : ' Please tell me if you can. Thank you!'}`,
            `Hi! Hindi ako makakapag-serve ngayon: ${p}. Puwede ka bang pumalit sa akin?${link ? ` Pindutin ito para tanggapin: ${link}` : ' Sabihan mo ako kung puwede ka. Salamat!'}`);
        return `<button type="button" class="button-secondary button-block" data-act="proxy" data-text="${esc(text)}">${T('Share in Messenger', 'I-share sa Messenger')}</button>`;
    }
    const proxyButton = (act, id, label, cls) => `<button type="button" class="${cls} button-block" data-act="proxy-${act}" data-id="${esc(id)}">${label}</button>`;

    /** 1.15: the three ways to ask. The member may use one, or all of them for the same request. */
    function askOptions(id, r, duty, ctx) {
        const open = !!r && r.status === 'open';
        const everyone = open && !Array.isArray(r.to);
        const asked = new Set(open && Array.isArray(r.to) ? r.to.map(Number) : []);
        const people = ctx.people.filter((p) => p.kind !== 'leader' && p.key !== 'm' + Number(duty.memberId) && !ctx.inEvent.has(Number(p.key.slice(1))));
        const list = people.map((p) => (asked.has(Number(p.key.slice(1)))
            ? `<li data-name="${esc(p.name.toLowerCase())}">${chatLink(p.key, `${esc(niceName(p.name))} <span class="proxy-asked">${T('asked · open chat', 'natanong na · buksan ang chat')}</span>`, 'button-ghost')}</li>`
            : `<li data-name="${esc(p.name.toLowerCase())}"><button type="button" class="button-secondary button-block" data-act="proxy-ask" data-id="${esc(id)}" data-key="${esc(p.key)}" data-name="${esc(p.name)}">${esc(niceName(p.name))}</button></li>`)).join('');
        return `
            ${everyone ? '' : proxyButton('all', id, T('Ask all members', 'Tanungin ang lahat ng member'), 'button-secondary')}
            <details class="proxy-pick"><summary class="button-secondary button-block">${T('Ask one member in chat', 'Tanungin ang isang member sa chat')}</summary>
                ${people.length ? `<label class="sr-only" for="proxy-search-${esc(id)}">${T('Search', 'Hanapin')}</label>
                    <input id="proxy-search-${esc(id)}" class="text-input" type="search" data-filter="proxy-people-${esc(id)}" placeholder="${T('Search by name', 'Hanapin ang pangalan')}" autocomplete="off">
                    <ul class="proxy-people" id="proxy-people-${esc(id)}">${list}</ul>`
        : `<p class="help">${T('Nobody else on the app is free in this service. Use Messenger.', 'Walang ibang member sa app na walang post sa service na ito. Gamitin ang Messenger.')}</p>`}
            </details>
            ${open ? proxyShare(r, true) : proxyButton('link', id, T('Get a link for Messenger', 'Kumuha ng link para sa Messenger'), 'button-secondary')}`;
    }

    /** Inside my duty on the service day. '' when it doesn't apply. */
    function proxyBoxHtml(duty, requests, ctx) {
        const id = String(duty.id);
        const r = requests && requests.get(id);
        const status = r ? r.status : '';
        const by = r ? esc(niceName(r.proxyName)) : '';
        const said = noteHtml('proxy-' + id);
        const talk = r && r.proxyId ? chatLink('m' + Number(r.proxyId), T(`Message ${by}`, `I-message si ${by}`)) : '';
        const canTalk = r && r.proxyId && ctx.people.some((p) => p.key === 'm' + Number(r.proxyId));
        /* web-1.14.1: settled. "Replaced" alone doesn't say by whom. */
        if (duty.status === 'Replaced' && status === 'done') {
            return `<div class="notice notice-ok proxy" role="note" id="proxy-${esc(id)}"><p><strong>${T(`${by} is taking your place.`, `Si ${by} ang papalit sa iyo.`)}</strong></p>${said}${canTalk ? talk : ''}</div>`;
        }
        if (duty.status !== 'Assigned' || duty.eventStatus === 'Cancelled' || !inWindow(duty.date, duty.start)) return '';
        const cancel = proxyButton('cancel', id, T('Never mind, I can serve', 'Huwag na, makakapag-serve ako'), 'button-ghost');
        let html;
        if (!requests) {
            html = `<p>${T('Can’t come today? You find your own replacement, and tell the Director who it is.', 'Hindi makakapunta ngayon? Ikaw ang maghahanap ng kapalit, at sabihan ang Director kung sino.')}</p>
                ${proxyShare(duty, false)}`;
        } else if (status === 'open') {
            const names = Array.isArray(r.to) ? r.to.map((m) => ctx.people.find((p) => p.key === 'm' + Number(m))).filter(Boolean).map((p) => niceName(p.name)) : null;
            html = `<p><strong>${T('Looking for a replacement', 'Naghahanap ng kapalit')}</strong></p>
                ${r.declined ? `<p>${T(`${esc(niceName(r.declined))} was not confirmed. Find someone else.`, `Hindi nakumpirma si ${esc(niceName(r.declined))}. Maghanap ng iba.`)}</p>` : ''}
                <p>${names ? (names.length ? T('Asked: ', 'Natanong na: ') + esc(names.join(', ')) + '. ' : '') : T('All members were asked. ', 'Natanong na ang lahat ng member. ')}${T('The post is still yours until someone accepts.', 'Sa iyo pa rin ang post hangga’t walang tumatanggap.')}</p>
                ${said}
                ${askOptions(id, r, duty, ctx)}
                <details class="proxy-named"${note && note.anchor === 'proxy-' + id && note.open ? ' open' : ''}><summary class="button-secondary button-block">${T('I found someone', 'May nahanap na ako')}</summary>
                    <form class="form" data-form="proxy-name" data-id="${esc(id)}" novalidate>
                        <p class="help">${T('For someone who agreed in Messenger but is not on the app. Your Director confirms it.', 'Para sa pumayag sa Messenger pero wala sa app. Ang Director ang magkukumpirma.')}</p>
                        <label for="proxy-name-${esc(id)}">${T('Who will take your place?', 'Sino ang papalit sa iyo?')}</label>
                        <input id="proxy-name-${esc(id)}" class="text-input" type="text" name="name" maxlength="80" autocomplete="off">
                        <button type="submit" class="button button-block">${T('Send to my Director', 'Ipadala sa Director')}</button>
                    </form></details>
                ${cancel}`;
        } else if (status === 'named') {
            html = `<p><strong>${T(`Waiting for your Director to confirm ${by}`, `Hinihintay ang kumpirmasyon ng Director kay ${by}`)}</strong></p>
                <p>${T('The post is still yours until it is confirmed.', 'Sa iyo pa rin ang post hangga’t hindi nakukumpirma.')}</p>
                ${said}${ctx.leaderKey ? chatLink(ctx.leaderKey, T('Message my Director', 'I-message ang Director')) : ''}
                ${proxyButton('open', id, T('Look for someone else', 'Maghanap ng iba'), 'button-secondary')}${cancel}`;
        } else if (status === 'accepted' || status === 'done') {
            html = `<p><strong>${T(`${by} is taking your place.`, `Si ${by} ang papalit sa iyo.`)}</strong></p>
                <p>${T('Your Director was told. You don’t need to do anything else.', 'Nasabihan na ang Director. Wala ka nang kailangang gawin.')}</p>${said}${canTalk ? talk : ''}`;
        } else {
            html = `<p><strong>${T('Can’t come today? Find a replacement', 'Hindi makakapunta ngayon? Hanap ng kapalit')}</strong></p>
                <p>${T('It is already the service day, so you find your own. Choose how to ask. Your Director is told.', 'Araw na ng service, kaya ikaw ang maghahanap. Piliin kung paano magtatanong. Sasabihan ang Director.')}</p>
                ${said}${status === 'closed' ? proxyShare(r, false) : askOptions(id, r, duty, ctx)}`;
        }
        return `<div class="notice notice-${status === 'accepted' || status === 'done' ? 'ok' : 'warn'} proxy" role="note" id="proxy-${esc(id)}">${html}</div>`;
    }

    /** Other members' requests, and the ones this member accepted. */
    function proxyListHtml(info, requests, duties, people, replies) {
        if (!requests) return '';
        const me = Number(info.memberId);
        const busyIn = new Set(duties.filter((d) => d.status === 'Assigned' || d.status === 'Served').map((d) => Number(d.eventId)));
        const had = new Set(duties.map((d) => Number(d.eventId)));
        const cards = [];
        for (const r of requests.values()) {
            const taken = Number(r.proxyId) === me && (r.status === 'accepted' || r.status === 'done');
            if (taken && busyIn.has(Number(r.eventId))) continue;
            const title = `<p class="duty-date">${T('Today', 'Ngayong araw')}</p><h3 class="duty-title">${esc(r.role)}</h3><p class="duty-when">${esc(r.eventType)} · ${esc(whenOf(r))}</p>`;
            const said = noteHtml('proxy-' + r.id);
            const who = esc(niceName(r.memberName));
            const talk = people.some((p) => p.key === 'm' + Number(r.memberId)) ? chatLink('m' + Number(r.memberId), T(`Message ${who}`, `I-message si ${who}`)) : '';
            if (taken) {
                cards.push(`<li class="card duty" id="proxy-${esc(r.id)}">${title}<p class="answer is-yes">✓ ${T(`You are taking the place of ${who}. Thank you!`, `Ikaw ang papalit kay ${who}. Salamat!`)}</p>${said}${talk}</li>`);
            } else if (Number(r.memberId) !== me && r.status === 'open' && asksMe(r, me) && inWindow(r.date, r.start)) {
                cards.push(`<li class="card duty has-conflict" id="proxy-${esc(r.id)}">${title}
                    <p>${T(`${who} can’t come. Can you take their place?`, `Hindi makakapunta si ${who}. Puwede ka bang pumalit?`)}</p>${said}
                    ${busyIn.has(Number(r.eventId)) || tookIn(requests.values(), me, r.eventId, had) ? `<p class="help">${T('You already have a post in this service.', 'May post ka na sa service na ito.')}</p>` : proxyButton('accept', r.id, T('Yes, I will take it', 'Oo, ako ang papalit'), 'button')}
                    ${talk}</li>`);
            } else if (wantedProxy === r.id && Number(r.memberId) !== me) {
                cards.push(`<li class="card duty" id="proxy-${esc(r.id)}">${title}${said}<p>${T('This one is settled already. Thank you for checking!', 'Ayos na ito, may kapalit na o hindi na kailangan. Salamat sa pagtingin!')}</p></li>`);
            }
        }
        /* web-1.21: the same link also opens a call before the service day, or my own duty (reply.js). */
        const elsewhere = duties.some((d) => String(d.id) === String(wantedProxy)) || (replies && replies.calls.has(String(wantedProxy)));
        const gone = wantedProxy && !elsewhere && !requests.has(wantedProxy) ? `<p class="help">${T('That request is over.', 'Tapos na ang request na iyon.')}</p>` : '';
        return cards.length || gone ? `<h2 class="section">${T('Replacement needed', 'Kailangan ng kapalit')}</h2>${gone}${cards.length ? `<ul class="duties">${cards.join('')}</ul>` : ''}` : '';
    }

    /** One change of a request; the refusal of the rules in plain words. → { kind, text } */
    async function proxyAct(act, info, id, name) {
        if (!PROXY_ID.test(id)) throw new Error(T('Not found.', 'Hindi makita.'));
        /* The card stays on the page with the result, also when the request is over. */
        if (act === 'accept') openedLink(id);
        try {
            return { kind: 'ok', text: await proxyJobs[act](info, id, name) };
        } catch (error) {
            if (error && error.code === 'permission-denied') throw new Error(T('That can’t be changed any more. It may be settled already, or the service day is over.', 'Hindi na ito mababago. Baka ayos na, o tapos na ang araw ng service.'));
            throw error;
        }
    }
    const proxyJobs = {
        /* 1.15: change = { all: true } | { ask: memberId } | {} (only the link). */
        async spread(info, id, change) {
            const [duty, old] = await Promise.all([fromServer('assignments/' + id), fromServer('proxies/' + id)]);
            if (!duty.exists || Number(duty.data().memberId) !== Number(info.memberId) || duty.data().status !== 'Assigned') throw new Error(T('This post is no longer yours.', 'Hindi na sa iyo ang post na ito.'));
            const a = duty.data();
            if (!inWindow(a.date, a.start)) throw new Error(T('This is only for the service day, before it starts.', 'Para lang ito sa araw ng service, bago magsimula.'));
            const wasOpen = old.exists && old.data().status === 'open';
            let to = wasOpen ? (Array.isArray(old.data().to) ? old.data().to.map(Number) : null) : [];
            if (change.all) to = null;
            else if (change.ask && to && !to.includes(change.ask)) to = to.concat(change.ask);
            const write = (extra) => withTimeout(old.exists ? proxyRef(id).update(Object.assign({ status: 'open', proxyName: null, declined: null, at: ts() }, extra)) : proxyRef(id).set(Object.assign({
                assignmentId: Number(id), eventId: a.eventId, date: a.date, start: a.start, eventType: a.eventType, venue: a.venue, role: a.role,
                memberId: a.memberId, memberName: info.name, status: 'open', proxyId: null, proxyName: null, declined: null, at: ts(),
            }, extra)), NET_MS);
            try {
                await write({ to });
            } catch (error) {
                /* Rules from before 1.15 don't know "to": the request then shows for everyone. */
                if (!error || error.code !== 'permission-denied') throw error;
                await write({});
            }
            const sent = change.all || !wasOpen ? await callRelay('proxy', id) : { ok: true };
            return { a, sent };
        },
        async all(info, id) {
            const { sent } = await proxyJobs.spread(info, id, { all: true });
            return sent.ok ? T('Sent to your Director and all members.', 'Naipadala na sa Director at sa lahat ng member.')
                : T('Saved. Ask in chat or Messenger too, so they see it right away.', 'Na-save. Magtanong din sa chat o Messenger para makita nila agad.');
        },
        async link(info, id) {
            await proxyJobs.spread(info, id, {});
            return T('The link is ready. Tap “Share in Messenger”.', 'Handa na ang link. Pindutin ang “I-share sa Messenger”.');
        },
        async ask(info, id, who) {
            const { a } = await proxyJobs.spread(info, id, { ask: Number(who.key.slice(1)) });
            const p = [a.role, a.eventType, whenOf(a)].join(' · ');
            await sendText(info, who.key, who.name, T(`Hi! I can’t serve today: ${p}. Can you take my place? You can accept at the top of this chat.`,
                `Hi! Hindi ako makakapag-serve ngayon: ${p}. Puwede ka bang pumalit sa akin? Puwede mong tanggapin sa itaas ng chat na ito.`), true);
        },
        async cant(info, id, who) {
            await sendText(info, who.key, who.name, T('Sorry, I can’t take your place today.', 'Pasensya na, hindi ako makakapalit ngayon.'), true);
        },
        async open(info, id) {
            await proxyJobs.spread(info, id, {});
            return T('OK. Choose who to ask next.', 'Sige. Piliin kung sino ang susunod na tatanungin.');
        },
        async cancel(info, id) {
            await withTimeout(proxyRef(id).update({ status: 'cancelled', proxyName: null, declined: null, at: ts() }), NET_MS);
            await callRelay('proxy', id);
            return T('OK, the post is still yours. Your Director was told.', 'Sige, sa iyo pa rin ang post. Nasabihan ang Director.');
        },
        async name(info, id, name) {
            if (!name) throw new Error(T('Type the name of who will take your place.', 'Ilagay ang pangalan ng papalit sa iyo.'));
            await withTimeout(proxyRef(id).update({ status: 'named', proxyName: name, declined: null, at: ts() }), NET_MS);
            await callRelay('proxy', id);
            return T('Sent to your Director.', 'Naipadala na sa Director.');
        },
        async accept(info, id) {
            const { db } = ensureFirebase();
            const late = () => new Error(T('Someone else already took it. Thank you!', 'May nauna nang tumanggap. Salamat!'));
            const snap = await fromServer('proxies/' + id);
            if (!snap.exists || snap.data().status !== 'open') throw late();
            const r = snap.data();
            if (!inWindow(r.date, r.start)) throw new Error(T('The service has already started.', 'Nagsimula na ang service.'));
            const mine = await withTimeout(db.collection('assignments').where('memberId', '==', info.memberId).get({ source: 'server' }), NET_MS);
            const today = await withTimeout(db.collection('proxies').where('date', '==', r.date).get({ source: 'server' }), NET_MS);
            const had = new Set(mine.docs.map((d) => Number(d.data().eventId)));
            let has = tookIn(today.docs.map((d) => d.data()), info.memberId, r.eventId, had);
            mine.forEach((d) => { const a = d.data(); if (Number(a.eventId) === Number(r.eventId) && a.status === 'Assigned') has = true; });
            if (has) throw new Error(T('You already have a post in this service.', 'May post ka na sa service na ito.'));
            const old = (await loadAnswers(info).catch(() => new Map())).get(Number(r.eventId));
            try {
                await withTimeout(db.runTransaction(async (t) => {
                    const now = await t.get(proxyRef(id));
                    if (!now.exists || now.data().status !== 'open') throw late();
                    t.update(proxyRef(id), { status: 'accepted', proxyId: Number(info.memberId), proxyName: info.name, declined: null, at: ts() });
                    /* Their earlier "can't serve" answer no longer holds (unless a leader set it). */
                    if (old && old.by === 'member' && old.status === 'Unavailable') {
                        t.set(db.doc('availability/' + avId(r.eventId, info.memberId)), {
                            eventId: Number(r.eventId), memberId: Number(info.memberId), memberName: info.name || '', date: r.date, eventType: r.eventType || '',
                            status: 'Available', reason: null, by: 'member', fromAway: null, at: ts(),
                        });
                    }
                }), 20000);
            } catch (error) {
                if (error && error.code === 'permission-denied') throw late();
                throw error;
            }
            const told = await callRelay('proxy', id);
            /* 1.15: the two of them always get a chat, however the request reached this member. */
            const p = [r.role, r.eventType, whenOf(r)].join(' · ');
            await sendText(info, 'm' + Number(r.memberId), r.memberName || '', T(`Yes, I will take your place: ${p}.`, `Oo, ako ang papalit sa iyo: ${p}.`), !told.ok).catch((e) => console.warn(e));
            return 'm' + Number(r.memberId);
        },
    };

    /** A Messenger link opened where nobody is joined: Android opens its app, an iPhone its Home Screen app. */
    function proxyLinkScreen() {
        const android = /Android/i.test(navigator.userAgent);
        const page = `
            <h1 class="title">${T('Replacement needed', 'Kailangan ng kapalit')}</h1>
            ${langSwitch()}
            <p>${T('A member can’t serve today and is asking if you can take their place.', 'May member na hindi makakapag-serve ngayon at nagtatanong kung puwede kang pumalit.')}</p>
            ${android ? `<a class="button button-block" href="intent://kapalit/${wantedProxy}#Intent;scheme=ushering;package=com.usheringministry.mobile;end">${T('Open in the Ushering app', 'Buksan sa Ushering app')}</a>
                <p class="help">${T('If nothing opens, open the Ushering app yourself. The request is on top.', 'Kung walang bumukas, ikaw na ang magbukas ng Ushering app. Nasa itaas ang request.')}</p>`
        : `<p class="notice notice-info">${T('Open <strong>Ushering</strong> from your Home Screen. The request is on top.', 'Buksan ang <strong>Ushering</strong> sa Home Screen mo. Nasa itaas ang request.')}</p>`}
            <button type="button" class="button-secondary button-block" data-act="proxy-join">${T('I have an invite code', 'May invite code ako')}</button>
            <p class="help">${T('Not on the app? Reply in Messenger that you can. Your Director will confirm it.', 'Wala sa app? Mag-reply sa Messenger na puwede ka. Ang Director ang magkukumpirma.')}</p>`;
        render(HV ? `<div class="uh-home uh-join uh-link">${page}</div>` : page);
    }

    /* ---------------------------------------------------------------- chat */

    const live = { unsub: null, chatId: null };
    const myKey = (info) => 'm' + Number(info.memberId);
    const chatIdOf = (a, b) => [a, b].sort().join('__');
    const millis = (t) => (t && typeof t.toMillis === 'function' ? t.toMillis() : 0);
    function clockText(ms) {
        if (!ms) return '';
        const d = new Date(ms);
        const hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        return d.toDateString() === new Date().toDateString() ? hm : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + hm;
    }
    function initials(name) {
        return String(name || '?').split(/[\s,]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
    }
    function niceName(name) {
        return String(name || '').split(',').map((x) => x.trim()).filter(Boolean).reverse().join(' ');
    }

    async function loadDirectory() {
        try {
            const snap = await getQuiet(ensureFirebase().db.doc('config/directory'));
            const people = snap.exists && Array.isArray(snap.data().people) ? snap.data().people : [];
            return people.filter((p) => p && KEY.test(p.key));
        } catch (error) {
            console.warn(error);
            return [];
        }
    }
    async function loadChats(key) {
        const snap = await getQuiet(ensureFirebase().db.collection('chats').where('members', 'array-contains', key));
        const chats = [];
        snap.forEach((d) => chats.push(Object.assign({ id: d.id }, d.data())));
        chats.sort((a, b) => millis(b.last && b.last.at) - millis(a.last && a.last.at));
        chats.fromCache = !!(snap.metadata && snap.metadata.fromCache);
        return chats;
    }
    const unreadOf = (c, key) => !!(c.last && c.last.from && c.last.from !== key && millis(c.last.at) > millis(c.read && c.read[key]));

    async function messagesButton(info, chatsJob) {
        let n = 0;
        try { n = (await chatsJob).filter((c) => unreadOf(c, myKey(info))).length; } catch (_) { /* offline */ }
        chatCount = n;
        return `<a class="button-secondary button-block messages-button" href="#chats">${T('Messages', 'Mga mensahe')}${n ? ` <span class="chat-badge" aria-label="${n} ${T('new', 'bago')}">${n}</span>` : ''}</a>`;
    }

    function stopLive() {
        stopFollow();
        if (live.unsub) { try { live.unsub(); } catch (_) { /* gone */ } }
        if (live.wait) { try { live.wait(); } catch (_) { /* gone */ } }
        if (live.cardOff) { try { live.cardOff(); } catch (_) { /* gone */ } }
        if (live.sideOff) { try { live.sideOff(); } catch (_) { /* gone */ } }
        live.unsub = null;
        live.wait = null;
        live.cardOff = null;
        live.sideOff = null;
        live.chatId = null;
    }

    async function chatsScreen(info) {
        stopLive();
        if (onPhone()) return phoneChats(info);
        if (HV) return wideChats(info);
        render(`<p class="loading">${T('Loading messages…', 'Nilo-load ang mga mensahe…')}</p>`);
        const key = myKey(info);
        let chats = [];
        let problem = '';
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
            chats = await loadChats(key);
        } catch (error) {
            problem = plain(error);
        }
        if (screen !== 'chats') return;
        const people = (await loadDirectory()).filter((p) => p.key !== key);
        if (screen !== 'chats') return;
        if (wide.matches) {
            sideHtml = chatListHtml(chats, people, key, problem, '');
            render(chatPanes(`<p class="empty chat-pick">${T('Choose a chat on the left, or start a new one.', 'Pumili ng usapan sa kaliwa, o magsimula ng bago.')}</p>`));
            startSide(people, key, '');
            return;
        }
        render(`<a class="back-link" href="#">‹ ${T('Your duties', 'Mga duty mo')}</a>` + chatListHtml(chats, people, key, problem, ''));
    }

    /** The chats and the names for HV.chats; `open` = who the chat beside the list is with (web-1.32, wide layout). */
    function chatsHtml(v, key, open) {
        return HV.chats({
            open,
            chats: v.chats.map((c) => {
                const other = c.members.find((k) => k !== key);
                const p = v.people.find((x) => x.key === other);
                return { other, name: niceName((p && p.name) || (c.names && c.names[other]) || T('Someone', 'Isang tao')), unread: unreadOf(c, key),
                    text: c.last ? (c.last.from === key ? T('You: ', 'Ikaw: ') : '') + c.last.text : '', time: clockText(millis(c.last && c.last.at)) };
            }),
            people: v.people.map((p) => ({ key: p.key, name: niceName(p.name), find: `${p.name} ${niceName(p.name)}`.toLowerCase() })),
        });
    }

    /** web-1.26: the chats on a phone, as on Android (1.41). */
    function phoneChats(info) {
        const key = myKey(info);
        const html = (v) => chatsHtml(v, key);
        return phoneSub('chats', {
            title: T('Messages', 'Mga mensahe'),
            wait: T('Getting your messages…', 'Kinukuha ang mga mensahe mo…'),
            fail: T('The messages could not be loaded. Check the internet connection.', 'Hindi ma-load ang mga mensahe. Tingnan ang internet connection.'),
            failTitle: T('Can’t load the messages', 'Hindi ma-load ang mga mensahe'),
            old: T('These are the messages saved on this phone.', 'Ito ang mga mensaheng naka-save sa phone na ito.'),
        }, chatsKept && chatsKept.uid === info.uid ? html(chatsKept) : '', async () => {
            const [chats, all] = await Promise.all([loadChats(key), loadDirectory()]);
            const people = all.filter((p) => p.key !== key);
            if (chats.fromCache && !chats.length && !people.length) return { html: '', cached: true };
            chatsKept = { uid: info.uid, key, chats, people };
            chatCount = chats.filter((c) => unreadOf(c, key)).length;
            return { html: html(chatsKept), cached: chats.fromCache };
        });
    }

    /** web-1.32: the chats on a computer: the list on the left, the open chat beside it. */
    async function wideChats(info) {
        const key = myKey(info);
        const pick = `<div class="chat-pick">${HV.nothing('message', T('Choose a chat', 'Pumili ng usapan'), T('It opens here. To write to someone new, choose “New message”.', 'Dito ito bubukas. Para sumulat sa iba, piliin ang “Bagong mensahe”.'))}</div>`;
        const kept = chatsKept && chatsKept.uid === info.uid ? chatsKept : null;
        sideHtml = kept ? chatListHtml(kept.chats, kept.people, key, '', '') : HV.skeleton(T('Getting your messages…', 'Kinukuha ang mga mensahe mo…'));
        render(chatPanes(pick));
        try {
            await withTimeout(ensureFirebase().ready, NET_MS, T('The messages could not be loaded. Check the internet connection.', 'Hindi ma-load ang mga mensahe. Tingnan ang internet connection.'));
            const [chats, all] = await Promise.all([loadChats(key), loadDirectory()]);
            if (screen !== 'chats') return;
            const people = all.filter((p) => p.key !== key);
            if (chats.fromCache && !chats.length && !people.length) throw new Error(T('You are offline, and nothing is saved on this computer yet.', 'Offline ka, at wala pang naka-save sa computer na ito.'));
            chatsKept = { uid: info.uid, key, chats, people };
            const html = chatListHtml(chats, people, key, '', '');
            const box = document.getElementById('chat-side');
            if (box && html !== sideHtml) box.innerHTML = html;
            sideHtml = html;
            chatsOffline(chats.fromCache, '');
            placeRail();
            startSide(people, key, '');
        } catch (error) {
            console.warn(error);
            if (screen !== 'chats') return;
            sideHtml = '';
            render(`<div class="uh-home">${HV.failed(plain(error), T('Can’t load the messages', 'Hindi ma-load ang mga mensahe'))}</div>`);
        }
    }
    /** The note above the list, or above the messages of the open chat. */
    function chatsOffline(off, open) {
        const box = document.getElementById('chat-offline');
        if (!box || !HV) return;
        if (!off) HV.updated(false, open ? 'chat' : 'chats');
        if (box.hasChildNodes() === !!off) return;
        box.innerHTML = !off ? '' : HV.updated(true, open ? 'chat' : 'chats', open
            ? T('These are the saved messages. You can send when you have internet again.', 'Ito ang mga naka-save na mensahe. Makakapag-send ka kapag may internet na.')
            : T('These are the messages saved on this computer.', 'Ito ang mga mensaheng naka-save sa computer na ito.'));
    }

    /** The chats and the "New message" list; `open` is the chat shown beside it (wide layout). */
    function chatListHtml(chats, people, key, problem, open) {
        chatCount = chats.filter((c) => unreadOf(c, key)).length;
        if (HV) return `<h1 class="title">${T('Messages', 'Mga mensahe')}</h1>${open ? '' : '<div id="chat-offline"></div>'}<div class="uh-home">${chatsHtml({ chats, people }, key, open)}</div>`;
        const nameOf = (c) => {
            const other = c.members.find((k) => k !== key);
            const p = people.find((x) => x.key === other);
            return { other, name: (p && p.name) || (c.names && c.names[other]) || T('Someone', 'Isang tao') };
        };
        const rows = chats.map((c) => {
            const { other, name } = nameOf(c);
            const unread = unreadOf(c, key);
            const last = c.last ? (c.last.from === key ? T('You: ', 'Ikaw: ') : '') + c.last.text : '';
            return `<li><a class="card chat-row${unread ? ' is-unread' : ''}" href="#chat=${esc(other)}"${other === open ? ' aria-current="page"' : ''}>
                <span class="chat-avatar" aria-hidden="true">${esc(initials(name))}</span>
                <span class="chat-row-main"><strong>${esc(niceName(name))}${/^l/.test(other) ? ` <span class="chat-role">Leader</span>` : ''}</strong><span class="chat-last">${esc(last)}</span></span>
                <span class="chat-time">${esc(clockText(millis(c.last && c.last.at)))}${unread ? `<span class="chat-dot" aria-label="${T('New message', 'Bagong mensahe')}"></span>` : ''}</span></a></li>`;
        }).join('');
        const talked = new Set(chats.map((c) => nameOf(c).other));
        const pick = people.map((p) => `<li><a class="card chat-row chat-person" href="#chat=${esc(p.key)}" data-name="${esc(p.name.toLowerCase())}">
                <span class="chat-avatar" aria-hidden="true">${esc(initials(p.name))}</span>
                <span class="chat-row-main"><strong>${esc(niceName(p.name))}${p.kind === 'leader' ? ` <span class="chat-role">Leader</span>` : ''}</strong><span class="chat-last">${p.kind === 'leader' ? 'Leader' : 'Usher'}${talked.has(p.key) ? T(' · you have a chat', ' · may usapan na kayo') : ''}</span></span></a></li>`).join('');
        return `
            <h1 class="title">${T('Messages', 'Mga mensahe')}</h1>
            ${problem ? `<p class="notice notice-danger" role="alert">${esc(problem)}</p>` : ''}
            <details class="card chat-new"${rows ? '' : ' open'}>
                <summary class="button-secondary button-block">${T('New message', 'Bagong mensahe')}</summary>
                ${people.length ? `<label class="sr-only" for="chat-search">${T('Search', 'Hanapin')}</label>
                    <input id="chat-search" class="text-input" type="search" placeholder="${T('Search by name', 'Hanapin ang pangalan')}" autocomplete="off">
                    <ul class="duties" id="chat-people">${pick}</ul>`
                    : `<p class="help">${T('Nobody to message yet. People show up here once they use the app (the leader’s phone updates the list when it publishes).', 'Wala pang puwedeng i-message. Lalabas dito ang mga tao kapag gumagamit na sila ng app.')}</p>`}
            </details>
            ${rows ? `<ul class="duties chat-list" aria-label="${T('Chats', 'Mga usapan')}">${rows}</ul>` : `<p class="empty">${T('No messages yet. Start a chat above.', 'Wala pang mensahe. Magsimula ng usapan sa itaas.')}</p>`}`;
    }

    /* Wide layout: the chats on the left stay there and follow new messages by themselves. */
    function chatPanes(html) {
        return `<div class="chat-two"><section class="chat-side" id="chat-side" aria-label="${T('Chats', 'Mga usapan')}">${sideHtml}</section><section class="chat-main">${html}</section></div>`;
    }
    function startSide(people, key, open) {
        if (live.sideOff) { try { live.sideOff(); } catch (_) { /* gone */ } }
        let fromServer = false;
        live.sideOff = ensureFirebase().db.collection('chats').where('members', 'array-contains', key).onSnapshot({ includeMetadataChanges: true }, (snap) => {
            const box = document.getElementById('chat-side');
            if (!box) return;
            /* The first list can come from this computer while the server is still being asked. */
            if (!snap.metadata.fromCache) fromServer = true;
            if (fromServer) chatsOffline(snap.metadata.fromCache, open);
            const chats = snap.docs.map((d) => Object.assign({ id: d.id }, d.data({ serverTimestamps: 'estimate' })));
            chats.sort((a, b) => millis(b.last && b.last.at) - millis(a.last && a.last.at));
            const html = chatListHtml(chats, people, key, '', open);
            placeRail();
            if (html === sideHtml) return;
            sideHtml = html;
            /* What was typed or opened in "New message", the scroll and the focus stay. */
            const list = box.querySelector('.chat-list');
            const fresh = document.createElement('template');
            fresh.innerHTML = html;
            const next = fresh.content.querySelector('.chat-list');
            if (!list || !next) { box.innerHTML = html; return; }
            const at = Array.from(list.querySelectorAll('a')).find((a) => a === document.activeElement);
            const href = at && at.getAttribute('href');
            list.replaceWith(next);
            const again = href && Array.from(next.querySelectorAll('a')).find((a) => a.getAttribute('href') === href);
            if (again) again.focus({ preventScroll: true });
        }, (error) => { console.warn(error); });
    }
    /** Wide layout: the next services where the person in this chat has a post. */
    async function chatAbout(other) {
        const box = document.getElementById('chat-about');
        if (!box || !/^m/.test(other)) return;
        const id = Number(other.slice(1));
        const today = todayIso();
        let list = [];
        try {
            list = docsOf(await getQuiet(ensureFirebase().db.collection('events').where('date', '>=', today).where('date', '<=', addDays(today, 28)).orderBy('date').limit(40)));
        } catch (_) { return; }
        if (!box.isConnected) return;
        const next = list.filter((e) => e.status !== 'Cancelled' && e.status !== 'Completed' && Array.isArray(e.roster) && e.roster.some((x) => Number(x.memberId) === id))[0];
        box.textContent = next
            ? `${next.roster.find((x) => Number(x.memberId) === id).role} · ${[shortDate(next.date), timeText(next.start), next.venue].filter(Boolean).join(' · ')}`
            : T('No duty in the next 4 weeks', 'Walang duty sa susunod na 4 na linggo');
    }

    /** The date between messages; today and yesterday in words. */
    function dayWord(ms) {
        const d = new Date(ms);
        if (HV) {
            const back = new Date();
            if (d.toDateString() === back.toDateString()) return T('Today', 'Ngayong araw');
            back.setDate(back.getDate() - 1);
            if (d.toDateString() === back.toDateString()) return T('Yesterday', 'Kahapon');
        }
        return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    }

    function bubbles(list, key) {
        if (!list.length) return `<li class="chat-empty">${T('Say hello! Your message goes straight to their phone.', 'Mag-hello! Diretso sa phone nila ang mensahe mo.')}</li>`;
        let lastDay = '';
        return list.map((m) => {
            const ms = millis(m.at) || Date.now();
            const day = new Date(ms).toDateString();
            const sep = day !== lastDay ? `<li class="chat-day">${esc(dayWord(ms))}</li>` : '';
            lastDay = day;
            return `${sep}<li class="chat-msg${m.from === key ? ' is-mine' : ''}${m.pending ? ' is-pending' : ''}">
                <p class="chat-text">${esc(m.text)}</p>
                <span class="chat-meta">${esc(new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}${m.pending ? T(' · sending…', ' · ipinapadala…') : ''}</span></li>`;
        }).join('');
    }

    function markRead(chatId, key) {
        const seen = chatsKept && chatsKept.key === key && chatsKept.chats.find((c) => c.id === chatId);
        if (seen && seen.last) seen.read = Object.assign({}, seen.read, { [key]: seen.last.at });
        ensureFirebase().db.doc('chats/' + chatId).set({ read: { [key]: ts() } }, { merge: true }).catch(() => { /* not a chat yet */ });
    }

    /** The other person may write first while this empty chat is open: listen as soon as it exists on the server. */
    function waitForChat(chatId, key) {
        live.wait = ensureFirebase().db.collection('chats').where('members', 'array-contains', key).onSnapshot({ includeMetadataChanges: true }, (snap) => {
            const chat = !snap.metadata.fromCache && snap.docs.find((d) => d.id === chatId);
            if (!chat || chat.metadata.hasPendingWrites || live.chatId !== chatId) return;
            startLive(chatId, key);
        }, () => { /* as before: listening starts after the first message sent here */ });
    }

    function startLive(chatId, key) {
        if (live.chatId === chatId && live.unsub) return;
        const cardOff = live.chatId === chatId ? live.cardOff : null;
        const sideOff = live.sideOff;
        if (cardOff) live.cardOff = null;
        live.sideOff = null;
        stopLive();
        live.cardOff = cardOff;
        live.sideOff = sideOff;
        live.chatId = chatId;
        live.unsub = ensureFirebase().db.collection('chats').doc(chatId).collection('messages').orderBy('at').limitToLast(150)
            .onSnapshot({ includeMetadataChanges: true }, (snap) => {
                const log = document.getElementById('chat-log');
                if (!log || log.dataset.chatId !== chatId) { stopLive(); return; }
                const list = [];
                snap.forEach((d) => list.push(Object.assign({ pending: d.metadata.hasPendingWrites }, d.data({ serverTimestamps: 'estimate' }))));
                const nearBottom = !log.dataset.ready || log.scrollHeight - log.scrollTop - log.clientHeight < 120;
                log.innerHTML = bubbles(list, key) + queuedHtml(chatId);
                log.dataset.ready = '1';
                if (nearBottom) log.scrollTop = log.scrollHeight;
                const last = list[list.length - 1];
                if (last && last.from !== key && document.visibilityState === 'visible') markRead(chatId, key);
            }, (error) => {
                /* A chat that doesn't exist yet can't be read: show the empty chat, listen again after the first message. */
                live.unsub = null;
                const log = document.getElementById('chat-log');
                if (log && !log.dataset.ready) log.innerHTML = bubbles([], key);
                if (!error || error.code !== 'permission-denied') console.warn(error);
                else if (log && live.chatId === chatId && !live.wait) waitForChat(chatId, key);
            });
    }

    /** 1.15: today's request between the two people of this chat, on top of it: accept it there. */
    function requestCards(info, other, requests) {
        const me = Number(info.memberId);
        const them = /^m/.test(other) ? Number(other.slice(1)) : 0;
        if (!them) return '';
        return requests.map((r) => {
            const who = esc(niceName(r.memberName));
            const by = esc(niceName(r.proxyName));
            const post = `<p class="duty-when">${esc(r.role)} · ${esc(r.eventType)} · ${esc(whenOf(r))}</p>`;
            const settled = r.status === 'accepted' || r.status === 'done';
            const box = (kind, html) => `<div class="notice notice-${kind} proxy chat-request-card" data-request="${esc(r.id)}">${html}</div>`;
            if (Number(r.memberId) === them) {
                if (settled && Number(r.proxyId) === me) return box('ok', `<p><strong>✓ ${T(`You are taking the place of ${who}.`, `Ikaw ang papalit kay ${who}.`)}</strong></p>${post}`);
                if (!asksMe(r, me)) return '';
                if (r.status === 'open' && inWindow(r.date, r.start)) {
                    return box('warn', `<p><strong>${T(`Can you take the place of ${who} today?`, `Puwede ka bang pumalit kay ${who} ngayon?`)}</strong></p>${post}
                        ${tookIn(requests, me, r.eventId) ? `<p class="help">${T('You already have a post in this service.', 'May post ka na sa service na ito.')}</p>` : proxyButton('accept', r.id, T('Yes, I will take it', 'Oo, ako ang papalit'), 'button')}
                        <button type="button" class="button-ghost button-block" data-act="proxy-cant" data-id="${esc(r.id)}" data-key="${esc(other)}" data-name="${esc(r.memberName)}">${T('Sorry, I can’t', 'Pasensya, hindi ako puwede')}</button>`);
                }
                return Array.isArray(r.to) && settled ? box('info', `<p>${T(`${who} already found a replacement. Thank you!`, `May kapalit na si ${who}. Salamat!`)}</p>`) : '';
            }
            if (Number(r.memberId) === me) {
                if (settled && Number(r.proxyId) === them) return box('ok', `<p><strong>✓ ${T(`${by} is taking your place.`, `Si ${by} ang papalit sa iyo.`)}</strong></p>${post}`);
                if (r.status === 'open' && Array.isArray(r.to) && r.to.map(Number).includes(them) && inWindow(r.date, r.start)) return box('info', `<p>${T('You asked them to take your place. Waiting for the answer.', 'Tinanong mo siya kung puwedeng pumalit. Hinihintay ang sagot.')}</p>${post}`);
            }
            return '';
        }).join('');
    }
    function startCard(info, other) {
        const db = ensureFirebase().db;
        live.cardOff = db.collection('proxies').where('date', '==', todayIso()).onSnapshot((snap) => {
            const box = document.getElementById('chat-request');
            if (!box || box.dataset.with !== other) return;
            /* web-1.15.1: the cards take room from the messages: stay on the newest one, unless the member scrolled up. */
            const log = document.getElementById('chat-log');
            const atEnd = !!log && log.scrollHeight - log.scrollTop - log.clientHeight < 120;
            box.innerHTML = requestCards(info, other, snap.docs.map((d) => Object.assign({ id: d.id }, d.data())));
            if (atEnd) log.scrollTop = log.scrollHeight;
        }, (error) => { console.warn(error); });
    }

    async function chatScreen(info, other) {
        const key = myKey(info);
        if (!KEY.test(other) || other === key) { location.hash = '#chats'; return; }
        const chatId = chatIdOf(key, other);
        if (live.chatId === chatId && document.getElementById('chat-log')) return;
        stopLive();
        const loading = `<p class="loading">${T('Loading…', 'Naglo-load…')}</p>`;
        const phone = onPhone();
        if (phone) {
            const known = chatsKept && chatsKept.uid === info.uid && chatsKept.people.find((x) => x.key === other);
            chatWith = { key: other, name: known ? niceName(known.name) : '' };
            window.scrollTo(0, 0);
        }
        render(phone ? HV.skeleton(T('Getting your messages…', 'Kinukuha ang mga mensahe mo…')) : wide.matches && (sideHtml || HV) ? chatPanes(loading) : loading);
        let people = [];
        let chat = null;
        let offline = false;
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
            people = await loadDirectory();
            try {
                const snap = await getQuiet(ensureFirebase().db.doc('chats/' + chatId));
                chat = snap.exists ? snap.data() : null;
                offline = !!(snap.metadata && snap.metadata.fromCache);
            } catch (error) { /* no chat yet: reading a missing chat is refused */
                offline = !!error && error.code === 'unavailable';
            }
        } catch (error) {
            if (screen !== 'chat:' + other) return;
            if (HV) return render(`<div class="uh-home">${HV.failed(plain(error), T('Can’t load the messages', 'Hindi ma-load ang mga mensahe'))}</div>`);
            return render(`<a class="back-link" href="#chats">‹ ${T('Messages', 'Mga mensahe')}</a><p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`);
        }
        if (screen !== 'chat:' + other) return;
        const p = people.find((x) => x.key === other);
        const name = (p && p.name) || (chat && chat.names && chat.names[other]) || '';
        if (!name) { location.hash = '#chats'; return; }
        if (phone) chatWith = { key: other, name: niceName(name) };
        /* On a phone the name and the way back are in the band. */
        const box = `
            ${phone ? `<h1 class="title">${esc(niceName(name))}</h1>${offline ? HV.updated(true, 'chat', T('These are the saved messages. You can send when you have internet again.', 'Ito ang mga naka-save na mensahe. Makakapag-send ka kapag may internet na.')) : ''}` : `<div class="chat-head"><a class="back-link" href="#chats" aria-label="${T('Back to messages', 'Bumalik sa mga mensahe')}">‹</a>
                ${HV ? PF.avatar(/^m/.test(other) ? other.slice(1) : 0, name, 'chat-avatar') : ''}
                <h1 class="title chat-title">${/^m/.test(other) ? `<button type="button" class="pf-open" data-person="${esc(other.slice(1))}" data-name="${esc(name)}">${esc(niceName(name))}</button>` : esc(niceName(name))}</h1>${/^l/.test(other) ? '<span class="chat-role">Leader</span>' : ''}${/^m/.test(other) ? PR.slot(other.slice(1), 'pr-chat') : ''}${/^m/.test(other) ? '<p class="wide-only chat-about" id="chat-about"></p>' : ''}</div><div id="chat-offline"></div>`}
            <div class="chat-screen">
                <div id="chat-request" data-with="${esc(other)}"></div>
                <ul class="chat-log" id="chat-log" data-chat-id="${esc(chatId)}"${phone ? '' : ' tabindex="0"'} aria-live="polite" aria-label="${T('Messages with', 'Mga mensahe kay')} ${esc(niceName(name))}"><li class="chat-empty">${T('Loading…', 'Naglo-load…')}</li></ul>
                <form class="chat-form" id="chat-form" data-with="${esc(other)}" data-name="${esc(name)}">
                    <label class="sr-only" for="chat-text">${T('Message to', 'Mensahe kay')} ${esc(niceName(name))}</label>
                    <textarea id="chat-text" name="text" rows="1" maxlength="${TEXT_MAX}" placeholder="${T('Message', 'Mensahe')}" enterkeyhint="send" autocomplete="off"></textarea>
                    ${phone ? `<button type="submit" class="button chat-send" aria-label="${T('Send', 'Ipadala')}">${HV.icon('next')}</button>` : `<button type="submit" class="button chat-send">${T('Send', 'Ipadala')}</button>`}
                </form>
            </div>`;
        if (wide.matches) {
            const others = people.filter((x) => x.key !== key);
            try { sideHtml = chatListHtml(await loadChats(key), others, key, '', other); } catch (_) { sideHtml = ''; }
            if (screen !== 'chat:' + other) return;
            render(chatPanes(box));
            if (offline) chatsOffline(true, other);
            startSide(others, key, other);
            chatAbout(other);
        } else {
            render(box);
        }
        startLive(chatId, key);
        startCard(info, other);
    }

    /*
     * 1.12: the rules allow each person 1 message a second and 500 a day (rate/{key}, sent in
     * the same batch as the message). Messages go out one at a time: one that comes too soon
     * waits its turn (shown as "sending…") and is sent by itself, so nothing is lost.
     */
    const DAY_LIMIT = 500;
    const GAP_MS = 1100;
    const outbox = { chain: Promise.resolve(), queued: [], lastAck: 0, rate: null };
    const phDay = (ms) => {
        const d = new Date(ms + 8 * 3600 * 1000);
        return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

    function queuedHtml(chatId) {
        return outbox.queued.filter((q) => q.chatId === chatId).map((q) => `<li class="chat-msg is-mine is-pending" data-queued>
                <p class="chat-text">${esc(q.text)}</p>
                <span class="chat-meta">${T('sending…', 'ipinapadala…')}</span></li>`).join('');
    }
    function showQueued(chatId) {
        const log = document.getElementById('chat-log');
        if (!log || log.dataset.chatId !== chatId) return;
        log.querySelectorAll('[data-queued]').forEach((li) => li.remove());
        if (outbox.queued.some((q) => q.chatId === chatId)) {
            const empty = log.querySelector('.chat-empty');
            if (empty) empty.remove();
            log.insertAdjacentHTML('beforeend', queuedHtml(chatId));
            log.scrollTop = log.scrollHeight;
        }
    }

    async function loadRate(db, key, fresh) {
        if (outbox.rate && outbox.rate.key === key && !fresh) return outbox.rate;
        let day = 0;
        let count = 0;
        try {
            const snap = await withTimeout(db.doc('rate/' + key).get(fresh ? { source: 'server' } : undefined), NET_MS);
            if (snap.exists) {
                day = Number(snap.get('day')) || 0;
                count = Number(snap.get('count')) || 0;
            }
        } catch (error) {
            // Rules older than 1.12 have no rate/: send the message without it until they are published.
            if (error && error.code === 'permission-denied') return (outbox.rate = { key, day: 0, count: 0, legacy: true });
            if (fresh) throw error;
        }
        outbox.rate = { key, day, count };
        return outbox.rate;
    }

    async function commitOne(item) {
        const { db } = ensureFirebase();
        const { key, other, info, otherName, chatId, text } = item;
        const chatRef = db.doc('chats/' + chatId);
        let fresh = false;
        for (let attempt = 0; ; attempt++) {
            await sleep(outbox.lastAck + GAP_MS - Date.now());
            const rate = await loadRate(db, key, fresh);
            const today = phDay(Date.now());
            const count = rate.day === today ? rate.count + 1 : 1;
            if (count > DAY_LIMIT) {
                const error = new Error(T(`You reached today’s limit of ${DAY_LIMIT} messages. You can send again after midnight.`,
                    `Naabot mo na ang ${DAY_LIMIT} na mensahe ngayong araw. Makakapag-send ka ulit pagkalipas ng hatinggabi.`));
                error.code = 'day-limit';
                throw error;
            }
            const msgRef = chatRef.collection('messages').doc();
            const now = ts();
            const batch = db.batch();
            batch.set(chatRef, {
                members: [key, other].sort(),
                names: { [key]: info.name || 'Usher', [other]: otherName },
                last: { text: text.slice(0, 120), from: key, at: now },
                read: { [key]: now },
            }, { merge: true });
            // 1.48: the rules want the id of the one message in rate/ (msg). Rules older than 1.48
            // refuse it, so a refused message is tried again the other way.
            if (!rate.legacy) batch.set(db.doc('rate/' + key), Object.assign({ day: today, count, last: now }, outbox.oldRules ? {} : { msg: msgRef.id }));
            batch.set(msgRef, { from: key, text, at: now });
            try {
                await batch.commit();
                outbox.lastAck = Date.now();
                if (!rate.legacy) outbox.rate = { key, day: today, count };
                return msgRef.id;
            } catch (error) {
                outbox.lastAck = Date.now();
                // Too soon after a message from another device of the same person, or the day
                // just changed: read the count again and try a few times more.
                if (!error || error.code !== 'permission-denied' || attempt >= 3) throw error;
                fresh = true;
                outbox.oldRules = !outbox.oldRules;
            }
        }
    }

    /** 1.15: a message the app writes for the member (asking, accepting), in the same queue. */
    function sendText(info, other, otherName, text, push) {
        const key = myKey(info);
        const chatId = chatIdOf(key, other);
        const job = outbox.chain.then(() => commitOne({ key, other, info, otherName, chatId, text: text.slice(0, TEXT_MAX) })).then((msgId) => {
            if (push) callRelay('chat', chatId, { msg: msgId });
        });
        outbox.chain = job.catch(() => { /* told by the caller */ });
        return job;
    }

    function sendMessage(info, form) {
        const input = form.querySelector('textarea');
        const text = String(input.value || '').trim().slice(0, TEXT_MAX);
        const other = form.dataset.with;
        if (!text || !KEY.test(other)) return;
        const key = myKey(info);
        const chatId = chatIdOf(key, other);
        const item = { key, other, info, otherName: form.dataset.name || '', chatId, text };
        outbox.queued.push(item);
        input.value = '';
        input.style.height = '';
        input.focus();
        startLive(chatId, key);
        showQueued(chatId);
        outbox.chain = outbox.chain.then(async () => {
            if (!outbox.queued.includes(item)) return; // given back after an earlier one failed
            try {
                const msgId = await commitOne(item);
                outbox.queued = outbox.queued.filter((q) => q !== item);
                startLive(chatId, key);
                showQueued(chatId);
                callRelay('chat', chatId, { msg: msgId });
            } catch (error) {
                console.warn(error);
                // Not sent: this and every message still waiting go back in the box.
                const back = outbox.queued.filter((q) => q.chatId === chatId).map((q) => q.text);
                outbox.queued = outbox.queued.filter((q) => q.chatId !== chatId);
                showQueued(chatId);
                const box = document.querySelector('form[data-with] textarea');
                if (box && back.length) box.value = [back.join('\n'), box.value].filter(Boolean).join('\n');
                const log = document.getElementById('chat-log');
                const message = error && error.code === 'day-limit' ? error.message : T('Not sent: ', 'Hindi naipadala: ') + plain(error);
                if (log && log.dataset.chatId === chatId) log.insertAdjacentHTML('beforeend', `<li class="chat-error" role="alert">${esc(message)}</li>`);
            }
        });
    }


    /* ---------------------------------------------------------------- install and updates */


    /* ---------------------------------------------------------------- live board (web-1.17) */

    /*
     * Same as the Android app (online-board.js, with the shared board.js): the live board of the next
     * service (names and answers, no reasons), the schedule of the next 4 weeks, the leaders'
     * announcements and the notification bell. board/{eventId} is published by the leader's phone;
     * this phone changes only the member's own entry, right after an answer.
     */
    const B = window.BoardCore;
    const NEWS_MAX = 30;
    const inboxStore = () => B.store(localStorage, 'usher-web-inbox');
    let bellCount = 0;
    /* web-1.17.1: small copies of the members' photos, shared by the leader phone (config/faces). */
    let faces = {};
    try { faces = JSON.parse(localStorage.getItem(FACES_KEY) || '{}') || {}; } catch (_) { /* they are loaded again */ }
    function bctx(info) {
        return {
            T, esc, today: todayIso(), me: info ? Number(info.memberId) : 0,
            face: (id) => PF.face(id),
            links: { schedule: '#schedule', news: '#news', inbox: '#inbox', home: '#', proxy: (id) => '#proxy=' + id, chat: (k) => '#chat=' + k },
        };
    }
    /* web-1.42: the members' own pictures and bios (profile.js, the same file as in the Android app). */
    /* web-1.43: the member's own numbers, past services and the leaders' note (serving.js, the same file as in the Android app). */
    const SV = window.ServingCore.create({
        T, esc, icon: (name) => HV.icon(name), key: 'usher-web-serving', pill: (tone, text) => HV.pill(tone, text), day: (date) => HV.day(date), today: () => todayIso(),
        db: () => ensureFirebase().db, me: () => Number((load() || {}).memberId) || 0,
    });
    /* web-1.44: the online dot (presence.js, the same file as in the Android app). */
    async function realtime() {
        const { app } = ensureFirebase();
        if (!firebase.database) {
            await new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = 'vendor/firebase-database-compat.js';
                s.onload = resolve;
                s.onerror = () => { s.remove(); reject(new Error('offline')); };
                document.head.append(s);
            });
        }
        /* 1.59: the page's own rules (CSP) don't allow the old way in with script tags, which the library would stay on after one failed WebSocket. */
        const rt = app.database(cfg.firebase.databaseURL || `https://${cfg.firebase.projectId}-default-rtdb.asia-southeast1.firebasedatabase.app`);
        if (!fb.rt) rt.INTERNAL.forceWebSockets();
        if (cfg.emulator && !fb.rt) rt.useEmulator('127.0.0.1', 9000);
        fb.rt = rt;
        return rt;
    }
    const PR = window.PresenceCore.create({
        T, styles: { group: 'lang', button: 'lang-btn' }, rt: realtime, db: () => ensureFirebase().db, wait: (promise, ms) => withTimeout(promise, ms),
        uid: () => (fb && fb.auth.currentUser ? fb.auth.currentUser.uid : ''), me: () => Number((load() || {}).memberId) || 0, leader: () => false,
    });
    const PF = window.ProfileCore.create({
        T, esc, core: B, icon: (name) => HV.icon(name), key: 'usher-web-member-faces', plain: (error) => plain(error),
        db: () => ensureFirebase().db, stamp: ts, wait: (promise, ms) => withTimeout(promise, ms),
        me: () => { const i = load() || {}; return { id: Number(i.memberId), name: i.name }; },
        theirs: (id) => faces['m' + Number(id)],
        gotTheirs: (next) => {
            faces = next;
            const photos = JSON.stringify(faces);
            try { if (photos.length < 1500000 && localStorage.getItem(FACES_KEY) !== photos) localStorage.setItem(FACES_KEY, photos); } catch (_) { /* full */ }
        },
        crop: (file, options) => window.PhotoCrop.cropPhoto(file, options),
        confirm: (options) => sure(options),
        serving: SV,
        presence: PR,
        sheet: (title, html) => { const el = openSheet('uh-profile', title, html, () => {}); el.classList.add('pf-sheet'); return { el, close: () => el.close() }; },
        extra: () => `<section class="uh-card uh-pad"><h3>${T('Theme', 'Kulay ng app')}</h3>${themeSwitch()}
            <p class="help">${T('System follows the light or dark setting of this device. Your choice stays on this device only.', 'Sinusunod ng System ang light o dark na setting ng device na ito. Sa device na ito lang ang pinili mo.')}</p></section>`,
    });
    /** My profile: picture, bio and the colours of the app. */
    async function profileScreen() {
        stopLive();
        stopFollow();
        render(`<h1 class="title">${T('My profile', 'Profile ko')}</h1><div class="pf-page" id="pf-page"></div>`);
        const el = document.getElementById('pf-page');
        try { await withTimeout(ensureFirebase().ready, NET_MS); } catch (error) { console.warn(error); }
        if (!el.isConnected) return;
        startShared();
        await PF.show(el);
    }
    const docsOf = (snap) => {
        const out = [];
        if (snap) snap.forEach((d) => out.push(Object.assign({ id: d.id }, d.data())));
        return out;
    };

    /** After an answer: the member's own entry on each service's board. Best effort. */
    async function markMine(info, eventIds, status) {
        if (!B || !eventIds || !eventIds.length) return;
        const { db } = ensureFirebase();
        const key = 'm' + Number(info.memberId);
        await Promise.all(eventIds.slice(0, 40).map(async (eventId) => {
            try {
                const ref = db.doc('board/' + Number(eventId));
                const snap = await withTimeout(ref.get(), 8000);
                if (!snap.exists) return;
                const old = (snap.data().people || {})[key];
                if (old && old.by === 'leader') return;
                const n = String((old && old.n) || info.name || 'Member').slice(0, 80);
                await withTimeout(ref.update({ ['people.' + key]: status ? { n, s: status, by: 'member' } : { n, s: null, by: null } }), 8000);
            } catch (error) {
                /* Older rules or no board yet: the leader's phone puts the answer there when it publishes. */
                console.warn(error);
            }
        }));
    }

    /** Coming services, their boards and the announcements. Older rules: no board, no announcements. */
    async function loadShared(comingJob) {
        const { db } = ensureFirebase();
        const today = todayIso();
        const until = addDays(today, B.SCHEDULE_DAYS);
        const [evSnap, boardSnap, newsSnap, facesSnap] = await Promise.all([
            (comingJob || upcomingEvents()).catch(() => null),
            getQuiet(db.collection('board').where('date', '>=', today).limit(40)).catch(() => null),
            getQuiet(db.collection('announcements').orderBy('at', 'desc').limit(NEWS_MAX)).catch(() => null),
            getQuiet(db.doc('config/faces')).catch(() => null),
        ]);
        if (facesSnap && facesSnap.exists) faces = (facesSnap.data() || {}).faces || {};
        const events = docsOf(evSnap).filter((e) => e.date <= until).map((e) => Object.assign(e, { id: Number(e.id) }));
        return {
            events,
            boards: new Map(docsOf(boardSnap).map((b) => [Number(b.id), b])),
            news: docsOf(newsSnap),
            /* The services that exist; null when they could not be read. */
            known: evSnap ? new Set(events.map((e) => e.id)) : null,
            /* The announcements: null = could not be read, true = the copy on this phone. */
            newsCached: newsSnap ? newsSnap.metadata.fromCache : null,
        };
    }

    async function unreadChatList(info, chatsJob, peopleJob) {
        const key = myKey(info);
        try {
            const chats = (await (chatsJob || loadChats(key))).filter((c) => unreadOf(c, key));
            if (!chats.length) return [];
            const people = await (peopleJob || loadDirectory());
            return chats.map((c) => {
                const other = c.members.find((k) => k !== key) || '';
                const p = people.find((x) => x.key === other);
                return { id: c.id, other, unread: true, name: niceName((p && p.name) || (c.names && c.names[other]) || 'Member'), text: c.last && c.last.text, at: c.last && c.last.at };
            });
        } catch (_) {
            return [];
        }
    }

    /** src = { duties, events (Map), requests (Map), answers (Map), news }, and chats and people as they are being loaded */
    async function memberFeed(info, src) {
        const calls = replier ? await replier.feedCalls() : [];
        const chats = await unreadChatList(info, src.chats, src.people);
        return B.usherFeed(bctx(info), {
            me: info.memberId, duties: src.duties, events: src.events, requests: src.requests ? Array.from(src.requests.values()) : [],
            chats, news: src.news, answers: src.answers, calls, known: src.known,
        }, inboxStore());
    }

    /** The bell in the band, when joined. */
    function placeBell() {
        const band = document.querySelector('.band');
        if (!band || !B) return;
        let bell = band.querySelector('.bd-bell');
        if (!load()) { if (bell) bell.remove(); return; }
        if (!bell) {
            band.insertAdjacentHTML('beforeend', B.bellHtml(bctx(load()), bellCount, 'band-bell'));
            bell = band.querySelector('.bd-bell');
        }
        B.setBell(document, bctx(load()), bellCount);
        if (screen === 'inbox') bell.setAttribute('aria-current', 'page'); else bell.removeAttribute('aria-current');
    }

    /** web-1.18: the menu on the left of the wide layout (empty on a phone). */
    const RAIL_ICONS = {
        home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
        schedule: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
        availability: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/>',
        chats: '<path d="M4 5h16v11H10l-5 4v-4H4z"/>',
        news: '<path d="M4 10v4h4l8 5V5L8 10zM19.5 9.5v5"/>',
        inbox: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/>',
        leave: '<path d="M14 4h5v16h-5M4 12h11M11 8l4 4-4 4"/>',
        account: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
        guide: window.GuideCore.ICON,
        new: '<circle cx="12" cy="8" r="4"/><path d="M5 21c0-4 3-6 7-6s7 2 7 6"/>',
        ask: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8M12 16.6v.1"/>',
    };
    /** web-1.22, on a phone: the tabs below, and on top the name of the tab, the bell and the menu. */
    function placeTabs(info) {
        const nav = document.getElementById('tabs');
        const band = document.querySelector('.band');
        const at = { home: { availability: 'answer', schedule: 'schedule' }[viewNow()] || 'home', schedule: 'schedule', chats: 'messages', profile: 'profile' }[screen];
        const on = !!info && !!at && onPhone();
        document.body.classList.toggle('has-tabs', on);
        /* web-1.25: a page opened from another one has its name and the way back in the band. */
        const chat = !!info && onPhone() && screen.startsWith('chat:') ? screen.slice(5) : '';
        const ask = !!info && onPhone() && screen === 'ask';
        const sub = chat ? (chatWith && chatWith.key === chat && chatWith.name) || T('Messages', 'Mga mensahe')
            : ask ? 'AI helper' : !!info && onPhone() && !!B && { news: T('Announcements', 'Mga anunsyo'), inbox: T('Notifications', 'Mga abiso'), guide: T('Post guide', 'Gabay sa post'), new: T('For new ushers', 'Para sa bagong usher') }[screen];
        document.body.classList.toggle('has-sub', !!sub);
        document.body.classList.toggle('has-chat', !!chat || ask);
        if (!nav || !band) return;
        const name = info ? HV && HV.first(info.name) : '';
        const title = sub || !on ? sub || 'Ushering Ministry' : { home: `Hi${name ? ', ' + name : ''}!`, answer: T('Answer', 'Sagot'), schedule: 'Schedule', messages: T('Messages', 'Mga mensahe'), profile: T('My profile', 'Profile ko') }[at];
        const brand = band.querySelector('.band-brand');
        const html = on ? HV.tabs(at, { answer: unanswered, messages: chatCount }) : '';
        if (nav.tabsHtml !== html) { nav.innerHTML = html; nav.tabsHtml = html; }
        nav.hidden = !on;
        let back = band.querySelector('.uh-back');
        /* web-1.42: whose chat it is: a tap shows the picture and the bio. */
        const face = band.querySelector('.pf-band');
        const who = /^m/.test(chat) && chatWith && chatWith.key === chat && chatWith.name ? chat.slice(1) : '';
        const line = esc(title) + PR.slot(who, 'pr-band');
        if (brand.line !== line) { brand.innerHTML = line; brand.line = line; }
        if (face && face.dataset.person !== who) face.remove();
        if (who && !(face && face.isConnected)) {
            brand.insertAdjacentHTML('beforebegin', `<button type="button" class="pf-band" data-person="${esc(who)}" data-name="${esc(chatWith.name)}" aria-label="${T('Picture and bio of', 'Picture at bio ni')} ${esc(chatWith.name)}">${PF.avatar(who, chatWith.name, '')}</button>`);
        }
        if (sub && !back) {
            band.insertAdjacentHTML('afterbegin', `<a class="uh-back">${HV.icon('back')}</a>`);
            back = band.querySelector('.uh-back');
        }
        if (sub) {
            back.setAttribute('href', chat ? '#chats' : '#');
            back.setAttribute('aria-label', chat ? T('Back to messages', 'Bumalik sa mga mensahe') : T('Back to Home', 'Bumalik sa Home'));
        } else if (back) back.remove();
        const role = band.querySelector('.chat-role');
        if (/^l/.test(chat) && !role) brand.insertAdjacentHTML('afterend', '<span class="chat-role">Leader</span>');
        if (!/^l/.test(chat) && role) role.remove();
        let me = band.querySelector('.uh-me');
        if (on && !me) {
            band.insertAdjacentHTML('beforeend', '<button type="button" class="uh-me" aria-haspopup="dialog"><span aria-hidden="true"></span></button>');
            me = band.querySelector('.uh-me');
            me.addEventListener('click', openMenu);
        }
        if (!me) return;
        if (!on) { me.remove(); return; }
        if (band.lastElementChild !== me) band.append(me);
        me.innerHTML = PF.avatar(info.memberId, info.name, 'uh-me-face');
        me.setAttribute('aria-label', 'Menu');
    }

    /** web-1.51: asks before something that can't be taken back or that tells others: { title, message, ok, cancel, danger } → Promise<boolean> */
    const sure = (o) => (window.ConfirmBox.works ? window.ConfirmBox.ask(Object.assign({}, o, { cancel: o.cancel || T('Cancel', 'Huwag') }))
        : Promise.resolve(window.confirm(`${o.title}\n\n${o.message}`)));

    /** A sheet from below. pick(el, event) hears a tapped [data-act], [data-why] or link, after the sheet closed. */
    function openSheet(id, title, html, pick) {
        const old = document.getElementById(id);
        if (old) old.remove();
        const sheet = document.createElement('dialog');
        sheet.id = id;
        sheet.className = 'uh-menu';
        sheet.setAttribute('aria-labelledby', id + '-name');
        sheet.innerHTML = `<div class="uh-menu-body"><div class="uh-menu-head"><h2 id="${id}-name">${title}</h2>
            <button type="button" class="button-ghost" data-close>${T('Close', 'Isara')}</button></div>${html}</div>`;
        document.body.appendChild(sheet);
        sheet.addEventListener('click', (e) => {
            const el = e.target.closest('[data-act], [data-why], a, [data-close]');
            if (e.target !== sheet && !el) return;
            sheet.close();
            if (el) pick(el, e);
        });
        sheet.showModal();
        return sheet;
    }

    /** The menu behind the initials: language, AI helper, notifications, refresh, leave. */
    function openMenu() {
        const info = load();
        if (!info) return;
        openSheet('uh-menu', esc(niceName(info.name)) || 'Menu', `<a class="button button-block" href="#profile">${HV.icon('user')}<span>${T('My profile and serving', 'Profile at mga serve ko')}</span></a>
            ${langSwitch()}
            <a class="button-secondary button-block" href="#guide">${T('Guide for each post', 'Gabay sa bawat post')}</a>
            <a class="button-secondary button-block" href="#new">${T('For new ushers', 'Para sa bagong usher')}</a>
            ${askEntry()}
            ${notifyBox() || `<p class="help">${T('Notifications are on.', 'Naka-on ang notifications.')}</p>`}
            <a class="button-secondary button-block" href="#account">${accountName() ? T('My username and password', 'Username at password ko') : T('Make a username and password', 'Gumawa ng username at password')}</a>
            <button type="button" class="button-secondary button-block" data-act="refresh">${T('Refresh', 'I-refresh')}</button>
            <button type="button" class="button-ghost button-block" data-act="leave">${T('Leave the schedule', 'Umalis sa schedule')}</button>
            <p class="help" data-uh-safe hidden></p>
            <p class="help version">${versionLine()}</p>`, (el, e) => { if (el.hasAttribute('data-act')) onAct(e); });
        safeLine(document.querySelector('#uh-menu [data-uh-safe]'));
    }
    const versionLine = () => `Version ${esc(APP_VERSION.replace('web-', ''))} · ${T('updates by itself when it opens with internet', 'kusang nag-a-update kapag binuksan na may internet')}`;

    /* web-1.24: the schedule is a view of the same page as Home and Sagot (web-1.30: also on a computer). */
    const viewNow = () => (location.hash === '#availability' ? 'availability' : (location.hash === '#schedule' && HV ? 'schedule' : 'home'));
    /** web-1.28, on a computer: the name of the page on top, with the language and "Refresh" where nothing is being typed. */
    function placeBar(info) {
        const bar = document.getElementById('pcbar');
        if (!bar) return;
        const first = info && HV ? HV.first(info.name) : '';
        const title = screen === 'home' ? ({ availability: T('Answer', 'Sagot'), schedule: 'Schedule' }[viewNow()] || `Hi${first ? ', ' + esc(first) : ''}!`)
            : { news: T('Announcements', 'Mga anunsyo'), inbox: T('Notifications', 'Mga abiso'), ask: 'AI helper', guide: T('Post guide', 'Gabay sa post'), new: T('For new ushers', 'Para sa bagong usher'), profile: T('My profile', 'Profile ko'), account: T('Username and password', 'Username at password') }[screen] || T('Messages', 'Mensahe');
        const html = !info || !wide.matches ? '' : `<p class="pc-title" aria-hidden="true">${title}</p>
            ${['home', 'news', 'inbox', 'guide', 'new', 'profile'].includes(screen) ? `${langSwitch()}<button type="button" class="button-secondary" data-act="refresh">${T('Refresh', 'I-refresh')}</button>` : ''}
            <a class="pc-who" href="#profile"${screen === 'profile' ? ' aria-current="page"' : ''} aria-label="${T('My profile', 'Profile ko')}: ${esc(niceName(info.name))}"><span>${esc(niceName(info.name))}</span>${PF.avatar(info.memberId, info.name, 'pc-face')}</a>`;
        if (bar.barHtml === html) return;
        /* Chosen with the keyboard: the same button keeps the focus. */
        const at = bar.contains(document.activeElement) ? document.activeElement : null;
        const same = at && (at.dataset.lang ? `[data-lang="${at.dataset.lang}"]` : `[data-act="${at.dataset.act}"]`);
        bar.innerHTML = html;
        bar.barHtml = html;
        const again = same && bar.querySelector(same);
        if (again) again.focus({ preventScroll: true });
    }

    function placeRail() {
        const info = load();
        const nav = document.getElementById('rail');
        document.body.classList.toggle('is-joined', !!info);
        document.body.classList.toggle('view-answers', !!info && screen === 'home' && viewNow() === 'availability');
        placeTabs(info);
        if (!nav) return;
        placeBar(info);
        if (!info || !wide.matches) { nav.innerHTML = ''; nav.railHtml = ''; return; }
        const at = screen === 'home' ? viewNow() : (screen.startsWith('chat') ? 'chats' : screen);
        const railIcon = (key) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${RAIL_ICONS[key]}</svg>`;
        const item = (key, href, label, n, what) => `<a href="${href}"${at === key ? ' aria-current="page"' : ''}>
            ${railIcon(key)}
            <span>${label}</span>${n ? `<span class="rail-count"><span aria-hidden="true">${n > 99 ? '99+' : n}</span><span class="sr-only">${n} ${what || T('new', 'bago')}</span></span>` : ''}</a>`;
        /* web-1.28: the same names as the tabs on a phone, in the look of the leader app on a computer. */
        const html = item('home', '#', 'Home', 0)
            + (B ? item('schedule', '#schedule', 'Schedule', 0) : '')
            + item('availability', '#availability', T('Answer', 'Sagot'), unanswered, T('to answer', 'ang sasagutin'))
            + item('chats', '#chats', T('Messages', 'Mensahe'), chatCount)
            + (B ? `<p class="rail-label">${T('News', 'Balita')}</p>` + item('news', '#news', T('Announcements', 'Mga anunsyo'), 0) + item('inbox', '#inbox', T('Notifications', 'Mga abiso'), bellCount) : '')
            + `<p class="rail-label">${T('Help', 'Tulong')}</p>` + item('guide', '#guide', T('Post guide', 'Gabay sa post'), 0) + item('new', '#new', T('For new ushers', 'Para sa bagong usher'), 0) + (helperOn ? item('ask', '#ask', 'AI helper', 0) : '')
            + `<div class="rail-end"><a href="#account"${at === 'account' ? ' aria-current="page"' : ''}>${railIcon('account')}<span>${T('Username and password', 'Username at password')}</span></a><button type="button" data-act="leave">${railIcon('leave')}<span>${T('Leave the schedule', 'Umalis sa schedule')}</span></button><p>${versionLine()}</p></div>`;
        nav.setAttribute('aria-label', T('Menu', 'Menu'));
        if (nav.railHtml === html && nav.firstChild) return;
        /* Drawn again while a link has the focus (keyboard): the same link gets it back. */
        const focused = nav.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
        nav.innerHTML = html;
        nav.railHtml = html;
        const link = focused !== null && Array.from(nav.querySelectorAll('a')).find((a) => a.getAttribute('href') === focused);
        if (link) link.focus({ preventScroll: true });
    }

    /* web-1.18: the days away on a calendar: the first click is the first day, the second the last day. */
    const cal = { month: '', from: '', to: '' };
    function awayFields() {
        const form = main.querySelector('form[data-form="away"]');
        return form ? { from: form.querySelector('[name="from"]'), to: form.querySelector('[name="to"]') } : null;
    }
    function drawCal() {
        const box = document.getElementById('away-cal');
        const f = awayFields();
        if (!box || !f) return;
        const today = todayIso();
        const from = f.from.value;
        const to = f.to.value || from;
        if (!cal.month) cal.month = (from || today).slice(0, 7);
        const [y, m] = cal.month.split('-').map(Number);
        const locale = lang() === 'tl' ? 'fil-PH' : 'en-US';
        const count = new Date(y, m, 0).getDate();
        const name = new Date(y, m - 1, 1).toLocaleDateString(locale, { month: 'long', year: 'numeric' });
        const heads = Array.from({ length: 7 }, (_, i) => `<span class="cal-wd" aria-hidden="true">${esc(new Date(2023, 0, 1 + i).toLocaleDateString(locale, { weekday: 'short' }))}</span>`).join('');
        const days = Array.from({ length: count }, (_, i) => {
            const iso = `${cal.month}-${String(i + 1).padStart(2, '0')}`;
            const on = from && iso >= from && iso <= to;
            return `<button type="button" class="cal-day${on ? ' is-on' : ''}${iso === today ? ' is-today' : ''}" data-act="cal-day" data-day="${iso}" aria-pressed="${!!on}" aria-label="${esc(dayText(iso))}, ${esc(shortDate(iso))}"${iso < today ? ' disabled' : ''}${i === 0 ? ` style="grid-column-start: ${new Date(y, m - 1, 1).getDay() + 1}"` : ''}>${i + 1}</button>`;
        }).join('');
        const nav = (act, label, arrow, off) => `<button type="button" class="cal-nav" data-act="${act}" aria-label="${label}"${off ? ' disabled' : ''}>${arrow}</button>`;
        const at = box.contains(document.activeElement) ? document.activeElement : null;
        const sel = at && (at.dataset.day ? `[data-day="${at.dataset.day}"]` : `[data-act="${at.dataset.act}"]`);
        box.innerHTML = `<p class="help">${T('Click the first day, then the last day.', 'I-click ang unang araw, tapos ang huling araw.')}</p>
            <div class="cal-head">${nav('cal-prev', T('Previous month', 'Nakaraang buwan'), '‹', cal.month <= today.slice(0, 7))}<strong aria-live="polite">${esc(name)}</strong>${nav('cal-next', T('Next month', 'Susunod na buwan'), '›', false)}</div>
            <div class="cal-grid">${heads}${days}</div>`;
        const again = sel && box.querySelector(sel);
        if (again) again.focus({ preventScroll: true });
    }
    function calClick(act, day) {
        const f = awayFields();
        if (!f) return;
        if (act === 'cal-day') {
            /* cal.from is only set while the last day is still to be picked. */
            if (cal.from && day >= cal.from) { f.from.value = cal.from; f.to.value = day; cal.from = ''; }
            else { f.from.value = day; f.to.value = day; cal.from = day; }
        } else {
            const [y, m] = cal.month.split('-').map(Number);
            const d = new Date(y, m - 1 + (act === 'cal-next' ? 1 : -1), 1);
            cal.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        }
        drawCal();
    }
    /** After the home screen is drawn on a computer: there is room for the names and the calendar. */
    function openWide() {
        if (!wide.matches) return;
        main.querySelectorAll('.bd-group').forEach((d) => { d.open = true; });
        const away = main.querySelector('.away-add');
        if (away && !away.open) { away.open = true; away.dataset.auto = '1'; }
        cal.month = '';
        cal.from = '';
        drawCal();
    }
    /** Something is opened or half filled in: the page must not be loaded again over it. */
    const isMidway = () => window.ConfirmBox.isOpen() || !!main.querySelector('details[open]:not(.bd-group):not([data-auto]):not(.uh-line):not(.uh-who), .uh-away-add[open]')
        || isTyping() || Array.from(main.querySelectorAll('[data-auto] input')).some((el) => (el.type === 'radio' ? el.checked !== el.defaultChecked : el.value !== el.defaultValue));

    /** Home screen parts: the newest announcement and the live board; also counts the bell. */
    async function boardTop(info, jobs, duties, events, requests, answers) {
        if (!B) return { news: '', board: '' };
        let shared = { events: [], boards: new Map(), news: [] };
        try { shared = await jobs.shared; } catch (error) { console.warn(error); }
        const c = bctx(info);
        homeShared = B.homeSig(shared.events, info.memberId);
        const allEvents = new Map(events);
        for (const e of shared.events) if (!allEvents.has(e.id)) allEvents.set(e.id, e);
        const feed = await memberFeed(info, { duties, events: allEvents, requests, answers, news: shared.news, known: shared.known, chats: jobs.chats, people: jobs.people });
        bellCount = inboxStore().unread(feed);
        return { news: B.newsCard(c, shared.news), board: homeCard(info, shared.events, shared.boards, requests), known: shared.known || null, shared, feed };
    }

    /* web-1.19: the AI helper. Shown only when the relay has it turned on. */
    const helper = window.AskCore ? window.AskCore.create({
        T, esc, lang, leader: () => false, relayUrl: relayAddress,
        idToken: async () => { const user = ensureFirebase().auth.currentUser; return user ? user.getIdToken() : ''; },
        sendLabel: () => (onPhone() ? HV.icon('next') : T('Ask', 'Itanong')),
        facts: () => { const info = load(); return info && B ? window.AskCore.memberFacts(ensureFirebase().db, info.memberId, todayIso(), nowLocal().slice(11, 16)) : null; },
    }) : null;
    let helperOn = false;
    let helperAsked = false;
    /** On a computer the AI helper is in the menu of every page, also when the app is opened again on one that is not Home. */
    function askHelper() {
        if (!helper || !HV || helperAsked) return;
        helperAsked = true;
        helper.ready().then((on) => { if (on !== helperOn) { helperOn = on; placeRail(); } });
    }
    function askEntry() {
        return helperOn ? `<a class="button-secondary button-block messages-button" href="#ask">${T('Ask the AI helper', 'Magtanong sa AI helper')}</a>` : '';
    }
    /** web-1.33, on a computer: the questions the app answers itself, beside the chat (the same as in ask.js). */
    function askSide() {
        const asks = [T('When is my next duty?', 'Kailan ang susunod kong duty?'), T('Who serves with me?', 'Sino ang mga kasama ko?'),
            T('When is the next service?', 'Kailan ang susunod na service?'), T('How do I find a replacement?', 'Paano humanap ng kapalit?')];
        return `<aside class="ask-side" aria-labelledby="ask-side-title"><h2 id="ask-side-title">${T('Answered at once', 'Agad na nasasagot')}</h2>
            <ul>${asks.map((q) => `<li><button type="button" data-ask-chip>${esc(q)}</button></li>`).join('')}</ul></aside>`;
    }
    async function askScreen(info) {
        stopLive();
        const head = HV ? '<h1 class="title sr-only">AI helper</h1>' : subHead(T('AI helper', 'AI helper'));
        render(HV ? HV.skeleton(T('Opening the AI helper…', 'Binubuksan ang AI helper…')) : head + '<p class="loading">…</p>');
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
        } catch (error) {
            if (screen === 'ask') render(HV ? `<div class="uh-home">${HV.failed(plain(error), T('Can’t open the AI helper', 'Hindi mabuksan ang AI helper'))}</div>` : head + `<p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`);
            return;
        }
        if (screen !== 'ask') return;
        const beside = HV && wide.matches;
        render(`<div class="ask-page">${head}${helper.html(myKey(info))}${beside ? askSide() : ''}</div>`);
        /* What the answers are based on, and how many are left, stand under those questions. */
        if (beside) main.querySelector('.ask-side').append(main.querySelector('.ask-note'));
        const log = document.getElementById('chat-log');
        if (beside) log.tabIndex = 0; /* the arrow keys and Page Up scroll the answers */
        log.scrollTop = log.scrollHeight;
        helper.ready().then((on) => { helperOn = on; placeRail(); });
    }

    /** web-1.52: what to do on a post. Drawn from this phone at once, so it also opens without internet. */
    function guideScreen() {
        stopLive();
        let role = '';
        try { role = decodeURIComponent((location.hash.split('=')[1] || '')).slice(0, 80); } catch (_) { /* a broken link: the whole guide */ }
        const here = main.querySelector('[data-uh-page="guide"]');
        render(`<h1 class="title sr-only">${T('Post guide', 'Gabay sa post')}</h1><div class="uh-home" data-uh-page="guide">${guide.page(role)}</div>`);
        if (!here) window.scrollTo(0, 0);
        const box = main.querySelector('[data-uh-page="guide"]');
        guide.refresh().then((changed) => { if (changed && box.isConnected) guide.redraw(box, role); }).catch((e) => console.warn(e));
    }

    /** web-1.54: what a new usher reads before the first duty. */
    function newScreen() {
        stopLive();
        const here = main.querySelector('[data-uh-page="new"]');
        render(`<h1 class="title sr-only">${T('For new ushers', 'Para sa bagong usher')}</h1><div class="uh-home" data-uh-page="new">${guide.newPage()}</div>`);
        if (!here) window.scrollTo(0, 0);
        const box = main.querySelector('[data-uh-page="new"]');
        guide.refresh().then((changed) => { if (changed && box.isConnected) box.innerHTML = guide.newPage(); }).catch((e) => console.warn(e));
    }

    function subHead(title) {
        return `<p class="bd-page-head"><a class="button-ghost back-link" href="#">← ${T('Back to my duties', 'Bumalik sa mga duty ko')}</a></p>
            <h1 class="title">${esc(title)}</h1>`;
    }

    async function scheduleScreen(info) {
        stopLive();
        render(subHead(T('Schedule', 'Schedule')) + '<p class="loading">…</p>');
        let body;
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
            const shared = await loadShared();
            body = `<p class="help">${T('Every service of the next 4 weeks, who serves where, and how many can serve.', 'Lahat ng service sa susunod na 4 na linggo, kung sino ang naka-assign, at ilan ang puwede.')}</p>`
                + B.scheduleHtml(bctx(info), shared.events, shared.boards);
        } catch (error) {
            body = `<p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`;
        }
        if (screen === 'schedule') render(subHead(T('Schedule', 'Schedule')) + body);
    }

    /** What Home last loaded on this phone, for this member. */
    const homeLoaded = (info) => (phoneDrawn && phoneDrawn.uid === info.uid && phoneDrawn.x && phoneDrawn.x.top.shared ? phoneDrawn.x : null);

    /**
     * web-1.25: announcements and notifications (web-1.31: also on a computer), with loading, error, offline and nothing yet.
     * load → { html ('' = nothing yet), cached }; now = the same from what Home loaded, shown until then.
     */
    async function phoneSub(name, words, now, load) {
        const page = (html) => {
            /* web-1.26: "New message" stays open, with the name being typed, when the list is drawn again. */
            const open = main.querySelector('.chat-new[open]');
            const was = open && open.querySelector('#chat-search');
            const typing = !!was && was === document.activeElement;
            render(`<h1 class="title sr-only">${words.title}</h1><div class="uh-home" data-uh-page="${name}">${html}</div>`);
            const again = open && main.querySelector('.chat-new');
            if (!again) return;
            again.open = true;
            const box = again.querySelector('#chat-search');
            if (!was || !box) return;
            box.value = was.value;
            if (typing) box.focus({ preventScroll: true });
            box.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const here = main.querySelector(`[data-uh-page="${name}"]`);
        if (now) page(now); else render(HV.skeleton(words.wait));
        if (!here || !now) window.scrollTo(0, 0);
        let body;
        try {
            await withTimeout(ensureFirebase().ready, NET_MS, words.fail);
            const { html, cached } = await load();
            /* Offline with no saved copy is not the same as nothing new. */
            if (!html && cached) {
                throw new Error(onPhone() ? T('You are offline, and nothing is saved on this phone yet.', 'Offline ka, at wala pang naka-save sa phone na ito.')
                    : T('You are offline, and nothing is saved on this computer yet.', 'Offline ka, at wala pang naka-save sa computer na ito.'));
            }
            body = (cached ? HV.updated(true, name, words.old) : '') + (html || HV.nothing(words.icon, words.none, words.hint)) + (cached ? '' : HV.updated(false, name));
        } catch (error) {
            console.warn(error);
            body = HV.failed(plain(error), words.failTitle);
        }
        if (screen !== name) return;
        const bar = document.getElementById('pcbar');
        if (bar) bar.barHtml = '';
        page(body);
        followPage(name, () => show());
    }

    async function newsScreen(info) {
        stopLive();
        if (HV) {
            const home = homeLoaded(info);
            const fail = T('The announcements could not be loaded. Check the internet connection.', 'Hindi ma-load ang mga anunsyo. Tingnan ang internet connection.');
            return phoneSub('news', {
                title: T('Announcements', 'Mga anunsyo'), icon: 'megaphone', fail,
                wait: T('Getting the announcements…', 'Kinukuha ang mga anunsyo…'),
                failTitle: T('Can’t load the announcements', 'Hindi ma-load ang mga anunsyo'),
                old: T('These are the announcements from the last time you were online.', 'Ito ang mga anunsyo noong huli kang naka-internet.'),
                none: T('No announcements yet', 'Wala pang anunsyo'),
                hint: T('What your leaders announce shows here.', 'Lalabas dito ang mga anunsyo ng mga leader mo.'),
            }, home ? HV.news(bctx(info), home.top.shared.news, inboxStore()) : '', async () => {
                const shared = await loadShared();
                if (shared.newsCached === null) throw new Error(fail);
                return { html: HV.news(bctx(info), shared.news, inboxStore()), cached: shared.newsCached };
            });
        }
        render(subHead(T('Announcements', 'Mga anunsyo')) + '<p class="loading">…</p>');
        let body;
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
            const shared = await loadShared();
            body = B.newsListHtml(bctx(info), shared.news);
        } catch (error) {
            body = `<p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`;
        }
        if (screen === 'news') render(subHead(T('Announcements', 'Mga anunsyo')) + body);
    }

    async function inboxScreen(info) {
        stopLive();
        if (HV) {
            /* The own posts that still wait for an answer: the same word as on Home and Schedule. */
            const waiting = (x) => {
                const { standing } = dutyWords(x);
                return new Set(x.replies ? x.duties.filter((d) => d.status === 'Assigned' && standing(d).none).map((d) => `duty:${d.id}:${d.date}:${d.role}`) : []);
            };
            const home = homeLoaded(info);
            inboxShown = !!(home && home.top.feed);
            return phoneSub('inbox', {
                title: T('Notifications', 'Mga abiso'), icon: 'bell',
                wait: T('Getting your notifications…', 'Kinukuha ang mga abiso mo…'),
                fail: T('Your notifications could not be loaded. Check the internet connection.', 'Hindi ma-load ang mga abiso mo. Tingnan ang internet connection.'),
                failTitle: T('Can’t load your notifications', 'Hindi ma-load ang mga abiso'),
                old: T('These are the notifications from the last time you were online.', 'Ito ang mga abiso noong huli kang naka-internet.'),
                none: T('Nothing new', 'Wala pang bago'),
                hint: T('Announcements, duties, replacement requests and messages show here.', 'Dito lalabas ang mga anunsyo, duty, paghahanap ng kapalit at message.'),
            }, home && home.top.feed ? HV.inbox(bctx(info), home.top.feed, inboxStore(), waiting(home)) : '', async () => {
                const [mine, shared, answers, requests, replies] = await Promise.all([loadDuties(info), loadShared(),
                    loadAnswers(info).catch(() => new Map()), loadProxies(), replier ? replier.load() : null]);
                const events = new Map(mine.events);
                for (const e of shared.events) if (!events.has(e.id)) events.set(e.id, e);
                const feed = await memberFeed(info, { duties: mine.duties, events, requests, answers, news: shared.news, known: shared.known });
                const st = inboxStore();
                const html = HV.inbox(bctx(info), feed, st, waiting({ duties: mine.duties, events, replies, answers, requests }));
                if (screen === 'inbox') {
                    st.markAll(feed.map((i) => i.key));
                    bellCount = 0;
                    inboxShown = false;
                }
                /* While Home still listens to the duties they never count as a copy; nothing listens to the announcements. */
                return { html, cached: mine.fromCache || shared.newsCached === true };
            });
        }
        render(subHead(T('Notifications', 'Mga abiso')) + '<p class="loading">…</p>');
        let body;
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
            const [{ duties, events }, shared, answers, requests] = await Promise.all([loadDuties(info), loadShared(), loadAnswers(info).catch(() => new Map()), loadProxies()]);
            const all = new Map(events);
            for (const e of shared.events) if (!all.has(e.id)) all.set(e.id, e);
            const feed = await memberFeed(info, { duties, events: all, requests, answers, news: shared.news, known: shared.known });
            const st = inboxStore();
            body = B.inboxHtml(bctx(info), feed, st);
            st.markAll(feed.map((i) => i.key));
            bellCount = 0;
        } catch (error) {
            body = `<p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`;
        }
        if (screen === 'inbox') render(subHead(T('Notifications', 'Mga abiso')) + body);
    }

    /*
     * Chrome or Edge on a computer (and Android Chrome) can install the web app: it gets its own
     * icon and window, keeps the same sign-in (same browser storage), and opens at once from its own files
     * and gets a new version by itself (sw.js). No new invite is ever needed.
     */
    function installBox() {
        if (isStandalone() || isIos() || !installPrompt) return '';
        return `<div class="notice notice-info install-box"><p>${T('<strong>Install on this computer or phone.</strong> You get an Ushering icon that opens straight to your duties and updates by itself.', '<strong>I-install sa computer o phone na ito.</strong> Magkakaroon ka ng Ushering icon na diretso sa mga duty mo at kusang nag-a-update.')}</p>
            <button type="button" class="button button-block" data-act="install">${T('Install the app', 'I-install ang app')}</button></div>`;
    }

    /** Once per new version: say it was updated (the sign-in and duties stay). */
    function versionNotice() {
        let last = null;
        try { last = localStorage.getItem(VERSION_KEY); localStorage.setItem(VERSION_KEY, APP_VERSION); } catch (_) { /* private mode */ }
        if (last !== APP_VERSION && (last || load()) && !flash) flash = { kind: 'ok', text: T('The app was updated to version ' + APP_VERSION.replace('web-', '') + '. You are still joined.', 'Na-update ang app sa version ' + APP_VERSION.replace('web-', '') + '. Kasali ka pa rin.') };
    }

    /* ---------------------------------------------------------------- screens */

    /** What every page has: pictures, dots, the member's own serving and the AI helper. A page can be drawn before the sign-in is known. */
    function startShared() {
        if (!fb || !fb.auth.currentUser || !load()) return;
        PF.start();
        PR.start();
        SV.start();
        askHelper();
    }

    function render(html) {
        document.body.classList.toggle('is-sub', screen !== 'home' || !load());
        document.documentElement.lang = lang() === 'tl' ? 'tl' : 'en';
        main.innerHTML = html;
        placeBell();
        placeRail();
        startShared();
        const first = main.querySelector('[autofocus]');
        if (first && !isIos()) first.focus();
        moveIn();
    }

    /*
     * web-1.45: how a screen comes in (motion.js, the same file as in the Android app). On a phone a page opened from
     * another one slides in, and out the other way; the tabs, and every page on a computer, fade. Drawn again = no motion.
     */
    const isTab = (at) => /^(home|schedule|availability|chats|profile)$/.test(at);
    let moved = null;
    function moveIn() {
        const was = moved;
        moved = !load() ? 'join' : screen === 'home' ? viewNow() : screen;
        /* On a computer the list of chats stays beside the open one. */
        const pane = wide.matches && was && /^chat/.test(was) && /^chat/.test(moved) ? main.querySelector('.chat-main') : null;
        if (moved === was) window.PageMotion.keep(pane || main);
        else if (was) {
            const how = wide.matches || isTab(was) === isTab(moved) || was === 'join' || moved === 'join' ? 'fade' : isTab(was) ? 'in' : 'back';
            window.PageMotion.play(how, pane || main);
        }
    }
    function flashHtml() {
        if (!flash) return '';
        const f = flash;
        flash = null;
        return `<p class="notice notice-${esc(f.kind)}" role="status">${esc(f.text)}</p>`;
    }

    function installScreen() {
        if (HV) return render(HV.install(langSwitch(), pendingCode ? showCode(pendingCode) : ''));
        render(`
            <h1 class="title">Add to Home Screen first</h1>
            <p>So you can get notifications on your iPhone, open this app from your Home Screen. It takes 3 taps:</p>
            <ol class="steps">
                <li>Tap the <strong>Share</strong> button <span class="share-icon" aria-hidden="true"></span> at the bottom of Safari (or top, on iPad).</li>
                <li>Scroll down and tap <strong>Add to Home Screen</strong>. If you don’t see it, tap <strong>Edit Actions</strong> first.</li>
                <li>Tap <strong>Add</strong>, then open <strong>Ushering</strong> from your Home Screen.</li>
            </ol>
            ${pendingCode ? `<div class="notice notice-info"><p>Your invite code is <strong class="code">${esc(showCode(pendingCode))}</strong>. Write it down or copy it: you’ll type it once in the Home Screen app.</p>
                <button type="button" class="button-secondary button-block" data-act="copy">Copy code</button></div>` : ''}
            <p class="help">Using an older iPhone (below iOS 16.4)? You can still see your duties here, and your leader will text you.</p>
            <button type="button" class="button-ghost button-block" data-act="skip-install">Continue in Safari</button>`);
    }

    function joinScreen(problem, code) {
        const value = code || pendingCode;
        if (HV) return render(HV.join(langSwitch() + flashHtml(), value ? showCode(value) : '', problem, wide.matches));
        render(`
            <h1 class="title">${T('Join as an usher', 'Sumali bilang usher')}</h1>
            ${langSwitch()}
            <p>${T('Enter the code your leader sent you. You only do this once on this phone.', 'Ilagay ang code na ipinadala ng leader mo. Isang beses mo lang ito gagawin sa phone na ito.')}</p>
            ${flashHtml()}
            ${problem ? `<p class="notice notice-danger" role="alert">${esc(problem)}</p>` : ''}
            <form id="join-form" class="form" novalidate>
                <label for="code">Invite code</label>
                <input id="code" name="code" class="code-input" type="text" value="${esc(value ? showCode(value) : '')}" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="12" placeholder="ABCD-1234" enterkeyhint="go" autofocus${problem ? ' aria-invalid="true"' : ''}>
                <button type="submit" class="button button-block">${T('Join', 'Sumali')}</button>
            </form>
            <p class="help">${T('Joining needs the internet. After that your duties also show offline.', 'Kailangan ng internet para sumali. Pagkatapos, makikita mo ang mga duty mo kahit offline.')}</p>`);
    }

    /** What the member can do with a duty: { proxy, conflict }, html or '' each. */
    function dutyActions(a, ev, cancelled, answers, leaderKey, requests, people, replies) {
        const answer = answers && answers.get(Number(a.eventId));
        /* web-1.14: on the service day the member finds their own replacement, right here. */
        const inEvent = new Set((ev && Array.isArray(ev.roster) ? ev.roster : []).map((x) => Number(x.memberId)));
        /* web-1.21: before that day they accept or decline it (reply.js). */
        const reply = replier && !cancelled && requests !== undefined ? replier.dutyBox(a, replies, answers,
            people.filter((p) => p.kind !== 'leader' && Number(p.key.slice(1)) !== Number(a.memberId) && !inEvent.has(Number(p.key.slice(1))))) : '';
        const proxy = reply || (!cancelled && requests !== undefined ? proxyBoxHtml(a, requests, { people, leaderKey, inEvent }) : '');
        /* 1.11 (review N1): assigned, but the usher said they can't come. */
        const conflict = !proxy && !cancelled && a.status === 'Assigned' && answer && answer.status === 'Unavailable' ? `<div class="conflict" role="note"><p>⚠ ${T('You said you can’t serve on this day. Your leader still needs to find someone to take your place.', 'Sinabi mong hindi ka makakapag-serve sa araw na ito. Kailangan ka pang palitan ng leader mo.')}</p>
                    <a class="button-secondary button-block" href="${leaderKey ? '#chat=' + esc(leaderKey) : '#chats'}">${T('Message my leader', 'I-message ang leader ko')}</a></div>` : '';
        return { proxy, conflict };
    }

    function dutyCard(a, events, today, answers, leaderKey, requests, people, coming, replies) {
        const ev = events.get(a.eventId);
        const cancelled = a.eventStatus === 'Cancelled' || (ev && ev.status === 'Cancelled');
        const team = ev && Array.isArray(ev.roster) ? ev.roster.filter((r) => r.memberId !== a.memberId) : [];
        const pill = cancelled ? `<span class="pill pill-danger">${T('Cancelled', 'Kanselado')}</span>`
            : a.status === 'Served' ? `<span class="pill pill-ok">${T('Served', 'Nakapag-serve')}</span>`
                : a.status === 'Did Not Serve' ? `<span class="pill pill-danger">${T('Did not serve', 'Hindi nakapag-serve')}</span>`
                    : a.status === 'Replaced' ? `<span class="pill pill-muted">${T('Replaced', 'May pumalit na')}</span>` : '';
        const when = [shortDate(a.date), timeText(a.start), a.venue].filter(Boolean).join(' · ');
        const answer = answers && answers.get(Number(a.eventId));
        const { proxy, conflict } = dutyActions(a, ev, cancelled, answers, leaderKey, requests, people, replies);
        return `
            <li class="card duty${cancelled ? ' is-cancelled' : ''}${a.date === today ? ' is-today' : ''}${conflict ? ' has-conflict' : ''}">
                <p class="duty-date">${esc(dayText(a.date))}</p>
                <h3 class="duty-title">${esc(a.role)} ${pill}</h3>
                <p class="duty-when">${esc(a.eventType)} · ${esc(when)}</p>
                ${team.length ? `<p class="duty-team"><span>${T('With:', 'Kasama:')}</span> ${team.map((t) => `${esc(String(t.name || '').split(',')[0])} <span class="duty-team-role">(${esc(t.role)})</span>`).join(', ')}</p>` : ''}
                ${coming && !cancelled && !conflict && !proxy && a.status === 'Assigned' ? `<p class="wide-only duty-answer">${answer && answer.status === 'Available'
        ? `<span class="answer is-yes">✓ ${T('Your answer: I can serve', 'Sagot mo: Makakapag-serve ako')}</span>` : ''}
                    <a class="button-secondary" href="#availability">${answer ? T('Change my answer', 'Palitan ang sagot ko') : T('Answer: can you serve?', 'Sagutin: puwede ka ba?')}</a></p>` : ''}
                ${conflict}
                ${proxy}
            </li>`;
    }

    /*
     * web-1.14.1: the open page follows the schedule. The browser only reloads the duties when the
     * tab is shown again, so a page left open (a PC) kept a request the Director had already
     * confirmed. The listener covers my duties and today's requests; the page is drawn again only
     * when they differ from what it shows, and never while something is being typed or sent.
     */
    const watch = { key: '', unsubs: [], duties: null, requests: null, replies: null, calls: null, events: null, boards: null, shown: '', tried: '', timer: null };
    /* web-1.17.1: what the duty cards and questions take from the services ('' = not heard yet). */
    let homeShared = '';
    const sharedSig = () => (watch.events && B ? B.homeSig(watch.events, load().memberId) : '');

    function homeCard(info, events, boards, requests) {
        const c = bctx(info);
        const next = B.nextEvent(events, c.today);
        const v = B.withProxies(next, next ? boards.get(Number(next.id)) : null, requests);
        const action = `<div class="bd-actions"><a class="button-secondary" href="#schedule">${T('Full schedule (4 weeks)', 'Buong schedule (4 linggo)')}</a></div>`;
        return B.boardCard(c, v.ev, v.board, { action });
    }

    /** One service with its board and today's replacements in it: view(eventId) → { ev, board }. */
    const viewOf = (events, boards, requests) => (eventId) => {
        const ev = events.find((e) => Number(e.id) === Number(eventId)) || null;
        return B.withProxies(ev, ev ? boards.get(Number(ev.id)) : null, requests);
    };
    /** How the duties of this member stand: { cancelled(d), standing(d, off) }, the same on Home and Schedule. */
    function dutyWords(x) {
        const evOf = (d) => x.events.get(d.eventId);
        const cancelled = (d) => d.eventStatus === 'Cancelled' || !!(evOf(d) && evOf(d).status === 'Cancelled');
        const replyOf = (d) => (x.replies ? x.replies.replies.get(String(d.id)) : null);
        const standing = (d, off) => HV.standing(d, replyOf(d), x.answers.get(Number(d.eventId)), d.date === todayIso() && x.requests ? x.requests.get(String(d.id)) : null, off === undefined ? cancelled(d) : off);
        return { evOf, cancelled, replyOf, standing };
    }

    /** web-1.24: the Schedule tab on a phone, from what Home loaded. */
    function schedulePage(info, x) {
        const shared = x.top.shared;
        const failed = (html) => ({ schedule: html, scheduleWide: html });
        if (!shared || !shared.known) return failed(HV.failed(T('The schedule could not be loaded. Check the internet connection.', 'Hindi ma-load ang schedule. Tingnan ang internet connection.')));
        if (x.fromCache && !shared.events.length && !x.upcoming.length) return failed(HV.failed(T('You are offline, and no schedule is saved on this phone yet.', 'Offline ka, at wala pang naka-save na schedule sa phone na ito.')));
        const today = todayIso();
        const until = addDays(today, B.SCHEDULE_DAYS);
        const key = (e) => e.date + (e.start || '');
        const { cancelled, standing } = dutyWords(x);
        const v = {
            c: bctx(info), view: viewOf(shared.events, shared.boards, x.requests), cancelled, standing, askable: addDays(today, DAYS_AHEAD),
            /* A duty later than these 4 weeks has no line-up here yet, only its own facts; one of a deleted service is left out. */
            duties: x.upcoming.filter((d) => d.status !== 'Replaced' && (x.fromCache || d.date > until || shared.known.has(Number(d.eventId)))),
            events: shared.events.filter((e) => e.status !== 'Completed').sort((a, b) => key(a).localeCompare(key(b))),
        };
        const updated = x.fromCache ? '' : updatedLine();
        return { schedule: HV.schedule(v) + updated, scheduleWide: HV.scheduleWide(v) + updated };
    }

    function lineupHtml(info, events, view) {
        const next = B.nextEvent(events, todayIso());
        const v = next ? view(next.id) : {};
        return HV.lineup(bctx(info), v.ev, v.board);
    }

    /** The open home page heard a change: only the board is drawn again, from what it heard. */
    function redrawBoard(info) {
        if (!B || !watch.events || !watch.boards) return;
        const boards = new Map(watch.boards.map((b) => [Number(b.id), b]));
        if (main.querySelector('.uh-page[data-view="schedule"]')) {
            const x = phoneDrawn && phoneDrawn.uid === info.uid && phoneDrawn.x;
            if (!x) return;
            x.top.shared = Object.assign({}, x.top.shared, { events: watch.events, boards, known: new Set(watch.events.map((e) => Number(e.id))) });
            if (watch.requests) x.requests = new Map(watch.requests.map((r) => [r.id, r]));
            const page = schedulePage(info, x);
            const at = wide.matches ? 'scheduleWide' : 'schedule';
            /* "Last updated" alone is not a change. */
            const same = (t) => t.replace(/<p class="uh-updated">.*?<\/p>/, '');
            if (same(page[at]) !== same(phoneDrawn[at])) { Object.assign(phoneDrawn, page); renderPhone(info, phoneDrawn, true); }
            return;
        }
        if (main.querySelector('.uh-home')) {
            const view = viewOf(watch.events, boards, watch.requests);
            HV.redraw(main, lineupHtml(info, watch.events, view), view);
            return;
        }
        const el = main.querySelector('.bd-card');
        if (el) B.swapCard(el, homeCard(info, watch.events, boards, watch.requests));
    }
    let homeSeq = 0;
    let homeJob = null;
    let homeLoading = false;

    const dutySig = (list) => list.map((d) => [d.id, d.status, d.eventStatus, d.role, d.date, d.start, d.venue].join('|')).sort().join('\n');
    const requestSig = (map) => (map ? Array.from(map.values()).map((r) => [r.id, r.status, r.proxyId, r.proxyName, r.declined, Array.isArray(r.to) ? r.to.join(',') : '*'].join('|')).sort().join('\n') : '');

    /* Also stopped before every load of the page: while it listens, Firestore answers a load from what it
     * already has, so a member whom the leader removed would keep seeing the old duties. */
    function stopWatch() {
        watch.unsubs.forEach((off) => { try { off(); } catch (_) { /* gone */ } });
        clearTimeout(watch.timer);
        Object.assign(watch, { key: '', unsubs: [], duties: null, requests: null, replies: null, calls: null, events: null, boards: null, timer: null });
    }

    function startWatch(info, withReplies) {
        const key = info.uid + '|' + todayIso();
        if (watch.key === key) return;
        stopWatch();
        watch.key = key;
        const { db } = ensureFirebase();
        const listen = (query, name) => query.onSnapshot({ includeMetadataChanges: true }, (snap) => {
            if (watch.key !== key || snap.metadata.fromCache) return;
            watch[name] = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
            checkHome();
        }, (error) => {
            /* Signed out, or the online rules are older: the next load of the page tries again. */
            console.warn(error);
            if (watch.key === key) stopWatch();
        });
        /* web-1.17.1: the line-up and the board, the same queries as loadShared(). */
        const today = todayIso();
        const follow = (query, name) => query.onSnapshot({ includeMetadataChanges: true }, (snap) => {
            if (watch.key !== key || snap.metadata.fromCache) return;
            watch[name] = snap.docs.map((d) => Object.assign({}, d.data(), { id: Number(d.id) }));
            checkHome();
        }, (error) => { console.warn(error); });
        watch.unsubs = [
            listen(db.collection('assignments').where('memberId', '==', info.memberId), 'duties'),
            listen(db.collection('proxies').where('date', '==', today), 'requests'),
            follow(db.collection('events').where('date', '>=', today).where('date', '<=', addDays(today, B ? B.SCHEDULE_DAYS : 28)).orderBy('date').limit(40), 'events'),
            follow(db.collection('board').where('date', '>=', today).limit(40), 'boards'),
        ].concat(withReplies ? [listen(replier.mineQuery(db), 'replies'), listen(replier.callsQuery(db), 'calls')] : []);
        watch.withReplies = withReplies;
    }

    /*
     * web-1.41: the other pages follow the server too, and Home its announcements. The first answer is what the page
     * was just drawn from (the copy here); the page is drawn again when the server says something else, or when it
     * still says "offline" while the internet is back.
     */
    const follow = { offs: [], timer: null, back: 0 };
    const FOLLOWS = { home: ['news', 'answers'], news: ['news'], inbox: ['news', 'duties', 'events', 'requests', 'answers'], chats: ['chats'] };

    function stopFollow() {
        follow.offs.splice(0).forEach((off) => { try { off(); } catch (_) { /* gone */ } });
        clearTimeout(follow.timer);
        follow.timer = null;
    }

    /** The page `name` was just drawn: again() draws it once more when something changes. */
    function followPage(name, again) {
        stopFollow();
        const info = load();
        if (!HV || !info || screen !== name) return;
        const { db } = ensureFirebase();
        const today = todayIso();
        const queries = {
            news: () => db.collection('announcements').orderBy('at', 'desc').limit(NEWS_MAX),
            duties: () => db.collection('assignments').where('memberId', '==', info.memberId),
            answers: () => db.collection('availability').where('memberId', '==', info.memberId),
            events: () => db.collection('events').where('date', '>=', today).where('date', '<=', addDays(today, 28)).orderBy('date').limit(40),
            requests: () => db.collection('proxies').where('date', '==', today),
            chats: () => db.collection('chats').where('members', 'array-contains', myKey(info)),
        };
        const redraw = () => {
            clearTimeout(follow.timer);
            follow.timer = setTimeout(() => {
                if (screen !== name || !load()) { stopFollow(); return; }
                if (busy || homeLoading || isTyping() || (replier && replier.busy())) { redraw(); return; }
                stopFollow();
                Promise.resolve(again()).catch((error) => console.warn(error));
            }, 700);
        };
        for (const one of FOLLOWS[name]) {
            let known = null;
            follow.offs.push(queries[one]().onSnapshot({ includeMetadataChanges: true }, (snap) => {
                if (snap.metadata.hasPendingWrites) return;
                const now = snap.docs.map((d) => d.id + JSON.stringify(d.data())).join('\n');
                const changed = known !== null && now !== known;
                if (known === null || !snap.metadata.fromCache) known = now;
                if (snap.metadata.fromCache) return;
                const back = !!main.querySelector('.uh-offline') && Date.now() - follow.back > 10000;
                if (back) follow.back = Date.now();
                if (changed || back) redraw();
            }, (error) => { console.warn(error); }));
        }
    }

    const isTyping = () => Array.from(main.querySelectorAll('input, textarea, select')).some((el) => el === document.activeElement
        || (el.tagName !== 'SELECT' && !/^(checkbox|radio|hidden)$/.test(el.type) && el.value !== el.defaultValue));

    function checkHome() {
        clearTimeout(watch.timer);
        watch.timer = null;
        if (screen !== 'home' || !load() || !watch.duties || !watch.requests || (watch.withReplies && (!watch.replies || !watch.calls))) return;
        /* The board has no fields to type in: drawn at once, unless the whole page is loading. */
        if (!homeLoading) redrawBoard(load());
        const shared = sharedSig();
        const now = dutySig(watch.duties) + '\n\n' + requestSig(new Map(watch.requests.map((r) => [r.id, r]))) + (watch.withReplies ? '\n\n' + replier.sig(watch.replies, watch.calls) : '') + '\n\n' + shared;
        if (now === watch.shown + '\n\n' + (shared ? homeShared : '') || now === watch.tried) return;
        if (busy || homeLoading || isTyping() || (replier && replier.busy())) {
            watch.timer = setTimeout(checkHome, 1500);
            return;
        }
        watch.tried = now;
        refreshHome();
    }

    /** Draws the duties again where the member left them: same scroll, same opened parts. */
    async function refreshHome() {
        const titles = () => Array.from(main.querySelectorAll('details'));
        const open = titles().filter((d) => d.open).map((d) => d.querySelector('summary').textContent);
        const y = window.scrollY;
        await homeScreen(load());
        if (screen !== 'home') return;
        /* renderPhone() has opened its own lines again: two services can have the same words. */
        titles().filter((d) => !d.matches('.uh-line, .uh-who')).forEach((d) => { if (open.includes(d.querySelector('summary').textContent)) d.open = true; });
        window.scrollTo(0, y);
    }

    /* web-1.21: accept or decline a post, and helping to find who takes it (reply.js, the same file as in the Android app). */
    const replier = window.ReplyCore ? window.ReplyCore.create({
        T, esc, nice: niceName, db: () => ensureFirebase().db, ts, del: () => window.firebase.firestore.FieldValue.delete(),
        info: () => load() || {}, today: todayIso, addDays, dayText: shortDate, when: whenOf,
        relay: callRelay, withTimeout, plain,
        confirm: (title, message, ok) => sure({ title, message, ok }),
        redraw: () => homeScreen(load()),
        toast: (text) => {
            const title = main.querySelector('.title');
            if (title) title.insertAdjacentHTML('afterend', `<p class="notice notice-ok card-note" role="status">${esc(text)}</p>`);
        },
        share: shareText,
        link: (id) => location.origin + location.pathname + '#proxy=' + id,
        go: (id) => {
            if (wide.matches && viewNow() === 'availability') { location.hash = '#proxy=' + id; return; }
            const box = document.getElementById('reply-' + id);
            if (box) box.scrollIntoView({ block: 'center' });
        },
        markMine: (ids, status) => markMine(load(), ids, status),
        answers: () => loadAnswers(load()),
        reasonPicker, reasonText: reasonFrom,
        cls: {
            warn: 'notice notice-warn proxy', okBox: 'notice notice-ok proxy', ok: 'notice notice-ok card-note', error: 'notice notice-danger card-note',
            help: 'help', section: 'section', list: 'duties', card: 'card duty has-conflict', field: 'rp-field', choices: 'reasons', choice: 'radio-row',
            date: 'duty-date', title: 'duty-title', when: 'duty-when', yes: 'answer is-yes',
        },
    }) : null;

    /** Only the newest load is drawn; a caller of an older one waits for the newest. */
    function homeScreen(info) {
        homeSeq += 1;
        homeLoading = true;
        const seq = homeSeq;
        homeJob = drawHome(info, seq).finally(() => {
            if (seq !== homeSeq) return;
            homeLoading = false;
            checkHome();
        });
        return homeJob;
    }

    async function drawHome(info, seq) {
        stopLive();
        placeRail();
        if (HV && main.querySelector('.uh-page') && main.querySelector('.uh-page').dataset.view !== viewNow()) {
            /* The other tab, from the same load: shown at once, then loaded again. */
            asked = new Set();
            if (phoneDrawn && phoneDrawn.uid === info.uid) renderPhone(info, phoneDrawn, true);
            else if (!showSaved(info)) render(HV.skeleton());
        }
        if (!main.querySelector('.home')) {
            /* Back from another screen: as it was. Just opened: as it was the last time. */
            if (HV && homeLoaded(info)) renderPhone(info, phoneDrawn, true);
            else if (!showSaved(info)) render(HV ? HV.skeleton() : '<p class="loading">Loading your duties…</p>');
        }
        let messagesHtml = '';
        let availHtml = '';
        let shown = '';
        let body;
        let drawn = null;
        try {
            const { auth, ready } = ensureFirebase();
            await withTimeout(ready, NET_MS, T('The schedule could not be loaded. Check the internet connection.', 'Hindi ma-load ang schedule. Tingnan ang internet connection.'));
            const user = auth.currentUser;
            if (!user || user.uid !== info.uid) {
                save(null);
                flash = { kind: 'danger', text: T('This phone was signed out of the schedule. Sign in with your username, or ask your leader for a new code.', 'Na-sign out ang phone na ito sa schedule. Mag-sign in gamit ang username mo, o humingi sa leader mo ng bagong code.') };
                return joinScreen();
            }
            savePushToken(info, false).catch((e) => console.warn(e));
            stopWatch();
            stopFollow();
            /* web-1.35: everything is asked for at once, and each thing only once. */
            const jobs = {
                coming: upcomingEvents(), answers: loadAnswers(info), chats: loadChats(myKey(info)), people: loadDirectory(),
                away: getQuiet(ensureFirebase().db.collection('away').where('memberId', '==', info.memberId)),
            };
            jobs.shared = B ? loadShared(jobs.coming) : null;
            const dutiesJob = loadDuties(info, jobs.coming);
            const repliesJob = replier ? replier.load() : Promise.resolve(null);
            /* One that fails is handled where it is used; the others may have ended the page by then. */
            Object.values(jobs).concat(dutiesJob).forEach((job) => { if (job) job.catch(() => {}); });
            const [{ duties, events, fromCache }, avail, messages, answers, people, requests, replies] = await Promise.all([dutiesJob, Promise.all([dutiesJob, repliesJob]).then(([x, r]) => availabilityHtml(jobs, x.duties, r)), messagesButton(info, jobs.chats),
                jobs.answers.catch(() => new Map()), jobs.people, loadProxies(), repliesJob]);
            /* web-1.17: the newest announcement and the live board of the next service. */
            const top = await boardTop(info, jobs, duties, events, requests, answers).catch((e) => { console.warn(e); return { news: '', board: '' }; });
            shown = dutySig(duties) + '\n\n' + requestSig(requests) + (replies ? '\n\n' + replier.sig(replies.replies, replies.calls) : '');
            if (requests) startWatch(info, !!replies);
            const lead = people.find((p) => p.kind === 'leader');
            if (helper && !HV) helperOn = await helper.ready();
            else if (helper) helper.ready().then((on) => { if (on !== helperOn) { helperOn = on; placeRail(); } });
            messagesHtml = messages + askEntry();
            availHtml = avail;
            const today = todayIso();
            const key = (d) => d.date + (d.start || '');
            const upcoming = duties.filter((d) => d.date >= today).sort((a, b) => key(a).localeCompare(key(b)));
            const past = pastDuties(duties);
            if (HV) {
                const x = { duties, upcoming, past, events, answers, leaderKey: lead ? lead.key : '', requests, people, replies, top, fromCache };
                drawn = drawParts(info, x);
                if (!fromCache && top.shared && top.shared.known && phoneAvail && !phoneAvail.error) setTimeout(() => keepHome(info, x), 500);
            } else body = `
                ${fromCache ? `<p class="help offline">${T('Offline: showing your duties from the last time you were online.', 'Offline: ito ang mga duty mo noong huli kang naka-internet.')}</p>` : ''}
                <div class="home-news">${top.news}</div>
                <div class="home-board">${top.board}</div>
                <div class="home-duties">
                ${proxyListHtml(info, requests && B ? B.liveRequests(requests, top.known) : requests, duties, people, replies)}
                ${replier ? replier.callList(replies, duties, wantedProxy, top.known) : ''}
                <h2 class="section">${T('Your duties', 'Mga duty mo')}</h2>
                ${upcoming.length ? `<ul class="duties">${upcoming.map((d) => dutyCard(d, events, today, answers, lead ? lead.key : '', requests, people, true, replies)).join('')}</ul>`
                    : `<p class="empty">${T('You have no upcoming duties. You’ll be told when your leader assigns you.', 'Wala ka pang darating na duty. Sasabihan ka kapag na-assign ka ng leader mo.')}</p>`}
                ${past.length ? `<details class="past"><summary>${T('Earlier duties', 'Mga nakaraang duty')}</summary><ul class="duties">${past.map((d) => dutyCard(d, events, today)).join('')}</ul></details>` : ''}
                </div>
                <aside class="wide-only home-ask card">
                    <h2 class="section">${unanswered ? T(`${unanswered} ${unanswered === 1 ? 'service has' : 'services have'} no answer from you`, `${unanswered} service ang wala ka pang sagot`) : T('You answered every service', 'Nasagot mo na lahat ng service')}</h2>
                    <p>${unanswered ? T('Tell your leaders ahead of time if you can serve.', 'Sabihan nang maaga ang mga leader mo kung puwede ka.') : T('You can still change an answer or add days you’re away.', 'Puwede mo pa ring palitan ang sagot o maglagay ng mga araw na wala ka.')}</p>
                    <a class="${unanswered ? 'button' : 'button-secondary'}" href="#availability">${unanswered ? T('Answer now', 'Sagutin ngayon') : T('See my answers', 'Tingnan ang mga sagot ko')}</a>
                </aside>`;
        } catch (error) {
            console.warn(error);
            if (error && error.code === 'permission-denied' && await usherRemoved(info.uid)) {
                save(null);
                flash = { kind: 'danger', text: T('Your leader removed this phone from the schedule. Ask for a new code to join again.', 'Inalis ng leader mo ang phone na ito sa schedule. Humingi ng bagong code para makasali ulit.') };
                return joinScreen();
            }
            body = `<p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`;
            if (HV) drawn = { uid: info.uid, top: HV.failed(plain(error)), home: '', wide: '', answers: '', answersWide: '', schedule: '', scheduleWide: '' };
        }
        if (seq !== homeSeq) return homeJob;
        if (screen !== 'home') return;
        watch.shown = shown;
        const name = String(info.name || '').split(',').reverse().join(' ').trim();
        if (drawn) {
            const bar = document.getElementById('pcbar');
            if (bar) bar.barHtml = '';
            phoneDrawn = drawn;
            renderPhone(info, phoneDrawn);
            followPage('home', refreshHome);
        } else render(`
            <div class="home">
            <div class="home-head">
            <h1 class="title">Hi${name ? ', ' + esc(name) : ''}!</h1>
            ${langSwitch()}
            ${flashHtml()}
            ${notifyBox()}
            ${messagesHtml}
            </div>
            ${body}
            <div class="home-avail">${availHtml}</div>
            <div class="foot">
                <button type="button" class="button-secondary button-block" data-act="refresh">${T('Refresh', 'I-refresh')}</button>
                ${installBox()}
                <button type="button" class="button-ghost button-block" data-act="leave">${T('Leave the schedule', 'Umalis sa schedule')}</button>
                <p class="help version">${versionLine()}</p>
            </div>
            </div>`);
        if (!HV) openWide();
        const wanted = wantedProxy && ['proxy-', 'call-', 'reply-'].map((k) => document.getElementById(k + wantedProxy)).find(Boolean);
        if (wanted) (HV ? HV.reveal(wanted) : wanted).scrollIntoView({ block: 'center' });
        /* Opened once: the next refresh shows the page from the top. */
        if (wantedProxy) { wantedProxy = ''; if (/^#proxy=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); }
    }

    /* web-1.35: true while the pages are drawn from the saved copy. */
    let fromSaved = false;
    const updatedLine = () => (fromSaved ? HV.updating() : HV.updated(false));
    const drawParts = (info, x) => Object.assign({ uid: info.uid, x }, answerPage(x), schedulePage(info, x), homeParts(info, x));

    /*
     * web-1.35: the app opens with what Home showed last, while the schedule is loaded again (on a slow
     * connection that takes seconds, because the sign-in is checked first). It is the data that is kept,
     * not the page: "tomorrow" and the open questions are worked out again. Until the new schedule is
     * there, the buttons are off, so nobody answers from an old page.
     */
    function keepHome(info, x) {
        const now = load();
        if (!now || now.uid !== info.uid) return; // left the schedule meanwhile
        try {
            localStorage.setItem(HOME_KEY, JSON.stringify(B.pack({
                v: 1, uid: info.uid, day: todayIso(), at: Date.now(), avail: phoneAvail, chatCount, bellCount, helperOn,
                x: Object.assign({}, x, {
                    duties: x.upcoming.concat(x.past), upcoming: null, past: null, people: [],
                    top: { known: x.top.known, shared: x.top.shared },
                }),
            })));
            const photos = JSON.stringify(faces);
            if (photos.length < 1500000 && localStorage.getItem(FACES_KEY) !== photos) localStorage.setItem(FACES_KEY, photos);
        } catch (error) {
            console.warn(error); // full or private mode: the next start loads first, as before
        }
    }

    /** Draws the page from the saved copy; false when there is none that can be used. */
    function showSaved(info) {
        if (!HV || wantedProxy) return false;
        const told = flash;
        try {
            const kept = B.unpack(JSON.parse(localStorage.getItem(HOME_KEY) || 'null'));
            if (!kept || kept.v !== 1 || kept.uid !== info.uid || Date.now() - kept.at > 14 * 86400000) return false;
            const today = todayIso();
            const x = kept.x;
            const key = (d) => d.date + (d.start || '');
            x.upcoming = x.duties.filter((d) => d.date >= today).sort((a, b) => key(a).localeCompare(key(b)));
            x.past = pastDuties(x.duties);
            if (kept.day !== today) x.requests = new Map();
            x.top.shared.events = x.top.shared.events.filter((e) => e.date >= today);
            phoneAvail = kept.avail;
            phoneAvail.events = phoneAvail.events.filter((e) => e.date >= today);
            phoneAvail.aways = phoneAvail.aways.filter((w) => w.to >= today);
            unanswered = phoneAvail.events.filter((e) => wordOn(e, phoneAvail.answers, x.duties, x.replies).s === 'none').length;
            chatCount = kept.chatCount;
            bellCount = kept.bellCount;
            helperOn = !!(helper && kept.helperOn);
            faces = JSON.parse(localStorage.getItem(FACES_KEY) || '{}') || {};
            fromSaved = true;
            renderPhone(info, drawParts(info, x));
            main.querySelector('.uh-page').setAttribute('data-saved', '');
            main.querySelectorAll('button, input, select, textarea').forEach((el) => { el.disabled = true; });
            return true;
        } catch (error) {
            console.warn(error);
            return false;
        } finally {
            fromSaved = false;
            flash = told;
            asked = new Set();
        }
    }

    /* web-1.23: Home, Sagot and Schedule as they were last loaded, so the tab changes at once (web-1.29: also on a computer). */
    let phoneDrawn = null;
    /* The notifications of Home were on the screen, but left before the newest ones were in: read, once back on Home. */
    let inboxShown = false;
    /** Draws the tab that is open. Only one of them is in the page: both have the buttons of the same duty. */
    function renderPhone(info, drawn, again) {
        const view = viewNow();
        /* What was read in the notifications meanwhile is not counted again. */
        const feed = drawn.x && drawn.x.top.feed;
        if (feed) {
            if (inboxShown) inboxStore().markAll(feed.map((i) => i.key));
            inboxShown = false;
            bellCount = inboxStore().unread(feed);
        }
        const old = main.querySelector('.uh-page');
        const same = old && old.dataset.view === view;
        const folds = () => Array.from(main.querySelectorAll('.uh-line, .uh-who, .past'));
        /* The words of a line-up change with it, so there the service names it. */
        const title = (d) => d.id || (d.closest('.uh-page[data-view="schedule"]') ? d.parentElement.closest('details, li').id + d.className : d.className + d.querySelector('summary').textContent);
        const open = same ? folds().filter((d) => d.open && !d.matches('.uh-away-add')).map(title) : [];
        const name = niceName(info.name);
        /* "Offline, this is the last schedule" is wrong when none was saved: the page says so itself. */
        const pc = wide.matches;
        const html = { availability: pc ? drawn.answersWide : drawn.answers, schedule: pc ? drawn.scheduleWide : drawn.schedule }[view];
        const nothingSaved = !!html && html.startsWith('<section class="uh-card uh-state" role="alert"');
        render(`
            <div class="home uh-page" data-view="${view}">
            <h1 class="title sr-only">${view === 'schedule' ? 'Schedule' : view === 'availability' ? T('Answer', 'Sagot') : `Hi${name ? ', ' + esc(name) : ''}!`}</h1>
            ${flashHtml()}
            ${nothingSaved ? '' : drawn.top}
            <div class="uh-home${pc ? ` pc-${view}` : ''}">${view !== 'home' ? html : pc ? drawn.wide : drawn.home + installBox()}</div>
            </div>`);
        /* The result of an earlier tap is not said again. */
        if (again) main.querySelectorAll('.card-note').forEach((el) => el.remove());
        folds().forEach((d) => { if (open.includes(title(d))) d.open = true; });
        openWide();
    }

    /**
     * web-1.22: Home answers three things without scrolling: when and where, which post and with
     * whom, and what is still to be answered. From the same data and with the same buttons on a phone and on a computer.
     * → { top: what every view shows, home: the Home tab, wide: Home on a computer (web-1.28) }
     */
    function homeParts(info, x) {
        const { duties, upcoming, past, events, answers, leaderKey, requests, people, replies, top, fromCache } = x;
        const today = todayIso();
        const shared = top.shared || { events: [], boards: new Map(), news: [] };
        const view = viewOf(shared.events, shared.boards, requests);
        const { evOf, cancelled, replyOf, standing } = dutyWords(x);

        /* The dark card: the next duty that is still this member's. */
        const next = upcoming.find((d) => (d.status === 'Assigned' || d.status === 'Served') && !cancelled(d));
        let hero = HV.noDuty() + SV.slot('home');
        if (next) {
            const st = standing(next);
            const word = replyOf(next) || answers.get(Number(next.eventId));
            const v = view(next.eventId);
            const act = dutyActions(next, evOf(next), false, answers, leaderKey, requests, people, replies);
            hero = HV.hero({
                d: next, st, ev: v.ev || evOf(next), board: v.board, box: act.proxy + act.conflict,
                sent: next.date > today && !st.none && word && (word.status === 'accepted' || word.status === 'declined' || word.by === 'member') ? !!word.at : null,
            });
        }

        /* What else needs this member: posts that others declined, and their own other duties without an answer. */
        const others = upcoming.filter((d) => d !== next).map((d) => {
            const st = standing(d);
            const none = !!(st.none && replies);
            return { none, html: HV.line(none ? 'clock' : 'calendar', none ? T('Another duty to answer', 'May isa ka pang duty na sasagutin') : esc(d.role),
                `${none ? esc(d.role) + ' · ' : ''}${esc(HV.day(d.date))}${none ? '' : ` · ${st.text}`}`,
                `<ul class="duties">${dutyCard(d, events, '', answers, leaderKey, requests, people, true, replies)}</ul>`, String(d.id) === wantedProxy || d.date === today) };
        });
        const calls = replier && replies ? Array.from(replies.calls.values()).sort((a, b) => a.date.localeCompare(b.date)).map((c) => {
            const card = replier.callList({ replies: replies.replies, calls: new Map([[c.id, c]]) }, duties, wantedProxy, top.known);
            const offered = c.willing && c.willing['m' + Number(info.memberId)];
            return card ? HV.line('members', offered ? T('You offered to take a post', 'Sinabi mong puwede kang pumalit') : T('Can you take someone’s place?', 'Puwede ka bang pumalit?'),
                `${esc(c.role)} · ${esc(HV.day(c.date))} · ${T('for', 'para kay')} ${esc(niceName(c.memberName))}`, card, c.id === wantedProxy) : '';
        }).filter(Boolean) : [];
        const updated = fromCache ? '' : updatedLine();
        const asked = proxyListHtml(info, requests ? B.liveRequests(requests, top.known) : requests, duties, people, replies);
        const needed = HV.section(T('You are needed here too', 'Kailangan ka rin dito'), calls.concat(others.filter((o) => o.none).map((o) => o.html)));
        const other = HV.section(T('Your other duties', 'Iba mo pang duty'), others.filter((o) => !o.none).map((o) => o.html));
        const news = HV.newsRow(shared.news);
        const lineup = lineupHtml(info, shared.events, view);
        const earlier = past.length ? `<details class="past"><summary>${T('Earlier duties', 'Mga nakaraang duty')}</summary><ul class="duties">${past.map((d) => dutyCard(d, events)).join('')}</ul></details>` : '';
        return {
            top: fromCache ? HV.updated(true) : '',
            home: [hero, updated, guide.newCard(), asked, accountCard(), notifyBox(), needed, other, news, lineup, earlier].join('\n'),
            wide: `<div class="pc-next">${hero}${updated}</div>
                <div class="pc-side">${asked}${openQuestions()}${guide.newCard()}${needed}${news}${accountCard()}${notifyBox()}${installBox()}</div>
                <div class="pc-lineup">${lineup}${other}${earlier}</div>`,
        };
    }

    /** On a computer the services without an answer are a card beside the line-up; on a phone they are the count on a tab. */
    function openQuestions() {
        return `<section class="uh-card uh-state pc-open"><h2>${unanswered ? T(`${unanswered} ${unanswered === 1 ? 'service has' : 'services have'} no answer from you`, `${unanswered} service ang wala ka pang sagot`) : T('You answered every service', 'Nasagot mo na lahat ng service')}</h2>
            <p>${unanswered ? T('Tell your leaders ahead of time if you can serve.', 'Sabihan nang maaga ang mga leader mo kung puwede ka.') : T('You can still change an answer or add days you’re away.', 'Puwede mo pa ring palitan ang sagot o maglagay ng mga araw na wala ka.')}</p>
            <a class="${unanswered ? 'button' : 'button-secondary'} button-block" href="#availability">${unanswered ? T('Answer now', 'Sagutin ngayon') : T('See my answers', 'Tingnan ang mga sagot ko')}</a></section>`;
    }

    async function leave(info) {
        if (!(await sure({ title: T('Leave the schedule?', 'Umalis sa schedule?'), ok: T('Leave', 'Umalis'), danger: true, message: accountName() ? T(`This phone will stop showing your duties and getting notifications. You can sign in again as ${accountName()}.`, `Hindi na lalabas ang mga duty mo at wala ka nang matatanggap na notification sa phone na ito. Puwede kang mag-sign in ulit bilang ${accountName()}.`)
            : T('This phone will stop showing your duties and getting notifications. You will need a new code from your leader to join again.', 'Hindi na lalabas ang mga duty mo at wala ka nang matatanggap na notification sa phone na ito. Kailangan mo ng bagong code mula sa leader para makasali ulit.') }))) return;
        try {
            const { auth } = ensureFirebase();
            if (auth.currentUser) {
                await settings.sync();
                await PR.forget();
                try { await AC.leave(auth.currentUser.uid); } catch (e) { console.warn(e); }
                await auth.signOut();
            }
        } catch (e) {
            console.warn(e);
        }
        stopWatch();
        stopFollow();
        if (helper) helper.clear();
        save(null);
        settings.forget();
        try { ['usher-web-inbox', TOKEN_KEY].forEach((k) => localStorage.removeItem(k)); } catch (_) { /* ignore */ }
        flash = { kind: 'ok', text: T('You left the schedule on this phone.', 'Umalis ka na sa schedule sa phone na ito.') };
        joinScreen();
    }

    /** Which screen the address asks for: '' = duties, #chats = messages, #chat=<key> = one chat. */
    function screenFromHash() {
        const h = location.hash || '';
        if (h === '#chats') return 'chats';
        if (h === '#schedule' && HV) return 'home';
        if (h === '#schedule' || h === '#news' || h === '#inbox' || (h === '#profile' && HV) || h === '#account' || (h === '#ask' && helper)) return h.slice(1);
        if (HV && (h === '#guide' || h.startsWith('#guide='))) return 'guide';
        if (h === '#new' && HV) return 'new';
        const c = /^#chat=([ml][A-Za-z0-9]{1,40})$/.exec(h);
        return c ? 'chat:' + c[1] : 'home';
    }

    function show() {
        const info = load();
        const link = /^#proxy=([0-9]{1,20})$/.exec(location.hash || '');
        if (link) openedLink(link[1]);
        screen = info ? screenFromHash() : 'home';
        if (info && screen === 'chats') return chatsScreen(info);
        if (info && B && screen === 'schedule') return scheduleScreen(info);
        if (info && B && screen === 'news') return newsScreen(info);
        if (info && B && screen === 'inbox') return inboxScreen(info);
        if (info && screen === 'profile') return profileScreen();
        if (info && screen === 'account') return accountScreen(info);
        if (info && screen === 'guide') return guideScreen();
        if (info && screen === 'new') return newScreen();
        if (info && screen === 'ask') return askScreen(info);
        if (info && screen.startsWith('chat:')) return chatScreen(info, screen.slice(5));
        if (info) return homeScreen(info);
        stopLive();
        if (link) return proxyLinkScreen();
        if (signingIn) return signInScreen();
        if (isIos() && !isStandalone() && !sessionStorage.getItem('usher-skip-install')) return installScreen();
        return joinScreen();
    }

    /* ---------------------------------------------------------------- events */

    /** Runs one availability change, then shows the duties again with the result. */
    async function availAction(el, label, job, anchor, leave) {
        const info = load();
        if (!info || busy) return;
        busy = true;
        el.disabled = true;
        el.textContent = label;
        try {
            const r = await job(info);
            note = Object.assign({ anchor, open: false }, r);
        } catch (error) {
            console.warn(error);
            note = { anchor, kind: 'danger', text: plain(error), open: /why|bakit/i.test(plain(error)) || anchor === 'away-box' || /^proxy-/.test(anchor) };
        } finally {
            busy = false;
        }
        if (leave && leave()) { note = null; return; }
        await homeScreen(info);
        let box = document.getElementById(anchor);
        /* The card is gone (settled meanwhile): the result still has to be seen. */
        if (!box && note && screen === 'home') {
            const title = main.querySelector('.title');
            if (title) { title.insertAdjacentHTML('afterend', noteHtml(anchor)); box = title.nextElementSibling; }
        }
        note = null;
        if (box && box.scrollIntoView) box.scrollIntoView({ block: 'center' });
    }

    /** 1.15: asking someone or accepting ends in the chat of the two, so they can keep talking. */
    async function proxyThenChat(el, job, info, id, who, inChat) {
        if (!inChat) {
            let key = '';
            await availAction(el, T('Sending…', 'Ipinapadala…'), async (i) => {
                const r = await proxyAct(job, i, id, who);
                key = job === 'accept' ? r.text : who.key;
                return { kind: 'ok', text: '' };
            }, 'proxy-' + id, () => { if (key) location.hash = '#chat=' + key; return !!key; });
            return;
        }
        const label = el.textContent;
        busy = true;
        el.disabled = true;
        el.textContent = T('Sending…', 'Ipinapadala…');
        try {
            await proxyAct(job, info, id, who);
        } catch (error) {
            console.warn(error);
            const box = document.getElementById('chat-request');
            if (box) box.insertAdjacentHTML('beforeend', `<p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`);
        } finally {
            busy = false;
        }
        if (el.isConnected) { el.disabled = false; el.textContent = label; }
    }

    async function shareText(text, el) {
        try {
            if (navigator.share) { await navigator.share({ text }); return; }
        } catch (err) {
            if (err && err.name === 'AbortError') return;
        }
        try { await navigator.clipboard.writeText(text); el.textContent = T('Copied. Paste it in Messenger.', 'Nakopya na. I-paste sa Messenger.'); } catch (_) { /* nothing more to do */ }
    }

    main.addEventListener('submit', async (e) => {
        const kind = e.target.getAttribute('data-form');
        if (kind === 'cant' || kind === 'away') {
            e.preventDefault();
            const form = e.target;
            const reason = reasonFrom(form);
            const button = form.querySelector('button[type="submit"]');
            if (kind === 'cant') {
                const eventId = Number(form.getAttribute('data-event'));
                return availAction(button, T('Sending…', 'Ipinapadala…'), (info) => saveAnswer(info, eventId, 'Unavailable', reason), 'av-' + eventId);
            }
            const from = form.querySelector('[name="from"]').value;
            const to = form.querySelector('[name="to"]').value;
            return availAction(button, T('Sending…', 'Ipinapadala…'), (info) => saveAway(info, from, to, reason), 'away-box');
        }
        if (kind === 'proxy-name') {
            e.preventDefault();
            const id = e.target.getAttribute('data-id');
            const name = e.target.querySelector('[name="name"]').value.trim().slice(0, 80);
            return availAction(e.target.querySelector('button[type="submit"]'), T('Sending…', 'Ipinapadala…'), (info) => proxyAct('name', info, id, name), 'proxy-' + id);
        }
        if (e.target.matches('[data-ask-form]')) {
            e.preventDefault();
            helper.send(e.target.querySelector('textarea').value);
            return;
        }
        if (e.target.id === 'chat-form') {
            e.preventDefault();
            const info = load();
            if (info) sendMessage(info, e.target);
            return;
        }
        if (e.target.hasAttribute('data-account')) {
            e.preventDefault();
            accountSubmit(e.target);
            return;
        }
        if (e.target.id !== 'join-form') return;
        e.preventDefault();
        if (busy) return;
        const input = e.target.querySelector('#code');
        const code = normalizeCode(input.value);
        if (code.length !== 8) return joinScreen(T('Enter the 8-letter code from your leader.', 'Ilagay ang 8-letrang code mula sa leader mo.'), code);
        const button = e.target.querySelector('button');
        busy = true;
        button.disabled = true;
        button.textContent = T('Joining…', 'Sumasali…');
        try {
            await joinWithCode(code);
            pendingCode = '';
            flash = { kind: 'ok', text: T('Welcome! Your duties will show here.', 'Welcome! Dito lalabas ang mga duty mo.') };
            /* web-1.50: a username and password right away, while it is still their first time (they may do it later). */
            if (accountName()) await homeScreen(load());
            else {
                accountFirst = true;
                screen = 'account';
                location.hash = '#account';
                await accountScreen(load());
            }
        } catch (error) {
            console.warn(error);
            joinScreen(plain(error), code);
        } finally {
            busy = false;
        }
    });

    /* The menu opens on every tab: the screen that is open is loaded again. */
    const again = (info) => (screen === 'home' ? homeScreen(info) : show());
    async function onAct(e) {
        const el = e.target.closest('[data-act]');
        if (!el || busy) return;
        const act = el.getAttribute('data-act');
        const info = load();
        if (act === 'proxy') {
            return shareText(el.getAttribute('data-text') || '', el);
        }
        if (act === 'proxy-go') {
            if (wide.matches && viewNow() === 'availability') { location.hash = '#proxy=' + el.getAttribute('data-id'); return; }
            const box = document.getElementById('proxy-' + el.getAttribute('data-id'));
            if (box) box.scrollIntoView({ block: 'center' });
            return;
        }
        if (act === 'proxy-join') {
            history.replaceState(null, '', location.pathname + location.search);
            return show();
        }
        if (/^cal-/.test(act)) return calClick(act, el.getAttribute('data-day'));
        if (act === 'theme') {
            window.themeChoice.set(el.getAttribute('data-theme-pref'));
            document.querySelectorAll('[data-theme-pref]').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
            return window.applyTheme();
        }
        if (act === 'lang') {
            try { localStorage.setItem(LANG_KEY, el.getAttribute('data-lang') === 'en' ? 'en' : 'tl'); } catch (_) { /* private mode */ }
            /* web-1.27: a code already typed stays. */
            if (!info && signingIn) return signInScreen();
            const typed = onPhone() && !info && main.querySelector('#code');
            return typed ? joinScreen('', normalizeCode(typed.value)) : show();
        }
        if (act === 'to-signin') return signInScreen();
        if (act === 'to-code') { signingIn = false; return joinScreen(); }
        if (act === 'skip-install') {
            try { sessionStorage.setItem('usher-skip-install', '1'); } catch (_) { /* ignore */ }
            return joinScreen();
        }
        if (act === 'copy') {
            try { await navigator.clipboard.writeText(showCode(pendingCode)); el.textContent = onPhone() ? T('Copied', 'Nakopya na') : 'Copied'; } catch (_) { el.textContent = showCode(pendingCode); }
            return;
        }
        if (!info) return show();
        if (act === 'refresh') {
            el.disabled = true;
            el.textContent = T('Refreshing…', 'Nire-refresh…');
            return again(info);
        }
        if (act === 'leave') return leave(info);
        if (act === 'install') {
            const prompt = installPrompt;
            if (!prompt) return;
            installPrompt = null;
            try {
                prompt.prompt();
                const choice = await prompt.userChoice;
                if (choice && choice.outcome === 'accepted') flash = { kind: 'ok', text: 'Installed. Open “Ushering” from your desktop or Start menu next time.' };
            } catch (e) { console.warn(e); }
            return again(info);
        }
        if (/^proxy-(all|link|open|cancel)$/.test(act)) {
            const id = el.getAttribute('data-id');
            const job = act.slice(6);
            if (job === 'all' && !(await sure({ title: T('Ask all members?', 'Tanungin ang lahat ng member?'), ok: T('Yes, ask', 'Oo, tanungin'), message: T('Everyone on the app and your Director get a notification. The post stays yours until someone accepts.', 'Makakatanggap ng notification ang lahat ng nasa app at ang Director. Sa iyo pa rin ang post hangga’t walang tumatanggap.') }))) return;
            if (job === 'cancel' && !(await sure({
                title: T('Will you serve after all?', 'Ikaw na ulit ang magse-serve?'), ok: T('Yes, I will serve', 'Oo, magse-serve ako'), cancel: T('Go back', 'Bumalik'),
                message: T('The search for a replacement stops and your Director is told. You serve today.', 'Ititigil ang paghahanap ng kapalit at sasabihan ang Director. Ikaw ang magse-serve ngayon.'),
            }))) return;
            return availAction(el, T('Sending…', 'Ipinapadala…'), (i) => proxyAct(job, i, id), 'proxy-' + id);
        }
        if (/^proxy-(ask|accept|cant)$/.test(act)) {
            const id = el.getAttribute('data-id');
            const job = act.slice(6);
            const who = { key: el.getAttribute('data-key') || '', name: el.getAttribute('data-name') || '' };
            const name = niceName(who.name);
            const ask = job === 'accept' ? { title: T('Take this post?', 'Ikaw ang papalit?'), message: T('You will serve today.', 'Magse-serve ka ngayong araw.'), ok: T('Yes, I will serve', 'Oo, magse-serve ako') }
                : job === 'ask' ? { title: T(`Ask ${name} in chat?`, `Tanungin si ${name} sa chat?`), message: T('Your Director is told that you are looking.', 'Sasabihan ang Director na naghahanap ka.'), ok: T('Yes, ask', 'Oo, tanungin') }
                    : { title: T('Say that you can’t?', 'Sabihing hindi ka puwede?'), message: T(`${name} gets a message that you can’t.`, `Makakatanggap si ${name} ng mensahe na hindi ka puwede.`), ok: T('Yes, send', 'Oo, ipadala'), cancel: T('Go back', 'Bumalik') };
            const inChat = !!el.closest('#chat-request'); // before asking: the chat may be drawn again meanwhile
            if (!(await sure(ask))) return;
            return proxyThenChat(el, job, info, id, who, inChat);
        }
        if (act === 'av-why') return openReasons(Number(el.getAttribute('data-event')));
        if (act === 'can-serve') return availAction(el, T('Sending…', 'Ipinapadala…'), (i) => saveAnswer(i, Number(el.getAttribute('data-event')), 'Available', null), 'av-' + el.getAttribute('data-event'));
        if (act === 'away-remove') {
            if (!(await sure({ title: T('Remove these days?', 'Alisin ang mga araw na ito?'), ok: T('Remove', 'Alisin'), danger: true, message: T('Your leaders will see you as not answered again for those days.', 'Makikita ka ulit ng mga leader na walang sagot sa mga araw na iyon.') }))) return;
            return availAction(el, T('Removing…', 'Inaalis…'), (i) => removeAway(i, el.getAttribute('data-id')), 'away-box');
        }
        if (act === 'notify') {
            busy = true;
            el.disabled = true;
            el.textContent = T('Turning on…', 'Ina-on…');
            try {
                await turnOnNotifications(info);
            } catch (error) {
                console.warn(error);
                flash = { kind: 'danger', text: plain(error) };
            } finally {
                busy = false;
            }
            return again(info);
        }
    }
    main.addEventListener('click', onAct);
    /* web-1.28: "Refresh", the language and "Leave" of a computer stand outside the page. */
    ['pcbar', 'rail'].forEach((id) => { const el = document.getElementById(id); if (el) el.addEventListener('click', onAct); });

    /* Chat box: Enter sends on a computer (Shift+Enter = new line); the box grows with the text. */
    main.addEventListener('keydown', (e) => {
        const box = e.target;
        if (box.id !== 'chat-text') return;
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
            e.preventDefault();
            box.form.requestSubmit();
        }
    });
    main.addEventListener('input', (e) => {
        const box = e.target;
        if (box.id === 'chat-text') {
            box.style.height = 'auto';
            box.style.height = Math.min(box.scrollHeight, 140) + 'px';
        } else if (box.getAttribute('data-filter')) {
            const q = box.value.trim().toLowerCase();
            document.getElementById(box.getAttribute('data-filter')).querySelectorAll('li').forEach((li) => { li.hidden = !!q && !li.getAttribute('data-name').includes(q); });
        } else if (box.id === 'chat-search') {
            const q = box.value.trim().toLowerCase();
            main.querySelectorAll('#chat-people > li:not(#chat-none)').forEach((li) => {
                const a = li.querySelector('[data-name]');
                li.hidden = !!q && !(a && a.getAttribute('data-name').includes(q));
            });
            const none = main.querySelector('#chat-none');
            if (none) none.hidden = !!main.querySelector('#chat-people > li:not(#chat-none):not([hidden])');
        }
    });

    window.addEventListener('hashchange', () => {
        if (/code=/.test(location.hash || '')) return;
        const was = screen;
        show();
        /* web-1.22: a tab starts at its top (the browser itself would go to the part named #availability). */
        if (window.PhotoCrop.isPhotoCropOpen()) { window.PhotoCrop.photoCropBack(); window.PhotoCrop.photoCropBack(); }
        if (HV && (was === 'home' || was === 'profile' || screen === 'home' || screen === 'profile') && !/^#proxy=/.test(location.hash)) window.scrollTo(0, 0);
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || !load() || busy) return;
        if (screen === 'home' && !isMidway()) homeScreen(load());
        else if (screen === 'chats' && !(wide.matches && live.sideOff)) chatsScreen(load());
        else if (screen.startsWith('chat:') && live.chatId) {
            const last = main.querySelector('#chat-log .chat-msg:last-child');
            if (last && !last.classList.contains('is-mine')) markRead(live.chatId, myKey(load()));
        }
    });

    /* web-1.18: the window became wide or narrow (or a tablet was turned): draw the screen for it. */
    wide.addEventListener('change', () => {
        placeRail();
        if (!load() || busy || isMidway()) return;
        stopLive();
        show();
    });
    /* The dates typed in the fields show on the calendar. */
    main.addEventListener('change', (e) => {
        if (!wide.matches || !e.target.closest('form[data-form="away"]') || e.target.type !== 'date') return;
        cal.from = '';
        cal.month = (e.target.value || todayIso()).slice(0, 7);
        drawCal();
    });

    /* A tapped notification asks the open app to show a screen (sent by sw.js). */
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', (e) => {
            const hash = e.data && typeof e.data.open === 'string' ? e.data.open : null;
            if (hash === null) return;
            if (location.hash === hash || (!hash && !location.hash)) show();
            else location.hash = hash;
        });
    }

    /* A link like https://…/ushering-app/#code=ABCD1234 fills in the code. */
    const m = /code=([A-Za-z0-9-]+)/.exec(location.hash || '');
    if (m) {
        pendingCode = normalizeCode(m[1]).slice(0, 8);
        try { history.replaceState(null, '', location.pathname + location.search); } catch (_) { /* ignore */ }
    }
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        installPrompt = e;
        if (screen === 'home' && load() && !main.querySelector('.install-box') && !isMidway()) homeScreen(load());
    });
    window.addEventListener('appinstalled', () => {
        installPrompt = null;
        const box = main.querySelector('.install-box');
        if (box) box.remove();
    });

    /* A new sw.js takes over by itself (skipWaiting + claim); then reload once so every file is the new one. */
    let reloading = false;
    if ('serviceWorker' in navigator) {
        const hadController = !!navigator.serviceWorker.controller;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!hadController || reloading) return;
            reloading = true;
            reloadWhenIdle();
        });
        /* Never over something that is being typed, answered or sent: then as soon as that is done. */
        const reloadWhenIdle = () => {
            const chat = main.querySelector('#chat-text');
            if (busy || isMidway() || (replier && replier.busy()) || (chat && chat.value)) setTimeout(reloadWhenIdle, 3000);
            else location.reload();
        };
        serviceWorker().then((reg) => {
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
        }).catch((e) => console.warn(e));
    }
    versionNotice();
    show();

    window.UsherWeb = { version: APP_VERSION, show };
})();
