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
 */
(function () {
    'use strict';

    const APP_VERSION = 'web-1.9';
    const VERSION_KEY = 'usher-web-version';
    const REASONS = ['Work', 'Sick', 'Out of town', 'Family', 'Other'];
    const NOTE_MAX = 120;
    const DAYS_AHEAD = 60;
    const MAX_AWAY_DAYS = 120;
    const TEXT_MAX = 1000;
    const KEY = /^[ml][A-Za-z0-9]{1,40}$/;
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
    let screen = 'home';
    let installPrompt = null;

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

    /* ---------------------------------------------------------------- relay */

    /** Asks the relay (Cloudflare Worker) to send a notification. Never throws: → { ok, ... } */
    async function callRelay(type, id, extra) {
        try {
            const { auth, db } = ensureFirebase();
            const snap = await withTimeout(db.doc('config/relay').get(), 8000);
            const url = snap.exists ? String(snap.data().url || '').trim().replace(/\/+$/, '') : '';
            if (!url) return { ok: false, error: 'no-relay' };
            const user = auth.currentUser;
            if (!user) return { ok: false, error: 'not-signed-in' };
            const token = await user.getIdToken();
            const res = await withTimeout(fetch(url + '/notify', {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify(Object.assign({ type, id }, extra || {})),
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
                <legend>Why can’t you serve?</legend>
                ${REASONS.map((r, i) => `<label class="radio-row"><input type="radio" name="reason_pick" value="${esc(r)}" id="${prefix}-r${i}"${curPick === r ? ' checked' : ''}><span>${esc(r)}</span></label>`).join('')}
            </fieldset>
            <label for="${prefix}-note">Details (optional)</label>
            <input id="${prefix}-note" class="text-input" type="text" name="note" maxlength="${NOTE_MAX}" value="${esc(curNote)}" autocomplete="off" placeholder="e.g. night shift">`;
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

    async function availabilityHtml(info) {
        try {
            const { db } = ensureFirebase();
            const today = todayIso();
            const until = addDays(today, DAYS_AHEAD);
            const [evSnap, avSnap, awaySnap] = await Promise.all([
                getQuiet(db.collection('events').where('date', '>=', today).where('date', '<=', until).orderBy('date').limit(40)),
                getQuiet(db.collection('availability').where('memberId', '==', info.memberId)),
                getQuiet(db.collection('away').where('memberId', '==', info.memberId)),
            ]);
            const answers = new Map();
            avSnap.forEach((d) => { const v = d.data(); answers.set(Number(v.eventId), v); });
            const events = [];
            evSnap.forEach((d) => {
                const v = d.data();
                if (v.status === 'Cancelled' || v.status === 'Completed') return;
                events.push(Object.assign({ id: Number(d.id) }, v));
            });
            const aways = [];
            awaySnap.forEach((d) => { const v = d.data(); if (v.to >= today) aways.push(Object.assign({ id: d.id }, v)); });
            aways.sort((a, b) => a.from.localeCompare(b.from));

            const card = (e) => {
                const a = answers.get(e.id);
                const state = a ? (a.status === 'Unavailable' ? 'no' : 'yes') : 'none';
                const pill = state === 'yes' ? '<span class="pill pill-ok">Available</span>'
                    : (state === 'no' ? '<span class="pill pill-danger">Can’t serve</span>' : '<span class="pill pill-muted">Not answered</span>');
                const locked = a && a.by === 'leader';
                const p = 'av-' + e.id;
                const when = [shortDate(e.date), timeText(e.start), e.venue].filter(Boolean).join(' · ');
                return `
                <li class="card avail-item" id="${p}">
                    <p class="duty-date">${esc(dayText(e.date))}</p>
                    <h3 class="duty-title">${esc(e.type || 'Service')} ${pill}</h3>
                    <p class="duty-when">${esc(when)}</p>
                    ${a && a.status === 'Unavailable' && a.reason ? `<p class="avail-reason">Reason: ${esc(a.reason)}</p>` : ''}
                    ${locked ? '<p class="avail-lock">Set by your leader. Talk to your leader if this needs to change.</p>' : `
                    <div class="avail-actions">
                        <button type="button" class="${state === 'yes' ? 'button' : 'button-secondary'} button-block" data-act="can-serve" data-event="${e.id}" aria-pressed="${state === 'yes'}">I can serve</button>
                        <details class="avail-cant">
                            <summary class="${state === 'no' ? 'button' : 'button-secondary'} button-block">${state === 'no' ? 'Change reason' : 'I can’t serve…'}</summary>
                            <form class="form avail-form" data-form="cant" data-event="${e.id}" novalidate>
                                ${reasonPicker(p, a && a.status === 'Unavailable' ? a.reason : '')}
                                <button type="submit" class="button button-block">Send to my leaders</button>
                            </form>
                        </details>
                    </div>`}
                </li>`;
            };
            const awayRow = (w) => `
                <li class="card away-row">
                    <div><strong>${esc(shortDate(w.from))}${w.to !== w.from ? ' – ' + esc(shortDate(w.to)) : ''}</strong>
                        <p class="help">${esc(w.reason || '')}</p></div>
                    <button type="button" class="button-ghost" data-act="away-remove" data-id="${esc(w.id)}">Remove</button>
                </li>`;
            return `
                <h2 class="section" id="availability">Can you serve?</h2>
                <p class="help">Tell your leaders ahead of time. They get a notification right away.</p>
                ${events.length ? `<ul class="duties avail">${events.map(card).join('')}</ul>` : '<p class="empty">No upcoming services yet.</p>'}
                <h2 class="section">Days you’re away</h2>
                ${aways.length ? `<ul class="duties away">${aways.map(awayRow).join('')}</ul>` : '<p class="help">Going out of town? Add the days once and every service in them is marked “can’t serve”.</p>'}
                <details class="card away-add">
                    <summary class="button-secondary button-block">Add days I’m away</summary>
                    <form class="form avail-form" data-form="away" novalidate>
                        <label for="away-from">From</label><input id="away-from" class="text-input" type="date" name="from" min="${today}" value="${today}" required>
                        <label for="away-to">To</label><input id="away-to" class="text-input" type="date" name="to" min="${today}" value="${today}" required>
                        ${reasonPicker('away', '')}
                        <button type="submit" class="button button-block">Send to my leaders</button>
                    </form>
                </details>`;
        } catch (error) {
            console.warn(error);
            return `<h2 class="section">Can you serve?</h2><p class="notice notice-warn" role="status">${esc(plain(error))}</p>`;
        }
    }

    async function saveAnswer(info, eventId, status, reason) {
        const { db } = ensureFirebase();
        if (!Number.isSafeInteger(eventId) || eventId <= 0) throw new Error('That service was not found.');
        if (status === 'Unavailable' && !reason) throw new Error('Choose why you can’t serve.');
        const ref = db.doc('availability/' + avId(eventId, info.memberId));
        const ev = await getQuiet(db.doc('events/' + eventId));
        if (!ev.exists) throw new Error('That service was not found. Tap Refresh.');
        let old = null;
        try { old = await getQuiet(ref); } catch (_) { /* not answered yet */ }
        if (old && old.exists && old.data().by === 'leader') throw new Error('Your leader already set this one. Talk to your leader if it needs to change.');
        const e = ev.data();
        const online = await commit(ref.set({
            eventId, memberId: info.memberId, memberName: info.name || '', date: e.date, eventType: e.type || '',
            status, reason: status === 'Unavailable' ? reason : null, by: 'member', fromAway: null, at: ts(),
        }));
        if (!online) return { kind: 'ok', text: 'Saved on this phone. It will be sent when you are online.' };
        const sent = await callRelay('availability', avId(eventId, info.memberId));
        return { kind: 'ok', text: sent.ok ? 'Sent to your leaders.' : 'Saved. Your leaders will see it in their app.' };
    }

    async function saveAway(info, from, to, reason) {
        const re = /^\d{4}-\d{2}-\d{2}$/;
        to = to || from;
        if (!re.test(from) || !re.test(to)) throw new Error('Choose the first and last day.');
        if (to < from) throw new Error('The last day is before the first day.');
        if (to < todayIso()) throw new Error('Those days are already over.');
        if (addDays(from, MAX_AWAY_DAYS) < to) throw new Error('Choose ' + MAX_AWAY_DAYS + ' days or fewer.');
        if (!reason) throw new Error('Choose why you can’t serve.');
        const { db } = ensureFirebase();
        const awayRef = db.collection('away').doc();
        const [evSnap, mine] = await Promise.all([
            getQuiet(db.collection('events').where('date', '>=', from).where('date', '<=', to)),
            getQuiet(db.collection('availability').where('memberId', '==', info.memberId)),
        ]);
        const locked = new Set();
        mine.forEach((d) => { const v = d.data(); if (v.by === 'leader') locked.add(Number(v.eventId)); });
        const batch = db.batch();
        batch.set(awayRef, { memberId: info.memberId, memberName: info.name || '', from, to, reason, at: ts() });
        evSnap.forEach((d) => {
            const v = d.data();
            const eventId = Number(d.id);
            if (v.status === 'Cancelled' || v.status === 'Completed' || locked.has(eventId)) return;
            batch.set(db.doc('availability/' + avId(eventId, info.memberId)), {
                eventId, memberId: info.memberId, memberName: info.name || '', date: v.date, eventType: v.type || '',
                status: 'Unavailable', reason, by: 'member', fromAway: awayRef.id, at: ts(),
            });
        });
        const online = await commit(batch.commit());
        if (!online) return { kind: 'ok', text: 'Saved on this phone. It will be sent when you are online.' };
        const sent = await callRelay('away', awayRef.id);
        return { kind: 'ok', text: sent.ok ? 'Sent to your leaders.' : 'Saved. Your leaders will see it in their app.' };
    }

    async function removeAway(info, id) {
        if (!/^[A-Za-z0-9]{1,40}$/.test(id)) throw new Error('Not found.');
        const { db } = ensureFirebase();
        const away = await getQuiet(db.doc('away/' + id));
        if (!away.exists || Number(away.data().memberId) !== Number(info.memberId)) throw new Error('Not found. Tap Refresh.');
        const mine = await getQuiet(db.collection('availability').where('memberId', '==', info.memberId));
        const batch = db.batch();
        mine.forEach((d) => { const v = d.data(); if (v.fromAway === id && v.by === 'member') batch.delete(d.ref); });
        batch.delete(away.ref);
        const online = await commit(batch.commit());
        return { kind: 'ok', text: online ? 'Removed.' : 'Removed on this phone. It will be sent when you are online.' };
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
        return chats;
    }
    const unreadOf = (c, key) => !!(c.last && c.last.from && c.last.from !== key && millis(c.last.at) > millis(c.read && c.read[key]));

    async function messagesButton(info) {
        let n = 0;
        try { n = (await loadChats(myKey(info))).filter((c) => unreadOf(c, myKey(info))).length; } catch (_) { /* offline */ }
        return `<a class="button-secondary button-block messages-button" href="#chats">Messages${n ? ` <span class="chat-badge" aria-label="${n} new">${n}</span>` : ''}</a>`;
    }

    function stopLive() {
        if (live.unsub) { try { live.unsub(); } catch (_) { /* gone */ } }
        live.unsub = null;
        live.chatId = null;
    }

    async function chatsScreen(info) {
        stopLive();
        render('<p class="loading">Loading messages…</p>');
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
        const nameOf = (c) => {
            const other = c.members.find((k) => k !== key);
            const p = people.find((x) => x.key === other);
            return { other, name: (p && p.name) || (c.names && c.names[other]) || 'Someone' };
        };
        const rows = chats.map((c) => {
            const { other, name } = nameOf(c);
            const unread = unreadOf(c, key);
            const last = c.last ? (c.last.from === key ? 'You: ' : '') + c.last.text : '';
            return `<li><a class="card chat-row${unread ? ' is-unread' : ''}" href="#chat=${esc(other)}">
                <span class="chat-avatar" aria-hidden="true">${esc(initials(name))}</span>
                <span class="chat-row-main"><strong>${esc(niceName(name))}</strong><span class="chat-last">${esc(last)}</span></span>
                <span class="chat-time">${esc(clockText(millis(c.last && c.last.at)))}${unread ? '<span class="chat-dot" aria-label="New message"></span>' : ''}</span></a></li>`;
        }).join('');
        const talked = new Set(chats.map((c) => nameOf(c).other));
        const pick = people.map((p) => `<li><a class="card chat-row chat-person" href="#chat=${esc(p.key)}" data-name="${esc(p.name.toLowerCase())}">
                <span class="chat-avatar" aria-hidden="true">${esc(initials(p.name))}</span>
                <span class="chat-row-main"><strong>${esc(niceName(p.name))}</strong><span class="chat-last">${p.kind === 'leader' ? 'Leader' : 'Usher'}${talked.has(p.key) ? ' · you have a chat' : ''}</span></span></a></li>`).join('');
        render(`
            <a class="back-link" href="#">‹ Your duties</a>
            <h1 class="title">Messages</h1>
            ${problem ? `<p class="notice notice-danger" role="alert">${esc(problem)}</p>` : ''}
            ${rows ? `<ul class="duties chat-list" aria-label="Chats">${rows}</ul>` : '<p class="empty">No messages yet. Start a chat below.</p>'}
            <details class="card chat-new"${rows ? '' : ' open'}>
                <summary class="button-secondary button-block">New message</summary>
                ${people.length ? `<label class="sr-only" for="chat-search">Search</label>
                    <input id="chat-search" class="text-input" type="search" placeholder="Search by name" autocomplete="off">
                    <ul class="duties" id="chat-people">${pick}</ul>`
                    : '<p class="help">Nobody to message yet. People show up here once they use the app (the leader’s phone updates the list when it publishes).</p>'}
            </details>`);
    }

    function bubbles(list, key) {
        if (!list.length) return '<li class="chat-empty">Say hello! Your message goes straight to their phone.</li>';
        let lastDay = '';
        return list.map((m) => {
            const ms = millis(m.at) || Date.now();
            const day = new Date(ms).toDateString();
            const sep = day !== lastDay ? `<li class="chat-day">${esc(new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</li>` : '';
            lastDay = day;
            return `${sep}<li class="chat-msg${m.from === key ? ' is-mine' : ''}${m.pending ? ' is-pending' : ''}">
                <p class="chat-text">${esc(m.text)}</p>
                <span class="chat-meta">${esc(new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}${m.pending ? ' · sending…' : ''}</span></li>`;
        }).join('');
    }

    function markRead(chatId, key) {
        ensureFirebase().db.doc('chats/' + chatId).set({ read: { [key]: ts() } }, { merge: true }).catch(() => { /* not a chat yet */ });
    }

    function startLive(chatId, key) {
        if (live.chatId === chatId && live.unsub) return;
        stopLive();
        live.chatId = chatId;
        live.unsub = ensureFirebase().db.collection('chats').doc(chatId).collection('messages').orderBy('at').limitToLast(150)
            .onSnapshot({ includeMetadataChanges: true }, (snap) => {
                const log = document.getElementById('chat-log');
                if (!log || log.dataset.chatId !== chatId) { stopLive(); return; }
                const list = [];
                snap.forEach((d) => list.push(Object.assign({ pending: d.metadata.hasPendingWrites }, d.data({ serverTimestamps: 'estimate' }))));
                const nearBottom = !log.dataset.ready || log.scrollHeight - log.scrollTop - log.clientHeight < 120;
                log.innerHTML = bubbles(list, key);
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
            });
    }

    async function chatScreen(info, other) {
        const key = myKey(info);
        if (!KEY.test(other) || other === key) { location.hash = '#chats'; return; }
        const chatId = chatIdOf(key, other);
        if (live.chatId === chatId && document.getElementById('chat-log')) return;
        stopLive();
        render('<p class="loading">Loading…</p>');
        let people = [];
        let chat = null;
        try {
            await withTimeout(ensureFirebase().ready, NET_MS);
            people = await loadDirectory();
            try {
                const snap = await getQuiet(ensureFirebase().db.doc('chats/' + chatId));
                chat = snap.exists ? snap.data() : null;
            } catch (_) { /* no chat yet: reading a missing chat is refused */ }
        } catch (error) {
            return render(`<a class="back-link" href="#chats">‹ Messages</a><p class="notice notice-danger" role="alert">${esc(plain(error))}</p>`);
        }
        if (screen !== 'chat:' + other) return;
        const p = people.find((x) => x.key === other);
        const name = (p && p.name) || (chat && chat.names && chat.names[other]) || '';
        if (!name) { location.hash = '#chats'; return; }
        render(`
            <a class="back-link" href="#chats">‹ Messages</a>
            <h1 class="title chat-title">${esc(niceName(name))}</h1>
            <div class="chat-screen">
                <ul class="chat-log" id="chat-log" data-chat-id="${esc(chatId)}" aria-live="polite" aria-label="Messages with ${esc(niceName(name))}"><li class="chat-empty">Loading…</li></ul>
                <form class="chat-form" id="chat-form" data-with="${esc(other)}" data-name="${esc(name)}">
                    <label class="sr-only" for="chat-text">Message to ${esc(niceName(name))}</label>
                    <textarea id="chat-text" name="text" rows="1" maxlength="${TEXT_MAX}" placeholder="Message" enterkeyhint="send" autocomplete="off"></textarea>
                    <button type="submit" class="button chat-send">Send</button>
                </form>
            </div>`);
        startLive(chatId, key);
    }

    async function sendMessage(info, form) {
        const input = form.querySelector('textarea');
        const text = String(input.value || '').trim().slice(0, TEXT_MAX);
        const other = form.dataset.with;
        if (!text || !KEY.test(other)) return;
        const key = myKey(info);
        const { db } = ensureFirebase();
        const chatId = chatIdOf(key, other);
        const chatRef = db.doc('chats/' + chatId);
        const msgRef = chatRef.collection('messages').doc();
        const now = ts();
        const batch = db.batch();
        batch.set(chatRef, {
            members: [key, other].sort(),
            names: { [key]: info.name || 'Usher', [other]: form.dataset.name || '' },
            last: { text: text.slice(0, 120), from: key, at: now },
            read: { [key]: now },
        }, { merge: true });
        batch.set(msgRef, { from: key, text, at: now });
        input.value = '';
        input.style.height = '';
        input.focus();
        startLive(chatId, key);
        try {
            await batch.commit();
            startLive(chatId, key);
            callRelay('chat', chatId, { msg: msgRef.id });
        } catch (error) {
            console.warn(error);
            if (!input.value) input.value = text;
            const log = document.getElementById('chat-log');
            if (log) log.insertAdjacentHTML('beforeend', `<li class="chat-error" role="alert">Not sent: ${esc(plain(error))}</li>`);
        }
    }

    /* ---------------------------------------------------------------- install and updates */

    /*
     * Chrome or Edge on a computer (and Android Chrome) can install the web app: it gets its own
     * icon and window, keeps the same sign-in (same browser storage), and loads the newest files
     * each time it opens with internet (sw.js is network-first). No new invite is ever needed.
     */
    function installBox() {
        if (isStandalone() || isIos() || !installPrompt) return '';
        return `<div class="notice notice-info install-box"><p><strong>Install on this computer or phone.</strong> You get an Ushering icon that opens straight to your duties and updates by itself.</p>
            <button type="button" class="button button-block" data-act="install">Install the app</button></div>`;
    }

    /** Once per new version: say it was updated (the sign-in and duties stay). */
    function versionNotice() {
        let last = null;
        try { last = localStorage.getItem(VERSION_KEY); localStorage.setItem(VERSION_KEY, APP_VERSION); } catch (_) { /* private mode */ }
        if (last !== APP_VERSION && (last || load()) && !flash) flash = { kind: 'ok', text: 'The app was updated to version ' + APP_VERSION.replace('web-', '') + '. You are still joined.' };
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
        stopLive();
        if (!main.querySelector('.duties')) render('<p class="loading">Loading your duties…</p>');
        let messagesHtml = '';
        let availHtml = '';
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
            const [{ duties, events, fromCache }, avail, messages] = await Promise.all([loadDuties(info), availabilityHtml(info), messagesButton(info)]);
            messagesHtml = messages;
            availHtml = avail;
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
        if (screen !== 'home') return;
        const name = String(info.name || '').split(',').reverse().join(' ').trim();
        render(`
            <h1 class="title">Hi${name ? ', ' + esc(name) : ''}!</h1>
            ${flashHtml()}
            ${notifyBox()}
            ${messagesHtml}
            ${body}
            ${availHtml}
            <div class="foot">
                <button type="button" class="button-secondary button-block" data-act="refresh">Refresh</button>
                ${installBox()}
                <button type="button" class="button-ghost button-block" data-act="leave">Leave the schedule</button>
                <p class="help version">Version ${esc(APP_VERSION.replace('web-', ''))} · updates by itself when it opens with internet</p>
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

    /** Which screen the address asks for: '' = duties, #chats = messages, #chat=<key> = one chat. */
    function screenFromHash() {
        const h = location.hash || '';
        if (h === '#chats') return 'chats';
        const c = /^#chat=([ml][A-Za-z0-9]{1,40})$/.exec(h);
        return c ? 'chat:' + c[1] : 'home';
    }

    function show() {
        const info = load();
        screen = info ? screenFromHash() : 'home';
        if (info && screen === 'chats') return chatsScreen(info);
        if (info && screen.startsWith('chat:')) return chatScreen(info, screen.slice(5));
        if (info) return homeScreen(info);
        stopLive();
        if (isIos() && !isStandalone() && !sessionStorage.getItem('usher-skip-install')) return installScreen();
        return joinScreen();
    }

    /* ---------------------------------------------------------------- events */

    /** Runs one availability change, then shows the duties again with the result. */
    async function availAction(el, label, job) {
        const info = load();
        if (!info || busy) return;
        busy = true;
        el.disabled = true;
        el.textContent = label;
        try {
            flash = await job(info);
        } catch (error) {
            console.warn(error);
            flash = { kind: 'danger', text: plain(error) };
        } finally {
            busy = false;
        }
        await homeScreen(info);
        const top = main.querySelector('.notice[role="status"], .notice[role="alert"]');
        if (top && top.scrollIntoView) top.scrollIntoView({ block: 'center' });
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
                return availAction(button, 'Sending…', (info) => saveAnswer(info, eventId, 'Unavailable', reason));
            }
            const from = form.querySelector('[name="from"]').value;
            const to = form.querySelector('[name="to"]').value;
            return availAction(button, 'Sending…', (info) => saveAway(info, from, to, reason));
        }
        if (e.target.id === 'chat-form') {
            e.preventDefault();
            const info = load();
            if (info) sendMessage(info, e.target);
            return;
        }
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
        if (act === 'install') {
            const prompt = installPrompt;
            if (!prompt) return;
            installPrompt = null;
            try {
                prompt.prompt();
                const choice = await prompt.userChoice;
                if (choice && choice.outcome === 'accepted') flash = { kind: 'ok', text: 'Installed. Open “Ushering” from your desktop or Start menu next time.' };
            } catch (e) { console.warn(e); }
            return homeScreen(info);
        }
        if (act === 'can-serve') return availAction(el, 'Sending…', (i) => saveAnswer(i, Number(el.getAttribute('data-event')), 'Available', null));
        if (act === 'away-remove') {
            if (!window.confirm('Remove these days? Your leaders will see you as not answered again for those days.')) return;
            return availAction(el, 'Removing…', (i) => removeAway(i, el.getAttribute('data-id')));
        }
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
        } else if (box.id === 'chat-search') {
            const q = box.value.trim().toLowerCase();
            main.querySelectorAll('#chat-people > li').forEach((li) => {
                const a = li.querySelector('[data-name]');
                li.hidden = !!q && !(a && a.getAttribute('data-name').includes(q));
            });
        }
    });

    window.addEventListener('hashchange', () => {
        if (/code=/.test(location.hash || '')) return;
        show();
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || !load() || busy) return;
        if (screen === 'home' && !main.querySelector('details[open]')) homeScreen(load());
        else if (screen === 'chats') chatsScreen(load());
        else if (screen.startsWith('chat:') && live.chatId) {
            const last = main.querySelector('#chat-log .chat-msg:last-child');
            if (last && !last.classList.contains('is-mine')) markRead(live.chatId, myKey(load()));
        }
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
        if (screen === 'home' && load() && !main.querySelector('.install-box') && !main.querySelector('details[open]')) homeScreen(load());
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
            if (!hadController || reloading || busy || (screen.startsWith('chat:') && main.querySelector('#chat-text') && main.querySelector('#chat-text').value)) return;
            reloading = true;
            location.reload();
        });
        serviceWorker().then((reg) => {
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
        }).catch((e) => console.warn(e));
    }
    versionNotice();
    show();

    window.UsherWeb = { version: APP_VERSION, show };
})();
