/*
 * 1.56: a person's own settings are kept online too (settings/<key>, only they can read it), so they are back
 * after the app is installed again. Used by the Android app, the leader app for computers and the members' web app.
 *
 *   create({ key: () => 'm12' | 'l<uid>' | null, ref: (key) => document, now: serverTimestamp,
 *            fields: { name: { get, set, live, join } }, storage, changed(names) })
 *
 * A device that was just set up takes everything from online. Any other device keeps what is picked on it: only what
 * changed there goes online. A 'live' field (a name) also follows a change made on another device; the theme doesn't,
 * so a phone and a computer can differ. join(local, online) puts two values together (what was already read).
 */
(function () {
    'use strict';

    const BASE = 'ushering-settings-base';
    const FRESH = 'ushering-settings-fresh';
    const EVERY_MS = 5000;

    function create(o) {
        const read = (name) => { try { return JSON.parse(o.storage.getItem(name) || 'null'); } catch (_) { return null; } };
        const write = (name, v) => { try { if (v === null) o.storage.removeItem(name); else o.storage.setItem(name, JSON.stringify(v)); } catch (_) { /* full */ } };
        const names = Object.keys(o.fields);
        const clean = (v) => (v === undefined || v === null || v === '' ? null : String(v));
        const local = () => Object.fromEntries(names.map((n) => [n, clean(o.fields[n].get())]));
        const state = { loaded: '', running: null, error: null };

        /** What was last known to be the same here and online, for this person. */
        const base = (key) => { const b = read(BASE); return b && b.key === key ? b.v : null; };

        function toSend(key) {
            const before = base(key);
            const mine = local();
            const out = {};
            for (const n of names) {
                if (before && mine[n] !== clean(before[n])) out[n] = mine[n];
            }
            return out;
        }

        async function load(key) {
            const snap = await o.ref(key).get({ source: 'server' });
            const online = snap.exists ? snap.data() : {};
            const fresh = read(FRESH) === 1;
            const before = base(key);
            const mine = local();
            const changed = [];
            for (const n of names) {
                const theirs = clean(online[n]);
                if (theirs === null) continue;
                const f = o.fields[n];
                let next = mine[n];
                if (f.join && mine[n] !== null) next = clean(f.join(mine[n], theirs));
                else if (fresh || mine[n] === null || (f.live && (!before || mine[n] === clean(before[n])))) next = theirs;
                if (next !== mine[n]) { f.set(next); changed.push(n); }
            }
            /* What was taken is the same on both sides now; a value picked here since then still has to go. */
            const now = local();
            const known = {};
            for (const n of names) {
                const theirs = clean(online[n]);
                if (theirs === null || changed.includes(n) || o.fields[n].join) known[n] = theirs;
                else known[n] = before ? clean(before[n]) : mine[n]; /* different on purpose: only a later change is sent */
            }
            write(BASE, { key, v: known });
            write(FRESH, null);
            state.loaded = key;
            if (changed.length && o.changed) await o.changed(changed, now);
        }

        async function run() {
            const key = o.key();
            if (!key) return;
            if (state.loaded !== key) await load(key);
            const send = toSend(key);
            if (!Object.keys(send).length || o.key() !== key) return;
            await o.ref(key).set(Object.assign({}, send, { at: o.now() }), { merge: true });
            write(BASE, { key, v: Object.assign({}, base(key), send) });
        }

        /** Never throws. → true when everything here is also online. */
        function sync() {
            if (!state.running) {
                state.running = run().then(() => { state.error = null; }, (error) => { console.warn('settings', error); state.error = error; })
                    .finally(() => { state.running = null; });
            }
            return state.running.then(() => !waiting());
        }

        /** Something picked here is not online yet (null: nobody is signed in). */
        function waiting() {
            const key = o.key();
            if (!key) return null;
            return !base(key) || Object.keys(toSend(key)).length > 0;
        }

        function start() {
            const tick = () => {
                if (navigator.onLine === false || !o.key() || (state.loaded === o.key() && !waiting())) return;
                /* Refused or failed: not again every few seconds. */
                if (state.error && Date.now() - (state.failedAt || 0) < 60000) return;
                sync().then(() => { if (state.error) state.failedAt = Date.now(); });
            };
            setInterval(() => { if (!document.hidden) tick(); }, EVERY_MS);
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) tick();
                else state.loaded = ''; /* another device may have changed a name */
            });
            window.addEventListener('online', () => { state.error = null; tick(); });
        }

        return { sync, waiting, start, setUp: () => write(FRESH, 1), forget: () => { write(BASE, null); write(FRESH, null); state.loaded = ''; }, state };
    }

    /** Two lists of what was read already (BoardCore.store) as one. */
    function joinRead(a, b) {
        const get = (t) => { try { return JSON.parse(t) || {}; } catch (_) { return {}; } };
        const [x, y] = [get(a), get(b)];
        const sorted = (m) => Object.fromEntries(Object.keys(m).sort().map((k) => [k, m[k]]));
        const text = JSON.stringify({ seen: sorted(Object.assign({}, y.seen, x.seen)), first: sorted(Object.assign({}, x.first, y.first)) });
        return text.length > 30000 ? a : text;
    }

    window.SettingsCore = { create, joinRead };
}());
