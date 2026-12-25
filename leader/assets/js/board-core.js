/*
 * 1.17 — the parts that the Android app (leader and usher screens) and the web app share,
 * so both show the same live board, schedule, announcements and notification list.
 * The same file is web/board.js in the web app (copy it there when it changes). No Firebase calls here: the callers load
 * the data and pass a context:
 *   ctx = { T(en, tl), esc(text), today: 'YYYY-MM-DD', links: { schedule, news, inbox, home,
 *           proxy(id), chat(key), event(id) }, me: memberId or 0 }
 *
 * Data shapes:
 *   board/{eventId}   { eventId, date, type, start, venue, status, people: { m<id>: { n, s, by } } }
 *                     s = 'Available' | 'Unavailable' | null (no answer); by = 'member' | 'leader' | 'list' | null
 *   events/{id}       { type, date, start, end, venue, status, roster: [{ memberId, name, role }], slots: [{ role, need }] (1.17.1) }
 *   announcements/{id} { title, body, by, at, pinned }
 */
(function (root) {
    'use strict';

    const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const DAY_NAMES_TL = ['Linggo', 'Lunes', 'Martes', 'Miyerkoles', 'Huwebes', 'Biyernes', 'Sabado'];
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const SCHEDULE_DAYS = 28;
    const FEED_MAX = 40;

    /** Milliseconds from a Firestore Timestamp, a number, a Date or a 'YYYY-MM-DD HH:MM:SS' text. */
    function ms(t) {
        if (!t) return 0;
        if (typeof t === 'number') return t;
        if (typeof t.toMillis === 'function') return t.toMillis();
        if (t instanceof Date) return t.getTime();
        if (typeof t.seconds === 'number') return t.seconds * 1000;
        const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(t));
        if (!m) return 0;
        return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)).getTime();
    }

    function addDays(iso, n) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
        if (!m) return iso;
        const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    /** "Last, First" → "First Last"; the first two words for the board's short chips. */
    function niceName(name) {
        return String(name || '').split(',').map((x) => x.trim()).filter(Boolean).reverse().join(' ');
    }

    function dateText(ctx, iso) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
        if (!m) return String(iso || '');
        const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        const plain = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
        if (iso === ctx.today) return ctx.T('Today', 'Ngayon') + ', ' + plain;
        if (iso === addDays(ctx.today, 1)) return ctx.T('Tomorrow', 'Bukas') + ', ' + plain;
        return `${ctx.T(DAY_NAMES[d.getDay()], DAY_NAMES_TL[d.getDay()])}, ${plain}`;
    }

    function timeText(t) {
        const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
        if (!m) return '';
        const h = Number(m[1]);
        return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
    }

    function agoText(ctx, when, now) {
        const t = ms(when);
        if (!t) return '';
        const mins = Math.max(0, Math.round(((now || Date.now()) - t) / 60000));
        if (mins < 1) return ctx.T('just now', 'ngayon lang');
        if (mins < 60) return ctx.T(`${mins} min ago`, `${mins} min na ang nakalipas`);
        const hours = Math.round(mins / 60);
        if (hours < 24) return ctx.T(`${hours} h ago`, `${hours} oras na ang nakalipas`);
        const days = Math.round(hours / 24);
        if (days < 7) return ctx.T(days === 1 ? 'yesterday' : `${days} days ago`, days === 1 ? 'kahapon' : `${days} araw na ang nakalipas`);
        const d = new Date(t);
        return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    }

    const isOpenEvent = (e) => e && e.status !== 'Cancelled' && e.status !== 'Completed';

    /* ------------------------------------------------------------- board */

    /**
     * 1.21.1: a person's answer on a board: 'Available' | 'Unavailable' | null. "Mark everyone as Available" and
     * "Copy answers" of the leader app (by: 'list') only make people assignable: nobody said they can serve.
     */
    const answerOf = (v) => (!v || (v.s === 'Available' && v.by === 'list') ? null : v.s || null);

    /** 1.21.1: only the requests of services that still exist. known = Set of event ids, null = not known. */
    function liveRequests(requests, known) {
        const all = requests ? Array.from(typeof requests.values === 'function' ? requests.values() : requests) : [];
        return new Map(all.filter((r) => !known || known.has(Number(r.eventId))).map((r) => [String(r.id), r]));
    }

    /** → { yes: [{id, name, me}], no: [...], none: [...] }, each sorted by name. */
    function groups(board, me) {
        const out = { yes: [], no: [], none: [] };
        const people = board && board.people && typeof board.people === 'object' ? board.people : {};
        for (const [key, v] of Object.entries(people)) {
            if (!/^m\d+$/.test(key) || !v) continue;
            const id = Number(key.slice(1));
            const item = { id, name: niceName(v.n) || '?', me: !!me && id === Number(me), by: v.by || null };
            const s = answerOf(v);
            if (s === 'Available') out.yes.push(item);
            else if (s === 'Unavailable') out.no.push(item);
            else out.none.push(item);
        }
        const byName = (a, b) => (a.me !== b.me ? (a.me ? -1 : 1) : a.name.localeCompare(b.name));
        out.yes.sort(byName);
        out.no.sort(byName);
        out.none.sort(byName);
        return out;
    }

    /** The next service from today on that is not cancelled or finished. */
    function nextEvent(events, today) {
        return (events || []).filter((e) => isOpenEvent(e) && e.date >= today)
            .sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')))[0] || null;
    }

    function chips(ctx, list, opts) {
        const o = opts || {};
        if (!list.length) return `<p class="bd-none">${ctx.T('Nobody', 'Wala')}</p>`;
        return `<ul class="bd-names">${list.map((p) => {
            const reason = o.reasons && o.reasons.get(p.id);
            return `<li class="bd-name${p.me ? ' is-me' : ''}">${ctx.esc(p.me ? ctx.T('You', 'Ikaw') : p.name)}${reason ? ` <span class="bd-reason">· ${ctx.esc(reason)}</span>` : ''}</li>`;
        }).join('')}</ul>`;
    }

    /**
     * 1.17.1: the posts of a service, each with the people assigned and how many it needs.
     * ev.slots = [{ role, need }] (from the leader app 1.17.1 on); without it, the posts come from the roster.
     */
    function posts(ev) {
        const roster = ev && Array.isArray(ev.roster) ? ev.roster : [];
        const slots = ev && Array.isArray(ev.slots) ? ev.slots : [];
        const byRole = new Map();
        const get = (role) => {
            if (!byRole.has(role)) byRole.set(role, { role, need: 0, people: [] });
            return byRole.get(role);
        };
        for (const s of slots) get(String(s.role || '')).need += Math.max(0, Math.floor(Number(s.need) || 0));
        for (const r of roster) get(String(r.role || '')).people.push(r);
        const list = [...byRole.values()];
        for (const p of list) p.need = Math.max(p.need, p.people.length);
        return { list, known: slots.length > 0 };
    }

    /** Only pictures the app made itself: a JPEG/PNG data URL or this page's blob URL. */
    function safeFace(src) {
        const v = String(src || '');
        return /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(v) || /^blob:[^"'<>\s]+$/.test(v) ? v : '';
    }

    /** "Dela-cruz, Kyle G." → "KP"; "Maria Santos" → "MS". */
    function initials(name) {
        const text = String(name || '').trim();
        if (!text) return '?';
        let words;
        if (text.includes(',')) {
            const i = text.indexOf(',');
            words = [text.slice(i + 1).trim().split(/\s+/)[0], text.slice(0, i).trim().split(/\s+/)[0]];
        } else {
            const parts = text.split(/\s+/).filter((w) => w && !/^\S\.$/.test(w));
            words = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
        }
        return words.filter(Boolean).map((w) => w.charAt(0)).join('').toUpperCase() || '?';
    }

    /** The line-up, highlighted: every post with who serves there, empty places marked. */
    function lineup(ctx, ev, opts) {
        const o = opts || {};
        const T = ctx.T;
        const { list, known } = posts(ev);
        const filled = list.reduce((n, p) => n + p.people.length, 0);
        const need = list.reduce((n, p) => n + p.need, 0) || (o.required || 0);
        const short = Math.max(0, need - filled);
        const has = !!(o.board && o.board.people);
        /* The word of the person on that post. A leader's mark is not their own word: they still have to accept. */
        const word = (r) => {
            const v = has ? o.board.people['m' + Number(r.memberId)] : null;
            const s = answerOf(v);
            return s === 'Available' && v.by !== 'member' ? null : s;
        };
        const everyone = has ? list.flatMap((p) => p.people.map(word)) : [];
        const no = everyone.filter((s) => s === 'Unavailable').length;
        const wait = everyone.filter((s) => !s).length;
        const status = !known && !o.required ? ''
            : short ? `<span class="bd-tag bd-tag-no">${T(`${short} open`, `Kulang ${short}`)}</span>`
                /* 1.21.1: every place has a name, but "Complete" only when everyone there accepted. */
                : no ? `<span class="bd-tag bd-tag-no">${T(`${no} to replace`, `${no} papalitan`)}</span>`
                    : wait ? `<span class="bd-tag bd-tag-wait">${T(`${wait} no answer yet`, `${wait} wala pang sagot`)}</span>`
                        : (need ? `<span class="bd-tag bd-tag-ok">✓ ${T('Complete', 'Kumpleto')}</span>` : '');
        const head = `<p class="bd-roster-head"><span class="bd-roster-title">${T('Line-up', 'Line-up')}</span>
            <span class="bd-roster-count">${filled}${need ? '/' + need : ''}</span>${status}</p>`;
        if (!list.length) return `<div class="bd-roster is-empty">${head}<p class="bd-none">${T('No one is assigned yet.', 'Wala pang naka-assign.')}</p></div>`;
        const rows = list.map((p) => {
            const open = p.need - p.people.length;
            const mine = p.people.some((r) => ctx.me && Number(r.memberId) === Number(ctx.me));
            const names = p.people.map((r) => {
                const me = ctx.me && Number(r.memberId) === Number(ctx.me);
                /* 1.17.1: photo (or initials) and the person's own answer for this service. */
                const said = word(r);
                const ans = !has ? null
                    : said === 'Available' ? ['ok', '✓', T('Can serve', 'Puwede')]
                        : said === 'Unavailable' ? ['no', '✕', T('Can’t serve', 'Hindi puwede')]
                            : ['wait', '?', T('No answer yet', 'Wala pang sagot')];
                const src = typeof ctx.face === 'function' ? safeFace(ctx.face(Number(r.memberId))) : '';
                const face = src ? `<img class="bd-face" src="${ctx.esc(src)}" alt="">`
                    : `<span class="bd-face bd-face-i" aria-hidden="true">${ctx.esc(initials(r.name))}</span>`;
                return `<span class="bd-person${me ? ' is-me' : ''}"${ans ? ` data-tone="${ans[0]}"` : ''}>${face}<span class="bd-person-name">${ctx.esc(me ? T('You', 'Ikaw') : niceName(r.name))}</span>${ans
                    ? `<span class="bd-ans" title="${ctx.esc(ans[2])}"><span aria-hidden="true">${ans[1]}</span><span class="bd-sr"> ${ctx.esc(ans[2])}</span></span>` : ''}</span>`;
            });
            for (let i = 0; i < open; i += 1) names.push(`<span class="bd-person is-open">${T('Open', 'Bakante')}</span>`);
            return `<li class="bd-slot${p.people.length ? '' : ' is-empty'}${open > 0 ? ' is-short' : ''}${mine ? ' is-mine' : ''}">
                <span class="bd-slot-role">${ctx.esc(p.role || T('Post', 'Post'))}</span><span class="bd-slot-names">${names.join('')}</span></li>`;
        }).join('');
        const legend = o.board && o.board.people && !o.noLegend
            ? `<p class="bd-roster-legend">✓ ${T('can serve', 'puwede')} · ✕ ${T('can’t serve', 'hindi puwede')} · ? ${T('no answer yet', 'wala pang sagot')}</p>` : '';
        return `<div class="bd-roster${short ? ' is-short' : ''}">${head}<ul class="bd-slots">${rows}</ul>${legend}</div>`;
    }

    function whenLine(ctx, ev) {
        return [dateText(ctx, ev.date), timeText(ev.start), ev.venue].filter(Boolean).map(ctx.esc).join(' · ');
    }

    /**
     * The live board card for one service.
     * opts: { reasons: Map(memberId → reason) (leaders only), openSlots, title, action: html, compact }
     */
    function boardCard(ctx, ev, board, opts) {
        const o = opts || {};
        const T = ctx.T;
        if (!ev) {
            return `<section class="bd-card" aria-label="${ctx.esc(T('Live board', 'Live board'))}">
                <p class="bd-kicker"><span class="bd-live" aria-hidden="true"></span>${T('Live board', 'Live board')}</p>
                <p class="bd-none">${T('No coming service yet.', 'Wala pang darating na service.')}</p></section>`;
        }
        const g = groups(board, ctx.me);
        const has = !!(board && board.people && Object.keys(board.people).length);
        const stat = (n, label, tone, glyph) => `<li class="bd-stat" data-tone="${tone}"><span class="bd-stat-n">${n}</span><span class="bd-stat-l"><span aria-hidden="true">${glyph}</span> ${label}</span></li>`;
        return `<section class="bd-card" aria-labelledby="bd-title-${ctx.esc(String(ev.id))}">
            <p class="bd-kicker"><span class="bd-live" aria-hidden="true"></span>${ctx.esc(o.title || T('Live board · next service', 'Live board · susunod na service'))}</p>
            <h2 class="bd-title" id="bd-title-${ctx.esc(String(ev.id))}">${ctx.esc(ev.type || T('Service', 'Service'))}</h2>
            <p class="bd-when">${whenLine(ctx, ev)}</p>
            ${lineup(ctx, ev, { required: o.required, board })}
            ${has ? `<ul class="bd-stats">
                ${stat(g.yes.length, T('Can serve', 'Puwede'), 'ok', '✓')}
                ${stat(g.no.length, T('Can’t serve', 'Hindi puwede'), 'no', '✕')}
                ${stat(g.none.length, T('No answer yet', 'Wala pang sagot'), 'wait', '?')}
            </ul>
            <details class="bd-group"${o.compact ? '' : ' open'}><summary>${T('Can serve', 'Puwede')} (${g.yes.length})</summary>${chips(ctx, g.yes)}</details>
            <details class="bd-group"${o.reasons && g.no.length ? ' open' : ''}><summary>${T('Can’t serve', 'Hindi puwede')} (${g.no.length})</summary>${chips(ctx, g.no, { reasons: o.reasons })}</details>
            <details class="bd-group"><summary>${T('No answer yet', 'Wala pang sagot')} (${g.none.length})</summary>${chips(ctx, g.none)}</details>`
        : `<p class="bd-none">${T('The board shows here once your leader’s app publishes this service.', 'Lalabas dito ang board kapag na-publish na ng app ng leader ang service na ito.')}</p>`}
            ${o.action || ''}
        </section>`;
    }

    /* ---------------------------------------------------------- schedule */

    /** Every coming service for the next SCHEDULE_DAYS days, with its line-up and board counts. */
    function scheduleHtml(ctx, events, boards) {
        const T = ctx.T;
        const until = addDays(ctx.today, SCHEDULE_DAYS);
        const list = (events || []).filter((e) => e && e.date >= ctx.today && e.date <= until && e.status !== 'Completed')
            .sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
        if (!list.length) return `<p class="bd-none">${T('No services in the next 4 weeks yet.', 'Wala pang service sa susunod na 4 na linggo.')}</p>`;
        return `<ul class="bd-schedule">${list.map((ev) => {
            const cancelled = ev.status === 'Cancelled';
            const board = boards && boards.get(Number(ev.id));
            const g = groups(board, ctx.me);
            const mine = ctx.me && Array.isArray(ev.roster) && ev.roster.some((r) => Number(r.memberId) === Number(ctx.me));
            const counts = board && board.people && Object.keys(board.people).length
                ? `<p class="bd-counts"><span data-tone="ok">✓ ${g.yes.length} ${T('can serve', 'puwede')}</span><span data-tone="no">✕ ${g.no.length} ${T('can’t', 'hindi')}</span><span data-tone="wait">? ${g.none.length} ${T('no answer', 'wala pang sagot')}</span></p>` : '';
            return `<li class="bd-day${cancelled ? ' is-cancelled' : ''}${mine ? ' is-mine' : ''}">
                <p class="bd-day-when">${whenLine(ctx, ev)}</p>
                <h3 class="bd-day-title">${ctx.esc(ev.type || 'Service')}${cancelled ? ` <span class="bd-tag bd-tag-no">${T('Cancelled', 'Kanselado')}</span>` : ''}${mine ? ` <span class="bd-tag">${T('You serve', 'May duty ka')}</span>` : ''}</h3>
                ${cancelled ? '' : counts + lineup(ctx, ev, { board, noLegend: true })}
            </li>`;
        }).join('')}</ul>`;
    }

    /* ----------------------------------------------------- announcements */

    function sortNews(list) {
        return (list || []).slice().sort((a, b) => (a.pinned === b.pinned ? ms(b.at) - ms(a.at) : (a.pinned ? -1 : 1)));
    }

    function newsItem(ctx, n, opts) {
        const o = opts || {};
        const body = String(n.body || '').trim();
        return `<li class="bd-news-item${n.pinned ? ' is-pinned' : ''}" id="news-${ctx.esc(n.id)}">
            <p class="bd-news-meta">${n.pinned ? `<span class="bd-tag">${ctx.T('Pinned', 'Naka-pin')}</span> ` : ''}${ctx.esc(n.by || '')}${n.by ? ' · ' : ''}${ctx.esc(agoText(ctx, n.at))}</p>
            <h3 class="bd-news-title">${ctx.esc(n.title)}</h3>
            ${body ? `<p class="bd-news-body">${ctx.esc(body).replace(/\n/g, '<br>')}</p>` : ''}
            ${o.actions ? o.actions(n) : ''}
        </li>`;
    }

    /** The newest (or pinned) announcement of the last 14 days, for the home screen; '' if none. */
    function newsCard(ctx, list) {
        const recent = sortNews(list).filter((n) => n.pinned || Date.now() - ms(n.at) < 14 * 86400000);
        if (!recent.length) return '';
        const more = (list || []).length;
        return `<section class="bd-news-card" aria-label="${ctx.esc(ctx.T('Announcement', 'Anunsyo'))}">
            <p class="bd-kicker">📣 ${ctx.T('Announcement', 'Anunsyo')}</p>
            <ul class="bd-news">${newsItem(ctx, recent[0])}</ul>
            <a class="bd-link" href="${ctx.esc(ctx.links.news)}">${more > 1 ? ctx.T(`All announcements (${more})`, `Lahat ng anunsyo (${more})`) : ctx.T('Open announcements', 'Buksan ang mga anunsyo')}</a>
        </section>`;
    }

    function newsListHtml(ctx, list, opts) {
        const sorted = sortNews(list);
        if (!sorted.length) return `<p class="bd-none">${ctx.T('No announcements yet.', 'Wala pang anunsyo.')}</p>`;
        return `<ul class="bd-news">${sorted.map((n) => newsItem(ctx, n, opts)).join('')}</ul>`;
    }

    /* --------------------------------------------------- notification list */

    /**
     * What was seen, kept on this phone: { seen: {key: 1}, first: {key: ms} }.
     * first = when this phone first noticed an item that has no time of its own (a new duty).
     */
    function store(storage, name) {
        const read = () => {
            try { return JSON.parse(storage.getItem(name) || 'null') || { seen: {}, first: {} }; } catch (_) { return { seen: {}, first: {} }; }
        };
        const write = (v) => { try { storage.setItem(name, JSON.stringify(v)); } catch (_) { /* full */ } };
        return {
            firstSeen(key) {
                const v = read();
                v.first = v.first || {};
                if (!v.first[key]) { v.first[key] = Date.now(); write(v); }
                return v.first[key];
            },
            isSeen(key) { return !!(read().seen || {})[key]; },
            /** Marks these as seen and forgets what is no longer listed. */
            markAll(keys) {
                const v = read();
                const seen = {};
                const first = {};
                for (const k of keys) { seen[k] = 1; if (v.first && v.first[k]) first[k] = v.first[k]; }
                write({ seen, first });
            },
            unread(items) { const s = read().seen || {}; return items.filter((i) => !s[i.key]).length; },
        };
    }

    /**
     * A member's notification list, made from what their app already reads.
     * src = { me, name, duties: [assignment], events: Map(id → event), requests: [proxy] (today),
     *         chats: [{ id, other, name, unread, text, at }], news: [announcement],
     *         answers: Map(eventId → availability) }
     */
    function usherFeed(ctx, src, st) {
        const T = ctx.T;
        const items = [];
        const me = Number(src.me);
        for (const n of src.news || []) {
            items.push({ key: 'news:' + n.id, at: ms(n.at), icon: '📣', title: T('Announcement: ', 'Anunsyo: ') + n.title, text: String(n.body || '').slice(0, 140), href: ctx.links.news });
        }
        for (const a of src.duties || []) {
            if (!a || a.date < addDays(ctx.today, -1)) continue;
            const ev = src.events && src.events.get(Number(a.eventId));
            const when = [dateText(ctx, a.date), timeText(a.start)].filter(Boolean).join(' · ');
            if (a.eventStatus === 'Cancelled' || (ev && ev.status === 'Cancelled')) {
                const key = 'cancel:' + a.eventId;
                items.push({ key, at: st.firstSeen(key), icon: '⚠', title: T('Service cancelled', 'Kanselado ang service'), text: `${a.eventType || ''} · ${when}`, href: ctx.links.home });
            } else if (a.status === 'Assigned') {
                const key = `duty:${a.id}:${a.date}:${a.role}`;
                items.push({ key, at: st.firstSeen(key), icon: '📌', title: T('You’re assigned: ', 'Na-assign ka: ') + (a.role || ''), text: `${a.eventType || ''} · ${when}`, href: ctx.links.home });
            } else if (a.status === 'Replaced' && a.date >= ctx.today) {
                const key = 'replaced:' + a.id;
                items.push({ key, at: st.firstSeen(key), icon: '🔁', title: T('Someone took your post', 'May pumalit sa post mo'), text: `${a.role || ''} · ${a.eventType || ''} · ${when}`, href: ctx.links.home });
            }
        }
        for (const r of liveRequests(src.requests, src.known).values()) {
            if (!r || r.date !== ctx.today) continue;
            const mineReq = Number(r.memberId) === me;
            if (mineReq && (r.status === 'accepted' || r.status === 'done') && r.proxyName) {
                items.push({ key: `pxok:${r.id}`, at: ms(r.at), icon: '✅', title: T('Your replacement: ', 'Ang kapalit mo: ') + niceName(r.proxyName), text: `${r.role || ''} · ${r.eventType || ''}`, href: ctx.links.proxy(r.id) });
            } else if (!mineReq && r.status === 'open' && (!Array.isArray(r.to) || r.to.map(Number).includes(me))) {
                items.push({ key: `pxopen:${r.id}:${ms(r.at)}`, at: ms(r.at), icon: '🙋', title: T(`${niceName(r.memberName)} needs a replacement`, `Naghahanap ng kapalit si ${niceName(r.memberName)}`), text: `${r.role || ''} · ${r.eventType || ''} · ${timeText(r.start)}`, href: ctx.links.proxy(r.id) });
            } else if (Number(r.proxyId) === me && (r.status === 'accepted' || r.status === 'done')) {
                items.push({ key: `pxtook:${r.id}`, at: ms(r.at), icon: '🤝', title: T('You’re the replacement', 'Ikaw ang kapalit'), text: `${r.role || ''} · ${r.eventType || ''} · ${timeText(r.start)}`, href: ctx.links.home });
            }
        }
        /* 1.21: someone declined a post before the service day. calls/ docs, see reply-core.js. */
        const posts = new Set((src.duties || []).filter((d) => d.status === 'Assigned' || d.status === 'Served').map((d) => Number(d.eventId)));
        for (const c of src.calls || []) {
            if (!c || (src.known && !src.known.has(Number(c.eventId))) || c.status !== 'open' || Number(c.memberId) === me || posts.has(Number(c.eventId)) || (c.willing && c.willing['m' + me])) continue;
            items.push({ key: `call:${c.id}`, at: ms(c.at), icon: '🙋', title: T(`Who can take the place of ${niceName(c.memberName)}?`, `Sino ang puwedeng pumalit kay ${niceName(c.memberName)}?`), text: `${c.role || ''} · ${c.eventType || ''} · ${dateText(ctx, c.date)}`, href: ctx.links.proxy(c.id) });
        }
        for (const c of src.chats || []) {
            if (!c.unread) continue;
            items.push({ key: `chat:${c.id}:${ms(c.at)}`, at: ms(c.at), icon: '💬', title: T('Message from ', 'Message mula kay ') + (c.name || ''), text: String(c.text || '').slice(0, 120), href: ctx.links.chat(c.other) });
        }
        if (src.answers) {
            for (const [eventId, v] of src.answers) {
                if (!v || v.by !== 'leader' || (v.date && v.date < ctx.today)) continue;
                items.push({ key: `ovr:${eventId}:${v.status}`, at: ms(v.at) || st.firstSeen(`ovr:${eventId}:${v.status}`), icon: '📝', title: v.status === 'Unavailable' ? T('Your leader marked you as can’t serve', 'Minarkahan ka ng leader na hindi puwede') : T('Your leader marked you as available', 'Minarkahan ka ng leader na puwede'), text: `${v.eventType || ''} · ${dateText(ctx, v.date)}`, href: ctx.links.home });
            }
        }
        return items.sort((a, b) => b.at - a.at).slice(0, FEED_MAX);
    }

    /** The list on the notification screen. */
    function inboxHtml(ctx, items, st) {
        if (!items.length) return `<p class="bd-none">${ctx.T('Nothing new. Announcements, duties, replacement requests and messages show here.', 'Wala pang bago. Dito lalabas ang mga anunsyo, duty, paghahanap ng kapalit at message.')}</p>`;
        return `<ul class="bd-inbox">${items.map((i) => `<li class="bd-inbox-item${st && !st.isSeen(i.key) ? ' is-new' : ''}">
            <a href="${ctx.esc(i.href)}"><span class="bd-inbox-icon" aria-hidden="true">${i.icon}</span><span class="bd-inbox-text"><span class="bd-inbox-title">${ctx.esc(i.title)}</span>${i.text ? `<span class="bd-inbox-body">${ctx.esc(i.text)}</span>` : ''}<span class="bd-inbox-time">${ctx.esc(agoText(ctx, i.at))}${st && !st.isSeen(i.key) ? ` · <strong>${ctx.T('New', 'Bago')}</strong>` : ''}</span></span></a>
        </li>`).join('')}</ul>`;
    }

    /** The bell button with its count. */
    function bellHtml(ctx, count, cls) {
        const label = count ? ctx.T(`Notifications, ${count} new`, `Mga abiso, ${count} bago`) : ctx.T('Notifications', 'Mga abiso');
        return `<a class="bd-bell${cls ? ' ' + cls : ''}" href="${ctx.esc(ctx.links.inbox)}" aria-label="${ctx.esc(label)}" title="${ctx.esc(label)}">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4Z"/><path d="M10 21h4"/></svg>
            <span class="bd-bell-count"${count ? '' : ' hidden'}>${count > 99 ? '99+' : count}</span></a>`;
    }

    /** Updates every bell on the page without drawing it again. */
    function setBell(doc, ctx, count) {
        doc.querySelectorAll('.bd-bell').forEach((a) => {
            const c = a.querySelector('.bd-bell-count');
            if (c) { c.hidden = !count; c.textContent = count > 99 ? '99+' : String(count); }
            const label = count ? ctx.T(`Notifications, ${count} new`, `Mga abiso, ${count} bago`) : ctx.T('Notifications', 'Mga abiso');
            a.setAttribute('aria-label', label);
            a.title = label;
        });
    }

    /**
     * 1.17.1: a member who accepted to take a post shows in the line-up at once, also before a leader's
     * phone has recorded it in the schedule. requests: today's proxies/ docs (an array or a Map).
     */
    function withProxies(ev, board, requests) {
        const list = requests ? Array.from(typeof requests.values === 'function' ? requests.values() : requests) : [];
        if (!ev || !Array.isArray(ev.roster)) return { ev, board };
        let people = board && board.people;
        const roster = ev.roster.map((x) => {
            const r = list.find((q) => q.status === 'accepted' && Number(q.eventId) === Number(ev.id) && q.proxyId
                && Number(q.memberId) === Number(x.memberId) && String(q.role || '') === String(x.role || ''));
            if (!r) return x;
            const key = 'm' + Number(r.proxyId);
            if (people) people = Object.assign({}, people, { [key]: { n: r.proxyName || '', s: 'Available', by: 'member' } });
            return { memberId: Number(r.proxyId), name: r.proxyName || '', role: x.role };
        });
        return { ev: Object.assign({}, ev, { roster }), board: people ? Object.assign({}, board, { people }) : board };
    }

    /**
     * 1.17.1: the parts of the services that the rest of the home page shows (its duty cards and questions).
     * Only when this changes is the whole page loaded again; the board itself is redrawn from what the
     * page already heard, so an answer costs one read on each open screen and not a full load.
     */
    function homeSig(events, me) {
        return (events || []).map((e) => {
            const roster = Array.isArray(e.roster) ? e.roster : [];
            const mine = roster.some((r) => Number(r.memberId) === Number(me));
            return JSON.stringify([Number(e.id), e.date, e.start || null, e.venue || '', e.status, e.type || '',
                mine ? roster.map((r) => [Number(r.memberId), r.role]) : 0]);
        }).sort().join('\n');
    }

    /** Puts the new card in the place of the old one; what was opened stays open, and focus stays. */
    function swapCard(el, html) {
        if (!el || el.boardHtml === html) return;
        const box = document.createElement('template');
        box.innerHTML = html.trim();
        const next = box.content.firstElementChild;
        if (!next) return;
        next.boardHtml = html;
        const parts = (x) => Array.from(x.querySelectorAll('details'));
        const stops = (x) => Array.from(x.querySelectorAll('summary, a'));
        const before = parts(el);
        const after = parts(next);
        if (before.length === after.length) after.forEach((d, i) => { d.open = before[i].open; });
        const at = stops(el).indexOf(document.activeElement);
        el.replaceWith(next);
        if (at >= 0 && stops(next)[at]) stops(next)[at].focus({ preventScroll: true });
    }

    /*
     * 1.49: what a page was drawn from, as text and back, so the app can open with what it showed last.
     * Maps, Sets and Firestore times survive it; a time comes back as { seconds, nanoseconds, toMillis }.
     */
    function pack(v) {
        if (v instanceof Map) return { $m: Array.from(v, ([k, x]) => [k, pack(x)]) };
        if (v instanceof Set) return { $s: Array.from(v) };
        if (Array.isArray(v)) return v.map(pack);
        if (v && typeof v.toMillis === 'function') return { $t: v.toMillis() };
        if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x)]));
        return v;
    }
    function unpack(v) {
        if (Array.isArray(v)) return v.map(unpack);
        if (!v || typeof v !== 'object') return v;
        if (Array.isArray(v.$m)) return new Map(v.$m.map(([k, x]) => [k, unpack(x)]));
        if (Array.isArray(v.$s)) return new Set(v.$s);
        if (typeof v.$t === 'number') return { seconds: Math.floor(v.$t / 1000), nanoseconds: (v.$t % 1000) * 1e6, toMillis: () => v.$t };
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]));
    }

    root.BoardCore = {
        SCHEDULE_DAYS, ms, addDays, niceName, dateText, timeText, agoText, groups, nextEvent, homeSig, withProxies, swapCard, safeFace, initials, posts, answerOf,
        boardCard, scheduleHtml, newsCard, newsListHtml, sortNews, store, usherFeed, liveRequests, inboxHtml, bellHtml, setBell, pack, unpack,
    };
}(typeof window !== 'undefined' ? window : globalThis));
