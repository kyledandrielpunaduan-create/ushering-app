/*
 * The online dot (Android 1.53, members' web 1.44, leader web 1.42; the members' web app has the same file as presence.js).
 *
 *   Firestore         config/presence { room, who: { uid: member id }, hide: { m<id>: true } }
 *   Realtime Database status/<room>/<uid> { on: { <open app>: true }, seen: server time }
 *                     now { room, was }   1.59: only the room named here can be read or written
 *
 * 1.59: when a leader removes somebody, the room gets a new name that the removed phone can't read (Firestore:
 * room and was = the one before). Each open app moves there by itself.
 *
 * The Realtime Database notices by itself when a connection ends, also after a force close or without internet, and
 * then does what was agreed beforehand (onDisconnect): this open app goes, and 'seen' gets the server's time. A member is
 * online as long as one of their open apps is there. Who a phone belongs to is checked by Firestore's rules, so
 * nobody can appear as another member. Nothing is sent every minute: a phone that is only looking costs nothing.
 *
 *   PresenceCore.create({ T, db, rt, uid, me, leader, wait, styles })
 *     styles = the classes of this app's own switch { group, button };
 *     rt() → the Realtime Database (loaded when it is needed); me() = the member's id, 0 for a leader;
 *     leader() = true where config/presence may be made.
 */
