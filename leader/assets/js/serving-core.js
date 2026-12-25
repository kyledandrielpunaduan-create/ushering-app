/*
 * What a member sees of their own serving (Android 1.53, members' web 1.43; the web app has the same file as serving.js).
 *
 *   serving/m<id>       { served, replacements, absent, late, last, list, missed }   counted by the leader app (serving.js there)
 *   memberNotes/m<id>   { text, by, at }   what the leaders wrote for this member to read
 *
 * Only that member and the leaders can read them (firestore.rules 1.54). Nothing is counted here: the numbers are the
 * ones the leaders see. Both are heard as long as the app is open, so a change shows by itself.
 *
 *   ServingCore.create({ T, esc, icon, pill, day, today, db, me, key })
 *     slot(name, cls) = the place on a page for 'stats', 'note' (a card), 'hero' (a line of the next duty) or 'home'.
 */
(function () {
    'use strict';

    const FIRST = 10;
    const NONE = { id: 0, info: null, note: '' };

    function create(o) {
        const { T, esc } = o;
        let own = NONE;
        let stops = null;
        let refused = 0;
        let all = false;
        try { own = Object.assign({}, NONE, JSON.parse(localStorage.getItem(o.key) || '{}')); } catch (_) { own = NONE; }

        /** What this device has of the member who is signed in; nothing of anybody else. */
        const mine = () => (own.id && own.id === o.me() ? own : NONE);

        /* ---------------------------------------------------- the parts */

        /** With the weekday this year, with the year before that: "Dec 18, 2025". */
        const when = (date) => (date.slice(0, 4) === o.today().slice(0, 4) ? o.day(date) : `${o.day(date).split(', ').pop()}, ${date.slice(0, 4)}`);
        const KINDS = {
            Replacement: ['Replacement', 'Kapalit'], 'Opening Prayer': ['Opening prayer', 'Opening prayer'], 'Setup Volunteer': ['Setup', 'Nag-setup'],
            'Chair Carrying': ['Carried chairs', 'Nagbuhat ng upuan'], 'Chair Arrangement': ['Arranged chairs', 'Nag-ayos ng upuan'], Cleaning: ['Cleaning', 'Naglinis'], Other: ['Other', 'Iba pa'],
        };
        const kind = (k) => (KINDS[k] ? T(...KINDS[k]) : '');
        const mark = (s) => ({
            Present: ['ok', 'Present'], Late: ['ok', 'Late'], Absent: ['no', 'Absent'], Excused: ['wait', T('Excused', 'Excused')],
        }[s] || ['ok', T('Served', 'Nag-serve')]);

        const row = (x) => `<li class="sv-row"><span class="uh-row-icon dash-row-icon">${o.icon('calendar')}</span>
            <span class="sv-text"><strong>${esc(when(x.d))}</strong><small>${[x.r || kind(x.k), x.r && x.k === 'Replacement' ? kind(x.k) : '', x.t, x.v].filter(Boolean).map(esc).join(' · ')}</small></span>
            ${o.pill(...mark(x.s))}</li>`;
        const list = (title, count, rows) => `<section><div class="uh-head dash-section-head"><h2>${title}</h2><span class="uh-aside">${count}</span></div><ul class="uh-card sv-list">${rows.map(row).join('')}</ul></section>`;

        function stats() {
            const v = mine().info;
            if (!v) return `<div class="uh-card uh-pad sv-none"><h3>${T('My serving', 'Mga serve ko')}</h3><p>${T('Your past services will show here once a leader’s app sends them.', 'Lalabas dito ang mga nakaraang serve mo kapag naipadala na ng app ng leader.')}</p></div>`;
            const line = [T(`${v.served} served`, `${v.served} beses nag-serve`), T(`${v.replacements} ${v.replacements === 1 ? 'replacement' : 'replacements'}`, `${v.replacements} kapalit`),
                T(`${v.absent} ${v.absent === 1 ? 'absence' : 'absences'}`, `${v.absent} absent`)].concat(v.late ? `${v.late} late` : []);
            const rows = v.list || [];
            const shown = all ? rows : rows.slice(0, FIRST);
            const missed = v.missed || [];
            return `<div class="sv-sum"><p class="sv-stats">${line.map((x) => `<span>${esc(x)}</span>`).join(' · ')}</p>
                    ${v.last ? `<p class="sv-last">${T('Last served:', 'Huling serve:')} ${esc(when(v.last))}</p>` : ''}</div>
                ${rows.length ? list(T('Past services', 'Mga nakaraang serve'), v.served, shown) : ''}
                ${shown.length < rows.length ? `<button type="button" class="button-secondary button-block" data-sv-all>${T(`Show all ${rows.length}`, `Ipakita lahat ng ${rows.length}`)}</button>` : ''}
                ${all && rows.length < v.served ? `<p class="help">${T(`The newest ${rows.length} are listed.`, `Ang pinakabagong ${rows.length} ang nakalista.`)}</p>` : ''}
                ${missed.length ? list(T('Absent or excused', 'Absent o excused'), missed.length, missed) : ''}`;
        }

        const noteWord = () => T('Note from your Director', 'Note ng Director para sa iyo');
        const note = () => (mine().note ? `<section class="uh-card uh-pad sv-note"><h3>${noteWord()}</h3><p class="sv-words">${esc(mine().note)}</p></section>` : '');
        const hero = () => (mine().note ? `<dt>${T('Director’s note', 'Note ng Director')}</dt><dd class="sv-words">${esc(mine().note)}</dd>` : '');
        const PARTS = { stats, note, hero, home: note };

        const slot = (name, cls) => `<div class="sv-slot${cls ? ' ' + cls : ''}" data-sv="${name}">${PARTS[name]()}</div>`;
        function fill() {
            document.querySelectorAll('[data-sv]').forEach((el) => {
                const html = PARTS[el.dataset.sv]();
                if (el.sv === html) return;
                el.sv = html;
                el.innerHTML = html;
            });
        }

        /* ----------------------------------------------------- the server */

        function keep(change) {
            own = Object.assign({}, mine(), { id: o.me() }, change);
            try { localStorage.setItem(o.key, JSON.stringify(own)); } catch (_) { /* full: it is loaded again next time */ }
            fill();
        }

        /** Older online rules refuse it: the pages are as before, and it is asked again a minute later at the earliest. */
        function start() {
            if (stops || !o.me() || Date.now() - refused < 60000) return;
            const hear = (path, use) => o.db().doc(path + '/m' + o.me()).onSnapshot((snap) => {
                if (snap.exists || !snap.metadata.fromCache) use(snap.exists ? snap.data() : null);
            }, (error) => { console.warn(error); end(); refused = Date.now(); });
            stops = [];
            stops.push(hear('serving', (d) => keep({ info: d && Object.assign({}, d, { updatedAt: undefined }) })));
            stops.push(hear('memberNotes', (d) => keep({ note: (d && typeof d.text === 'string' && d.text) || '' })));
        }
        function end() {
            (stops || []).forEach((stop) => stop());
            stops = null;
        }

        /** The member left: nothing of it stays on this device. */
        function forget() {
            end();
            own = NONE;
            all = false;
            try { localStorage.removeItem(o.key); } catch (_) { /* private mode */ }
        }

        document.addEventListener('click', (e) => {
            if (!(e.target instanceof Element) || !e.target.closest('[data-sv-all]')) return;
            const box = e.target.closest('[data-sv]');
            all = true;
            fill();
            const next = box.querySelectorAll('.sv-row')[FIRST];
            if (next) { next.tabIndex = -1; next.focus({ preventScroll: true }); }
        });

        return { slot, start, forget, fresh: () => { all = false; } };
    }

    window.ServingCore = { create };
}());
