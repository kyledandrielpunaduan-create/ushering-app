/*
 * 1.8 Chat: two people message each other (any two ushers on the app, or an usher and a
 * leader). Text only. The other person gets a notification through the relay.
 *
 * Who is who: an usher is "m<memberId>", a leader is "l<firebase uid>".
 * Firestore:
 *   config/directory  { people: [{ key, name, kind }] }   who can be messaged (the leader
 *                     phone writes it when it publishes: ushers on the app + leaders)
 *   chats/{a}__{b}    { members: [a, b] (sorted), names: {key: name}, last: {text, from, at},
 *                       read: {key: time} }
 *   chats/{id}/messages/{auto}  { from, text, at }
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, redirect, layout, Session } = App;
    const icon = (name) => App.icon(name);
    const O = () => App.Online;
    const I = () => App.Online.internals;

    const TEXT_MAX = 1000;
    const KEY = /^[ml][A-Za-z0-9]{1,40}$/;

    /* --------------------------------------------------------- identity */

    function me() {
        if (O().usherMode()) {
            const info = I().usherInfo();
            return info ? { key: 'm' + Number(info.memberId), name: info.name || 'Usher', usher: true } : null;
        }
        const user = I().currentUser();
        if (!user || window.AccountCore.isMember(user)) return null;
        const name = (Session.user && ((Session.user.full_name && App.displayName ? App.displayName(Session.user.full_name) : Session.user.full_name) || Session.user.username)) || user.email || 'Leader';
        return { key: 'l' + user.uid, name, usher: false };
    }

    /* 1.11: the usher's chat screens follow their Taglish/English choice; the leader's stay English. */
    const T = (en, tl) => (O().usherMode() && App.UsherLang ? App.UsherLang.t(en, tl) : en);
    const isLeaderKey = (key) => /^l/.test(String(key || ''));
    const leaderTag = () => `<span class="chat-role">${T('Leader', 'Leader')}</span>`;

    const chatIdOf = (a, b) => [a, b].sort().join('__');
    const base = () => (O().usherMode() ? 'usher/' : 'chats/');
    const listRoute = () => (O().usherMode() ? 'usher/chats' : 'chats/index');
    const viewRoute = (key) => (O().usherMode() ? 'usher/chat' : 'chats/view') + '?with=' + encodeURIComponent(key);

    const millis = (t) => (t && typeof t.toMillis === 'function' ? t.toMillis() : 0);
    function timeText(ms) {
        if (!ms) return '';
        const d = new Date(ms);
        const today = new Date();
        const sameDay = d.toDateString() === today.toDateString();
        const hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        return sameDay ? hm : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + hm;
    }

    async function getQuiet(query) {
        try {
            return await I().withTimeout(query.get(), 12000);
        } catch (error) {
            if (error && error.code === 'permission-denied') throw error;
            return query.get({ source: 'cache' });
        }
    }

    /* -------------------------------------------------------- directory */

    async function loadDirectory() {
        try {
            const snap = await getQuiet(I().fb.db.doc('config/directory'));
            const people = snap.exists && Array.isArray(snap.data().people) ? snap.data().people : [];
            return people.filter((p) => p && KEY.test(p.key));
        } catch (error) {
            console.warn(error);
            return [];
        }
    }

    /** Leader phone: who can be messaged (ushers on the app and the leaders). */
    async function publishDirectory() {
        const { fb, withTimeout, getItem, setItem, scopeKey, serverTime } = I();
        const [ushers, leaders] = await Promise.all([
            withTimeout(fb.db.collection('ushers').get(), 20000),
            withTimeout(fb.db.collection('leaderDevices').get(), 20000),
        ]);
        const people = new Map();
        const names = new Map(DB.all("SELECT id, full_name FROM members WHERE status = 'Active'").map((m) => [Number(m.id), m.full_name]));
        ushers.forEach((d) => {
            const v = d.data();
            const id = Number(v.memberId);
            if (!names.has(id)) return;
            people.set('m' + id, { key: 'm' + id, name: names.get(id), kind: 'usher' });
        });
        leaders.forEach((d) => {
            const v = d.data();
            if (!v.uid) return;
            people.set('l' + v.uid, { key: 'l' + v.uid, name: v.name || v.email || 'Leader', kind: 'leader' });
        });
        const list = [...people.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : (a.kind === 'leader' ? -1 : 1)));
        const json = JSON.stringify(list);
        const savedKey = scopeKey('directory');
        if (getItem(savedKey) === json) return;
        await withTimeout(fb.db.doc('config/directory').set({ people: list, at: serverTime() }), 20000);
        setItem(savedKey, json);
    }

    /* ------------------------------------------------------------- list */

    async function loadChats(mine) {
        const snap = await getQuiet(I().fb.db.collection('chats').where('members', 'array-contains', mine.key));
        const chats = [];
        snap.forEach((d) => chats.push(Object.assign({ id: d.id }, d.data())));
        chats.sort((a, b) => millis(b.last && b.last.at) - millis(a.last && a.last.at));
        chats.fromCache = !!(snap.metadata && snap.metadata.fromCache);
        return chats;
    }

    const unreadOf = (c, key) => !!(c.last && c.last.from && c.last.from !== key && millis(c.last.at) > millis(c.read && c.read[key]));

    async function unreadCount(who) {
        const mine = who || me();
        if (!mine) return 0;
        try {
            return (await loadChats(mine)).filter((c) => unreadOf(c, mine.key)).length;
        } catch (_) {
            return 0;
        }
    }

    /** 1.17: the unread chats, for the notification bell: [{ id, other, name, text, at }]. */
    async function unreadChats() {
        const mine = me();
        if (!mine || !I().fb.db) return [];
        const chats = (await loadChats(mine)).filter((c) => unreadOf(c, mine.key));
        if (!chats.length) return [];
        const people = await loadDirectory();
        return chats.map((c) => {
            const other = c.members.find((k) => k !== mine.key) || '';
            const p = people.find((x) => x.key === other);
            const raw = (p && p.name) || (c.names && c.names[other]) || 'Member';
            return { id: c.id, other, name: App.displayName ? App.displayName(raw) : raw, text: c.last && c.last.text, at: c.last && c.last.at };
        });
    }

    function initials(name) {
        return String(name || '?').split(/[\s,]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
    }

    const shownName = (name) => (App.displayName ? App.displayName(name) : name);
    /** 1.53: with the member's picture; a leader has initials. */
    const face = (key, name) => App.Profiles.avatar(/^m/.test(key) ? key.slice(1) : 0, name, 'avatar chat-avatar', initials(name));

    /** 1.41: the member's list: one card of chats; "New message" shows the names in its place. */
    async function memberListHtml(mine) {
        const H = App.OnlineHome;
        const [chats, directory] = await Promise.all([loadChats(mine), loadDirectory()]);
        const people = directory.filter((p) => p.key !== mine.key);
        /* Offline with no saved copy is not the same as no messages. */
        if (chats.fromCache && !chats.length && !people.length) throw new Error(T('You are offline, and nothing is saved on this computer yet.', 'Offline ka, at wala pang naka-save sa phone na ito.'));
        const talked = new Set();
        const rows = chats.map((c) => {
            const other = c.members.find((k) => k !== mine.key);
            const p = people.find((x) => x.key === other);
            const name = shownName((p && p.name) || (c.names && c.names[other]) || T('Someone', 'Isang tao'));
            const unread = unreadOf(c, mine.key);
            talked.add(other);
            return `<li><a class="dash-row chat-row${unread ? ' is-unread' : ''}" href="#/${esc(viewRoute(other))}">${face(other, name)}
                <span class="dash-row-text"><span class="dash-row-title">${esc(name)}${isLeaderKey(other) ? leaderTag() : ''}</span>
                    <span class="dash-row-meta chat-last">${esc(c.last ? (c.last.from === mine.key ? T('You: ', 'Ikaw: ') : '') + c.last.text : '')}</span>
                    <span class="dash-row-meta uh-chat-when">${unread ? `<span class="uh-new">${T('New', 'Bago')}</span>` : ''}${esc(timeText(millis(c.last && c.last.at)))}</span></span>${icon('chevron')}</a></li>`;
        }).join('');
        const pick = people.map((p) => {
            const name = shownName(p.name);
            return `<li data-search="${esc(`${p.name} ${name}`)}"><a class="dash-row chat-person" href="#/${esc(viewRoute(p.key))}">${face(p.key, name)}
                <span class="dash-row-text"><span class="dash-row-title">${esc(name)}${p.kind === 'leader' ? leaderTag() : ''}</span>${talked.has(p.key) ? `<span class="dash-row-meta">${T('You have a chat', 'May usapan na kayo')}</span>` : ''}</span>${icon('chevron')}</a></li>`;
        }).join('');
        const none = `<section class="uh-card uh-state chat-list"><span class="dash-row-icon">${icon('message')}</span><h2>${T('No messages yet', 'Wala pang mensahe')}</h2>
            <p>${T('Tap “New message” to write to a leader or to another usher.', 'Pindutin ang “Bagong mensahe” para sumulat sa leader o sa kapwa usher.')}</p></section>`;
        return `${chats.fromCache ? H.updated(true, 'messages', T('These are the messages saved on this computer.', 'Ito ang mga mensaheng naka-save sa phone na ito.')) : ''}
            <details class="chat-new">
                <summary class="button button-block"><span class="uh-chat-open">${icon('plus')}<span class="button-label">${T('New message', 'Bagong mensahe')}</span></span><span class="uh-chat-close">${icon('x')}<span class="button-label">${T('Close', 'Isara')}</span></span></summary>
                ${people.length ? `<h2>${T('Who will you write to?', 'Kanino ka susulat?')}</h2>
                    <div class="field chat-search"><label class="sr-only" for="chat-search">${T('Search by name', 'Hanapin ang pangalan')}</label>
                    <input id="chat-search" type="search" data-filter="#chat-people" placeholder="${T('Search by name', 'Hanapin ang pangalan')}" autocomplete="off" enterkeyhint="search"></div>
                    <ul class="uh-card dash-rows" id="chat-people">${pick}<li class="uh-pad" data-filter-empty hidden>${T('No one has that name.', 'Walang ganyang pangalan.')}</li></ul>`
                    : `<div class="uh-card uh-pad"><p>${T('Nobody to message yet. People show here once they use the app.', 'Wala pang puwedeng i-message. Lalabas dito ang mga tao kapag gumagamit na sila ng app.')}</p></div>`}
            </details>
            ${rows ? `<ul class="uh-card dash-rows chat-list" aria-label="${T('Chats', 'Mga usapan')}">${rows}</ul>` : none}
            ${chats.fromCache ? '' : H.updated(false, 'messages')}`;
    }

    async function listHtml() {
        const mine = me();
        if (!mine) return `<div class="notice-warn" role="status"><p>${T('Sign in to the online account first (Online &amp; notifications).', 'Mag-sign in muna sa online account.')}</p></div>`;
        let chats = [];
        let problem = '';
        try {
            chats = await loadChats(mine);
        } catch (error) {
            problem = I().plain(error);
        }
        const people = (await loadDirectory()).filter((p) => p.key !== mine.key);
        const nameOf = (c) => {
            const other = c.members.find((k) => k !== mine.key);
            const p = people.find((x) => x.key === other);
            return { other, name: (p && p.name) || (c.names && c.names[other]) || T('Someone', 'Isang tao') };
        };
        const rows = chats.map((c) => {
            const { other, name } = nameOf(c);
            const unread = unreadOf(c, mine.key);
            const last = c.last ? (c.last.from === mine.key ? T('You: ', 'Ikaw: ') : '') + c.last.text : '';
            return `<li><a class="list-row chat-row${unread ? ' is-unread' : ''}" href="#/${esc(viewRoute(other))}">
                <span class="list-row-lead">${face(other, name)}</span>
                <span class="list-row-main"><span class="list-row-title">${esc(name)}${isLeaderKey(other) ? leaderTag() : ''}</span><span class="list-row-meta chat-last">${esc(last)}</span></span>
                <span class="list-row-trail chat-time">${esc(timeText(millis(c.last && c.last.at)))}${unread ? `<span class="chat-dot" aria-label="${T('New message', 'Bagong mensahe')}"></span>` : ''}</span></a></li>`;
        }).join('');
        const talked = new Set(chats.map((c) => nameOf(c).other));
        const pick = people.map((p) => `<li><a class="list-row chat-person" href="#/${esc(viewRoute(p.key))}" data-search="${esc(p.name)}">
                <span class="list-row-lead">${face(p.key, p.name)}</span>
                <span class="list-row-main"><span class="list-row-title">${esc(p.name)}${p.kind === 'leader' ? leaderTag() : ''}</span><span class="list-row-meta">${p.kind === 'leader' ? T('Leader', 'Leader') : 'Usher'}${talked.has(p.key) ? T(' · you have a chat', ' · may usapan na kayo') : ''}</span></span></a></li>`).join('');
        return `
            ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
            <details class="card chat-new"${rows ? '' : ' open'}>
                <summary class="button-secondary button-block">${icon('plus')}<span class="button-label">${T('New message', 'Bagong mensahe')}</span></summary>
                ${people.length ? `<div class="field chat-search"><label class="sr-only" for="chat-search">${T('Search', 'Hanapin')}</label>
                    <input id="chat-search" type="search" data-filter="#chat-people" placeholder="${T('Search by name', 'Hanapin ang pangalan')}" autocomplete="off"></div>
                    <ul class="list" id="chat-people">${pick}</ul>`
                    : `<p class="form-help">${T('Nobody to message yet. People show up here once they use the app (the leader’s phone updates the list when it publishes).', 'Wala pang puwedeng i-message. Lalabas dito ang mga tao kapag gumagamit na sila ng app.')}</p>`}
            </details>
            ${rows ? `<ul class="list chat-list" aria-label="${T('Chats', 'Mga usapan')}">${rows}</ul>` : `<p class="usher-empty">${T('No messages yet. Start a chat above.', 'Wala pang mensahe. Magsimula ng usapan sa itaas.')}</p>`}`;
    }

    /* ------------------------------------------------------------- chat */

    const live = { unsub: null, chatId: null };

    function stopLive() {
        if (live.unsub) { try { live.unsub(); } catch (_) { /* gone */ } }
        if (live.wait) { try { live.wait(); } catch (_) { /* gone */ } }
        live.unsub = null;
        live.wait = null;
        live.chatId = null;
    }

    /** The date between messages; for members, today and yesterday in words. */
    function dayWord(ms) {
        const d = new Date(ms);
        if (O().usherMode()) {
            const back = new Date();
            if (d.toDateString() === back.toDateString()) return T('Today', 'Ngayong araw');
            back.setDate(back.getDate() - 1);
            if (d.toDateString() === back.toDateString()) return T('Yesterday', 'Kahapon');
        }
        return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    }

    function bubbles(list, mine) {
        if (!list.length) return `<li class="chat-empty">${T('Say hello! Your message goes straight to their phone.', 'Mag-hello! Diretso sa phone nila ang mensahe mo.')}</li>`;
        let lastDay = '';
        return list.map((m) => {
            const ms = millis(m.at) || Date.now();
            const day = new Date(ms).toDateString();
            const sep = day !== lastDay ? `<li class="chat-day">${esc(dayWord(ms))}</li>` : '';
            lastDay = day;
            const mineMsg = m.from === mine.key;
            return `${sep}<li class="chat-msg${mineMsg ? ' is-mine' : ''}${m.pending ? ' is-pending' : ''}">
                <p class="chat-text">${esc(m.text)}</p>
                <span class="chat-meta">${esc(new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}${m.pending ? T(' · sending…', ' · ipinapadala…') : ''}</span></li>`;
        }).join('');
    }

    /** The other person may write first while this empty chat is open: listen as soon as it exists on the server. */
    function waitForChat(chatId, mine) {
        live.wait = I().fb.db.collection('chats').where('members', 'array-contains', mine.key).onSnapshot({ includeMetadataChanges: true }, (snap) => {
            const chat = !snap.metadata.fromCache && snap.docs.find((d) => d.id === chatId);
            if (!chat || chat.metadata.hasPendingWrites || live.chatId !== chatId) return;
            startLive(chatId, mine);
        }, () => { /* as before: listening starts after the first message sent here */ });
    }

    function startLive(chatId, mine) {
        if (live.chatId === chatId && live.unsub) return;
        stopLive();
        live.chatId = chatId;
        const db = I().fb.db;
        live.unsub = db.collection('chats').doc(chatId).collection('messages').orderBy('at').limitToLast(150)
            .onSnapshot({ includeMetadataChanges: true }, (snap) => {
                const log = document.querySelector(`#chat-log[data-chat-id="${CSS.escape(chatId)}"]`);
                if (!log) { stopLive(); return; }
                const list = [];
                snap.forEach((d) => list.push(Object.assign({ id: d.id, pending: d.metadata.hasPendingWrites }, d.data({ serverTimestamps: 'estimate' }))));
                const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120 || !log.dataset.ready;
                log.innerHTML = bubbles(list, mine) + queuedHtml(chatId);
                log.dataset.ready = '1';
                if (nearBottom) log.scrollTop = log.scrollHeight;
                const last = list[list.length - 1];
                if (last && last.from !== mine.key) markRead(chatId, mine);
            }, (error) => {
                /* A chat that doesn't exist yet can't be read: show the empty chat, and listen again after the first message. */
                live.unsub = null;
                const log = document.querySelector(`#chat-log[data-chat-id="${CSS.escape(chatId)}"]`);
                if (log && !log.dataset.ready) log.innerHTML = bubbles([], mine);
                if (!error || error.code !== 'permission-denied') console.warn(error);
                else if (log && live.chatId === chatId && !live.wait) waitForChat(chatId, mine);
            });
    }

    function markRead(chatId, mine) {
        const db = I().fb.db;
        db.doc('chats/' + chatId).set({ read: { [mine.key]: I().serverTime() } }, { merge: true }).catch(() => { /* not a chat yet */ });
    }

    const emptyState = (iconName, title, text, action) => `
            <div class="empty-state chat-not-joined">
                <span class="empty-state-icon">${icon(iconName)}</span>
                <p class="empty-state-title">${esc(title)}</p>
                <p class="empty-state-text">${esc(text)}</p>
                ${action}
            </div>`;
    const onlineLink = (label, cls) => `<a class="${cls || 'button'}" href="#/online/index">${esc(label)}</a>`;

    /**
     * 1.22: a leader opens the chat of a member who is not in the directory. Either they joined
     * after the last publish (→ { name }: the chat opens), or they are not on the app yet
     * (→ { page }: says so, with the invite). null = no such member.
     */
    async function memberNotListed(otherKey) {
        const member = DB.one('SELECT id, full_name, status FROM members WHERE id = :id', { id: Number(otherKey.slice(1)) });
        if (!member) return null;
        const { fb, withTimeout, inviteText, showCode } = I();
        const name = member.full_name;
        const shown = App.displayName ? App.displayName(name) : name;
        const page = (body) => ({ page: { title: name, body } });
        let code = '';
        try {
            const ushers = await withTimeout(fb.db.collection('ushers').where('memberId', '==', member.id).get({ source: 'server' }), 12000);
            if (!ushers.empty) return { name };
            const invites = await withTimeout(fb.db.collection('invites').where('memberId', '==', member.id).get({ source: 'server' }), 12000);
            invites.forEach((d) => { if (!d.data().claimedBy) code = d.id; });
        } catch (error) {
            console.warn(error);
            if (error && error.code === 'permission-denied') {
                return page(emptyState('info', 'This account is not a leader yet', 'Open Online & notifications to finish joining as a leader.', onlineLink('Online & notifications')));
            }
            return page(emptyState('info', 'No connection', `The app could not check if ${shown} is on the app. Connect to the internet, then try again.`,
                `<a class="button" href="#/${esc(viewRoute(otherKey))}" data-chat-retry>Try again</a>`));
        }
        if (member.status !== 'Active') {
            return page(emptyState('user', `${shown} is not on the app`, 'This member is inactive. Make them active first, then invite them.',
                `<a class="button" href="#/members/view?id=${member.id}">Open profile</a>`));
        }
        if (code) {
            return page(emptyState('message', `${shown} has not joined yet`, 'Share this invite code with them, for example in Messenger. You can message them here once they join.',
                `<p class="online-code" aria-label="Code ${esc(code.split('').join(' '))}">${esc(showCode(code))}</p>
                <div data-invite-text="${esc(inviteText(code, name))}"><button type="button" class="button" data-invite-share>${icon('share')}<span class="button-label">Share the invite</span></button></div>`));
        }
        return page(emptyState('message', `${shown} is not on the app yet`, 'Messages are free, but they only reach members who joined the app. Send an invite; you can message them here once they join.',
            `<button type="button" class="button" data-chat-invite="${member.id}">${icon('plus')}<span class="button-label">Make an invite code</span></button>`));
    }

    document.addEventListener('click', async (event) => {
        if (event.target.closest('[data-chat-retry]')) {
            event.preventDefault();
            App.rerender();
            return;
        }
        const button = event.target.closest('[data-chat-invite]');
        if (!button || button.disabled) return;
        const member = DB.one('SELECT id, full_name FROM members WHERE id = :id', { id: Number(button.dataset.chatInvite) });
        if (!member) return;
        const here = location.hash;
        button.disabled = true;
        button.querySelector('.button-label').textContent = 'Making a code…';
        try {
            await I().createInvite(member);
            if (location.hash === here) App.rerender(); // now shows the code, ready to share
        } catch (error) {
            console.warn(error);
            button.disabled = false;
            button.querySelector('.button-label').textContent = 'Make an invite code';
            if (typeof App.toast === 'function') App.toast(I().plain(error), { kind: 'error' });
        }
    });

    async function chatHtml(otherKey) {
        const mine = me();
        if (!mine) {
            return {
                title: T('Messages', 'Mga mensahe'),
                body: O().usherMode()
                    ? `<div class="notice-warn" role="status"><p>${T('Sign in to the online account first.', 'Mag-sign in muna sa online account.')}</p></div>`
                    : emptyState('message', 'Sign in to send messages', 'Messages work with the online account. Sign in once on this computer.', onlineLink('Go to sign in')),
            };
        }
        if (!KEY.test(otherKey) || otherKey === mine.key) return null;
        const people = await loadDirectory();
        const chatId = chatIdOf(mine.key, otherKey);
        let chat = null;
        let offline = false;
        try {
            const snap = await getQuiet(I().fb.db.doc('chats/' + chatId));
            chat = snap.exists ? snap.data() : null;
            offline = !!(snap.metadata && snap.metadata.fromCache);
        } catch (error) { /* no chat yet: reading a missing chat is refused */
            offline = !!error && error.code === 'unavailable';
        }
        const p = people.find((x) => x.key === otherKey);
        let name = (p && p.name) || (chat && chat.names && chat.names[otherKey]) || '';
        if (!name && !mine.usher && !isLeaderKey(otherKey)) {
            const found = await memberNotListed(otherKey);
            if (found && found.page) return found.page;
            name = (found && found.name) || '';
        }
        if (!name) return null;
        setTimeout(() => {
            startLive(chatId, mine);
            if (mine.usher && App.OnlineProxy) App.OnlineProxy.watchChat(otherKey);
        }, 0);
        return {
            title: name,
            leader: isLeaderKey(otherKey),
            body: `
            ${mine.usher && offline ? App.OnlineHome.updated(true, 'chat', T('These are the saved messages. You can send when you have internet again.', 'Ito ang mga naka-save na mensahe. Makakapag-send ka kapag may internet na.')) : ''}
            ${mine.usher && !isLeaderKey(otherKey) ? `<div id="chat-request" data-with="${esc(otherKey)}"></div>` : ''}
            <div class="chat-screen">
                <ul class="chat-log" id="chat-log" data-chat-id="${esc(chatId)}" aria-live="polite" aria-label="${T('Messages with', 'Mga mensahe kay')} ${esc(name)}"><li class="chat-empty">${T('Loading…', 'Naglo-load…')}</li></ul>
                <form class="chat-form" data-chat-form data-with="${esc(otherKey)}" data-name="${esc(name)}">
                    <label class="sr-only" for="chat-text">${T('Message to', 'Mensahe kay')} ${esc(name)}</label>
                    <textarea id="chat-text" name="text" rows="1" maxlength="${TEXT_MAX}" placeholder="${T('Message', 'Mensahe')}" enterkeyhint="send" autocomplete="off"></textarea>
                    <button type="submit" class="button chat-send" aria-label="${T('Send', 'Ipadala')}">${icon('next')}</button>
                </form>
            </div>`,
        };
    }

    /*
     * 1.12: the rules allow each person 1 message a second and 500 a day (rate/{key}, sent in
     * the same batch as the message). Messages go out one at a time: one that comes too soon
     * waits its turn (shown as "sending…") and is sent by itself, so nothing is lost.
     */
    const DAY_LIMIT = 500;
    const GAP_MS = 1100;
    const outbox = { chain: Promise.resolve(), queued: [], lastAck: 0, rate: null, seq: 0 };
    const phDay = (ms) => {
        const d = new Date(ms + 8 * 3600 * 1000);
        return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

    function queuedHtml(chatId) {
        return outbox.queued.filter((q) => q.chatId === chatId).map((q) => `<li class="chat-msg is-mine is-pending" data-queued>
                <p class="chat-text">${esc(q.text)}</p>
                <span class="chat-meta">${T('sending…', 'ipinapadala…')}</span></li>`).join('');
    }
    function showQueued(chatId) {
        const log = document.querySelector(`#chat-log[data-chat-id="${CSS.escape(chatId)}"]`);
        if (!log) return;
        log.querySelectorAll('[data-queued]').forEach((li) => li.remove());
        if (outbox.queued.some((q) => q.chatId === chatId)) {
            const empty = log.querySelector('.chat-empty');
            if (empty) empty.remove();
            log.insertAdjacentHTML('beforeend', queuedHtml(chatId));
            log.scrollTop = log.scrollHeight;
        }
    }

    async function loadRate(db, key, fresh) {
        if (outbox.rate && outbox.rate.key === key && !fresh) return outbox.rate;
        let day = 0;
        let count = 0;
        try {
            const snap = await I().withTimeout(db.doc('rate/' + key).get(fresh ? { source: 'server' } : undefined), 12000);
            if (snap.exists) {
                day = Number(snap.get('day')) || 0;
                count = Number(snap.get('count')) || 0;
            }
        } catch (error) {
            // Rules older than 1.12 have no rate/: send the message without it until they are published.
            if (error && error.code === 'permission-denied') return (outbox.rate = { key, day: 0, count: 0, legacy: true });
            if (fresh) throw error;
        }
        outbox.rate = { key, day, count };
        return outbox.rate;
    }

    async function commitOne(item) {
        const db = I().fb.db;
        const { mine, other, otherName, chatId, text } = item;
        const chatRef = db.doc('chats/' + chatId);
        let fresh = false;
        for (let attempt = 0; ; attempt++) {
            await sleep(outbox.lastAck + GAP_MS - Date.now());
            const rate = await loadRate(db, mine.key, fresh);
            const today = phDay(Date.now());
            const count = rate.day === today ? rate.count + 1 : 1;
            if (count > DAY_LIMIT) {
                const error = new Error(T(`You reached today’s limit of ${DAY_LIMIT} messages. You can send again after midnight.`,
                    `Naabot mo na ang ${DAY_LIMIT} na mensahe ngayong araw. Makakapag-send ka ulit pagkalipas ng hatinggabi.`));
                error.code = 'day-limit';
                throw error;
            }
            const msgRef = chatRef.collection('messages').doc();
            const now = I().serverTime();
            const batch = db.batch();
            batch.set(chatRef, {
                members: [mine.key, other].sort(),
                names: { [mine.key]: mine.name, [other]: otherName || '' },
                last: { text: text.slice(0, 120), from: mine.key, at: now },
                read: { [mine.key]: now },
            }, { merge: true });
            // 1.48: the rules want the id of the one message in rate/ (msg). Rules older than 1.48
            // refuse it, so a refused message is tried again the other way.
            if (!rate.legacy) batch.set(db.doc('rate/' + mine.key), Object.assign({ day: today, count, last: now }, outbox.oldRules ? {} : { msg: msgRef.id }));
            batch.set(msgRef, { from: mine.key, text, at: now });
            try {
                await batch.commit();
                outbox.lastAck = Date.now();
                if (!rate.legacy) outbox.rate = { key: mine.key, day: today, count };
                return msgRef.id;
            } catch (error) {
                outbox.lastAck = Date.now();
                // Too soon after a message from another phone of the same person, or the day
                // just changed: read the count again and try a few times more.
                if (!error || error.code !== 'permission-denied' || attempt >= 3) throw error;
                fresh = true;
                outbox.oldRules = !outbox.oldRules;
            }
        }
    }

    /** 1.15: a message the app writes for the member (asking, accepting), in the same queue. */
    function sendText(other, otherName, text, push) {
        const mine = me();
        if (!mine || !KEY.test(other)) return Promise.reject(new Error('Not found.'));
        const chatId = chatIdOf(mine.key, other);
        const job = outbox.chain.then(() => commitOne({ mine, other, otherName, chatId, text: text.slice(0, TEXT_MAX) })).then((msgId) => {
            if (push) App.OnlineAvail.callRelay('chat', chatId, { msg: msgId });
        });
        outbox.chain = job.catch(() => { /* told by the caller */ });
        return job;
    }

    function send(form) {
        const mine = me();
        const input = form.querySelector('textarea');
        const text = String(input.value || '').trim().slice(0, TEXT_MAX);
        if (!mine || !text) return;
        const other = form.dataset.with;
        if (!KEY.test(other)) return;
        const chatId = chatIdOf(mine.key, other);
        const item = { id: ++outbox.seq, mine, other, otherName: form.dataset.name || '', chatId, text };
        outbox.queued.push(item);
        input.value = '';
        input.style.height = '';
        input.focus();
        startLive(chatId, mine);
        showQueued(chatId);
        outbox.chain = outbox.chain.then(async () => {
            if (!outbox.queued.includes(item)) return; // given back after an earlier one failed
            try {
                const msgId = await commitOne(item);
                outbox.queued = outbox.queued.filter((q) => q !== item);
                startLive(chatId, mine);
                showQueued(chatId);
                const callRelay = App.OnlineAvail && App.OnlineAvail.callRelay;
                if (callRelay) callRelay('chat', chatId, { msg: msgId });
            } catch (error) {
                console.warn(error);
                // Not sent: this and every message still waiting go back in the box.
                const back = outbox.queued.filter((q) => q.chatId === chatId).map((q) => q.text);
                outbox.queued = outbox.queued.filter((q) => q.chatId !== chatId);
                showQueued(chatId);
                const box = document.querySelector(`form[data-chat-form][data-with="${CSS.escape(other)}"] textarea`);
                if (box && back.length) box.value = [back.join('\n'), box.value].filter(Boolean).join('\n');
                const message = error && error.code === 'day-limit' ? error.message : T('Not sent: ', 'Hindi naipadala: ') + I().plain(error);
                if (typeof App.toast === 'function') App.toast(message, { kind: 'error' });
            }
        });
    }

    App.onForm('form[data-chat-form]', (form) => { send(form); });
    document.addEventListener('keydown', (event) => {
        const box = event.target;
        if (!(box instanceof HTMLTextAreaElement) || box.id !== 'chat-text') return;
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
            event.preventDefault();
            box.form.requestSubmit();
        }
    });
    document.addEventListener('input', (event) => {
        const box = event.target;
        if (box instanceof HTMLTextAreaElement && box.id === 'chat-text') {
            box.style.height = 'auto';
            box.style.height = Math.min(box.scrollHeight, 140) + 'px';
        }
    });
    /* The message box sits at the bottom of the screen: the message list takes the room that is
       left (and shrinks when the keyboard opens). A fixed CSS height left the box mid-screen on
       tall phones. */
    function fitChat() {
        const log = document.getElementById('chat-log');
        if (!log) return;
        const vv = window.visualViewport;
        const screenH = vv ? vv.height : window.innerHeight;
        const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
        const top = log.getBoundingClientRect().top + window.scrollY;
        const form = document.querySelector('.chat-form');
        const below = form ? form.offsetHeight + 8 : 60;
        let h = Math.max(160, Math.floor(screenH - top - below - 12));
        log.style.minHeight = '0';
        log.style.maxHeight = 'none';
        log.style.height = h + 'px';
        const extra = document.documentElement.scrollHeight - Math.max(screenH, window.innerHeight);
        if (extra > 0 && h - extra >= 160) log.style.height = (h - extra) + 'px';
        if (nearBottom) log.scrollTop = log.scrollHeight;
    }
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => requestAnimationFrame(fitChat));
    window.addEventListener('resize', () => requestAnimationFrame(fitChat));

    /* Leaving the chat page stops listening. */
    document.addEventListener('ushering-render', () => {
        if (live.chatId && !document.querySelector(`#chat-log[data-chat-id="${CSS.escape(live.chatId)}"]`)) stopLive();
        if (document.getElementById('chat-log')) requestAnimationFrame(fitChat);
    });

    /* ----------------------------------------------------------- routes */

    async function ready() {
        if (!O().config()) throw new Error('The online settings are not set up yet.');
        await I().withTimeout(O().ensureFirebase(), 15000, T('Messages need the internet the first time.', 'Kailangan ng internet sa unang beses na bubuksan ang Mga mensahe.'));
    }

    /* 1.41: the same frame as the other tabs, with a loading shape and "Try again". */
    const listPage = (html) => I().usherPage(T('Messages', 'Mga mensahe'), html, { bell: true, tab: 'messages', hello: T('Messages', 'Mga mensahe') });
    const chatPage = (html) => I().usherPage(T('Messages', 'Mga mensahe'), html, { back: 'usher/chats', bandTitle: T('Messages', 'Mga mensahe') });
    const waiting = () => T('Getting your messages…', 'Kinukuha ang mga mensahe mo…');
    const cantLoad = (error) => App.OnlineHome.failed(I().plain(error), T('Can’t load the messages', 'Hindi ma-load ang mga mensahe'));

    route('usher/chats', async () => {
        const mine = O().usherMode() ? me() : null;
        if (!mine) return redirect('usher/join');
        const loaded = App.OnlineHome.skeleton(listPage, 'usher/chats', 'messages', waiting());
        let body;
        try {
            await ready();
            body = await memberListHtml(mine);
        } catch (error) {
            console.warn(error);
            body = cantLoad(error);
        } finally {
            loaded();
        }
        return listPage(`<div class="uh-home" data-uh-page="messages">${body}</div>`);
    }, { public: true });

    route('usher/chat', async ({ query }) => {
        if (!O().usherMode()) return redirect('usher/join');
        const loaded = App.OnlineHome.skeleton(chatPage, 'usher/chat', 'chat', waiting());
        try {
            await ready();
            const page = await chatHtml(String(query.with || ''));
            if (!page) return redirect('usher/chats');
            /* 1.11 (review N12): the name sits in the pink band; no second big heading. */
            const name = shownName(page.title);
            return I().usherPage(name, `<div data-uh-page="chat">${page.body}</div>`, {
                back: 'usher/chats', bandTitle: name, bandSub: page.leader ? T('Leader', 'Leader') : '',
                bandWho: page.leader ? 0 : String(query.with).slice(1),
                bandFace: page.leader ? '' : `<button type="button" class="pf-band" data-person="${esc(String(query.with).slice(1))}" data-name="${esc(name)}" aria-label="${T('Picture and bio of', 'Picture at bio ni')} ${esc(name)}">${face(String(query.with), name)}</button>`,
            });
        } catch (error) {
            console.warn(error);
            return chatPage(`<div class="uh-home" data-uh-page="chat">${cantLoad(error)}</div>`);
        } finally {
            loaded();
        }
    }, { public: true });

    route('chats/index', async () => {
        let body;
        try {
            await ready();
            if (!me()) {
                body = '<div class="notice-warn" role="status"><p>Messages work with the online account. Open <a href="#/online/index">Online &amp; notifications</a> and sign in first.</p></div>';
            } else {
                body = await listHtml();
            }
        } catch (error) {
            body = `<div class="notice-warn" role="status"><p>${esc(I().plain(error))}</p><p><a href="#/online/index">Online &amp; notifications</a></p></div>`;
        }
        return layout('Messages', `<div class="chat-page">${body}</div>`, { tab: '' });
    });

    route('chats/view', async ({ query }) => {
        try {
            await ready();
            const page = await chatHtml(String(query.with || ''));
            if (!page) return redirect('chats/index');
            return layout(page.title + (page.leader ? ' (leader)' : ''), page.body, { parent: 'chats/index', hideTabs: true });
        } catch (error) {
            return layout('Messages', `<div class="notice-danger" role="alert"><p>${esc(I().plain(error))}</p><p>${onlineLink('Online & notifications', 'link')}</p></div>`, { parent: 'chats/index' });
        }
    });

    /** The Messages button on the usher home, with the number of unread chats. */
    App.ChatTools = { me, unreadOf, timeText, initials };
    App.OnlineChat = { sendText, fitChat, publishDirectory, chatIdOf, loadDirectory, unreadCount, unreadChats, _live: live, base };
}());
