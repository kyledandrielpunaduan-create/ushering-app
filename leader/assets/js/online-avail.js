/*
 * 1.7 Member availability: ushers say in their own app whether they can serve, with a
 * reason when they can't, for one service or for a few days away. The leaders get a
 * notification, and a leader can still set any member's answer (the leader has the
 * final say; the member then sees "Set by your leader" and gets a notification).
 *
 * Firestore:
 *   availability/{eventId}_{memberId}  { eventId, memberId, memberName, date, eventType,
 *       status, reason, by: 'member'|'leader', fromAway, at }
 *   away/{id}          { memberId, memberName, from, to, reason, at }  (days away)
 *   leaderDevices/{device} { uid, email, pushToken, platform, appVersion, at }
 *   config/relay       { url }  where the notification relay (Cloudflare Worker) is
 *
 * Leader phones copy the members' answers into their own database (set_by = 'member'),
 * so the availability page, assigning and reports see them, and publish what a leader
 * set by hand (set_by = 'leader'). Usher phones can't hold the push key, so all
 * notifications from here go through the relay (relay/worker.js).
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, redirect, setFlash, takeFlash, field } = App;
    const icon = (name) => App.icon(name);
    const O = () => App.Online;
    const I = () => App.Online.internals;

    const REASONS = ['Work', 'Sick', 'Out of town', 'Family', 'Other'];
    /* 1.11: usher screens in Taglish or English (usher-lang.js). */
    const UL = () => App.UsherLang || null;
    const T = (en, tl) => (UL() ? UL().t(en, tl) : en);
    const reasonLabel = (r) => (UL() ? UL().reason(r) : r);

    /* 1.11 (review N2): the result of the last answer, shown inside the card that was tapped.
       { anchor: 'av-12' | 'usher-away-box', kind: 'ok' | 'error', text, open } */
    let note = null;
    const setNote = (anchor, kind, text, open) => { note = { anchor, kind, text, open: !!open }; };
    const pendingNote = () => note;
    function noteHtml(anchor) {
        if (!note || note.anchor !== anchor) return '';
        return note.kind === 'error'
            ? `<p class="auth-error usher-card-note" role="alert">${icon('alert')}<span>${esc(note.text)}</span></p>`
            : `<p class="notice-success usher-card-note" role="status">${icon('check')}<span>${esc(note.text)}</span></p>`;
    }
    /* After the page is drawn: the card with the note is scrolled into view, then the note is used up. */
    document.addEventListener('ushering-render', () => {
        if (!note) return;
        const box = document.getElementById(note.anchor);
        const el = (box && box.querySelector('.usher-card-note')) || box;
        note = null;
        if (el && typeof el.scrollIntoView === 'function') {
            try { el.scrollIntoView({ block: 'center' }); } catch (_) { el.scrollIntoView(); }
        }
    });
    const RELAY_KEY = 'ushering-online-relay';
    const DAYS_AHEAD = 60;
    const MAX_AWAY_DAYS = 120;
    const NOTE_MAX = 120;

    /* ------------------------------------------------------------ relay */

    const relayUrl = () => { const url = I().getItem(RELAY_KEY) || ''; return relayOk(url) ? url : ''; };
    const cleanUrl = (url) => String(url || '').trim().replace(/\/+$/, '');
    /* 1.59: sign-ins only go to the ministry's own Cloudflare account, whatever config/relay says. */
    const OWN_RELAY = /^https:\/\/[a-z0-9-]+\.kyledandrielpunaduan\.workers\.dev$/;
    const relayOk = (url) => OWN_RELAY.test(url) || (I().getItem('ushering-online-emulator') === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(url));

    /** The relay address, as the leader saved it in config/relay (cached on this phone). */
    async function relayUrlFresh() {
        try {
            const snap = await I().withTimeout(I().fb.db.doc('config/relay').get(), 8000);
            const saved = snap.exists ? cleanUrl(snap.data().url) : '';
            const url = relayOk(saved) ? saved : '';
            I().setItem(RELAY_KEY, url || null);
            return url;
        } catch (error) {
            return relayUrl();
        }
    }

    /** Asks the relay to send a notification. Never throws: → { ok, ... } */
    async function callRelay(type, id, extra) {
        /* 1.21: a message to many phones goes in parts (the relay's free plan has a limit for each call). */
        let sent = await callRelayOnce(type, id, extra);
        const first = sent;
        for (let n = 0; first.ok && sent.ok && sent.next && n < 10; n += 1) {
            sent = await callRelayOnce(type, id, Object.assign({}, extra, { part: sent.next }));
            if (sent.ok) first.sent = (first.sent || 0) + (sent.sent || 0);
            if (sent.results) first.results = (first.results || []).concat(sent.results);
        }
        return first;
    }
    const callRelayOnce = (type, id, extra) => relayPost('/notify', Object.assign({ type, id }, extra || {}));
    /** Asks the relay something as the one who is signed in. Never throws. */
    async function relayPost(path, data) {
        try {
            const url = await relayUrlFresh();
            if (!url) return { ok: false, error: 'no-relay' };
            const user = I().currentUser();
            if (!user) return { ok: false, error: 'not-signed-in' };
            const token = await user.getIdToken();
            const res = await I().withTimeout(fetch(url + path, {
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

    /* ----------------------------------------------------------- shared */

    const docId = (eventId, memberId) => `${Number(eventId)}_${Number(memberId)}`;

    function reasonText(post) {
        const pick = field(post.reason_pick);
        const note = field(post.note).slice(0, NOTE_MAX);
        if (!REASONS.includes(pick)) return null;
        if (pick === 'Other') return note || 'Other';
        return note ? `${pick}: ${note}` : pick;
    }

    function reasonPicker(prefix, current, required) {
        const cur = String(current || '');
        const curPick = REASONS.find((r) => r !== 'Other' && (cur === r || cur.startsWith(r + ': '))) || (cur ? 'Other' : '');
        const curNote = curPick && curPick !== 'Other' ? cur.slice(curPick.length + 2) : (curPick === 'Other' && cur !== 'Other' ? cur : '');
        return `
            <fieldset class="usher-reasons">
                <legend>${T('Why can’t you serve?', 'Bakit hindi ka makakapag-serve?')}</legend>
                ${REASONS.map((r, i) => `<label class="check-row usher-reason"><input type="radio" name="reason_pick" value="${esc(r)}" id="${prefix}-r${i}"${required ? ' required' : ''}${curPick === r ? ' checked' : ''}><span>${esc(reasonLabel(r))}</span></label>`).join('')}
            </fieldset>
            <div class="field"><label for="${prefix}-note">${T('Details (optional)', 'Detalye (kung gusto mo)')}</label>
                <input id="${prefix}-note" type="text" name="note" maxlength="${NOTE_MAX}" value="${esc(curNote)}" autocomplete="off" placeholder="${T('e.g. night shift', 'hal. night shift')}"></div>`;
    }

    async function getDocs(query) {
        try {
            return await I().withTimeout(query.get(), 12000);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw error;
            return query.get({ source: 'cache' });
        }
    }

    /* ============================================================ USHER */

    /** The services from today on that a member can answer for, soonest first. */
    function comingEvents() {
        const { fb, todayIso, addDays } = I();
        return getDocs(fb.db.collection('events').where('date', '>=', todayIso()).where('date', '<=', addDays(todayIso(), DAYS_AHEAD)).orderBy('date').limit(40));
    }

    /** The services of the next weeks and the member's own answers. jobs = { coming, answers }: already being loaded for the page. */
    async function loadServices(info, jobs) {
        const [evSnap, answers] = await Promise.all([jobs ? jobs.coming : comingEvents(), jobs ? jobs.answers : loadAnswers(info)]);
        const events = [];
        evSnap.forEach((d) => {
            const v = d.data();
            if (v.status !== 'Cancelled' && v.status !== 'Completed') events.push(Object.assign({ id: Number(d.id) }, v));
        });
        return { events, answers, fromCache: !!(evSnap.metadata && evSnap.metadata.fromCache) };
    }

    /**
     * What the member said for one service: { s: 'none' | 'yes' | 'no', duty, onDuty, a }.
     * 1.21: with a post there, before the service day, the answer is the one to the post (onDuty, reply-core.js).
     */
    function wordOn(e, answers, duties, replies) {
        const a = answers.get(e.id);
        const duty = (duties || []).find((d) => Number(d.eventId) === e.id && d.status === 'Assigned');
        if (duty && replies && duty.date > I().todayIso()) {
            return { a, duty, onDuty: true, s: window.ReplyCore.dutyState(replies.replies.get(String(duty.id)), a).s };
        }
        return { a, duty, onDuty: false, s: a ? (a.status === 'Unavailable' ? 'no' : 'yes') : 'none' };
    }

    /** 1.37: how many services still wait for this member's answer, for the Sagot tab. */
    async function countOpen(info, duties, replies, jobs) {
        const { events, answers } = await loadServices(info, jobs);
        return events.filter((e) => wordOn(e, answers, duties, replies).s === 'none').length;
    }

    /* -------------------------------------------------- 1.38: the Sagot page */

    /* What was asked on the page: it stays in its place after the tap, until the next visit. */
    let asked = new Set();
    /* The services on the page, for the sheet with the reasons. */
    let shown = new Map();

    const servePage = (html) => I().usherPage(T('Answer', 'Sagot'), html, { bell: true, tab: 'answer', hello: T('Answer', 'Sagot') });

    route('usher/answer', async () => {
        const info = usherGuard();
        if (!info || !O().config()) return redirect('usher/home');
        const H = App.OnlineHome;
        const staying = !!document.querySelector('[data-uh-page="answer"]');
        const loaded = H.skeleton(servePage, 'usher/answer', 'answer');
        let body;
        try {
            await I().withTimeout(O().ensureFirebase(), 15000, T('The schedule could not be loaded. Check the internet connection.', 'Hindi ma-load ang schedule. Tingnan ang internet connection.'));
            const user = I().currentUser();
            /* Signed out, or removed by the leader: Home says it and asks for a new code. */
            if (!user || user.uid !== info.uid) return redirect('usher/home');
            body = await answerHtml(info, staying);
        } catch (error) {
            console.warn(error);
            if (error && error.code === 'permission-denied') return redirect('usher/home');
            body = H.failed(I().plain(error));
        } finally {
            loaded();
        }
        const flashed = takeFlash();
        const inCard = !!note || body.includes('usher-card-note');
        return servePage(`<div class="uh-home" data-uh-page="answer">
            ${flashed.success && !inCard ? `<p class="notice-success" role="status">${esc(flashed.success)}</p>` : ''}
            ${flashed.error && !inCard ? `<p class="auth-error" role="alert">${icon('alert')}<span>${esc(flashed.error)}</span></p>` : ''}
            ${body}</div>`);
    }, { public: true });

    async function answerHtml(info, staying) {
        const H = App.OnlineHome;
        const today = I().todayIso();
        const RP = App.OnlineReply ? App.OnlineReply.core : null;
        const [services, mine, replies, awaySnap, people] = await Promise.all([
            loadServices(info),
            I().loadDuties(info),
            RP ? RP.load() : null,
            getDocs(I().fb.db.collection('away').where('memberId', '==', info.memberId)),
            App.OnlineChat ? App.OnlineChat.loadDirectory().catch(() => []) : [],
        ]);
        const { events, answers } = services;
        if (services.fromCache && !events.length && !mine.duties.length) throw new Error(T('You are offline, and no schedule is saved on this phone yet.', 'Offline ka, at wala pang naka-save na schedule sa phone na ito.'));
        const ctx = { events: mine.events, answers, leaderKey: '', requests: null, people, replies };
        const list = events.map((e) => {
            const w = wordOn(e, answers, mine.duties, replies);
            return { e, w, html: controls(e, w, ctx) };
        });
        if (!staying) asked = new Set();
        const top = list.filter((x) => x.w.s === 'none' || asked.has(x.e.id));
        const rest = list.filter((x) => !top.includes(x));
        const open = list.filter((x) => x.w.s === 'none').length;
        asked = new Set(top.map((x) => x.e.id));
        shown = new Map(list.map((x) => [x.e.id, x]));
        H.setBadges({ answer: open });
        const aways = [];
        awaySnap.forEach((d) => { const v = d.data(); if (v.to >= today) aways.push(Object.assign({ id: d.id }, v)); });
        aways.sort((a, b) => a.from.localeCompare(b.from));
        const count = (n) => (n ? `<span class="uh-aside">${n}</span>` : '');
        return `
            ${services.fromCache ? H.updated(true, 'answer') : ''}
            ${top.length ? `<section id="usher-availability"><div class="dash-section-head"><h2>${open ? T('Needs your answer', 'Kailangan ng sagot mo') : T('All answered', 'Nasagot mo na lahat')}</h2>${count(open)}</div>
                <ul class="uh-card uh-asks">${top.map(askCard).join('')}</ul></section>` : nothingOpen(events.length)}
            ${awayHtml(aways, today)}
            ${rest.length ? `<section><div class="dash-section-head"><h2>${T('Your answers', 'Mga nasagot mo na')}</h2>${count(rest.length)}</div>
                <div class="uh-card">${rest.map(answeredLine).join('')}</div></section>` : ''}
            ${services.fromCache ? '' : H.updated(false, 'answer')}`;
    }

    const nothingOpen = (some) => `<section class="uh-card uh-state" id="usher-availability"><span class="dash-row-icon">${icon(some ? 'check' : 'calendar')}</span>
        <h2>${some ? T('All answered. Thank you!', 'Nasagot mo na lahat. Salamat!') : T('No upcoming services yet', 'Wala pang darating na service')}</h2>
        <p>${some ? T('You can still change an answer below.', 'Puwede mo pang palitan ang sagot sa ibaba.') : T('New services show here so you can answer.', 'Lalabas dito ang mga bagong service para masagot mo.')}</p></section>`;

    /** Someone's status in words: the same pills as on Home. */
    function pillOf(w) {
        const H = App.OnlineHome;
        if (w.s === 'none') return H.pill('wait', T('Not answered', 'Wala pang sagot'));
        if (w.onDuty) return w.s === 'yes' ? H.pill('ok', T('You accepted', 'Tinanggap mo')) : H.pill('no', T('You can’t serve', 'Hindi mo kaya'));
        return w.s === 'yes' ? H.pill('ok', T('Available', 'Puwede ka')) : H.pill('no', T('Can’t serve', 'Hindi puwede'));
    }

    const place = (e) => [window.BoardCore.timeText(e.start), e.venue].filter(Boolean).map(esc).join(' · ');
    const about = (e, w) => (w.duty ? `<strong>${T('Your post:', 'May duty ka:')} ${esc(w.duty.role)}</strong>` : esc(e.type || 'Service')) + (place(e) ? ' · ' + place(e) : '');

    const askCard = ({ e, w, html }) => `<li class="uh-ask" id="av-${e.id}">
        <div class="uh-ask-head"><h3>${esc(App.OnlineHome.day(e.date))}</h3>${pillOf(w)}</div>
        <p class="uh-ask-meta">${about(e, w)}</p>${html}</li>`;

    const answeredLine = ({ e, w, html }) => App.OnlineHome.line('calendar', esc(App.OnlineHome.day(e.date)), `${about(e, w)}<span class="uh-said">${pillOf(w)}</span>`, html, { id: 'av-' + e.id });

    /** The buttons of one service. An answer to a post is reply-core.js's box; the rest is "Can you serve?". */
    function controls(e, w, ctx) {
        if (w.onDuty) return I().dutyActions(w.duty, ctx).html;
        const { a, s } = w;
        const why = a && a.status === 'Unavailable' && a.reason ? esc(reasonLabel(a.reason)) : '';
        const reason = why ? `<p class="usher-avail-reason">${T('Reason:', 'Dahilan:')} ${why}</p>` : '';
        if (a && a.by === 'leader') {
            return `${reason}<p class="usher-avail-lock">${icon('lock')}<span>${T('Set by your leader. Talk to your leader if this needs to change.', 'Ang leader mo ang nag-set nito. Kausapin ang leader mo kung kailangang baguhin.')}</span></p>`;
        }
        const yes = `<form method="post" data-action="usher/availability">
                <input type="hidden" name="event_id" value="${e.id}"><input type="hidden" name="status" value="Available">
                <button type="submit" class="${s === 'none' ? 'button' : 'button-secondary'} button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${s === 'no' ? '' : icon('check')}<span class="button-label">${s === 'no' ? T('I can after all', 'Puwede na pala ako') : T('I can serve', 'Puwede ako')}</span></button></form>`;
        const no = `<button type="button" class="button-secondary button-block" data-av-why="${e.id}" aria-haspopup="dialog">${s === 'none' ? icon('x') : ''}<span class="button-label">${s === 'no' ? T('Change the reason', 'Palitan ang dahilan') : (s === 'yes' ? T('I can’t after all…', 'Hindi na pala ako puwede…') : T('I can’t', 'Hindi puwede'))}</span></button>`;
        return `${reason}${s === 'no' ? '' : deadline(e)}${s === 'no' ? serviceDay(e, w) : ''}${noteHtml('av-' + e.id)}<div class="uh-pair">${s === 'yes' ? '' : yes}${no}</div>`;
    }

    /* 1.13 (Kyle's rule): answer before 12:00 AM of the service day; from then until it starts, find your own replacement. */
    const late = (e) => (App.Suggest ? App.Suggest.nowLocal() >= App.Suggest.deadlineOf(e.date) : false);

    function deadline(e) {
        const { addDays, todayIso, fmt } = I();
        if (!App.Suggest || late(e) || e.date > addDays(todayIso(), 6)) return '';
        const last = esc(fmt(addDays(e.date, -1), 'short'));
        return `<p class="usher-deadline">${icon('clock')}<span>${T(`Can’t serve? Tell your leaders by ${last}, 11:59 PM. On the service day itself, you find your own replacement.`, `Hindi makakapag-serve? Sabihan ang mga leader hanggang ${last}, 11:59 PM. Sa mismong araw ng service, ikaw na ang maghahanap ng kapalit.`)}</span></p>`;
    }

    /* 1.14: the request itself is on the duty on Home (online-proxy.js); here only the way to it. */
    function serviceDay(e, w) {
        if (!w.duty || !late(e) || !App.OnlineProxy.inWindow(e.date, e.start)) return '';
        return `<div class="notice-warn usher-proxy" role="note"><p>${T('It’s already the service day and you have a post. If you back out now, find your own replacement.', 'Araw na ng service at may post ka. Kung magba-back out ka ngayon, ikaw na ang maghahanap ng kapalit.')}</p>
            <a class="button-secondary button-block" href="#/usher/home?proxy=${esc(w.duty.id)}">${T('Go to Find a replacement', 'Pumunta sa Hanap ng kapalit')}</a></div>`;
    }

    /** "I can't": one tap on the reason sends it. The details are optional and go along when filled in. */
    function openReasons(eventId) {
        const item = shown.get(eventId);
        if (!item) return;
        const { e, w } = item;
        const cur = w.a && w.a.status === 'Unavailable' ? String(w.a.reason || '') : '';
        const known = REASONS.find((r) => r !== 'Other' && (cur === r || cur.startsWith(r + ': ')));
        const details = known ? cur.slice(known.length + 2) : (cur === 'Other' ? '' : cur);
        const picked = known || (cur ? 'Other' : '');
        App.openSheet({
            title: T('Why can’t you serve?', 'Bakit hindi ka puwede?'),
            id: 'usher-why',
            className: 'uh-why',
            html: `<p class="usher-help">${esc(App.OnlineHome.day(e.date))} · ${T('Only leaders see the reason.', 'Mga leader lang ang makakakita ng dahilan.')}</p>
                ${serviceDay(e, w)}
                <form method="post" data-action="usher/availability">
                    <input type="hidden" name="event_id" value="${e.id}"><input type="hidden" name="status" value="Unavailable">
                    <div class="field"><label for="why-note">${T('Details (optional)', 'Detalye (kung gusto mo)')}</label>
                        <input id="why-note" type="text" name="note" maxlength="${NOTE_MAX}" value="${esc(details)}" autocomplete="off" placeholder="${T('e.g. night shift', 'hal. night shift')}"></div>
                    <p class="uh-why-lead">${T('Tap the reason to send it:', 'Pindutin ang dahilan para maipadala:')}</p>
                    ${REASONS.map((r) => `<button type="submit" class="button-secondary button-block" name="reason_pick" value="${esc(r)}"${picked === r ? ' aria-current="true"' : ''} data-busy-label="${T('Sending…', 'Ipinapadala…')}">${esc(reasonLabel(r))}</button>`).join('')}
                </form>
                <button type="button" class="button-ghost button-block" data-sheet-close>${T('Never mind', 'Huwag na')}</button>`,
        });
    }
    document.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-av-why]') : null;
        if (button) openReasons(Number(button.getAttribute('data-av-why')));
    });
    /* Enter in the details must not send the first reason by itself. */
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target instanceof Element && event.target.id === 'why-note') { event.preventDefault(); event.target.blur(); }
    });

    function awayHtml(aways, today) {
        const { fmt } = I();
        const row = (w) => `
                <li class="list-row usher-away-row">
                    <span class="list-row-main"><span class="list-row-title">${esc(fmt(w.from, 'short'))}${w.to !== w.from ? ' – ' + esc(fmt(w.to, 'short')) : ''}</span>
                        <span class="list-row-meta">${esc(reasonLabel(w.reason || ''))}</span></span>
                    <form method="post" data-action="usher/away-remove" data-confirm="${T('Your leaders will see you as not answered again for those days.', 'Makikita ka ulit ng mga leader na walang sagot sa mga araw na iyon.')}" data-confirm-title="${T('Remove these days?', 'Alisin ang mga araw na ito?')}" data-confirm-ok="${T('Remove', 'Alisin')}" data-confirm-cancel="${T('Cancel', 'Huwag')}">
                        <input type="hidden" name="id" value="${esc(w.id)}">
                        <button type="submit" class="button-ghost">${T('Remove', 'Alisin')}</button></form>
                </li>`;
        const open = note && note.anchor === 'usher-away-box' && note.open;
        return `<section id="usher-away-box"><div class="dash-section-head"><h2>${T('Days you’re away', 'Mga araw na wala ka')}</h2></div>
            ${noteHtml('usher-away-box')}
            <div class="uh-card">
                ${aways.length ? `<ul class="usher-away">${aways.map(row).join('')}</ul>` : ''}
                <details class="uh-line usher-away-add"${open ? ' open' : ''}><summary class="dash-row"><span class="dash-row-icon">${icon('calendar')}</span>
                    <span class="dash-row-text"><span class="dash-row-title">${T('Add days I’m away', 'Ilagay ang mga araw na wala ako')}</span>
                        <span class="dash-row-meta">${T('Add them once: every service in them is marked “can’t serve”.', 'Isang lagay lang: lahat ng service sa mga araw na iyon ay mamarkahang “hindi puwede”.')}</span></span>${icon('chevron')}</summary>
                    <form method="post" data-action="usher/away" class="usher-avail-form uh-line-body">
                        <div class="field"><label for="away-from">${T('From', 'Mula')}</label><input id="away-from" type="date" name="from" min="${today}" value="${today}" required></div>
                        <div class="field"><label for="away-to">${T('To', 'Hanggang')}</label><input id="away-to" type="date" name="to" min="${today}" value="${today}" required></div>
                        ${reasonPicker('away', '', true)}
                        <button type="submit" class="button button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${T('Send to my leaders', 'Ipadala sa mga leader')}</button>
                    </form>
                </details>
            </div></section>`;
    }

    /* 1.13: "Ask someone to take my place" opens the share sheet (Messenger) with a ready message. */
    document.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-usher-proxy]') : null;
        if (!button) return;
        if (typeof App.share === 'function') App.share({ title: T('Ushering: need a replacement', 'Ushering: kailangan ng kapalit'), text: button.getAttribute('data-usher-proxy') });
    });

    /** Ends a write: waits for the server for a while, else it is sent when the phone is back online. */
    async function commit(promise) {
        try {
            await I().withTimeout(promise, 15000);
            return true;
        } catch (error) {
            if (error && error.code === 'timeout') return false;
            throw error;
        }
    }

    /** The usher's own answers, by event id (for the duty cards, review N1). */
    async function loadAnswers(info) {
        const snap = await getDocs(I().fb.db.collection('availability').where('memberId', '==', info.memberId));
        const map = new Map();
        snap.forEach((d) => { const v = d.data(); map.set(Number(v.eventId), v); });
        return map;
    }

    function usherGuard() {
        const info = I().usherInfo();
        if (!info || !O().usherMode()) return null;
        return info;
    }

    route('usher/availability', async ({ post }) => {
        const info = usherGuard();
        if (!info) return redirect('usher/join');
        let anchor = '';
        let keepOpen = false;
        try {
            await O().ensureFirebase();
            const { fb, serverTime } = I();
            const eventId = Number(post.event_id);
            const status = post.status === 'Unavailable' ? 'Unavailable' : 'Available';
            if (!Number.isSafeInteger(eventId) || eventId <= 0) throw new Error(T('That service was not found.', 'Hindi makita ang service na iyon.'));
            anchor = 'av-' + eventId;
            let reason = null;
            if (status === 'Unavailable') {
                reason = reasonText(post);
                if (!reason) { keepOpen = true; throw new Error(T('Choose why you can’t serve.', 'Pumili kung bakit hindi ka makakapag-serve.')); }
            }
            const ref = fb.db.doc('availability/' + docId(eventId, info.memberId));
            let ev = null;
            try { ev = await getDocs(fb.db.doc('events/' + eventId)); } catch (_) { /* below */ }
            if (!ev || !ev.exists) throw new Error(T('That service was not found. Tap Refresh.', 'Hindi makita ang service na iyon. Pindutin ang I-refresh.'));
            let old = null;
            try { old = await getDocs(ref); } catch (_) { /* not answered yet */ }
            if (old && old.exists && old.data().by === 'leader') throw new Error(T('Your leader already set this one. Talk to your leader if it needs to change.', 'Na-set na ito ng leader mo. Kausapin ang leader mo kung kailangang baguhin.'));
            const e = ev.data();
            const online = await commit(ref.set({
                eventId, memberId: info.memberId, memberName: info.name || '', date: e.date, eventType: e.type || '',
                status, reason, by: 'member', fromAway: null, at: serverTime(),
            }));
            let msg;
            if (online) {
                if (App.OnlineBoard) await App.OnlineBoard.markMine([eventId], status);
                const sent = await callRelay('availability', docId(eventId, info.memberId));
                msg = sent.ok ? T('Sent to your leaders.', 'Naipadala na sa mga leader mo.') : T('Saved. Your leaders will see it in their app.', 'Na-save. Makikita ito ng mga leader mo sa app nila.');
            } else {
                msg = T('Saved on this phone. It will be sent when you are online.', 'Na-save sa phone na ito. Ipapadala ito kapag may internet ka na.');
            }
            setFlash('success', msg);
            if (anchor) setNote(anchor, 'ok', msg, false);
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
            if (anchor) setNote(anchor, 'error', I().plain(error), keepOpen);
        }
        return redirect('usher/answer');
    }, { public: true, post: true });

    /**
     * 1.59: a member has 20 places for days away (m<id>n0 to n19; the rules allow no other), so nobody can fill the database.
     * A place whose days are over is used again.
     */
    async function awayPlace(db, memberId) {
        const kept = new Map();
        (await getDocs(db.collection('away').where('memberId', '==', memberId))).forEach((d) => kept.set(d.id, d.data()));
        const ids = Array.from({ length: 20 }, (_, i) => 'm' + Number(memberId) + 'n' + i);
        const id = ids.find((x) => !kept.has(x)) || ids.find((x) => String(kept.get(x).to) < I().todayIso());
        if (!id) throw new Error(T('You already have 20 entries for days away. Remove one first.', 'May 20 ka nang nakalistang araw na wala ka. Mag-alis muna ng isa.'));
        return db.doc('away/' + id);
    }

    route('usher/away', async ({ post }) => {
        const info = usherGuard();
        if (!info) return redirect('usher/join');
        try {
            await O().ensureFirebase();
            const { fb, serverTime, todayIso, addDays } = I();
            const iso = /^\d{4}-\d{2}-\d{2}$/;
            const from = field(post.from);
            const to = field(post.to) || from;
            if (!iso.test(from) || !iso.test(to)) throw new Error(T('Choose the first and last day.', 'Piliin ang unang araw at ang huling araw.'));
            if (to < from) throw new Error(T('The last day is before the first day.', 'Mas maaga ang huling araw kaysa sa unang araw.'));
            if (to < todayIso()) throw new Error(T('Those days are already over.', 'Tapos na ang mga araw na iyon.'));
            if (addDays(from, MAX_AWAY_DAYS) < to) throw new Error(T(`Choose ${MAX_AWAY_DAYS} days or fewer.`, `Pumili ng ${MAX_AWAY_DAYS} araw o mas kaunti.`));
            const reason = reasonText(post);
            if (!reason) throw new Error(T('Choose why you can’t serve.', 'Pumili kung bakit hindi ka makakapag-serve.'));
            const db = fb.db;
            const awayRef = await awayPlace(db, info.memberId);
            const [evSnap, mine] = await Promise.all([
                getDocs(db.collection('events').where('date', '>=', from).where('date', '<=', to)),
                getDocs(db.collection('availability').where('memberId', '==', info.memberId)),
            ]);
            const lockedEvents = new Set();
            mine.forEach((d) => { const v = d.data(); if (v.by === 'leader') lockedEvents.add(Number(v.eventId)); });
            const batch = db.batch();
            const marked = [];
            batch.set(awayRef, { memberId: info.memberId, memberName: info.name || '', from, to, reason, at: serverTime() });
            evSnap.forEach((d) => {
                const v = d.data();
                const eventId = Number(d.id);
                if (v.status === 'Cancelled' || v.status === 'Completed' || lockedEvents.has(eventId)) return;
                batch.set(db.doc('availability/' + docId(eventId, info.memberId)), {
                    eventId, memberId: info.memberId, memberName: info.name || '', date: v.date, eventType: v.type || '',
                    status: 'Unavailable', reason, by: 'member', fromAway: awayRef.id, at: serverTime(),
                });
                marked.push(eventId);
            });
            const online = await commit(batch.commit());
            let msg;
            if (online) {
                if (App.OnlineBoard) await App.OnlineBoard.markMine(marked, 'Unavailable');
                const sent = await callRelay('away', awayRef.id);
                msg = sent.ok ? T('Sent to your leaders.', 'Naipadala na sa mga leader mo.') : T('Saved. Your leaders will see it in their app.', 'Na-save. Makikita ito ng mga leader mo sa app nila.');
            } else {
                msg = T('Saved on this phone. It will be sent when you are online.', 'Na-save sa phone na ito. Ipapadala ito kapag may internet ka na.');
            }
            setFlash('success', msg);
            setNote('usher-away-box', 'ok', msg, false);
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
            setNote('usher-away-box', 'error', I().plain(error), true);
        }
        return redirect('usher/answer');
    }, { public: true, post: true });

    route('usher/away-remove', async ({ post }) => {
        const info = usherGuard();
        if (!info) return redirect('usher/join');
        try {
            await O().ensureFirebase();
            const db = I().fb.db;
            const id = field(post.id);
            if (!/^[A-Za-z0-9]{1,40}$/.test(id)) throw new Error(T('Not found.', 'Hindi makita.'));
            const away = await getDocs(db.doc('away/' + id));
            if (!away.exists || Number(away.data().memberId) !== Number(info.memberId)) throw new Error(T('Not found. Tap Refresh.', 'Hindi makita. Pindutin ang I-refresh.'));
            const mine = await getDocs(db.collection('availability').where('memberId', '==', info.memberId));
            const batch = db.batch();
            const cleared = [];
            mine.forEach((d) => { const v = d.data(); if (v.fromAway === id && v.by === 'member' && String(v.date) >= I().todayIso()) { batch.delete(d.ref); cleared.push(Number(v.eventId)); } });
            batch.delete(away.ref);
            const online = await commit(batch.commit());
            if (online && App.OnlineBoard) await App.OnlineBoard.markMine(cleared, null);
            const msg = online ? T('Removed.', 'Naalis na.') : T('Removed on this phone. It will be sent when you are online.', 'Naalis sa phone na ito. Ipapadala ito kapag may internet ka na.');
            setFlash('success', msg);
            setNote('usher-away-box', 'ok', msg, false);
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
            setNote('usher-away-box', 'error', I().plain(error), false);
        }
        return redirect('usher/answer');
    }, { public: true, post: true });

    /* =========================================================== LEADER */

    const leaderState = { unsubAv: null, unsubAway: null, uid: null, away: new Map(), firstAv: true, applying: false, error: '' };

    function stopLeader() {
        if (App.OnlineProxy) App.OnlineProxy.stopLeader();
        if (App.OnlineReply) App.OnlineReply.stopLeader();
        for (const k of ['unsubAv', 'unsubAway']) {
            if (leaderState[k]) { try { leaderState[k](); } catch (_) { /* gone */ } }
            leaderState[k] = null;
        }
        leaderState.uid = null;
    }

    function startLeader() {
        const { fb, currentUser, todayIso, addDays } = I();
        const user = currentUser();
        if (!fb.db || !user || window.AccountCore.isMember(user)) return;
        if (leaderState.unsubAv && leaderState.uid === user.uid) {
            if (App.OnlineProxy) App.OnlineProxy.startLeader();
            if (App.OnlineReply) App.OnlineReply.startLeader();
            return;
        }
        stopLeader();
        if (App.OnlineProxy) App.OnlineProxy.startLeader();
        if (App.OnlineReply) App.OnlineReply.startLeader();
        leaderState.uid = user.uid;
        leaderState.firstAv = true;
        const since = addDays(todayIso(), -7);
        leaderState.unsubAv = fb.db.collection('availability').where('date', '>=', since).onSnapshot((snap) => {
            try { onAnswers(snap); } catch (error) { console.error(error); }
            leaderState.firstAv = false;
        }, (error) => { console.warn(error); leaderState.error = I().plain(error); stopLeader(); });
        leaderState.unsubAway = fb.db.collection('away').onSnapshot((snap) => {
            leaderState.away.clear();
            snap.forEach((d) => leaderState.away.set(d.id, d.data()));
            applyAway().catch((e) => console.warn(e));
        }, (error) => { console.warn(error); });
    }

    /** Copies the members' answers into this phone's database (unless a leader set that one). */
    /** A Firestore time as "YYYY-MM-DD HH:MM:SS" in this phone's time, or null. */
    function localTime(ts) {
        try {
            const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
            if (!d || isNaN(d.getTime())) return null;
            const p = (n) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
        } catch (_) {
            return null;
        }
    }

    function onAnswers(snap) {
        const news = [];
        let changed = 0;
        DB.transaction(() => {
            snap.docChanges().forEach((change) => {
                const d = change.doc;
                if (d.metadata && d.metadata.hasPendingWrites) return;
                const v = d.data() || {};
                if (v.by !== 'member') return;
                const eventId = Number(v.eventId);
                const memberId = Number(v.memberId);
                if (!DB.value('SELECT 1 FROM events WHERE id = :id', { id: eventId })) return;
                if (!DB.value('SELECT 1 FROM members WHERE id = :id', { id: memberId })) return;
                const existing = DB.one('SELECT status, reason, set_by FROM availability WHERE event_id = :e AND member_id = :m', { e: eventId, m: memberId });
                if (change.type === 'removed') {
                    if (existing && existing.set_by === 'member') {
                        DB.run("DELETE FROM availability WHERE event_id = :e AND member_id = :m AND set_by = 'member'", { e: eventId, m: memberId });
                        changed += 1;
                    }
                    return;
                }
                if (existing && existing.set_by === 'leader') return;
                const status = v.status === 'Unavailable' ? 'Unavailable' : 'Available';
                const reason = status === 'Unavailable' ? (String(v.reason || '').slice(0, 255) || null) : null;
                if (existing && existing.set_by === 'member' && existing.status === status && (existing.reason || null) === reason) return;
                /* 1.13: when the member answered (not when this phone heard of it), for the 12 PM deadline. */
                const at = localTime(v.at);
                DB.run(`INSERT INTO availability (event_id, member_id, status, reason, set_by, submitted_at)
                        VALUES (:e, :m, :status, :reason, 'member', COALESCE(:at, datetime('now', 'localtime')))
                        ON CONFLICT (event_id, member_id) DO UPDATE SET status = excluded.status, reason = excluded.reason, set_by = 'member',
                            submitted_at = excluded.submitted_at`,
                    { e: eventId, m: memberId, status, reason, at });
                changed += 1;
                if (!leaderState.firstAv && !v.fromAway) news.push(`${v.memberName || 'A member'}: ${status === 'Unavailable' ? 'can’t serve' : 'available'} (${v.eventType || 'service'})`);
            });
        });
        if (!changed) return;
        DB.persist().catch((e) => console.warn(e));
        if (typeof App.afterSave === 'function') App.afterSave();
        I().refreshAfterRemote();
        if (news.length && typeof App.toast === 'function') {
            App.toast(news.length === 1 ? news[0] : `${news.length} members answered their availability.`, { kind: 'info' });
        }
    }

    /** Days away also cover services made later: answer those for the member. */
    async function applyAway() {
        if (leaderState.applying || !leaderState.away.size) return;
        const { fb, serverTime, todayIso } = I();
        if (!fb.db) return;
        leaderState.applying = true;
        try {
            const today = todayIso();
            const batch = fb.db.batch();
            let n = 0;
            for (const [id, w] of leaderState.away) {
                if (!w || !w.to || w.to < today) continue;
                const memberId = Number(w.memberId);
                if (!DB.value('SELECT 1 FROM members WHERE id = :id', { id: memberId })) continue;
                const events = DB.all(`SELECT e.id, e.event_type, e.event_date FROM events e
                    WHERE e.event_date >= :from AND e.event_date <= :to AND e.event_date >= :today
                      AND e.status NOT IN ('Cancelled', 'Completed')
                      AND NOT EXISTS (SELECT 1 FROM availability av WHERE av.event_id = e.id AND av.member_id = :m)`,
                { from: w.from, to: w.to, today, m: memberId });
                for (const e of events) {
                    if (n >= 400) break;
                    batch.set(fb.db.doc('availability/' + docId(e.id, memberId)), {
                        eventId: e.id, memberId, memberName: w.memberName || '', date: e.event_date, eventType: e.event_type,
                        status: 'Unavailable', reason: w.reason || null, by: 'member', fromAway: id, at: serverTime(),
                    });
                    n += 1;
                }
            }
            if (n) await I().withTimeout(batch.commit(), 30000);
        } finally {
            leaderState.applying = false;
        }
    }

    /** What a leader set by hand is published, so the member sees it. */
    function addDocs(docs) {
        const today = I().todayIso();
        const rows = DB.all(`SELECT av.event_id, av.member_id, av.status, av.reason, m.full_name, e.event_type, e.event_date
            FROM availability av
            JOIN events e ON e.id = av.event_id
            JOIN members m ON m.id = av.member_id
            WHERE av.set_by = 'leader' AND e.event_date >= :today AND e.status NOT IN ('Cancelled', 'Completed')`, { today });
        for (const r of rows) {
            docs.set('availability/' + docId(r.event_id, r.member_id), {
                eventId: r.event_id, memberId: r.member_id, memberName: r.full_name, date: r.event_date, eventType: r.event_type,
                status: r.status, reason: r.status === 'Unavailable' ? (r.reason || null) : null, by: 'leader', fromAway: null,
            });
        }
    }

    /** Before publishing: which of the leader's answers are news to the member (they get a notification). */
    async function beforePublish(writes) {
        const out = [];
        const db = I().fb.db;
        const sets = writes.filter((w) => w[0] === 'set' && w[1].startsWith('availability/')).slice(0, 30);
        await Promise.all(sets.map(async ([, path, data]) => {
            try {
                const old = await I().withTimeout(db.doc(path).get({ source: 'server' }), 10000);
                const was = old.exists ? old.data() : null;
                if (was && was.by === 'leader' && was.status === data.status) return;
                if (was && was.status === data.status && (was.reason || null) === (data.reason || null)) return;
                out.push(path.slice('availability/'.length));
            } catch (error) {
                console.warn(error);
            }
        }));
        return out;
    }

    async function afterPublish(ids) {
        for (const id of ids || []) await callRelay('override', id);
        await registerLeaderDevice();
        await applyAway().catch((e) => console.warn(e));
        if (App.OnlineProxy) await App.OnlineProxy.settle().catch((e) => console.warn(e));
        if (App.OnlineChat) await App.OnlineChat.publishDirectory().catch((e) => console.warn(e));
    }

    /** This leader phone's push token, so the relay can tell it about the members' answers. */
    async function registerLeaderDevice(force) {
        const { bridgeWith, nativeCall, fb, currentUser, serverTime, getItem, setItem, deviceId, appVersion, withTimeout } = I();
        if (!bridgeWith('registerPush')) return { ok: false, error: 'Only the Android app gets notifications.' };
        const user = currentUser();
        if (!user || window.AccountCore.isMember(user)) return { ok: false, error: 'Sign in first.' };
        const answer = await nativeCall('registerPush', [JSON.stringify(O().config()), !!force], 90000);
        if (!answer || !answer.ok) return answer || { ok: false };
        const savedKey = 'ushering-online-leader-token';
        const S = App.Session;
        const name = (S && S.user && ((S.user.full_name && App.displayName ? App.displayName(S.user.full_name) : S.user.full_name) || S.user.username)) || user.email || 'Leader';
        const want = user.uid + ':' + answer.token + ':' + name;
        if (force || getItem(savedKey) !== want) {
            await withTimeout(fb.db.doc('leaderDevices/' + deviceId()).set({
                uid: user.uid, email: user.email || '', name, pushToken: answer.token, platform: 'android', appVersion: appVersion(), at: serverTime(),
            }), 20000);
            setItem(savedKey, want);
        }
        return { ok: true };
    }

    function leaderCard() {
        const url = relayUrl();
        return `
    <section class="card online-card" aria-labelledby="online-relay-heading">
        <h2 class="card-heading" id="online-relay-heading">${icon('bell')}<span>Members’ availability</span></h2>
        <p>Members can say in their app if they can serve, with a reason. You get a notification through the <strong>notification relay</strong> (a free Cloudflare Worker that keeps the push key). You still have the final say: what you set for a member on the Availability page is what counts.</p>
        ${url ? '' : '<div class="notice-warn" role="status"><p>Paste the relay address from the setup guide so members’ answers reach you as notifications. Without it, answers still show up in the app.</p></div>'}
        ${I().leaderRole() !== 'owner' ? '<p class="form-help">Only the main leader can change the relay address.</p>' : `<form method="post" data-action="online/index">
            <input type="hidden" name="action" value="relay_save">
            <div class="field"><label for="online-relay">Notification relay address</label>
                <input id="online-relay" type="url" name="relay_url" value="${esc(url)}" placeholder="https://ushering-relay.yourname.workers.dev" autocapitalize="none" spellcheck="false"></div>
            <button type="submit" class="button-secondary" data-busy-label="Checking…">Save</button>
        </form>`}
        ${url ? `<form method="post" data-action="online/index"><input type="hidden" name="action" value="relay_test">
            <button type="submit" class="button-ghost button-block" data-busy-label="Sending…">${icon('bell')}<span class="button-label">Send a test to the leaders’ phones</span></button></form>` : ''}
    </section>`;
    }

    async function handlePost(post) {
        if (post.action === 'relay_save') {
            await I().readRole();
            if (I().leaderRole() !== 'owner') throw new Error('Only the main leader can change this.');
            const url = cleanUrl(post.relay_url);
            if (!url) {
                await I().withTimeout(I().fb.db.doc('config/relay').set({ url: '', at: I().serverTime() }), 20000);
                I().setItem(RELAY_KEY, null);
                setFlash('success', 'Relay address removed.');
                return true;
            }
            if (!relayOk(url)) throw new Error('Paste the address that ends in .kyledandrielpunaduan.workers.dev (from the ministry’s Cloudflare page).');
            let info;
            try {
                const res = await I().withTimeout(fetch(url + '/'), 15000);
                info = await res.json();
            } catch (error) {
                throw new Error('That address did not answer. Check it, and that the worker is deployed.');
            }
            if (!info || info.relay !== 'ushering-ministry') throw new Error('That address is not the Ushering Ministry relay. Paste the code from the setup guide in the worker and deploy again.');
            if (info.project !== O().config().projectId) throw new Error(info.ok === false ? 'The relay has no key yet. Add the SERVICE_ACCOUNT secret in Cloudflare (setup guide).' : `The relay’s key is for the project “${info.project}”, not “${O().config().projectId}”.`);
            await I().withTimeout(I().fb.db.doc('config/relay').set({ url, at: I().serverTime() }), 20000);
            I().setItem(RELAY_KEY, url);
            await registerLeaderDevice(true).catch((e) => console.warn(e));
            setFlash('success', 'Relay saved. Members’ answers will reach your phone.');
            return true;
        }
        if (post.action === 'relay_test') {
            const reg = await registerLeaderDevice(true);
            if (reg && reg.ok === false && reg.error) throw new Error(reg.error);
            const sent = await callRelay('test', 'test');
            if (!sent.ok) throw new Error(sent.error === 'no-relay' ? 'Save the relay address first.' : `The relay could not send: ${sent.error || 'error'}${sent.detail ? ' (' + sent.detail + ')' : ''}`);
            setFlash('success', sent.sent ? `Test sent to ${sent.sent} leader phone${sent.sent === 1 ? '' : 's'}.` : 'The relay works, but no leader phone has notifications on yet.');
            return true;
        }
        return false;
    }

    App.OnlineAvail = {
        countOpen, comingEvents, startLeader, stopLeader, addDocs, beforePublish, afterPublish, leaderCard, handlePost,
        registerLeaderDevice, callRelay, relayPost, relayUrlFresh, applyAway, REASONS, relayUrl, loadAnswers, reasonPicker, reasonText, pendingNote,
        _state: leaderState,
    };
}());
