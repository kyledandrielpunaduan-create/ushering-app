/*
 * 1.14 "Hanap ng kapalit": on the service day a member who has to back out finds their own
 * replacement (Kyle's rule: 12:00 AM of the service day until it starts), in the app or in
 * Messenger. One request for each post, so it does not matter where the answer comes from.
 *
 * Firestore proxies/{assignmentId}
 *   { assignmentId, eventId, date, start, eventType, venue, role, memberId, memberName,
 *     status, proxyId, proxyName, declined, at }
 *   open       the member is looking; every joined member sees it and can accept
 *   accepted   a joined member accepted (the rules let only the first one)
 *   named      someone agreed outside the app; a leader has to confirm who it is
 *   done       a leader's phone changed the schedule (appliedBy = that phone)
 *   cancelled  the member can serve after all
 *   closed     the leader already changed that post another way
 *
 * 1.15: 'to' says who is asked: nothing = every member, a list of member ids = only them (asked in
 * the app chat; an empty list = only by the Messenger link). Whoever got the link can still accept.
 * Asking one member or accepting always opens the chat of the two.
 *
 * The post stays with the member who asked until the request is accepted or confirmed.
 * Leader phones listen to the requests and record an accepted one by themselves: Kyle only
 * gets told (his choice), except for 'named', which needs his tap.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, redirect, setFlash, field, layout, Session } = App;
    const icon = (name) => App.icon(name);
    const O = () => App.Online;
    const I = () => App.Online.internals;
    const T = (en, tl) => (App.UsherLang ? App.UsherLang.t(en, tl) : en);

    const WEB_APP = 'https://kyledandrielpunaduan-create.github.io/ushering-app/';
    const ID = /^[0-9]{1,20}$/;
    const NAME_MAX = 80;
    const WARN_FROM = '15:00';
    const KEEP_DAYS = 7;
    const APPLIED_KEY = 'proxy-applied';

    const nice = (name) => (App.displayName ? App.displayName(String(name || '')) : String(name || ''));
    const nowTime = () => App.Suggest.nowLocal().slice(11, 16);
    const refOf = (id) => I().fb.db.doc('proxies/' + id);

    /** On the service day, before it starts: the member finds their own replacement. */
    function inWindow(date, start) {
        return date === I().todayIso() && (!start || nowTime() < String(start).slice(0, 5));
    }
    const post = (r) => `${r.role} · ${r.eventType} · ${I().whenText(r)}`;

    /* ============================================================ USHER */

    /* The result of the last tap, shown in the card it belongs to. */
    let note = null;
    const setNote = (id, kind, text) => { note = { anchor: 'proxy-' + id, kind, text }; };
    function noteHtml(id) {
        if (!note || note.anchor !== 'proxy-' + id) return '';
        return note.kind === 'error'
            ? `<p class="auth-error usher-card-note" role="alert">${icon('alert')}<span>${esc(note.text)}</span></p>`
            : `<p class="notice-success usher-card-note" role="status">${icon('check')}<span>${esc(note.text)}</span></p>`;
    }
    let focusId = '';
    document.addEventListener('ushering-render', () => {
        const id = note ? note.anchor : (focusId ? 'proxy-' + focusId : '');
        if (!id) return;
        const el = document.getElementById(id) || (!note && (document.getElementById('call-' + focusId) || document.getElementById('reply-' + focusId))) || null;
        /* The card is gone (settled meanwhile): the result still has to be seen. */
        if (!el && note) App.toast(note.text, { kind: note.kind === 'error' ? 'error' : 'info' });
        note = null;
        focusId = '';
        if (el) el.scrollIntoView({ block: 'center' });
    });

    /** Today's requests, by assignment id. null = the online rules don't have them yet (before 1.14). */
    async function loadToday() {
        const query = I().fb.db.collection('proxies').where('date', '==', I().todayIso());
        let snap;
        try {
            snap = await I().withTimeout(query.get(), 12000);
        } catch (error) {
            if (error && error.code === 'permission-denied') return null;
            snap = await query.get({ source: 'cache' });
        }
        const map = new Map();
        snap.forEach((d) => map.set(d.id, Object.assign({ id: d.id }, d.data())));
        return map;
    }

    function shareText(r, withLink) {
        const p = post(r);
        const link = withLink ? `${WEB_APP}#proxy=${r.id}` : '';
        return T(`Hi! I can’t serve today: ${p}. Can you take my place?${link ? ` Tap this to accept: ${link}` : ' Please tell me if you can. Thank you!'}`,
            `Hi! Hindi ako makakapag-serve ngayon: ${p}. Puwede ka bang pumalit sa akin?${link ? ` Pindutin ito para tanggapin: ${link}` : ' Sabihan mo ako kung puwede ka. Salamat!'}`);
    }
    const shareButton = (r, withLink) => `<button type="button" class="button-secondary button-block" data-usher-proxy="${esc(shareText(r, withLink))}">${icon('share')}<span class="button-label">${T('Share in Messenger', 'I-share sa Messenger')}</span></button>`;

    const postForm = (action, id, label, cls, extra) => `
        <form method="post" data-action="usher/proxy-${action}"${extra || ''}>
            <input type="hidden" name="id" value="${esc(id)}">
            <button type="submit" class="${cls} button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${label}</button></form>`;

    /** 1.57: stopping the search is asked first: the Director is told, and nobody can accept the post any more. */
    const cancelAsk = () => ` data-confirm="${T('The search for a replacement stops and your Director is told. You serve today.', 'Ititigil ang paghahanap ng kapalit at sasabihan ang Director. Ikaw ang magse-serve ngayon.')}" data-confirm-title="${T('Will you serve after all?', 'Ikaw na ulit ang magse-serve?')}" data-confirm-ok="${T('Yes, I will serve', 'Oo, magse-serve ako')}" data-confirm-cancel="${T('Go back', 'Bumalik')}"`;

    /* 1.15: requests opened from a link stay on the page, also when this member was not asked by name. */
    const linked = new Set();
    /** Is this member asked? No list = every member. */
    const asksMe = (r, me) => !Array.isArray(r.to) || r.to.map(Number).includes(Number(me)) || linked.has(String(r.id));
    /** 1.52: did this member already accept another post of that service? The schedule has it only once a leader's app
     * records it. had = the services where I have a post in any state: there the schedule itself says it. */
    const tookIn = (requests, me, eventId, had) => Array.from(requests).some((r) => Number(r.proxyId) === Number(me) && Number(r.eventId) === Number(eventId)
        && (r.status === 'accepted' || (r.status === 'done' && !!had && !had.has(Number(eventId)))));
    const chatLink = (key, label, cls) => `<a class="${cls || 'button-secondary'} button-block" href="#/usher/chat?with=${encodeURIComponent(key)}">${icon('message')}<span class="button-label">${label}</span></a>`;

    /** 1.15: the three ways to ask. The member may use one, or all of them for the same request. */
    function askOptions(id, r, duty, ctx) {
        const open = !!r && r.status === 'open';
        const everyone = open && !Array.isArray(r.to);
        const asked = new Set(open && Array.isArray(r.to) ? r.to.map(Number) : []);
        const people = ctx.people.filter((p) => p.kind !== 'leader' && p.key !== 'm' + Number(duty.memberId) && !ctx.inEvent.has(Number(p.key.slice(1))));
        const list = people.map((p) => (asked.has(Number(p.key.slice(1)))
            ? `<li data-search="${esc(p.name)}">${chatLink(p.key, `${esc(nice(p.name))} <span class="usher-proxy-asked">${T('asked · open chat', 'natanong na · buksan ang chat')}</span>`, 'button-ghost')}</li>`
            : `<li data-search="${esc(p.name)}"><button type="submit" name="key" value="${esc(p.key)}" class="button-secondary button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${esc(nice(p.name))}</button></li>`)).join('');
        return `
            ${everyone ? '' : postForm('all', id, `${icon('members')}<span class="button-label">${T('Ask all members', 'Tanungin ang lahat ng member')}</span>`, 'button-secondary',
        ` data-confirm="${T('Everyone on the app and your Director get a notification. The post stays yours until someone accepts.', 'Makakatanggap ng notification ang lahat ng nasa app at ang Director. Sa iyo pa rin ang post hangga’t walang tumatanggap.')}" data-confirm-title="${T('Ask all members?', 'Tanungin ang lahat ng member?')}" data-confirm-ok="${T('Yes, ask', 'Oo, tanungin')}" data-confirm-cancel="${T('Cancel', 'Huwag')}"`)}
            <details class="usher-proxy-pick"><summary class="button-secondary button-block">${icon('message')}<span class="button-label">${T('Ask one member in chat', 'Tanungin ang isang member sa chat')}</span></summary>
                ${people.length ? `<div class="field"><label class="sr-only" for="proxy-search-${esc(id)}">${T('Search', 'Hanapin')}</label>
                    <input id="proxy-search-${esc(id)}" type="search" data-filter="#proxy-people-${esc(id)}" placeholder="${T('Search by name', 'Hanapin ang pangalan')}" autocomplete="off"></div>
                    <form method="post" data-action="usher/proxy-ask" data-confirm="${T('Your question goes to their chat, and your Director is told that you are looking.', 'Mapupunta ang tanong mo sa chat ninyo, at sasabihan ang Director na naghahanap ka.')}" data-confirm-title="${T('Ask this member?', 'Tanungin ang member na ito?')}" data-confirm-ok="${T('Yes, ask', 'Oo, tanungin')}" data-confirm-cancel="${T('Cancel', 'Huwag')}">
                        <input type="hidden" name="id" value="${esc(id)}"><ul class="usher-proxy-people" id="proxy-people-${esc(id)}">${list}</ul></form>`
        : `<p class="usher-help">${T('Nobody else on the app is free in this service. Use Messenger.', 'Walang ibang member sa app na walang post sa service na ito. Gamitin ang Messenger.')}</p>`}
            </details>
            ${open ? shareButton(r, true) : postForm('link', id, `${icon('share')}<span class="button-label">${T('Get a link for Messenger', 'Kumuha ng link para sa Messenger')}</span>`, 'button-secondary')}`;
    }

    /** Inside my duty on the service day: look for a replacement, or how that is going. '' when it doesn't apply. */
    function dutyBox(duty, requests, context) {
        const ctx = context || { people: [], leaderKey: '', inEvent: new Set() };
        const id = String(duty.id);
        const r = requests && requests.get(id);
        const status = r ? r.status : '';
        const by = r ? esc(nice(r.proxyName)) : '';
        const talk = r && r.proxyId && ctx.people.some((p) => p.key === 'm' + Number(r.proxyId)) ? chatLink('m' + Number(r.proxyId), T(`Message ${by}`, `I-message si ${by}`)) : '';
        /* 1.14.1: settled. "Replaced" alone doesn't say by whom. */
        if (duty.status === 'Replaced' && status === 'done') {
            return `<div class="notice-success usher-proxy" role="note" id="proxy-${esc(id)}"><p><strong>${T(`${by} is taking your place.`, `Si ${by} ang papalit sa iyo.`)}</strong></p>${noteHtml(id)}${talk}</div>`;
        }
        if (duty.status !== 'Assigned' || duty.eventStatus === 'Cancelled' || !inWindow(duty.date, duty.start)) return '';
        let html;
        if (!requests) {
            html = `<p>${T('Can’t come today? You find your own replacement, and tell the Director who it is.', 'Hindi makakapunta ngayon? Ikaw ang maghahanap ng kapalit, at sabihan ang Director kung sino.')}</p>
                ${shareButton(Object.assign({}, duty, { id }), false)}`;
        } else if (status === 'open') {
            const names = Array.isArray(r.to) ? r.to.map((m) => ctx.people.find((p) => p.key === 'm' + Number(m))).filter(Boolean).map((p) => nice(p.name)) : null;
            html = `<p><strong>${T('Looking for a replacement', 'Naghahanap ng kapalit')}</strong></p>
                ${r.declined ? `<p>${T(`${esc(nice(r.declined))} was not confirmed. Find someone else.`, `Hindi nakumpirma si ${esc(nice(r.declined))}. Maghanap ng iba.`)}</p>` : ''}
                <p>${names ? (names.length ? T('Asked: ', 'Natanong na: ') + esc(names.join(', ')) + '. ' : '') : T('All members were asked. ', 'Natanong na ang lahat ng member. ')}${T('The post is still yours until someone accepts.', 'Sa iyo pa rin ang post hangga’t walang tumatanggap.')}</p>
                ${noteHtml(id)}
                ${askOptions(id, r, duty, ctx)}
                <details class="usher-proxy-named"><summary class="button-secondary button-block">${icon('check')}<span class="button-label">${T('I found someone', 'May nahanap na ako')}</span></summary>
                    <form method="post" data-action="usher/proxy-name" class="usher-avail-form">
                        <input type="hidden" name="id" value="${esc(id)}">
                        <p class="usher-help">${T('For someone who agreed in Messenger but is not on the app. Your Director confirms it.', 'Para sa pumayag sa Messenger pero wala sa app. Ang Director ang magkukumpirma.')}</p>
                        <div class="field"><label for="proxy-name-${esc(id)}">${T('Who will take your place?', 'Sino ang papalit sa iyo?')}</label>
                            <input id="proxy-name-${esc(id)}" type="text" name="name" maxlength="${NAME_MAX}" autocomplete="off" required></div>
                        <button type="submit" class="button button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${T('Send to my Director', 'Ipadala sa Director')}</button>
                    </form></details>
                ${postForm('cancel', id, T('Never mind, I can serve', 'Huwag na, makakapag-serve ako'), 'button-ghost', cancelAsk())}`;
        } else if (status === 'named') {
            html = `<p><strong>${T(`Waiting for your Director to confirm ${by}`, `Hinihintay ang kumpirmasyon ng Director kay ${by}`)}</strong></p>
                <p>${T('The post is still yours until it is confirmed.', 'Sa iyo pa rin ang post hangga’t hindi nakukumpirma.')}</p>
                ${noteHtml(id)}
                ${ctx.leaderKey ? chatLink(ctx.leaderKey, T('Message my Director', 'I-message ang Director')) : ''}
                ${postForm('open', id, T('Look for someone else', 'Maghanap ng iba'), 'button-secondary')}
                ${postForm('cancel', id, T('Never mind, I can serve', 'Huwag na, makakapag-serve ako'), 'button-ghost', cancelAsk())}`;
        } else if (status === 'accepted' || status === 'done') {
            html = `<p><strong>${T(`${by} is taking your place.`, `Si ${by} ang papalit sa iyo.`)}</strong></p>
                <p>${T('Your Director was told. You don’t need to do anything else.', 'Nasabihan na ang Director. Wala ka nang kailangang gawin.')}</p>${noteHtml(id)}${talk}`;
        } else {
            html = `<p><strong>${T('Can’t come today? Find a replacement', 'Hindi makakapunta ngayon? Hanap ng kapalit')}</strong></p>
                <p>${T('It is already the service day, so you find your own. Choose how to ask. Your Director is told.', 'Araw na ng service, kaya ikaw ang maghahanap. Piliin kung paano magtatanong. Sasabihan ang Director.')}</p>
                ${noteHtml(id)}
                ${status === 'closed' ? shareButton(r, false) : askOptions(id, r, duty, ctx)}`;
        }
        return `<div class="${status === 'accepted' || status === 'done' ? 'notice-success' : 'notice-warn'} usher-proxy" role="note" id="proxy-${esc(id)}">${html}</div>`;
    }

    const acceptForm = (r, chat) => `
        <form method="post" data-action="usher/proxy-accept" data-confirm="${esc(post(r))}" data-confirm-title="${T('Take this post?', 'Ikaw ang papalit?')}" data-confirm-ok="${T('Yes, I will serve', 'Oo, magse-serve ako')}" data-confirm-cancel="${T('Cancel', 'Huwag')}">
            <input type="hidden" name="id" value="${esc(r.id)}"><input type="hidden" name="chat" value="${esc(chat || '')}">
            <button type="submit" class="button button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${icon('check')}<span class="button-label">${T('Yes, I will take it', 'Oo, ako ang papalit')}</span></button></form>`;

    /** 1.15: today's request between the two people of a chat, on top of it: accept it there. */
    function chatCards(other, requests) {
        const info = I().usherInfo();
        const me = Number(info && info.memberId);
        const them = Number(other.slice(1));
        return requests.map((r) => {
            const who = esc(nice(r.memberName));
            const by = esc(nice(r.proxyName));
            const what = `<p class="usher-help">${esc(post(r))}</p>`;
            const settled = r.status === 'accepted' || r.status === 'done';
            const box = (kind, html) => `<div class="notice-${kind} usher-proxy" data-request="${esc(r.id)}">${html}</div>`;
            if (Number(r.memberId) === them) {
                if (settled && Number(r.proxyId) === me) return box('success', `<p><strong>${T(`You are taking the place of ${who}.`, `Ikaw ang papalit kay ${who}.`)}</strong></p>${what}`);
                if (!asksMe(r, me)) return '';
                if (r.status === 'open' && inWindow(r.date, r.start)) {
                    return box('warn', `<p><strong>${T(`Can you take the place of ${who} today?`, `Puwede ka bang pumalit kay ${who} ngayon?`)}</strong></p>${what}
                        ${tookIn(requests, me, r.eventId) ? `<p class="usher-help">${T('You already have a post in this service.', 'May post ka na sa service na ito.')}</p>` : acceptForm(r, other)}
                        <form method="post" data-action="usher/proxy-cant" data-confirm="${T(`${who} gets a message that you can’t.`, `Makakatanggap si ${who} ng mensahe na hindi ka puwede.`)}" data-confirm-title="${T('Say that you can’t?', 'Sabihing hindi ka puwede?')}" data-confirm-ok="${T('Yes, send', 'Oo, ipadala')}" data-confirm-cancel="${T('Go back', 'Bumalik')}"><input type="hidden" name="id" value="${esc(r.id)}"><input type="hidden" name="chat" value="${esc(other)}">
                            <button type="submit" class="button-ghost button-block" data-busy-label="${T('Sending…', 'Ipinapadala…')}">${T('Sorry, I can’t', 'Pasensya, hindi ako puwede')}</button></form>`);
                }
                return Array.isArray(r.to) && settled ? box('info', `<p>${T(`${who} already found a replacement. Thank you!`, `May kapalit na si ${who}. Salamat!`)}</p>`) : '';
            }
            if (Number(r.memberId) === me) {
                if (settled && Number(r.proxyId) === them) return box('success', `<p><strong>${T(`${by} is taking your place.`, `Si ${by} ang papalit sa iyo.`)}</strong></p>${what}`);
                if (r.status === 'open' && Array.isArray(r.to) && r.to.map(Number).includes(them) && inWindow(r.date, r.start)) return box('info', `<p>${T('You asked them to take your place. Waiting for the answer.', 'Tinanong mo siya kung puwedeng pumalit. Hinihintay ang sagot.')}</p>${what}`);
            }
            return '';
        }).join('');
    }
    let chatOff = null;
    function stopChat() {
        if (chatOff) { try { chatOff(); } catch (_) { /* gone */ } }
        chatOff = null;
    }
    function watchChat(other) {
        stopChat();
        chatOff = I().fb.db.collection('proxies').where('date', '==', I().todayIso()).onSnapshot((snap) => {
            const el = document.getElementById('chat-request');
            if (!el || el.dataset.with !== other) return;
            el.innerHTML = chatCards(other, snap.docs.map((d) => Object.assign({ id: d.id }, d.data())));
            App.OnlineChat.fitChat();
        }, (error) => { console.warn(error); });
    }
    document.addEventListener('ushering-render', () => { if (chatOff && !document.getElementById('chat-request')) stopChat(); });

    /** The other members' requests, on top of the usher's home, and the ones this member accepted. */
    function usherList(info, requests, duties, wanted, people, replies) {
        if (!requests) return '';
        const me = Number(info.memberId);
        const busy = new Set(duties.filter((d) => d.status === 'Assigned' || d.status === 'Served').map((d) => Number(d.eventId)));
        const had = new Set(duties.map((d) => Number(d.eventId)));
        const cards = [];
        if (wanted && ID.test(wanted)) linked.add(String(wanted));
        for (const r of requests.values()) {
            const mineNow = Number(r.proxyId) === me && (r.status === 'accepted' || r.status === 'done');
            /* The schedule already shows it as a duty: no second card. */
            if (mineNow && busy.has(Number(r.eventId))) continue;
            const title = `<p class="usher-duty-date">${T('Today', 'Ngayong araw')}</p>
                <h3 class="usher-duty-title">${esc(r.role)}</h3>
                <p class="usher-duty-when">${esc(r.eventType)} · ${esc(I().whenText(r))}</p>`;
            const talk = (people || []).some((p) => p.key === 'm' + Number(r.memberId)) ? chatLink('m' + Number(r.memberId), T(`Message ${esc(nice(r.memberName))}`, `I-message si ${esc(nice(r.memberName))}`)) : '';
            if (mineNow) {
                cards.push(`<li class="card usher-duty" id="proxy-${esc(r.id)}">${title}
                    <p class="usher-answer is-yes">${icon('check')}<span>${T(`You are taking the place of ${esc(nice(r.memberName))}. Thank you!`, `Ikaw ang papalit kay ${esc(nice(r.memberName))}. Salamat!`)}</span></p>${noteHtml(r.id)}${talk}</li>`);
            } else if (Number(r.memberId) !== me && r.status === 'open' && asksMe(r, me) && inWindow(r.date, r.start)) {
                cards.push(`<li class="card usher-duty has-conflict" id="proxy-${esc(r.id)}">${title}
                    <p>${T(`${esc(nice(r.memberName))} can’t come. Can you take their place?`, `Hindi makakapunta si ${esc(nice(r.memberName))}. Puwede ka bang pumalit?`)}</p>
                    ${noteHtml(r.id)}
                    ${busy.has(Number(r.eventId)) || tookIn(requests.values(), me, r.eventId, had) ? `<p class="usher-help">${T('You already have a post in this service.', 'May post ka na sa service na ito.')}</p>`
        : acceptForm(r)}
                    ${talk}</li>`);
            } else if (String(wanted) === r.id && Number(r.memberId) !== me) {
                cards.push(`<li class="card usher-duty" id="proxy-${esc(r.id)}">${title}${noteHtml(r.id)}
                    <p>${T('This one is settled already. Thank you for checking!', 'Ayos na ito, may kapalit na o hindi na kailangan. Salamat sa pagtingin!')}</p></li>`);
            }
        }
        if (wanted && ID.test(wanted)) focusId = String(wanted);
        /* 1.21: the same link also opens a call before the service day, or my own duty (reply-core.js). */
        const elsewhere = duties.some((d) => String(d.id) === String(wanted)) || (replies && replies.calls.has(String(wanted)));
        const gone = wanted && ID.test(wanted) && !elsewhere && !requests.has(String(wanted))
            ? `<p class="usher-help">${T('That request is over.', 'Tapos na ang request na iyon.')}</p>` : '';
        return cards.length || gone ? `<h2 class="usher-section">${T('Replacement needed', 'Kailangan ng kapalit')}</h2>${gone}${cards.length ? `<ul class="usher-duties">${cards.join('')}</ul>` : ''}` : '';
    }

    /* 1.14.1: the open page follows my duties and today's requests, also when no notification comes.
     * Drawn again only when they differ from what it shows, never while typing, confirming or sending. */
    const watch = { key: '', unsubs: [], duties: null, requests: null, replies: null, calls: null, events: null, boards: null, shown: '', tried: '', timer: null };
    /* 1.17.1: what the duty cards and questions take from the services ('' = not heard yet). */
    const sharedSig = () => (watch.events && window.BoardCore ? window.BoardCore.homeSig(watch.events, I().usherInfo().memberId) : '');
    const sharedShown = () => (App.OnlineBoard && App.OnlineBoard.homeShown ? App.OnlineBoard.homeShown() : '');
    const dutySig = (list) => list.map((d) => [d.id, d.status, d.eventStatus, d.role, d.date, d.start, d.venue].join('|')).sort().join('\n');
    const replySig = (replies, calls) => (replies && calls && App.OnlineReply ? '\n\n' + App.OnlineReply.core.sig(replies, calls) : '');
    const requestSig = (list) => list.map((r) => [r.id, r.status, r.proxyId, r.proxyName, r.declined, Array.isArray(r.to) ? r.to.join(',') : '*'].join('|')).sort().join('\n');

    /* Also stopped before every load of the page: while it listens, Firestore answers a load from what it
     * already has, so a member whom the leader removed would keep seeing the old duties. */
    function stopWatch() {
        watch.unsubs.forEach((off) => { try { off(); } catch (_) { /* gone */ } });
        clearTimeout(watch.timer);
        Object.assign(watch, { key: '', unsubs: [], duties: null, requests: null, replies: null, calls: null, events: null, boards: null, timer: null });
    }

    /** Called by usher/home with what it is about to show. */
    function watchHome(info, duties, requests, replies) {
        watch.shown = dutySig(duties) + '\n\n' + requestSig(Array.from((requests || new Map()).values())) + replySig(replies && replies.replies, replies && replies.calls);
        if (!requests) return;
        const key = info.uid + '|' + I().todayIso();
        if (watch.key !== key) {
            stopWatch();
            watch.key = key;
            const db = I().fb.db;
            const listen = (query, name) => query.onSnapshot({ includeMetadataChanges: true }, (snap) => {
                if (watch.key !== key || snap.metadata.fromCache) return;
                watch[name] = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
                checkHome();
            }, (error) => {
                /* Signed out, or older online rules: the next time the page opens tries again. */
                console.warn(error);
                if (watch.key === key) stopWatch();
            });
            /* 1.17.1: the line-up and the board, the same queries as the home page's (online-board.js loadShared). */
            const today = I().todayIso();
            const follow = (query, name) => query.onSnapshot({ includeMetadataChanges: true }, (snap) => {
                if (watch.key !== key || snap.metadata.fromCache) return;
                watch[name] = snap.docs.map((d) => Object.assign({}, d.data(), { id: Number(d.id) }));
                checkHome();
            }, (error) => { console.warn(error); });
            /* 1.21: my answers and the calls. Older rules refuse them: the page then works as before. */
            const RP = App.OnlineReply && replies ? App.OnlineReply.core : null;
            watch.withReplies = !!RP;
            watch.unsubs = [
                listen(db.collection('assignments').where('memberId', '==', info.memberId), 'duties'),
                listen(db.collection('proxies').where('date', '==', today), 'requests'),
                follow(db.collection('events').where('date', '>=', today).where('date', '<=', I().addDays(today, 28)).orderBy('date').limit(40), 'events'),
                follow(db.collection('board').where('date', '>=', today).limit(40), 'boards'),
            ].concat(RP ? [listen(RP.mineQuery(db), 'replies'), listen(RP.callsQuery(db), 'calls')] : []);
        }
    }

    const inUse = () => document.body.classList.contains('is-busy') || (App.OnlineReply && App.OnlineReply.core.busy()) || !!document.querySelector('form[data-submitting], .sheet')
        || Array.from(document.querySelectorAll('#app input, #app textarea, #app select')).some((el) => el === document.activeElement
            || (el.tagName !== 'SELECT' && !/^(checkbox|radio|hidden)$/.test(el.type) && el.value !== el.defaultValue));

    async function checkHome() {
        clearTimeout(watch.timer);
        watch.timer = null;
        if (!O().usherMode()) { stopWatch(); return; }
        if (App.currentRoute().path !== 'usher/home' || !watch.duties || !watch.requests || (watch.withReplies && (!watch.replies || !watch.calls))) return;
        /* The board has no fields to type in: always drawn at once. */
        if (watch.events && watch.boards && App.OnlineBoard) App.OnlineBoard.redrawHome(I().usherInfo(), watch.events, watch.boards, watch.requests);
        const shared = sharedSig();
        const now = dutySig(watch.duties) + '\n\n' + requestSig(watch.requests) + replySig(watch.replies, watch.calls) + '\n\n' + shared;
        if (now === watch.shown + '\n\n' + (shared ? sharedShown() : '') || now === watch.tried) return;
        if (inUse()) {
            watch.timer = setTimeout(checkHome, 1500);
            return;
        }
        watch.tried = now;
        const parts = () => Array.from(document.querySelectorAll('#app details'));
        const open = parts().filter((d) => d.open).map((d) => d.querySelector('summary').textContent);
        const y = window.scrollY;
        await App.refresh();
        if (App.currentRoute().path !== 'usher/home') return;
        parts().forEach((d) => { if (open.includes(d.querySelector('summary').textContent)) d.open = true; });
        if (open.length) window.scrollTo(0, y);
    }

    /* What was heard while the page was still loading is newer than what it was drawn with. */
    document.addEventListener('ushering-render', () => {
        if (watch.key && App.currentRoute().path === 'usher/home') checkHome().catch((e) => console.warn(e));
    });

    /*
     * 1.53: the other pages follow the server too, and Home its announcements. The first answer is what the page was
     * just drawn from (this phone's copy); the page is drawn again when the server says something else, or when it
     * still says "offline" while the internet is back.
     */
    const follow = { offs: [], timer: null, back: 0 };
    const FOLLOWS = {
        'usher/home': ['news'], 'usher/news': ['news'], 'usher/schedule': ['duties', 'events', 'boards', 'requests', 'answers'],
        'usher/answer': ['duties', 'events', 'answers', 'away'], 'usher/chats': ['chats'], 'usher/inbox': ['news', 'duties', 'events', 'requests', 'answers'],
    };

    function stopFollow() {
        follow.offs.splice(0).forEach((off) => { try { off(); } catch (_) { /* gone */ } });
        clearTimeout(follow.timer);
        follow.timer = null;
    }

    function followPage(path) {
        stopFollow();
        const info = I().usherInfo();
        const user = I().currentUser();
        if (!FOLLOWS[path] || !O().usherMode() || !info || !I().fb.db || !user || user.uid !== info.uid) return;
        const db = I().fb.db;
        const today = I().todayIso();
        const mine = (name) => db.collection(name).where('memberId', '==', info.memberId);
        const queries = {
            news: () => db.collection('announcements').orderBy('at', 'desc').limit(30),
            duties: () => mine('assignments'), answers: () => mine('availability'), away: () => mine('away'),
            events: () => db.collection('events').where('date', '>=', today).where('date', '<=', I().addDays(today, 28)).orderBy('date').limit(40),
            boards: () => db.collection('board').where('date', '>=', today).limit(40),
            requests: () => db.collection('proxies').where('date', '==', today),
            chats: () => db.collection('chats').where('members', 'array-contains', 'm' + Number(info.memberId)),
        };
        for (const name of FOLLOWS[path]) {
            let known = null;
            follow.offs.push(queries[name]().onSnapshot({ includeMetadataChanges: true }, (snap) => {
                if (snap.metadata.hasPendingWrites) return;
                const now = snap.docs.map((d) => d.id + JSON.stringify(d.data())).join('\n');
                const changed = known !== null && now !== known;
                if (known === null || !snap.metadata.fromCache) known = now;
                if (snap.metadata.fromCache) return;
                const back = !!document.querySelector('#app .usher-offline') && Date.now() - follow.back > 10000;
                if (back) follow.back = Date.now();
                if (changed || back) redrawPage(path);
            }, (error) => { console.warn(error); }));
        }
    }

    function redrawPage(path) {
        clearTimeout(follow.timer);
        follow.timer = setTimeout(async () => {
            if (App.currentRoute().path !== path) return;
            if (inUse()) { redrawPage(path); return; }
            stopFollow();
            const name = (d) => d.id || d.querySelector('summary').textContent;
            const parts = () => Array.from(document.querySelectorAll('#app details'));
            const open = parts().filter((d) => d.open).map(name);
            const y = window.scrollY;
            await App.refresh();
            if (App.currentRoute().path !== path) return;
            parts().forEach((d) => { if (open.includes(name(d))) d.open = true; });
            window.scrollTo(0, y);
        }, 700);
    }
    document.addEventListener('ushering-render', () => followPage(App.currentRoute().path));

    async function serverDoc(path) {
        return I().withTimeout(I().fb.db.doc(path).get({ source: 'server' }), 15000);
    }

    /** One usher action: signed in, a good id, the result shown in the card. */
    function usherAction(name, run) {
        route('usher/proxy-' + name, async ({ post: form }) => {
            const info = I().usherInfo();
            if (!info || !O().usherMode()) return redirect('usher/join');
            const id = field(form.id);
            if (!ID.test(id)) return redirect('usher/home');
            try {
                await O().ensureFirebase();
                const done = await run(id, info, form);
                /* 1.15: asking someone or accepting ends in the chat of the two. */
                if (done && done.chat) return redirect('usher/chat?with=' + encodeURIComponent(done.chat));
                setNote(id, 'ok', done);
            } catch (error) {
                console.warn(error);
                setNote(id, 'error', error && error.code === 'permission-denied'
                    ? T('That can’t be changed any more. It may be settled already, or the service day is over.', 'Hindi na ito mababago. Baka ayos na, o tapos na ang araw ng service.')
                    : I().plain(error));
            }
            if (/^m[0-9]{1,20}$/.test(field(form.chat))) return redirect('usher/chat?with=' + field(form.chat));
            /* The card stays on the page with the result, also when the request is over. */
            return redirect(name === 'accept' ? 'usher/home?proxy=' + id : 'usher/home');
        }, { public: true, post: true });
    }

    /** 1.15: change = { all: true } | { ask: memberId } | {} (only the link). */
    async function spread(id, info, change) {
        const [duty, old] = await Promise.all([serverDoc('assignments/' + id), serverDoc('proxies/' + id)]);
        if (!duty.exists || Number(duty.data().memberId) !== Number(info.memberId) || duty.data().status !== 'Assigned') throw new Error(T('This post is no longer yours.', 'Hindi na sa iyo ang post na ito.'));
        const a = duty.data();
        if (!inWindow(a.date, a.start)) throw new Error(T('This is only for the service day, before it starts.', 'Para lang ito sa araw ng service, bago magsimula.'));
        const wasOpen = old.exists && old.data().status === 'open';
        let to = wasOpen ? (Array.isArray(old.data().to) ? old.data().to.map(Number) : null) : [];
        if (change.all) to = null;
        else if (change.ask && to && !to.includes(change.ask)) to = to.concat(change.ask);
        const at = I().serverTime();
        const write = (extra) => I().withTimeout(old.exists
            ? refOf(id).update(Object.assign({ status: 'open', proxyName: null, declined: null, at }, extra))
            : refOf(id).set(Object.assign({
                assignmentId: Number(id), eventId: a.eventId, date: a.date, start: a.start, eventType: a.eventType, venue: a.venue, role: a.role,
                memberId: a.memberId, memberName: info.name, status: 'open', proxyId: null, proxyName: null, declined: null, at,
            }, extra)), 15000);
        try {
            await write({ to });
        } catch (error) {
            /* Rules from before 1.15 don't know "to": the request then shows for everyone. */
            if (!error || error.code !== 'permission-denied') throw error;
            await write({});
        }
        const sent = change.all || !wasOpen ? await App.OnlineAvail.callRelay('proxy', id) : { ok: true };
        return { a, sent };
    }

    usherAction('all', async (id, info) => {
        const { sent } = await spread(id, info, { all: true });
        return sent.ok ? T('Sent to your Director and all members.', 'Naipadala na sa Director at sa lahat ng member.')
            : T('Saved. Ask in chat or Messenger too, so they see it right away.', 'Na-save. Magtanong din sa chat o Messenger para makita nila agad.');
    });

    usherAction('link', async (id, info) => {
        await spread(id, info, {});
        return T('The link is ready. Tap “Share in Messenger”.', 'Handa na ang link. Pindutin ang “I-share sa Messenger”.');
    });

    usherAction('open', async (id, info) => {
        await spread(id, info, {});
        return T('OK. Choose who to ask next.', 'Sige. Piliin kung sino ang susunod na tatanungin.');
    });

    usherAction('ask', async (id, info, form) => {
        const key = field(form.key);
        const who = (await App.OnlineChat.loadDirectory()).find((p) => p.key === key && p.kind !== 'leader');
        if (!who) throw new Error(T('That member is no longer on the app.', 'Wala na sa app ang member na iyon.'));
        const { a } = await spread(id, info, { ask: Number(key.slice(1)) });
        const p = post(a);
        await App.OnlineChat.sendText(key, who.name, T(`Hi! I can’t serve today: ${p}. Can you take my place? You can accept at the top of this chat.`,
            `Hi! Hindi ako makakapag-serve ngayon: ${p}. Puwede ka bang pumalit sa akin? Puwede mong tanggapin sa itaas ng chat na ito.`), true);
        return { chat: key };
    });

    usherAction('cant', async (id, info, form) => {
        const r = (await serverDoc('proxies/' + id)).data();
        if (!r) throw new Error(T('That request is over.', 'Tapos na ang request na iyon.'));
        await App.OnlineChat.sendText('m' + Number(r.memberId), r.memberName || '', T('Sorry, I can’t take your place today.', 'Pasensya na, hindi ako makakapalit ngayon.'), true);
        return { chat: 'm' + Number(r.memberId) };
    });

    usherAction('cancel', async (id) => {
        await I().withTimeout(refOf(id).update({ status: 'cancelled', proxyName: null, declined: null, at: I().serverTime() }), 15000);
        await App.OnlineAvail.callRelay('proxy', id);
        return T('OK, the post is still yours. Your Director was told.', 'Sige, sa iyo pa rin ang post. Nasabihan ang Director.');
    });

    usherAction('name', async (id, info, form) => {
        const name = field(form.name).slice(0, NAME_MAX);
        if (!name) throw new Error(T('Type the name of who will take your place.', 'Ilagay ang pangalan ng papalit sa iyo.'));
        await I().withTimeout(refOf(id).update({ status: 'named', proxyName: name, declined: null, at: I().serverTime() }), 15000);
        await App.OnlineAvail.callRelay('proxy', id);
        return T('Sent to your Director.', 'Naipadala na sa Director.');
    });

    usherAction('accept', async (id, info) => {
        const taken = () => new Error(T('Someone else already took it. Thank you!', 'May nauna nang tumanggap. Salamat!'));
        const db = I().fb.db;
        const snap = await serverDoc('proxies/' + id);
        if (!snap.exists || snap.data().status !== 'open') throw taken();
        const r = snap.data();
        if (!inWindow(r.date, r.start)) throw new Error(T('The service has already started.', 'Nagsimula na ang service.'));
        const mine = await I().withTimeout(db.collection('assignments').where('memberId', '==', info.memberId).get({ source: 'server' }), 15000);
        const today = await I().withTimeout(db.collection('proxies').where('date', '==', r.date).get({ source: 'server' }), 15000);
        const had = new Set(mine.docs.map((d) => Number(d.data().eventId)));
        let busy = tookIn(today.docs.map((d) => d.data()), info.memberId, r.eventId, had);
        mine.forEach((d) => { const a = d.data(); if (Number(a.eventId) === Number(r.eventId) && a.status === 'Assigned') busy = true; });
        if (busy) throw new Error(T('You already have a post in this service.', 'May post ka na sa service na ito.'));
        /* Their earlier "can't serve" answer no longer holds (unless a leader set it). */
        const answers = await App.OnlineAvail.loadAnswers(info).catch(() => new Map());
        const old = answers.get(Number(r.eventId));
        try {
            await I().withTimeout(db.runTransaction(async (t) => {
                const now = await t.get(refOf(id));
                if (!now.exists || now.data().status !== 'open') throw taken();
                t.update(refOf(id), { status: 'accepted', proxyId: Number(info.memberId), proxyName: info.name, declined: null, at: I().serverTime() });
                if (old && old.by === 'member' && old.status === 'Unavailable') {
                    t.set(db.doc(`availability/${Number(r.eventId)}_${Number(info.memberId)}`), {
                        eventId: Number(r.eventId), memberId: Number(info.memberId), memberName: info.name || '', date: r.date, eventType: r.eventType || '',
                        status: 'Available', reason: null, by: 'member', fromAway: null, at: I().serverTime(),
                    });
                }
            }), 20000);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw taken();
            throw error;
        }
        const told = await App.OnlineAvail.callRelay('proxy', id);
        /* 1.15: the two of them always get a chat, however the request reached this member. */
        await App.OnlineChat.sendText('m' + Number(r.memberId), r.memberName || '', T(`Yes, I will take your place: ${post(r)}.`, `Oo, ako ang papalit sa iyo: ${post(r)}.`), !told.ok).catch((e) => console.warn(e));
        return { chat: 'm' + Number(r.memberId) };
    });

    /* =========================================================== LEADER */

    const state = { unsub: null, uid: null, requests: new Map(), running: false, again: false, saving: false };

    function stopLeader() {
        if (state.unsub) { try { state.unsub(); } catch (_) { /* gone */ } }
        state.unsub = null;
        state.uid = null;
        state.requests.clear();
    }

    function startLeader() {
        const user = I().currentUser();
        if (!I().fb.db || !user || window.AccountCore.isMember(user)) return;
        if (state.unsub && state.uid === user.uid) return;
        stopLeader();
        state.uid = user.uid;
        state.unsub = I().fb.db.collection('proxies').where('date', '>=', I().addDays(I().todayIso(), -KEEP_DAYS)).onSnapshot((snap) => {
            state.requests.clear();
            snap.forEach((d) => state.requests.set(d.id, Object.assign({ id: d.id }, d.data())));
            /* While a tap is being saved the page is drawn again anyway, with its message. */
            if (snap.docChanges().length && !state.saving) I().refreshAfterRemote();
            settle().catch((e) => console.warn(e));
        }, (error) => {
            /* Rules from before 1.14: no requests. Tried again the next time the app syncs. */
            console.warn(error);
            stopLeader();
        });
    }

    const localPost = (r) => DB.one('SELECT id, event_id, event_role_id, member_id, status FROM assignments WHERE id = :id AND event_id = :e', { id: Number(r.id), e: Number(r.eventId) });
    const hasPost = (eventId, memberId) => !!DB.value("SELECT 1 FROM assignments WHERE event_id = :e AND member_id = :m AND status IN ('Assigned', 'Served')", { e: Number(eventId), m: Number(memberId) });
    const memberById = (id) => DB.one('SELECT id, full_name, status FROM members WHERE id = :id', { id: Number(id) });

    /** Why an accepted or confirmed replacement can't be recorded, or ''. */
    function problemOf(r, proxyId) {
        const member = memberById(proxyId);
        if (!member) return 'That member is not in the list on this phone.';
        if (member.status !== 'Active') return `${nice(member.full_name)} is inactive.`;
        if (hasPost(r.eventId, proxyId)) return `${nice(member.full_name)} already has a post in this service.`;
        return '';
    }

    const appliedIds = () => I().getJson(I().scopeKey(APPLIED_KEY), []);

    /** Moves a request on, only if nobody else did in the meantime. → true when this phone did it. */
    async function claim(id, from, change) {
        let ok = false;
        await I().withTimeout(I().fb.db.runTransaction(async (t) => {
            const snap = await t.get(refOf(id));
            ok = snap.exists && from.includes(snap.data().status);
            if (ok) t.update(refOf(id), Object.assign({}, change, { at: I().serverTime() }));
        }), 20000);
        return ok;
    }

    /** Puts the replacement in this phone's schedule: the old post Replaced, the new one Assigned (credit goes to them). */
    function record(r, proxyId, answeredBy) {
        const old = localPost(r);
        DB.transaction(() => {
            if (!DB.value('SELECT 1 FROM availability WHERE event_id = :e AND member_id = :m', { e: old.event_id, m: proxyId })) {
                DB.run("INSERT INTO availability (event_id, member_id, status, set_by) VALUES (:e, :m, 'Available', :by)", { e: old.event_id, m: proxyId, by: answeredBy });
            }
            DB.run("UPDATE assignments SET status = 'Replaced' WHERE id = :id", { id: old.id });
            DB.run(`INSERT INTO assignments (event_id, event_role_id, member_id, assignment_type, status, replaces_assignment_id)
                    VALUES (:e, :er, :m, 'Replacement', 'Assigned', :old)`, { e: old.event_id, er: old.event_role_id, m: proxyId, old: old.id });
        });
        I().setJson(I().scopeKey(APPLIED_KEY), appliedIds().concat(r.id).slice(-100));
        DB.persist().catch((e) => console.warn(e));
        /* An older Undo would also undo this. */
        if (typeof App.cancelUndo === 'function') App.cancelUndo();
        if (typeof App.afterSave === 'function') App.afterSave();
        I().scheduleSync(1000);
    }

    /** Records what was accepted, and closes requests for posts the leader already changed. */
    async function settle() {
        if (!state.unsub) return;
        if (state.running) { state.again = true; return; }
        state.running = true;
        state.again = false;
        try {
            const me = I().deviceId();
            for (const r of Array.from(state.requests.values())) {
                const old = localPost(r);
                if (!old) continue;
                if (old.status !== 'Assigned') {
                    if (['open', 'named', 'accepted'].includes(r.status)) await claim(r.id, ['open', 'named', 'accepted'], { status: 'closed' });
                    continue;
                }
                /* This phone stopped between taking the request and saving it: finish that. */
                const unfinished = r.status === 'done' && r.appliedBy === me && !appliedIds().includes(r.id);
                if (r.status !== 'accepted' && !unfinished) continue;
                if (problemOf(r, r.proxyId)) continue;
                if (r.status === 'accepted' && !(await claim(r.id, ['accepted'], { status: 'done', appliedBy: me }))) continue;
                record(r, Number(r.proxyId), 'member');
                App.toast(`${nice(r.proxyName)} takes the place of ${nice(r.memberName)} (${r.role}).`, { kind: 'info' });
                I().refreshAfterRemote();
            }
        } finally {
            state.running = false;
            if (state.again) settle().catch((e) => console.warn(e));
        }
    }

    /* 1.21.1: a request of a service that was deleted stays online until its day is over: not shown. */
    const eventHere = (r) => !!DB.value('SELECT 1 FROM events WHERE id = :e', { e: Number(r.eventId) });
    const todays = () => Array.from(state.requests.values()).filter((r) => r.date === I().todayIso());
    /* What still needs someone to act: the member (open), or the leader (named, or a problem). */
    const pending = () => todays().filter((r) => ['open', 'named', 'accepted'].includes(r.status) && (localPost(r) || {}).status === 'Assigned');

    /** Today's posts that still have no replacement, and what to say about them; null when there are none. */
    function pendingInfo() {
        const list = pending();
        if (!list.length) return null;
        const confirm = list.filter((r) => r.status === 'named').length;
        const late = nowTime() >= WARN_FROM;
        const title = confirm ? `${confirm} replacement${confirm === 1 ? '' : 's'} to confirm`
            : (late ? `No replacement yet for ${list.length} post${list.length === 1 ? '' : 's'} today` : `${list.length} member${list.length === 1 ? ' is' : 's are'} looking for a replacement`);
        return { list, title, urgent: late && !confirm };
    }

    /** On Availability, Assignments, Attendance and Schedule. The Dashboard (1.23) has its own list. */
    function banner() {
        const before = App.OnlineReply ? App.OnlineReply.banner() : '';
        const info = pendingInfo();
        if (!info) return before;
        return before + `<div class="${info.urgent ? 'notice-danger' : 'notice-warn'} proxy-banner" role="status">
            <p><strong>${esc(info.title)}</strong></p>
            <p>${info.list.map((r) => `${esc(nice(r.memberName))} (${esc(r.role)})`).join(', ')}</p>
            <a class="button-secondary" href="#/proxies/index">See replacements</a></div>`;
    }

    function bestMatch(name, members) {
        const like = App.RotationImport.likeness;
        let best = null;
        let score = 0.6;
        for (const m of members) {
            const s = Math.max(like(name, m.full_name), like(name, nice(m.full_name)));
            if (s > score) { score = s; best = m; }
        }
        if (best) return best;
        /* Only a first name or surname, as in a chat: good when just one member has it. */
        const words = (text) => App.RotationImport.norm(text).split(' ');
        const typed = words(name).filter((w) => w.length > 2);
        const hits = members.filter((m) => typed.some((w) => words(m.full_name).includes(w)));
        return hits.length === 1 ? hits[0] : null;
    }

    function leaderCard(r) {
        const { whoRow, avatar, fold, card } = App.OnlineReply.parts;
        const old = localPost(r);
        const active = !!old && old.status === 'Assigned';
        const manual = () => (active && inWindow(r.date, r.start) && App.OnlineReply.picksFor(r.id))
            || `<div class="rep-text"><a class="button-secondary button-block" href="#/assignments/index?event_id=${Number(r.eventId)}">Choose someone yourself</a></div>`;
        const who = (tone, text) => whoRow(r.memberId, r.memberName, tone, text);
        const by = (tone, text) => (r.proxyId ? whoRow(r.proxyId, r.proxyName, tone, text) : '');
        let body;
        if (r.status === 'done') body = who('ok', 'Replaced') + by('ok', 'Takes this post');
        else if (r.status === 'cancelled') body = who('ok', 'Can serve after all');
        else if (r.status === 'closed' || !active) body = who('ok', 'This post was changed in Assignments');
        else if (r.status === 'accepted') {
            const problem = problemOf(r, r.proxyId);
            body = who(problem ? 'no' : 'ok', problem ? 'Needs you' : 'Found a replacement')
                + by(problem ? 'no' : 'ok', problem ? `Accepted, but: ${problem}` : 'Accepted. It is being saved in the schedule.') + (problem ? manual() : '');
        } else if (r.status === 'named') {
            const members = DB.all("SELECT id, full_name FROM members WHERE status = 'Active' AND id <> :me ORDER BY full_name COLLATE NOCASE", { me: Number(r.memberId) })
                .filter((m) => !hasPost(r.eventId, m.id));
            const best = bestMatch(r.proxyName, members);
            const id = esc(r.id);
            const pick = `<div class="field"><label for="proxy-member-${id}">Member</label>
                <select id="proxy-member-${id}" name="member_id" required>
                    <option value="">Choose the member</option>
                    ${members.map((m) => `<option value="${m.id}">${esc(nice(m.full_name))}</option>`).join('')}
                </select>${best ? '' : '<p class="form-help">No close match for that name. Choose who it is.</p>'}</div>`;
            const no = `<form method="post" data-action="proxies/decline" data-confirm="${esc(nice(r.memberName))} is told to find someone else. The post stays with them." data-confirm-title="Not confirm?" data-confirm-ok="Don’t confirm"><input type="hidden" name="id" value="${id}">
                <button type="submit" class="button-secondary">Don’t confirm</button></form>`;
            const yes = (inside, cls) => `<form method="post" data-action="proxies/confirm"${inside ? '' : ' class="rep-wide"'} data-confirm="${inside ? `${esc(nice(best.full_name))} takes the place of ${esc(nice(r.memberName))}.` : `The member you chose takes the place of ${esc(nice(r.memberName))}.`} Both of them are told." data-confirm-title="Confirm the replacement?" data-confirm-ok="Confirm"><input type="hidden" name="id" value="${id}">${inside || pick}
                <button type="submit" class="${cls}" data-busy-label="Saving…">Confirm</button></form>`;
            body = `${who('wait', 'Found someone. Please confirm.')}
                <div class="rep-best"><span class="rep-label">Agreed to take this post</span>
                    <div class="rep-person">${avatar(best && best.id, best ? best.full_name : r.proxyName)}<span class="rep-main"><strong>${esc(nice(best ? best.full_name : r.proxyName))}</strong><span class="rep-state">${esc(nice(r.memberName))} wrote “${esc(r.proxyName)}”</span></span></div>
                    ${best ? `<div class="rep-two">${no}${yes(`<input type="hidden" name="member_id" value="${best.id}">`, 'button')}</div>` : yes('', 'button') + no}
                </div>
                ${best ? fold('other-' + r.id, 'Someone else took it', yes('', 'button-secondary')) : ''}`;
        } else {
            const over = !inWindow(r.date, r.start);
            const to = !Array.isArray(r.to) ? 'all members' : r.to.map((m) => nice((memberById(m) || {}).full_name)).filter(Boolean).join(', ');
            const asked = r.auto ? 'The app asked all members at 12:00 PM' : (to ? `Asked ${to}` : 'Shared a Messenger link');
            body = who(over ? 'no' : 'wait', `${asked} · ${over ? 'Nobody took it' : 'Nobody yet, still their post'}`) + manual();
        }
        return card('proxy-' + esc(r.id), r.role, body);
    }

    /** "Today", "Tomorrow" or the date, then what service it is. */
    function dayHead(g) {
        const today = I().todayIso();
        const day = g.date === today ? 'Today' : (g.date === I().addDays(today, 1) ? 'Tomorrow' : I().fmt(g.date, 'short'));
        return `<div class="rep-day"><h2>${esc(day)}</h2><p>${esc([g.type, g.start ? I().fmt(g.start, 'time') : '', g.venue].filter(Boolean).join(' · '))}</p></div>`;
    }

    route('proxies/index', () => {
        const all = Array.from(state.requests.values()).sort((a, b) => b.date.localeCompare(a.date) || Number(a.id) - Number(b.id));
        const order = { named: 0, accepted: 1, open: 2 };
        const today = all.filter((r) => r.date >= I().todayIso() && eventHere(r)).sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
        const past = all.filter((r) => r.date < I().todayIso());
        const signedOut = !state.unsub;
        const more = App.OnlineReply.sections();
        /* 1.26: one group for each service, the nearest first; inside it, what needs the leader first. */
        const settled = (r) => !['named', 'accepted', 'open'].includes(r.status);
        const requestCard = (r) => ({ event: Number(r.eventId), date: r.date, start: r.start, venue: r.venue, type: r.eventType, html: leaderCard(r) });
        const groups = new Map();
        for (const c of today.filter((r) => !settled(r)).map(requestCard).concat(more.cards, today.filter(settled).map(requestCard))) {
            if (!groups.has(c.event)) groups.set(c.event, Object.assign({}, c, { cards: [] }));
            groups.get(c.event).cards.push(c.html);
        }
        const days = Array.from(groups.values()).sort((a, b) => a.date.localeCompare(b.date) || String(a.start || '').localeCompare(String(b.start || '')));
        return layout('Replacements', `
            <div class="page-header"><h1>Replacements</h1>
                <p class="page-desc">Before the service day, you choose who takes the place of a member who declines. On the service day they find someone themselves, and the schedule changes by itself when a member accepts.</p></div>
            ${signedOut ? '<div class="notice-warn" role="status"><p>Requests show here when this phone is online and signed in. <a href="#/online/index">Online &amp; notifications</a></p></div>' : ''}
            <div class="rep-page">
            ${days.map((g) => `<section>${dayHead(g)}<ul class="rep-list">${g.cards.join('')}</ul></section>`).join('')}
            ${days.length || signedOut ? '' : '<p class="empty-state">Nobody needs a replacement now.</p>'}
            ${more.record}
            ${past.length ? `<section class="card rep-card">${App.OnlineReply.parts.fold('past', `Last ${KEEP_DAYS} days · ${past.length}`, `<ul class="rep-list">${past.map((r) => leaderCard(r).replace('</h3>', ` · ${esc(I().fmt(r.date, 'short'))}</h3>`)).join('')}</ul>`)}</section>` : ''}
            </div>`, { parent: 'index' });
    });

    const requestOf = (form) => {
        const r = state.requests.get(field(form.id));
        if (!r) throw new Error('That request was not found.');
        return r;
    };

    route('proxies/confirm', async ({ post: form }) => {
        state.saving = true;
        try {
            const r = requestOf(form);
            const member = memberById(form.member_id);
            if (!member) throw new Error('Choose the member who will serve.');
            const old = localPost(r);
            if (!old || old.status !== 'Assigned') throw new Error('This post was already changed in Assignments.');
            const problem = problemOf(r, member.id);
            if (problem) throw new Error(problem);
            const me = I().deviceId();
            /* Taken by this phone first, so another leader's phone can't record it too. */
            if (!(await claim(r.id, ['named'], { status: 'done', proxyId: member.id, proxyName: member.full_name, appliedBy: me }))) throw new Error('This request has changed. Check it again.');
            if (!appliedIds().includes(r.id)) record(r, member.id, null);
            await App.OnlineAvail.callRelay('proxy', r.id);
            setFlash('success', `${nice(member.full_name)} takes the place of ${nice(r.memberName)}.`);
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
        } finally {
            state.saving = false;
        }
        return redirect('proxies/index');
    }, { post: true });

    route('proxies/decline', async ({ post: form }) => {
        state.saving = true;
        try {
            const r = requestOf(form);
            if (!(await claim(r.id, ['named'], { status: 'open', proxyName: null, declined: r.proxyName }))) throw new Error('This request has changed. Check it again.');
            await App.OnlineAvail.callRelay('proxy', r.id);
            setFlash('success', `${nice(r.memberName)} was told to find someone else.`);
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
        } finally {
            state.saving = false;
        }
        return redirect('proxies/index');
    }, { post: true });

    App.OnlineProxy = { loadToday, watchHome, stopWatch, watchChat, dutyBox, usherList, inWindow, bestMatch, startLeader, stopLeader, settle, banner, pendingInfo, _state: state };
}());
