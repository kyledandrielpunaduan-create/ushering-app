/*
 * 1.37: the members' Home (display only): one dark card with the next duty and its answer, what else needs
 * the member, the line-up in words, the four tabs and the menu behind the initials.
 *
 * Nothing here reads or writes the online schedule by itself: pages-online.js loads what Home always loaded
 * and passes it on; the buttons are the ones of reply-core.js, online-proxy.js and online-avail.js.
 * 1.38: the Sagot page (online-avail.js) uses the same parts.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc } = App;
    const icon = (name) => App.icon(name);
    const T = (en, tl) => (App.UsherLang ? App.UsherLang.t(en, tl) : en);
    const I = () => App.Online.internals;
    const B = () => window.BoardCore;
    const usher = () => !!(App.Online && App.Online.usherMode());
    const UPDATED = 'ushering-home-updated';
    const SLOW_MS = 200;

    const day = (iso) => B().dateText({ T, today: I().todayIso() }, iso);
    const first = (name) => B().niceName(name).split(/\s+/)[0] || '';
    const myId = () => Number((I().usherInfo() || {}).memberId);

    /* ----------------------------------------------------- band and tabs */

    const badges = { answer: 0, messages: 0 };

    const badgeHtml = (key) => `<span class="uh-badge" data-uh-badge="${key}"${badges[key] ? '' : ' hidden'}>${badges[key] > 99 ? '99+' : badges[key]}</span>`;
    const tabLabel = (key, label) => {
        const n = badges[key];
        if (!n) return label;
        return key === 'answer' ? T(`${label}, ${n} to answer`, `${label}, ${n} ang sasagutin`) : T(`${label}, ${n} unread`, `${label}, ${n} hindi pa nabasa`);
    };

    /** The four tabs. From a tab other than Home the page is replaced, so Back always leads to Home. */
    function tabs(current) {
        const list = [
            ['home', 'usher/home', 'home', 'Home'],
            ['schedule', 'usher/schedule', 'calendar', 'Schedule'],
            ['answer', 'usher/answer', 'check', T('Answer', 'Sagot')],
            ['messages', 'usher/chats', 'message', T('Messages', 'Mensahe')],
        ];
        return `<nav class="bottom-tabs usher-tabs" aria-label="${T('Main sections', 'Mga pangunahing bahagi')}">${list.map(([key, path, mark, label]) => `
            <a class="tab" href="#/${path}" data-nav data-uh-tab="${key}"${current !== 'home' ? ' data-replace' : ''}${key === current ? ' aria-current="page"' : ''} aria-label="${esc(tabLabel(key, label))}" data-label="${esc(label)}">
                <span class="tab-icon">${icon(mark)}</span><span class="tab-label">${esc(label)}</span>${key in badges ? badgeHtml(key) : ''}</a>`).join('')}</nav>`;
    }

    function setBadges(next) {
        Object.assign(badges, next);
        document.querySelectorAll('[data-uh-badge]').forEach((el) => {
            const key = el.getAttribute('data-uh-badge');
            el.hidden = !badges[key];
            el.textContent = badges[key] > 99 ? '99+' : String(badges[key]);
            const tab = el.closest('.tab');
            tab.setAttribute('aria-label', tabLabel(key, tab.getAttribute('data-label')));
        });
    }

    /** The member's initials, top right: language, AI helper, notifications, refresh, leave. */
    function menuButton() {
        const name = (I().usherInfo() || {}).name;
        return `<button type="button" class="uh-me" data-uh-menu aria-haspopup="dialog" aria-label="${T('Menu', 'Menu')}">${App.Profiles.avatar(myId(), name, 'profile-dot')}</button>`;
    }

    function openMenu() {
        const info = I().usherInfo() || {};
        const sheet = App.openSheet({
            title: B().niceName(info.name) || 'Menu',
            id: 'usher-menu',
            className: 'uh-menu',
            html: `<a class="button button-block" href="#/usher/profile" data-sheet-close>${icon('user')}<span class="button-label">${T('My profile and serving', 'Profile at mga serve ko')}</span></a>
                ${App.UsherLang.switcher()}
                <a class="button-secondary button-block" href="#/usher/account" data-sheet-close>${icon('lock')}<span class="button-label">${App.MemberAccount.username() ? T('My username and password', 'Username at password ko') : T('Make a username and password', 'Gumawa ng username at password')}</span></a>
                ${App.OnlineGuide.menuEntry()}
                <p class="uh-menu-line" data-uh-safe hidden></p>
                <div data-uh-menu-more></div>
                <button type="button" class="button-secondary button-block" data-usher-refresh data-sheet-close>${icon('refresh')}<span class="button-label">${T('Refresh', 'I-refresh')}</span></button>
                <form method="post" data-action="usher/leave" data-confirm="${esc(App.MemberAccount.leaveText())}" data-confirm-title="${T('Leave the schedule?', 'Umalis sa schedule?')}" data-confirm-ok="${T('Leave', 'Umalis')}" data-confirm-cancel="${T('Cancel', 'Huwag')}">
                    <button type="submit" class="button-ghost button-block">${T('Leave (or use as leader)', 'Umalis (o gamitin bilang leader)')}</button></form>`,
        });
        /* These two may wait for the phone or the internet: the menu is already open. */
        App.MemberAccount.safeLine(sheet.querySelector('[data-uh-safe]'));
        const more = sheet.querySelector('[data-uh-menu-more]');
        const add = (promise) => Promise.resolve(promise).then((html) => { if (html && more.isConnected) more.insertAdjacentHTML('beforeend', html); }).catch((e) => console.warn(e));
        if (App.OnlineAsk) add(App.OnlineAsk.usherEntry());
        add(I().notificationRow().then((html) => html || (window.AndroidBridge ? `<p class="uh-menu-line">${icon('bell')}<span>${T('Notifications are on', 'Naka-on ang notifications')}</span></p>` : '')));
    }

    /* -------------------------------------------------------- small parts */

    const pill = (tone, text) => `<span class="uh-pill" data-tone="${tone}">${icon({ ok: 'check', no: 'x', wait: 'clock' }[tone])}<span>${text}</span></span>`;

    /** Any card inside a closed line is opened before it is shown. */
    function reveal(el) {
        for (let d = el && el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true;
        return el;
    }

    /** A line that opens to the card with its buttons; open already when it has a result to show or was linked to. */
    function line(mark, title, meta, html, opts) {
        const o = opts || {};
        const open = o.open || html.includes('usher-card-note');
        return `<details class="uh-line"${o.id ? ` id="${o.id}"` : ''}${open ? ' open' : ''}><summary class="dash-row"><span class="dash-row-icon">${icon(mark)}</span>
            <span class="dash-row-text"><span class="dash-row-title">${title}</span><span class="dash-row-meta">${meta}</span></span>${o.pill || ''}${icon('chevron')}</summary>
            <div class="uh-line-body">${html}</div></details>`;
    }

    /**
     * How a duty stands, in words: { tone, text, none }. none = still to be answered.
     * request = today's replacement request for it (proxies/), reply and answer as in reply-core.js.
     */
    function standing(d, reply, answer, request, cancelled) {
        if (cancelled) return { tone: 'no', text: T('Cancelled', 'Kanselado') };
        if (d.status === 'Served') return { tone: 'ok', text: T('Served', 'Nakapag-serve') };
        if (d.status === 'Did Not Serve') return { tone: 'no', text: T('Did not serve', 'Hindi nakapag-serve') };
        if (d.status === 'Replaced') return { tone: 'ok', text: T('Replaced', 'May pumalit na') };
        if (request && (request.status === 'accepted' || request.status === 'done')) return { tone: 'ok', text: T('Someone takes your place', 'May papalit na sa iyo') };
        if (request && (request.status === 'open' || request.status === 'named')) return { tone: 'wait', text: T('Looking for a replacement', 'Naghahanap ng kapalit') };
        const st = window.ReplyCore.dutyState(reply, answer);
        if (st.s === 'yes') return { tone: 'ok', text: T('You accepted', 'Tinanggap mo') };
        if (st.s === 'no') return { tone: 'no', text: T('You can’t serve', 'Hindi mo kaya') };
        return d.date > I().todayIso() ? { tone: 'wait', text: T('You have not answered', 'Wala ka pang sagot'), none: true } : { tone: 'wait', text: T('Your duty is today', 'Ngayon ang duty mo') };
    }

    /* ----------------------------------------------------------- the card */

    function daysLeft(iso) {
        const [a, b] = [I().todayIso(), iso].map((x) => { const [y, m, d] = x.split('-').map(Number); return Date.UTC(y, m - 1, d); });
        const n = Math.round((b - a) / 86400000);
        return n > 1 ? T(`${n} days left`, `${n} araw pa`) : '';
    }

    /** The people on the same post, each with their own word from the live board. */
    function mates(ev, board, role) {
        const people = ev && Array.isArray(ev.roster) ? ev.roster.filter((r) => String(r.role || '') === String(role || '') && Number(r.memberId) !== myId()) : [];
        if (!people.length) return `<span class="uh-mate">${T('Just you on this post', 'Ikaw lang sa post na ito')}</span>`;
        return people.map((r) => {
            const word = said(board, r.memberId);
            return `<span class="uh-mate">${App.Profiles.avatar(r.memberId, r.name, 'lineup-face uh-mate-face')}<span>${esc(B().niceName(r.name))}${word ? ` <small>· ${{ ok: T('accepted', 'tinanggap na'), no: T('can’t serve', 'hindi puwede'), wait: T('no answer yet', 'wala pang sagot') }[word]}</small>` : ''}</span></span>`;
        }).join('');
    }

    /** ok, no or wait: the person's own word on a board ('' = no board). A leader's mark is not their own word. */
    function said(board, memberId) {
        if (!board || !board.people) return '';
        const v = board.people['m' + Number(memberId)];
        const s = B().answerOf(v);
        if (s === 'Unavailable') return 'no';
        return s === 'Available' && v.by === 'member' ? 'ok' : 'wait';
    }

    /**
     * The next duty. o = { d, ev, board, st, box: html with the buttons, sent: true|false|null }.
     * sent: the answer is on the server (true) or still on this phone (false).
     */
    function hero(o) {
        const { d, st } = o;
        const time = B().timeText(d.start);
        return `<section class="uh-hero" id="uh-next" data-event="${esc(d.eventId)}" data-role="${esc(d.role)}" data-tone="${st.tone}" aria-labelledby="uh-when">
            <div class="uh-hero-top">${pill(st.tone, st.text)}</div>
            <h2 class="uh-when" id="uh-when">${esc(day(d.date))}<br>${[time, d.venue].filter(Boolean).map(esc).join(' · ')}</h2>
            <p class="uh-sub">${[d.eventType, daysLeft(d.date)].filter(Boolean).map(esc).join(' · ')}</p>
            <dl class="uh-job usher-duty-team"><dt>${T('Your post', 'Duty mo')}</dt><dd>${esc(d.role)}</dd>
                <dt>${T('With', 'Kasama mo')}</dt><dd data-uh-mates>${mates(o.ev, o.board, d.role)}</dd>${App.MyServing.slot('hero')}</dl>
            ${st.tone === 'no' ? '' : App.OnlineGuide.link(d.role)}
            ${o.sent === null || o.sent === undefined ? '' : `<p class="uh-note">${o.sent ? T('Sent to your Director.', 'Naipadala na sa Director.') : T('Not sent yet. It goes out when you are online.', 'Hindi pa naipapadala. Ipapadala ito kapag may internet ka na.')}</p>`}
            ${o.box}
        </section>`;
    }

    /** No duty: say so, and lead to the questions below. */
    const noDuty = () => `<section class="uh-card uh-state" id="uh-next"><span class="dash-row-icon">${icon('calendar')}</span>
        <h2>${T('You have no upcoming duties', 'Wala ka pang duty')}</h2>
        <p>${T('You’ll get a notification when your leader assigns you.', 'Makakatanggap ka ng notification kapag na-assign ka ng leader mo.')}</p>
        <a class="button button-block" href="#/usher/answer" data-nav>${T('Say when you can serve', 'Sabihin kung kailan ka puwede')}</a></section>`;

    const failed = (text, title) => `<section class="uh-card uh-state" id="uh-next" role="alert"><span class="dash-row-icon">${icon('alert')}</span>
        <h2>${title || T('The schedule could not be loaded', 'Hindi ma-load ang schedule')}</h2><p>${esc(I().memberWords(text))}</p>
        <button type="button" class="button button-block" data-usher-refresh>${icon('refresh')}<span class="button-label">${T('Try again', 'Subukan ulit')}</span></button></section>`;

    /* --------------------------------------------------------- last update */

    /** Remembers when the schedule last came from the server, and says it. */
    function updated(fromCache, page, old) {
        const key = page ? `${UPDATED}-${page}` : UPDATED;
        let at = 0;
        try {
            if (!fromCache) localStorage.setItem(key, String(Date.now()));
            at = Number(localStorage.getItem(key)) || 0;
        } catch (_) { /* full storage */ }
        const text = at ? clock(at) : '';
        if (!fromCache) return text ? `<p class="uh-updated">${T('Last updated:', 'Huling update:')} ${esc(text)}</p>` : '';
        return `<div class="uh-card uh-offline usher-offline" role="status"><span class="dash-row-icon">${icon('alert')}</span><p><strong>${T('You are offline', 'Offline ka ngayon')}</strong>
            <span>${old || T('This is the schedule from the last time you were online.', 'Ito ang schedule noong huli kang naka-internet.')}${text ? ` ${T('Last updated:', 'Huling update:')} ${esc(text)}.` : ''}</span></p></div>`;
    }

    /** The same line on a page from the saved copy, while the new schedule is on its way. */
    function updating() {
        let at = 0;
        try { at = Number(localStorage.getItem(UPDATED)) || 0; } catch (_) { /* full storage */ }
        return `<p class="uh-updated" role="status">${at ? `${T('Last updated:', 'Huling update:')} ${esc(clock(at))} · ` : ''}${T('updating…', 'ina-update…')}</p>`;
    }

    /** "9:05 AM" today, else "Wed, Dec 23, 9:05 AM". */
    function clock(at) {
        const d = new Date(at);
        const p = (n) => String(n).padStart(2, '0');
        const iso = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
        const time = B().timeText(`${p(d.getHours())}:${p(d.getMinutes())}`);
        return iso === I().todayIso() ? time : `${day(iso)}, ${time}`;
    }

    /* ------------------------------------------------- announcement, line-up */

    /** The newest (or pinned) announcement of the last 14 days, as one row. */
    function newsRow(list) {
        const n = B().sortNews(list).find((x) => x.pinned || Date.now() - B().ms(x.at) < 14 * 86400000);
        if (!n) return '';
        return `<section class="uh-card" aria-label="${T('Announcement', 'Anunsyo')}"><a class="dash-row" href="#/usher/news"><span class="dash-row-icon">${icon('megaphone')}</span>
            <span class="dash-row-text"><span class="dash-row-title">${esc(n.title)}</span><span class="dash-row-meta uh-clip">${esc(String(n.body || '').trim() || T('Announcement', 'Anunsyo'))}</span></span>${icon('chevron')}</a></section>`;
    }

    /** The whole line-up of the next service; the names of who can serve fold away. Redrawn live (online-board.js). */
    function lineup(c, ev, board) {
        const title = `<div class="dash-section-head"><h2>${T('Full line-up', 'Buong line-up')}</h2>${ev ? `<span class="uh-aside">${esc(day(ev.date))}</span>` : ''}</div>`;
        if (!ev) return `<section class="uh-board" data-uh-board>${title}<div class="uh-card uh-pad"><p>${T('No coming service yet.', 'Wala pang darating na service.')}</p></div></section>`;
        return `<section class="uh-board" data-uh-board data-event="${esc(ev.id)}">${title}<div class="uh-card uh-pad">
            <p class="uh-aside uh-service">${[ev.type, B().timeText(ev.start), ev.venue].filter(Boolean).map(esc).join(' · ')}</p>
            ${people(c, ev, board)}
        </div></section>`;
    }

    /** Who stands where in one service, each with their own word. brief: the posts with nobody share one line. */
    function people(c, ev, board, brief) {
        const words = { ok: T('Accepted', 'Tinanggap'), no: T('Can’t serve', 'Hindi puwede'), wait: T('No answer yet', 'Wala pang sagot') };
        const person = (r) => {
            const me = Number(r.memberId) === Number(c.me);
            const tone = said(board, r.memberId);
            const face = App.Profiles.avatar(r.memberId, r.name, 'lineup-face');
            return `<li class="lineup-person${me ? ' is-me' : ''}"${tone ? ` data-tone="${tone}"` : ''}>${face}${me ? `<span class="lineup-name">${T('You', 'Ikaw')}</span>` : `<button type="button" class="lineup-name pf-open" data-person="${Number(r.memberId)}" data-name="${esc(r.name)}">${esc(B().niceName(r.name))}</button>`}${tone
                ? `<span class="lineup-word">${words[tone]}</span><span class="lineup-mark">${icon({ ok: 'check', no: 'x', wait: 'question' }[tone])}</span>` : ''}</li>`;
        };
        const all = B().posts(ev).list;
        const empty = brief ? all.filter((p) => !p.people.length && p.need > 0) : [];
        const posts = all.filter((p) => !empty.includes(p)).map((p) => {
            const open = p.need - p.people.length;
            return `<li class="lineup-post"><h3 class="lineup-role">${esc(p.role || 'Post')}</h3><ul class="lineup-people">${p.people.map(person).join('')}${open > 0
                ? `<li class="lineup-person is-open"><span class="lineup-face">${icon('plus')}</span><span class="lineup-name">${T(`${open} open`, `${open} bakante`)}</span></li>` : ''}</ul></li>`;
        }).join('');
        const g = B().groups(board, c.me);
        const names = (label, list) => (list.length ? `<h3 class="lineup-role">${label} (${list.length})</h3><p>${list.map((p) => (p.me ? `<strong>${T('You', 'Ikaw')}</strong>` : esc(p.name))).join(', ')}</p>` : '');
        const none = empty.length ? `<p class="uh-empty"><span class="lineup-face">${icon('plus')}</span><span><strong>${T('Open:', 'Bakante:')}</strong> ${empty.map((p) => `${esc(p.role || 'Post')} (${p.need})`).join(', ')}</span></p>` : '';
        return `${posts ? `<ul class="lineup">${posts}</ul>` : (none ? '' : `<p>${T('No one is assigned yet.', 'Wala pang naka-assign.')}</p>`)}${none}
            ${g.yes.length + g.no.length + g.none.length ? `<details class="uh-who"><summary><span>${T(`Can serve: ${g.yes.length} · can’t: ${g.no.length} · no answer: ${g.none.length}`, `Puwede: ${g.yes.length} · hindi: ${g.no.length} · wala pang sagot: ${g.none.length}`)}</span>${icon('chevron')}</summary>
                ${names(T('Can serve', 'Puwede'), g.yes)}${names(T('Can’t serve', 'Hindi puwede'), g.no)}${names(T('No answer yet', 'Wala pang sagot'), g.none)}</details>` : ''}`;
    }

    /** The word of the partners in the dark card follows the live board too. view(eventId) → { ev, board }. */
    function redrawMates(view) {
        const card = document.querySelector('#app .uh-hero');
        const el = card && card.querySelector('[data-uh-mates]');
        const v = el && view(Number(card.getAttribute('data-event')));
        if (!v || !v.ev) return;
        const html = mates(v.ev, v.board, card.getAttribute('data-role'));
        if (el.uhHtml !== html) { el.innerHTML = html; el.uhHtml = html; }
    }

    /* ------------------------------------------------------------- loading */

    /**
     * Shows the shape of a page while a slow phone or connection still loads it. Returns how to call it off.
     * 1.49: saved() gives the page as it was last time instead ('' = none). Its buttons are off until the new one
     * is there, so nobody answers from an old page.
     */
    function skeleton(page, path, name, text, saved) {
        const app = document.getElementById('app');
        const here = () => !app || document.querySelector(`[data-uh-page="${name}"]`) || App.currentRoute().path !== path;
        const old = saved && !here() ? saved() : '';
        if (old) {
            app.innerHTML = page(`<div class="uh-home" data-uh-loading data-saved>${old}</div>`);
            app.querySelectorAll('[data-saved] :is(button, input, select, textarea)').forEach((el) => { el.disabled = true; });
            window.scrollTo(0, 0);
            App.moveIn();
            return () => {
                const y = window.scrollY;
                if (y) document.addEventListener('ushering-render', () => requestAnimationFrame(() => { if (App.currentRoute().path === path) window.scrollTo(0, y); }), { once: true });
            };
        }
        const timer = setTimeout(() => {
            if (here()) return;
            const bar = (w, h) => `<span class="uh-bone" style="width:${w}%;height:${h}px"></span>`;
            app.innerHTML = page(`<div data-uh-loading><p class="uh-updated" role="status">${text || T('Getting your schedule…', 'Kinukuha ang schedule mo…')}</p>
                <div class="uh-card uh-bones" aria-hidden="true">${bar(45, 26)}${bar(80, 30)}${bar(60, 30)}${bar(100, 52)}</div>
                <div class="uh-card uh-bones" aria-hidden="true">${bar(70, 20)}${bar(90, 16)}</div></div>`);
            window.scrollTo(0, 0);
            App.moveIn();
        }, SLOW_MS);
        return () => clearTimeout(timer);
    }

    document.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.closest('[data-uh-menu]')) openMenu();
    });

    /* A chat that was read is no longer counted. */
    document.addEventListener('ushering-render', (event) => {
        if (usher() && (event.detail || {}).path === 'usher/chats' && !document.querySelector('#app .uh-state[role="alert"]')) setBadges({ messages: document.querySelectorAll('#app .chat-row.is-unread').length });
    });

    App.OnlineHome = { tabs, setBadges, menuButton, first, day, pill, line, reveal, standing, hero, noDuty, failed, updated, updating, newsRow, lineup, people, mates, redrawMates, skeleton };
}());
