/*
 * web-1.22: the members' Home on a phone, drawn like the Android app (online-home.js, 1.37): one dark
 * card with the next duty and its answer, what else needs the member, the line-up in words, four tabs
 * and a menu behind the initials. On a computer (1024 px or wider) the layout of web-1.18 stays.
 *
 * Display only: app.js loads what Home always loaded and passes it on; the buttons are the ones that
 * reply.js and app.js always had.
 *
 *   HomeView.create({ T, esc, core: BoardCore, today: () => iso, me: () => { memberId, name }, avatar: (id, name, class) => html })
 */
(function () {
    'use strict';

    const PATHS = {
        home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
        camera: '<path d="M3 8a2 2 0 0 1 2-2h2.5L9 4h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13" r="3.5"/>',
        user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.5-6 8-6s8 2 8 6"/>',
        calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        message: '<path d="M6 4h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2Z"/>',
        x: '<path d="M18 6 6 18M6 6l12 12"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        question: '<path d="M9 9a3 3 0 1 1 4.2 2.7c-.8.4-1.2 1-1.2 1.8"/><path d="M12 17v.1"/>',
        chevron: '<path d="m9 18 6-6-6-6"/>',
        alert: '<path d="M10.3 4.2 2.6 17.5a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 4h.01"/>',
        megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1Z"/><path d="M15 8.5a4 4 0 0 1 0 7"/><path d="M18 6a7.5 7.5 0 0 1 0 12"/>',
        lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
        next: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
        back: '<path d="M19 12H5m7 7-7-7 7-7"/>',
        bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4Z"/><path d="M10 21h4"/>',
        swap: '<path d="M7 4 3 8l4 4"/><path d="M3 8h14m0 12 4-4-4-4"/><path d="M21 16H7"/>',
        guide: '<path d="M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2Z"/><path d="M4 20a2 2 0 0 0 2 1h13v-3M8 7h7M8 11h5"/>',
        members: '<path d="M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0Zm-11 9c0-3 3-5 7-5s7 2 7 5"/>',
    };
    const icon = (name) => `<svg class="uh-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>`;
    const UPDATED = 'usher-web-updated';

    function create(o) {
        const { T, esc, core: B } = o;
        const day = (iso) => B.dateText({ T, today: o.today() }, iso);
        const myId = () => Number(o.me().memberId);
        const first = (name) => B.niceName(name).split(/\s+/)[0] || '';

        /* ------------------------------------------------------------- tabs */

        /** counts = { answer, messages } */
        function tabs(current, counts) {
            const list = [
                ['home', '#', 'home', 'Home'],
                ['schedule', '#schedule', 'calendar', 'Schedule'],
                ['answer', '#availability', 'check', T('Answer', 'Sagot')],
                ['messages', '#chats', 'message', T('Messages', 'Mensahe')],
            ];
            return list.map(([key, href, mark, label]) => {
                const n = counts[key] || 0;
                const said = !n ? label : (key === 'answer' ? T(`${label}, ${n} to answer`, `${label}, ${n} ang sasagutin`) : T(`${label}, ${n} unread`, `${label}, ${n} hindi pa nabasa`));
                return `<a class="uh-tab" href="${href}" data-tab="${key}"${key === current ? ' aria-current="page"' : ''} aria-label="${esc(said)}"><span class="uh-tab-icon">${icon(mark)}</span><span>${esc(label)}</span>${n ? `<span class="uh-badge">${n > 99 ? '99+' : n}</span>` : ''}</a>`;
            }).join('');
        }

        /* ------------------------------------------------------ small parts */

        const pill = (tone, text) => `<span class="uh-pill" data-tone="${tone}">${icon({ ok: 'check', no: 'x', wait: 'clock' }[tone])}<span>${text}</span></span>`;
        const head = (title, aside) => `<div class="uh-head"><h2>${title}</h2>${aside ? `<span class="uh-aside">${aside}</span>` : ''}</div>`;
        const section = (title, list) => (list.length ? `<section>${head(title, list.length)}<div class="uh-card">${list.join('')}</div></section>` : '');

        /** A line that opens to the card with its buttons; open already when it has a result to show or was linked to. */
        function line(mark, title, meta, html, open, id) {
            return `<details class="uh-line"${id ? ` id="${id}"` : ''}${open || html.includes('card-note') ? ' open' : ''}><summary class="uh-row"><span class="uh-row-icon">${icon(mark)}</span>
                <span class="uh-row-text"><strong>${title}</strong><span>${meta}</span></span>${icon('chevron')}</summary><div class="uh-line-body">${html}</div></details>`;
        }

        /** Any card inside a closed line is opened before it is shown. */
        function reveal(el) {
            for (let d = el && el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true;
            return el;
        }

        /** How a duty stands, in words: { tone, text, none }. none = still to be answered. The same words as on Android. */
        function standing(d, reply, answer, request, cancelled) {
            if (cancelled) return { tone: 'no', text: T('Cancelled', 'Kanselado') };
            if (d.status === 'Served') return { tone: 'ok', text: T('Served', 'Nakapag-serve') };
            if (d.status === 'Did Not Serve') return { tone: 'no', text: T('Did not serve', 'Hindi nakapag-serve') };
            if (d.status === 'Replaced') return { tone: 'ok', text: T('Replaced', 'May pumalit na') };
            if (request && (request.status === 'accepted' || request.status === 'done')) return { tone: 'ok', text: T('Someone takes your place', 'May papalit na sa iyo') };
            if (request && (request.status === 'open' || request.status === 'named')) return { tone: 'wait', text: T('Looking for a replacement', 'Naghahanap ng kapalit') };
            const st = window.ReplyCore ? window.ReplyCore.dutyState(reply, answer) : { s: '' };
            if (st.s === 'yes') return { tone: 'ok', text: T('You accepted', 'Tinanggap mo') };
            if (st.s === 'no') return { tone: 'no', text: T('You can’t serve', 'Hindi mo kaya') };
            return d.date > o.today() ? { tone: 'wait', text: T('You have not answered', 'Wala ka pang sagot'), none: true } : { tone: 'wait', text: T('Your duty is today', 'Ngayon ang duty mo') };
        }

        /* --------------------------------------------------------- the card */

        function daysLeft(iso) {
            const [a, b] = [o.today(), iso].map((x) => { const [y, m, d] = x.split('-').map(Number); return Date.UTC(y, m - 1, d); });
            const n = Math.round((b - a) / 86400000);
            return n > 1 ? T(`${n} days left`, `${n} araw pa`) : '';
        }

        /** ok, no or wait: the person's own word on a board ('' = no board). A leader's mark is not their own word. */
        function said(board, memberId) {
            if (!board || !board.people) return '';
            const v = board.people['m' + Number(memberId)];
            const s = B.answerOf(v);
            if (s === 'Unavailable') return 'no';
            return s === 'Available' && v.by === 'member' ? 'ok' : 'wait';
        }

        /** The people on the same post, each with their own word from the live board. */
        function mates(ev, board, role) {
            const people = ev && Array.isArray(ev.roster) ? ev.roster.filter((r) => String(r.role || '') === String(role || '') && Number(r.memberId) !== myId()) : [];
            if (!people.length) return `<span class="uh-mate">${T('Just you on this post', 'Ikaw lang sa post na ito')}</span>`;
            return people.map((r) => {
                const word = said(board, r.memberId);
                return `<span class="uh-mate">${o.avatar(r.memberId, r.name, 'uh-mate-face')}<span>${esc(B.niceName(r.name))}${word ? ` <small>· ${{ ok: T('accepted', 'tinanggap na'), no: T('can’t serve', 'hindi puwede'), wait: T('no answer yet', 'wala pang sagot') }[word]}</small>` : ''}</span></span>`;
            }).join('');
        }

        /** The next duty. v = { d, ev, board, st, box: html with the buttons, sent: true|false|null }. */
        function hero(v) {
            const { d, st } = v;
            return `<section class="uh-hero" id="uh-next" data-event="${esc(d.eventId)}" data-role="${esc(d.role)}" data-tone="${st.tone}" aria-labelledby="uh-when">
                <div>${pill(st.tone, st.text)}</div>
                <h2 class="uh-when" id="uh-when">${esc(day(d.date))}<br>${[B.timeText(d.start), d.venue].filter(Boolean).map(esc).join(' · ')}</h2>
                <p class="uh-sub">${[d.eventType, daysLeft(d.date)].filter(Boolean).map(esc).join(' · ')}</p>
                <dl class="uh-job"><dt>${T('Your post', 'Duty mo')}</dt><dd>${esc(d.role)}</dd>
                    <dt>${T('With', 'Kasama mo')}</dt><dd data-uh-mates>${mates(v.ev, v.board, d.role)}</dd>${o.noteLine()}</dl>
                ${st.tone === 'no' ? '' : o.guideLink(d.role)}
                ${v.sent === null || v.sent === undefined ? '' : `<p class="uh-note">${v.sent ? T('Sent to your Director.', 'Naipadala na sa Director.') : T('Not sent yet. It goes out when you are online.', 'Hindi pa naipapadala. Ipapadala ito kapag may internet ka na.')}</p>`}
                ${v.box}
            </section>`;
        }

        const noDuty = () => `<section class="uh-card uh-state" id="uh-next"><span class="uh-row-icon">${icon('calendar')}</span>
            <h2>${T('You have no upcoming duties', 'Wala ka pang duty')}</h2>
            <p>${T('You’ll be told here when your leader assigns you.', 'Lalabas dito kapag na-assign ka ng leader mo.')}</p>
            <a class="button button-block" href="#availability">${T('Say when you can serve', 'Sabihin kung kailan ka puwede')}</a></section>`;

        /** Sagot with nothing to answer. some = there are services, all answered. */
        const nothingOpen = (some) => `<section class="uh-card uh-state"><span class="uh-row-icon">${icon(some ? 'check' : 'calendar')}</span>
            <h2>${some ? T('All answered. Thank you!', 'Nasagot mo na lahat. Salamat!') : T('No upcoming services yet', 'Wala pang darating na service')}</h2>
            <p>${some ? T('You can still change an answer below.', 'Puwede mo pang palitan ang sagot sa ibaba.') : T('New services show here so you can answer.', 'Lalabas dito ang mga bagong service para masagot mo.')}</p></section>`;

        const failed = (text, title) => `<section class="uh-card uh-state" role="alert"><span class="uh-row-icon">${icon('alert')}</span>
            <h2>${title || T('The schedule could not be loaded', 'Hindi ma-load ang schedule')}</h2><p>${esc(text)}</p>
            <button type="button" class="button button-block" data-act="refresh">${T('Try again', 'Subukan ulit')}</button></section>`;

        /* ------------------------------------------------------ last update */

        /** "9:05 AM" today, else "Wed, Dec 23, 9:05 AM". */
        function clock(at) {
            const d = new Date(at);
            const p = (n) => String(n).padStart(2, '0');
            const iso = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
            const time = B.timeText(`${p(d.getHours())}:${p(d.getMinutes())}`);
            return iso === o.today() ? time : `${day(iso)}, ${time}`;
        }

        /** Remembers when Home (or the page called name) last came from the server, and says it. */
        function updated(fromCache, name, what) {
            const key = UPDATED + (name ? '-' + name : '');
            let at = 0;
            try {
                if (!fromCache) localStorage.setItem(key, String(Date.now()));
                at = Number(localStorage.getItem(key)) || 0;
            } catch (_) { /* private mode */ }
            const text = at ? `${T('Last updated:', 'Huling update:')} ${esc(clock(at))}` : '';
            if (!fromCache) return text ? `<p class="uh-updated">${text}</p>` : '';
            return `<div class="uh-card uh-offline" role="status"><span class="uh-row-icon">${icon('alert')}</span><p><strong>${T('You are offline', 'Offline ka ngayon')}</strong>
                <span>${what || T('This is the schedule from the last time you were online.', 'Ito ang schedule noong huli kang naka-internet.')}${text ? ` ${text}.` : ''}</span></p></div>`;
        }

        /** web-1.35: the same line on a page from the saved copy, while the new schedule is on its way. */
        function updating() {
            let at = 0;
            try { at = Number(localStorage.getItem(UPDATED)) || 0; } catch (_) { /* private mode */ }
            return `<p class="uh-updated" role="status">${at ? `${T('Last updated:', 'Huling update:')} ${esc(clock(at))} · ` : ''}${T('updating…', 'ina-update…')}</p>`;
        }

        /* --------------------------------------------- announcement, line-up */

        /** The newest (or pinned) announcement of the last 14 days, as one row. */
        function newsRow(list) {
            const n = B.sortNews(list || []).find((x) => x.pinned || Date.now() - B.ms(x.at) < 14 * 86400000);
            if (!n) return '';
            return `<section class="uh-card" aria-label="${T('Announcement', 'Anunsyo')}"><a class="uh-row" href="#news"><span class="uh-row-icon">${icon('megaphone')}</span>
                <span class="uh-row-text"><strong>${esc(n.title)}</strong><span class="uh-clip">${esc(String(n.body || '').trim() || T('Announcement', 'Anunsyo'))}</span></span>${icon('chevron')}</a></section>`;
        }

        /** The whole line-up of the next service, each person with their own word; who can serve folds away. */
        function lineup(c, ev, board) {
            const title = head(T('Full line-up', 'Buong line-up'), ev ? esc(day(ev.date)) : '');
            if (!ev) return `<section data-uh-board>${title}<div class="uh-card uh-pad"><p>${T('No coming service yet.', 'Wala pang darating na service.')}</p></div></section>`;
            return `<section data-uh-board data-event="${esc(ev.id)}">${title}<div class="uh-card uh-pad">
                <p class="uh-aside">${[ev.type, B.timeText(ev.start), ev.venue].filter(Boolean).map(esc).join(' · ')}</p>
                ${people(c, ev, board)}</div></section>`;
        }

        /** brief: the posts with nobody share one line. */
        function people(c, ev, board, brief) {
            const words = { ok: T('Accepted', 'Tinanggap'), no: T('Can’t serve', 'Hindi puwede'), wait: T('No answer yet', 'Wala pang sagot') };
            const person = (r) => {
                const me = Number(r.memberId) === Number(c.me);
                const tone = said(board, r.memberId);
                const face = o.avatar(r.memberId, r.name, 'uh-face');
                return `<li class="uh-person${me ? ' is-me' : ''}"${tone ? ` data-tone="${tone}"` : ''}>${face}${me ? `<span class="uh-name">${T('You', 'Ikaw')}</span>` : `<button type="button" class="uh-name pf-open" data-person="${Number(r.memberId)}" data-name="${esc(r.name)}">${esc(B.niceName(r.name))}</button>`}${tone
                    ? `<span class="uh-word">${words[tone]}</span><span class="uh-mark">${icon({ ok: 'check', no: 'x', wait: 'question' }[tone])}</span>` : ''}</li>`;
            };
            const all = B.posts(ev).list;
            const empty = brief ? all.filter((p) => !p.people.length && p.need > 0) : [];
            const posts = all.filter((p) => !empty.includes(p)).map((p) => {
                const open = p.need - p.people.length;
                return `<li class="uh-post"><h3>${esc(p.role || 'Post')}</h3><ul>${p.people.map(person).join('')}${open > 0
                    ? `<li class="uh-person is-open"><span class="uh-face">${icon('plus')}</span><span class="uh-name">${T(`${open} open`, `${open} bakante`)}</span></li>` : ''}</ul></li>`;
            }).join('');
            const g = B.groups(board, c.me);
            const names = (label, list) => (list.length ? `<h3>${label} (${list.length})</h3><p>${list.map((p) => (p.me ? `<strong>${T('You', 'Ikaw')}</strong>` : esc(p.name))).join(', ')}</p>` : '');
            const none = empty.length ? `<p class="uh-empty"><span class="uh-face">${icon('plus')}</span><span><strong>${T('Open:', 'Bakante:')}</strong> ${empty.map((p) => `${esc(p.role || 'Post')} (${p.need})`).join(', ')}</span></p>` : '';
            return `${posts ? `<ul class="uh-lineup">${posts}</ul>` : (none ? '' : `<p>${T('No one is assigned yet.', 'Wala pang naka-assign.')}</p>`)}${none}
                ${g.yes.length + g.no.length + g.none.length ? `<details class="uh-who"><summary><span>${T(`Can serve: ${g.yes.length} · can’t: ${g.no.length} · no answer: ${g.none.length}`, `Puwede: ${g.yes.length} · hindi: ${g.no.length} · wala pang sagot: ${g.none.length}`)}</span>${icon('chevron')}</summary>
                    ${names(T('Can serve', 'Puwede'), g.yes)}${names(T('Can’t serve', 'Hindi puwede'), g.no)}${names(T('No answer yet', 'Wala pang sagot'), g.none)}</details>` : ''}`;
        }

        /* --------------------------------------------------------- schedule */

        const openPosts = (ev) => B.posts(ev).list.reduce((sum, p) => sum + Math.max(0, p.need - p.people.length), 0);
        const openWord = (ev) => { const n = openPosts(ev); return n ? T(`${n} open`, `${n} bakante`) : T('none open', 'walang bakante'); };

        /** "2 assigned, 6 open", in words. */
        function filled(ev) {
            const n = B.posts(ev).list.reduce((sum, p) => sum + p.people.length, 0);
            const who = n ? T(`${n} assigned`, `${n} naka-assign`) : T('No one assigned yet', 'Wala pang naka-assign');
            return n || openPosts(ev) ? `${who}, ${openWord(ev)}` : who;
        }

        /**
         * web-1.24: the member's own duties first, then the other services of the next 4 weeks; a line opens to
         * its line-up, as on Android (1.39). v = { c, duties, events, view, standing(d), cancelled(d), askable, fromCache }.
         */
        function schedule(v) {
            const mine = new Set(v.duties.map((d) => Number(d.eventId)));
            const others = v.events.filter((e) => !mine.has(Number(e.id)));
            const place = (e) => [B.timeText(e.start), e.venue].filter(Boolean).map(esc).join(' · ');
            const duty = (d) => {
                const s = v.view(d.eventId);
                const off = v.cancelled(d) || !!(s.ev && s.ev.status === 'Cancelled');
                const st = v.standing(d, off);
                return `<li class="uh-ask" data-event="${esc(d.eventId)}">
                    <div class="uh-ask-head"><h3>${esc(day(d.date))}</h3>${pill(st.tone, st.none ? T('Not answered', 'Wala pang sagot') : st.text)}</div>
                    <p class="uh-ask-meta">${[`<strong>${T('Your post:', 'Duty mo:')} ${esc(d.role)}</strong>`, place(d)].filter(Boolean).join(' · ')}</p>
                    ${s.ev && !off ? `<div class="uh-with"><span class="uh-aside">${T('With', 'Kasama mo')}</span><div>${mates(s.ev, s.board, d.role)}</div></div>` : ''}
                    ${off || st.tone === 'no' ? '' : o.guideLink(d.role)}
                    ${st.none && d.date <= v.askable ? `<a class="button button-block" href="#availability">${T('Answer now', 'Sagutin na')}</a>` : ''}
                    ${s.ev && !off ? `<details class="uh-who uh-fold" id="duty-lineup-${esc(d.id)}"><summary><span>${T('Full line-up', 'Buong line-up')} · ${openWord(s.ev)}</span>${icon('chevron')}</summary>${people(v.c, s.ev, s.board, true)}</details>` : ''}</li>`;
            };
            const other = (e) => {
                const s = v.view(e.id);
                const title = esc(day(e.date));
                const meta = [esc(e.type || 'Service'), place(e)].filter(Boolean).join(' · ');
                if (e.status === 'Cancelled') {
                    return `<div class="uh-row uh-off"><span class="uh-row-icon">${icon('calendar')}</span><span class="uh-row-text"><strong>${title}</strong><span>${meta}<span class="uh-said">${pill('no', T('Cancelled', 'Kanselado'))}</span></span></span></div>`;
                }
                return line('calendar', title, `${meta}<span class="uh-said">${filled(s.ev)}</span>`, people(v.c, s.ev, s.board, true), false, 'service-' + esc(e.id));
            };
            if (!v.duties.length && !v.events.length) {
                return `<section class="uh-card uh-state"><span class="uh-row-icon">${icon('calendar')}</span>
                    <h2>${T('No upcoming services yet', 'Wala pang darating na service')}</h2><p>${T('The services of the next 4 weeks show here.', 'Lalabas dito ang mga service sa susunod na 4 na linggo.')}</p></section>`;
            }
            return `<section>${head(T('Your duties', 'Mga duty mo'), v.duties.length || '')}
                ${v.duties.length ? `<ul class="uh-card uh-asks">${v.duties.map(duty).join('')}</ul>`
        : `<div class="uh-card uh-pad"><p>${T('You have no duty yet. You get a notification when your leader assigns you.', 'Wala ka pang duty. Makakatanggap ka ng notification kapag na-assign ka ng leader mo.')}</p></div>`}</section>
                ${section(T('Other services', 'Iba pang service'), others.map(other))}`;
        }

        /**
         * web-1.30, on a computer: every service in the order of its date, with its line-up in view beside it.
         * The same v as schedule(), and the same words.
         */
        function scheduleWide(v) {
            if (!v.duties.length && !v.events.length) return schedule(v);
            const all = new Map(v.events.map((e) => [Number(e.id), { id: e.id, date: e.date, start: e.start, venue: e.venue, type: e.type, off: e.status === 'Cancelled', duties: [] }]));
            v.duties.forEach((d) => {
                const id = Number(d.eventId);
                if (!all.has(id)) all.set(id, { id, date: d.date, start: d.start, venue: d.venue, type: d.eventType, off: false, duties: [] });
                all.get(id).duties.push(d);
            });
            const key = (e) => e.date + (e.start || '');
            const card = (e) => {
                const s = v.view(e.id);
                const mine = e.duties.map((d) => ({ d, off: v.cancelled(d) || e.off })).map(({ d, off }) => ({ d, off, st: v.standing(d, off) }));
                const off = e.off || (mine.length > 0 && mine.every((m) => m.off));
                const own = mine.map(({ d, st }) => `<p class="pc-duty"><strong>${T('Your post:', 'Duty mo:')} ${esc(d.role)}</strong>${pill(st.tone, st.none ? T('Not answered', 'Wala pang sagot') : st.text)}</p>
                    ${st.none && d.date <= v.askable ? `<a class="button" href="#availability">${T('Answer now', 'Sagutin na')}</a>` : ''}${off || st.tone === 'no' ? '' : o.guideLink(d.role)}`).join('');
                return `<li class="uh-ask pc-service${mine.length && !off ? ' is-mine' : ''}" id="service-${esc(e.id)}" data-event="${esc(e.id)}">
                    <div class="pc-service-info"><h3>${esc(day(e.date))}</h3>
                        <p>${[e.type || 'Service', B.timeText(e.start), e.venue].filter(Boolean).map(esc).join(' · ')}</p>
                        ${off && !mine.length ? pill('no', T('Cancelled', 'Kanselado')) : own && `<div class="pc-own">${own}</div>`}
                        ${s.ev && !off ? `<p>${filled(s.ev)}</p>` : ''}</div>
                    ${s.ev && !off ? `<div class="pc-people">${people(v.c, s.ev, s.board)}</div>` : ''}</li>`;
            };
            const list = Array.from(all.values()).sort((a, b) => key(a).localeCompare(key(b)));
            const n = v.duties.length;
            return `<section>${head(T('Services of the next 4 weeks', 'Mga service sa susunod na 4 na linggo'), n ? T(`${n} ${n === 1 ? 'duty' : 'duties'} of yours`, `${n} ang duty mo`) : T('You have no duty yet', 'Wala ka pang duty'))}
                <ul class="uh-card uh-asks">${list.map(card).join('')}</ul></section>`;
        }

        /** Draws the line-up and the word of the partners again from what the open page heard. view(eventId) → { ev, board }. */
        function redraw(root, html, view) {
            const old = root.querySelector('[data-uh-board]');
            if (old) {
                const box = document.createElement('template');
                box.innerHTML = html;
                const next = box.content.firstElementChild;
                const was = old.querySelector('.uh-who');
                const now = next.querySelector('.uh-who');
                if (was && now) now.open = was.open;
                if (old.outerHTML !== next.outerHTML) old.replaceWith(next);
            }
            const card = root.querySelector('.uh-hero');
            const el = card && card.querySelector('[data-uh-mates]');
            const v = el && view(Number(card.getAttribute('data-event')));
            if (!v || !v.ev) return;
            const fresh = document.createElement('dd');
            fresh.innerHTML = mates(v.ev, v.board, card.getAttribute('data-role'));
            if (el.innerHTML !== fresh.innerHTML) el.innerHTML = fresh.innerHTML;
        }

        /* ------------------------------------ announcements, notifications */

        /* web-1.25, as on Android (1.40). What was new when the list was opened: "New" stays for a while, also after going back. */
        const NEW_FOR = 300000;
        let kept = { at: 0, keys: new Set() };
        const stillNew = () => (Date.now() - kept.at < NEW_FOR ? kept.keys : new Set());
        const newPill = () => `<span class="uh-new">${T('New', 'Bago')}</span>`;
        const nothing = (mark, title, text) => `<section class="uh-card uh-state"><span class="uh-row-icon">${icon(mark)}</span><h2>${title}</h2><p>${text}</p></section>`;

        /** Every announcement as a card, the pinned ones first; '' = none. st = the store of what was seen. */
        function news(c, list, st) {
            const fresh = stillNew();
            return B.sortNews(list).map((n) => {
                const isNew = fresh.has('news:' + n.id) || !st.isSeen('news:' + n.id);
                const body = String(n.body || '').trim();
                return `<article class="uh-card uh-news" id="news-${esc(n.id)}">
                    ${n.pinned || isNew ? `<p class="uh-tags">${isNew ? newPill() : ''}${n.pinned ? `<span class="uh-tag">${T('Pinned', 'Naka-pin')}</span>` : ''}</p>` : ''}
                    <h2>${esc(n.title)}</h2>
                    ${body ? `<p class="uh-news-body">${esc(body)}</p>` : ''}
                    <p class="uh-aside">${[n.by, B.agoText(c, n.at)].filter(Boolean).map(esc).join(' · ')}</p></article>`;
            }).join('');
        }

        /* key of a notification → icon, tone, and its group: to answer, a change, or an announcement. */
        const KINDS = [
            [/^duty:/, 'calendar', '', 'change'],
            [/^call:|^pxopen:/, 'swap', 'wait', 'todo'],
            [/^chat:/, 'message', '', 'todo'],
            [/^cancel:/, 'x', 'no', 'change'],
            [/^replaced:|^pxtook:/, 'swap', '', 'change'],
            [/^pxok:/, 'check', 'ok', 'change'],
            [/^ovr:.*:Unavailable$/, 'x', 'no', 'change'],
            [/^ovr:/, 'check', 'ok', 'change'],
            [/^news:/, 'megaphone', '', 'news'],
        ];

        /** The notifications in three groups; '' = none. waits = keys of the own posts without an answer. */
        function inbox(c, feed, st, waits) {
            const before = stillNew();
            const fresh = new Set(feed.map((i) => i.key).filter((key) => before.has(key) || !st.isSeen(key)));
            kept = { at: Date.now(), keys: fresh };
            const groups = { todo: [], change: [], news: [] };
            for (const i of feed) {
                const [, mark, tone, group] = KINDS.find(([re]) => re.test(i.key)) || [null, 'bell', '', 'change'];
                const ask = waits.has(i.key);
                groups[ask ? 'todo' : group].push({ ask, html: `<li><a class="uh-row" href="${esc(ask ? '#availability' : i.href)}"><span class="uh-row-icon"${ask || tone ? ` data-tone="${ask ? 'wait' : tone}"` : ''}>${icon(mark)}</span>
                    <span class="uh-row-text"><strong>${esc(i.title.replace(/^(Announcement|Anunsyo): /, ''))}${fresh.has(i.key) ? ' ' + newPill() : ''}</strong>${i.text ? `<span${/^(news|chat):/.test(i.key) ? ' class="uh-clip"' : ''}>${esc(i.text)}</span>` : ''}
                        <span>${ask ? `<b>${T('Not answered', 'Wala pang sagot')}</b> · ` : ''}${esc(B.agoText(c, i.at))}</span></span>${icon('chevron')}</a></li>` });
            }
            /* Own posts first, then the rest, each from new to old. */
            groups.todo.sort((a, b) => Number(b.ask) - Number(a.ask));
            const part = (name, rows, title, count) => (rows.length ? `<section data-part="${name}">${head(title, count ? rows.length : '')}<ul class="uh-card uh-inbox">${rows.map((r) => r.html).join('')}</ul></section>` : '');
            return part('todo', groups.todo, T('Needs your answer', 'Kailangan ng sagot mo'), true)
                + part('change', groups.change, T('What changed', 'Mga nagbago')) + part('news', groups.news, T('Announcements', 'Mga anunsyo'));
        }

        /* -------------------------------------------------------- messages */

        /**
         * web-1.26, as on Android (1.41): one card of chats; "New message" shows the names in its place.
         * chats = [{ other, name, unread, text, time }], people = [{ key, name, find }]; open = the chat beside the list (computer).
         */
        function chats({ chats: list, people: names, open }) {
            const face = (key, name) => o.avatar(/^m/.test(key) ? key.slice(1) : 0, name, 'chat-avatar');
            const role = (key) => (/^l/.test(key) ? ' <span class="chat-role">Leader</span>' : '');
            const talked = new Set(list.map((c) => c.other));
            const rows = list.map((c) => `<li><a class="uh-row chat-row${c.unread ? ' is-unread' : ''}" href="#chat=${esc(c.other)}"${open && c.other === open ? ' aria-current="page"' : ''}>${face(c.other, c.name)}
                <span class="uh-row-text"><strong>${esc(c.name)}${role(c.other)}</strong><span class="chat-last">${esc(c.text)}</span>
                    <span class="uh-chat-when">${c.unread ? newPill() : ''}${esc(c.time)}</span></span>${icon('chevron')}</a></li>`).join('');
            const pick = names.map((p) => `<li><a class="uh-row chat-person" href="#chat=${esc(p.key)}" data-name="${esc(p.find)}">${face(p.key, p.name)}
                <span class="uh-row-text"><strong>${esc(p.name)}${role(p.key)}</strong>${talked.has(p.key) ? `<span>${T('You have a chat', 'May usapan na kayo')}</span>` : ''}</span>${icon('chevron')}</a></li>`).join('');
            const search = T('Search by name', 'Hanapin ang pangalan');
            return `<details class="chat-new">
                <summary class="button button-block"><span class="uh-chat-open">${icon('plus')}${T('New message', 'Bagong mensahe')}</span><span class="uh-chat-close">${icon('x')}${T('Close', 'Isara')}</span></summary>
                ${names.length ? `<h2>${T('Who will you write to?', 'Kanino ka susulat?')}</h2>
                    <label class="sr-only" for="chat-search">${search}</label>
                    <input id="chat-search" class="text-input" type="search" placeholder="${search}" autocomplete="off" enterkeyhint="search">
                    <ul class="uh-card uh-inbox" id="chat-people">${pick}<li id="chat-none" hidden>${T('No one has that name.', 'Walang ganyang pangalan.')}</li></ul>`
                    : `<p class="uh-card uh-chat-nobody">${T('Nobody to message yet. People show here once they use the app.', 'Wala pang puwedeng i-message. Lalabas dito ang mga tao kapag gumagamit na sila ng app.')}</p>`}
                </details>
                <div class="uh-chats">${rows ? `<ul class="uh-card uh-inbox chat-list" aria-label="${T('Chats', 'Mga usapan')}">${rows}</ul>`
                    : nothing('message', T('No messages yet', 'Wala pang mensahe'), T('Tap “New message” to write to a leader or to another usher.', 'Pindutin ang “Bagong mensahe” para sumulat sa leader o sa kapwa usher.'))}</div>`;
        }

        /* ------------------------------------------------- join, iPhone */

        /** web-1.27, as on Android (1.42): one card; a problem shows under the box. top = the language buttons and a message; pc = on a computer. */
        function join(top, code, problem, pc) {
            return `<div class="uh-home uh-join"><h1>${T('Join as an usher', 'Sumali bilang usher')}</h1>${top}
                <form id="join-form" class="uh-card" novalidate>
                    <label for="code">${T('Type your invite code', 'I-type ang invite code mo')}</label>
                    <p id="code-help">${T('It is in the message your leader sent you, for example in Messenger.', 'Nasa mensahe ito na ipinadala ng leader mo, halimbawa sa Messenger.')}</p>
                    <input id="code" name="code" class="code-input" type="text" value="${esc(code)}" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="12" placeholder="ABCD-1234" enterkeyhint="go" autofocus aria-describedby="${problem ? 'code-error ' : ''}code-help"${problem ? ' aria-invalid="true"' : ''}>
                    ${problem ? `<p class="uh-problem" id="code-error" role="alert">${icon('alert')}<span>${esc(problem)}</span></p>` : ''}
                    <button type="submit" class="button button-block">${T('Join', 'Sumali')}</button>
                    <p class="uh-aside">${pc ? T('You only do this once on this computer. It needs the internet.', 'Isang beses mo lang ito gagawin sa computer na ito. Kailangan ng internet.')
                        : T('You only do this once on this phone. It needs the internet.', 'Isang beses mo lang ito gagawin sa phone na ito. Kailangan ng internet.')}</p>
                </form>
                <p class="uh-join-foot">${T('No code yet? Ask your leader for one.', 'Wala ka pang code? Humingi sa leader mo.')}</p>
                ${o.joinLink()}</div>`;
        }

        /** An iPhone in Safari: the app goes on the Home Screen first. The names of the buttons stay as on the iPhone. */
        function install(top, code) {
            return `<div class="uh-home uh-join"><h1>${T('Add to Home Screen first', 'Ilagay muna sa Home Screen')}</h1>${top}
                <section class="uh-card uh-install"><p>${T('This way your iPhone can get notifications. It takes 3 taps:', 'Para makatanggap ng abiso ang iPhone mo. 3 pindot lang ito:')}</p>
                <ol><li>${T('Tap the <strong>Share</strong> button <span class="share-icon" aria-hidden="true"></span> at the bottom of Safari (on an iPad, at the top).', 'Pindutin ang <strong>Share</strong> <span class="share-icon" aria-hidden="true"></span> sa ibaba ng Safari (sa itaas kung iPad).')}</li>
                    <li>${T('Scroll down and tap <strong>Add to Home Screen</strong>. If you don’t see it, tap <strong>Edit Actions</strong> first.', 'Mag-scroll pababa at pindutin ang <strong>Add to Home Screen</strong>. Kung wala, pindutin muna ang <strong>Edit Actions</strong>.')}</li>
                    <li>${T('Tap <strong>Add</strong>, then open <strong>Ushering</strong> from your Home Screen.', 'Pindutin ang <strong>Add</strong>, tapos buksan ang <strong>Ushering</strong> sa Home Screen mo.')}</li></ol></section>
                ${code ? `<section class="uh-card uh-install"><p>${T('Your invite code. Copy it: you type it once in the app on your Home Screen.', 'Ang invite code mo. Kopyahin ito: ita-type mo ito nang isang beses sa app na nasa Home Screen.')}</p>
                    <p class="uh-code">${esc(code)}</p><button type="button" class="button button-block" data-act="copy">${T('Copy code', 'Kopyahin ang code')}</button></section>` : ''}
                <button type="button" class="button-ghost button-block" data-act="skip-install">${T('Continue in Safari', 'Magpatuloy sa Safari')}</button>
                <p class="uh-join-foot">${T('On an iPhone older than iOS 16.4 there are no notifications, but you can still see your duties here.', 'Sa iPhone na mas luma sa iOS 16.4, walang abiso, pero makikita mo pa rin dito ang mga duty mo.')}</p></div>`;
        }

        /* ---------------------------------------------------------- loading */

        function skeleton(text) {
            const bar = (w, h) => `<span class="uh-bone" style="width:${w}%;height:${h}px"></span>`;
            return `<div class="uh-home" data-uh-loading><p class="uh-updated" role="status">${text || T('Getting your schedule…', 'Kinukuha ang schedule mo…')}</p>
                <div class="uh-card uh-bones" aria-hidden="true">${bar(45, 26)}${bar(80, 30)}${bar(60, 30)}${bar(100, 52)}</div>
                <div class="uh-card uh-bones" aria-hidden="true">${bar(70, 20)}${bar(90, 16)}</div></div>`;
        }

        return { tabs, day, first, icon, pill, head, line, section, nothingOpen, reveal, standing, hero, noDuty, failed, updated, updating, newsRow, lineup, schedule, scheduleWide, news, inbox, chats, join, install, nothing, redraw, skeleton };
    }

    window.HomeView = { create };
}());
