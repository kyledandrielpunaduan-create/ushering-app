/*
 * Ushering Ministry web app: for ushers whose phone is an iPhone (or any phone without the APK).
 * The usher joins once with the invite code from a leader, sees their duties, and can turn on
 * notifications (iPhone: iOS 16.4 or newer, opened from the Home Screen).
 * The leader's Android app writes assignments/{id}, events/{id} and invites/{code};
 * this app only reads its own duties and keeps ushers/{uid} (push token) up to date.
 */
(function () {
    'use strict';

    const APP_VERSION = 'web-1.0';
    const STORE = 'usher-web';
    const TOKEN_KEY = 'usher-web-token';
    const NET_MS = 15000;
    const ANDROID_APP_ID = '1:1029249194602:android:09f08bdf9fa6f58c980813';

    const cfg = window.USHER_WEB_CONFIG || {};
    const main = document.getElementById('main');
    let fb = null;
    let flash = null;
    let pendingCode = '';
    let busy = false;

    /* ---------------------------------------------------------------- helpers */

    function esc(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function load() {
        try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (_) { return null; }
    }
    function save(v) {
        try { v ? localStorage.setItem(STORE, JSON.stringify(v)) : localStorage.removeItem(STORE); } catch (_) { /* private mode */ }
    }
    function withTimeout(promise, ms, message) {
        let timer;
        return Promise.race([
            promise,
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message || 'No internet connection. Try again.')), ms); }),
        ]).finally(() => clearTimeout(timer));
    }
    function plain(error) {
        const code = error && error.code ? String(error.code) : '';
        if (code.includes('network') || code === 'unavailable') return 'No internet connection. Try again.';
        if (code.includes('permission-denied')) return 'You don’t have access to the schedule. Ask your leader for a new code.';
        return (error && error.message) || 'Something went wrong. Try again.';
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
        if (diff === 0) return 'Today';
        if (diff === 1) return 'Tomorrow';
        if (diff === -1) return 'Yesterday';
        if (diff > 1 && diff < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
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
        save({ uid: user.uid, memberId: v.memberId, name: v.memberName, joinedAt: Date.now() });
        try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* ignore */ }
        return v;
    }

    async function loadDuties(info) {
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
        await Promise.all([...new Set(duties.map((d) => d.eventId))].map(async (id) => {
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
        const { app, db } = ensureFirebase();
        const reg = await serviceWorker();
        await navigator.serviceWorker.ready;
        const token = await withTimeout(app.messaging().getToken({ vapidKey: cfg.vapidKey, serviceWorkerRegistration: reg }), 30000, 'Notifications could not be set up. Check the internet and try again.');
        if (!token) return null;
        let saved = null;
        try { saved = localStorage.getItem(TOKEN_KEY); } catch (_) { /* ignore */ }
        if (saved !== token || force) {
            await withTimeout(db.doc('ushers/' + info.uid).update({ pushToken: token, tokenAt: ts(), platform: 'web', appVersion: APP_VERSION }), NET_MS);
            try { localStorage.setItem(TOKEN_KEY, token); } catch (_) { /* ignore */ }
        }
        return token;
    }

    async function turnOnNotifications(info) {
        const answer = await Notification.requestPermission();
        if (answer !== 'granted') {
            flash = { kind: 'warn', text: 'Notifications are off. Your leader will send you a text message instead.' };
            return;
        }
        await savePushToken(info, true);
        flash = { kind: 'ok', text: 'Notifications are on. You’ll hear when you’re assigned.' };
    }

    function notifyBox() {
        if (isIos() && !isStandalone()) {
            return `<div class="notice notice-warn"><p><strong>No notifications in Safari.</strong> Add this app to your Home Screen and open it from there to get notifications.</p></div>`;
        }
        if (!pushSupported()) {
            return `<div class="notice notice-warn"><p>This phone can’t get notifications from the web app (iPhone needs iOS 16.4 or newer). Your leader will send you a text message when you’re assigned.</p></div>`;
        }
        if (!pushReady()) {
            return `<div class="notice notice-info"><p>Notifications will be ready soon. For now your leader will text you when you’re assigned.</p></div>`;
        }
        if (Notification.permission === 'denied') {
            return `<div class="notice notice-warn"><p>Notifications are blocked. To turn them on: open <strong>Settings › Notifications › Ushering</strong> and allow notifications.</p></div>`;
        }
        if (Notification.permission !== 'granted') {
            return `<div class="notice notice-warn"><p>Turn on notifications to hear when you’re assigned.</p>
                <button type="button" class="button button-block" data-act="notify">Turn on notifications</button></div>`;
        }
        return '';
    }

    /* ---------------------------------------------------------------- screens */

    function render(html) {
        main.innerHTML = html;
        const first = main.querySelector('[autofocus]');
        if (first && !isIos()) first.focus();
    }
    function flashHtml() {
        if (!flash) return '';
        const f = flash;
        flash = null;
        return `<p class="notice notice-${esc(f.kind)}" role="status">${esc(f.text)}</p>`;
    }

    function installScreen() {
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
        render(`
            <h1 class="title">Join as an usher</h1>
            <p>Enter the code your leader sent you. You only do this once on this phone.</p>
            ${flashHtml()}
            ${problem ? `<p class="notice notice-danger" role="alert">${esc(problem)}</p>` : ''}
            <form id="join-form" class="form" novalidate>
                <label for="code">Invite code</label>
                <input id="code" name="code" class="code-input" type="text" value="${esc(value ? showCode(value) : '')}" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="12" placeholder="ABCD-1234" enterkeyhint="go" autofocus${problem ? ' aria-invalid="true"' : ''}>
                <button type="submit" class="button button-block">Join</button>
            </form>
            <p class="help">Joining needs the internet. After that your duties also show offline.</p>`);
    }

    function dutyCard(a, events, today) {
        const ev = events.get(a.eventId);
        const cancelled = a.eventStatus === 'Cancelled' || (ev && ev.status === 'Cancelled');
        const team = ev && Array.isArray(ev.roster) ? ev.roster.filter((r) => r.memberId !== a.memberId) : [];
        const pill = cancelled ? '<span class="pill pill-danger">Cancelled</span>'
            : a.status === 'Served' ? '<span class="pill pill-ok">Served</span>'
                : a.status === 'Did Not Serve' ? '<span class="pill pill-danger">Did not serve</span>' : '';
        const when = [shortDate(a.date), timeText(a.start), a.venue].filter(Boolean).join(' · ');
        return `
            <li class="card duty${cancelled ? ' is-cancelled' : ''}${a.date === today ? ' is-today' : ''}">
                <p class="duty-date">${esc(dayText(a.date))}</p>
                <h3 class="duty-title">${esc(a.role)} ${pill}</h3>
                <p class="duty-when">${esc(a.eventType)} · ${esc(when)}</p>
                ${team.length ? `<p class="duty-team"><span>With:</span> ${team.map((t) => `${esc(String(t.name || '').split(',')[0])} <span class="duty-team-role">(${esc(t.role)})</span>`).join(', ')}</p>` : ''}
            </li>`;
    }

    async function homeScreen(info) {
        if (!main.querySelector('.duties')) render('<p class="loading">Loading your duties…</p>');
        let body;
        try {
            const { auth, ready } = ensureFirebase();
            await withTimeout(ready, NET_MS, 'The schedule could not be loaded. Check the internet connection.');
            const user = auth.currentUser;
            if (!user || user.uid !== info.uid) {
                save(null);
                flash = { kind: 'danger', text: 'This phone was signed out of the schedule. Ask your leader for a new code.' };
                return joinScreen();
            }
            savePushToken(info, false).catch((e) => console.warn(e));
            const { duties, events, fromCache } = await loadDuties(info);
            const today = todayIso();
            const key = (d) => d.date + (d.start || '');
            const upcoming = duties.filter((d) => d.date >= today).sort((a, b) => key(a).localeCompare(key(b)));
            const past = duties.filter((d) => d.date < today).sort((a, b) => key(b).localeCompare(key(a))).slice(0, 10);
            body = `
                ${fromCache ? '<p class="help offline">Offline: showing your duties from the last time you were online.</p>' : ''}
                <h2 class="section">Your duties</h2>
                ${upcoming.length ? `<ul class="duties">${upcoming.map((d) => dutyCard(d, events, today)).join('')}</ul>`
                    : '<p class="empty">You have no upcoming duties. You’ll be told when your leader assigns you.</p>'}
                ${past.length ? `<details class="past"><summary>Earlier duties</summary><ul class="duties">${past.map((d) => dutyCard(d, events, today)).join('')}</ul></details>` : ''}`;
        } catch (error) {
            console.warn(error);
            if (error && error.code === 'permission-denied' && await usherRemoved(info.uid)) {
                save(null);
                flash = { kind: 'danger', text: 'Your leader removed this phone from the schedule. Ask for a new code to join again.' };
                return joinScreen();
            }
            body = `<p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`;
        }
        const name = String(info.name || '').split(',').reverse().join(' ').trim();
        render(`
            <h1 class="title">Hi${name ? ', ' + esc(name) : ''}!</h1>
            ${flashHtml()}
            ${notifyBox()}
            ${body}
            <div class="foot">
                <button type="button" class="button-secondary button-block" data-act="refresh">Refresh</button>
                <button type="button" class="button-ghost button-block" data-act="leave">Leave the schedule</button>
            </div>`);
    }

    async function leave(info) {
        if (!window.confirm('This phone will stop showing your duties and getting notifications. You will need a new code from your leader to join again.')) return;
        try {
            const { auth, db } = ensureFirebase();
            if (auth.currentUser) {
                try { await withTimeout(db.doc('ushers/' + auth.currentUser.uid).delete(), 10000); } catch (e) { console.warn(e); }
                await auth.signOut();
            }
        } catch (e) {
            console.warn(e);
        }
        save(null);
        try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* ignore */ }
        flash = { kind: 'ok', text: 'You left the schedule on this phone.' };
        joinScreen();
    }

    function show() {
        const info = load();
        if (info) return homeScreen(info);
        if (isIos() && !isStandalone() && !sessionStorage.getItem('usher-skip-install')) return installScreen();
        return joinScreen();
    }

    /* ---------------------------------------------------------------- events */

    main.addEventListener('submit', async (e) => {
        if (e.target.id !== 'join-form') return;
        e.preventDefault();
        if (busy) return;
        const input = e.target.querySelector('#code');
        const code = normalizeCode(input.value);
        if (code.length !== 8) return joinScreen('Enter the 8-letter code from your leader.', code);
        const button = e.target.querySelector('button');
        busy = true;
        button.disabled = true;
        button.textContent = 'Joining…';
        try {
            await joinWithCode(code);
            pendingCode = '';
            flash = { kind: 'ok', text: 'Welcome! Your duties will show here.' };
            await homeScreen(load());
        } catch (error) {
            console.warn(error);
            joinScreen(plain(error), code);
        } finally {
            busy = false;
        }
    });

    main.addEventListener('click', async (e) => {
        const el = e.target.closest('[data-act]');
        if (!el || busy) return;
        const act = el.getAttribute('data-act');
        const info = load();
        if (act === 'skip-install') {
            try { sessionStorage.setItem('usher-skip-install', '1'); } catch (_) { /* ignore */ }
            return joinScreen();
        }
        if (act === 'copy') {
            try { await navigator.clipboard.writeText(showCode(pendingCode)); el.textContent = 'Copied'; } catch (_) { el.textContent = showCode(pendingCode); }
            return;
        }
        if (!info) return show();
        if (act === 'refresh') {
            el.disabled = true;
            el.textContent = 'Refreshing…';
            return homeScreen(info);
        }
        if (act === 'leave') return leave(info);
        if (act === 'notify') {
            busy = true;
            el.disabled = true;
            el.textContent = 'Turning on…';
            try {
                await turnOnNotifications(info);
            } catch (error) {
                console.warn(error);
                flash = { kind: 'danger', text: plain(error) };
            } finally {
                busy = false;
            }
            return homeScreen(info);
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && load() && !busy) homeScreen(load());
    });

    /* A link like https://…/ushering-app/#code=ABCD1234 fills in the code. */
    const m = /code=([A-Za-z0-9-]+)/.exec(location.hash || '');
    if (m) {
        pendingCode = normalizeCode(m[1]).slice(0, 8);
        try { history.replaceState(null, '', location.pathname + location.search); } catch (_) { /* ignore */ }
    }
    if ('serviceWorker' in navigator) serviceWorker().catch((e) => console.warn(e));
    show();

    window.UsherWeb = { version: APP_VERSION, show };
})();
