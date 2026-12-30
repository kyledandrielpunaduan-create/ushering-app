/*
 * 1.4 Online: the leader's phone publishes the schedule to Firebase, and ushers get a push
 * notification on their own phone when they are assigned.
 *
 * - The leader's phone stays the place where all data lives (SQLite). After every save it
 *   publishes upcoming events and assignments to Cloud Firestore (events/, assignments/).
 * - Ushers join with a one-time invite code (invites/{code}); their phone signs in to Firebase
 *   anonymously and links itself to the member (ushers/{uid}). They only see their own duties.
 * - Push messages are sent from the leader's phone (FCM HTTP v1, Java side) with a key that
 *   may only send messages. New duty, removed duty and cancelled event are announced.
 *
 * The Firebase JS SDK (compat build in vendor/) loads only when online features are used.
 */
(function () {
    'use strict';

    const { esc, field, Session, route, redirect, layout, setFlash, takeFlash } = window.App;
    const icon = (name) => window.App.icon(name);
    /* 1.7: member availability and the notification relay live in online-avail.js. */
    const AV = () => window.App.OnlineAvail || null;
    const PX = () => window.App.OnlineProxy;
    /* 1.11: usher screens in Taglish or English (usher-lang.js). */
    const T = (en, tl) => (window.App.UsherLang ? window.App.UsherLang.t(en, tl) : en);
    const relLabel = (iso) => {
        const en = fmt(iso, 'relative') || fmt(iso, 'short');
        return window.App.UsherLang ? window.App.UsherLang.relative(iso, en) : en;
    };
    if (typeof window.App.addIcons === 'function') {
        window.App.addIcons({
            settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
        });
    }

    const PACKAGE = 'com.usheringministry.mobile';
    const KEYS = {
        config: 'ushering-online-config',
        enabled: 'ushering-online-enabled',
        mode: 'ushering-online-mode',
        usher: 'ushering-online-usher',
        home: 'ushering-online-home',
        link: 'ushering-online-download-link',
        lastSync: 'ushering-online-last-sync',
        emulator: 'ushering-online-emulator',
        webLink: 'ushering-online-web-link',
        smsWeb: 'ushering-online-sms-web',
    };
    const SYNC_DELAY_MS = 20000;
    /* 1.17.1: the shared schedule and board follow within seconds; notifications still wait SYNC_DELAY_MS,
     * so a leader who is still trying out names doesn't notify people who are replaced right after. */
    const BOARD_DELAY_MS = 3000;
    const WINDOW_DAYS = 60;
    const NET_TIMEOUT_MS = 20000;
    const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const MAX_SEND_TRIES = 5;

    /* ------------------------------------------------------------ storage */

    function getItem(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }
    function setItem(key, value) {
        try {
            if (value === null || value === undefined) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
        } catch (_) { /* private mode */ }
    }
    function getJson(key, fallback) {
        try {
            const raw = getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) {
            return fallback;
        }
    }
    const setJson = (key, value) => setItem(key, value === null ? null : JSON.stringify(value));

    /* ------------------------------------------------------------- config */

    /** Firebase settings: built into the app (online-config.js) or pasted by the leader. */
    function config() {
        const baked = window.USHERING_FIREBASE_CONFIG;
        if (baked && baked.apiKey && baked.projectId) return baked;
        const saved = getJson(KEYS.config, null);
        return saved && saved.apiKey && saved.projectId ? saved : null;
    }
    const configBuiltIn = () => !!(window.USHERING_FIREBASE_CONFIG && window.USHERING_FIREBASE_CONFIG.apiKey);

    /** The values the app needs from google-services.json (Firebase console download). */
    function parseGoogleServices(text) {
        let json;
        try {
            json = JSON.parse(text);
        } catch (_) {
            throw new Error('That is not the google-services.json file.');
        }
        if (json && json.type === 'service_account') {
            throw new Error('That is the push key. Import it under “Push key” below instead.');
        }
        const info = json && json.project_info;
        const clients = json && Array.isArray(json.client) ? json.client : [];
        if (!info || !clients.length) throw new Error('That is not the google-services.json file.');
        const client = clients.find((c) => c && c.client_info && c.client_info.android_client_info
            && c.client_info.android_client_info.package_name === PACKAGE) || null;
        if (!client) throw new Error(`That file has no Android app with the package name ${PACKAGE}. Add it in the Firebase console first.`);
        const key = Array.isArray(client.api_key) && client.api_key[0] ? client.api_key[0].current_key : '';
        const cfg = {
            apiKey: key,
            appId: client.client_info.mobilesdk_app_id,
            projectId: info.project_id,
            messagingSenderId: String(info.project_number || ''),
            authDomain: info.project_id + '.firebaseapp.com',
            storageBucket: info.storage_bucket || '',
        };
        if (!cfg.apiKey || !cfg.appId || !cfg.projectId || !cfg.messagingSenderId) throw new Error('That google-services.json is missing some values.');
        return cfg;
    }

    /* ---------------------------------------------------- native bridge */

    function bridgeWith(name) {
        const b = window.AndroidBridge;
        return b && typeof b[name] === 'function' ? b : null;
    }

    const waiting = new Map();
    let nextId = 1;

    /** Calls an async bridge method whose answer comes back through App.nativeResult. */
    function nativeCall(method, args, timeoutMs) {
        const b = bridgeWith(method);
        if (!b) return Promise.resolve(null);
        const id = 'online-' + (nextId++);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                waiting.delete(id);
                resolve({ ok: false, error: 'No answer from the phone.' });
            }, timeoutMs || 60000);
            waiting.set(id, (value) => {
                clearTimeout(timer);
                resolve(value);
            });
            try {
                b[method](id, ...args);
            } catch (error) {
                console.error(error);
                clearTimeout(timer);
                waiting.delete(id);
                resolve({ ok: false, error: String(error && error.message || error) });
            }
        });
    }

    function nativeResult(id, json) {
        const done = waiting.get(String(id));
        if (!done) return;
        waiting.delete(String(id));
        let value = null;
        try { value = typeof json === 'string' ? JSON.parse(json) : json; } catch (_) { value = { ok: false, error: 'Bad answer' }; }
        done(value);
    }

    function pushSenderStatus() {
        const b = bridgeWith('pushSenderStatus');
        if (!b) return { configured: false, unsupported: true };
        try { return JSON.parse(b.pushSenderStatus()); } catch (_) { return { configured: false }; }
    }

    /* ---------------------------------------------------------- firebase */

    const fb = { app: null, auth: null, db: null, loading: null, error: null };

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[data-src="${src}"]`);
            if (existing && existing.dataset.loaded) return resolve();
            const s = document.createElement('script');
            s.src = src;
            s.async = false; // fetched together, run in the order they were asked for
            s.dataset.src = src;
            s.onload = () => { s.dataset.loaded = '1'; resolve(); };
            s.onerror = () => reject(new Error('A part of the app could not be loaded (' + src + ').'));
            document.head.appendChild(s);
        });
    }

    /** Loads the Firebase SDK and connects; resolves to fb or throws. */
    function ensureFirebase() {
        if (fb.app) return Promise.resolve(fb);
        if (fb.loading) return fb.loading;
        const cfg = config();
        if (!cfg) return Promise.reject(new Error('The online settings are not set up yet.'));
        fb.loading = (async () => {
            const has = window.firebase && window.firebase.initializeApp ? window.firebase : {};
            await Promise.all([['initializeApp', 'app'], ['auth', 'auth'], ['firestore', 'firestore']].filter(([k]) => !has[k]).map(([, part]) => loadScript(`vendor/firebase-${part}-compat.js`)));
            const app = window.firebase.apps.find((a) => a.name === 'leader') || window.firebase.initializeApp(cfg, 'leader');
            const auth = app.auth();
            const db = app.firestore();
            if (getItem(KEYS.emulator) === '1') {
                auth.useEmulator('http://127.0.0.1:9099', { disableWarnings: true });
                db.useEmulator('127.0.0.1', 8080);
            }
            try {
                await db.enablePersistence({ synchronizeTabs: false });
            } catch (error) {
                /* Another tab, or no IndexedDB: keep working without the offline cache. */
                console.warn('Firestore offline cache is off:', error && error.code);
            }
            await new Promise((resolve) => {
                const stop = auth.onAuthStateChanged(() => { stop(); resolve(); });
            });
            fb.app = app;
            fb.auth = auth;
            fb.db = db;
            setTimeout(() => document.dispatchEvent(new CustomEvent('ushering-online-ready')), 0);
            /* 1.51: a password changed on another device ends the sign-in here (one-password.js). */
            auth.onAuthStateChanged((user) => { if (window.App.OnePassword) window.App.OnePassword.accountChanged(user); });
            return fb;
        })();
        fb.loading.catch((error) => {
            fb.loading = null;
            fb.error = error;
        });
        return fb.loading;
    }

    /** 1.53: the Realtime Database, only for the online dot (presence-core.js). Loaded when it is first needed. */
    async function realtime() {
        await ensureFirebase();
        if (!window.firebase.database) await loadScript('vendor/firebase-database-compat.js');
        const cfg = config();
        /* 1.59: the page's own rules (CSP) don't allow the old way in with script tags, which the library would stay on after one failed WebSocket. */
        const rt = fb.app.database(cfg.databaseURL || `https://${cfg.projectId}-default-rtdb.asia-southeast1.firebasedatabase.app`);
        if (!fb.rt) rt.INTERNAL.forceWebSockets();
        if (getItem(KEYS.emulator) === '1' && !fb.rt) rt.useEmulator('127.0.0.1', 9000);
        fb.rt = rt;
        return rt;
    }

    const serverTime = () => window.firebase.firestore.FieldValue.serverTimestamp();
    const currentUser = () => (fb.auth ? fb.auth.currentUser : null);
    /* 1.56: a member's sign-in: with only the invite code, or also with a username (account-core.js). Never a leader. */
    const memberUser = (user) => window.AccountCore.isMember(user);

    function withTimeout(promise, ms, message) {
        let timer;
        return Promise.race([
            promise,
            new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(message || 'No internet connection. Try again when you are online.'), { code: 'timeout' })), ms); }),
        ]).finally(() => clearTimeout(timer));
    }

    /** Plain words for Firebase errors. */
    function plain(error) {
        const code = error && error.code ? String(error.code) : '';
        const map = {
            'auth/invalid-email': 'That e-mail address is not valid.',
            'auth/missing-password': 'Enter the password.',
            'auth/weak-password': 'Choose a password with at least 6 characters.',
            'auth/email-already-in-use': 'There is already an account with that e-mail. Sign in instead.',
            'auth/invalid-credential': 'That e-mail and password don’t match.',
            'auth/invalid-login-credentials': 'That e-mail and password don’t match.',
            'auth/wrong-password': 'That e-mail and password don’t match.',
            'auth/user-not-found': 'There is no account with that e-mail. Create one first.',
            'auth/too-many-requests': 'Too many tries. Wait a few minutes and try again.',
            'auth/network-request-failed': 'No internet connection. Try again when you are online.',
            'auth/operation-not-allowed': 'This sign-in method is turned off in the Firebase console (Authentication → Sign-in method).',
            'auth/admin-restricted-operation': 'Anonymous sign-in is turned off in the Firebase console (Authentication → Sign-in method).',
            'permission-denied': 'Firebase refused this. Check that the security rules from the setup guide are published.',
            'unavailable': 'No internet connection. Try again when you are online.',
            timeout: 'No internet connection. Try again when you are online.',
        };
        if (map[code]) return map[code];
        if (/api[- ]key/i.test(String(error && error.message))) return 'Firebase did not accept the app’s settings (API key). Check google-services.json.';
        return (error && error.message) || 'Something went wrong. Try again.';
    }

    /** 1.42: the same problem in the member's own language; a leader keeps the English words above. */
    const PROBLEM_TL = [
        [/^No internet connection/, 'Walang internet. Subukan ulit kapag may internet na.'],
        [/^That code was already used/, 'Nagamit na ang code na iyan. Humingi ng bagong code sa leader mo.'],
        [/^That code is not right/, 'Mali ang code. I-check ito, o humingi ng bagong code sa leader mo.'],
        [/^Too many tries/, 'Masyadong maraming subok. Maghintay ng ilang minuto at subukan ulit.'],
        [/^(Firebase|Anonymous sign-in|This sign-in method)/, 'Hindi tinanggap ng online schedule ang phone na ito. Sabihin sa leader mo.'],
        [/^Something went wrong/, 'May naging problema. Subukan ulit.'],
    ];
    function memberWords(text) {
        const found = PROBLEM_TL.find(([re]) => re.test(text));
        return found ? T(text, found[1]) : text;
    }

    /* ------------------------------------------------------------- dates */

    function fmt(value, style) {
        if (typeof window.App.formatDate === 'function') return window.App.formatDate(value, style);
        return String(value || '');
    }
    const todayIso = () => (window.DB && typeof DB.today === 'function' ? DB.today() : new Date().toISOString().slice(0, 10));
    function addDays(iso, days) {
        const d = new Date(iso + 'T12:00:00');
        d.setDate(d.getDate() + days);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function whenText(a) {
        return [fmt(a.date, 'short'), a.start ? fmt(a.start, 'time') : '', a.venue].filter(Boolean).join(' · ');
    }
    function agoText(ms) {
        if (!ms) return 'never';
        const s = Math.round((Date.now() - ms) / 1000);
        if (s < 60) return 'just now';
        if (s < 3600) return Math.round(s / 60) + ' min ago';
        if (s < 86400) return Math.round(s / 3600) + ' h ago';
        return new Date(ms).toLocaleDateString();
    }

    /* ============================================================ LEADER */

    const leader = {
        role: null,            // 'owner' | 'admin' | 'unclaimed' | 'other' | null (unknown)
        roleFor: null,         // uid the role was read for
        sync: { running: false, again: false, timer: 0, last: 0, error: '', summary: null },
    };

    const onlineEnabled = () => getItem(KEYS.enabled) === '1';
    const scopeKey = (name) => `ushering-online-${name}:${(config() || {}).projectId || 'none'}`;

    async function readRole() {
        const user = currentUser();
        if (!user || memberUser(user)) {
            leader.role = null;
            leader.roleFor = null;
            return null;
        }
        if (leader.roleFor === user.uid && leader.role && leader.role !== 'unknown') return leader.role;
        const db = fb.db;
        try {
            /* 1.59: once there is a main leader, only leaders may read who it is. Refused = this account is not the main leader. */
            const owner = await withTimeout(db.doc('config/owner').get(), NET_TIMEOUT_MS)
                .catch((error) => { if (error && error.code === 'permission-denied') return { exists: true, data: () => ({}) }; throw error; });
            if (!owner.exists) leader.role = 'unclaimed';
            else if (owner.data().uid === user.uid) leader.role = 'owner';
            else {
                const admin = await withTimeout(db.doc('admins/' + user.uid).get(), NET_TIMEOUT_MS);
                leader.role = admin.exists ? 'admin' : 'other';
            }
            leader.roleFor = user.uid;
        } catch (error) {
            console.warn(error);
            leader.role = 'unknown';
            leader.roleFor = user.uid;
            throw error;
        }
        return leader.role;
    }

    const isLeaderRole = () => leader.role === 'owner' || leader.role === 'admin';

    /* --- what is published --- */

    function fnv(text) {
        let h = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h.toString(16);
    }

    /** Events and assignments from WINDOW_DAYS ago onwards, as Firestore documents. */
    function buildSnapshot() {
        const since = addDays(todayIso(), -WINDOW_DAYS);
        const events = DB.all(`SELECT id, event_type, event_date, start_time, end_time, venue, status
                               FROM events WHERE event_date >= :since`, { since });
        const rows = DB.all(`
            SELECT a.id, a.event_id, a.event_role_id, a.member_id, a.assignment_type, a.status,
                   r.role_name, r.category, er.pair_group, er.display_order, m.full_name,
                   e.event_type, e.event_date, e.start_time, e.end_time, e.venue, e.status AS event_status
            FROM assignments a
            JOIN events e ON e.id = a.event_id
            JOIN event_roles er ON er.id = a.event_role_id
            JOIN roles r ON r.id = er.role_id
            JOIN members m ON m.id = a.member_id
            WHERE e.event_date >= :since
            ORDER BY e.event_date, er.display_order, a.id`, { since });
        const docs = new Map();
        const rosters = new Map();
        for (const r of rows) {
            if (r.status === 'Assigned' || r.status === 'Served') {
                if (!rosters.has(r.event_id)) rosters.set(r.event_id, []);
                rosters.get(r.event_id).push({ memberId: r.member_id, name: r.full_name, role: r.role_name });
            }
            docs.set('assignments/' + r.id, {
                eventId: r.event_id,
                eventRoleId: r.event_role_id,
                memberId: r.member_id,
                memberName: r.full_name,
                role: r.role_name,
                category: r.category,
                pairGroup: r.pair_group || null,
                order: r.display_order || 0,
                type: r.assignment_type,
                status: r.status,
                eventType: r.event_type,
                date: r.event_date,
                start: r.start_time || null,
                end: r.end_time || null,
                venue: r.venue || '',
                eventStatus: r.event_status,
            });
        }
        /* 1.17.1: how many people each post needs, so the board can show the open places. */
        const slots = new Map();
        for (const r of DB.all(`SELECT er.event_id, er.required_count, r.role_name FROM event_roles er
            JOIN roles r ON r.id = er.role_id JOIN events e ON e.id = er.event_id
            WHERE e.event_date >= :since ORDER BY er.event_id, er.display_order, er.id`, { since })) {
            if (!slots.has(r.event_id)) slots.set(r.event_id, []);
            slots.get(r.event_id).push({ role: r.role_name, need: Math.max(0, Number(r.required_count) || 0) });
        }
        for (const e of events) {
            docs.set('events/' + e.id, {
                type: e.event_type,
                date: e.event_date,
                start: e.start_time || null,
                end: e.end_time || null,
                venue: e.venue || '',
                status: e.status,
                roster: rosters.get(e.id) || [],
                slots: slots.get(e.id) || [],
            });
        }
        if (AV()) AV().addDocs(docs, since);
        /* 1.17: the live board of the next 4 weeks (online-board.js). */
        if (window.App.OnlineBoard) window.App.OnlineBoard.addDocs(docs);
        /* 1.53: each member's own numbers and past services (serving.js). */
        window.App.Serving.addDocs(docs);
        return docs;
    }

    /* --- sync --- */

    /** 1.46: false on a new phone until the shared schedule is in: its starting data never goes to the ushers. */
    async function scheduleHere() {
        if (DB.sync.isStartingCopy() && !dataShared()) {
            await dataReady();
            return dataShared() && !DB.sync.isEmptyCopy();
        }
        return !DB.sync.isEmptyCopy();
    }

    function scheduleSync(delay) {
        if (!window.App.isOpen() || !onlineEnabled() || !config()) return;
        clearTimeout(leader.sync.timer);
        clearTimeout(leader.sync.boardTimer);
        const run = async (opts) => {
            try {
                if (await scheduleHere()) await syncNow(opts);
            } catch (e) {
                console.warn(e);
            }
        };
        if (delay === undefined) leader.sync.boardTimer = setTimeout(() => run({ quiet: true }), BOARD_DELAY_MS);
        leader.sync.timer = setTimeout(() => run(), delay === undefined ? SYNC_DELAY_MS : delay);
    }

    function afterSave() {
        if (getItem(KEYS.mode) === 'usher') return;
        if (Session.user) {
            schedulePush();
            scheduleSync();
        }
    }

    /**
     * Publishes what changed since the last sync and sends the push messages.
     * → { written, deleted, sent, failed, waiting, error }
     */
    async function syncNow(opts) {
        /* quiet: only publishes; the full sync that sends the notifications is still scheduled. */
        const quiet = !!(opts && opts.quiet);
        if (leader.sync.running) {
            if (quiet) leader.sync.againQuiet = true;
            else leader.sync.again = true;
            return leader.sync.summary;
        }
        clearTimeout(leader.sync.boardTimer);
        if (!quiet) clearTimeout(leader.sync.timer);
        leader.sync.againQuiet = false;
        leader.sync.running = true;
        leader.sync.again = false;
        const summary = { written: 0, deleted: 0, sent: 0, failed: 0, noDevice: 0, error: '' };
        try {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Object.assign(new Error('offline'), { code: 'unavailable' });
            await ensureFirebase();
            const user = currentUser();
            if (!user || memberUser(user)) throw new Error('Sign in to the online account first.');
            await readRole();
            if (!isLeaderRole()) throw new Error('This online account is not the ministry’s leader account.');
            if (!(await scheduleHere())) throw new Error('Wait until the schedule is on this computer.');

            const docs = buildSnapshot();
            const publishedKey = scopeKey('published');
            const published = getJson(publishedKey, {});
            const writes = [];
            const next = {};
            for (const [path, data] of docs) {
                const hash = fnv(JSON.stringify(data));
                next[path] = hash;
                if (published[path] !== hash) writes.push(['set', path, data]);
            }
            for (const path of Object.keys(published)) {
                if (!docs.has(path)) writes.push(['delete', path]);
            }
            let extra = null;
            if (AV()) {
                try { extra = await AV().beforePublish(writes); } catch (error) { console.warn(error); }
            }
            /* 1.17: the live board goes in its own batches, so rules from before 1.17 (no board/)
               can't stop the schedule itself from being published; it is tried again next time.
               1.53: the same for serving/ (rules 1.54). */
            const LATER = ['board/', 'serving/'];
            const commitAll = async (list) => {
                for (let i = 0; i < list.length; i += 400) {
                    const batch = fb.db.batch();
                    for (const [kind, path, data] of list.slice(i, i + 400)) {
                        const ref = fb.db.doc(path);
                        if (kind === 'set') batch.set(ref, Object.assign({}, data, { updatedAt: serverTime() }));
                        else batch.delete(ref);
                    }
                    await withTimeout(batch.commit(), 60000);
                }
            };
            await commitAll(writes.filter((w) => !LATER.some((place) => w[1].startsWith(place))));
            for (const place of LATER) {
                const placeWrites = writes.filter((w) => w[1].startsWith(place));
                if (!placeWrites.length) continue;
                try {
                    await commitAll(placeWrites);
                } catch (error) {
                    console.warn(error);
                    for (const [kind, path] of placeWrites) {
                        if (kind === 'set') delete next[path];
                        else next[path] = published[path];
                    }
                }
            }
            summary.written = writes.filter((w) => w[0] === 'set').length;
            summary.deleted = writes.length - summary.written;
            setJson(publishedKey, next);
            if (AV()) {
                try { await AV().afterPublish(extra); } catch (error) { console.warn(error); }
            }
            /* 1.17.1: members' photos for the line-up; best effort (rules before 1.17.1 refuse it). */
            if (window.App.OnlineBoard && window.App.OnlineBoard.publishFaces) {
                try { await window.App.OnlineBoard.publishFaces(); } catch (error) { console.warn(error); }
                try { await window.App.OnlineBoard.publishPhotos(); } catch (error) { console.warn(error); }
            }
            /* 1.53: the pictures and bios of members who were deleted. */
            try { await window.App.Profiles.clean(); } catch (error) { console.warn(error); }

            if (!quiet) Object.assign(summary, await sendNotifications(docs));
            leader.sync.last = Date.now();
            setItem(KEYS.lastSync, String(leader.sync.last));
            leader.sync.error = '';
        } catch (error) {
            console.warn(error);
            summary.error = plain(error);
            leader.sync.error = summary.error;
        } finally {
            leader.sync.running = false;
            leader.sync.summary = summary;
            if (leader.sync.again) scheduleSync(2000);
            else if (leader.sync.againQuiet) {
                clearTimeout(leader.sync.boardTimer);
                leader.sync.boardTimer = setTimeout(() => { syncNow({ quiet: true }).catch((e) => console.warn(e)); }, 1000);
            }
        }
        return summary;
    }

    /* --- notifications --- */

    /** The announcements to make: new duties, removed duties, cancelled events. */
    function computeNotices(docs, state) {
        const today = todayIso();
        const current = new Map();
        const events = new Map();
        for (const [path, d] of docs) {
            if (path.startsWith('events/')) events.set(Number(path.slice(7)), d);
        }
        for (const [path, d] of docs) {
            if (!path.startsWith('assignments/')) continue;
            if (d.status !== 'Assigned' || d.date < today) continue;
            if (d.eventStatus === 'Cancelled' || d.eventStatus === 'Completed') continue;
            current.set(`${d.eventId}:${d.memberId}:${d.eventRoleId}`, d);
        }
        const notices = [];
        for (const [key, d] of current) {
            if (!state.keys[key]) notices.push({ kind: 'new', key, memberId: d.memberId, d });
        }
        for (const [key, info] of Object.entries(state.keys)) {
            if (current.has(key)) continue;
            if (info.date < today) {
                notices.push({ kind: 'forget', key });
                continue;
            }
            const event = events.get(info.eventId);
            if (event && event.status === 'Completed') {
                notices.push({ kind: 'forget', key });
                continue;
            }
            notices.push({ kind: event && event.status === 'Cancelled' ? 'cancelled' : 'removed', key, memberId: info.memberId, d: info });
        }
        return { notices, current };
    }

    /** One message per usher, combining their notices. */
    function messageFor(list) {
        const added = list.filter((n) => n.kind === 'new');
        const removed = list.filter((n) => n.kind === 'removed');
        const cancelled = list.filter((n) => n.kind === 'cancelled');
        const lines = [];
        let title;
        if (added.length === 1 && !removed.length && !cancelled.length) {
            const d = added[0].d;
            title = `You’re assigned: ${d.eventType}`;
            lines.push(`${whenText(d)}`, `Post: ${d.role}`);
        } else if (added.length > 1 && !removed.length && !cancelled.length) {
            title = `You have ${added.length} new assignments`;
            for (const n of added) lines.push(`${fmt(n.d.date, 'short')}: ${n.d.role} (${n.d.eventType})`);
        } else if (!added.length && cancelled.length && !removed.length) {
            title = 'Service cancelled';
            for (const n of cancelled) lines.push(`${n.d.eventType} on ${fmt(n.d.date, 'short')} was cancelled.`);
        } else if (!added.length && removed.length && !cancelled.length) {
            title = 'Schedule change';
            for (const n of removed) lines.push(`You are no longer assigned to ${n.d.role} on ${fmt(n.d.date, 'short')}.`);
        } else {
            title = 'Your schedule changed';
            for (const n of added) lines.push(`New: ${n.d.role}, ${fmt(n.d.date, 'short')} (${n.d.eventType})`);
            for (const n of removed) lines.push(`Removed: ${n.d.role}, ${fmt(n.d.date, 'short')}`);
            for (const n of cancelled) lines.push(`Cancelled: ${n.d.eventType}, ${fmt(n.d.date, 'short')}`);
        }
        return { title, body: lines.join('\n') };
    }

    function keyInfo(d) {
        return { memberId: d.memberId, eventId: d.eventId, date: d.date, role: d.role, eventType: d.eventType };
    }

    /**
     * Texts the web app (iPhone) ushers who can't get notifications, from this computer's SIM.
     * Only the phone that holds the push key gets here, so each change is texted once.
     */
    async function sendTexts(queue, out) {
        out.sms = out.sms || 0;
        out.smsFailed = out.smsFailed || 0;
        if (!queue.length || getItem(KEYS.smsWeb) !== 'on' || typeof window.App.sendSms !== 'function') return;
        for (const { memberId, list } of queue) {
            const phone = DB.value('SELECT phone FROM members WHERE id = :id', { id: memberId });
            if (!String(phone || '').trim()) { out.noDevice += 1; continue; }
            const { title, body } = messageFor(list);
            const text = `Ushering Ministry: ${title}. ${body.replace(/\n/g, '. ')}`.slice(0, 300);
            try {
                const result = await window.App.sendSms(String(phone).trim(), text);
                if (result && result.status === 'sent') out.sms += 1; else out.smsFailed += 1;
            } catch (error) {
                console.warn(error);
                out.smsFailed += 1;
            }
        }
    }

    /* ------------------------------------------------- 1.56: the relay sends */

    const RELAY_READY = 'ushering-relay-duty';
    /** Does the relay (Cloudflare) send assignment notices? Known once per address: a relay doesn't become older again. */
    async function relaySends() {
        if (!AV()) return false;
        const url = await AV().relayUrlFresh();
        if (!url) return false;
        if (getItem(RELAY_READY) === url) return true;
        try {
            const info = await (await withTimeout(fetch(url + '/'), 10000)).json();
            if (!info || info.relay !== 'ushering-ministry' || !(parseFloat(info.version) >= 1.56)) return false;
            setItem(RELAY_READY, url);
            return true;
        } catch (error) {
            console.warn(error);
            return false;
        }
    }
    const relaySendsKnown = () => !!(AV() && AV().relayUrl() && getItem(RELAY_READY) === AV().relayUrl());

    /** Sends messages: [{ ref, uid, token, web, collapse, data }] → { ok, results: [{ ref, ok, unregistered }], error } */
    async function deliver(messages, byRelay) {
        if (!byRelay) return nativeCall('sendPush', [JSON.stringify(messages)], 120000);
        const told = new Map(); /* one account can be on several phones: one that got it is enough */
        let error = '';
        for (let i = 0; i < messages.length; i += 50) {
            const items = messages.slice(i, i + 50).map((m) => ({ ref: m.ref, uid: m.uid, title: m.data.title, body: m.data.body, tag: m.data.tag }));
            const answer = await AV().callRelay('duty', 'duty', { items });
            if (!answer.ok) error = String(answer.error || 'error');
            for (const x of answer.results || []) {
                const had = told.get(x.ref);
                told.set(x.ref, { ref: x.ref, ok: !!(x.ok || (had && had.ok)), unregistered: !!x.unregistered && (!had || had.unregistered) });
            }
        }
        /* The key is not needed on this computer any more, so it doesn't stay. */
        if (!error && told.size && pushSenderStatus().configured) bridgeWith('clearPushSender').clearPushSender();
        return { ok: !error, results: Array.from(told.values()), error };
    }

    /**
     * Works out and sends the push messages. What was announced is shared by
     * the leaders' phones in config/notified, and each change is claimed in a
     * transaction before it is sent, so two phones never send the same news.
     * 1.56: the relay sends them (it holds the push key), so any leader's phone or computer can. Only while the relay is
     * still an older one, a phone with the push key sends them itself, and the others leave it to that phone.
     */
    async function sendNotifications(docs) {
        const out = { sent: 0, failed: 0, noDevice: 0, noKey: false, waiting: 0 };
        const byRelay = await relaySends();
        if (!byRelay && !pushSenderStatus().configured) {
            out.noKey = true;
            return out;
        }
        const ref = fb.db.doc('config/notified');
        const localKey = scopeKey('notified');
        let plan = null;
        await withTimeout(fb.db.runTransaction(async (t) => {
            plan = null;
            const snap = await t.get(ref);
            let state = snap.exists ? snap.data() : null;
            if (!state || !state.baseline) {
                /* First time: what is already assigned was not news to anyone (or what this computer announced in 1.4). */
                const local = getJson(localKey, null);
                if (local && local.baseline) {
                    state = { keys: local.keys || {}, tries: local.tries || {}, baseline: local.baseline };
                } else {
                    const fresh = { keys: {}, tries: {}, baseline: Date.now() };
                    for (const [key, d] of computeNotices(docs, { keys: {} }).current) fresh.keys[key] = keyInfo(d);
                    t.set(ref, fresh);
                    return;
                }
            }
            state.keys = state.keys || {};
            state.tries = state.tries || {};
            const { notices } = computeNotices(docs, state);
            let changed = false;
            for (const n of notices.filter((x) => x.kind === 'forget')) {
                delete state.keys[n.key];
                delete state.tries[n.key];
                changed = true;
            }
            const real = notices.filter((n) => n.kind !== 'forget');
            for (const n of real) {
                n.prev = state.keys[n.key] || null;
                if (n.kind === 'new') state.keys[n.key] = keyInfo(n.d);
                else delete state.keys[n.key];
                changed = true;
            }
            if (changed || !snap.exists) t.set(ref, state);
            plan = { real, tries: Object.assign({}, state.tries) };
        }), NET_TIMEOUT_MS);
        if (!plan || !plan.real.length) return out;

        const byMember = new Map();
        for (const n of plan.real) {
            if (!byMember.has(n.memberId)) byMember.set(n.memberId, []);
            byMember.get(n.memberId).push(n);
        }
        const devices = await withTimeout(fb.db.collection('ushers').get({ source: 'server' }), NET_TIMEOUT_MS);
        const tokens = new Map();
        const webOnly = new Map();
        devices.forEach((doc) => {
            const u = doc.data();
            if (!u) return;
            /* Web app (iPhone) ushers: tracked so they get a text when they have no working notification. */
            if (u.platform === 'web') { if (!webOnly.has(u.memberId)) webOnly.set(u.memberId, true); } else webOnly.set(u.memberId, false);
            if (byRelay ? !window.AccountCore.getsPush(u) : !u.pushToken) return;
            if (!tokens.has(u.memberId)) tokens.set(u.memberId, []);
            tokens.get(u.memberId).push({ uid: doc.id, token: u.pushToken, web: u.platform === 'web' });
        });

        const messages = [];
        const refs = new Map();
        const smsQueue = [];
        for (const [memberId, list] of byMember) {
            const targets = tokens.get(memberId) || [];
            if (!targets.length) {
                /* Web app usher without notifications: a text instead. Others: they see it when they open the app. */
                if (webOnly.get(memberId)) smsQueue.push({ memberId, list });
                else out.noDevice += 1;
                continue;
            }
            const { title, body } = messageFor(list);
            const tag = 'duty-' + memberId + '-' + Date.now().toString(36);
            for (const t of targets) {
                const r = 'm' + messages.length;
                refs.set(r, { memberId, list, uid: t.uid });
                messages.push({ ref: r, uid: t.uid, token: t.token, web: t.web, collapse: 'duty-' + memberId, data: { title, body, route: 'usher/home', tag, kind: 'duty' } });
            }
        }
        if (!messages.length) {
            await sendTexts(smsQueue, out);
            return out;
        }

        const answer = await deliver(messages, byRelay);
        const results = answer && answer.ok && Array.isArray(answer.results) ? answer.results : [];
        const okMembers = new Set();
        const deadMembers = new Set();
        for (const r of results) {
            const info = refs.get(r.ref);
            if (!info) continue;
            if (r.ok) {
                okMembers.add(info.memberId);
            } else if (r.unregistered) {
                deadMembers.add(info.memberId);
                /* The relay clears it by itself. */
                if (!byRelay) { try { await fb.db.doc('ushers/' + info.uid).update({ pushToken: null, tokenAt: serverTime() }); } catch (e) { console.warn(e); } }
            }
        }
        const retry = [];
        const seen = new Set();
        for (const info of refs.values()) {
            if (seen.has(info.memberId)) continue;
            seen.add(info.memberId);
            if (okMembers.has(info.memberId)) {
                out.sent += 1;
                continue;
            }
            out.failed += 1;
            if (deadMembers.has(info.memberId)) {
                if (webOnly.get(info.memberId)) smsQueue.push({ memberId: info.memberId, list: info.list });
                continue;
            }
            let giveUp = false;
            for (const n of info.list) if ((plan.tries[n.key] || 0) + 1 >= MAX_SEND_TRIES) giveUp = true;
            for (const n of info.list) retry.push({ n, giveUp });
            if (!giveUp) out.waiting += info.list.length;
        }
        if (retry.length) {
            /* Not delivered: put those changes back so the next sync tries again (up to MAX_SEND_TRIES). */
            try {
                await withTimeout(fb.db.runTransaction(async (t) => {
                    const snap = await t.get(ref);
                    const state = snap.exists ? snap.data() : { keys: {}, tries: {} };
                    state.keys = state.keys || {};
                    state.tries = state.tries || {};
                    for (const { n, giveUp } of retry) {
                        if (giveUp) {
                            delete state.tries[n.key];
                            continue;
                        }
                        state.tries[n.key] = (state.tries[n.key] || 0) + 1;
                        if (n.prev) state.keys[n.key] = n.prev;
                        else delete state.keys[n.key];
                    }
                    t.set(ref, state);
                }), NET_TIMEOUT_MS);
            } catch (error) {
                console.warn(error);
            }
        }
        if (answer && answer.ok === false) out.error = answer.error === 'no-key' ? '' : String(answer.error || '');
        await sendTexts(smsQueue, out);
        return out;
    }

    /** One test message to an usher, from the leader's Online page. */
    async function sendTest(memberId) {
        const byRelay = await relaySends();
        const snap = await withTimeout(fb.db.collection('ushers').where('memberId', '==', memberId).get({ source: 'server' }), NET_TIMEOUT_MS);
        const messages = [];
        snap.forEach((doc) => {
            const u = doc.data();
            if (byRelay ? window.AccountCore.getsPush(u) : u.pushToken) messages.push({ ref: doc.id, uid: doc.id, token: u.pushToken, web: u.platform === 'web', data: { title: 'Test from your leader', body: 'Notifications from Ushering Ministry work on this computer.', route: 'usher/home', tag: 'test-' + Date.now(), kind: 'test' } });
        });
        if (!messages.length) return { ok: false, error: 'This usher’s phone has not turned on notifications yet.' };
        const answer = await deliver(messages, byRelay);
        if (!answer) return { ok: false, error: 'The relay in Cloudflare is an older one. Paste the new relay code there first.' };
        if (!answer.ok) return { ok: false, error: answer.error === 'no-key' ? 'Import the push key first.' : answer.error };
        const okCount = answer.results.filter((r) => r.ok).length;
        if (!okCount) {
            const r = answer.results[0] || {};
            for (const x of answer.results) {
                if (x.unregistered && !byRelay) { try { await fb.db.doc('ushers/' + x.ref).update({ pushToken: null, tokenAt: serverTime() }); } catch (e) { console.warn(e); } }
            }
            return { ok: false, error: r.unregistered ? 'That phone is no longer registered. Ask the usher to open the app again.' : (r.error || 'Not sent.') };
        }
        return { ok: true };
    }

    /* --- invites --- */

    /* ============================================== SHARED SCHEDULE (1.5) */

    /*
     * Two leaders share one schedule. Each phone keeps its own SQLite copy
     * (so the app works offline) and sends every changed row to rows/{table}_{id}
     * (DB.sync notes them). Each phone listens to rows/ and applies the other
     * phone's rows. config/sync marks that the main leader's data was uploaded.
     */
    const DATA_PUSH_DELAY_MS = 1000;
    const data = { timer: null, running: false, again: false, unsubscribe: null, listeningFor: null, retryTimer: null,
        needsAdopt: false, waitingOwner: false, error: '', lastPush: 0, lastPull: 0, received: 0 };

    function deviceId() {
        let id = getItem('ushering-device-id');
        if (!id) {
            id = newCode() + newCode();
            setItem('ushering-device-id', id);
        }
        return id;
    }
    const dataKey = (name) => scopeKey(name) + ':' + ((currentUser() || {}).uid || 'none');
    const dataShared = () => getItem(dataKey('data-init')) === '1';

    function encodeRow(row) {
        if (!row) return null;
        const out = {};
        for (const [k, v] of Object.entries(row)) out[k] = v instanceof Uint8Array ? window.firebase.firestore.Blob.fromUint8Array(v) : v;
        return out;
    }
    function decodeRow(row) {
        if (!row) return null;
        const out = {};
        for (const [k, v] of Object.entries(row)) out[k] = v && typeof v.toUint8Array === 'function' ? v.toUint8Array() : v;
        return out;
    }

    /** True when this computer shares the schedule. The first time on the main leader's phone, uploads all of it. */
    async function dataReady() {
        await ensureFirebase();
        const user = currentUser();
        if (!user || memberUser(user)) return false;
        await readRole();
        if (!isLeaderRole()) return false;
        if (dataShared()) return true;
        const ref = fb.db.doc('config/sync');
        const snap = await withTimeout(ref.get({ source: 'server' }), NET_TIMEOUT_MS);
        if (dataShared()) return true; /* the other caller was faster */
        /* 1.46: a phone with nothing of its own takes the shared schedule by itself; an empty one never goes first. */
        if (snap.exists && DB.sync.isStartingCopy()) {
            /* 1.56: this computer also takes the leader's name, number and settings (online-settings.js). */
            window.App.Settings.setUp();
            if (!data.adopting) data.adopting = adoptShared().finally(() => { data.adopting = null; });
            await data.adopting;
            return true;
        }
        if (snap.exists) {
            data.needsAdopt = true;
            return false;
        }
        if (leader.role !== 'owner' || DB.sync.isEmptyCopy()) {
            data.waitingOwner = true;
            return false;
        }
        let taken = false;
        await withTimeout(fb.db.runTransaction(async (t) => {
            const now = await t.get(ref);
            taken = now.exists;
            if (!taken) t.set(ref, { by: user.uid, device: deviceId(), at: serverTime() });
        }), NET_TIMEOUT_MS);
        if (taken) {
            data.needsAdopt = true;
            return false;
        }
        DB.sync.enqueue(null);
        await DB.persist();
        DB.sync.clearStartingMark();
        setItem(dataKey('data-init'), '1');
        setItem(dataKey('data-cursor'), null);
        data.needsAdopt = false;
        return true;
    }

    /** This computer takes the shared schedule (a second leader, or the main leader on a new phone). */
    async function adoptShared() {
        await ensureFirebase();
        await readRole();
        if (!isLeaderRole()) throw new Error('This online account is not a leader account.');
        try {
            /* The starting data is not worth a copy, and restoring it later would reach every leader. */
            if (typeof DB.saveCopy === 'function' && !DB.sync.isStartingCopy()) await DB.saveCopy('before-shared');
        } catch (error) {
            console.warn(error);
        }
        stopListening();
        DB.sync.clearLocal();
        DB.sync.clearStartingMark();
        await DB.persist();
        setItem(dataKey('data-init'), '1');
        setItem(dataKey('data-cursor'), null);
        data.needsAdopt = false;
        data.waitingOwner = false;
        startListening();
    }

    function schedulePush(delay) {
        if (!window.App.isOpen() || !onlineEnabled() || !config() || usherMode()) return;
        clearTimeout(data.timer);
        data.timer = setTimeout(() => { pushData().catch((e) => console.warn(e)); }, delay === undefined ? DATA_PUSH_DELAY_MS : delay);
    }

    /*
     * 1.53: two leaders can change the same record at the same time, also offline. Before a changed row is sent it is
     * put together with the shared one, field by field (DB.sync.merge): different fields both stay, the later edit
     * of the same field stays, and a deleted record stays deleted. What was replaced goes to every leader's
     * Notifications. Besides the row itself, a rows/ document now has:
     *   f = { field: ms it was edited at (server time), '*': the rest }, w = { field: leader }, n = leader
     * Older apps don't know these and send the row without them: the time of the document then counts for every field.
     */
    const clock = { shift: 0, at: 0 };

    /** How far the server's clock is ahead of this computer's, asked at most once an hour. */
    async function clockShift() {
        if (Date.now() - clock.at < 3600000) return clock.shift;
        const ref = fb.db.doc('rows/clock_' + deviceId());
        const before = Date.now();
        await withTimeout(ref.set({ t: 'clock', at: serverTime(), by: deviceId(), uid: currentUser().uid }), NET_TIMEOUT_MS);
        const after = Date.now();
        const snap = await withTimeout(ref.get({ source: 'server' }), NET_TIMEOUT_MS);
        const shift = snap.data().at.toMillis() - (before + after) / 2;
        /* A second or two is the way to the server and back, not the clock. */
        clock.shift = Math.abs(shift) > Math.max(2000, after - before) ? Math.round(shift) : 0;
        clock.at = Date.now();
        return clock.shift;
    }

    const leaderName = () => String((Session.user && (Session.user.fullName || Session.user.username)) || '').slice(0, 80);

    const FIELD_WORDS = {
        event_type: 'Service', event_date: 'Date', start_time: 'Time', venue: 'Venue', status: 'Status', notes: 'Notes', full_name: 'Name',
        gender: 'Gender', member_code: 'Code', phone: 'Phone', role_name: 'Name', category: 'Category', description: 'Description', is_active: 'Active',
        role_id: 'Post', event_role_id: 'Post', member_id: 'Member', required_count: 'Number needed', pair_group: 'Pair', display_order: 'Order',
        assignment_type: 'Type', reason: 'Reason', arrival_time: 'Arrival', service_type: 'Type of service',
    };
    /** A field as words: names instead of ids, 'none' when empty. */
    function fieldText(col, value) {
        if (value === null || value === undefined || value === '') return 'none';
        const name = (sql) => DB.value(sql, { id: value }) || 'someone no longer in the list';
        if (col === 'member_id') return name('SELECT full_name FROM members WHERE id = :id');
        if (col === 'role_id') return name('SELECT role_name FROM roles WHERE id = :id');
        if (col === 'event_role_id') return name('SELECT r.role_name FROM event_roles er JOIN roles r ON r.id = er.role_id WHERE er.id = :id');
        if (col === 'is_active') return value ? 'Yes' : 'No';
        if (col === 'event_date') return fmt(value, 'short');
        return String(value).slice(0, 500);
    }
    /** ['start_time', 'end_time'], ['19:00', '21:00'] → '19:00, 21:00'. */
    const fieldsText = (cols, values) => {
        const shown = cols.map((c, i) => [c, values[i]]).filter(([c, v]) => FIELD_WORDS[c] || (c === 'end_time' && v));
        const full = shown.filter(([, v]) => v !== null && v !== undefined && v !== '');
        return (full.length ? full : shown.slice(0, 1)).map(([c, v]) => fieldText(c, v)).join(', ');
    };

    /** One line for the leaders' Notifications: what two leaders changed, what stayed and what it replaced. */
    function conflictNote(row, lost, at) {
        const note = {
            at, t: row.tbl, row: row.id, kind: lost.kind || 'field', title: DB.sync.title(row.tbl, row.data),
            event: Number(row.tbl === 'events' ? row.id : (row.data && row.data.event_id) || 0) || null,
            field: lost.cols ? FIELD_WORDS[lost.cols.find((c) => FIELD_WORDS[c])] || '' : '',
            kept: lost.cols ? fieldsText(lost.cols, lost.kept) : '', replaced: lost.cols ? fieldsText(lost.cols, lost.replaced) : '',
            keptBy: lost.keptBy || '', lostBy: lost.lostBy || '',
        };
        /* The same clash, met by a second try, gets the same id. */
        let hash = 0;
        for (const ch of [note.t, note.row, note.kind, note.field, note.kept, note.replaced, lost.when || ''].join('|')) hash = (hash * 131 + ch.charCodeAt(0)) % 9007199254740;
        note.id = hash * 1000 + 1;
        return note;
    }
    const noteDoc = (note) => {
        sentHere.add('sync_note:' + note.id);
        return { t: 'sync_note', id: note.id, d: note, at: serverTime(), by: deviceId(), uid: currentUser().uid };
    };

    function tellConflicts(notes) {
        if (!notes.length) return;
        DB.sync.note(notes);
        if (Session.user && typeof window.App.toast === 'function') {
            window.App.toast(notes.length === 1 ? `Another leader also changed ${notes[0].title}. See Notifications.` : `Another leader also changed ${notes.length} of the same things. See Notifications.`, { kind: 'info' });
        }
    }

    /** 'table:id' of the rows this app sent since it was opened. */
    const sentHere = new Set();

    /** Sends one list of DB.sync.take(). → how many rows are settled */
    async function sendRows(list) {
        const late = 'The changes could not be sent. They will be sent when the internet is back.';
        const shift = await clockShift();
        const me = deviceId();
        const uid = currentUser().uid;
        const name = leaderName();
        const refOf = (r) => fb.db.doc(`rows/${r.tbl}_${r.id}`);
        list.forEach((r) => sentHere.add(r.tbl + ':' + r.id));
        const docOf = (r, d, extra) => Object.assign({ t: r.tbl, id: r.id, d: encodeRow(d), del: !d, at: serverTime(), by: me, uid, n: name }, extra || { f: { '*': r.at + shift } });
        if (list.every((r) => r.data && !r.edits)) {
            const batch = fb.db.batch();
            for (const r of list) batch.set(refOf(r), docOf(r, r.data));
            await withTimeout(batch.commit(), 60000, late);
            DB.sync.done(list);
            return list.length;
        }
        let settled = [];
        let notes = [];
        await withTimeout(fb.db.runTransaction(async (t) => {
            settled = [];
            notes = [];
            const shared = await Promise.all(list.map((r) => (r.data && !r.edits ? null : t.get(refOf(r)))));
            list.forEach((r, i) => {
                const v = shared[i] && shared[i].exists ? shared[i].data() : null;
                const theirAt = v && v.at ? v.at.toMillis() : 0;
                if (!v || (r.data && !r.edits)) {
                    t.set(refOf(r), docOf(r, r.data));
                    settled.push({ tbl: r.tbl, id: r.id, seq: r.seq, data: r.data });
                    return;
                }
                if (!r.data) {
                    /* Deleted here. Someone else's newer edit of it goes with it, and is told. */
                    if (!v.del && v.by !== me && theirAt > r.at + shift && ['events', 'members', 'roles', 'assignments'].includes(r.tbl)) {
                        const data = decodeRow(v.d);
                        if (DB.sync.title(r.tbl, data)) notes.push(conflictNote({ tbl: r.tbl, id: r.id, data }, { kind: 'deleted', keptBy: name, lostBy: v.n, when: theirAt }, Date.now() + shift));
                    }
                    t.set(refOf(r), docOf(r, null));
                    settled.push({ tbl: r.tbl, id: r.id, seq: r.seq, data: null });
                    return;
                }
                if (v.del) {
                    if (r.tbl !== 'member_photos') notes.push(conflictNote(r, { kind: 'deleted', keptBy: v.n, lostBy: name, when: r.at }, Date.now() + shift));
                    settled.push({ tbl: r.tbl, id: r.id, seq: r.seq, data: null, changed: true });
                    return;
                }
                const theirs = { data: decodeRow(v.d), times: v.f || null, at: theirAt };
                const m = DB.sync.merge(r, theirs, shift);
                const who = v.w || {};
                for (const lost of m.lost) {
                    const other = who[lost.cols[0]] || v.n;
                    notes.push(conflictNote({ tbl: r.tbl, id: r.id, data: m.data }, Object.assign({ keptBy: lost.mine ? name : other, lostBy: lost.mine ? other : name, when: r.at }, lost), Date.now() + shift));
                }
                if (m.won.length) t.set(refOf(r), docOf(r, m.data, { f: m.times, w: Object.assign({}, who, Object.fromEntries(m.won.map((c) => [c, name]))) }));
                settled.push({ tbl: r.tbl, id: r.id, seq: r.seq, data: m.data, won: m.won, changed: Object.keys(m.data).some((c) => m.data[c] !== r.data[c]) });
            });
            for (const note of notes) t.set(fb.db.doc('rows/note_' + note.id), noteDoc(note));
        }), 60000, late);
        const count = DB.sync.settle(settled);
        tellConflicts(notes);
        if (settled.some((r) => r.changed) || notes.length) {
            if (typeof window.App.cancelUndo === 'function') window.App.cancelUndo();
            refreshAfterRemote();
            scheduleSync(2000);
        }
        return count;
    }

    /** Sends this computer's changed rows, then makes sure the other leader's rows are coming in. */
    async function pushData() {
        if (data.running) {
            data.again = true;
            return;
        }
        clearTimeout(data.timer);
        data.running = true;
        data.again = false;
        try {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
            if (!(await dataReady())) return;
            startListening();
            if (AV()) AV().startLeader();
            let sent = false;
            for (let round = 0; round < 100; round++) {
                const list = DB.sync.take(400);
                if (!list.length) break;
                if (!(await sendRows(list))) break; /* changed again meanwhile: the next round is a moment later */
                sent = true;
            }
            if (sent) {
                await DB.persist();
                data.lastPush = Date.now();
            }
            data.error = '';
        } catch (error) {
            console.warn(error);
            data.error = plain(error);
        } finally {
            data.running = false;
            if (data.again) schedulePush(1000);
        }
    }

    function stopListening() {
        if (AV()) AV().stopLeader();
        if (data.unsubscribe) {
            try { data.unsubscribe(); } catch (_) { /* gone */ }
        }
        data.unsubscribe = null;
        data.listeningFor = null;
    }

    function startListening() {
        const user = currentUser();
        if (!fb.db || !user || memberUser(user) || !dataShared()) return;
        if (data.unsubscribe && data.listeningFor === user.uid) return;
        stopListening();
        const saved = getJson(dataKey('data-cursor'), null);
        const Timestamp = window.firebase.firestore.Timestamp;
        const from = saved ? new Timestamp(saved.s, saved.n) : new Timestamp(0, 0);
        data.listeningFor = user.uid;
        data.unsubscribe = fb.db.collection('rows').where('at', '>', from).orderBy('at').onSnapshot((snap) => {
            try {
                onRows(snap);
            } catch (error) {
                console.error(error);
                data.error = plain(error);
            }
        }, (error) => {
            console.warn(error);
            data.error = plain(error);
            stopListening();
            clearTimeout(data.retryTimer);
            data.retryTimer = setTimeout(() => schedulePush(0), 30000);
        });
    }

    function onRows(snap) {
        /* A slow connection first answers "nothing" from this computer's own copy: that is not the schedule yet. */
        if (snap.empty && snap.metadata.fromCache && DB.sync.isEmptyCopy()) return;
        const me = deviceId();
        const changes = [];
        const notes = [];
        const names = new Map(); /* 'table:id' → the leader who sent it */
        let newest = null;
        snap.docChanges().forEach((change) => {
            if (change.type === 'removed') return;
            const doc = change.doc;
            if (doc.metadata && doc.metadata.hasPendingWrites) return;
            const v = doc.data();
            if (!v || !v.at || !v.t) return;
            if (!newest || v.at.seconds > newest.seconds || (v.at.seconds === newest.seconds && v.at.nanoseconds > newest.nanoseconds)) newest = v.at;
            /* 1.56: what this app just sent, or is about to send again. Anything else goes in, also from this computer:
               when an older copy of the data was put back here, its own later changes were skipped and stayed missing. */
            if (v.by === me && (sentHere.has(v.t + ':' + v.id) || (v.t !== 'sync_note' && DB.sync.isPending(v.t, v.id)))) return;
            if (v.t === 'sync_note') { notes.push(v.d); return; }
            const edited = Object.values(v.f || {});
            names.set(v.t + ':' + v.id, v.n || '');
            changes.push({ tbl: v.t, id: v.id, data: v.del ? null : decodeRow(v.d), at: (edited.length ? Math.max(...edited) : v.at.toMillis()) - clock.shift });
        });
        if (notes.length) DB.sync.note(notes);
        let saved = null;
        if (changes.length) {
            const result = DB.sync.apply(changes);
            if (result.applied) {
                data.received += result.applied;
                saved = DB.persist();
                if (typeof window.App.cancelUndo === 'function') window.App.cancelUndo();
                if (result.lost.length) {
                    const name = leaderName();
                    const told = result.lost.map((x) => {
                        const other = names.get(x.tbl + ':' + x.id) || '';
                        return conflictNote({ tbl: x.tbl, id: x.id, data: x.data }, Object.assign({ keptBy: x.mine ? name : other, lostBy: x.mine ? other : name }, x), Date.now() + clock.shift);
                    });
                    tellConflicts(told);
                    const batch = fb.db.batch();
                    for (const note of told) batch.set(fb.db.doc('rows/note_' + note.id), noteDoc(note));
                    batch.commit().catch((error) => console.warn(error));
                }
                if (DB.sync.pendingCount()) schedulePush();
                refreshAfterRemote();
                scheduleSync(2000);
            }
        }
        if (notes.length && !changes.length) {
            saved = DB.persist();
            refreshAfterRemote();
        }
        /* 1.49: only once the changes are really saved here. Closed before that (or no space), they are asked for again. */
        if (newest) {
            const key = dataKey('data-cursor');
            const cursor = { s: newest.seconds, n: newest.nanoseconds };
            if (saved) saved.then((ok) => { if (ok) setJson(key, cursor); });
            else setJson(key, cursor);
        }
        data.lastPull = Date.now();
        if (!snap.metadata.fromCache) markSeen();
    }

    /* 1.53: when this computer last heard from the server; also known after a restart without internet. */
    const SEEN = 'data-seen';
    const markSeen = () => setItem(scopeKey(SEEN), String(Date.now()));
    const lastSeen = () => Number(getItem(scopeKey(SEEN))) || 0;
    /** "9:41 PM" today, else "Thu, Dec 24, 9:41 PM". */
    function seenText() {
        const at = lastSeen();
        if (!at) return '';
        const d = new Date(at);
        const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        const day = new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        return day === todayIso() ? time : `${fmt(day, 'short')}, ${time}`;
    }

    /** 1.53: under the top bar of a leader's phone while it is not connected. A computer has its own (desktop.js). */
    function drawOffline() {
        const bar = document.querySelector('#app .app-topbar');
        const old = document.querySelector('.leader-offline');
        const shows = bar && Session.user && !usherMode() && !window.UsheringDesktop && onlineEnabled() && lastSeen()
            && (navigator.onLine === false || !!data.error);
        if (!shows) {
            if (old) old.remove();
            return;
        }
        const n = DB.sync.pendingCount();
        const at = seenText();
        const html = `${icon('alert')}<p><strong>${navigator.onLine === false ? 'You are offline' : 'Not connected'}</strong>
            <span>Last updated: ${esc(at)}. ${n ? `${n} change${n === 1 ? ' is' : 's are'} waiting and will be sent when you are connected.` : 'Changes you make are kept and sent when you are connected.'}</span></p>`;
        if (old && old.dataset.sig === html) return;
        if (old) old.remove();
        bar.insertAdjacentHTML('afterend', `<div class="usher-offline leader-offline" role="status">${html}</div>`);
        document.querySelector('.leader-offline').dataset.sig = html;
    }

    let refreshToastShown = false;
    /** Shows the other leader's changes: redraws the page, unless a form there has unsaved typing. */
    function refreshAfterRemote() {
        const App = window.App;
        if (!Session.user) return;
        if (typeof App.isDirty === 'function' && App.isDirty()) {
            if (refreshToastShown) return;
            refreshToastShown = true;
            if (typeof App.toast === 'function') {
                App.toast('The other leader changed the schedule. Save or discard your changes to see it.', { kind: 'info' });
            }
            setTimeout(() => { refreshToastShown = false; }, 30000);
            return;
        }
        if (typeof App.rerender === 'function') App.rerender();
    }

    /** One line of the status card at the top: what is published or shared, and a button that does it now. */
    function statusRow(r) {
        const tones = { ok: 'check', no: 'alert', wait: 'clock' };
        return `
        <li class="dash-row online-status-row" data-tone="${r.tone}">
            <span class="dash-row-icon inbox-icon" data-tone="${r.tone}">${icon(tones[r.tone])}</span>
            <span class="dash-row-text"><span class="dash-row-title">${esc(r.title)}</span>
                <span class="dash-row-meta">${esc(r.meta)}</span></span>
            <form method="post" data-action="online/index"><input type="hidden" name="action" value="${r.action}">
                <button type="submit" class="button-icon" title="${esc(r.button)}" data-busy-label="${esc(r.busy)}">${icon('refresh')}<span class="sr-only">${esc(r.button)}</span></button></form>
        </li>`;
    }

    function dataStatusRow() {
        const pending = (() => { try { return DB.sync.pendingCount(); } catch (_) { return 0; } })();
        const checked = data.lastPull ? ` · checked ${agoText(data.lastPull)}` : '';
        const waiting = `${pending} change${pending === 1 ? '' : 's'} waiting to be sent`;
        const row = { action: 'data_sync', button: 'Send and check now', busy: 'Sending…', meta: (pending ? waiting : 'All changes sent') + checked };
        if (data.waitingOwner) return statusRow({ ...row, tone: 'wait', title: 'Waiting for the main leader', meta: 'The schedule is not online yet' });
        if (data.error) return statusRow({ ...row, tone: 'no', title: 'Not shared with other leaders' });
        return statusRow({ ...row, tone: pending ? 'wait' : 'ok', title: pending ? 'Sharing with other leaders' : 'Shared with other leaders' });
    }

    function sectionAdopt() {
        const owner = leader.role === 'owner';
        return `
    <section class="card online-card" aria-labelledby="online-adopt-heading">
        <h2 class="card-heading" id="online-adopt-heading">${icon('cloud')}<span>Use the shared schedule</span></h2>
        <p>${owner ? 'The schedule was already put online from another phone.' : 'The main leader’s schedule is online.'} To work on it from this computer, this computer’s own members, services and assignments are replaced by the shared ones.</p>
        <p class="form-help">A copy of this computer’s data is kept first (Backup → copies), so nothing is lost.</p>
        <form method="post" data-action="online/index" data-confirm="This computer’s members, services and assignments are replaced by the shared schedule. A copy of them is kept on this computer." data-confirm-title="Use the shared schedule?" data-confirm-ok="Use it">
            <input type="hidden" name="action" value="adopt_shared">
            <button type="submit" class="button button-block" data-busy-label="Getting the schedule…">${icon('cloud')}<span class="button-label">Use the shared schedule</span></button></form>
    </section>`;
    }

    /* --- other leaders --- */

    let lastLeaderInvite = null; // code

    async function createLeaderInvite() {
        const db = fb.db;
        const old = await withTimeout(db.collection('invites').where('role', '==', 'leader').get(), NET_TIMEOUT_MS);
        const batch = db.batch();
        old.forEach((doc) => { if (!doc.data().claimedBy) batch.delete(doc.ref); });
        const code = newCode();
        batch.set(db.doc('invites/' + code), { role: 'leader', createdAt: serverTime(), createdBy: currentUser().uid, claimedBy: null });
        await withTimeout(batch.commit(), NET_TIMEOUT_MS);
        return code;
    }

    async function joinAsLeader(codeText) {
        const code = normalizeCode(codeText);
        if (code.length !== 8) throw new Error('Enter the 8-letter leader code.');
        const user = currentUser();
        const db = fb.db;
        let invite;
        try {
            invite = await withTimeout(db.doc('invites/' + code).get({ source: 'server' }), NET_TIMEOUT_MS);
        } catch (error) {
            throw new Error(error && error.code === 'permission-denied' ? 'That code was already used.' : plain(error));
        }
        if (!invite.exists || invite.data().role !== 'leader') throw new Error('That is not a leader code. Check it and try again.');
        if (invite.data().claimedBy) throw new Error('That code was already used.');
        const batch = db.batch();
        batch.set(db.doc('admins/' + user.uid), { code, email: user.email || '', at: serverTime() });
        batch.update(db.doc('invites/' + code), { claimedBy: user.uid, claimedAt: serverTime() });
        await withTimeout(batch.commit(), NET_TIMEOUT_MS);
        leader.role = null;
        await readRole();
    }

    async function loadLeaders() {
        const [owner, admins] = await Promise.all([
            withTimeout(fb.db.doc('config/owner').get({ source: 'server' }), NET_TIMEOUT_MS),
            withTimeout(fb.db.collection('admins').get({ source: 'server' }), NET_TIMEOUT_MS),
        ]);
        const list = [];
        if (owner.exists) list.push({ uid: owner.data().uid, email: owner.data().email || '', main: true });
        admins.forEach((doc) => list.push({ uid: doc.id, email: doc.data().email || '', main: false }));
        return list;
    }

    function sectionLeaders(list, problem) {
        const owner = leader.role === 'owner';
        const me = currentUser().uid;
        const rows = (list || []).map((l) => `
            <li class="online-usher">
                <form method="post" data-action="online/index" class="online-usher-form" data-confirm="${esc(l.email || 'This leader')} will no longer see or change the shared schedule." data-confirm-title="Remove this leader?" data-confirm-ok="Remove" data-confirm-danger>
                    <input type="hidden" name="leader_uid" value="${esc(l.uid)}">
                    <span class="online-usher-main"><span class="online-usher-name">${esc(l.email || 'Leader')}</span>
                        <span class="online-usher-meta">${l.main ? 'Main leader' : 'Leader'}${l.uid === me ? ' · this computer' : ''}</span></span>
                    <span class="online-usher-actions">${owner && !l.main ? `<button type="submit" class="button-ghost button-small" name="action" value="leader_remove">Remove</button>` : ''}</span>
                </form>
            </li>`).join('');
        const invite = lastLeaderInvite ? inviteBox(lastLeaderInvite, leaderInviteText(lastLeaderInvite), 'They create an account in the app, then enter this leader code.') : '';
        const count = list ? `${list.length} leader${list.length === 1 ? '' : 's'}` : 'Could not be loaded';
        return settingsFold('leaders', 'members', 'Leaders', owner ? `${count} · add or remove` : count, !!(invite || problem), `
        <p class="online-fold-note">Every leader here can add, change and delete members, services and assignments. Changes reach the other leaders’ phones within seconds when they are online.</p>
        ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
        ${list ? `<ul class="list online-ushers">${rows}</ul>` : ''}
        ${invite}
        ${owner ? `<form method="post" data-action="online/index"${lastLeaderInvite ? ` data-confirm="The code ${showCode(lastLeaderInvite)} stops working if it was not used yet." data-confirm-title="Make a new leader code?" data-confirm-ok="New code"` : ''}><input type="hidden" name="action" value="leader_invite">
            <button type="submit" class="button-secondary button-block" data-busy-label="Making a code…">${icon('plus')}<span class="button-label">Add a leader</span></button></form>` : ''}`);
    }

    /** One row of the Settings card; its content opens in place. */
    function settingsFold(key, iconName, title, meta, open, html, warn) {
        return `
        <details class="online-fold" id="online-${key}" data-fold="${key}"${open || pageView.folds.has(key) ? ' open' : ''}>
            <summary class="dash-row"><span class="dash-row-icon">${icon(iconName)}</span>
                <span class="dash-row-text"><span class="dash-row-title">${title}</span>
                    <span class="dash-row-meta${warn ? ' is-warn' : ''}">${esc(meta)}</span></span>${icon('chevron')}</summary>
            <div class="online-fold-body">${html}</div>
        </details>`;
    }

    /* 1.30: what is open on the page (tab, "Show all", Settings rows). Kept while the page redraws
       after a button, forgotten when the leader leaves the page. */
    const pageView = { tab: '', all: false, folds: new Set() };

    /** A code with its Share button; the message itself is behind a tap. */
    function inviteBox(code, text, note) {
        return `
    <div class="online-invite" data-invite-text="${esc(text)}">
        <p class="online-code" aria-label="Code ${esc(code.split('').join(' '))}">${esc(showCode(code))}</p>
        <p>${esc(note)}</p>
        <button type="button" class="button button-block" data-invite-share>${icon('copy')}<span class="button-label">Copy invite</span></button>
        <p class="form-help">Works once. A new code cancels this one.</p>
        <details class="online-invite-message"><summary>See the message${icon('chevron')}</summary><p>${esc(text)}</p></details>
    </div>`;
    }

    function leaderInviteText(code) {
        const link = (getItem(KEYS.link) || '').trim();
        return `Install the Ushering Ministry app${link ? ' (' + link + ')' : ''}, open Online & notifications, create your own online account, and enter this leader code: ${showCode(code)}. You will then share the schedule with me.`;
    }

    function newCode() {
        const bytes = new Uint8Array(8);
        crypto.getRandomValues(bytes);
        let code = '';
        for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
        return code;
    }
    const showCode = (code) => code.slice(0, 4) + '-' + code.slice(4);
    const normalizeCode = (text) => String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

    async function createInvite(member) {
        const db = fb.db;
        const old = await withTimeout(db.collection('invites').where('memberId', '==', member.id).get(), NET_TIMEOUT_MS);
        const batch = db.batch();
        old.forEach((doc) => { if (!doc.data().claimedBy) batch.delete(doc.ref); });
        const code = newCode();
        batch.set(db.doc('invites/' + code), {
            memberId: member.id,
            memberName: member.full_name,
            createdAt: serverTime(),
            createdBy: currentUser().uid,
            claimedBy: null,
        });
        await withTimeout(batch.commit(), NET_TIMEOUT_MS);
        return code;
    }

    function inviteText(code, name) {
        const link = (getItem(KEYS.link) || '').trim();
        const web = (getItem(KEYS.webLink) || new URL('../', location.href.split('#')[0]).href).trim();
        const hi = `Hi ${String(name || '').trim()}!`;
        if (!web) return `${hi} Please install the Ushering Ministry app${link ? ' (' + link + ')' : ''}, open it, tap “I'm an usher: join with an invite code” and enter this code: ${showCode(code)}. You'll get a notification on your phone whenever you're assigned.`;
        const webCode = web.replace(/#.*$/, '').replace(/\/?$/, '/') + '#code=' + code;
        return `${hi} Your invite code for the Ushering Ministry schedule is ${showCode(code)}. Android: install the app${link ? ' (' + link + ')' : ''}, tap “I'm an usher: join with an invite code” and enter the code. iPhone: open ${webCode} in Safari, add it to your Home Screen, open it from there and enter the code. You'll be told whenever you're assigned.`;
    }

    async function loadUshers() {
        const db = fb.db;
        const [ushers, invites] = await Promise.all([
            withTimeout(db.collection('ushers').get({ source: 'server' }), NET_TIMEOUT_MS),
            withTimeout(db.collection('invites').where('claimedBy', '==', null).get({ source: 'server' }), NET_TIMEOUT_MS),
        ]);
        const byMember = new Map();
        ushers.forEach((doc) => {
            const u = doc.data();
            const entry = byMember.get(u.memberId) || { devices: [], invite: null };
            entry.devices.push({ uid: doc.id, push: window.AccountCore.getsPush(u), joinedAt: u.joinedAt && u.joinedAt.toMillis ? u.joinedAt.toMillis() : 0 });
            byMember.set(u.memberId, entry);
        });
        invites.forEach((doc) => {
            const v = doc.data();
            const entry = byMember.get(v.memberId) || { devices: [], invite: null };
            entry.invite = doc.id;
            byMember.set(v.memberId, entry);
        });
        return byMember;
    }

    /* --- the leader page --- */

    let lastInvite = null; // { memberId, code, name, phone }

    function sectionConfig(problem) {
        return `
    <section class="card online-card" aria-labelledby="online-setup-heading">
        <h2 class="card-heading" id="online-setup-heading">1. Connect to Firebase</h2>
        <p>Choose the <strong>google-services.json</strong> file you downloaded from the Firebase console (Project settings → Your apps).</p>
        ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
        <form method="post" data-action="online/index">
            <input type="hidden" name="action" value="config">
            <label class="button button-block file-pick">${icon('upload')}<span class="button-label">Choose google-services.json</span><input type="file" name="config_file" accept=".json,application/json" data-autosubmit></label>
        </form>
    </section>`;
    }

    function sectionSignIn(problem, email) {
        return `
    <section class="card online-card" aria-labelledby="online-signin-heading">
        <h2 class="card-heading" id="online-signin-heading">Leader account</h2>
        <p>Use the same e-mail and password as on your phone. A new leader with a code chooses <strong>Create account</strong> first.</p>
        ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
        <form method="post" data-action="online/index" class="online-signin" novalidate>
            <div class="field"><label for="online-email">E-mail</label>
                <input id="online-email" type="email" name="email" value="${esc(email || '')}" autocomplete="email" autocapitalize="none" spellcheck="false"></div>
            <div class="field"><label for="online-password">Password</label>
                <input id="online-password" type="password" name="password" autocomplete="current-password"></div>
            <div class="form-actions online-actions">
                <button type="submit" class="button" name="action" value="sign_in" data-busy-label="Signing in…">Sign in</button>
                <button type="submit" class="button-secondary" name="action" value="create_account" data-busy-label="Creating…">Create account</button>
                <button type="submit" class="button-ghost" name="action" value="reset_password" data-busy-label="Sending…">Forgot password</button>
            </div>
        </form>
    </section>`;
    }

    function syncStatusRow() {
        const s = leader.sync;
        const last = s.last || Number(getItem(KEYS.lastSync)) || 0;
        const sum = s.summary;
        const parts = [last ? 'Last published ' + agoText(last) : 'Not published yet'];
        if (sum && !sum.error && !s.running) {
            if (sum.sent) parts.push(`${sum.sent} usher${sum.sent === 1 ? '' : 's'} notified`);
            if (sum.sms) parts.push(`${sum.sms} texted`);
            if (sum.waiting) parts.push(`${sum.waiting} notification${sum.waiting === 1 ? '' : 's'} waiting to be sent`);
        }
        const row = { action: 'sync', button: 'Publish now', busy: 'Publishing…', meta: parts.join(' · ') };
        if (s.running) return statusRow({ ...row, tone: 'wait', title: 'Publishing the schedule…' });
        if (s.error) return statusRow({ ...row, tone: 'no', title: 'Schedule not published' });
        return statusRow({ ...row, tone: last ? 'ok' : 'wait', title: last ? 'Ushers’ schedule is published' : 'Ushers’ schedule' });
    }

    /** The status card: the schedule the ushers see, and what is shared with the other leaders. */
    function statusCardHtml() {
        const errors = [leader.sync.error, data.needsAdopt ? '' : data.error].filter(Boolean);
        return `<ul class="card dash-rows">${syncStatusRow()}${data.needsAdopt ? '' : dataStatusRow()}</ul>
        ${errors.map((e) => `<div class="notice-danger" role="alert"><p>${esc(e)}</p></div>`).join('')}
        ${data.waitingOwner && !data.needsAdopt ? '<div class="notice-warn" role="status"><p>Ask the main leader to open Online &amp; notifications on their phone.</p></div>' : ''}`;
    }

    const USHERS_SHOWN = 8; // the rest of "Not yet" is behind "Show all"

    function usherRow(m, entry, more) {
        const devices = entry ? entry.devices : [];
        const withPush = devices.some((d) => d.push);
        let meta = '';
        let actions = '';
        if (devices.length) {
            meta = withPush ? 'Notifications on' : 'Notifications not turned on yet';
            actions = `<button type="button" class="button-icon" data-usher-menu="${esc(m.id)}" data-usher-name="${esc(m.full_name)}" data-usher-push="${withPush ? '1' : ''}" aria-haspopup="dialog" aria-label="Actions for ${esc(m.full_name)}">${icon('more')}</button>`;
        } else if (entry && entry.invite) {
            meta = `Invited · code ${showCode(entry.invite)}`;
            actions = `<button type="submit" class="button-ghost" name="action" value="invite" data-busy-label="Making a code…">New code</button>`;
        } else {
            actions = `<button type="submit" class="button-secondary" name="action" value="invite" data-busy-label="Making a code…">Invite</button>`;
        }
        return `
            <li class="online-usher${more ? ' is-more' : ''}" data-search="${esc(m.full_name)}" data-state="${devices.length ? 'on' : 'off'}">
                <form method="post" data-action="online/index" class="online-usher-form"${!devices.length && entry && entry.invite ? ` data-confirm="The code ${showCode(entry.invite)} stops working. If you already sent it, send the new one too." data-confirm-title="Make a new code for ${esc(m.full_name)}?" data-confirm-ok="New code"` : ''}>
                    <input type="hidden" name="member_id" value="${esc(m.id)}">
                    <span class="online-usher-main"><span class="online-usher-name">${esc(m.full_name)}</span>
                        ${meta ? `<span class="online-usher-meta">${esc(meta)}</span>` : ''}</span>
                    <span class="online-usher-actions">${actions}</span>
                </form>
            </li>`;
    }

    /** The ⋮ of an usher who is on the app: send a test, remove from the app. */
    function openUsherMenu(button) {
        const { usherMenu: id, usherName: name, usherPush: push } = button.dataset;
        window.App.openSheet({
            title: window.BoardCore ? window.BoardCore.niceName(name) : name,
            id: 'online-usher-sheet',
            /* The question goes on the form: core.js only asks for a form's data-confirm, not a button's. */
            html: `<div class="overflow-list">
            ${push ? `<form method="post" data-action="online/index"><input type="hidden" name="member_id" value="${esc(id)}">
                <button type="submit" class="overflow-item" name="action" value="test" data-busy-label="Sending…">${icon('bell')}<span class="action-label">Send a test notification</span></button></form>` : ''}
            <form method="post" data-action="online/index" data-confirm="${esc(name)}’s phone will stop getting the schedule and notifications. You can invite them again later." data-confirm-title="Remove from the app?" data-confirm-ok="Remove" data-confirm-danger><input type="hidden" name="member_id" value="${esc(id)}">
                <button type="submit" class="overflow-item is-danger" name="action" value="unlink" data-busy-label="Removing…">${icon('trash')}<span class="action-label">Remove from the app</span></button></form>
        </div>`,
        });
    }

    async function leaderSections(problem) {
        const user = currentUser();
        const sender = pushSenderStatus();
        const byRelay = await relaySends();
        const members = DB.all("SELECT id, full_name, phone FROM members WHERE status = 'Active' ORDER BY full_name COLLATE NOCASE");
        let ushers = null;
        let ushersProblem = '';
        try {
            ushers = await loadUshers();
        } catch (error) {
            ushersProblem = plain(error);
        }
        const linked = ushers ? members.filter((m) => ushers.get(m.id) && ushers.get(m.id).devices.length).length : 0;
        let leaders = null;
        let leadersProblem = '';
        try {
            leaders = await loadLeaders();
        } catch (error) {
            leadersProblem = plain(error);
        }
        const senderMatches = sender.configured && sender.projectId === config().projectId;
        const relaySet = !!(AV() && AV().relayUrl && AV().relayUrl());
        const keyMissing = !byRelay && !sender.unsupported && (!sender.configured || !senderMatches);
        const setupNeeded = keyMissing || (AV() && !relaySet);
        const notOnApp = members.length - linked;
        const isOn = (m) => !!(ushers.get(m.id) && ushers.get(m.id).devices.length);
        const tab = pageView.tab || (notOnApp ? 'off' : 'on');
        const tabButton = (value, label, n) => `<button type="button" class="segment" data-filter-chip="state=${value}" aria-pressed="${value === tab}">${esc(label)} <span class="online-tab-count">${n}</span></button>`;
        let off = 0;
        const usherRows = ushers ? members.map((m) => usherRow(m, ushers.get(m.id), !isOn(m) && ++off > USHERS_SHOWN)).join('') : '';
        return `
    ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
    ${keyMissing ? `<div class="notice-warn online-key-warn" role="status"><p><strong>Ushers are not getting notifications yet.</strong> Paste the new relay code in Cloudflare (setup guide), or import the push key in Setup below.</p>
        <button type="button" class="button-secondary" data-open-setup>Go to Setup</button></div>` : ''}
    <section class="online-status-card" id="online-status" aria-label="Status">${statusCardHtml()}</section>
    ${data.needsAdopt ? sectionAdopt() : ''}
    <section class="online-section" aria-labelledby="online-ushers-heading">
        <div class="dash-section-head"><h2 id="online-ushers-heading">Ushers on the app</h2>${ushers ? `<span>${linked} of ${members.length}</span>` : ''}</div>
        ${ushersProblem ? `<div class="notice-danger" role="alert"><p>${esc(ushersProblem)}</p></div>` : ''}
        ${ushers ? `
        <div class="segmented segmented-block online-tabs" role="group" aria-label="Show" data-chip-group="#online-ushers" data-search-all>
            ${tabButton('off', 'Not yet', notOnApp)}${tabButton('on', 'On the app', linked)}
        </div>
        <div class="online-usher-search"><label class="sr-only" for="online-usher-q">Search ushers</label>
            <input id="online-usher-q" type="search" data-filter="#online-ushers" placeholder="Search by name" autocomplete="off" enterkeyhint="search"></div>
        <ul class="card list online-ushers${pageView.all ? ' is-all' : ''}" id="online-ushers">${usherRows}
            ${notOnApp > USHERS_SHOWN ? `<li class="online-usher-more" data-search="" data-state="off"><button type="button" class="button-ghost button-block" data-ushers-all>Show all ${notOnApp}</button></li>` : ''}
            <li class="online-usher-none" data-filter-empty hidden>No one to show.</li></ul>` : ''}
    </section>
    <section class="online-section" aria-labelledby="online-settings-heading">
        <div class="dash-section-head"><h2 id="online-settings-heading">Settings</h2></div>
        <div class="card online-folds">
        ${sectionLeaders(leaders, leadersProblem)}
        ${settingsFold('setup', 'settings', 'Setup', setupNeeded ? 'Needs attention' : 'Done', setupNeeded, `
        <p class="online-fold-note">The notification relay${byRelay ? '' : ', the push key'} and the download links. You only need these once, or when something changes.</p>
    ${AV() ? AV().leaderCard() : ''}
    ${byRelay ? '' : `<section class="card online-card" aria-labelledby="online-push-heading">
        <h2 class="card-heading" id="online-push-heading">${icon('bell')}<span>Push key</span></h2>
        ${sender.unsupported ? '<p>The push key is only on your phone. Your phone tells the ushers when you assign them, also when you do it here.</p>' : (sender.configured
            ? `<p>Notifications are sent with <strong>${esc(sender.email)}</strong>.</p>${senderMatches ? '' : `<div class="notice-danger" role="alert"><p>This key belongs to the project “${esc(sender.projectId)}”, not “${esc(config().projectId)}”. Import the key from the right project.</p></div>`}`
            : '<div class="notice-warn" role="status"><p>Import the push key (the push-sender JSON file from the setup guide) so ushers get a notification when you assign them.</p></div>')}
        ${sender.unsupported ? '' : `<form method="post" data-action="online/index">
            <input type="hidden" name="action" value="import_key">
            <label class="${sender.configured ? 'button-secondary' : 'button'} button-block file-pick">${icon('upload')}<span class="button-label">${sender.configured ? 'Replace the push key' : 'Import the push key'}</span><input type="file" name="key_file" accept=".json,application/json" data-autosubmit></label>
        </form>
        ${sender.configured ? `<form method="post" data-action="online/index" data-confirm="Ushers will stop getting notifications until you import a key again." data-confirm-title="Remove the push key?" data-confirm-ok="Remove"><input type="hidden" name="action" value="remove_key"><button type="submit" class="button-ghost button-block">Remove the push key</button></form>` : ''}
        <p class="form-help">The key stays on this computer only and is not part of backups.</p>`}
    </section>`}
    <section class="card online-card" aria-labelledby="online-links-heading">
        <h2 class="card-heading" id="online-links-heading">${icon('share')}<span>Download links</span></h2>
        <form method="post" data-action="online/index" class="online-links-form">
            <input type="hidden" name="action" value="save_link">
            <div class="field"><label for="online-link">Where ushers download the app (optional)</label>
                <input id="online-link" type="url" name="download_link" value="${esc(getItem(KEYS.link) || '')}" placeholder="Google Drive link to the APK" autocapitalize="none" spellcheck="false">
                <p class="form-help">Added to the invite text. The same on all your devices.</p></div>
            <div class="field"><label for="online-web-link">Web app link for iPhone ushers (optional)</label>
                <input id="online-web-link" type="url" name="web_link" value="${esc(getItem(KEYS.webLink) || new URL('../', location.href.split('#')[0]).href)}" placeholder="https://yourname.github.io/ushering-app/" autocapitalize="none" spellcheck="false">
                <p class="form-help">iPhone ushers open this link instead of installing the app.</p></div>
            <button type="submit" class="button-secondary">Save</button>
        </form>
    </section>`, setupNeeded)}
        ${settingsFold('account', 'lock', 'Online account', user.email || 'Signed in', false, `
        <p class="online-fold-note">Signed in as <strong>${esc(user.email || '')}</strong>${leader.role === 'owner' ? ' (main leader)' : ''}.</p>
        <form method="post" data-action="online/index" data-confirm="This computer stops publishing the schedule and sending notifications until you sign in again." data-confirm-title="Sign out of the online account?" data-confirm-ok="Sign out">
            <input type="hidden" name="action" value="sign_out"><button type="submit" class="button-secondary button-block">Sign out of the online account</button></form>`)}
        </div>
    </section>`;
    }

    async function readTextFile(file) {
        if (!file || typeof file.text !== 'function') throw new Error('Choose a file first.');
        if (file.size > 200000) throw new Error('That file is too big to be the right one.');
        return file.text();
    }

    async function handleLeaderPost(post) {
        const action = post.action;
        if (action === 'config') {
            const cfg = parseGoogleServices(await readTextFile(post.config_file));
            setJson(KEYS.config, cfg);
            setFlash('success', `Connected to the Firebase project “${cfg.projectId}”.`);
            return;
        }
        await withTimeout(ensureFirebase(), NET_TIMEOUT_MS);
        if (AV() && await AV().handlePost(post)) return;
        const auth = fb.auth;
        if (action === 'sign_in' || action === 'create_account') {
            const email = field(post.email);
            const password = typeof post.password === 'string' ? post.password : '';
            if (!email || !password) throw Object.assign(new Error('Enter the e-mail and password.'), { keep: { email } });
            try {
                if (action === 'sign_in') await withTimeout(auth.signInWithEmailAndPassword(email, password), NET_TIMEOUT_MS);
                else await withTimeout(auth.createUserWithEmailAndPassword(email, password), NET_TIMEOUT_MS);
            } catch (error) {
                throw Object.assign(new Error(plain(error)), { keep: { email } });
            }
            leader.role = null;
            setItem(KEYS.enabled, '1');
            await readRole().catch(() => null);
            /* 1.51: this password opens the app here too (not for an account that is not a leader's). */
            const changed = Session.user && (action === 'create_account' || leader.role !== 'other')
                && await window.App.OnePassword.adopt(Session.user, password, email);
            setFlash('success', action === 'sign_in' ? 'Signed in.' : 'Account created.');
            /* A toast: the page is drawn again when the schedule comes in, and that would take the message away. */
            if (changed && typeof window.App.toast === 'function') window.App.toast('This password now also opens the app on this device.', { kind: 'success' });
            if (isLeaderRole()) {
                schedulePush(0);
                scheduleSync(500);
            }
            return;
        }
        if (action === 'reset_password') {
            const email = field(post.email);
            if (!email) throw Object.assign(new Error('Enter your e-mail first.'), { keep: { email } });
            await withTimeout(auth.sendPasswordResetEmail(email), NET_TIMEOUT_MS).catch((error) => { throw Object.assign(new Error(plain(error)), { keep: { email } }); });
            setFlash('success', `If there is an account for ${email}, an e-mail to reset the password is on its way.`);
            return;
        }
        const user = currentUser();
        if (!user || memberUser(user)) throw new Error('Sign in first.');
        if (action === 'sign_out') {
            stopListening();
            setItem(KEYS.enabled, null);
            window.App.OnePassword.leave();
            await window.App.Presence.forget();
            await auth.signOut();
            leader.role = null;
            setFlash('success', 'Signed out of the online account.');
            return;
        }
        if (action === 'claim') {
            await withTimeout(fb.db.doc('config/owner').set({ uid: user.uid, email: user.email || '', at: serverTime() }), NET_TIMEOUT_MS);
            leader.role = null;
            await readRole();
            setFlash('success', 'This account is now the ministry’s leader account.');
            schedulePush(0);
            scheduleSync(500);
            return;
        }
        if (action === 'leader_join') {
            const codeText = field(post.code);
            try {
                await joinAsLeader(codeText);
            } catch (error) {
                throw Object.assign(new Error(error.message || plain(error)), { keep: { code: codeText } });
            }
            setFlash('success', 'You are now a leader. Next, use the shared schedule on this computer.');
            schedulePush(0);
            return;
        }
        await readRole();
        if (!isLeaderRole()) throw new Error('This online account is not the ministry’s leader account.');
        if (action === 'adopt_shared') {
            await adoptShared();
            setFlash('success', 'This computer now uses the shared schedule. It fills in within a minute.');
            scheduleSync(5000);
            return;
        }
        if (action === 'data_sync') {
            await pushData();
            if (data.error) throw new Error(data.error);
            setFlash('success', 'Changes sent.');
            return;
        }
        if (action === 'leader_invite') {
            if (leader.role !== 'owner') throw new Error('Only the main leader can add leaders.');
            lastLeaderInvite = await createLeaderInvite();
            return;
        }
        if (action === 'leader_remove') {
            if (leader.role !== 'owner') throw new Error('Only the main leader can remove leaders.');
            const uid = String(post.leader_uid || '');
            if (!uid || uid === currentUser().uid) throw new Error('That leader was not found.');
            /* 1.48: their phone also stops getting the leaders' notifications, and unused leader codes end. */
            const [devices, codes] = await Promise.all([
                withTimeout(fb.db.collection('leaderDevices').where('uid', '==', uid).get({ source: 'server' }), NET_TIMEOUT_MS),
                withTimeout(fb.db.collection('invites').where('role', '==', 'leader').get({ source: 'server' }), NET_TIMEOUT_MS),
            ]);
            const batch = fb.db.batch();
            batch.delete(fb.db.doc('admins/' + uid));
            devices.forEach((doc) => batch.delete(doc.ref));
            codes.forEach((doc) => { if (!doc.data().claimedBy) batch.delete(doc.ref); });
            await withTimeout(batch.commit(), NET_TIMEOUT_MS);
            await window.App.Presence.drop([uid], 0);
            setFlash('success', 'Leader removed.');
            return;
        }
        if (action === 'sync') {
            const s = await syncNow();
            if (s.error) throw new Error(s.error);
            setFlash('success', `Published.${s.sent ? ` ${s.sent} usher${s.sent === 1 ? '' : 's'} notified.` : ''}${s.sms ? ` ${s.sms} texted.` : ''}`);
            return;
        }
        if (action === 'import_key') {
            const text = await readTextFile(post.key_file);
            const b = bridgeWith('setPushSender');
            if (!b) throw new Error('The push key can only be used in the Android app.');
            const answer = JSON.parse(b.setPushSender(text));
            if (!answer.ok) throw new Error(answer.error || 'The key could not be saved.');
            setFlash('success', `Push key imported (${answer.email}).`);
            scheduleSync(500);
            return;
        }
        if (action === 'remove_key') {
            const b = bridgeWith('clearPushSender');
            if (b) b.clearPushSender();
            setFlash('success', 'Push key removed.');
            return;
        }
        if (action === 'save_link') {
            const link = field(post.download_link);
            if (link && !/^https?:\/\/\S+$/i.test(link)) throw new Error('Enter a link that starts with https://');
            const web = field(post.web_link);
            if (web && !/^https:\/\/\S+$/i.test(web)) throw new Error('Enter a web app link that starts with https://');
            setItem(KEYS.link, link || null);
            setItem(KEYS.webLink, web || null);
            setFlash('success', 'Saved.');
            return;
        }
        const memberId = window.App.toInt(post.member_id);
        const member = memberId ? DB.one('SELECT id, full_name, phone FROM members WHERE id = :id', { id: memberId }) : null;
        if (!member) throw new Error('That member was not found.');
        if (action === 'invite') {
            const code = await createInvite(member);
            lastInvite = { memberId: member.id, code, name: member.full_name, phone: member.phone || '' };
            inviteSheetPending = true;
            return;
        }
        if (action === 'unlink') {
            const snap = await withTimeout(fb.db.collection('ushers').where('memberId', '==', member.id).get(), NET_TIMEOUT_MS);
            const batch = fb.db.batch();
            snap.forEach((doc) => batch.delete(doc.ref));
            await withTimeout(batch.commit(), NET_TIMEOUT_MS);
            await window.App.Presence.drop(null, member.id);
            setFlash('success', `${member.full_name} was removed from the app.`);
            return;
        }
        if (action === 'test') {
            const r = await sendTest(member.id);
            if (!r.ok) throw new Error(r.error);
            setFlash('success', `Test notification sent to ${member.full_name}.`);
            return;
        }
        throw new Error('Unknown action.');
    }

    route('online/index', async ({ post }) => {
        let problem = '';
        let keep = {};
        if (post) {
            if (post.action !== 'invite') lastInvite = null;
            if (post.action !== 'leader_invite') lastLeaderInvite = null;
            try {
                await handleLeaderPost(post);
                if (post.action !== 'invite' && post.action !== 'leader_invite') return redirect('online/index');
            } catch (error) {
                console.warn(error);
                problem = error && error.keep ? error.message : plain(error);
                keep = (error && error.keep) || {};
            }
        }
        const flashed = takeFlash();
        const success = flashed.success && !post ? `<p class="notice-success" role="status">${esc(flashed.success)}</p>` : '';
        const header = `<div class="page-header"><h1>Online &amp; notifications</h1><p class="page-desc">Publish the schedule so ushers see their duties on their own phone and get a notification when you assign them.</p></div>`;
        const page = (body) => layout('Online & notifications', header + success + (flashed.error ? `<div class="notice-danger" role="alert"><p>${esc(flashed.error)}</p></div>` : '') + body);

        if (!config()) return page(sectionConfig(problem));
        try {
            await withTimeout(ensureFirebase(), NET_TIMEOUT_MS, 'Firebase could not be loaded. Check the internet connection.');
        } catch (error) {
            return page(`<div class="notice-danger" role="alert"><p>${esc(plain(error))}</p></div>`);
        }
        const user = currentUser();
        if (!user || memberUser(user)) {
            return page(sectionSignIn(problem, keep.email) + (configBuiltIn() ? '' : `<p class="form-help online-project">Firebase project: ${esc(config().projectId)}</p>`));
        }
        try {
            await readRole();
        } catch (error) {
            return page(`<div class="notice-danger" role="alert"><p>${esc(plain(error))}</p></div>
                <form method="post" data-action="online/index"><input type="hidden" name="action" value="sign_out"><button type="submit" class="button-ghost button-block">Sign out of the online account</button></form>`);
        }
        if (leader.role === 'unclaimed') {
            return page(`
    ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
    <section class="card online-card" aria-labelledby="online-claim-heading">
        <h2 class="card-heading" id="online-claim-heading">Make this the leader account</h2>
        <p>Signed in as <strong>${esc(user.email || '')}</strong>. The first account to do this becomes the ministry’s main leader account: only it can publish the schedule, invite ushers and send notifications.</p>
        <form method="post" data-action="online/index" data-confirm="${esc(user.email || 'This account')} becomes the main leader of the ministry. This can’t be changed in the app later." data-confirm-title="Make this the leader account?" data-confirm-ok="Yes, make it"><input type="hidden" name="action" value="claim">
            <button type="submit" class="button button-block" data-busy-label="Saving…">Make this the leader account</button></form>
        <form method="post" data-action="online/index"><input type="hidden" name="action" value="sign_out"><button type="submit" class="button-ghost button-block">Use another account</button></form>
    </section>`);
        }
        if (leader.role === 'other') {
            return page(`
    ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
    <section class="card online-card" aria-labelledby="online-join-leader-heading">
        <h2 class="card-heading" id="online-join-leader-heading">Join as a leader</h2>
        <p>Signed in as <strong>${esc(user.email || '')}</strong>. Enter the leader code the main leader gave you (Online &amp; notifications → Leaders → Add a leader).</p>
        <form method="post" data-action="online/index" novalidate>
            <div class="field"><label for="online-leader-code">Leader code</label>
                <input id="online-leader-code" name="code" value="${esc(keep.code || '')}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX"></div>
            <button type="submit" class="button button-block" name="action" value="leader_join" data-busy-label="Joining…">Join</button>
        </form>
    </section>
    <form method="post" data-action="online/index"><input type="hidden" name="action" value="sign_out"><button type="submit" class="button-ghost button-block">Use another account</button></form>`);
        }
        try {
            await withTimeout(dataReady(), NET_TIMEOUT_MS * 2);
        } catch (error) {
            console.warn(error);
            data.error = plain(error);
        }
        schedulePush(0);
        return page(await leaderSections(problem));
    });

    /* 1.11 (review N7): the new invite code opens in a sheet over the list, where the leader tapped,
       instead of a card at the top of the page that is off-screen. */
    let inviteSheetPending = false;
    document.addEventListener('ushering-render', () => {
        if (!inviteSheetPending) return;
        inviteSheetPending = false;
        if (!lastInvite || !/^#\/online\/index/.test(location.hash) || typeof window.App.openSheet !== 'function') return;
        const name = window.BoardCore ? window.BoardCore.niceName(lastInvite.name) : lastInvite.name;
        window.App.openSheet({ title: `Invite ${name}`, html: inviteBox(lastInvite.code, inviteText(lastInvite.code, lastInvite.name), 'Paste it in a message to them. They enter the code once in the app.'), className: 'online-invite-sheet' });
    });

    /* "Go to Setup" in the Publishing card opens the setup section and scrolls to it. */
    document.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-open-setup]');
        if (!btn) return;
        const setup = document.getElementById('online-setup');
        if (!setup) return;
        setup.open = true;
        const key = document.getElementById('online-push-heading') || setup;
        key.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    /* 1.30: the tabs, "Show all", the ⋮ of an usher and the Settings rows. */
    document.addEventListener('click', (event) => {
        const tab = event.target.closest('.online-tabs [data-filter-chip]');
        if (tab) pageView.tab = tab.getAttribute('data-filter-chip').replace('state=', '');
        const menu = event.target.closest('[data-usher-menu]');
        if (menu) openUsherMenu(menu);
        const all = event.target.closest('[data-ushers-all]');
        if (all) {
            pageView.all = true;
            const list = all.closest('.online-ushers');
            list.classList.add('is-all');
            const next = list.querySelector('.is-more button');
            if (next) next.focus({ preventScroll: true });
        }
    });
    document.addEventListener('toggle', (event) => {
        const key = event.target.dataset && event.target.dataset.fold;
        if (!key) return;
        if (event.target.open) pageView.folds.add(key);
        else pageView.folds.delete(key);
    }, true);
    let statusTimer = null;
    document.addEventListener('ushering-render', () => {
        clearTimeout(statusTimer);
        if (!/^#\/online\/index/.test(location.hash)) {
            pageView.tab = '';
            pageView.all = false;
            pageView.folds.clear();
            return;
        }
        /* "Publishing…" and "waiting to be sent" turn into the result by themselves. */
        const busyNow = () => leader.sync.running || (() => { try { return DB.sync.pendingCount() > 0; } catch (_) { return false; } })();
        let shown = '';
        const watch = () => {
            const box = document.getElementById('online-status');
            if (!box) return;
            const html = statusCardHtml();
            if (html !== shown && !box.querySelector('[data-submitting], [aria-busy="true"]') && !box.contains(document.activeElement)) {
                box.innerHTML = html;
                shown = html;
            }
            if (busyNow()) statusTimer = setTimeout(watch, 1500);
        };
        if (busyNow()) statusTimer = setTimeout(watch, 1500);
    });

    /* Invite card buttons (one listener for the whole app). */
    document.addEventListener('click', async (event) => {
        const sms = event.target.closest('[data-invite-sms]');
        const share = event.target.closest('[data-invite-share]');
        if (!sms && !share) return;
        const card = event.target.closest('[data-invite-text]');
        if (!card) return;
        const text = card.getAttribute('data-invite-text');
        if (sms) {
            const phone = card.getAttribute('data-invite-phone');
            if (typeof window.App.composeSms === 'function' && window.App.composeSms([phone], text)) return;
            location.href = 'sms:' + encodeURIComponent(phone) + '?body=' + encodeURIComponent(text);
            return;
        }
        await window.App.copy(text, { toast: 'Invite copied. Paste it in a message.' });
    });

    /* ============================================================= USHER */

    const usherMode = () => getItem(KEYS.mode) === 'usher';
    const usherInfo = () => getJson(KEYS.usher, null);

    /** The usher screens, without the leader's menu. */
    function usherPage(title, content, opts) {
        const o = opts || {};
        document.title = `${title} — Ushering Ministry`;
        document.body.className = 'recovery-page usher-page';
        if (window.App.UsherLang) document.documentElement.lang = window.App.UsherLang.lang() === 'tl' ? 'tl' : 'en';
        /* 1.11 (review N12): a chat shows the other person's name in the band, not a second big heading. */
        /* 1.37: the pages of the four tabs have the member's menu at the right (online-home.js). */
        const HOME = o.tab ? window.App.OnlineHome : null;
        document.body.classList.toggle('has-tabs', !!HOME);
        const band = o.hello
            ? `<img class="recovery-heart" src="assets/img/logo-heart.png" width="160" height="132" alt=""><h1 class="recovery-brand usher-band-title">${esc(o.hello)}</h1>`
            : o.bandTitle
            ? `<h1 class="recovery-brand usher-band-title">${esc(o.bandTitle)}${o.bandWho ? window.App.Presence.slot(o.bandWho, 'pr-band') : ''}</h1>${o.bandSub ? `<span class="usher-band-sub">${esc(o.bandSub)}</span>` : ''}`
            : `<img class="recovery-heart" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <p class="recovery-brand">Ushering Ministry</p>`;
        /* 1.17: the notification bell, top right of the band. */
        const bell = o.bell && window.App.OnlineBoard ? window.App.OnlineBoard.bellHtml('usher-band-bell') : '';
        return `
    <div class="recovery-screen usher-screen">
        <header class="recovery-band usher-band${o.bandTitle ? ' usher-band-chat' : ''}${bell ? ' has-bell' : ''}">
            ${o.back ? `<a class="recovery-up" href="#/${esc(o.back)}" data-back aria-label="${T('Back', 'Bumalik')}">${icon('up')}</a>` : ''}
            ${o.bandFace || ''}
            ${band}
            ${bell}
            ${HOME ? HOME.menuButton() : ''}
        </header>
        <main class="recovery-main usher-main" id="main-content">
            ${content}
        </main>
        ${HOME ? HOME.tabs(o.tab) : ''}
    </div>`;
    }

    function routeGuard(path) {
        if (usherMode()) {
            if (!path.startsWith('usher/')) return 'usher/home';
            if (path === 'usher/join' || path === 'usher/signin') return 'usher/home';
            return null;
        }
        /* A replacement link opened on a leader's phone. */
        if (path === 'usher/home') return Session.user ? 'proxies/index' : 'usher/join';
        /* 1.17: an announcement's notification on a leader's phone, and the other member screens. */
        const leaderPage = { 'usher/news': 'news/index', 'usher/inbox': 'inbox/index', 'usher/schedule': 'schedule/index', 'usher/ask': 'ask/index', 'usher/guide': 'guide/index', 'usher/new': 'guide/index', 'usher/answer': 'availability/index' }[path];
        if (leaderPage) return Session.user ? leaderPage : 'usher/join';
        return null;
    }

    /** Joins with an invite code: anonymous sign-in, then claim the invite. */
    async function joinWithCode(code) {
        await withTimeout(ensureFirebase(), NET_TIMEOUT_MS, 'No internet connection. Joining needs the internet once.');
        const auth = fb.auth;
        const db = fb.db;
        let user = currentUser();
        if (user && !memberUser(user)) { /* a member with a username keeps it, also with a new code */
            await auth.signOut();
            user = null;
        }
        if (!user) {
            const cred = await withTimeout(auth.signInAnonymously(), NET_TIMEOUT_MS);
            user = cred.user;
        }
        let invite;
        try {
            invite = await withTimeout(db.doc('invites/' + code).get({ source: 'server' }), NET_TIMEOUT_MS);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw new Error('That code was already used. Ask your leader for a new code.');
            throw error;
        }
        if (!invite.exists) throw new Error('That code is not right. Check it, or ask your leader for a new code.');
        const v = invite.data();
        if (v.claimedBy && v.claimedBy !== user.uid) throw new Error('That code was already used. Ask your leader for a new code.');
        const batch = db.batch();
        batch.update(db.doc('invites/' + code), { claimedBy: user.uid, claimedAt: serverTime() });
        batch.set(db.doc('ushers/' + user.uid), {
            memberId: v.memberId,
            memberName: v.memberName,
            code,
            joinedAt: serverTime(),
            pushToken: null,
            tokenAt: null,
            platform: bridgeWith('registerPush') ? 'android' : 'web',
            appVersion: appVersion(),
        });
        await withTimeout(batch.commit(), NET_TIMEOUT_MS);
        openAsMember(user.uid, v);
        return v;
    }

    /** This computer now shows this member's schedule. */
    function openAsMember(uid, v) {
        setJson(KEYS.usher, { uid, memberId: v.memberId, name: v.memberName, joinedAt: Date.now(), projectId: config().projectId });
        setItem(KEYS.mode, 'usher');
        setItem('ushering-online-saved-token', null);
        window.App.Settings.setUp();
        if (Session.user) Session.logout();
    }

    /** This computer no longer shows a member's schedule. */
    function closeMember() {
        setItem(KEYS.mode, null);
        setJson(KEYS.usher, null);
        setItem(KEYS.home, null);
        setItem('ushering-online-saved-token', null);
    }

    /** Android 13+ asks once whether the app may show notifications; then this computer's token is saved. */
    async function askNotifications() {
        try {
            if (typeof window.App.notificationStatus === 'function' && await window.App.notificationStatus() === 'denied') await window.App.requestNotifications();
        } catch (error) {
            console.warn(error);
        }
        await registerPush(false);
    }

    function appVersion() {
        const b = bridgeWith('appVersion');
        try { return b ? String(b.appVersion()) : 'web'; } catch (_) { return 'web'; }
    }

    /** Asks for this computer's push token and saves it on the usher's record. */
    let pushRegistering = null;
    function registerPush(force) {
        if (!usherMode() || !bridgeWith('registerPush')) return Promise.resolve(null);
        if (pushRegistering) return pushRegistering;
        pushRegistering = (async () => {
            const answer = await nativeCall('registerPush', [JSON.stringify(config()), !!force], 90000);
            if (!answer || !answer.ok) return answer;
            await ensureFirebase();
            const user = currentUser();
            const info = usherInfo();
            if (!user || !info || info.uid !== user.uid) return answer;
            const now = appVersion() + ':' + answer.token; /* 1.56: also after an update, so tokens has every phone */
            if (getItem('ushering-online-saved-token') !== now || force) {
                await window.App.MemberAccount.saveToken(user.uid, answer.token);
                setItem('ushering-online-saved-token', now);
            }
            return answer;
        })().catch((error) => {
            console.warn(error);
            return { ok: false, error: plain(error) };
        }).finally(() => { pushRegistering = null; });
        return pushRegistering;
    }

    /** True when this computer's ushers/{uid} record is gone (the leader removed it). */
    async function usherRemoved() {
        try {
            const user = currentUser();
            if (!user) return true;
            const snap = await withTimeout(fb.db.doc('ushers/' + user.uid).get({ source: 'server' }), 10000);
            return !snap.exists;
        } catch (error) {
            return false;
        }
    }

    route('usher/join', async ({ post }) => {
        const flashed = takeFlash();
        let problem = flashed.error || '';
        let code = '';
        if (post) {
            code = normalizeCode(post.code);
            if (!config()) {
                problem = T('This copy of the app is not connected to the ministry’s online schedule yet. Ask your leader for the latest app.', 'Hindi pa nakakonekta ang app na ito sa online schedule ng ministry. Humingi sa leader mo ng pinakabagong app.');
            } else if (code.length !== 8) {
                problem = T('Enter the whole code: 8 letters and numbers.', 'Ilagay ang buong code: 8 na letra at numero.');
            } else {
                try {
                    await joinWithCode(code);
                    await askNotifications();
                    /* 1.56: right away, while it is still their first time (they may do it later). */
                    if (!window.App.MemberAccount.username()) return redirect('usher/account?first=1');
                    setFlash('success', T('Welcome! Your duties will show here.', 'Welcome! Dito lalabas ang mga duty mo.'));
                    return redirect('usher/home');
                } catch (error) {
                    console.warn(error);
                    problem = memberWords(plain(error));
                }
            }
        }
        /* 1.42: one card: where the code comes from, a large box, the button. A problem shows under the box. */
        return usherPage(T('Join as an usher', 'Sumali bilang usher'), `<div class="uh-home uh-join">
            <h1 class="recovery-title">${T('Join as an usher', 'Sumali bilang usher')}</h1>
            ${window.App.UsherLang ? window.App.UsherLang.switcher() : ''}
            <form method="post" data-action="usher/join" class="auth-form uh-card" novalidate>
                <label for="usher-code">${T('Type your invite code', 'I-type ang invite code mo')}</label>
                <p id="usher-code-help">${T('It is in the message your leader sent you, for example in Messenger.', 'Nasa mensahe ito na ipinadala ng leader mo, halimbawa sa Messenger.')}</p>
                <input id="usher-code" class="usher-code-input" type="text" name="code" value="${esc(code ? showCode(code) : '')}" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="12" placeholder="ABCD-1234" enterkeyhint="go" aria-describedby="${problem ? 'usher-code-error ' : ''}usher-code-help"${problem ? ' aria-invalid="true"' : ''}>
                ${problem ? `<p class="auth-error" id="usher-code-error" role="alert">${icon('alert')}<span>${esc(problem)}</span></p>` : ''}
                <button type="submit" class="button button-block" data-busy-label="${T('Joining…', 'Sumasali…')}">${T('Join', 'Sumali')}</button>
                <p class="uh-aside">${T('You only do this once on this computer. It needs the internet.', 'Isang beses mo lang ito gagawin sa phone na ito. Kailangan ng internet.')}</p>
            </form>
            <p class="uh-join-foot">${T('No code yet? Ask your leader for one.', 'Wala ka pang code? Humingi sa leader mo.')}</p>
            ${window.App.MemberAccount.joinLink()}
            <a class="button-ghost button-block" href="#/auth/login" data-replace>${T('I’m a leader: sign in', 'Leader ako: mag-sign in')}</a></div>`, { back: 'auth/login' });
    }, { public: true });

    /** What a member can do about a duty, as the box with its buttons: { html, conflict }. */
    function dutyActions(a, ctx) {
        const { events, answers, leaderKey, requests, people, replies } = ctx;
        const ev = events.get(a.eventId);
        const cancelled = isCancelled(a, ev);
        /* 1.11 (review N1): assigned, but the usher said they can't come: say so on the duty itself. */
        const answer = answers && answers.get(Number(a.eventId));
        /* 1.14: on the service day the member finds their own replacement, right here (online-proxy.js). */
        const inEvent = new Set((ev && Array.isArray(ev.roster) ? ev.roster : []).map((x) => Number(x.memberId)));
        /* 1.21: before that day they accept or decline it (reply-core.js). */
        const reply = !cancelled && requests !== undefined && window.App.OnlineReply ? window.App.OnlineReply.core.dutyBox(a, replies, answers,
            (people || []).filter((p) => p.kind !== 'leader' && Number(p.key.slice(1)) !== Number(a.memberId) && !inEvent.has(Number(p.key.slice(1))))) : '';
        const proxy = reply || (!cancelled && requests !== undefined ? PX().dutyBox(a, requests, { people, leaderKey, inEvent }) : '');
        const conflict = !proxy && !cancelled && a.status === 'Assigned' && !!answer && answer.status === 'Unavailable';
        const chatHref = leaderKey ? `#/usher/chat?with=${encodeURIComponent(leaderKey)}` : '#/usher/chats';
        return {
            conflict,
            html: conflict ? `<div class="usher-conflict" role="note">
                    <p>${icon('alert')}<span>${T('You said you can’t serve on this day. Your leader still needs to find someone to take your place.', 'Sinabi mong hindi ka makakapag-serve sa araw na ito. Kailangan ka pang palitan ng leader mo.')}</span></p>
                    <a class="button-secondary button-block" href="${chatHref}">${icon('message')}<span class="button-label">${T('Message my leader', 'I-message ang leader ko')}</span></a>
                </div>` : proxy,
        };
    }

    const isCancelled = (a, ev) => a.eventStatus === 'Cancelled' || !!(ev && ev.status === 'Cancelled');

    function dutyCard(a, ctx) {
        const ev = ctx.events.get(a.eventId);
        const cancelled = isCancelled(a, ev);
        const team = ev && Array.isArray(ev.roster) ? ev.roster.filter((r) => r.memberId !== a.memberId) : [];
        const statusPill = cancelled ? `<span class="pill pill-danger">${T('Cancelled', 'Kanselado')}</span>`
            : (a.status === 'Served' ? `<span class="pill pill-ok">${T('Served', 'Nakapag-serve')}</span>`
                : (a.status === 'Did Not Serve' ? `<span class="pill pill-danger">${T('Did not serve', 'Hindi nakapag-serve')}</span>`
                    : (a.status === 'Replaced' ? `<span class="pill">${T('Replaced', 'May pumalit na')}</span>` : '')));
        const act = dutyActions(a, ctx);
        return `
            <li class="card usher-duty${cancelled ? ' is-cancelled' : ''}${act.conflict ? ' has-conflict' : ''}">
                <p class="usher-duty-date">${esc(relLabel(a.date))}</p>
                <h3 class="usher-duty-title">${esc(a.role)}${statusPill}</h3>
                <p class="usher-duty-when">${esc(a.eventType)} · ${esc(whenText(a))}</p>
                ${team.length ? `<p class="usher-duty-team"><span>${T('With:', 'Kasama:')}</span> ${team.map((t) => esc(window.BoardCore.niceName(t.name)) + ` <span class="usher-duty-team-role">(${esc(t.role)})</span>`).join(', ')}</p>` : ''}
                ${act.html}
            </li>`;
    }

    /** The past duties that Home lists, newest first. */
    const pastDuties = (duties) => duties.filter((d) => d.date < todayIso()).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10);

    /**
     * This member's duties and the services of those that are shown: the coming ones and the last ones.
     * comingJob = online-avail.js comingEvents() when the page loads them anyway: those are not asked for one by one.
     */
    async function loadDuties(info, comingJob) {
        const db = fb.db;
        let snap;
        try {
            snap = await withTimeout(db.collection('assignments').where('memberId', '==', info.memberId).get(), 12000);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw error;
            snap = await db.collection('assignments').where('memberId', '==', info.memberId).get({ source: 'cache' });
        }
        const duties = [];
        snap.forEach((doc) => duties.push(Object.assign({ id: doc.id }, doc.data())));
        const eventIds = [...new Set(duties.filter((d) => d.date >= todayIso()).concat(pastDuties(duties)).map((d) => d.eventId))];
        const coming = new Map();
        const comingSnap = comingJob ? await comingJob.catch(() => null) : null;
        if (comingSnap) comingSnap.forEach((doc) => coming.set(Number(doc.id), doc.data()));
        const events = new Map();
        await Promise.all(eventIds.map(async (id) => {
            if (coming.has(Number(id))) { events.set(id, coming.get(Number(id))); return; }
            try {
                const ev = await withTimeout(db.doc('events/' + id).get(), 8000);
                if (ev.exists) events.set(id, ev.data());
            } catch (_) {
                try {
                    const ev = await db.doc('events/' + id).get({ source: 'cache' });
                    if (ev.exists) events.set(id, ev.data());
                } catch (__) { /* not cached */ }
            }
        }));
        return { duties, events, fromCache: snap.metadata && snap.metadata.fromCache };
    }

    async function notificationRow() {
        if (!bridgeWith('registerPush')) return '';
        const status = typeof window.App.notificationStatus === 'function' ? await window.App.notificationStatus() : 'granted';
        let pushState = {};
        try { pushState = JSON.parse(window.AndroidBridge.pushStatus()); } catch (_) { /* older app */ }
        if (pushState.playServices === false) {
            return `<div class="notice-warn" role="status"><p>${T('This computer has no Google Play services, so it can’t get notifications. Open the app to see your duties.', 'Walang Google Play services ang phone na ito, kaya hindi ito makakatanggap ng notification. Buksan ang app para makita ang mga duty mo.')}</p></div>`;
        }
        if (status !== 'granted') {
            return `<div class="notice-warn usher-notify" role="status"><p>${T('Turn on notifications to hear when you’re assigned.', 'I-on ang notifications para malaman mo kapag na-assign ka.')}</p>
                <button type="button" class="button button-block" data-usher-notify="${esc(status)}">${icon('bell')}<span class="button-label">${status === 'blocked' ? T('Open notification settings', 'Buksan ang notification settings') : T('Turn on notifications', 'I-on ang notifications')}</span></button></div>`;
        }
        if (!pushState.token) {
            return `<div class="notice-warn usher-notify" role="status"><p>${T('Notifications are not set up yet', 'Hindi pa naka-set up ang notifications')}${pushState.lastError ? ': ' + esc(pushState.lastError.replace(/^[^:]*: /, '')) : '.'}</p>
                <button type="button" class="button-secondary button-block" data-usher-push-retry>${icon('refresh')}<span class="button-label">${T('Try again', 'Subukan ulit')}</span></button></div>`;
        }
        return '';
    }

    /** Everything Home shows. All of it is asked for at once (1.49), and each thing only once. */
    async function loadHome(info) {
        const App = window.App;
        const RP = App.OnlineReply ? App.OnlineReply.core : null;
        const chat = App.OnlineChat;
        const jobs = {
            coming: AV().comingEvents(), answers: AV().loadAnswers(info),
            chats: chat ? chat.unreadChats() : Promise.resolve([]), people: chat ? chat.loadDirectory() : Promise.resolve([]),
        };
        jobs.shared = App.OnlineBoard.loadShared(jobs.coming);
        const dutiesJob = loadDuties(info, jobs.coming);
        /* One that fails is handled where it is used; another may have ended the page by then. */
        Object.values(jobs).concat(dutiesJob).forEach((job) => job.catch(() => {}));
        const [{ duties, events, fromCache }, answers, requests, replies, people, chats] = await Promise.all([dutiesJob, jobs.answers.catch(() => new Map()), PX().loadToday(),
            RP ? RP.load() : null, jobs.people.catch(() => []), jobs.chats.catch(() => [])]);
        /* 1.17: the newest announcement and the live board of the next service (online-board.js). */
        const shared = await App.OnlineBoard.usherHome(info, duties, events, requests, answers, jobs).catch((e) => { console.warn(e); return null; });
        const open = await AV().countOpen(info, duties.filter((d) => d.date >= todayIso()), replies, jobs).catch((e) => { console.warn(e); return 0; });
        App.OnlineHome.setBadges({ messages: chats.length, answer: open });
        return { duties, events, fromCache, answers, requests, replies, people, shared, badges: { messages: chats.length, answer: open } };
    }

    /*
     * 1.49: the app opens with what Home showed last, while the schedule is loaded again. The data is kept, not
     * the page: "tomorrow" is worked out again. online-home.js turns the buttons off until the new one is there.
     */
    function keepHome(info, x) {
        const now = usherInfo();
        if (!usherMode() || !now || now.uid !== info.uid) return; // left the schedule meanwhile
        const BC = window.BoardCore;
        try {
            const duties = x.duties.filter((d) => d.date >= todayIso()).concat(pastDuties(x.duties));
            localStorage.setItem(KEYS.home, JSON.stringify(BC.pack({ v: 1, uid: info.uid, day: todayIso(), at: Date.now(), bell: window.App.OnlineBoard._bell.count,
                faces: window.App.OnlineBoard.faces(), x: Object.assign({}, x, { duties, people: x.people.filter((p) => p.kind === 'leader') }) })));
        } catch (error) {
            console.warn(error); // full: the next start loads first, as before
            setItem(KEYS.home, null);
        }
    }

    /** Home from the saved copy, or '' when there is none that can be used. */
    function savedHome(info) {
        try {
            const kept = window.BoardCore.unpack(getJson(KEYS.home, null));
            if (!kept || kept.v !== 1 || kept.uid !== info.uid || Date.now() - kept.at > 14 * 86400000) return '';
            const x = kept.x;
            if (kept.day !== todayIso()) x.requests = new Map();
            x.shared.events = x.shared.events.filter((e) => e.date >= todayIso());
            window.App.OnlineBoard.faces(kept.faces);
            window.App.OnlineBoard._bell.count = kept.bell;
            window.App.OnlineHome.setBadges(x.badges);
            return homeBody(info, x, null, '', true);
        } catch (error) {
            console.warn(error);
            return '';
        }
    }

    /** The page itself, from what loadHome() gave. notify = notificationRow(); saved = from the saved copy. */
    function homeBody(info, x, query, notify, saved) {
        const H = window.App.OnlineHome;
        const RP = window.App.OnlineReply ? window.App.OnlineReply.core : null;
        const { duties, events, fromCache, answers, requests, replies, people, shared } = x;
        const today = todayIso();
        const upcoming = duties.filter((d) => d.date >= today).sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
        const past = pastDuties(duties);
        const lead = people.find((p) => p.kind === 'leader');
        const leaderKey = lead ? lead.key : '';
        const board = shared ? window.App.OnlineBoard.homeParts(info, shared, requests) : null;
        const wanted = field(query && query.proxy);
        const known = shared && shared.known;
        const ctx = { events, answers, leaderKey, requests, people, replies };
        const replyOf = (d) => (replies ? replies.replies.get(String(d.id)) : null);
        const standing = (d) => H.standing(d, replyOf(d), answers.get(Number(d.eventId)), d.date === today && requests ? requests.get(String(d.id)) : null, isCancelled(d, events.get(d.eventId)));

        /* The dark card: the next duty that is still this member's. */
        const next = upcoming.find((d) => (d.status === 'Assigned' || d.status === 'Served') && !isCancelled(d, events.get(d.eventId)));
        let top = H.noDuty() + window.App.MyServing.slot('home');
        if (next) {
            const st = standing(next);
            const word = replyOf(next) || answers.get(Number(next.eventId));
            const view = board ? board.view(Number(next.eventId)) : {};
            top = H.hero({
                d: next, st, ev: view.ev || events.get(next.eventId), board: view.board, box: dutyActions(next, ctx).html,
                sent: next.date > today && !st.none && word && (word.status === 'accepted' || word.status === 'declined' || word.by === 'member') ? !!word.at : null,
            });
        }

        /* What else needs this member: posts that others declined, and their own other duties without an answer. */
        const row = (d) => {
            const st = standing(d);
            const none = st.none && replies;
            const has = String(d.id) === wanted;
            return { none, html: H.line(none ? 'clock' : 'calendar', none ? T('Another duty to answer', 'May isa ka pang duty na sasagutin') : esc(d.role),
                `${none ? esc(d.role) + ' · ' : ''}${esc(H.day(d.date))}${none ? '' : ` · ${st.text}`}`, `<ul class="usher-duties">${dutyCard(d, ctx)}</ul>`, { open: has || d.date === today }) };
        };
        const others = upcoming.filter((d) => d !== next).map(row);
        const calls = RP && replies ? Array.from(replies.calls.values()).sort((a, b) => a.date.localeCompare(b.date)).map((c) => {
            const card = RP.callList({ replies: replies.replies, calls: new Map([[c.id, c]]) }, duties, wanted, known);
            const offered = c.willing && c.willing['m' + Number(info.memberId)];
            return card ? H.line('members', offered ? T('You offered to take a post', 'Sinabi mong puwede kang pumalit') : T('Can you take someone’s place?', 'Puwede ka bang pumalit?'),
                `${esc(c.role)} · ${esc(H.day(c.date))} · ${T('for', 'para kay')} ${esc(window.BoardCore.niceName(c.memberName))}`, card, { open: c.id === wanted }) : '';
        }).filter(Boolean) : [];
        const needed = calls.concat(others.filter((x) => x.none).map((x) => x.html));
        const rest = others.filter((x) => !x.none).map((x) => x.html);
        const section = (title, list) => (list.length ? `<section><div class="dash-section-head"><h2>${title}</h2><span class="uh-aside">${list.length}</span></div><div class="uh-card">${list.join('')}</div></section>` : '');
        return `
            ${fromCache ? H.updated(true) : ''}
            ${top}
            ${fromCache ? '' : (saved ? H.updating() : H.updated(false))}
            ${window.App.OnlineGuide.newCard()}
            ${PX().usherList(info, requests && window.BoardCore.liveRequests(requests, known), duties, wanted, people, replies)}
            ${notify}
            ${section(T('You are needed here too', 'Kailangan ka rin dito'), needed)}
            ${section(T('Your other duties', 'Iba mo pang duty'), rest)}
            ${board ? board.top : ''}
            ${past.length ? `<details class="usher-past"><summary>${T('Earlier duties', 'Mga nakaraang duty')}</summary><ul class="usher-duties">${past.map((d) => dutyCard(d, { events })).join('')}</ul></details>` : ''}`;
    }

    /**
     * 1.37: Home answers three things without scrolling: when and where, which post and with whom, and what is
     * still to be answered. The display is in online-home.js; what is loaded and sent is as before.
     */
    route('usher/home', async ({ query }) => {
        const info = usherInfo();
        if (!info || !config()) {
            setItem(KEYS.mode, null);
            return redirect('usher/join');
        }
        const H = window.App.OnlineHome;
        const hello = `Hi${info.name ? ', ' + H.first(info.name) : ''}!`;
        const page = (html) => usherPage('Home', html, { bell: true, tab: 'home', hello });
        const flashed = takeFlash();
        const loaded = H.skeleton(page, 'usher/home', 'home', '', query && query.proxy ? null : () => savedHome(info));
        let body = '';
        try {
            await withTimeout(ensureFirebase(), 15000, T('The schedule could not be loaded. Check the internet connection.', 'Hindi ma-load ang schedule. Tingnan ang internet connection.'));
            const user = currentUser();
            if (!user || user.uid !== info.uid) {
                closeMember();
                setFlash('error', T('This computer was signed out of the schedule. Sign in with your username, or ask your leader for a new code.', 'Na-sign out ang phone na ito sa schedule. Mag-sign in gamit ang username mo, o humingi sa leader mo ng bagong code.'));
                return redirect('usher/join');
            }
            PX().stopWatch();
            const x = await loadHome(info);
            PX().watchHome(info, x.duties, x.requests, x.replies);
            body = window.App.MemberAccount.reminder() + homeBody(info, x, query, await notificationRow());
            if (!x.fromCache && x.shared && x.shared.known) setTimeout(() => keepHome(info, x), 500);
        } catch (error) {
            console.warn(error);
            if (error && error.code === 'permission-denied' && await usherRemoved()) {
                closeMember();
                setFlash('error', T('Your leader removed this computer from the schedule. Ask for a new code to join again.', 'Inalis ng leader mo ang phone na ito sa schedule. Humingi ng bagong code para makasali ulit.'));
                return redirect('usher/join');
            }
            body = H.failed(plain(error));
        } finally {
            loaded();
        }
        return page(`<div class="uh-home" data-uh-page="home">
            ${flashed.success ? `<p class="notice-success" role="status">${esc(flashed.success)}</p>` : ''}
            ${flashed.error ? `<p class="auth-error" role="alert">${icon('alert')}<span>${esc(flashed.error)}</span></p>` : ''}
            ${body}
        </div>`);
    }, { public: true });

    route('usher/leave', async () => {
        try {
            await withTimeout(ensureFirebase(), 10000);
            const user = currentUser();
            if (user) {
                await window.App.Presence.forget();
                await window.App.Settings.sync();
                try { await window.App.MemberAccount.leave(user.uid); } catch (e) { console.warn(e); }
                await fb.auth.signOut();
            }
        } catch (error) {
            console.warn(error);
        }
        closeMember();
        window.App.Settings.forget();
        window.App.Profiles.forget();
        window.App.MyServing.forget();
        return redirect('auth/login');
    }, { public: true, post: true });

    document.addEventListener('click', async (event) => {
        if (event.target.closest('[data-usher-refresh]')) {
            window.App.rerender();
            return;
        }
        const retry = event.target.closest('[data-usher-push-retry]');
        if (retry) {
            retry.disabled = true;
            const answer = await registerPush(true);
            if (answer && !answer.ok && typeof window.App.toast === 'function') window.App.toast(answer.error || T('Not yet.', 'Hindi pa.'), { kind: 'error' });
            window.App.rerender();
            return;
        }
        const notify = event.target.closest('[data-usher-notify]');
        if (notify) {
            if (notify.getAttribute('data-usher-notify') === 'blocked') {
                const b = bridgeWith('openAppSettings');
                if (b) b.openAppSettings('notifications');
                return;
            }
            const status = await window.App.requestNotifications();
            if (status === 'granted') await registerPush(false);
            window.App.rerender();
        }
    });

    /* ----------------------------------------------------------- startup */

    function pushArrived() {
        if (!usherMode() || !window.App.currentRoute) return;
        const path = window.App.currentRoute().path;
        /* 1.38: Sagot too, but not while the member is filling something in. */
        const filling = document.querySelector('.sheet, .usher-away-add[open]') || (window.App.OnlineReply && window.App.OnlineReply.core.busy());
        if (path === 'usher/home' || (path === 'usher/answer' && !filling)) window.App.rerender();
    }

    const coreResumed = window.App.appResumed;
    function appResumed() {
        if (typeof coreResumed === 'function') coreResumed();
        if (usherMode()) {
            registerPush(false);
            pushArrived();
        } else if (Session.user && onlineEnabled()) {
            schedulePush(1000);
            scheduleSync(3000);
        }
    }

    function start() {
        if (usherMode()) {
            setTimeout(() => { registerPush(false); }, 1500);
        } else {
            /* 1.50: only once the data is open. Before, a second window of the leader app also listened, without data. */
            document.addEventListener('ushering-open', () => {
                if (!onlineEnabled() || !config()) return;
                setTimeout(() => {
                    if (Session.user) {
                        schedulePush(0);
                        scheduleSync(0);
                    }
                }, 4000);
            }, { once: true });
        }
        /* Keep the shared schedule coming in while a leader is signed in to the app. */
        setInterval(() => {
            /* 1.53: also what could not be sent the last time. */
            if (!usherMode() && Session.user && onlineEnabled() && config() && (!data.unsubscribe || DB.sync.pendingCount())) schedulePush(0);
        }, 60000);
        window.addEventListener('online', () => {
            if (!usherMode() && Session.user && onlineEnabled()) {
                schedulePush(200);
                scheduleSync(2000);
            }
        });
        setInterval(() => {
            if (navigator.onLine !== false && data.unsubscribe && !data.error) markSeen();
        }, 60000);
        window.addEventListener('offline', () => {
            if (data.unsubscribe && !data.error) markSeen();
            drawOffline();
        });
        window.addEventListener('online', drawOffline);
        document.addEventListener('ushering-render', drawOffline);
        setInterval(drawOffline, 5000);
        /* 1.53: a change made just before leaving the app goes out now, not when it is opened again. */
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden' && !usherMode() && Session.user && data.unsubscribe && DB.sync.pendingCount()) schedulePush(0);
        });
    }

    Object.assign(window.App, {
        routeGuard,
        afterSave,
        nativeResult,
        pushArrived,
        appResumed,
        Online: {
            config, parseGoogleServices, ensureFirebase, syncNow, buildSnapshot, computeNotices, messageFor,
            normalizeCode, newCode, usherMode, leader, registerPush,
            seenText, pushData, dataReady, adoptShared, data, deviceId,
            /* For online-avail.js (1.7). */
            internals: {
                fb, realtime, currentUser, usherInfo, withTimeout, serverTime, plain, fmt, todayIso, addDays, whenText,
                usherPage, nativeCall, bridgeWith, readRole, isLeaderRole, leaderRole: () => leader.role, onlineEnabled, getItem, setItem,
                getJson, setJson, scopeKey, appVersion, deviceId, refreshAfterRemote, scheduleSync, NET_TIMEOUT_MS,
                memberUser, openAsMember, askNotifications, dataShared, createInvite, inviteText, showCode, notificationRow, loadDuties, dutyActions, memberWords,
            },
        },
    });
    start();
})();
