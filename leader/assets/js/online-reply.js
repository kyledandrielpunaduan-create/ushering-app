/*
 * 1.21: accept or decline a post, in the Android app (Kyle's rules, see reply-core.js).
 *   Member: the box on the duty card and "Replacement wanted" on the home screen (reply-core.js draws both).
 *   Leader: who declined and who has not answered on the Replacements page (proxies/index), with who offered,
 *   whom the member suggested and who is next in line; one tap assigns. Nobody is replaced automatically.
 * followups/{assignmentId}: written by the relay when a member left finding a replacement to the app
 * on the service day (12:00 PM, 3:00 PM). Only leaders can read it.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, redirect, setFlash, field } = App;
    const O = () => App.Online;
    const I = () => App.Online.internals;
    const T = (en, tl) => (App.UsherLang ? App.UsherLang.t(en, tl) : en);
    const RC = window.ReplyCore;
    const nice = (name) => (App.displayName ? App.displayName(String(name || '')) : String(name || ''));
    const nowTime = () => App.Suggest.nowLocal().slice(11, 16);

    const WEB_APP = 'https://kyledandrielpunaduan-create.github.io/ushering-app/';
    const AHEAD_DAYS = 14;      /* unanswered posts are listed for the services of the next two weeks */
    const LIST_FROM = '18:00';  /* the evening before: who has not answered needs the leader */
    const PICK_FROM = '15:00';  /* the service day: the leader picks when there is still nobody */
    const RECORD_DAYS = 180;

    /* ============================================================ MEMBER */

    const core = RC.create({
        T, esc, nice,
        db: () => I().fb.db,
        ts: () => I().serverTime(),
        del: () => window.firebase.firestore.FieldValue.delete(),
        info: () => I().usherInfo() || {},
        today: () => I().todayIso(),
        addDays: (iso, n) => I().addDays(iso, n),
        dayText: (iso) => I().fmt(iso, 'short'),
        when: (d) => I().whenText(d),
        relay: (type, id) => App.OnlineAvail.callRelay(type, id),
        withTimeout: (promise, ms) => I().withTimeout(promise, ms),
        plain: (error) => I().plain(error),
        confirm: (title, message, ok) => App.confirm({ title, message, ok, cancel: T('Cancel', 'Huwag') }),
        redraw: () => App.refresh(),
        toast: (text) => App.toast(text, { kind: 'info' }),
        share: (text) => App.share({ title: T('Ushering: need a replacement', 'Ushering: kailangan ng kapalit'), text }),
        link: (id) => `${WEB_APP}#proxy=${id}`,
        go: (id) => { const box = document.getElementById('reply-' + id); if (box) App.OnlineHome.reveal(box).scrollIntoView({ block: 'center' }); },
        markMine: (ids, status) => (App.OnlineBoard ? App.OnlineBoard.markMine(ids, status) : null),
        answers: () => App.OnlineAvail.loadAnswers(I().usherInfo()),
        reasonPicker: (prefix, current) => App.OnlineAvail.reasonPicker(prefix, current),
        reasonText: (form) => {
            const pick = form.querySelector('input[name="reason_pick"]:checked');
            return App.OnlineAvail.reasonText({ reason_pick: pick ? pick.value : '', note: form.querySelector('input[name="note"]').value });
        },
        cls: {
            warn: 'notice-warn usher-proxy', okBox: 'notice-success usher-proxy', ok: 'notice-success usher-card-note', error: 'auth-error usher-card-note',
            help: 'usher-help', section: 'usher-section', list: 'usher-duties', card: 'card usher-duty has-conflict', field: 'field',
            choices: 'usher-reasons', choice: 'check-row usher-reason', date: 'usher-duty-date', title: 'usher-duty-title', when: 'usher-duty-when', yes: 'usher-answer is-yes',
        },
    });

    /* ============================================================ LEADER */

    const state = { unsubs: [], uid: null, on: false, replies: new Map(), calls: new Map(), record: new Map() };

    function stopLeader() {
        state.unsubs.forEach((off) => { try { off(); } catch (_) { /* gone */ } });
        Object.assign(state, { unsubs: [], uid: null, on: false, heard: false });
        state.replies.clear();
        state.calls.clear();
        state.record.clear();
    }

    function startLeader() {
        const user = I().currentUser();
        if (!I().fb.db || !user || window.AccountCore.isMember(user)) return;
        if (state.unsubs.length && state.uid === user.uid) {
            settle().catch((e) => console.warn(e));
            return;
        }
        stopLeader();
        state.uid = user.uid;
        const today = I().todayIso();
        const listen = (name, from) => I().fb.db.collection(name === 'record' ? 'followups' : name).where('date', '>=', from).onSnapshot((snap) => {
            state.on = true;
            state[name].clear();
            snap.forEach((d) => state[name].set(d.id, Object.assign({ id: d.id }, d.data())));
            /* Drawn once the times are the server's: a write of this phone comes twice. */
            if (snap.docChanges().length && !snap.metadata.hasPendingWrites) I().refreshAfterRemote();
            /* An accept shows on the members' board at once, also where a leader had marked them Available. */
            if (name === 'replies' && state.heard && snap.docChanges().length) App.afterSave();
            if (name === 'replies') state.heard = true;
            settle().catch((e) => console.warn(e));
        }, (error) => {
            /* Rules from before 1.21: nothing to show. Tried again the next time the app syncs. */
            console.warn(error);
            if (state.uid === user.uid) stopLeader();
        });
        state.unsubs = [listen('replies', today), listen('calls', today), listen('record', I().addDays(today, -RECORD_DAYS))];
    }

    const localPost = (id) => DB.one('SELECT id, event_id, event_role_id, member_id, status FROM assignments WHERE id = :id', { id: Number(id) });
    const localAnswer = (eventId, memberId) => DB.one('SELECT status, reason, set_by, submitted_at FROM availability WHERE event_id = :e AND member_id = :m', { e: Number(eventId), m: Number(memberId) });
    /** This phone's availability row in the shape of the online one. A row nobody answered (the list) is no answer. */
    const asAnswer = (av) => (av ? { status: av.status, reason: av.reason, by: av.set_by || 'list', at: av.submitted_at } : null);

    /** A decline also counts where a leader had marked the member Available; settled posts close their call. */
    async function settle() {
        let changed = false;
        for (const r of state.replies.values()) {
            if (r.status !== 'declined' || !r.at) continue;
            const post = localPost(r.id);
            if (!post || post.status !== 'Assigned' || Number(post.member_id) !== Number(r.memberId)) continue;
            const av = localAnswer(post.event_id, post.member_id);
            /* Only an "Available" from before the decline: a leader who changes it afterwards has the last word. */
            if (!av || av.set_by === 'member' || av.status !== 'Available' || window.BoardCore.ms(av.submitted_at) > window.BoardCore.ms(r.at)) continue;
            DB.run(`UPDATE availability SET status = 'Unavailable', reason = :reason, set_by = 'member', submitted_at = datetime('now', 'localtime')
                WHERE event_id = :e AND member_id = :m`, { reason: String(r.reason || 'Other').slice(0, 255), e: post.event_id, m: post.member_id });
            changed = true;
        }
        if (changed) {
            DB.persist().catch((e) => console.warn(e));
            if (typeof App.afterSave === 'function') App.afterSave();
            I().refreshAfterRemote();
        }
        for (const c of state.calls.values()) {
            const post = localPost(c.id);
            if (c.status === 'open' && post && post.status !== 'Assigned') await I().withTimeout(I().fb.db.doc('calls/' + c.id).update({ status: 'closed', at: I().serverTime() }), 15000);
        }
    }

    /** Assigned posts from today on, each with the member's word: { ...row, s, reason, reply, call }. */
    function posts() {
        if (!state.on) return [];
        const today = I().todayIso();
        return DB.all(`SELECT a.id, a.event_id, a.event_role_id, a.member_id, a.assignment_type, m.full_name, r.role_name,
                e.event_type, e.event_date, e.start_time, e.venue
            FROM assignments a JOIN events e ON e.id = a.event_id JOIN members m ON m.id = a.member_id
            JOIN event_roles er ON er.id = a.event_role_id JOIN roles r ON r.id = er.role_id
            WHERE a.status = 'Assigned' AND e.status NOT IN ('Cancelled', 'Completed') AND e.event_date >= :today AND e.event_date <= :until
            ORDER BY e.event_date, e.start_time, er.display_order, a.id`, { today, until: I().addDays(today, AHEAD_DAYS) }).map((p) => {
            const reply = state.replies.get(String(p.id));
            const st = RC.dutyState(reply, asAnswer(localAnswer(p.event_id, p.member_id)));
            return Object.assign(p, { s: st.s, reason: st.reason, reply, call: state.calls.get(String(p.id)) });
        });
    }

    /** What needs the leader: declined before the service day, today's posts nobody is looking for, and who is silent. */
    function todo() {
        const today = I().todayIso();
        const tomorrow = I().addDays(today, 1);
        const all = posts();
        const requests = App.OnlineProxy._state.requests;
        return {
            declined: all.filter((p) => p.event_date > today && p.s === 'no'),
            idle: all.filter((p) => p.event_date === today && p.s === 'no' && App.OnlineProxy.inWindow(p.event_date, p.start_time)
                && !['open', 'named', 'accepted', 'done'].includes((requests.get(String(p.id)) || {}).status)),
            silent: all.filter((p) => p.event_date > today && p.s === 'none'),
            late: nowTime() >= LIST_FROM ? all.filter((p) => p.event_date === tomorrow && p.s === 'none') : [],
        };
    }

    /** 1.21.1: who accepted their post in this service (for the board: their own word, also where a leader had marked them). */
    function accepted(eventId) {
        const out = new Set();
        for (const r of state.replies.values()) {
            if (Number(r.eventId) !== Number(eventId) || r.status !== 'accepted') continue;
            const post = localPost(r.id);
            if (post && post.status === 'Assigned' && Number(post.member_id) === Number(r.memberId)) out.add(Number(r.memberId));
        }
        return out;
    }

    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

    /** On Availability, Assignments, Attendance and Schedule. The Dashboard (1.23) uses todo(). */
    function banner() {
        const t = todo();
        const part = (list, title, kind) => (list.length ? `<div class="notice-${kind} proxy-banner" role="status">
            <p><strong>${esc(title)}</strong></p>
            <p>${list.slice(0, 6).map((p) => `${esc(nice(p.full_name))} (${esc(p.role_name)})`).join(', ')}${list.length > 6 ? ` and ${list.length - 6} more` : ''}</p>
            <a class="button-secondary" href="#/proxies/index">${kind === 'warn' ? 'Choose replacements' : 'See who'}</a></div>` : '');
        return part(t.declined.concat(t.idle), `${plural(t.declined.length + t.idle.length, 'member', 'members')} can’t serve: choose a replacement`, 'warn')
            + part(t.late, `${plural(t.late.length, 'member has', 'members have')} not answered for tomorrow`, 'info');
    }

    /** Whom to assign, best first: who offered, whom the member suggested, then the next in line (fair rotation). */
    function candidates(p) {
        const ranked = App.Suggest.rank(p.event_id, p.event_role_id, p.member_id);
        const byId = new Map(ranked.map((m) => [Number(m.id), m]));
        const out = [];
        const add = (m, why) => {
            if (!m || out.some((x) => x.id === Number(m.id))) return;
            /* Someone who offered needs no "Ask first". */
            const ask = m.reasons && m.answer !== 'Available' && why !== 'Offered to take it' ? ['Ask first'] : [];
            out.push({ id: Number(m.id), name: m.full_name, why, note: (m.reasons || []).join(' · '), lead: (m.good || [])[0] || '', warn: ask.concat(m.warnings || []) });
        };
        /* An offer is newer than the answer this phone may still have. */
        for (const w of RC.willingOf(p.call)) {
            const m = byId.get(w.id) || DB.one(`SELECT id, full_name FROM members m WHERE id = :id AND status = 'Active'
                AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.event_id = :e AND a.member_id = m.id AND a.status IN ('Assigned', 'Served'))`, { id: w.id, e: p.event_id });
            add(m, 'Offered to take it');
        }
        const suggest = p.reply && p.s === 'no' ? p.reply.suggest : '';
        if (suggest) add(App.OnlineProxy.bestMatch(suggest, ranked), `Suggested by ${nice(p.full_name)}`);
        ranked.slice(0, 3).forEach((m) => add(m, 'Next in line'));
        return out;
    }

    /* ---- the parts of a card on the Replacements page (1.26), also for online-proxy.js */

    const avatar = (id, name) => App.memberAvatar({ id: Number(id) || null, full_name: String(name || '') }, 'small');

    const chat = (id, name) => `<a class="button-icon button-ghost" href="#/chats/view?with=m${Number(id)}" aria-label="Message ${esc(nice(name))}">${App.icon('message')}</a>`;

    /** Who it is about: photo, name, a mark with what is going on, and Message. tone = ok, no or wait. */
    function whoRow(id, name, tone, text) {
        const mark = { ok: 'availability', no: 'x', wait: 'question' }[tone];
        return `<div class="rep-person" data-tone="${tone}">${avatar(id, name)}
            <span class="rep-main"><strong>${esc(nice(name))}</strong><span class="rep-state"><span class="lineup-mark">${App.icon(mark)}</span><span>${esc(text)}</span></span></span>${chat(id, name)}</div>`;
    }

    /* Lines the leader opened stay open when new answers redraw the page. */
    const opened = new Set();
    document.addEventListener('toggle', (event) => {
        const key = event.target instanceof Element ? event.target.getAttribute('data-fold') : null;
        if (key) opened[event.target.open ? 'add' : 'delete'](key);
    }, true);
    document.addEventListener('ushering-render', (event) => { if ((event.detail || {}).path !== 'proxies/index') opened.clear(); });

    /** A line that opens to the rest. */
    const fold = (key, title, html) => `<details class="rep-fold" data-fold="${esc(key)}"${opened.has(key) ? ' open' : ''}><summary><span>${esc(title)}</span>${App.icon('chevron')}</summary><div class="rep-fold-body">${html}</div></details>`;

    const pickForm = (p, c, label) => `<form method="post" data-action="replies/pick">
        <input type="hidden" name="id" value="${p.id}"><input type="hidden" name="member_id" value="${c.id}">
        <button type="submit" class="button-secondary" aria-label="Assign ${esc(nice(c.name))}" data-busy-label="…">${esc(label)}</button></form>`;

    /** One recommended name with its warning and Assign; the reasons and the other names fold away. */
    function pickList(p) {
        const list = candidates(p);
        const other = `<a class="button-ghost button-block" href="#/assignments/index?event_id=${Number(p.event_id)}&amp;replace=${p.id}">Choose someone else</a>`;
        if (!list.length) return `<p class="rep-text">Nobody is free to suggest.</p>${other}`;
        const best = list[0];
        const first = nice(best.name).split(' ')[0];
        const rest = list.slice(1);
        return `<div class="rep-best">
                <span class="rep-label">${esc(best.why)}</span>
                <div class="rep-person">${avatar(best.id, best.name)}<span class="rep-main"><strong>${esc(nice(best.name))}</strong>${best.lead ? `<span class="rep-state">${esc(best.lead)}</span>` : ''}</span></div>
                ${best.warn.length ? `<p class="rep-warn">${App.icon('alert')}<span>${esc(best.warn.join(' · '))}</span></p>` : ''}
                ${pickForm(p, best, `Assign ${first}`)}
            </div>
            ${fold('names-' + p.id, rest.length ? `Reasons and ${plural(rest.length, 'more name', 'more names')}` : 'Reasons and other names', `
                ${best.note ? `<p class="rep-note"><strong>Why ${esc(first)}:</strong> ${esc(best.note)}</p>` : ''}
                ${rest.length ? `<ul class="reply-picks">${rest.map((c) => `<li><span class="reply-pick-main"><strong>${esc(nice(c.name))}</strong><span class="reply-pick-why">${esc(c.why)}</span>${c.note ? `<span class="reply-pick-note">${esc(c.note)}</span>` : ''}</span>${pickForm(p, c, 'Assign')}</li>`).join('')}</ul>` : ''}
                ${other}`)}`;
    }

    const card = (id, title, html) => `<li class="card rep-card" id="${id}"><h3 class="rep-title">${esc(title)}</h3>${html}</li>`;

    function declinedCard(p, today) {
        const suggest = p.reply && p.reply.suggest;
        const asked = p.call && p.call.status === 'open';
        const helped = [asked ? 'Asked all members' : '', suggest ? `Suggested ${nice(suggest)}` : ''].filter(Boolean);
        const text = ['Can’t serve', p.reason, ...(helped.length || today ? helped : ['Has not looked for someone yet'])].filter(Boolean).join(' · ');
        return card('declined-' + p.id, p.role_name, `${whoRow(p.member_id, p.full_name, 'no', text)}
            ${today ? '<p class="rep-text">It is the service day, so they should find someone, but nobody was asked yet. The app asks everyone at 12:00 PM.</p>' : ''}
            ${today && nowTime() < PICK_FROM ? fold('pick-' + p.id, 'Pick someone now', pickList(p)) : pickList(p)}`);
    }

    /** For today's open requests (online-proxy.js): the leader picks from 3:00 PM, or earlier if they want to. */
    function picksFor(assignmentId) {
        const a = localPost(assignmentId);
        if (!a || a.status !== 'Assigned') return '';
        const p = { id: a.id, event_id: a.event_id, event_role_id: a.event_role_id, member_id: a.member_id, full_name: '', s: '', call: state.calls.get(String(a.id)) };
        return nowTime() >= PICK_FROM ? pickList(p) : fold('pick-' + p.id, 'Pick someone now', pickList(p));
    }

    /** Who has not answered in one service: the leader waits, or replaces. */
    function silentCard(list) {
        return card('silent-' + list[0].event_id, 'No answer yet', `
            <p class="rep-text">They get a reminder at 12:00 PM of the day before.</p>
            <ul class="rep-silent">${list.map((p) => `<li class="rep-person">${avatar(p.member_id, p.full_name)}
                <span class="rep-main"><strong>${esc(nice(p.full_name))}</strong><span class="rep-state">${esc(p.role_name)}</span></span>
                <span class="rep-actions">${chat(p.member_id, p.full_name)}<a class="button-secondary" href="#/assignments/index?event_id=${Number(p.event_id)}&amp;replace=${p.id}" aria-label="Replace ${esc(nice(p.full_name))}">Replace</a></span></li>`).join('')}</ul>`);
    }

    function recordHtml() {
        const by = new Map();
        for (const r of Array.from(state.record.values()).sort((a, b) => b.date.localeCompare(a.date))) by.set(Number(r.memberId), (by.get(Number(r.memberId)) || []).concat(r));
        if (!by.size) return '';
        const groups = Array.from(by.values()).sort((a, b) => b.length - a.length);
        return `<section class="card rep-card">${fold('record', `Did not look for a replacement · ${groups.length}`, `
            <p class="rep-note">Only leaders see this. Last 6 months: on the service day, the app had to ask for them.</p>
            ${groups.map((g) => `<details class="reply-record"><summary><strong>${esc(nice(g[0].memberName))}</strong> <span class="pill">${g.length}×</span></summary>
                <ul class="reply-picks">${g.map((r) => `<li><span class="reply-pick-main">${esc(I().fmt(r.date, 'short'))} · ${esc(r.role)}<span class="reply-pick-why">${r.noneAt ? 'Still nobody at 3:00 PM' : 'The app asked everyone at 12:00 PM'}</span></span>
                    <form method="post" data-action="replies/forget" data-confirm="Use this when it was a mistake, or they had a good reason." data-confirm-title="Remove from the record?" data-confirm-ok="Remove"><input type="hidden" name="id" value="${esc(r.id)}"><button type="submit" class="button-ghost">Remove</button></form></li>`).join('')}</ul></details>`).join('')}`)}</section>`;
    }

    /**
     * The parts of the Replacements page: cards = [{ event, date, start, venue, type, html }] in the order
     * they need the leader, and the record.
     */
    function sections() {
        const t = todo();
        const of = (p, html) => ({ event: Number(p.event_id), date: p.event_date, start: p.start_time, venue: p.venue, type: p.event_type, html });
        const silent = new Map();
        for (const p of t.silent) silent.set(p.event_id, (silent.get(p.event_id) || []).concat(p));
        return {
            cards: t.idle.map((p) => of(p, declinedCard(p, true)))
                .concat(t.declined.map((p) => of(p, declinedCard(p, false))), Array.from(silent.values()).map((g) => of(g[0], silentCard(g)))),
            record: recordHtml(),
        };
    }

    route('replies/pick', ({ post }) => {
        const a = localPost(field(post.id));
        const done = a && App.replaceAssignment({ eventId: a.event_id, assignmentId: a.id, memberId: Number(field(post.member_id)), markAvailable: true, offered: RC.willingOf(state.calls.get(String(a.id))).some((w) => w.id === Number(field(post.member_id))) });
        if (!a) setFlash('error', 'That post was already changed.');
        else if (done) settle().catch((e) => console.warn(e));
        return redirect('proxies/index');
    }, { post: true });

    route('replies/forget', async ({ post }) => {
        try {
            const id = field(post.id);
            if (!/^[0-9]{1,20}$/.test(id)) throw new Error('Not found.');
            await I().withTimeout(I().fb.db.doc('followups/' + id).delete(), 15000);
            setFlash('success', 'Removed from the record.');
        } catch (error) {
            console.warn(error);
            setFlash('error', I().plain(error));
        }
        return redirect('proxies/index');
    }, { post: true });

    /** For the leader's bell (online-board.js). */
    function feed() {
        const ms = window.BoardCore.ms;
        const items = [];
        for (const p of posts()) {
            const text = `${p.role_name} · ${p.event_type} · ${I().fmt(p.event_date, 'short')}`;
            if (p.reply && p.reply.status === 'accepted' && p.assignment_type === 'Replacement') items.push({ key: `rp:${p.id}:yes`, at: ms(p.reply.at), icon: '✓', title: `${nice(p.full_name)} accepts the post`, text, href: '#/proxies/index' });
            if (p.reply && p.reply.status === 'declined' && p.s === 'no') items.push({ key: `rp:${p.id}:no:${ms(p.reply.at)}`, at: ms(p.reply.at), icon: '❗', title: `${nice(p.full_name)} can’t take the post`, text: text + (p.reason ? ' · ' + p.reason : ''), href: '#/proxies/index' });
            for (const w of p.s === 'no' ? RC.willingOf(p.call) : []) items.push({ key: `rp:${p.id}:w${w.id}`, at: ms(p.call.willing['m' + w.id].at), icon: '🙋', title: `${nice(w.name)} can take ${nice(p.full_name)}’s place`, text, href: '#/proxies/index' });
        }
        return items;
    }

    App.OnlineReply = { core, accepted, startLeader, stopLeader, settle, banner, sections, picksFor, parts: { whoRow, avatar, fold, card, isOpen: (key) => opened.has(key) }, feed, todo, candidates, _state: state };
}());