(function () {
    'use strict';

    const AWAY_MS = 60000; // this long after the app is left, the connection is closed (battery, data, 100 free connections)
    const GRACE_MS = 8000; // a short hiccup of the internet does not make every dot blink

    function create(o) {
        const { T } = o;
        let stop = null; // hears config/presence
        let refused = 0;
        let setup = null; // { room, who, hide }
        let net = null; // { rt, uid, room, ref, off: [] }
        let joining = null;
        let phones = {}; // uid → { on, seen }
        let live = false; // connected now, or a moment ago
        let ahead = 0; // the server's clock minus this one's
        let away = null;
        let grace = null;
        let run = 0;
        let mine = null; // this open app in the list
        let saving = false;
        let tries = 0; // the room refused this phone: a leader's app may still have to name it

        const keyOf = (id) => 'm' + Number(id);
        const hidden = (id) => !!(setup && setup.hide && setup.hide[keyOf(id)]);
        const now = () => Date.now() + ahead;

        /** { on, seen } of a member, or null when nothing is known: hidden, never opened the app, or no connection here. */
        function of(id) {
            if (!live || !setup || !Number(id) || hidden(id)) return null;
            let on = false;
            let seen = 0;
            for (const [uid, member] of Object.entries(setup.who || {})) {
                const p = Number(member) === Number(id) && phones[uid];
                if (!p) continue;
                if (p.on) on = true;
                seen = Math.max(seen, Number(p.seen) || 0);
            }
            return on || seen ? { on, seen } : null;
        }

        function words(state) {
            if (state.on) return 'Online';
            const then = new Date(state.seen);
            const minutes = Math.floor((now() - state.seen) / 60000);
            if (minutes < 1) return T('Last seen just now', 'Last seen kanina lang');
            if (minutes < 60) return T(`Last seen ${minutes} min ago`, `Last seen ${minutes} min ang nakalipas`);
            const clock = then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
            const midnight = new Date(now());
            midnight.setHours(0, 0, 0, 0);
            const days = Math.ceil((midnight - then) / 86400000);
            if (days < 1) return `Last seen ${clock}`;
            if (days === 1) return T(`Last seen yesterday, ${clock}`, `Last seen kahapon, ${clock}`);
            const year = then.getFullYear() !== midnight.getFullYear() ? { year: 'numeric' } : {};
            return 'Last seen ' + then.toLocaleDateString('en-US', Object.assign({ month: 'short', day: 'numeric' }, year));
        }

        /* --------------------------------------------------- on the page */

        /** Where the words go. On the member's own page it also says that the status is hidden. */
        const slot = (id, cls) => (Number(id) ? `<span class="pr-word${cls ? ' ' + cls : ''}" data-presence="${Number(id)}"></span>` : '');

        /** Yes or Hide, for "My profile". Not there until the online setup has a place for it. */
        const choice = (cls) => `<section class="uh-card uh-pad pr-choice ${cls}" data-pr-choice hidden></section>`;

        function drawChoice(el) {
            const show = !!(setup && setup.room && Number(o.me()));
            el.hidden = !show;
            const off = show && hidden(o.me());
            const key = [show, off, saving, el.dataset.bad || '', T('en', 'tl')].join();
            if (!show || el.dataset.drawn === key) return;
            const focus = el.contains(document.activeElement) ? document.activeElement.dataset.prShow : null;
            const b = (v, label, on) => `<button type="button" class="${o.styles.button}" data-pr-show="${v}" aria-pressed="${on}"${saving ? ' disabled' : ''}>${label}</button>`;
            el.innerHTML = `<h3>${T('Show when I’m online', 'Ipakita kung online ako')}</h3>
                <div class="${o.styles.group}" role="group" aria-label="${T('Show when I’m online', 'Ipakita kung online ako')}">${b('1', T('Yes', 'Oo'), !off)}${b('0', T('Hide', 'Itago'), off)}</div>
                <p class="help" role="status">${el.dataset.bad ? T('Not saved. Check your internet and try again.', 'Hindi na-save. I-check ang internet at subukan ulit.')
        : off ? T('Nobody sees when you are online, not even your leaders.', 'Walang nakakakita kung online ka, pati ang mga leader mo.')
            : T('Members and leaders see when you are online or were last here.', 'Nakikita ng mga member at leader kung online ka o kung kailan ka huling nagbukas.')}</p>`;
            el.dataset.drawn = key;
            if (focus) { const to = el.querySelector(`[data-pr-show="${focus}"]`); if (to) to.focus(); }
        }

        /** Dots and words, wherever a member is shown. Only what changed is touched. */
        function paint() {
            document.querySelectorAll('[data-face]').forEach((el) => {
                if (el.matches('.pf-face, .profile-avatar-button *')) return; // the large picture: the words are beside it
                const state = of(el.dataset.face);
                const dot = state ? (state.on ? 'on' : 'off') : '';
                if ((el.dataset.dot || '') === dot) return;
                let box = el;
                if (dot && el.tagName === 'IMG') { // a picture can't hold a dot: it goes in the same round box the initials have
                    box = document.createElement('span');
                    box.className = el.className + ' pf-pic';
                    Object.assign(box.dataset, { face: el.dataset.face, letters: el.dataset.letters || '' });
                    box.setAttribute('aria-hidden', 'true');
                    if (el.getAttribute('style')) box.setAttribute('style', el.getAttribute('style'));
                    const img = document.createElement('img');
                    img.src = el.getAttribute('src');
                    img.alt = '';
                    box.append(img);
                    el.replaceWith(box);
                }
                if (dot) box.dataset.dot = dot; else delete box.dataset.dot;
            });
            document.querySelectorAll('[data-presence]').forEach((el) => {
                const state = of(el.dataset.presence);
                const text = state ? words(state) : '';
                if (el.textContent !== text) el.textContent = text;
                el.classList.toggle('is-on', !!(state && state.on));
            });
            document.querySelectorAll('[data-pr-choice]').forEach(drawChoice);
        }
        let due = false;
        function soon() {
            if (due) return;
            due = true;
            queueMicrotask(() => { due = false; paint(); });
        }
        /* Every page draws its own lists: whatever comes new on the screen gets its dot before it is seen. */
        const marks = '[data-face],[data-presence],[data-pr-choice]';
        new MutationObserver((list) => {
            if (list.some((m) => Array.from(m.addedNodes).some((n) => n.nodeType === 1 && (n.matches(marks) || n.querySelector(marks))))) soon();
        }).observe(document.documentElement, { childList: true, subtree: true });
        setInterval(() => { if (!document.hidden) paint(); }, 30000); // "5 min ago" goes on

        /* ------------------------------------------------ the connection */

        const warn = (error) => console.warn('Online status:', error && (error.code || error.message));

        /** This open app is here, until its connection ends. */
        async function announce() {
            const n = net;
            if (!n || !n.up || !Number(o.me()) || hidden(o.me()) || !setup.who || Number(setup.who[n.uid]) !== Number(o.me())) return;
            const time = window.firebase.database.ServerValue.TIMESTAMP;
            mine = mine || n.ref.child(n.uid + '/on').push();
            try {
                await Promise.all([mine.onDisconnect().remove(), n.ref.child(n.uid + '/seen').onDisconnect().set(time)]);
                if (net !== n || !n.up || hidden(o.me())) return;
                await n.ref.child(n.uid).update({ ['on/' + mine.key]: true, seen: time });
            } catch (error) { warn(error); }
        }

        /** Nothing about this phone stays on the server. */
        async function erase() {
            const n = net;
            if (!n || !mine) return;
            mine = null;
            const own = n.ref.child(n.uid);
            await o.wait(Promise.all([own.onDisconnect().cancel(), own.remove()]), 5000).catch(warn);
        }

        function disconnect() {
            clearTimeout(grace);
            const n = net;
            net = null;
            phones = {};
            live = false;
            mine = null;
            if (n) { n.off.forEach((f) => f()); n.rt.goOffline(); }
        }

        function connect() {
            const uid = o.uid();
            if (!setup || !setup.room || !uid || document.hidden) return;
            if (net && net.uid === uid && net.room === setup.room) return;
            if (joining) return;
            disconnect();
            const turn = run;
            joining = (async () => {
                const rt = await o.rt();
                if (turn !== run || !setup || document.hidden || o.uid() !== uid) return;
                const n = { rt, uid, room: setup.room, ref: rt.ref('status/' + setup.room), off: [], up: false };
                net = n;
                const hear = (ref, take, refusedBy) => { const f = ref.on('value', take, refusedBy || warn); n.off.push(() => ref.off('value', f)); };
                rt.goOnline();
                if (o.leader()) {
                    const was = setup.was || '';
                    await o.wait(rt.ref('now').set({ room: n.room, was }), 8000)
                        .then(() => was && rt.ref('status/' + was).remove().catch(warn)).catch(warn);
                    if (net !== n) return;
                }
                hear(rt.ref('.info/serverTimeOffset'), (snap) => { ahead = Number(snap.val()) || 0; });
                hear(rt.ref('.info/connected'), (snap) => {
                    n.up = snap.val() === true;
                    clearTimeout(grace);
                    if (n.up) {
                        if (n.heard) live = true;
                        announce();
                        soon();
                    } else if (live) grace = setTimeout(() => { live = false; paint(); }, GRACE_MS);
                });
                hear(n.ref, (snap) => { phones = snap.val() || {}; n.heard = true; tries = 0; if (n.up) live = true; soon(); }, (error) => {
                    warn(error);
                    if (tries >= 8) return;
                    tries += 1;
                    setTimeout(() => { if (net === n) { disconnect(); connect(); } }, Math.min(60000, 1000 * 2 ** tries));
                });
            })().catch(warn).then(() => { joining = null; });
        }

        /* ---------------------------------------------------- the setup */

        const ref = () => o.db().doc('config/presence');
        function name() {
            const bytes = crypto.getRandomValues(new Uint8Array(20));
            return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        }

        async function took(data) {
            const was = hidden(o.me());
            setup = data;
            const uid = o.uid();
            const id = Number(o.me());
            soon();
            if (!data || !data.room || !uid) return;
            if (id && Number((data.who || {})[uid]) !== id) {
                try { await ref().update({ ['who.' + uid]: id }); } catch (error) { warn(error); }
                if (setup !== data) return; // heard again already, with this phone in it
            }
            connect();
            if (id && hidden(id) && mine) erase();
            else if (id && (!mine || was)) announce();
        }

        /** Hears the setup as long as the app is open. Older online rules refuse it: then there are no dots. */
        function start() {
            if (stop || Date.now() - refused < 60000 || !o.uid()) return;
            const turn = run;
            stop = ref().onSnapshot((snap) => {
                if (turn !== run) return;
                if (snap.exists) took(snap.data());
                else if (!snap.metadata.fromCache && o.leader()) ref().set({ room: name(), who: {}, hide: {} }).catch(warn);
            }, (error) => { warn(error); stop = null; refused = Date.now(); });
        }

        /** Yes or Hide. It counts for all phones of this member. */
        async function show(yes) {
            const boxes = () => document.querySelectorAll('[data-pr-choice]');
            const id = Number(o.me());
            if (saving || !id) return;
            saving = true;
            boxes().forEach((el) => { delete el.dataset.bad; });
            paint();
            try {
                if (navigator.onLine === false) throw new Error('offline');
                if (!yes) await erase();
                await o.wait(ref().update({ ['hide.' + keyOf(id)]: yes ? window.firebase.firestore.FieldValue.delete() : true }), 15000);
            } catch (error) {
                warn(error);
                boxes().forEach((el) => { el.dataset.bad = '1'; });
                if (!yes && !hidden(id)) announce();
            }
            saving = false;
            paint();
        }

        /** The member leaves, or somebody signs out. Call it before the phone's own record is removed. */
        async function forget() {
            const uid = o.uid();
            const id = Number(o.me());
            const listed = id && uid && setup && setup.who && setup.who[uid];
            run += 1;
            if (stop) stop();
            stop = null;
            refused = 0;
            await erase();
            if (listed) await o.wait(ref().update({ ['who.' + uid]: window.firebase.firestore.FieldValue.delete() }), 5000).catch(warn);
            disconnect();
            setup = null;
            paint();
        }

        /** A leader removed a phone, a member or another leader: they are taken off the list, and the room gets a new name. */
        async function drop(uids, memberId) {
            if (!setup || !setup.who) {
                const snap = await o.wait(ref().get(), 15000).catch(warn);
                if (!snap || !snap.exists) return;
                setup = setup || snap.data();
            }
            const none = window.firebase.firestore.FieldValue.delete();
            const gone = {};
            for (const [uid, id] of Object.entries(setup.who)) if ((uids || []).includes(uid) || (memberId && Number(id) === Number(memberId))) gone['who.' + uid] = none;
            if (memberId && hidden(memberId)) gone['hide.' + keyOf(memberId)] = none;
            try {
                await o.wait(ref().update(Object.assign({ room: name(), was: setup.room }, gone)), 15000);
            } catch (error) { // rules before 1.59: the room keeps its name
                warn(error);
                if (Object.keys(gone).length) await o.wait(ref().update(gone), 15000).catch(warn);
            }
        }

        document.addEventListener('visibilitychange', () => {
            clearTimeout(away);
            if (document.hidden) away = setTimeout(() => { if (document.hidden) disconnect(); }, AWAY_MS);
            else connect();
        });
        document.addEventListener('click', (e) => {
            const b = e.target instanceof Element && e.target.closest('[data-pr-show]');
            if (b && b.getAttribute('aria-pressed') !== 'true') show(b.dataset.prShow === '1');
        });

        return { of, words, slot, choice, start, forget, drop, paint, hidden };
    }

    window.PresenceCore = { create, AWAY_MS };
}());
