/*
 * The leader app on a computer (page 1: setup, sidebar and Dashboard).
 *
 * The app itself is the same code as the Android app; build.py copies it here. This file only adds
 * what a wide screen needs, so the Android app never loads it:
 *  - one tab at a time (two tabs would save over each other's copy of the schedule),
 *  - the first screen on a new computer: a sign-in for this computer (the site ships without data),
 *  - whether this computer is up to date, badges in the menu, and a message when it is not connected,
 *  - the Dashboard in two columns, with the next services as a table.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, field, route, redirect, Session, setFlash, link } = App;
    const icon = (name) => App.icon(name);
    const wide = window.matchMedia('screen and (min-width: 1025px) and (min-height: 501px)');
    const root = () => document.getElementById('app');

    /* ---------------------------------------------------- one tab only */

    const LOCK = 'ushering-leader-tab';
    const channel = 'BroadcastChannel' in window ? new BroadcastChannel(LOCK) : null;

    /** Resolves to true when this tab may open the app; the lock is held until the tab closes. */
    function takeLock(wait) {
        if (!navigator.locks) return Promise.resolve(true);
        return new Promise((resolve) => {
            const hold = (lock) => {
                if (!lock) { resolve(false); return undefined; }
                resolve(true);
                return new Promise(() => {});
            };
            const failed = () => resolve(false);
            if (wait) navigator.locks.request(LOCK, { signal: AbortSignal.timeout(8000) }, hold).catch(failed);
            else navigator.locks.request(LOCK, { ifAvailable: true }, hold).catch(failed);
        });
    }

    function otherTabPage(problem) {
        document.title = 'Open in another tab — Ushering Ministry';
        document.body.className = 'auth-page';
        root().innerHTML = `
    <main class="dt-message" id="main-content">
        <img src="assets/img/logo-heart.png" width="80" height="66" alt="">
        <h1>The app is open in another tab</h1>
        <p>Use one tab at a time, so your changes are never saved over each other.</p>
        ${problem ? `<p class="dt-problem" role="alert">${esc(problem)}</p>` : ''}
        <button type="button" class="button" data-dt-use-here>Use it here</button>
    </main>`;
        root().querySelector('[data-dt-use-here]').addEventListener('click', async (event) => {
            event.currentTarget.disabled = true;
            if (channel) channel.postMessage('release');
            if (await takeLock(true)) await App.boot();
            else otherTabPage('The other tab did not close. Close it yourself, then try again.');
        });
    }

    async function start() {
        if (sessionStorage.getItem(LOCK) === 'released') {
            sessionStorage.removeItem(LOCK);
            otherTabPage();
            return;
        }
        if (!(await takeLock(false))) {
            otherTabPage();
            return;
        }
        if (channel) {
            channel.onmessage = async (event) => {
                if (event.data !== 'release') return;
                /* Unsaved typing is never thrown away: the other tab then says to close this one. */
                if (App.isDirty && App.isDirty()) return;
                await App.persist();
                sessionStorage.setItem(LOCK, 'released');
                location.reload();
            };
        }
        await App.boot();
    }

    /* ------------------------------------------- first time on this computer */

    const hasLogin = () => !!DB.value('SELECT COUNT(*) FROM users');
    const MIN_PASSWORD = 8;

    function checkPassword(password, again, errors) {
        if (password.length < MIN_PASSWORD) errors.password = `Use at least ${MIN_PASSWORD} characters.`;
        else if (new TextEncoder().encode(password).length > 72) errors.password = 'That password is too long.';
        else if (password !== again) errors.confirm_password = 'The two passwords are not the same.';
    }

    function input(errors, name, label, value, attrs, help) {
        const fe = App.fieldErrors(errors);
        return `
                <div class="field"><label for="${name}">${label}</label>
                    <input id="${name}" name="${name}" value="${esc(value)}" ${attrs}${fe.attrs(name)}>
                    ${fe.error(name)}${help ? `<p class="form-help">${help}</p>` : ''}</div>`;
    }

    const newPassword = (errors) => `<div class="dt-two">
                ${input(errors, 'password', 'New password', '', 'type="password" autocomplete="new-password"', `At least ${MIN_PASSWORD} characters.`)}
                ${input(errors, 'confirm_password', 'Same password again', '', 'type="password" autocomplete="new-password"')}
                </div>`;

    function authPage(title, html) {
        document.title = `${title} — Ushering Ministry`;
        document.body.className = 'auth-page';
        return `
    <div class="auth-screen">
        <header class="auth-band">
            <img class="auth-heart" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <p class="auth-brand">Ushering Ministry</p>
        </header>
        <main class="auth-main" id="main-content"><h1 class="auth-title">${title}</h1>${html}</main>
    </div>`;
    }

    route('setup/index', async ({ post }) => {
        if (hasLogin()) return redirect(Session.user ? 'index' : 'auth/login');
        const values = { full_name: '', username: '' };
        const errors = {};
        if (post) {
            values.full_name = field(post.full_name);
            values.username = field(post.username);
            const password = typeof post.password === 'string' ? post.password : '';
            if (!values.full_name) errors.full_name = 'Enter your name.';
            if (!/^[A-Za-z0-9._-]{3,30}$/.test(values.username)) errors.username = 'Use 3 to 30 letters or numbers, without spaces.';
            checkPassword(password, post.confirm_password, errors);
            if (!Object.keys(errors).length) {
                const hash = await window.dcodeIO.bcrypt.hash(password, 10);
                DB.run('INSERT INTO users (username, password_hash, full_name) VALUES (:username, :hash, :full_name)', { username: values.username, hash, full_name: values.full_name });
                const user = DB.one('SELECT id, username, full_name FROM users WHERE username = :username', { username: values.username });
                Session.login(user);
                setFlash('success', 'This computer has its own sign-in now. Next, get the schedule.');
                return redirect('online/index');
            }
        }
        return authPage('Set up this computer', `
            <p>For leaders. First make a sign-in for this computer. After that you sign in to your online account, and the same schedule as on your phone comes in.</p>
            <form method="post" data-action="setup/index" class="auth-form" novalidate>
                ${input(errors, 'full_name', 'Your name', values.full_name, 'type="text" autocomplete="name"')}
                ${input(errors, 'username', 'Username', values.username, 'type="text" autocomplete="username" autocapitalize="none" spellcheck="false"')}
                ${newPassword(errors)}
                <button type="submit" class="button button-block auth-submit" data-busy-label="Saving…">Continue</button>
            </form>
            <p class="form-help">Only use your own computer: the schedule is kept in this browser, so it also opens without internet.</p>
            <a class="button-ghost button-block" href="../">I’m an usher: open the usher app</a>`);
    }, { public: true });

    /*
     * Forgot the password of this computer: the online leader account proves who it is. It is checked
     * in a separate connection, so the account this computer uses stays as it is.
     */
    async function checkOnlineLeader(email, password) {
        await App.Online.ensureFirebase();
        const main = online().fb.app;
        const app = window.firebase.initializeApp(main.options, 'leader-check-' + Date.now());
        try {
            const auth = app.auth();
            if (online().getItem('ushering-online-emulator') === '1') {
                auth.useEmulator('http://127.0.0.1:9099', { disableWarnings: true });
                app.firestore().useEmulator('127.0.0.1', 8080);
            }
            await auth.setPersistence(window.firebase.auth.Auth.Persistence.NONE);
            const { user } = await online().withTimeout(auth.signInWithEmailAndPassword(email, password), online().NET_TIMEOUT_MS);
            const db = app.firestore();
            const owner = await online().withTimeout(db.doc('config/owner').get(), online().NET_TIMEOUT_MS);
            if (owner.exists && owner.data().uid === user.uid) return;
            const admin = await online().withTimeout(db.doc('admins/' + user.uid).get(), online().NET_TIMEOUT_MS);
            if (!admin.exists) throw new Error('That online account is not a leader account.');
        } finally {
            app.delete().catch((error) => console.warn(error));
        }
    }

    route('setup/forgot', async ({ post }) => {
        if (Session.user) return redirect('account/index');
        const account = DB.one('SELECT id, username, full_name FROM users ORDER BY id LIMIT 1');
        if (!account) return redirect('setup/index');
        const errors = {};
        const email = post ? field(post.email) : '';
        let problem = '';
        if (post) {
            const text = (name) => (typeof post[name] === 'string' ? post[name] : '');
            if (!email) errors.email = 'Enter the e-mail of your online account.';
            if (!text('online_password')) errors.online_password = 'Enter the password of your online account.';
            checkPassword(text('password'), text('confirm_password'), errors);
            if (!Object.keys(errors).length) {
                try {
                    await checkOnlineLeader(email, text('online_password'));
                    const hash = await window.dcodeIO.bcrypt.hash(text('password'), 10);
                    DB.run('UPDATE users SET password_hash = :hash WHERE id = :id', { hash, id: account.id });
                    Session.login(account);
                    setFlash('success', `Password changed. Your username is ${account.username}.`);
                    return redirect('index');
                } catch (error) {
                    console.warn(error);
                    problem = online().plain(error);
                }
            }
        }
        return authPage('Forgot your password', `
            <p>Sign in once with your online leader account, then choose a new password for this computer. Your username is <strong>${esc(account.username)}</strong>.</p>
            ${problem ? `<p class="auth-error" role="alert">${icon('alert')}<span>${esc(problem)}</span></p>` : ''}
            <form method="post" data-action="setup/forgot" class="auth-form" novalidate>
                ${input(errors, 'email', 'Online account e-mail', email, 'type="email" autocomplete="email" autocapitalize="none" spellcheck="false"')}
                ${input(errors, 'online_password', 'Online account password', '', 'type="password" autocomplete="off"')}
                ${newPassword(errors)}
                <button type="submit" class="button button-block auth-submit" data-busy-label="Checking…">Change password</button>
            </form>
            <a class="button-ghost button-block" href="#/auth/login">Back to sign in</a>`);
    }, { public: true });

    /* ----------------------------------------------- is it up to date? */

    const online = () => App.Online.internals;
    const sync = () => App.Online.data;

    /** True once this computer was told to use the shared schedule. */
    function usesShared() {
        const user = online().currentUser();
        return !!user && online().getItem(online().scopeKey('data-init') + ':' + user.uid) === '1';
    }

    /** { tone, text, problem } for the top bar and the message under it. */
    function syncState() {
        const waiting = DB.sync.pendingCount();
        if (!online().onlineEnabled()) return { tone: 'wait', text: 'Not online yet', setup: true };
        if (navigator.onLine === false) return { tone: 'no', text: 'Not connected', problem: 'Not connected to the internet.', waiting };
        const s = sync();
        if (s.needsAdopt) return { tone: 'wait', text: 'Not shared yet', setup: true };
        if (s.error) return { tone: 'no', text: 'Not connected', problem: s.error, waiting };
        if (!online().currentUser() || !s.lastPull) return { tone: 'wait', text: usesShared() && !hasMembers() ? 'Getting the schedule…' : 'Checking…', filling: usesShared() && !hasMembers() };
        if (waiting) return { tone: 'wait', text: 'Sending changes…' };
        return { tone: 'ok', text: 'Up to date' };
    }
    const hasMembers = () => !!DB.value('SELECT COUNT(*) FROM members');

    function messageHtml(state) {
        const last = sync().lastPull;
        const since = last ? ` It was last checked at ${new Date(last).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '';
        const waiting = state.waiting ? `${state.waiting} change${state.waiting === 1 ? ' is' : 's are'} waiting and will be sent once you are connected.` : 'Changes you make are kept and sent once you are connected.';
        return `<div class="dt-offline" role="status">${icon('alert')}<div><strong>${esc(state.problem)}</strong><span>You are seeing the copy on this computer.${esc(since)} ${esc(waiting)}</span></div>
            <button type="button" class="button-secondary" data-dt-retry>Try again</button></div>`;
    }

    let shownMessage = '';
    function drawSync() {
        const meta = document.querySelector('.app-topbar .topbar-meta');
        if (!meta || !Session.user) return;
        const state = syncState();
        let chip = meta.querySelector('.dt-sync');
        if (!chip) {
            chip = document.createElement('a');
            chip.className = 'dt-sync';
            chip.href = '#/online/index';
            chip.title = 'Online & notifications';
            meta.prepend(chip);
        }
        if (chip.textContent !== state.text) chip.textContent = state.text;
        chip.dataset.tone = state.tone;
        const html = state.problem ? messageHtml(state) : '';
        const bar = document.querySelector('.dt-offline');
        if (html !== shownMessage || !!html !== !!bar) {
            if (bar) bar.remove();
            if (html) document.querySelector('.app-topbar').insertAdjacentHTML('afterend', html);
            shownMessage = html;
        }
    }

    document.addEventListener('click', async (event) => {
        const retry = event.target.closest('[data-dt-retry]');
        if (!retry) return;
        retry.disabled = true;
        retry.textContent = 'Trying…';
        await App.Online.pushData();
        shownMessage = '';
        drawSync();
        if (syncState().problem) App.toast('Still not connected.', { kind: 'info' });
    });

    /* ------------------------------------------------------------ menu */

    const counts = { messages: 0, readAt: 0 };

    function badge(href, n, word) {
        const item = document.querySelector(`.app-sidebar a[href="${href}"]`);
        if (!item) return;
        let mark = item.querySelector('.dt-badge');
        if (!n) { if (mark) mark.remove(); return; }
        if (!mark) {
            mark = document.createElement('span');
            mark.className = 'dt-badge';
            item.append(mark);
        }
        const html = `${n > 99 ? '99+' : n}<span class="sr-only"> ${word}</span>`;
        if (mark.innerHTML !== html) mark.innerHTML = html;
    }

    function drawBadges() {
        if (!Session.user) return;
        const bell = App.OnlineBoard._bell.count;
        const todo = App.OnlineReply.todo();
        badge('#/inbox/index', bell, 'new');
        badge('#/proxies/index', todo.idle.length + todo.declined.length, 'to replace');
        badge('#/chats/index', counts.messages, 'unread');
    }

    async function readMessages() {
        if (!online().onlineEnabled() || navigator.onLine === false || Date.now() - counts.readAt < 60000) return;
        counts.readAt = Date.now();
        try {
            counts.messages = (await App.OnlineChat.unreadChats()).length;
            drawBadges();
        } catch (error) {
            console.warn(error);
        }
    }

    /* ------------------------------------------------------- Dashboard */

    const NEXT_MAX = 5;

    function nextServices() {
        const rows = DB.all(`SELECT id FROM events WHERE status NOT IN ('Completed', 'Cancelled') AND event_date >= :today
            ORDER BY event_date ASC, start_time ASC, id ASC LIMIT ${NEXT_MAX + 1}`, { today: DB.today() })
            .slice(1).map((r) => App.eventProgress(r.id)).filter(Boolean);
        if (!rows.length) return '';
        return `
    <section class="card dt-next" aria-labelledby="dt-next-heading">
        <div class="dash-section-head"><h2 id="dt-next-heading">Next services</h2><a class="button-ghost" href="#/events/index">See all events</a></div>
        <table><thead><tr><th scope="col">Date</th><th scope="col">Service</th><th scope="col">Place</th><th scope="col">Places filled</th><th scope="col">Status</th></tr></thead>
        <tbody>${rows.map((p) => `<tr data-dt-href="${esc(link('events/view', { id: p.event.id }))}">
            <td><a href="${esc(link('events/view', { id: p.event.id }))}">${esc(App.formatDate(p.event.event_date, 'short'))} · ${esc(App.formatDate(p.event.start_time, 'time'))}</a></td>
            <td>${esc(p.event.event_type)}</td><td>${esc(p.event.venue)}</td><td>${p.required ? `${p.filled} of ${p.required}` : 'No posts yet'}</td>
            <td>${App.pill(p.stepLabel, p.stepTone)}</td></tr>`).join('')}</tbody></table>
    </section>`;
    }

    const bone = (cls) => `<span class="dt-bone ${cls || ''}"></span>`;
    const fillingHtml = () => `
    <div class="dt-filling" role="status"><span class="sr-only">Getting the schedule…</span>
        <div class="card dt-bone-first">${bone('is-short')}${bone('is-title')}</div>
        <div class="card">${bone('is-title')}<div class="dt-bone-posts">${`<div>${bone('is-short')}${bone('is-tall')}${bone('is-tall')}</div>`.repeat(4)}</div>${bone('is-tall')}</div>
        <div class="card">${bone('is-title')}${bone('is-tall')}${bone('is-tall')}</div>
    </div>`;

    const setupHtml = () => `
    <section class="card dt-empty" aria-labelledby="dt-setup-heading"><span class="dash-row-icon">${icon('cloud')}</span>
        <h2 id="dt-setup-heading">Get the schedule on this computer</h2>
        <p>Sign in to the same online account as on your phone, then choose “Use the shared schedule”.</p>
        <a class="button" href="#/online/index">Go to Online &amp; notifications</a></section>`;

    function drawDashboard() {
        const main = document.getElementById('main-content');
        if (!main) return;
        main.classList.add('dt-dash');
        const state = syncState();
        if (!hasMembers() && (state.filling || state.setup)) {
            main.classList.add('is-empty');
            main.insertAdjacentHTML('beforeend', state.setup ? setupHtml() : fillingHtml());
            return;
        }
        /* Reset codes are text messages from the phone; on a computer the online account does this (setup/forgot). */
        const recovery = main.querySelector('[data-dash-notice="recovery"]');
        if (recovery) {
            const list = recovery.closest('.dash-todo');
            recovery.closest('li').remove();
            const left = list.querySelectorAll('li').length;
            if (left) list.querySelector('.dash-section-head span').textContent = left;
            else list.remove();
        }
        const side = document.createElement('div');
        side.className = 'dt-side';
        main.querySelectorAll('.dash-todo, .dash-shortcuts').forEach((part) => side.append(part));
        main.append(side);
        main.insertAdjacentHTML('beforeend', nextServices());
        /* A person in the line-up opens Assignments of that service. */
        const card = main.querySelector('.dash-next-event');
        const event = card && /[?&]id=(\d+)/.exec(card.getAttribute('href'));
        if (event) {
            main.querySelectorAll('.lineup-person').forEach((li) => {
                const a = document.createElement('a');
                a.className = 'dt-person';
                a.href = link('assignments/index', { event_id: event[1] });
                a.append(...li.childNodes);
                li.append(a);
            });
        }
    }

    document.addEventListener('click', (event) => {
        const row = event.target.closest('tr[data-dt-href]');
        if (row && !event.target.closest('a, button') && !String(getSelection())) location.hash = row.dataset.dtHref;
    });

    /* ----------------------------------------------------- every page */

    let ready = false; /* the copy on this computer is open: set by the first page drawn */
    let filling = false;
    let choosing = false;

    document.addEventListener('ushering-render', (event) => {
        ready = true;
        const { path } = event.detail || {};
        if (path === 'auth/login') {
            if (!hasLogin()) { App.navigate('setup/index', { replace: true }); return; }
            const usher = document.querySelector('.auth-usher');
            if (usher) { usher.href = '../'; usher.textContent = 'I’m an usher: open the usher app'; }
            const forgot = document.querySelector('.auth-forgot');
            if (forgot) forgot.href = '#/setup/forgot';
        }
        if (!Session.user) return;
        shownMessage = '';
        drawSync();
        drawBadges();
        readMessages();
        filling = !!syncState().filling;
        if (path === 'index' && wide.matches) drawDashboard();
        if (path === 'online/index') {
            /* The shared schedule was just chosen: show it coming in. */
            if (choosing && usesShared()) { choosing = false; App.navigate('index', { replace: true }); return; }
            choosing = !!sync().needsAdopt;
        }
    });

    function tick() {
        if (!ready || document.hidden || !Session.user) return;
        drawSync();
        drawBadges();
        /* The "getting the schedule" picture goes away by itself, also when the shared schedule is empty. */
        const now = !!syncState().filling;
        if (filling && !now && App.currentRoute().path === 'index') App.rerender();
        filling = now;
    }
    setInterval(tick, 2000);
    window.addEventListener('online', tick);
    window.addEventListener('offline', tick);
    wide.addEventListener('change', () => { if (ready && Session.user && !(App.isDirty && App.isDirty())) App.rerender(); });

    if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('sw.js').catch((error) => console.warn(error));
    }

    window.UsheringDesktop = { start };
}());
