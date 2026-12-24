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
    const { esc, route, redirect, setFlash, field } = App;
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
        const el = document.getElementById(note.anchor);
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

    const relayUrl = () => I().getItem(RELAY_KEY) || '';
    const cleanUrl = (url) => String(url || '').trim().replace(/\/+$/, '');

    /** The relay address, as the leader saved it in config/relay (cached on this phone). */
    async function relayUrlFresh() {
        try {
            const snap = await I().withTimeout(I().fb.db.doc('config/relay').get(), 8000);
            const url = snap.exists ? cleanUrl(snap.data().url) : '';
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
        }
        return first;
    }
    async function callRelayOnce(type, id, extra) {
        try {
            const url = await relayUrlFresh();
            if (!url) return { ok: false, error: 'no-relay' };
            const user = I().currentUser();
            if (!user) return { ok: false, error: 'not-signed-in' };
            const token = await user.getIdToken();
            const res = await I().withTimeout(fetch(url + '/notify', {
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

    /* ----------------------------------------------------------- shared */

    const docId = (eventId, memberId) => `${Number(eventId)}_${Number(memberId)}`;

    function reasonText(post) {
        const pick = field(post.reason_pick);
        const note = field(post.note).slice(0, NOTE_MAX);
        if (!REASONS.includes(pick)) return null;
        if (pick === 'Other') return note || 'Other';
        return note ? `${pick}: ${note}` : pick;
    }

    function reasonPicker(prefix, current) {
        const cur = String(current || '');
        const curPick = REASONS.find((r) => r !== 'Other' && (cur === r || cur.startsWith(r + ': '))) || (cur ? 'Other' : '');
        const curNote = curPick && curPick !== 'Other' ? cur.slice(curPick.length + 2) : (curPick === 'Other' && cur !== 'Other' ? cur : '');
        return `
            <fieldset class="usher-reasons">
                <legend>${T('Why can’t you serve?', 'Bakit hindi ka makakapag-serve?')}</legend>
                ${REASONS.map((r, i) => `<label class="check-row usher-reason"><input type="radio" name="reason_pick" value="${esc(r)}" id="${prefix}-r${i}"${curPick === r ? ' checked' : ''}><span>${esc(reasonLabel(r))}</span></label>`).join('')}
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

    /** replies = what reply-core.js loaded (1.21), or null. */
    async function usherSection(info, duties, replies) {
        try {
            const { fb, todayIso, addDays, fmt, whenText } = I();
            const relLabel = (iso) => {
                const en = fmt(iso, 'relative') || fmt(iso, 'short');
                return UL() ? UL().relative(iso, en) : en;
            };
            const db = fb.db;
            const today = todayIso();
            const until = addDays(today, DAYS_AHEAD);
            const [evSnap, avSnap, awaySnap] = await Promise.all([
                getDocs(db.collection('events').where('date', '>=', today).where('date', '<=', until).orderBy('date').limit(40)),
                getDocs(db.collection('availability').where('memberId', '==', info.memberId)),
                getDocs(db.collection('away').where('memberId', '==', info.memberId)),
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
                const pill = state === 'yes' ? `<span class="pill pill-ok">${T('Available', 'Makakapag-serve')}</span>`
                    : (state === 'no' ? `<span class="pill pill-danger">${T('Can’t serve', 'Hindi makakapag-serve')}</span>` : `<span class="pill">${T('Not answered', 'Wala pang sagot')}</span>`);
                const locked = a && a.by === 'leader';
                const p = `av-${e.id}`;
                const open = note && note.anchor === p && note.open;
                /* 1.11 (review N3): the answer is a sentence, and the buttons stay plain buttons to change it. */
                /* 1.13 (Kyle's rule): answer before 12:00 AM of the service day; from then until it starts, find your own replacement. */
                const S = App.Suggest;
                const late = S ? S.nowLocal() >= S.deadlineOf(e.date) : false;
                const deadlineLine = !locked && S && state !== 'no' && !late && e.date <= addDays(today, 6)
                    ? `<p class="usher-deadline">${icon('clock')}<span>${T(`Can’t serve? Tell your leaders by ${esc(fmt(addDays(e.date, -1), 'short'))}, 11:59 PM. On the service day itself, you find your own replacement.`, `Hindi makakapag-serve? Sabihan ang mga leader hanggang ${esc(fmt(addDays(e.date, -1), 'short'))}, 11:59 PM. Sa mismong araw ng service, ikaw na ang maghahanap ng kapalit.`)}</span></p>` : '';
                /* 1.14: the request itself is in the duty card (online-proxy.js); here only the way to it. */
                const duty = (duties || []).find((d) => Number(d.eventId) === e.id && d.status === 'Assigned');
                const proxyBox = duty && late && !locked && App.OnlineProxy.inWindow(e.date, e.start) ? `<div class="notice-warn usher-proxy" role="note"><p>${T('It’s already the service day and you have a post. If you back out now, find your own replacement.', 'Araw na ng service at may post ka. Kung magba-back out ka ngayon, ikaw na ang maghahanap ng kapalit.')}</p>
                    <button type="button" class="button-secondary button-block" data-usher-proxy-go="proxy-${esc(duty.id)}">${T('Go to Find a replacement', 'Pumunta sa Hanap ng kapalit')}</button></div>` : '';
                /* 1.21: with a post there, the answer is given once, on the duty card. */
                const onDuty = App.OnlineReply ? App.OnlineReply.core.answeredOnDuty(duty, replies) : '';
                const answerLine = state === 'yes'
                    ? `<p class="usher-answer is-yes">${icon('check')}<span>${T('Your answer: I can serve', 'Sagot mo: Makakapag-serve ako')}</span></p>`
                    : (state === 'no' ? `<p class="usher-answer is-no">${icon('x')}<span>${T('Your answer: I can’t serve', 'Sagot mo: Hindi ako makakapag-serve')}${a.reason ? ' · ' + esc(reasonLabel(a.reason)) : ''}</span></p>` : '');
                return `
                <li class="card usher-duty usher-avail-item" id="${p}">
                    <p class="usher-duty-date">${esc(relLabel(e.date))}</p>
                    <h3 class="usher-duty-title">${esc(e.type || 'Service')}${pill}</h3>
                    <p class="usher-duty-when">${esc(whenText(e))}</p>
                    ${onDuty || (locked && a && a.status === 'Unavailable' && a.reason ? `<p class="usher-avail-reason">${T('Reason:', 'Dahilan:')} ${esc(reasonLabel(a.reason))}</p>` : '')}
                    ${onDuty ? '' : locked ? `<p class="usher-avail-lock">${icon('lock')}<span>${T('Set by your leader. Talk to your leader if this needs to change.', 'Ang leader mo ang nag-set nito. Kausapin ang leader mo kung kailangang baguhin.')}</span></p>` : `
                    ${answerLine}
                    ${deadlineLine}
                    ${state === 'no' ? proxyBox : ''}
                    ${noteHtml(p)}
                    <div class="usher-avail-actions">
                        ${state === 'yes' ? '' : `<form method="post" data-action="usher/availability">
                            <input type="hidden" name="event_id" value="${e.id}"><input type="hidden" name="status" value="Available">
                            <button type="submit" class="button-secondary button-block" aria-pressed="false" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${icon('check')}<span class="button-label">${state === 'no' ? T('Change to: I can serve', 'Palitan: Makakapag-serve ako') : T('I can serve', 'Makakapag-serve ako')}</span></button>
                        </form>`}
                        <details class="usher-avail-cant"${open ? ' open' : ''}>
                            <summary class="button-secondary button-block">${icon('x')}<span class="button-label">${state === 'no' ? T('Change the reason', 'Palitan ang dahilan') : (state === 'yes' ? T('Change to: I can’t serve…', 'Palitan: Hindi ako makakapag-serve…') : T('I can’t serve…', 'Hindi ako makakapag-serve…'))}</span></summary>
                            <form method="post" data-action="usher/availability" class="usher-avail-form">
                                <input type="hidden" name="event_id" value="${e.id}"><input type="hidden" name="status" value="Unavailable">
                                ${state === 'no' ? '' : proxyBox}
                                ${reasonPicker(p, a && a.status === 'Unavailable' ? a.reason : '')}
                                <button type="submit" class="button button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${T('Send to my leaders', 'Ipadala sa mga leader')}</button>
                            </form>
                        </details>
                    </div>`}
                </li>`;
            };

            const awayRow = (w) => `
                <li class="list-row usher-away-row">
                    <span class="list-row-main"><span class="list-row-title">${esc(fmt(w.from, 'short'))}${w.to !== w.from ? ' – ' + esc(fmt(w.to, 'short')) : ''}</span>
                        <span class="list-row-meta">${esc(reasonLabel(w.reason || ''))}</span></span>
                    <form method="post" data-action="usher/away-remove" data-confirm="${T('Your leaders will see you as not answered again for those days.', 'Makikita ka ulit ng mga leader na walang sagot sa mga araw na iyon.')}" data-confirm-title="${T('Remove these days?', 'Alisin ang mga araw na ito?')}" data-confirm-ok="${T('Remove', 'Alisin')}" data-confirm-cancel="${T('Cancel', 'Huwag')}">
                        <input type="hidden" name="id" value="${esc(w.id)}">
                        <button type="submit" class="button-ghost">${T('Remove', 'Alisin')}</button></form>
                </li>`;

            return `
                <h2 class="usher-section" id="usher-availability">${T('Can you serve?', 'Makakapag-serve ka ba?')}</h2>
                <p class="usher-help">${T('Tell your leaders ahead of time. They get a notification right away.', 'Sabihan ang mga leader mo nang maaga. Makakatanggap sila agad ng notification.')}</p>
                ${events.length ? `<ul class="usher-duties usher-avail">${events.map(card).join('')}</ul>`
                    : `<p class="usher-empty">${T('No upcoming services yet.', 'Wala pang darating na service.')}</p>`}
                <h2 class="usher-section">${T('Days you’re away', 'Mga araw na wala ka')}</h2>
                <div id="usher-away-box">
                ${noteHtml('usher-away-box')}
                ${aways.length ? `<ul class="list usher-away">${aways.map(awayRow).join('')}</ul>` : `<p class="usher-help">${T('Going out of town? Add the days once and every service in them is marked “can’t serve”.', 'Aalis ka ba? Ilagay ang mga araw nang isang beses, at lahat ng service sa mga araw na iyon ay mamarkahang “hindi makakapag-serve”.')}</p>`}
                <details class="usher-away-add card"${note && note.anchor === 'usher-away-box' && note.open ? ' open' : ''}>
                    <summary class="button-secondary button-block">${icon('calendar')}<span class="button-label">${T('Add days I’m away', 'Ilagay ang mga araw na wala ako')}</span></summary>
                    <form method="post" data-action="usher/away" class="usher-avail-form">
                        <div class="field"><label for="away-from">${T('From', 'Mula')}</label><input id="away-from" type="date" name="from" min="${today}" value="${today}" required></div>
                        <div class="field"><label for="away-to">${T('To', 'Hanggang')}</label><input id="away-to" type="date" name="to" min="${today}" value="${today}" required></div>
                        ${reasonPicker('away', '')}
                        <button type="submit" class="button button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${T('Send to my leaders', 'Ipadala sa mga leader')}</button>
                    </form>
                </details>
                </div>`;
        } catch (error) {
            console.warn(error);
            return `<h2 class="usher-section">${T('Can you serve?', 'Makakapag-serve ka ba?')}</h2><div class="notice-warn" role="status"><p>${esc(I().plain(error))}</p></div>`;
        }
    }

    /* 1.13: "Ask someone to take my place" opens the share sheet (Messenger) with a ready message. */
    document.addEventListener('click', (event) => {
        const go = event.target instanceof Element ? event.target.closest('[data-usher-proxy-go]') : null;
        if (go) {
            const box = document.getElementById(go.getAttribute('data-usher-proxy-go'));
            if (box) box.scrollIntoView({ block: 'center' });
            return;
        }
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
        return redirect('usher/home');
    }, { public: true, post: true });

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
            const awayRef = db.collection('away').doc();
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
        return redirect('usher/home');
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
            mine.forEach((d) => { const v = d.data(); if (v.fromAway === id && v.by === 'member') { batch.delete(d.ref); cleared.push(Number(v.eventId)); } });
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
        return redirect('usher/home');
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
        if (!fb.db || !user || user.isAnonymous) return;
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
        if (!user || user.isAnonymous) return { ok: false, error: 'Sign in first.' };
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
        <form method="post" data-action="online/index">
            <input type="hidden" name="action" value="relay_save">
            <div class="field"><label for="online-relay">Notification relay address</label>
                <input id="online-relay" type="url" name="relay_url" value="${esc(url)}" placeholder="https://ushering-relay.yourname.workers.dev" autocapitalize="none" spellcheck="false"></div>
            <button type="submit" class="button-secondary" data-busy-label="Checking…">Save</button>
        </form>
        ${url ? `<form method="post" data-action="online/index"><input type="hidden" name="action" value="relay_test">
            <button type="submit" class="button-ghost button-block" data-busy-label="Sending…">${icon('bell')}<span class="button-label">Send a test to the leaders’ phones</span></button></form>` : ''}
    </section>`;
    }

    async function handlePost(post) {
        if (post.action === 'relay_save') {
            await I().readRole();
            if (!I().isLeaderRole()) throw new Error('Only a leader account can change this.');
            const url = cleanUrl(post.relay_url);
            if (!url) {
                await I().withTimeout(I().fb.db.doc('config/relay').set({ url: '', at: I().serverTime() }), 20000);
                I().setItem(RELAY_KEY, null);
                setFlash('success', 'Relay address removed.');
                return true;
            }
            const testRelay = I().getItem('ushering-online-emulator') === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(url);
            if (!testRelay && !/^https:\/\/[A-Za-z0-9.-]+\.workers\.dev$/.test(url)) throw new Error('Paste the address that ends in .workers.dev (from the Cloudflare page).');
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
        usherSection, startLeader, stopLeader, addDocs, beforePublish, afterPublish, leaderCard, handlePost,
        registerLeaderDevice, callRelay, relayUrlFresh, applyAway, REASONS, relayUrl, loadAnswers, reasonPicker, reasonText, pendingNote,
        _state: leaderState,
    };
}());
