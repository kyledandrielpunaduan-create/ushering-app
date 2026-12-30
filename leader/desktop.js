/*
 * The leader app on a computer (so far: setup, sidebar, Dashboard, Assignments, Availability, Replacements, Attendance, Schedule, Members, Events, Posts and the forms of events and members).
 *
 * The app itself is the same code as the Android app; build.py copies it here. This file only adds
 * what a wide screen needs, so the Android app never loads it:
 *  - one tab at a time (two tabs would save over each other's copy of the schedule),
 *  - the first screen on a new computer: a sign-in for this computer (the site ships without data),
 *  - whether this computer is up to date, badges in the menu, and a message when it is not connected,
 *  - the Dashboard in two columns, with the next services as a table,
 *  - Assignments as a table with a panel beside it,
 *  - Availability and Attendance as a table where several members can be marked at once,
 *  - Replacements as a list with the chosen post beside it,
 *  - Schedule as a table of all services, with who serves on each post,
 *  - Members as a table with the chosen member's page beside it,
 *  - Events as a table with the chosen event's page beside it,
 *  - Posts ("Roles" in the menu) as a table with every setting on the row and the posts to add beside it,
 *  - the forms of an event and a member in the panel beside the list.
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
        <h1>The app is open in another tab or window</h1>
        <p>It may be the installed app. Use one at a time, so your changes are never saved over each other.</p>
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

    route('setup/code', async ({ post }) => {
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
                setFlash('success', 'This computer has its own sign-in now. Next, choose Create account, then type your leader code.');
                return redirect('online/index');
            }
        }
        return authPage('Set up this computer', `
            <p>For a new leader with a code. First make a sign-in for this computer. After that you make an online account and type the code.</p>
            <form method="post" data-action="setup/code" class="auth-form" novalidate>
                ${input(errors, 'full_name', 'Your name', values.full_name, 'type="text" autocomplete="name"')}
                ${input(errors, 'username', 'Username', values.username, 'type="text" autocomplete="username" autocapitalize="none" spellcheck="false"')}
                ${newPassword(errors)}
                <button type="submit" class="button button-block auth-submit" data-busy-label="Saving…">Continue</button>
            </form>
            <p class="form-help">Only use your own computer: the schedule is kept in this browser, so it also opens without internet.</p>
            <a class="button-ghost button-block" href="#/setup/index">I already have a leader account</a>`);
    }, { public: true });

    /*
     * One sign-in: the leader's online account opens the app here, and the shared schedule comes in by itself
     * (dataReady in pages-online.js, see build.py: only on a computer that has nothing of its own).
     */
    const EMAIL_KEY = 'ushering-leader-email';
    const accountEmail = () => online().getItem(EMAIL_KEY) || '';
    const firstUser = () => DB.one('SELECT id, username, full_name, password_hash FROM users ORDER BY id LIMIT 1');

    async function connect(email, password) {
        const o = online();
        const { leader } = App.Online;
        await o.withTimeout(App.Online.ensureFirebase(), o.NET_TIMEOUT_MS);
        await o.withTimeout(o.fb.auth.signInWithEmailAndPassword(email, password), o.NET_TIMEOUT_MS);
        leader.role = null;
        await o.readRole();
        if (!o.isLeaderRole()) {
            await o.fb.auth.signOut();
            leader.role = null;
            throw new Error('That account is not a leader account. Use the e-mail shown on your phone.');
        }
        o.setItem('ushering-online-enabled', '1');
        o.setItem(EMAIL_KEY, email.toLowerCase());
    }

    /** Starts getting the schedule; the Dashboard shows it coming in. */
    function fetchSchedule() {
        App.Online.pushData().catch((error) => console.warn(error));
        return redirect('index');
    }

    async function connectPage(post, first) {
        const errors = {};
        const values = { full_name: post ? field(post.full_name) : '', email: post ? field(post.email) : accountEmail() };
        let problem = '';
        let sent = '';
        if (post) {
            const password = typeof post.password === 'string' ? post.password : '';
            const reset = post.action === 'reset';
            if (!values.email) errors.email = 'Enter the e-mail of your leader account.';
            if (!reset && !password) errors.password = 'Enter the password of your leader account.';
            if (!reset && first && !values.full_name) errors.full_name = 'Enter your name.';
            if (!Object.keys(errors).length) {
                try {
                    if (reset) {
                        const o = online();
                        await o.withTimeout(App.Online.ensureFirebase(), o.NET_TIMEOUT_MS);
                        await o.withTimeout(o.fb.auth.sendPasswordResetEmail(values.email), o.NET_TIMEOUT_MS);
                        sent = `If there is an account for ${values.email}, an e-mail to choose a new password is on its way.`;
                    } else {
                        await connect(values.email, password);
                        if (first) {
                            /* The same password also opens the app here without internet. */
                            const name = values.email.split('@')[0].replace(/[^A-Za-z0-9._-]/g, '').slice(0, 30);
                            const username = name.length < 3 ? 'leader' : name;
                            const hash = await window.dcodeIO.bcrypt.hash(password, 10);
                            DB.run('INSERT INTO users (username, password_hash, full_name) VALUES (:username, :hash, :full_name)', { username, hash, full_name: values.full_name });
                            Session.login(firstUser());
                        }
                        await App.OnePassword.adopt(Session.user, password, values.email);
                        return fetchSchedule();
                    }
                } catch (error) {
                    console.warn(error);
                    problem = online().plain(error);
                }
            }
        }
        return authPage(first ? 'Sign in' : 'One more step', `
            <p>${first ? 'For leaders.' : 'This computer has no schedule yet.'} Use the e-mail and password of your online leader account, the same one as on your phone. All members, services and assignments then come in by themselves.</p>
            ${problem ? `<p class="auth-error" role="alert">${icon('alert')}<span>${esc(problem)}</span></p>` : ''}
            ${sent ? `<p class="notice-success auth-notice" role="status">${esc(sent)}</p>` : ''}
            <form method="post" data-action="setup/${first ? 'index' : 'connect'}" class="auth-form" novalidate>
                ${first ? input(errors, 'full_name', 'Your name', values.full_name, 'type="text" autocomplete="name"') : ''}
                ${input(errors, 'email', 'E-mail', values.email, 'type="email" autocomplete="username" autocapitalize="none" spellcheck="false"', 'To see it on your phone: Online &amp; notifications, then Online account.')}
                ${input(errors, 'password', 'Password', '', 'type="password" autocomplete="current-password"')}
                <button type="submit" class="button button-block auth-submit" name="action" value="sign_in" data-busy-label="Signing in…">Sign in</button>
                <button type="submit" class="button-ghost button-block" name="action" value="reset" data-busy-label="Sending…">Forgot password</button>
            </form>
            <p class="form-help">Only use your own device: the schedule is kept in this browser, so it also opens without internet.</p>
            ${first ? `<a class="button-ghost button-block" href="#/setup/code">I have a leader code</a>
            <a class="button-ghost button-block" href="../">I’m an usher: open the usher app</a>`
        : `<a class="button-ghost button-block" href="#/online/index">Other options</a>
            <a class="button-ghost button-block" href="#/auth/logout">Sign out</a>`}`);
    }

    route('setup/index', ({ post }) => (hasLogin() ? redirect(Session.user ? 'index' : 'auth/login') : connectPage(post, true)), { public: true });
    route('setup/connect', ({ post }) => (needsAccount() ? connectPage(post, false) : redirect('index')));

    /** The sign-in page also takes the e-mail of the leader account (build.py calls this). */
    App.newPhoneHint = null; /* app 1.46: the hint on the sign-in page is for a phone */
    App.emailSignIn = async (email, password) => {
        const user = firstUser();
        if (!user) return { problem: 'Set up this computer first.' };
        const mine = App.OnePassword.emailFor(user) || accountEmail();
        if (email.toLowerCase() === mine && online().onlineEnabled()) {
            const opened = await App.OnePassword.open(user, password, mine);
            return opened.user ? opened : { problem: opened.problem || online().plain({ code: 'auth/invalid-credential' }) };
        }
        /* Not online here (any more): the password this computer knows is enough. */
        if (email.toLowerCase() === mine && await App.verifyPassword(password, user.password_hash)) return { user };
        try {
            if (online().onlineEnabled() && usesShared()) await checkOnlineLeader(email, password);
            else {
                await connect(email, password);
                if (!App.OnePassword.isOn(user.id)) await App.OnePassword.adopt(user, password, email);
            }
            App.Online.pushData().catch((error) => console.warn(error));
            return { user };
        } catch (error) {
            console.warn(error);
            return { problem: online().plain(error) };
        }
    };

    /*
     * Another leader's e-mail on the sign-in page: that account proves who it is. It is checked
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
            const owner = await online().withTimeout(db.doc('config/owner').get(), online().NET_TIMEOUT_MS)
                .catch((error) => { if (error && error.code === 'permission-denied') return { exists: false }; throw error; });
            if (owner.exists && owner.data().uid === user.uid) return;
            const admin = await online().withTimeout(db.doc('admins/' + user.uid).get(), online().NET_TIMEOUT_MS);
            if (!admin.exists) throw new Error('That online account is not a leader account.');
        } finally {
            app.delete().catch((error) => console.warn(error));
        }
    }

    /*
     * Forgot the password: it is the one of the online account (1.36), so a new one is chosen through an e-mailed
     * link. The new password then opens the app here with the username or the e-mail.
     */
    route('setup/forgot', async ({ post }) => {
        if (Session.user) return redirect('account/index');
        const account = firstUser();
        if (!account) return redirect('setup/index');
        const errors = {};
        const email = post ? field(post.email) : App.OnePassword.emailFor(account) || accountEmail();
        let problem = '';
        let sent = '';
        if (post) {
            if (!email) errors.email = 'Enter the e-mail of your online account.';
            else {
                try {
                    sent = await App.OnePassword.sendLink(email);
                } catch (error) {
                    console.warn(error);
                    problem = online().plain(error);
                }
            }
        }
        return authPage('Forgot your password', `
            ${canShow(account.id) ? `<div class="dt-show">${showHtml(account.id)}<p class="form-help">Windows asks for your PIN, fingerprint or face first.</p></div><h2 class="auth-or">Or choose a new password</h2>` : ''}
            <p>Sign in with the password of your online leader account, the same one as on your phone. Your username here is <strong>${esc(account.username)}</strong>. If you forgot that password, choose a new one through an e-mail.</p>
            ${problem ? `<p class="auth-error" role="alert">${icon('alert')}<span>${esc(problem)}</span></p>` : ''}
            ${sent ? `<p class="notice-success auth-notice" role="status">${esc(sent)}</p>` : ''}
            <form method="post" data-action="setup/forgot" class="auth-form" novalidate>
                ${input(errors, 'email', 'Online account e-mail', email, 'type="email" autocomplete="email" autocapitalize="none" spellcheck="false"')}
                <button type="submit" class="button button-block auth-submit" data-busy-label="Sending…">E-mail me a link</button>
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
        if (navigator.onLine === false) return { tone: 'no', text: 'Not connected', problem: 'Not connected to the internet.', waiting, filling: isEmpty() && !sync().lastPull };
        const s = sync();
        if (s.needsAdopt) return { tone: 'wait', text: 'Not shared yet', setup: true };
        if (s.error) return { tone: 'no', text: 'Not connected', problem: s.error, waiting, filling: isEmpty() && !s.lastPull };
        if (online().fb.app && !online().currentUser()) return { tone: 'no', text: 'Sign in again', setup: true };
        if (['other', 'unclaimed'].includes(App.Online.leader.role)) return { tone: 'no', text: 'Not a leader account', setup: true };
        if (s.waitingOwner) return { tone: 'wait', text: 'Not shared yet', setup: true, unshared: true };
        if (!online().currentUser() || !s.lastPull) return { tone: 'wait', text: isEmpty() ? 'Getting the schedule…' : 'Checking…', filling: isEmpty() };
        if (waiting) return { tone: 'wait', text: 'Sending changes…' };
        return { tone: 'ok', text: 'Up to date' };
    }
    const hasMembers = () => !!DB.value('SELECT COUNT(*) FROM members');
    const isEmpty = () => !hasMembers() && !DB.value('SELECT COUNT(*) FROM events');

    /** Signed in here, but this computer has nothing and no online account to get it from. */
    function needsAccount() {
        const state = syncState();
        return isEmpty() && !!state.setup && !state.unshared && !sync().needsAdopt;
    }
    /** Signed in on the Online page of an empty computer: go and show the schedule coming in. */
    let cameEmpty = false;
    function arriving(path) {
        if (path !== 'online/index' || !usesShared()) {
            cameEmpty = path === 'online/index' && isEmpty();
            return false;
        }
        if (!cameEmpty) return false;
        cameEmpty = false;
        App.navigate('index', { replace: true });
        return true;
    }
    const OWN_PAGES = ['setup/connect', 'setup/code', 'online/index', 'backup/index', 'account/index', 'auth/logout'];
    /** An empty list here says "No members yet"; the sign-in that brings them in is shown instead. */
    function askAccount(path) {
        if (OWN_PAGES.includes(path) || !needsAccount()) return false;
        App.navigate('setup/connect', { replace: true });
        return true;
    }

    function messageHtml(state) {
        const last = App.Online.seenText();
        const since = last ? ` Last updated: ${last}.` : '';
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
        drawFreshAlerts();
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
            <td><a href="${esc(link('events/view', { id: p.event.id }))}"><span>${esc(App.formatDate(p.event.event_date, 'short'))} ·</span> <span>${esc(App.formatDate(p.event.start_time, 'time'))}</span></a></td>
            <td>${esc(p.event.event_type)}</td><td><span class="dt-clip" title="${esc(p.event.venue)}">${esc(p.event.venue)}</span></td><td>${p.required ? `${p.filled} of ${p.required}` : 'No posts yet'}</td>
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
        <h2 id="dt-setup-heading">${sync().waitingOwner ? 'The schedule is not online yet' : 'Get the schedule on this computer'}</h2>
        <p>${sync().waitingOwner ? 'On your phone, open Online &amp; notifications with this same account. The schedule then comes in here by itself.' : 'Choose “Use the shared schedule” to bring it in.'}</p>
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

    /* ----------------------------------------------------- Assignments */

    /*
     * The app draws its own page first (posts, people, their answers and the ⋮ actions). Here its rows
     * become a table, and its sheets open in the panel beside it, so every rule and save stays the app's.
     */
    const narrow = window.matchMedia('(max-width: 1339px)'); /* the panel then lies over the table */
    const board = { event: 0, rows: [], q: '', show: 'all', sort: '', down: false, open: null, asked: null, posted: false, greeted: 0, panel: null };
    const SERVICES_MAX = 8;
    const byId = (id) => board.rows.find((x) => x.id === id);
    const onBoard = () => !!document.querySelector('.dt-assign');

    /** What the app's own page says, one entry per person and per open place. */
    function readBoard(main) {
        const facts = new Map(DB.all(`SELECT a.id, a.member_id, a.status, m.phone,
                (SELECT MAX(e.event_date) FROM service_records sr INNER JOIN events e ON e.id = sr.event_id WHERE sr.member_id = a.member_id) AS last_served,
                (SELECT COUNT(*) FROM service_records sr WHERE sr.member_id = a.member_id) AS times
            FROM assignments a INNER JOIN members m ON m.id = a.member_id WHERE a.event_id = :id`, { id: board.event }).map((x) => [Number(x.id), x]));
        const rows = [];
        main.querySelectorAll('.ops-post').forEach((section) => {
            const postId = Number(section.id.replace('post-', ''));
            const post = section.querySelector('.ops-post-name').textContent;
            const group = section.querySelector('.ops-post-meta');
            const base = { postId, post, group: group ? group.textContent : '' };
            section.querySelectorAll('.ops-person').forEach((el) => {
                const id = Number(el.querySelector('[data-ops-person]').dataset.opsPerson);
                const fact = facts.get(id) || {};
                const state = el.querySelector('.ops-person-state');
                const link = el.parentElement.querySelector('.ops-person-replace a');
                rows.push(Object.assign({
                    key: 'p' + id, id, name: el.querySelector('.list-row-title').textContent, face: el.querySelector('.list-row-lead').innerHTML,
                    tone: el.dataset.tone || '', state: state ? state.innerHTML : '', answer: state ? state.textContent.trim() : '',
                    member: Number(fact.member_id), phone: String(fact.phone || '').replace(/[^\d+]/g, ''), assigned: fact.status === 'Assigned',
                    served: fact.last_served || '', times: Number(fact.times) || 0,
                    /* Someone is already being looked for today: the app's link to that request. */
                    request: link && link.textContent !== 'Choose replacement' ? link.outerHTML : '',
                }, base));
            });
            const add = section.querySelector('.ops-add .ops-person-state');
            const open = add ? parseInt(add.textContent, 10) || 0 : 0;
            for (let i = 0; i < open; i++) rows.push(Object.assign({ key: `o${postId}-${i}`, open: true, name: '', answer: '', tone: '', served: '', times: 0 }, base));
        });
        rows.forEach((x, i) => { x.order = i; });
        return rows;
    }

    const FILTERS = {
        all: ['All', () => true],
        action: ['Needs action', (x) => x.open || x.tone === 'no' || x.tone === 'wait'],
        open: ['Open', (x) => x.open],
    };
    const COLUMNS = [['post', 'Post'], ['name', 'Usher'], ['answer', 'Answer'], ['served', 'Last served']];

    function shownRows() {
        const words = board.q.toLowerCase().split(/\s+/).filter(Boolean);
        const rows = board.rows.filter((x) => FILTERS[board.show][1](x) && words.every((w) => `${x.post} ${x.open ? 'open place' : x.name}`.toLowerCase().includes(w)));
        if (!board.sort) return rows;
        const key = board.sort;
        /* Open places stay last, whichever way a column is sorted. */
        return rows.sort((a, b) => (key === 'post' ? 0 : Number(!!a.open) - Number(!!b.open))
            || String(a[key]).localeCompare(String(b[key]), undefined, { numeric: true, sensitivity: 'base' }) * (board.down ? -1 : 1) || a.order - b.order);
    }

    function rowHtml(x) {
        const post = `<th scope="row"><span class="dt-clip" title="${esc(x.post)}">${esc(x.post)}</span>${x.group ? `<small>${esc(x.group)}</small>` : ''}</th>`;
        if (x.open) {
            return `<tr data-key="${x.key}" class="is-open">${post}
            <td><span class="dt-usher"><span class="dt-plus">${icon('plus')}</span>Open place</span></td><td></td><td class="dt-served"></td>
            <td class="dt-act"><button type="button" class="button-secondary" data-dt-main data-ops-add="${x.postId}">Add someone<span class="sr-only"> to ${esc(x.post)}</span></button></td></tr>`;
        }
        const replace = x.request || (x.assigned && x.tone === 'no' ? `<button type="button" class="button-secondary" data-ops-replace="${x.id}">Replace<span class="sr-only"> ${esc(x.name)}</span></button>` : '');
        return `<tr data-key="${x.key}"${x.tone ? ` data-tone="${x.tone}"` : ''}>${post}
            <td><button type="button" class="dt-usher" data-dt-main data-ops-person="${x.id}">${x.face}<span class="dt-clip" title="${esc(x.name)}">${esc(x.name)}</span></button></td>
            <td><span class="dt-answer" title="${esc(x.answer)}">${x.state}</span></td>
            <td class="dt-served">${x.served ? `${esc(App.formatDate(x.served, 'short'))} · ${x.times}×` : 'Not yet'}</td>
            <td class="dt-act">${replace}<a class="button-icon button-ghost dt-quiet" href="#/chats/view?with=m${x.member}" aria-label="Message ${esc(x.name)}" title="Message">${icon('message')}</a><button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td></tr>`;
    }

    function drawRows() {
        const table = document.querySelector('.dt-assign table');
        if (!table) return;
        const rows = shownRows();
        table.tHead.innerHTML = `<tr>${sortHead(COLUMNS, board.sort || 'post', board.down)}<th scope="col"><span class="sr-only">Actions</span></th></tr>`;
        table.tBodies[0].innerHTML = rows.map(rowHtml).join('')
            || '<tr class="dt-none"><td colspan="5"><p>No one matches this search.</p><button type="button" class="button-secondary" data-dt-clear>Show everyone</button></td></tr>';
        document.querySelectorAll('[data-dt-show]').forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.dtShow === board.show)));
        const said = document.querySelector('.dt-count');
        if (said) said.textContent = `${rows.length} of ${board.rows.length} shown`;
        markRow();
    }

    /** The row that the panel is about. */
    function markRow() {
        const o = board.open;
        const key = !o ? '' : (o.kind === 'add' ? (board.rows.find((x) => x.open && x.postId === o.id && (!o.key || x.key === o.key)) || {}).key : 'p' + o.id);
        document.querySelectorAll('.dt-assign tbody tr').forEach((tr) => tr.classList.toggle('is-picked', tr.dataset.key === key));
    }

    /** The other coming services, on very wide screens. */
    function servicesHtml(path, event) {
        const rows = DB.all(`SELECT id FROM events WHERE status <> 'Cancelled' AND event_date >= :today ORDER BY event_date, start_time, id LIMIT ${SERVICES_MAX}`, { today: DB.today() });
        if (!rows.some((x) => Number(x.id) === event)) rows.unshift({ id: event });
        return `<nav class="card dt-services" aria-labelledby="dt-services-heading"><h2 id="dt-services-heading">Services</h2>
            <ul>${rows.map((x) => App.eventProgress(x.id)).filter(Boolean).map((p) => `<li><a href="${esc(link(path, { event_id: p.event.id }))}" data-replace${Number(p.event.id) === event ? ' aria-current="true"' : ''}>
                <strong>${esc(App.formatDate(p.event.event_date, 'short'))} · ${esc(App.formatDate(p.event.start_time, 'time'))}</strong><span>${esc([p.event.event_type, p.event.venue].filter(Boolean).join(' · '))}</span>${App.pill(p.stepLabel, p.stepTone)}</a></li>`).join('')}</ul>
            <button type="button" class="button-ghost" data-event-switch="${path}" data-event-id="${event}" aria-haspopup="dialog">Other services</button></nav>`;
    }

    const boardFillingHtml = () => `<div class="card dt-filling dt-board-filling" role="status"><span class="sr-only">Getting the schedule…</span>${bone('is-title')}${bone('is-tall').repeat(7)}</div>`;

    /** Before the schedule is on this computer: how to get it, or that it is coming. */
    function notHereYet(main) {
        const state = syncState();
        if (hasMembers() || !(state.filling || state.setup)) return false;
        main.classList.add('dt-dash', 'is-empty');
        main.insertAdjacentHTML('beforeend', state.setup ? setupHtml() : boardFillingHtml());
        return true;
    }

    /** The page's ⋮ menu stands beside the main button. */
    function moveMenu(end) {
        const more = document.querySelector('.topbar-more');
        if (!more) return;
        const box = document.createElement('div');
        box.className = 'dt-more';
        box.append(more, document.getElementById('overflow-menu'));
        end.append(box);
    }

    const sortHead = (columns, sort, down) => columns.map(([key, label]) => {
        const on = sort === key;
        return `<th scope="col" class="dt-${key}" aria-sort="${on ? (down ? 'descending' : 'ascending') : 'none'}"><button type="button" data-dt-sort="${key}">${label}<span aria-hidden="true">${on ? (down ? '↓' : '↑') : '↕'}</span></button></th>`;
    }).join('');

    function drawAssignments() {
        const main = document.getElementById('main-content');
        if (!main || notHereYet(main)) return;
        main.classList.add('dt-page');
        const bar = main.querySelector('.event-bar[data-event-bar]');
        const event = bar ? Number(bar.dataset.eventBar) : 0;
        if (event !== board.event) Object.assign(board, { event, q: '', show: 'all', sort: '', down: false, open: null });
        if (!main.querySelector('.ops-posts')) return; /* no service, no posts yet, or cancelled: the app says what to do */

        board.rows = readBoard(main);
        const filled = board.rows.filter((x) => !x.open).length;
        const open = board.rows.length - filled;
        const suggest = main.querySelector('[data-ops-suggest]');
        const help = main.querySelector('.ops-summary-help');
        const collect = main.querySelector('.ops-summary-actions a');

        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-assign';
        wrap.innerHTML = `
    <div class="dt-tools"><div class="dt-progress"><strong>${open ? `${filled} of ${board.rows.length} places filled` : `All ${filled} places are filled`}</strong>
        <span class="ops-progress" aria-hidden="true">${'<i class="is-filled"></i>'.repeat(filled)}${'<i></i>'.repeat(open)}</span></div><div class="dt-tools-end"></div></div>
    ${collect ? `<p class="notice-info dt-help">${esc(help.textContent)}</p>` : ''}
    <div class="dt-columns">${servicesHtml('assignments/index', board.event)}
        <section class="card dt-table" aria-label="Posts and ushers">
            <div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search name or post</span><input type="search" placeholder="Search name or post" autocomplete="off" value="${esc(board.q)}"></label>
                <div class="dt-chips" role="group" aria-label="Show">${Object.entries(FILTERS).map(([key, [label, test]]) => `<button type="button" data-dt-show="${key}">${label} ${board.rows.filter(test).length}</button>`).join('')}</div>
                <span class="sr-only dt-count" role="status"></span></div>
            <table aria-label="Posts and ushers"><thead></thead><tbody></tbody></table>
            <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> open <kbd>Esc</kbd> close <span>Right-click a row for more</span></p>
        </section>
        <aside class="card dt-panel" aria-label="Details" tabindex="-1"></aside>
    </div>`;
        wrap.querySelector('.dt-tools').prepend(bar);
        const end = wrap.querySelector('.dt-tools-end');
        if (suggest) end.append(suggest);
        else if (collect) end.append(collect);
        moveMenu(end);
        main.querySelectorAll('.ops-summary, .ops-posts').forEach((el) => el.remove());
        main.querySelector('.page-header').after(wrap);
        drawRows();
        restorePanel();
    }

    /* ---- the panel */

    const PANELS = { 'ops-person-sheet': 'person', 'ops-replace-sheet': 'replace', 'ops-add-sheet': 'add', 'ops-suggest-sheet': 'suggest' };
    const openSheet = App.openSheet;
    App.openSheet = (o) => {
        const kind = o && PANELS[o.id];
        if (!kind || !wide.matches || App.currentRoute().path !== 'assignments/index') return openSheet(o);
        board.open = { kind, id: board.asked ? board.asked.id : 0, key: board.asked ? board.asked.key : '', title: o.title, html: o.html };
        const panel = drawPanel();
        if (panel && board.asked && board.asked.move) {
            const first = board.asked.move === 'keys' && Array.from(panel.querySelectorAll('.dt-panel-body :is(button, a, input:not([type="hidden"]))')).find((el) => el.offsetParent);
            (first || panel).focus({ preventScroll: true });
        }
        board.asked = null;
        return panel;
    };

    /* What was asked for, before the app opens it (the app listens after this). */
    document.addEventListener('click', (event) => {
        const el = event.target.closest('[data-ops-person], [data-ops-replace], [data-ops-add], [data-ops-suggest]');
        if (!el || !onBoard()) return;
        board.posted = false;
        const tr = el.closest('tr');
        /* With the keyboard, go on in the panel; the button that was clicked in the panel or a menu is gone. */
        const move = !event.isTrusted ? '' : event.detail === 0 ? 'keys' : el.closest('.dt-panel, .dt-menu') ? 'panel' : '';
        board.asked = { id: Number(el.dataset.opsPerson || el.dataset.opsReplace || el.dataset.opsAdd || el.dataset.opsSuggest), key: tr ? tr.dataset.key : '', move };
    }, true);

    /** Opens one of the app's sheets, here in the panel. */
    function ask(kind, id) {
        const button = document.createElement('button');
        button.hidden = true;
        button.setAttribute('data-ops-' + kind, id);
        document.querySelector('.dt-assign').append(button);
        button.click();
        button.remove();
    }

    function offersHtml(id) {
        const t = App.OnlineReply.todo();
        const p = t.declined.concat(t.idle, t.silent).find((x) => Number(x.id) === id);
        const offers = p ? App.OnlineReply.candidates(p).filter((c) => c.why !== 'Next in line') : [];
        return { ids: offers.map((c) => c.id), html: offers.map((c) => {
            const name = window.BoardCore.niceName(c.name);
            return `<div class="dt-offer"><p>${esc(c.why)}</p><div class="dt-offer-who">${App.memberAvatar({ id: c.id, full_name: c.name }, 'small')}<span><strong>${esc(name)}</strong><small>${esc(c.lead)}</small></span></div>
                ${c.warn.length ? `<p class="dt-offer-warn">${icon('alert')}<span>${esc(c.warn.join(' · '))}</span></p>` : ''}
                <form method="post" data-action="assignments/take_offer"><input type="hidden" name="id" value="${id}"><input type="hidden" name="member_id" value="${c.id}">
                <button type="submit" class="button button-block" data-busy-label="Assigning…">Assign ${esc(name.split(' ')[0])}</button></form></div>`;
        }).join('') };
    }

    /** Same as Assign on the Replacements page, but it stays on this one. */
    route('assignments/take_offer', ({ post }) => {
        const a = post && DB.one('SELECT id, event_id, status FROM assignments WHERE id = :id', { id: Number(post.id) });
        if (!a) {
            setFlash('error', 'That post was already changed.');
            return redirect('assignments/index');
        }
        const t = App.OnlineReply.todo();
        const p = t.declined.concat(t.idle, t.silent).find((x) => Number(x.id) === Number(a.id));
        const member = Number(post.member_id);
        const offered = !!p && window.ReplyCore.willingOf(p.call).some((w) => w.id === member);
        if (App.replaceAssignment({ eventId: a.event_id, assignmentId: a.id, memberId: member, markAvailable: true, offered })) App.OnlineReply.settle().catch((error) => console.warn(error));
        return redirect('assignments/index?event_id=' + a.event_id);
    }, { post: true });

    function drawPanel() {
        const panel = document.querySelector('.dt-panel');
        if (!panel) return null; /* a link opened it before the page was ready: restorePanel draws it */
        const o = board.open;
        panel.classList.toggle('is-on', !!o);
        markRow();
        if (!o) {
            panel.innerHTML = `<div class="dt-hint">${icon('user')}<p>Choose a person to replace, message or remove them, or an open place to add someone.</p></div>`;
            return panel;
        }
        const x = o.kind === 'person' || o.kind === 'replace' ? byId(o.id) : null;
        const offers = o.kind === 'replace' ? offersHtml(o.id) : null;
        const heading = esc(x ? (o.kind === 'replace' ? 'Replace ' : '') + x.name : o.title);
        panel.innerHTML = `<header><div><h2>${heading}</h2>${x ? `<p>${esc([x.post, x.answer].filter(Boolean).join(' · '))}</p>` : ''}</div>
            <button type="button" class="button-icon button-ghost" data-dt-close aria-label="Close" title="Close (Esc)">${icon('x')}</button></header>
            <div class="dt-panel-body ops-sheet" tabindex="0" role="region" aria-label="${heading}">${offers ? offers.html : ''}${o.html}</div>
            ${x && x.member ? `<footer><a class="button-ghost" href="#/chats/view?with=m${x.member}">${icon('message')}<span>Message</span></a>${x.phone.length > 2 ? `<a class="button-ghost" href="tel:${esc(x.phone)}" title="${esc(x.phone)}">${icon('phone')}<span>Call</span></a>` : ''}${o.kind === 'replace' ? `<button type="button" class="button-ghost dt-danger" data-dt-remove="${x.id}">Remove</button>` : ''}</footer>` : ''}`;
        const body = panel.querySelector('.dt-panel-body');
        body.scrollTop = 0;
        /* Who offered is on top already. */
        if (offers) offers.ids.forEach((id) => body.querySelectorAll(`.ops-pick input[name="new_member_id"][value="${id}"]`).forEach((el) => el.closest('li').remove()));
        body.querySelectorAll('.ops-pick-group').forEach((el) => { if (!el.querySelector('li')) el.remove(); });
        body.querySelectorAll('.list-row-title').forEach((el) => { if (o.kind !== 'suggest' || el.closest('label')) el.textContent = window.BoardCore.niceName(el.textContent); });
        body.querySelectorAll('button.ops-pick-row').forEach((el) => {
            const old = el.querySelector('.list-row-trail');
            if (old) old.remove();
            el.insertAdjacentHTML('beforeend', '<span class="dt-assign-word">Assign</span>');
        });
        board.panel = panel;
        return panel;
    }

    function closePanel() {
        const o = board.open;
        if (!o) return false;
        const tr = document.querySelector('.dt-assign tr.is-picked');
        board.open = null;
        drawPanel();
        const back = tr && tr.querySelector('[data-dt-main]');
        if (back) back.focus({ preventScroll: true });
        return true;
    }

    /** After the page is drawn again (a save, or a change from another phone), the panel stays with its person. */
    let lastFocus = '';
    document.addEventListener('focusin', (event) => {
        const tr = event.target.closest('.dt-assign tbody tr');
        lastFocus = tr ? tr.dataset.key : (event.target.closest('.dt-search') ? 'search' : (event.target.id === 'main-content' ? lastFocus : ''));
    });

    function restorePanel() {
        const panel = document.querySelector('.dt-panel');
        const o = board.open;
        const posted = board.posted;
        /* Ticked or typed in: that must not be lost to a change from another phone. */
        const old = board.panel;
        const typed = old && old.querySelector('input[type="search"]');
        const keep = o && old && !old.isConnected && !posted && (o.kind === 'suggest' || (typed && typed.value));
        board.posted = false;
        const still = o && !posted && (o.kind === 'suggest' ? board.rows.some((x) => x.open) : o.kind === 'add' ? board.rows.some((x) => x.open && x.postId === o.id) : !!byId(o.id));
        if (!still) {
            board.open = null;
            drawPanel();
        } else if (keep) {
            panel.replaceWith(old);
            markRow();
        } else {
            const key = o.key;
            board.open = null;
            ask(o.kind, o.id);
            if (board.open) { board.open.key = key; markRow(); }
        }
        if (lastFocus && (document.activeElement === document.body || document.activeElement.id === 'main-content')) {
            const el = document.querySelector(lastFocus === 'search' ? '.dt-search input' : `.dt-assign tr[data-key="${lastFocus}"] [data-dt-main]`);
            if (el) el.focus({ preventScroll: true });
        }
        /* The first look at a service starts with whoever can't serve. */
        if (board.greeted !== board.event) {
            board.greeted = board.event;
            const first = board.rows.find((x) => x.assigned && x.tone === 'no' && !x.request);
            if (first && !board.open && !narrow.matches) ask('replace', first.id);
        }
    }

    document.addEventListener('submit', (event) => {
        if (event.target.closest('.dt-panel, .dt-remove-form')) board.posted = true;
    }, true);

    /* ---- the menu of a row (⋮, right-click, Shift+F10) */

    function closeMenu() {
        const menu = document.querySelector('.dt-menu');
        if (!menu) return false;
        const from = menu.contains(document.activeElement) && document.querySelector(`.dt-board [data-key="${menu.dataset.key}"] [data-dt-main]`);
        menu.remove();
        if (from) from.focus({ preventScroll: true });
        return true;
    }

    const menuButton = (attrs, mark, label, cls) => `<button type="button" role="menuitem" class="overflow-item${cls || ''}" ${attrs}>${icon(mark)}<span>${label}</span></button>`;
    const menuLink = (href, mark, label) => `<a role="menuitem" class="overflow-item" href="${esc(href)}">${icon(mark)}<span>${label}</span></a>`;
    const contactItems = (x) => menuLink('#/chats/view?with=m' + x.member, 'message', 'Message') + (x.phone.length > 2 ? menuLink('tel:' + x.phone, 'phone', 'Call') : '')
        + menuLink('#/members/view?id=' + x.member, 'user', 'Open profile');

    const assignItems = (x) => (x.open ? menuButton(`data-ops-add="${x.postId}"`, 'plus', 'Add someone')
        : (x.assigned ? menuButton(`data-ops-replace="${x.id}"`, 'swap', 'Replace') : '') + contactItems(x) + (x.assigned ? menuButton(`data-dt-remove="${x.id}"`, 'x', 'Remove', ' is-danger') : ''));

    function openMenu(x, items, left, top) {
        closeMenu();
        const menu = document.createElement('div');
        menu.className = 'overflow-menu dt-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', x.open ? x.post : x.name);
        menu.dataset.key = x.key;
        menu.innerHTML = items;
        document.querySelector('.dt-board').append(menu);
        const size = menu.getBoundingClientRect();
        menu.style.left = Math.max(8, Math.min(left, innerWidth - size.width - 8)) + 'px';
        menu.style.top = Math.max(8, Math.min(top, innerHeight - size.height - 8)) + 'px';
        menu.querySelector('.overflow-item').focus({ preventScroll: true });
    }

    function removePerson(id) {
        const x = byId(id);
        if (!x) return;
        document.querySelectorAll('.dt-remove-form').forEach((el) => el.remove());
        const form = document.createElement('form');
        form.className = 'dt-remove-form';
        form.method = 'post';
        form.hidden = true;
        Object.assign(form.dataset, { action: 'assignments/remove', confirm: `Remove ${x.name} from ${x.post}? You can undo this right after.`, confirmTitle: 'Remove from post?', confirmOk: 'Remove', confirmDanger: '' });
        form.innerHTML = `<input type="hidden" name="event_id" value="${board.event}"><input type="hidden" name="assignment_id" value="${id}"><button type="submit">Remove</button>`;
        document.querySelector('.dt-assign').append(form);
        form.requestSubmit(form.querySelector('button'));
    }

    /** The list on this page: its rows, the menu of a row, what ↑ ↓ and Esc do. */
    function listNow() {
        if (onBoard()) return { rows: board.rows, items: assignItems, stop: closePanel };
        if (onPeople()) return { rows: people.rows, items: people.kind.items, move: movePeople, stop: stopPeople };
        if (onPlan()) return { rows: plan.rows, items: planItems, move: movePlan, stop: () => false };
        if (onCrew()) return { rows: crew.rows, items: crewItems, move: moveCrew, stop: stopCrew };
        if (onDates()) return { rows: dates.rows, items: dateItems, move: moveDates, stop: stopDates };
        if (onReports()) return { rows: [], items: () => '', move: moveReports, stop: () => false };
        if (onHelper()) return { rows: [], items: () => '', move: moveHelper, stop: () => false };
        if (onAlerts()) return { rows: [], items: () => '', move: moveAlerts, stop: () => false };
        if (onNotices()) return { rows: notices.rows, items: noticeItems, move: moveNotices, stop: () => false };
        if (onTalks()) return { rows: talkRows(), items: talkItems, move: moveTalks, stop: stopTalks };
        if (onJoined()) return { rows: joined.rows, items: joinedItems, move: moveJoined, stop: () => false };
        if (onSlots()) return { rows: slots.rows, items: slotsItems, move: moveSlots, stop: stopSlots };
        return { rows: swaps.rows, items: swapItems, move: moveSwaps, stop: backToSwaps };
    }

    /* Every list: ⋮ and right-click. */
    function rowMenu(tr, left, top) {
        const { rows, items } = listNow();
        const x = rows.find((row) => row.key === tr.dataset.key);
        if (x) openMenu(x, items(x), left, top);
    }
    document.addEventListener('click', (event) => {
        const button = event.target.closest('[data-dt-menu]');
        if (!button) { closeMenu(); return; }
        const at = button.getBoundingClientRect();
        rowMenu(button.closest('[data-key]'), at.right - 232, at.bottom + 4);
    });

    document.addEventListener('click', (event) => {
        if (!onBoard()) return;
        const t = event.target;
        let el;
        if ((el = t.closest('[data-dt-remove]'))) removePerson(Number(el.dataset.dtRemove));
        else if (t.closest('[data-dt-close]')) closePanel();
        else if ((el = t.closest('[data-dt-show]'))) { board.show = el.dataset.dtShow; drawRows(); }
        else if ((el = t.closest('[data-dt-sort]'))) {
            const key = el.dataset.dtSort;
            board.down = (board.sort || 'post') === key ? !board.down : false;
            board.sort = key === 'post' && !board.down ? '' : key;
            drawRows();
            document.querySelector(`[data-dt-sort="${key}"]`).focus();
        } else if (t.closest('[data-dt-clear]')) {
            Object.assign(board, { q: '', show: 'all' });
            const input = document.querySelector('.dt-search input');
            input.value = '';
            drawRows();
            input.focus();
        } else if ((el = t.closest('.dt-assign tbody tr')) && !t.closest('a, button') && !String(getSelection())) {
            const main = el.querySelector('[data-dt-main]');
            if (main) { main.focus({ preventScroll: true }); main.click(); }
        }
    });

    document.addEventListener('contextmenu', (event) => {
        const tr = event.target.closest('.dt-board tbody tr[data-key], :is(.dt-swaps, .dt-talks, .dt-notice-list) li[data-key]');
        if (!tr || tr.closest('.is-form') || !tr.querySelector('[data-dt-menu], [data-dt-notice]') || event.target.closest('input[type="text"]')) return; /* a text field keeps the browser's own menu */
        event.preventDefault();
        const box = tr.getBoundingClientRect();
        const byKey = !event.clientX && !event.clientY;
        rowMenu(tr, byKey ? box.left + 200 : event.clientX, byKey ? box.bottom : event.clientY);
    });

    document.addEventListener('input', (event) => {
        if (!event.target.matches('.dt-assign .dt-search input')) return;
        board.q = event.target.value;
        drawRows();
    });

    document.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || !document.querySelector('.dt-board') || App.isSheetOpen()) return;
        const menu = document.querySelector('.dt-menu');
        if (event.key === 'Escape') {
            if (event.target.closest('.dt-more')) return; /* the app closes its own menu */
            if (closeMenu() || listNow().stop(event.target)) event.preventDefault();
            return;
        }
        if (menu && event.key === 'Tab') { closeMenu(); return; }
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (!step) return;
        const inMenu = menu && menu.contains(event.target);
        if (!inMenu && !event.target.closest('.dt-board tbody, .dt-search, .dt-swaps, .dt-talks, .dt-notice-list, .dt-alert-list, .dt-report-list, .dt-helper-side')) return;
        if (!inMenu && !onBoard()) { if (listNow().move(event.target, step)) event.preventDefault(); return; }
        const all = Array.from(inMenu ? menu.querySelectorAll('.overflow-item') : document.querySelectorAll('.dt-assign tbody [data-dt-main]'));
        const row = event.target.closest('tr');
        const at = inMenu ? all.indexOf(event.target) : all.findIndex((el) => row && row.contains(el));
        const next = all[at < 0 ? (step > 0 ? 0 : -1) : at + step];
        event.preventDefault();
        if (next) next.focus();
    });
    window.addEventListener('scroll', closeMenu, { passive: true });
    window.addEventListener('blur', closeMenu);
    narrow.addEventListener('change', closeMenu);

    /* ---------------------------------------------------- Availability and Attendance */

    /*
     * The app's own list stays on the page, hidden: each tap still saves through it and redraws its row there.
     * The table is drawn from it, so what is allowed and what it says are the app's.
     */
    const people = { kind: null, event: 0, rows: [], q: '', show: 'all', sort: 'answer', down: false, order: new Map(), ticked: new Set(), last: 0, touched: new Set(), editing: 0, held: false, at: null, link: '' };
    const onPeople = () => !!document.querySelector('.dt-people');
    const person = (id) => people.rows.find((x) => x.member === id);

    function readAnswers() {
        const facts = new Map(DB.all(`SELECT m.id, m.phone, av.reason, av.set_by,
                (SELECT r.role_name FROM assignments a INNER JOIN event_roles er ON er.id = a.event_role_id INNER JOIN roles r ON r.id = er.role_id
                  WHERE a.event_id = :id AND a.member_id = m.id AND a.status IN ('Assigned', 'Served') ORDER BY a.id LIMIT 1) AS post
            FROM members m LEFT JOIN availability av ON av.member_id = m.id AND av.event_id = :id`, { id: people.event }).map((x) => [Number(x.id), x]));
        return Array.from(document.querySelectorAll('#availability-list .ops-av-item')).map((li) => {
            const member = Number(li.id.replace('av-', ''));
            const fact = facts.get(member) || {};
            const form = li.querySelector('.ops-av-reason');
            const replace = li.querySelector('.ops-av-replace');
            return {
                key: 'm' + member, member, name: li.querySelector('.list-row-title').textContent, face: li.querySelector('.list-row-lead').innerHTML,
                answer: li.dataset.answer, reason: fact.reason || '', leader: fact.set_by === 'leader' && li.dataset.answer !== 'none', post: fact.post || '',
                phone: String(fact.phone || '').replace(/[^\d+]/g, ''), asks: !!form && !form.hidden, error: form && form.querySelector('.field-error') ? form.querySelector('.field-error').textContent : '',
                conflict: li.querySelector('.ops-av-conflict') ? li.querySelector('.ops-av-conflict').innerHTML : '', replace: replace ? replace.innerHTML : '',
            };
        });
    }

    /** The cards of the app's Attendance page. What was typed in a refused save is still in their fields. */
    function readMarks() {
        const facts = new Map(DB.all(`SELECT a.id, a.member_id, a.status, m.phone FROM assignments a JOIN members m ON m.id = a.member_id
            WHERE a.event_id = :id AND a.status IN ('Assigned', 'Served')`, { id: people.event }).map((x) => [Number(x.member_id), x]));
        return Array.from(document.querySelectorAll('#attendance-list .ops-att-card')).map((li) => {
            const member = Number(li.id.replace('att-', ''));
            const fact = facts.get(member) || {};
            const time = li.querySelector('[name="arrival_time"]').value;
            const note = li.querySelector('[name="notes"]').value;
            const timed = !li.querySelector('.ops-att-time').hidden;
            const pills = li.querySelector('.ops-att-meta');
            const error = li.querySelector('.field-error');
            return {
                key: 'm' + member, member, name: li.querySelector('.ops-att-name').textContent, face: li.querySelector('.avatar').outerHTML, post: li.closest('.ops-att-post').querySelector('h2').textContent,
                answer: li.dataset.att, mark: li.querySelector('[name="current"]').value, time, note, reason: [timed && time ? App.formatDate(time, 'time') : '', note].filter(Boolean).join(' · '),
                pills: pills ? pills.innerHTML : '', phone: String(fact.phone || '').replace(/[^\d+]/g, ''), assignment: Number(fact.id) || 0, served: fact.status === 'Served', asks: !!error, error: error ? error.textContent : '',
            };
        });
    }

    /** A row stays where it is after a tap, and finds its new place when the page is opened again. */
    function readPeople() {
        const { first, answers, read } = people.kind;
        const rows = read();
        const at = Object.keys(answers);
        rows.filter((x) => !people.order.has(x.member)).sort((a, b) => (first === 'answer' ? at.indexOf(a.answer) - at.indexOf(b.answer) || a.name.localeCompare(b.name) : 0))
            .forEach((x) => people.order.set(x.member, people.order.size));
        return rows;
    }

    function shownPeople() {
        const words = people.q.toLowerCase().split(/\s+/).filter(Boolean);
        const rows = people.rows.filter((x) => (people.show === 'all' || x.answer === people.show || people.touched.has(x.member))
            && words.every((w) => `${x.name} ${x.post}`.toLowerCase().includes(w)));
        const { sort: key, down, kind } = people;
        const at = Object.keys(kind.answers);
        const placed = key === kind.first || key === 'answer'; /* an order of its own, not by letter */
        const place = (x) => (key === kind.first ? people.order.get(x.member) : at.indexOf(x.answer));
        return rows.sort((a, b) => (placed ? place(a) - place(b)
            : Number(!a[key]) * 1e6 - Number(!b[key]) * 1e6 || a[key].localeCompare(b[key], undefined, { numeric: true, sensitivity: 'base' })) * (down && (placed || (a[key] && b[key])) ? -1 : 1) || a.name.localeCompare(b.name));
    }

    const hidden = (fields) => Object.entries(fields).map(([name, value]) => `<input type="hidden" name="${name}" value="${esc(value)}">`).join('');

    const markButtons = (x, list) => list.map(([value, key, label, tone]) => `<button type="submit" name="status" value="${value}" class="segment" data-tone="${tone}" data-dt-col="${key}" aria-pressed="${x.answer === key}">${label}</button>`).join('');
    const textCell = (x, text, empty) => `<button type="button" class="dt-reason${text ? '' : ' is-empty'}" data-dt-reason="${x.member}" title="${text ? 'Edit' : ''}">${text ? `<span class="dt-clip" title="${esc(text)}">${esc(text)}</span>` : empty}${icon('edit')}<span class="sr-only"> (${esc(x.name)})</span></button>`;
    const errorHtml = (x) => (x.error ? `<span class="field-error">${esc(x.error)}</span>` : '');

    /** Answer, reason and post. */
    function answerCells(x) {
        const base = { inline: '1', event_id: people.event, member_id: x.member };
        let reason = esc(x.reason);
        if (x.answer === 'unavailable' && people.editing === x.member) {
            reason = `<form method="post" data-action="availability/update" class="dt-reason-form" data-guard>${hidden(Object.assign({}, base, { status: 'Unavailable' }))}
                <input type="text" name="reason" maxlength="255" value="${esc(x.reason)}" placeholder="Reason (optional)" autocomplete="off" data-dt-col="reason" aria-label="Why ${esc(x.name)} can’t serve">
                <button type="submit" class="button-secondary">Save</button>${errorHtml(x)}</form>`;
        } else if (x.answer === 'unavailable') reason = textCell(x, x.reason, 'Add reason');
        return `<td><form method="post" data-action="availability/update" class="dt-answer-form">${hidden(base)}<div class="segmented" role="group" aria-label="Can ${esc(x.name)} serve?">
                ${markButtons(x, [['Available', 'available', 'Available', 'ok'], ['Unavailable', 'unavailable', 'Can’t', 'danger']])}</div></form>${x.leader ? '<small title="The member can’t change it">Set by leader</small>' : ''}</td>
            <td class="dt-reason-cell">${reason}</td>
            <td><div class="dt-post-line">${x.conflict ? `<div class="dt-conflict">${x.conflict}</div>` : `<span class="dt-clip" title="${esc(x.post)}">${esc(x.post)}</span>`}${x.replace ? `<div class="dt-replace">${x.replace}</div>` : ''}</div></td>`;
    }

    /** Post, mark, and the arrival time with the note. */
    function markCells(x) {
        const base = { event_id: people.event, member_id: x.member, current: x.mark };
        let said = '';
        if (x.mark && people.editing === x.member) {
            said = `<form method="post" data-action="attendance/mark" class="dt-reason-form" data-guard novalidate>${hidden(base)}
                <input type="text" name="notes" maxlength="255" value="${esc(x.note)}" placeholder="Note (optional)" autocomplete="off" data-dt-col="reason" aria-label="Note for ${esc(x.name)}">
                ${x.answer === 'present' || x.answer === 'late' ? `<input type="time" name="arrival_time" value="${esc(x.time)}" data-dt-col="time" aria-label="When ${esc(x.name)} arrived">` : ''}
                <button type="submit" name="save_details" value="1" class="button-secondary">Save</button>${errorHtml(x)}</form>`;
        } else if (x.mark) said = textCell(x, x.reason, 'Add note');
        return `<td class="dt-post-cell"><span class="dt-clip" title="${esc(x.post)}">${esc(x.post)}</span></td>
            <td><form method="post" data-action="attendance/mark" class="dt-answer-form">${hidden(Object.assign({}, base, { arrival_time: x.time, notes: x.note }))}<div class="segmented" role="group" aria-label="Attendance for ${esc(x.name)}">
                ${markButtons(x, [['Present', 'present', 'Present', 'ok'], ['Late', 'late', 'Late', 'warn'], ['Absent', 'absent', 'Absent', 'danger'], ['Excused', 'excused', 'Excused', 'muted']])}</div></form></td>
            <td class="dt-reason-cell">${said}</td>`;
    }

    const personHtml = (x) => `<tr data-key="${x.key}" data-answer="${x.answer}"${people.ticked.has(x.member) ? ' class="is-picked"' : ''}>
            <td class="dt-tick"><label><input type="checkbox" data-dt-tick="${x.member}" data-dt-col="tick"${people.ticked.has(x.member) ? ' checked' : ''}><span class="sr-only">Select ${esc(x.name)}</span></label></td>
            <th scope="row"><a class="dt-usher" href="#/members/view?id=${x.member}" data-dt-main data-dt-col="name">${x.face}<span><span class="dt-clip" title="${esc(x.name)}">${esc(x.name)}</span><small class="dt-post-under" title="${esc(x.post)}">${esc(x.post)}</small></span></a>${x.pills || ''}</th>
            ${people.kind.cells(x)}
            <td class="dt-act"><a class="button-icon button-ghost dt-quiet" href="#/chats/view?with=m${x.member}" aria-label="Message ${esc(x.name)}" title="Message">${icon('message')}</a><button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td></tr>`;

    /* Where the keyboard is on the page, to go back there after the page is drawn again. */
    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const tr = target.closest('.dt-people tbody tr[data-key]');
        people.at = tr ? { key: tr.dataset.key, col: target.dataset.dtCol || 'name' } : (target.matches('.dt-people .dt-search input') ? { search: true } : null);
    });
    function focusPerson(at) {
        if (!at) return;
        const tr = at.key && document.querySelector(`.dt-people tr[data-key="${at.key}"]`);
        const el = at.search ? document.querySelector('.dt-people .dt-search input')
            : tr && (tr.querySelector(`[data-dt-col="${at.col}"]`) || tr.querySelector('.segment[aria-pressed="true"]') || tr.querySelector('.segment'));
        if (!el || el === document.activeElement) return;
        el.focus({ preventScroll: true });
        if (el.matches('[type="text"], [type="search"]')) el.setSelectionRange(el.value.length, el.value.length);
    }

    function drawPeople(at) {
        const table = document.querySelector('.dt-people table');
        if (!table) return;
        /* What is being typed must not be lost to a change from another phone. */
        const form = table.querySelector('.dt-reason-form[data-dirty]');
        const typed = form && Array.from(form.querySelectorAll('input:not([type="hidden"])'), (el) => [el.name, el.value]);
        const { kind } = people;
        const rows = shownPeople();
        const n = Object.assign({ all: people.rows.length }, ...Object.keys(kind.answers).map((key) => ({ [key]: 0 })));
        people.rows.forEach((x) => { n[x.answer] += 1; });
        const all = rows.length > 0 && rows.every((x) => people.ticked.has(x.member));
        table.tHead.innerHTML = `<tr><th scope="col" class="dt-tick"><label><input type="checkbox" data-dt-tick-all${all ? ' checked' : ''}><span class="sr-only">Select everyone shown</span></label></th>${sortHead(kind.columns, people.sort, people.down)}<th scope="col"><span class="sr-only">Actions</span></th></tr>`;
        table.tHead.querySelector('[data-dt-tick-all]').indeterminate = !all && rows.some((x) => people.ticked.has(x.member));
        table.tBodies[0].innerHTML = rows.map(personHtml).join('')
            || `<tr class="dt-none"><td colspan="6"><p>${people.q ? 'No one matches this search.' : 'Nobody here.'}</p><button type="button" class="button-secondary" data-dt-clear>Show everyone</button></td></tr>`;
        document.querySelectorAll('.dt-people [data-dt-show]').forEach((el) => {
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === people.show));
            el.querySelector('b').textContent = n[el.dataset.dtShow];
            el.hidden = kind.few && !n[el.dataset.dtShow] && !['all', people.show].includes(el.dataset.dtShow);
        });
        document.querySelector('.dt-people .dt-count').textContent = `${rows.length} of ${n.all} shown`;
        document.querySelector('.dt-people .dt-progress').innerHTML = kind.progress(n);
        document.querySelector('.dt-fill').innerHTML = kind.fill(n);
        drawPicked();
        const again = typed && table.querySelector('.dt-reason-form');
        if (again) {
            typed.forEach(([name, value]) => { if (again.elements[name]) again.elements[name].value = value; });
            again.setAttribute('data-dirty', '');
        }
        if (at) focusPerson(at);
    }

    function drawPicked() {
        const bar = document.querySelector('.dt-picked');
        const picked = people.rows.filter((x) => people.ticked.has(x.member));
        bar.hidden = !picked.length;
        document.querySelector('.dt-table-tools').classList.toggle('is-under', !!picked.length);
        if (!picked.length) { bar.innerHTML = ''; return; }
        const { bulk } = people.kind;
        const forms = bulk.list.map(([status, key, label], i) => {
            const change = picked.filter((x) => x.answer !== 'none' && x.answer !== key).length;
            const ask = change ? ` data-confirm="${bulk.ask(change)}" data-confirm-title="${bulk.title}" data-confirm-ok="Change"` : '';
            return `<form method="post" data-action="${bulk.action}"${ask}>${hidden({ event_id: people.event, status, members: picked.map((x) => x.member).join(',') })}
                <button type="submit" class="${i ? 'button-secondary' : 'button'}" data-busy-label="Saving…">${label}</button></form>`;
        }).join('');
        bar.innerHTML = `<strong role="status">${picked.length} selected</strong>${forms}
            <button type="button" class="button-ghost" data-dt-untick>Clear</button>`;
    }

    function pick(id, on) {
        people.ticked[on ? 'add' : 'delete'](id);
        const tr = document.querySelector(`.dt-people tr[data-key="m${id}"]`);
        if (!tr) return;
        tr.classList.toggle('is-picked', on);
        tr.querySelector('[data-dt-tick]').checked = on;
    }

    function drawPeoplePage(kind, again) {
        const main = document.getElementById('main-content');
        if (!main || notHereYet(main)) return;
        main.classList.add('dt-page');
        const list = document.querySelector(kind.list);
        const bar = main.querySelector('.event-bar[data-event-bar]');
        const event = bar ? Number(bar.dataset.eventBar) : 0;
        if (event !== people.event || !again) Object.assign(people, { kind, event, q: '', show: 'all', sort: kind.first, down: false, order: new Map(), ticked: new Set(), last: 0, touched: new Set(), editing: 0, held: false });
        if (!again) people.at = null;
        if (!list) return; /* no service, no members, or cancelled: the app says what to do */
        const filters = main.querySelector('.ops-filters, .ops-search');
        /* A link such as "11 have not answered" opens with its own filter. */
        if (!again || (people.link !== location.hash && /[?&]filter=/.test(location.hash))) {
            const chip = filters && filters.querySelector('[data-filter-chip][aria-pressed="true"]');
            people.show = chip ? chip.dataset.filterChip.replace('answer=', '') : 'all';
        }
        people.link = location.hash;
        if (filters) filters.remove();
        list.hidden = true;
        people.rows = readPeople();
        people.ticked.forEach((id) => { if (!person(id)) people.ticked.delete(id); });

        const wrap = document.createElement('div');
        wrap.className = `dt-board dt-people ${kind.cls}`;
        const chip = (key, label) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`;
        wrap.innerHTML = `
    <div class="dt-tools"><div class="dt-progress"></div><div class="dt-tools-end"><div class="dt-fill"></div></div></div>
    <div class="dt-columns">${servicesHtml(kind.path, event)}
        <section class="card dt-table" aria-label="${kind.label}">
            <div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search name or post</span><input type="search" placeholder="Search name or post" autocomplete="off" value="${esc(people.q)}"></label>
                <div class="dt-chips" role="group" aria-label="Show">${chip('all', 'All')}${Object.entries(kind.answers).map(([key, label]) => chip(key, label)).join('')}</div>
                <span class="sr-only dt-count" role="status"></span><div class="dt-picked" hidden></div></div>
            <table aria-label="${kind.label}"><thead></thead><tbody></tbody></table>
            <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Space</kbd> select <kbd>Enter</kbd> press <span>Right-click a row for more</span></p>
        </section>
    </div>`;
        wrap.querySelector('.dt-tools').prepend(bar);
        moveMenu(wrap.querySelector('.dt-tools-end'));
        main.querySelector('.page-header').after(wrap);
        drawPeople(people.at);
    }

    /** After a tap was saved (or refused) in the app's own list. */
    function redrawPeople() {
        const { at, held } = people;
        people.held = false;
        people.rows = readPeople();
        const asks = people.rows.find((x) => x.asks);
        people.editing = asks ? asks.member : 0;
        drawPeople(at);
        if (asks) editReason(asks.member);
        else if (held) App.rerender();
    }

    function editReason(id) {
        if (people.editing !== id) { people.editing = id; drawPeople(); }
        const input = document.querySelector('.dt-reason-form input[type="text"]');
        if (input) { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); }
    }

    /** Esc: out of the reason first, then the selection. */
    function stopPeople(target) {
        if (target.closest('.dt-search') && people.q) return false; /* clears the search, as in any search field */
        if (people.editing) {
            const id = people.editing;
            document.querySelectorAll('#main-content form[data-dirty]').forEach((form) => form.removeAttribute('data-dirty'));
            people.editing = 0;
            people.at = { key: 'm' + id, col: '' };
            App.rerender();
            return true;
        }
        if (!people.ticked.size) return false;
        people.ticked.clear();
        drawPeople(people.at);
        return true;
    }

    function movePeople(target, step) {
        const all = Array.from(document.querySelectorAll('.dt-people tbody tr[data-key]'));
        const tr = target.closest('tr');
        if (target.matches('input[type="text"], input[type="time"]')) return false;
        const next = all[tr ? all.indexOf(tr) + step : (step > 0 ? 0 : all.length - 1)];
        const el = next && (next.querySelector(`[data-dt-col="${target.dataset.dtCol || 'tick'}"]`) || next.querySelector('[data-dt-main]'));
        if (el) el.focus();
        return true;
    }

    const answerItems = (x) => (x.answer !== 'available' ? menuButton(`data-dt-mark="Available" data-id="${x.member}"`, 'check', 'Mark Available') : '')
        + (x.answer !== 'unavailable' ? menuButton(`data-dt-mark="Unavailable" data-id="${x.member}"`, 'x', 'Mark Can’t') : menuButton(`data-dt-reason="${x.member}"`, 'edit', x.reason ? 'Edit reason' : 'Add reason'))
        + contactItems(x);

    /* The app's own sheet and Clear button do the work. */
    const markItems = (x) => (x.mark ? menuButton(`data-dt-reason="${x.member}"`, 'note', x.reason ? 'Edit time or note' : 'Add note') : '')
        + (!x.served && x.assignment ? menuButton(`data-att-sub="${x.assignment}" aria-haspopup="dialog"`, 'swap', 'Someone else served…') : '') + contactItems(x)
        + (x.mark ? menuButton(`data-att-clear="${x.member}"`, 'x', `Clear the ${x.mark} mark`, ' is-danger') : '')
        + (x.mark === 'Late' && x.served ? '<p class="dt-menu-note">If a back-up already finished the task before they came, clear this mark, then use “Someone else served…”, so the back-up gets the credit.</p>' : '');

    const LISTS = {
        'availability/index': {
            path: 'availability/index', cls: 'dt-avail', list: '#availability-list', label: 'Members and their answers', first: 'answer', read: readAnswers, cells: answerCells, items: answerItems,
            columns: [['name', 'Usher'], ['answer', 'Answer'], ['reason', 'Reason'], ['post', 'Post']],
            answers: { none: 'No answer', unavailable: 'Can’t', available: 'Available' },
            progress: (n) => `<strong>${n.all - n.none} of ${n.all} answered</strong><span class="dt-bar" aria-hidden="true"><i style="width:${Math.round((n.all - n.none) / n.all * 100)}%"></i></span>`,
            /* "Mark all Available" and "Copy from …" are for those who have not answered. */
            fill: (n) => {
                const bulk = document.getElementById('av-bulk');
                return n.none && bulk ? `<span>${n.none} ${n.none === 1 ? 'has' : 'have'} not answered</span>${bulk.innerHTML}` : '';
            },
            bulk: {
                action: 'availability/mark_many', title: 'Change answers?', list: [['Available', 'available', 'Mark Available'], ['Unavailable', 'unavailable', 'Mark Can’t']],
                ask: (n) => `${n === 1 ? '1 of them has' : `${n} of them have`} already answered differently. Change ${n === 1 ? 'that answer' : 'those answers'}?`,
            },
        },
        'attendance/index': {
            path: 'attendance/index', cls: 'dt-attend', list: '#attendance-list', label: 'Ushers and their attendance', first: 'post', read: readMarks, cells: markCells, items: markItems, few: true,
            columns: [['name', 'Usher'], ['post', 'Post'], ['answer', 'Attendance'], ['reason', 'Arrival and note']],
            answers: { none: 'No mark', present: 'Present', late: 'Late', absent: 'Absent', excused: 'Excused' },
            progress: () => {
                const summary = document.getElementById('att-summary');
                return `<strong>${esc(summary.querySelector('h2').textContent)}</strong>${summary.querySelector('.ops-progress').outerHTML}`;
            },
            /* "Mark the rest Present" */
            fill: () => {
                const form = document.querySelector('#att-summary form');
                return form ? form.outerHTML : '';
            },
            bulk: {
                action: 'attendance/mark_many', title: 'Change marks?', list: [['Present', 'present', 'Present'], ['Late', 'late', 'Late'], ['Absent', 'absent', 'Absent'], ['Excused', 'excused', 'Excused']],
                ask: (n) => `${n === 1 ? '1 of them already has another mark' : `${n} of them already have another mark`}. Change ${n === 1 ? 'it' : 'them'}?`,
            },
        },
    };

    document.addEventListener('click', (event) => {
        if (!onPeople()) return;
        const t = event.target;
        let el;
        if ((el = t.closest('[data-dt-mark]'))) {
            const button = document.querySelector(`.dt-people tr[data-key="m${el.dataset.id}"] button[value="${el.dataset.dtMark}"]`);
            button.focus({ preventScroll: true });
            button.click();
        } else if ((el = t.closest('[data-dt-reason]'))) editReason(Number(el.dataset.dtReason));
        else if ((el = t.closest('[data-dt-show]'))) { people.show = el.dataset.dtShow; people.touched.clear(); drawPeople(); }
        else if ((el = t.closest('[data-dt-sort]'))) {
            const key = el.dataset.dtSort;
            people.down = people.sort === key ? !people.down : false;
            people.sort = key;
            if (key === people.kind.first) { people.order.clear(); people.rows = readPeople(); }
            drawPeople();
            document.querySelector(`.dt-people [data-dt-sort="${key}"]`).focus();
        } else if (t.closest('[data-dt-clear]')) {
            Object.assign(people, { q: '', show: 'all' });
            const input = document.querySelector('.dt-search input');
            input.value = '';
            drawPeople();
            input.focus();
        } else if (t.closest('[data-dt-untick]')) { people.ticked.clear(); drawPeople(); }
        else if ((el = t.closest('[data-dt-tick-all]'))) {
            shownPeople().forEach((x) => people.ticked[el.checked ? 'add' : 'delete'](x.member));
            drawPeople();
            document.querySelector('[data-dt-tick-all]').focus();
        } else if ((el = t.closest('[data-dt-tick]'))) {
            const id = Number(el.dataset.dtTick);
            const ids = shownPeople().map((x) => x.member);
            const [from, to] = [ids.indexOf(people.last), ids.indexOf(id)].sort((a, b) => a - b);
            /* Shift takes everyone in between. */
            (event.shiftKey && from >= 0 ? ids.slice(from, to + 1) : [id]).forEach((x) => pick(x, el.checked));
            people.last = id;
            const shown = ids.filter((x) => people.ticked.has(x)).length;
            Object.assign(document.querySelector('[data-dt-tick-all]'), { checked: shown === ids.length, indeterminate: shown > 0 && shown < ids.length });
            drawPicked();
        }
    });

    document.addEventListener('input', (event) => {
        if (!event.target.matches('.dt-people .dt-search input')) return;
        people.q = event.target.value;
        people.touched.clear();
        drawPeople();
    });

    document.addEventListener('submit', (event) => {
        const form = event.target.closest('.dt-people tr form');
        if (!form) return;
        people.touched.add(Number(form.closest('tr').dataset.key.slice(1)));
        /* While a reason is typed, the app holds back what other phones changed: show that after the save. */
        people.held = form.matches('.dt-reason-form');
    }, true);

    route('availability/mark_many', ({ post }) => {
        const eventId = post ? Number(post.event_id) : 0;
        const back = 'availability/index' + (eventId ? '?event_id=' + eventId : '');
        const status = post && post.status === 'Available' ? 'Available' : 'Unavailable';
        const ids = post ? String(post.members).split(',').map(Number).filter(Boolean) : [];
        if (!ids.length) return redirect(back);
        App.undoPoint('Mark ' + status);
        let saved = 0;
        const refused = [];
        DB.transaction(() => ids.forEach((id) => {
            /* The same answer is left alone, so that it stays the member's own. */
            if (DB.value('SELECT status FROM availability WHERE event_id = :e AND member_id = :m', { e: eventId, m: id }) === status) return;
            const result = App.saveAvailability({ event_id: eventId, member_id: id, status });
            if (result.ok) saved += 1;
            else refused.push(result);
        }));
        people.ticked.clear();
        people.touched.clear();
        const done = saved ? `Marked ${saved} ${saved === 1 ? 'member' : 'members'} as ${status === 'Available' ? 'Available' : 'Can’t'}.` : 'Nothing was changed.';
        const kept = refused.filter((x) => x.conflict).map((x) => window.BoardCore.niceName(DB.value('SELECT full_name FROM members WHERE id = :id', { id: x.memberId })));
        const names = kept.length > 4 ? `${kept.slice(0, 3).join(', ')} and ${kept.length - 3} more` : kept.join(', ');
        const other = refused.find((x) => !x.conflict);
        setFlash(saved ? 'success' : (refused.length ? 'error' : 'success'), [done, kept.length ? `Not changed because they have a post: ${names}. Replace them first.` : '', other ? other.message : ''].filter(Boolean).join(' '), { undo: saved > 0 });
        return redirect(back);
    }, { post: true });

    route('attendance/mark_many', ({ post }) => {
        const eventId = post ? Number(post.event_id) : 0;
        const back = 'attendance/index' + (eventId ? '?event_id=' + eventId : '');
        const status = post ? String(post.status) : '';
        const ids = post ? String(post.members).split(',').map(Number).filter(Boolean) : [];
        if (!ids.length || !['Present', 'Late', 'Absent', 'Excused'].includes(status)) return redirect(back);
        if (!DB.value("SELECT 1 FROM events WHERE id = :e AND status <> 'Cancelled'", { e: eventId })) {
            setFlash('error', 'Event not found or cancelled.');
            return redirect(back);
        }
        /* Only who still has a post here; the same mark is left alone. A time or note that was entered stays. */
        const rows = DB.all(`SELECT DISTINCT a.member_id AS id, t.status, t.arrival_time, t.notes FROM assignments a LEFT JOIN attendance t ON t.event_id = a.event_id AND t.member_id = a.member_id
            WHERE a.event_id = :e AND a.status IN ('Assigned', 'Served')`, { e: eventId }).filter((x) => ids.includes(Number(x.id)) && x.status !== status);
        const now = new Date();
        const time = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
        App.undoPoint('Mark ' + status);
        try {
            DB.transaction(() => rows.forEach((x) => App.writeAttendance(eventId, Number(x.id), status, x.arrival_time ? String(x.arrival_time).slice(0, 5) : (status === 'Late' ? time : ''), x.notes || '')));
        } catch (error) {
            console.error(error);
            setFlash('error', 'Attendance could not be saved. Nothing was changed.');
            return redirect(back);
        }
        people.ticked.clear();
        people.touched.clear();
        setFlash('success', rows.length ? `Marked ${rows.length} ${rows.length === 1 ? 'usher' : 'ushers'} ${status}.` : 'Nothing was changed.', { undo: rows.length > 0 });
        return redirect(back);
    }, { post: true });

    /* ---------------------------------------------------- Replacements */

    /*
     * The app draws one card for each post. Here the cards become a list, and the chosen card itself lies beside it,
     * so every name, reason, form and confirm in it is the app's.
     */
    const swaps = { rows: [], chosen: '', at: '', live: false };
    const onSwaps = () => !!document.querySelector('.dt-swap');
    const requestsLive = () => !!(App.OnlineReply && App.OnlineReply._state.on);

    /** One line of the list for one of the app's cards. */
    function swapRow(card, group) {
        const people = Array.from(card.querySelectorAll('.rep-person'));
        const title = card.querySelector('.rep-title').textContent;
        const face = people[0].querySelector('.avatar');
        const row = { key: card.id, card, group, post: title, name: people[0].querySelector('strong').textContent, tone: people[0].dataset.tone || 'wait', face: face ? face.outerHTML : '', state: '', member: 0, phone: '' };
        if (card.id.startsWith('silent-')) {
            const names = people.map((el) => el.querySelector('strong').textContent);
            return Object.assign(row, { silent: names.length, name: title, post: names.join(', '), face: `<span class="avatar avatar-small" aria-hidden="true">${names.length}</span>` });
        }
        const chat = people[0].querySelector('a[href*="with=m"]');
        row.member = chat ? Number(chat.getAttribute('href').split('with=m')[1]) : 0;
        row.phone = row.member ? String(DB.value('SELECT phone FROM members WHERE id = :id', { id: row.member }) || '').replace(/[^\d+]/g, '') : '';
        row.state = people[0].querySelector('.rep-state').textContent.trim();
        row.mark = people[0].querySelector('.lineup-mark').outerHTML;
        return row;
    }

    const swapHtml = (x) => `<li data-key="${esc(x.key)}" data-tone="${x.tone}"><button type="button" class="dt-swap-row" data-dt-main data-dt-swap="${esc(x.key)}">
            ${x.face}<span class="dt-swap-text"><strong>${esc(x.name)}</strong><span class="dt-swap-post">${esc(x.post)}</span>${x.state ? `<span class="dt-swap-state">${x.mark}<span>${esc(x.state)}</span></span>` : ''}</span></button>
        ${x.member ? `<button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button>` : ''}</li>`;

    function drawReplacements(again) {
        const main = document.getElementById('main-content');
        if (!main || notHereYet(main)) return;
        const page = main.querySelector('.rep-page');
        if (!page) return;
        main.classList.add('dt-page');
        const before = swaps.rows.findIndex((x) => x.key === swaps.chosen);
        const at = again ? swaps.at : '';
        if (!again) Object.assign(swaps, { chosen: '', at: '' });

        const groups = [];
        const take = (title, text, cards, old) => {
            const group = { title, text, old };
            group.rows = cards.map((card) => swapRow(card, group));
            groups.push(group);
        };
        Array.from(page.children).forEach((section) => {
            const day = section.querySelector('.rep-day');
            if (day) take(day.querySelector('h2').textContent, day.querySelector('p').textContent, Array.from(section.querySelectorAll('.rep-list > .rep-card')));
            else if (section.querySelector('[data-fold="past"]')) take(section.querySelector('summary span').textContent.split(' · ')[0], 'Finished', Array.from(section.querySelectorAll('.rep-list > .rep-card')), true);
            else if (section.querySelector('[data-fold="record"]')) {
                const [title, count] = section.querySelector('summary span').textContent.split(' · ');
                section.id = 'swap-record';
                groups.push({ title: 'Record', text: 'Only leaders see this', old: true, rows: [{ key: section.id, card: section, name: title, post: `${count} ${count === '1' ? 'member' : 'members'} in 6 months`, tone: 'wait', face: `<span class="avatar avatar-small" aria-hidden="true">${icon('clock')}</span>`, state: '', member: 0 }] });
            }
        });
        swaps.rows = groups.flatMap((g) => g.rows);
        swaps.live = requestsLive();
        const now = swaps.rows.filter((x) => !x.group || !x.group.old).filter((x) => x.key !== 'swap-record');
        const confirm = now.filter((x) => x.card.querySelector('[data-action="proxies/confirm"]')).length;
        const needs = now.filter((x) => !x.silent && x.tone !== 'ok').length - confirm;
        const silent = now.reduce((n, x) => n + (x.silent || 0), 0);
        /* A post that was just settled leaves the list: go on with the next one. */
        if (!swaps.rows.some((x) => x.key === swaps.chosen)) swaps.chosen = ((before >= 0 && now[Math.min(before, now.length - 1)]) || now[0] || { key: '' }).key;

        const signedOut = main.querySelector('.notice-warn');
        const loading = !signedOut && !swaps.live && navigator.onLine;
        const title = loading ? 'Checking for requests…' : [confirm ? `${confirm} to confirm` : '', needs ? `${needs} ${needs === 1 ? 'post needs' : 'posts need'} a replacement` : '', silent ? `${silent} ${silent === 1 ? 'has' : 'have'} not answered` : ''].filter(Boolean).join(' · ') || (signedOut ? '' : 'Nobody needs a replacement now');
        /* With only finished posts in the list, this lies beside it, where a chosen post opens. */
        const none = now.length || signedOut ? '' : `<section class="card dt-swap-none">${loading ? `<h2>Checking for requests</h2><p>Who declined and who has not answered shows here in a moment.</p>${bone('is-title')}${bone('is-short')}`
            : `<h2>Everyone is still serving</h2><p>When a member declines a post, it shows here with who can take their place.</p>${swaps.rows.length ? '<p class="dt-swap-hint">Choose a post in the list to see what happened.</p>' : ''}`}</section>`;
        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-swap';
        wrap.innerHTML = `
    <div class="dt-tools"><strong class="dt-swap-title" role="status">${esc(title)}</strong><div class="dt-tools-end"><a class="button-secondary" href="#/assignments/index">Open Assignments</a></div></div>
    <div class="dt-swap-columns"${swaps.rows.length ? '' : ' hidden'}>
        <nav class="card dt-swaps" aria-label="Posts that need a replacement">${groups.filter((g) => g.rows.length).map((g) => `<section${g.old ? ' class="is-old"' : ''}><h2>${esc(g.title)}</h2><p>${esc(g.text)}</p><ul>${g.rows.map(swapHtml).join('')}</ul></section>`).join('')}
            <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> open <span>Right-click for more</span></p></nav>
        <ul class="rep-list dt-swap-detail" aria-label="The chosen post"></ul>
        ${swaps.rows.length ? none : ''}
    </div>
    ${swaps.rows.length ? '' : none}`;
        const detail = wrap.querySelector('.dt-swap-detail');
        swaps.rows.forEach((x) => {
            if (x.group && !x.group.old) {
                const when = document.createElement('p');
                when.className = 'dt-swap-when';
                when.textContent = `${x.group.title} · ${x.group.text}`;
                x.card.querySelector('.rep-title').after(when);
            }
            /* On a wide screen the other names and the reasons are simply there. */
            x.card.querySelectorAll('details[data-fold^="names-"], details[data-fold="record"]').forEach((fold) => {
                fold.open = true;
                fold.classList.add('dt-open');
                fold.querySelector('summary').tabIndex = -1;
            });
            if (x.card.localName === 'li') detail.append(x.card);
            else {
                const li = document.createElement('li');
                li.className = 'card rep-card';
                li.id = x.card.id;
                li.append(...x.card.childNodes);
                x.card = li;
                detail.append(li);
            }
        });
        page.remove();
        main.querySelector('.page-header').after(...(signedOut ? [signedOut, wrap] : [wrap]));
        showSwap();
        if (at) {
            const el = at === 'row' && document.querySelector('.dt-swap-row[aria-current]');
            if (el) el.focus({ preventScroll: true });
        }
    }

    function showSwap() {
        document.querySelectorAll('.dt-swap-row').forEach((el) => {
            if (el.dataset.dtSwap === swaps.chosen) el.setAttribute('aria-current', 'true');
            else el.removeAttribute('aria-current');
        });
        swaps.rows.forEach((x) => { x.card.hidden = x.key !== swaps.chosen; });
        const detail = document.querySelector('.dt-swap-detail');
        detail.scrollTop = 0;
        detail.hidden = !swaps.chosen;
        const none = document.querySelector('.dt-swap-columns > .dt-swap-none');
        if (none) none.hidden = !!swaps.chosen;
    }

    function chooseSwap(key) {
        swaps.chosen = key;
        showSwap();
    }

    /** ↑ ↓ choose the post above or below. */
    function moveSwaps(target, step) {
        const all = Array.from(document.querySelectorAll('.dt-swap-row'));
        const row = target.closest('[data-key]');
        const next = all[(row ? all.findIndex((el) => row.contains(el)) : -1) + step];
        if (next) { next.focus(); chooseSwap(next.dataset.dtSwap); }
        return true;
    }

    /** Esc: from the post back to the list. */
    function backToSwaps(target) {
        const row = target.closest('.dt-swap-detail') && document.querySelector('.dt-swap-row[aria-current]');
        if (row) row.focus();
        return !!row;
    }

    const bestPick = (x) => x.card.querySelector('.rep-best form[data-action="replies/pick"] button');
    const swapItems = (x) => (bestPick(x) ? menuButton(`data-dt-pick="${esc(x.key)}"`, 'check', esc(bestPick(x).textContent.trim())) : '')
        + (x.card.querySelector('a[href*="assignments/index"]') ? menuLink(x.card.querySelector('a[href*="assignments/index"]').getAttribute('href'), 'swap', 'Choose someone else') : '') + contactItems(x);

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        swaps.at = target.closest('.dt-swaps, .dt-swap-detail') ? 'row' : '';
    });

    document.addEventListener('click', (event) => {
        if (!onSwaps()) return;
        let el;
        if ((el = event.target.closest('[data-dt-pick]'))) bestPick(swaps.rows.find((x) => x.key === el.dataset.dtPick)).click();
        else if ((el = event.target.closest('[data-dt-swap]'))) {
            chooseSwap(el.dataset.dtSwap);
            /* Enter goes into the post; a mouse click only shows it. */
            const first = !event.detail && Array.from(document.querySelectorAll('.dt-swap-detail > li:not([hidden]) :is(a, button, select, summary:not([tabindex]))')).find((x) => x.offsetParent && !x.matches('a[aria-label^="Message"]'));
            if (first) first.focus();
        }
    });

    const PAGER = '<div class="dt-pager" role="group" aria-label="Pages" hidden><span></span><button type="button" class="button-secondary" data-dt-page="-1">Previous</button><button type="button" class="button-secondary" data-dt-page="1">Next</button></div>';
    function drawPager(page, pages, size, shown, all) {
        const pager = document.querySelector('.dt-pager');
        pager.hidden = pages < 2;
        pager.querySelector('span').textContent = `${page * size + 1} to ${page * size + shown} of ${all}`;
        pager.querySelector('[data-dt-page="-1"]').disabled = !page;
        pager.querySelector('[data-dt-page="1"]').disabled = page >= pages - 1;
    }

    /* -------------------------------------------------------- Schedule */

    /*
     * One row for each service, one column for each post. The app's page of the chosen service stays: its Share, Copy
     * and Print buttons move to the top, and its print page is what comes out of the printer.
     */
    const plan = { rows: [], chosen: 0, q: '', show: 'coming', sort: 'date', down: false, page: 0, at: null, print: 0, link: '' };
    const PLAN_PAGE = 10;
    const PLAN_SHOW = {
        coming: ['Coming', (x) => !x.past],
        open: ['Needs ushers', (x) => !x.past && (x.missing > 0 || !x.posts.length)],
        past: ['Past', (x) => x.past],
    };
    const onPlan = () => !!document.querySelector('.dt-plan');
    const planLink = (id) => link('schedule/index', { event_id: id });

    function readPlan() {
        const posts = new Map();
        DB.all(`SELECT er.id, er.event_id, er.required_count, er.display_order, r.role_name FROM event_roles er INNER JOIN roles r ON r.id = er.role_id
            ORDER BY er.display_order, r.role_name`).forEach((p) => posts.set(Number(p.id), { event: Number(p.event_id), post: p.role_name, order: Number(p.display_order) || 0, need: Number(p.required_count) || 0, people: [] }));
        DB.all(`SELECT a.event_role_id, a.assignment_type, a.status, m.full_name FROM assignments a INNER JOIN members m ON m.id = a.member_id
            WHERE a.status IN ('Assigned', 'Served') ORDER BY m.full_name`).forEach((a) => {
            const post = posts.get(Number(a.event_role_id));
            if (post) post.people.push({ name: window.BoardCore.niceName(a.full_name), stands: a.assignment_type === 'Replacement', served: a.status === 'Served' });
        });
        const byEvent = new Map();
        posts.forEach((p) => {
            p.open = Math.max(0, p.need - p.people.length);
            byEvent.set(p.event, (byEvent.get(p.event) || []).concat(p));
        });
        const today = DB.today();
        return DB.all(`SELECT id, event_type, event_date, start_time, venue FROM events WHERE status <> 'Cancelled' ORDER BY event_date, start_time, id`).map((e, i) => {
            const list = byEvent.get(Number(e.id)) || [];
            const day = App.formatDate(e.event_date, 'short');
            const row = {
                key: 'e' + e.id, id: Number(e.id), order: i, date: e.event_date, past: e.event_date < today, posts: list, missing: list.reduce((n, p) => n + p.open, 0),
                name: [day, App.formatDate(e.start_time, 'time')].filter(Boolean).join(' · '), about: [e.event_type, e.venue].filter(Boolean).join(' · '),
            };
            row.words = [row.name, row.about].concat(list.flatMap((p) => [p.post].concat(p.people.map((x) => x.name)))).join(' ').toLowerCase();
            return row;
        });
    }

    const planWords = () => plan.q.toLowerCase().split(/\s+/).filter(Boolean);

    /** Coming services from the nearest one, past services from the latest one. */
    function shownPlan() {
        const words = planWords();
        const way = (plan.down ? -1 : 1) * (plan.show === 'past' && plan.sort === 'date' ? -1 : 1);
        return plan.rows.filter((x) => PLAN_SHOW[plan.show][1](x) && words.every((w) => x.words.includes(w)))
            .sort((a, b) => (plan.sort === 'date' ? a.order - b.order : a.missing - b.missing) * way || a.order - b.order);
    }

    /** The posts most services on this page have get a column; the others share the last one. */
    function planColumns(rows) {
        const seen = new Map();
        rows.forEach((x) => new Set(x.posts.map((p) => p.post)).forEach((post) => {
            const c = seen.get(post) || { post, times: 0, order: x.posts.find((p) => p.post === post).order };
            c.times += 1;
            seen.set(post, c);
        }));
        const max = narrow.matches ? 4 : 6;
        const all = Array.from(seen.values()).sort((a, b) => b.times - a.times || a.order - b.order);
        const own = all.length > max ? all.slice(0, max - 1) : all;
        return { own: own.sort((a, b) => a.order - b.order).map((c) => c.post), rest: all.length > max };
    }

    /** Who serves on these posts of one service. */
    function planCell(x, posts, named) {
        if (!posts.length) return '<span class="dt-plan-no">–</span>';
        const words = planWords();
        const nameHtml = (m) => {
            const mark = words.some((w) => m.name.toLowerCase().includes(w));
            const parts = m.name.split(' ');
            /* The check stays beside the last word of the name. */
            const name = m.served ? `${esc(parts.slice(0, -1).join(' '))} <span class="dt-plan-served" title="Served">${esc(parts[parts.length - 1])}${icon('check')}<span class="sr-only"> Served</span></span>` : esc(m.name);
            return `<li>${mark ? `<mark>${name}</mark>` : name}${m.stands ? ' <small>Replacement</small>' : ''}</li>`;
        };
        return posts.map((p) => `${named ? `<small>${esc(p.post)}</small>` : ''}<ul>${p.people.map(nameHtml).join('')}
            ${p.open ? `<li>${x.past ? `<span class="dt-plan-no">${p.open} open</span>` : `<a class="dt-plan-open" href="${esc(link('assignments/index', { event_id: x.id }))}">${p.open} open<span class="sr-only">: assign ${esc(p.post)}, ${esc(x.name)}</span></a>`}</li>` : ''}</ul>`).join('');
    }

    function planRow(x, columns) {
        const { own, rest } = columns;
        const span = own.length + (rest ? 1 : 0);
        const cells = x.posts.length ? own.map((post) => `<td>${planCell(x, x.posts.filter((p) => p.post === post))}</td>`).join('') + (rest ? `<td>${planCell(x, x.posts.filter((p) => !own.includes(p.post)), true)}</td>` : '')
            : (span ? `<td colspan="${span}">${x.past ? '<span class="dt-plan-no">No posts</span>' : `No posts yet. <a class="dt-plan-open" href="${esc(link('event_roles/index', { event_id: x.id }))}">Set up posts</a>`}</td>` : '');
        const state = !x.posts.length ? App.pill('No posts', 'muted') : (x.missing ? App.pill(`${x.missing} open`, x.past ? 'muted' : 'warn') : App.pill('Complete', 'ok'));
        return `<tr data-key="${x.key}"${x.id === plan.chosen ? ' class="is-picked"' : ''}>
            <th scope="row"><a class="dt-plan-when" href="${esc(planLink(x.id))}" data-replace data-dt-main${x.id === plan.chosen ? ' aria-current="true"' : ''}>${esc(x.name)}<small>${esc(x.about)}</small></a></th>${cells}<td>${state}</td>
            <td class="dt-act"><button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td></tr>`;
    }

    function drawPlan() {
        const table = document.querySelector('.dt-plan table');
        if (!table) return;
        const all = shownPlan();
        const pages = Math.max(1, Math.ceil(all.length / PLAN_PAGE));
        plan.page = Math.min(plan.page, pages - 1);
        const from = plan.page * PLAN_PAGE;
        const rows = all.slice(from, from + PLAN_PAGE);
        const columns = planColumns(rows);
        table.tHead.innerHTML = `<tr>${sortHead([['date', 'Service']], plan.sort, plan.down)}${columns.own.map((post) => `<th scope="col"><span class="dt-clip" title="${esc(post)}">${esc(post)}</span></th>`).join('')}${columns.rest ? '<th scope="col">Other posts</th>' : ''}${sortHead([['places', 'Places']], plan.sort, plan.down)}<th scope="col"><span class="sr-only">Actions</span></th></tr>`;
        const none = plan.q ? 'No service matches this search.' : { coming: 'No coming services.', open: 'Every coming service is complete.', past: 'No past services yet.' }[plan.show];
        table.tBodies[0].innerHTML = rows.map((x) => planRow(x, columns)).join('')
            || `<tr class="dt-none"><td colspan="3"><p>${none}</p>${plan.q || plan.show !== 'coming' ? '<button type="button" class="button-secondary" data-dt-clear>Show coming services</button>' : '<a class="button-secondary" href="#/events/create">Create event</a>'}</td></tr>`;
        document.querySelectorAll('.dt-plan [data-dt-show]').forEach((el) => {
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === plan.show));
            el.querySelector('b').textContent = plan.rows.filter(PLAN_SHOW[el.dataset.dtShow][1]).length;
        });
        document.querySelector('.dt-plan .dt-count').textContent = `${all.length} ${all.length === 1 ? 'service' : 'services'} shown`;
        drawPager(plan.page, pages, PLAN_PAGE, rows.length, all.length);
    }

    /** A service that was just chosen elsewhere (a link, the switcher) must be in the table. */
    function revealPlan() {
        const x = plan.rows.find((row) => row.id === plan.chosen);
        if (!x) return;
        if (!shownPlan().includes(x)) Object.assign(plan, { q: '', show: x.past ? 'past' : 'coming' });
        plan.page = Math.floor(shownPlan().indexOf(x) / PLAN_PAGE);
    }

    function drawSchedule(again) {
        const main = document.getElementById('main-content');
        if (!main || notHereYet(main)) return;
        main.classList.add('dt-page');
        const bar = main.querySelector('.event-bar');
        const chosen = bar ? Number(bar.dataset.eventBar) || 0 : 0;
        const rows = readPlan();
        if (!bar || !rows.length || (chosen && !rows.some((x) => x.id === chosen))) return; /* no events yet, or a cancelled one: the app says what to do */
        if (!again) Object.assign(plan, { q: '', show: 'coming', sort: 'date', down: false, page: 0, at: null });
        const moved = !again || chosen !== plan.chosen || plan.link !== location.hash;
        Object.assign(plan, { rows, chosen, link: location.hash });
        if (moved) revealPlan();

        const x = rows.find((row) => row.id === chosen);
        const need = x ? x.posts.reduce((n, p) => n + Math.max(p.need, p.people.length), 0) : 0;
        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-plan screen-only';
        wrap.innerHTML = `
    <div class="dt-tools"><div class="dt-progress">${need ? `<strong>${x.missing ? `${need - x.missing} of ${need} places filled` : `All ${need} places are filled`}</strong><span class="dt-bar" aria-hidden="true"><i style="width:${Math.round((need - x.missing) / need * 100)}%"></i></span>` : (x ? '<strong>No posts yet</strong>' : '')}</div><div class="dt-tools-end"></div></div>
    <section class="card dt-table" aria-label="Services and who serves">
        <div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search name, post or date</span><input type="search" placeholder="Search name, post or date" autocomplete="off" value="${esc(plan.q)}"></label>
            <div class="dt-chips" role="group" aria-label="Show">${Object.entries(PLAN_SHOW).map(([key, [label]]) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`).join('')}</div>
            <span class="sr-only dt-count" role="status"></span></div>
        <table aria-label="Services and who serves"><thead></thead><tbody></tbody></table>
        ${PAGER}
        <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> choose <span>Right-click a service for more</span></p>
    </section>`;
        wrap.querySelector('.dt-tools').prepend(bar);
        const end = wrap.querySelector('.dt-tools-end');
        const send = main.querySelector('.ops-send');
        if (send) end.append(...Array.from(send.children).reverse());
        else {
            const empty = main.querySelector('.empty-state');
            const action = empty && empty.querySelector('a');
            if (action) { action.className = 'button'; end.append(action); }
            if (empty) empty.remove();
        }
        moveMenu(end);
        main.querySelector('.page-header').after(wrap);
        drawPlan();
        focusPlan(plan.at);
        if (plan.print) {
            const print = plan.print === chosen && wrap.querySelector('[data-ops-print]');
            plan.print = 0;
            if (print) print.click();
        }
    }

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const tr = target.closest('.dt-plan tbody tr[data-key]');
        plan.at = tr ? tr.dataset.key : (target.matches('.dt-plan .dt-search input') ? 'search' : null);
    });
    function focusPlan(at) {
        const el = at && document.querySelector(at === 'search' ? '.dt-plan .dt-search input' : `.dt-plan tr[data-key="${at}"] [data-dt-main]`);
        if (!el) return;
        el.focus({ preventScroll: true });
        if (at === 'search') el.setSelectionRange(el.value.length, el.value.length);
    }

    function movePlan(target, step) {
        const all = Array.from(document.querySelectorAll('.dt-plan tbody [data-dt-main]'));
        const tr = target.closest('tr');
        const next = all[tr ? all.findIndex((el) => tr.contains(el)) + step : (step > 0 ? 0 : all.length - 1)];
        if (next) next.focus();
        return true;
    }

    const planItems = (x) => (x.posts.length ? menuButton(`data-ops-share="${x.id}"`, 'share', 'Share') + menuButton(`data-ops-copy="${x.id}"`, 'copy', 'Copy') + menuButton(`data-dt-print="${x.id}"`, 'print', 'Print or PDF') : '')
        + menuLink('#/assignments/index?event_id=' + x.id, 'assignments', 'Open Assignments') + menuLink('#/attendance/index?event_id=' + x.id, 'check', 'Open Attendance') + menuLink('#/events/view?id=' + x.id, 'calendar', 'Event details');

    document.addEventListener('click', (event) => {
        if (!onPlan()) return;
        const t = event.target;
        let el;
        if ((el = t.closest('[data-dt-show]'))) { Object.assign(plan, { show: el.dataset.dtShow, page: 0 }); drawPlan(); }
        else if ((el = t.closest('[data-dt-sort]'))) {
            const key = el.dataset.dtSort;
            Object.assign(plan, { down: plan.sort === key ? !plan.down : key === 'places', sort: key, page: 0 });
            drawPlan();
            document.querySelector(`.dt-plan [data-dt-sort="${key}"]`).focus();
        } else if ((el = t.closest('[data-dt-page]'))) {
            plan.page += Number(el.dataset.dtPage);
            drawPlan();
            if (el.disabled) document.querySelector('.dt-pager button:not(:disabled)').focus();
        } else if (t.closest('[data-dt-clear]')) {
            Object.assign(plan, { q: '', show: 'coming', page: 0 });
            const input = document.querySelector('.dt-search input');
            input.value = '';
            drawPlan();
            input.focus();
        } else if ((el = t.closest('[data-dt-print]'))) {
            /* The app prints the service on its page: choose it first. */
            const id = Number(el.dataset.dtPrint);
            if (id === plan.chosen) document.querySelector('.dt-tools [data-ops-print]').click();
            else { plan.print = id; App.navigate('schedule/index?event_id=' + id, { replace: true }); }
        } else if ((el = t.closest('.dt-plan tbody tr[data-key]')) && !t.closest('a, button') && !String(getSelection())) {
            const main = el.querySelector('[data-dt-main]');
            main.focus({ preventScroll: true });
            main.click();
        }
    });

    document.addEventListener('input', (event) => {
        if (!event.target.matches('.dt-plan .dt-search input')) return;
        Object.assign(plan, { q: event.target.value, page: 0 });
        drawPlan();
    });
    narrow.addEventListener('change', () => { if (onPlan()) drawPlan(); });

    /* ----------------------------------------------- forms in the panel */

    /*
     * New event, Edit event, Add member and Edit member: the app's own form lies in the panel beside the list. Its checks,
     * kept drafts and "leave without saving?" stay the app's. Until it is closed, the rows only open other pages.
     */
    const formKind = (path) => (/^(events|members)\/(create|edit)$/.test(path) ? path.split('/')[1] : '');
    const formAt = { hash: '', id: '' };

    function formPanel(main, name) {
        const panel = document.createElement('aside');
        panel.className = 'card dt-panel dt-form is-on';
        panel.setAttribute('aria-label', name);
        panel.innerHTML = `<header><div class="dt-panel-top"></div><button type="button" class="button-icon button-ghost" data-dt-close aria-label="Cancel" title="Cancel (Esc)">${icon('x')}</button></header><div class="dt-panel-body"></div>`;
        const menu = document.createElement('div');
        moveMenu(menu);
        panel.querySelector('[data-dt-close]').before(menu.firstElementChild || '');
        panel.querySelector('.dt-panel-top').append(main.querySelector('.page-header'));
        panel.querySelector('.dt-panel-body').append(...main.childNodes);
        /* A computer has one way to choose a picture: from its files. */
        const camera = panel.querySelector('.photo-button:has(input[capture])');
        if (camera) {
            camera.hidden = true;
            panel.querySelector('.photo-button:not([hidden]) > span').textContent = 'Choose a picture';
        }
        return panel;
    }

    /** The first thing to correct, the field that was being filled in, or the first field. */
    function focusForm(panel) {
        const fields = 'input:not([type="hidden"], [type="file"]), select, textarea';
        const wrong = panel.querySelector('[aria-invalid="true"]');
        const el = wrong ? (wrong.matches(fields) ? wrong : wrong.querySelector(fields) || wrong)
            : (formAt.hash === location.hash && panel.querySelector(`#${CSS.escape(formAt.id)}`)) || panel.querySelector(fields);
        if (!el) return;
        el.focus({ preventScroll: true });
        (el.closest('.field') || el).scrollIntoView({ block: 'nearest' });
    }
    document.addEventListener('focusin', ({ target }) => { if (target.id && target.closest('.dt-form form')) Object.assign(formAt, { hash: location.hash, id: target.id }); });

    /** Esc and ×: the same as the Cancel button, so typed text is not lost without a question. */
    function cancelForm() {
        const cancel = document.querySelector('.dt-form [data-cancel]');
        if (cancel) cancel.click();
        return !!cancel;
    }

    /* A form opens and closes without moving the list. */
    document.addEventListener('click', ({ target }) => {
        const list = target.closest('.dt-crew') ? crew : (target.closest('.dt-events') ? dates : null);
        if (list && target.closest('a, [data-cancel], [type="submit"]')) list.y = window.scrollY;
    }, true);

    /* --------------------------------------------------------- Members */

    /*
     * One table for members/index and members/view: on members/view the app's own page of the member (contact, numbers,
     * history, ⋮ actions) lies in the panel beside it.
     */
    const crew = { rows: [], chosen: 0, form: '', q: '', show: 'Active', gender: '', sort: 'name', down: false, page: 0, ticked: new Set(), last: 0, at: null, go: '', y: null, link: '', tops: { id: 0, y: 0 } };
    const CREW_PAGE = 20;
    const CREW_COLUMNS = [['name', 'Member'], ['phone', 'Phone'], ['times', 'Served'], ['served', 'Last served'], ['coming', 'Next post']];
    const onCrew = () => !!document.querySelector('.dt-crew');
    const crewRow = (id) => crew.rows.find((x) => x.id === id);

    function readCrew() {
        const posts = new Map();
        DB.all(`SELECT a.member_id, e.event_date, r.role_name FROM assignments a INNER JOIN events e ON e.id = a.event_id
                INNER JOIN event_roles er ON er.id = a.event_role_id INNER JOIN roles r ON r.id = er.role_id
            WHERE a.status = 'Assigned' AND e.status NOT IN ('Completed', 'Cancelled') AND e.event_date >= :today
            ORDER BY e.event_date, e.start_time, er.display_order, a.id`, { today: DB.today() })
            .forEach((a) => posts.set(Number(a.member_id), (posts.get(Number(a.member_id)) || []).concat(a)));
        return DB.all(`SELECT m.id, m.full_name, m.member_code, m.gender, m.phone, m.status, p.updated_at AS photo_updated_at,
                (SELECT COUNT(*) FROM service_records sr WHERE sr.member_id = m.id) AS times,
                (SELECT MAX(e.event_date) FROM service_records sr INNER JOIN events e ON e.id = sr.event_id WHERE sr.member_id = m.id) AS served
            FROM members m LEFT JOIN member_photos p ON p.member_id = m.id ORDER BY m.full_name, m.id`).map((m, order) => {
            const next = posts.get(Number(m.id)) || [];
            return {
                key: 'm' + m.id, id: Number(m.id), member: Number(m.id), order, name: m.full_name, face: App.memberAvatar(m, 'small'), about: [m.member_code, m.gender].filter(Boolean).join(' · '),
                gender: m.gender || '', status: m.status, number: m.phone || '', phone: String(m.phone || '').replace(/[^\d+]/g, ''), times: Number(m.times) || 0, served: m.served || '',
                coming: next.length ? next[0].event_date : '', post: next.length ? next[0].role_name : '', more: Math.max(0, next.length - 1),
                words: [m.full_name, m.member_code, m.phone].concat(next.map((a) => a.role_name)).filter(Boolean).join(' ').toLowerCase(),
            };
        });
    }

    function shownCrew() {
        const words = crew.q.toLowerCase().split(/\s+/).filter(Boolean);
        const { sort: key, down } = crew;
        const way = down ? -1 : 1;
        /* Someone who was just marked inactive stays in the list as long as their page is open. */
        return crew.rows.filter((x) => (crew.show === 'All' || x.status === crew.show || x.id === crew.chosen) && (!crew.gender || x.gender === crew.gender) && words.every((w) => x.words.includes(w)))
            .sort((a, b) => (key === 'name' ? (a.order - b.order) * way : key === 'times' ? (a.times - b.times) * way
                : Number(!a[key]) - Number(!b[key]) || a[key].localeCompare(b[key]) * way) || a.order - b.order);
    }
    const crewPage = () => shownCrew().slice(crew.page * CREW_PAGE, (crew.page + 1) * CREW_PAGE);

    const crewHtml = (x) => `<tr data-key="${x.key}" class="${x.id === crew.chosen ? 'is-chosen' : ''}${crew.ticked.has(x.id) ? ' is-picked' : ''}">
            <td class="dt-tick"><label><input type="checkbox" data-dt-tick="${x.id}"${crew.ticked.has(x.id) ? ' checked' : ''}><span class="sr-only">Select ${esc(x.name)}</span></label></td>
            <th scope="row"><a class="dt-usher" href="${esc(link('members/view', { id: x.id }))}"${crew.chosen ? ' data-replace' : ''} data-dt-main${x.id === crew.chosen ? ' aria-current="true"' : ''}>${x.face}<span><span class="dt-clip" title="${esc(x.name)}">${esc(x.name)}</span><small>${esc(x.about)}</small></span></a>${x.status === 'Active' ? '' : App.statusPill(x.status)}</th>
            <td class="dt-phone">${esc(x.number)}</td><td class="dt-times">${x.times}×</td><td>${x.served ? esc(App.formatDate(x.served, 'short')) : '<span class="dt-plan-no">Not yet</span>'}</td>
            <td>${x.coming ? `${esc(App.formatDate(x.coming, 'short'))}<small class="dt-clip" title="${esc(x.post)}${x.more ? ` and ${x.more} more` : ''}">${esc(x.post)}${x.more ? ` and ${x.more} more` : ''}</small>` : ''}</td>
            <td class="dt-act"><a class="button-icon button-ghost dt-quiet" href="#/chats/view?with=m${x.id}" aria-label="Message ${esc(x.name)}" title="Message">${icon('message')}</a><button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td></tr>`;

    function drawCrew() {
        const table = document.querySelector('.dt-crew table');
        if (!table) return;
        const all = shownCrew();
        const pages = Math.max(1, Math.ceil(all.length / CREW_PAGE));
        crew.page = Math.min(crew.page, pages - 1);
        const rows = crewPage();
        table.tHead.innerHTML = `<tr><th scope="col" class="dt-tick"><label><input type="checkbox" data-dt-tick-all><span class="sr-only">Select everyone on this page</span></label></th>${sortHead(CREW_COLUMNS, crew.sort, crew.down)}<th scope="col"><span class="sr-only">Actions</span></th></tr>`;
        table.tBodies[0].innerHTML = rows.map(crewHtml).join('')
            || '<tr class="dt-none"><td colspan="7"><p>No matching members. Try another name or code.</p><button type="button" class="button-secondary" data-dt-clear>Show everyone</button></td></tr>';
        document.querySelectorAll('.dt-crew [data-dt-show]').forEach((el) => {
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === crew.show));
            el.querySelector('b').textContent = crew.rows.filter((x) => el.dataset.dtShow === 'All' || x.status === el.dataset.dtShow).length;
        });
        document.querySelector('.dt-crew select').value = crew.gender;
        document.querySelector('.dt-crew .dt-count').textContent = `${all.length} ${all.length === 1 ? 'member' : 'members'} shown`;
        drawPager(crew.page, pages, CREW_PAGE, rows.length, all.length);
        drawCrewPicked();
    }

    function drawCrewPicked() {
        const rows = crewPage();
        const on = rows.filter((x) => crew.ticked.has(x.id)).length;
        Object.assign(document.querySelector('.dt-crew [data-dt-tick-all]'), { checked: !!on && on === rows.length, indeterminate: on > 0 && on < rows.length });
        const bar = document.querySelector('.dt-crew .dt-picked');
        const picked = crew.rows.filter((x) => crew.ticked.has(x.id));
        bar.hidden = !picked.length;
        document.querySelector('.dt-crew .dt-table-tools').classList.toggle('is-under', !!picked.length);
        const forms = [['Inactive', 'Active', 'Mark inactive'], ['Active', 'Inactive', 'Make active']].map(([status, from, label]) => {
            const list = picked.filter((x) => x.status === from);
            if (!list.length) return '';
            const busy = list.filter((x) => x.coming);
            const names = busy.map((x) => x.name.split(',').reverse().join(' ').trim());
            const ask = status === 'Active' ? '' : ` data-confirm="${esc(busy.length ? `${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ')} still ${busy.length === 1 ? 'has' : 'have'} upcoming posts. You can find a replacement right after.` : 'Their history is kept, and you can make them active again at any time.')}" data-confirm-title="Mark ${list.length} ${list.length === 1 ? 'member' : 'members'} inactive?" data-confirm-ok="Mark inactive"`;
            return `<form method="post" data-action="members/mark_many"${ask}>${hidden({ status, members: list.map((x) => x.id).join(','), back: crew.chosen || '' })}<button type="submit" class="button-secondary" data-busy-label="Saving…">${label}</button></form>`;
        }).join('');
        bar.innerHTML = picked.length ? `<strong role="status">${picked.length} selected</strong>${forms}<button type="button" class="button-ghost" data-dt-untick>Clear</button>` : '';
    }

    /** The app's page of the member, in the panel. */
    function crewPanel(main) {
        const panel = document.createElement('aside');
        panel.className = 'card dt-panel';
        panel.setAttribute('aria-label', 'Member');
        if (!crew.chosen) {
            panel.innerHTML = `<div class="dt-hint">${icon('user')}<p>Choose a member to see their history, message them or edit them.</p></div>`;
            return panel;
        }
        panel.classList.add('is-on');
        panel.innerHTML = `<header><div class="dt-panel-top"></div><a class="button-icon button-ghost" href="${esc(link('members/edit', { id: crew.chosen }))}" aria-label="Edit member" title="Edit">${icon('edit')}</a><button type="button" class="button-icon button-ghost" data-dt-close aria-label="Close" title="Close (Esc)">${icon('x')}</button></header><div class="dt-panel-body" tabindex="0" role="region" aria-label="Member details"></div>`;
        const menu = document.createElement('div');
        moveMenu(menu);
        panel.querySelector('[data-dt-close]').before(menu.firstElementChild || '');
        panel.querySelector('.dt-panel-top').append(main.querySelector('.profile-head'));
        const body = panel.querySelector('.dt-panel-body');
        body.append(...main.childNodes);
        /* Text messages are sent from a phone. */
        body.querySelectorAll('a[href^="smsto:"]').forEach((el) => el.remove());
        body.addEventListener('scroll', () => { crew.tops = { id: crew.chosen, y: body.scrollTop }; }, { passive: true });
        return panel;
    }

    function drawMembers(path, again) {
        const main = document.getElementById('main-content');
        const form = formKind(path);
        if (!main || (!form && notHereYet(main))) return;
        const viewing = path === 'members/view';
        if ((viewing && !main.querySelector('.profile-head')) || (form && !main.querySelector('form[data-guard]'))) return;
        main.classList.add('dt-page');
        const rows = readCrew();
        if (!rows.length) return; /* the app says how to add the first members */
        const chosen = viewing || form === 'edit' ? Number(App.currentRoute().query.id) || 0 : 0;
        if (!again) Object.assign(crew, { q: '', show: 'Active', gender: '', sort: 'name', down: false, page: 0, ticked: new Set(), last: 0, at: null, go: '', y: null });
        const moved = chosen !== crew.chosen || !again;
        /* After a form, the keyboard is back where it came from. */
        if (crew.form && !form) crew.at = chosen ? { key: 'm' + chosen } : { create: true };
        Object.assign(crew, { rows, chosen, form });
        if (form) crew.ticked.clear();
        crew.ticked.forEach((id) => { if (!crewRow(id)) crew.ticked.delete(id); });
        if (!viewing && !form && (!again || (crew.link !== location.hash && location.hash.includes('?')))) {
            /* A link can bring its own search or filter: the app has read it. */
            const chip = main.querySelector('[data-filter-chip][aria-pressed="true"]');
            if (chip) crew.show = chip.dataset.filterChip.replace('status=', '');
            const typed = document.getElementById('member-search');
            if (typed && typed.value) crew.q = typed.value;
        }
        crew.link = location.hash;
        if (chosen && moved) {
            if (!shownCrew().some((x) => x.id === chosen)) Object.assign(crew, { q: '', gender: '' });
            crew.page = Math.floor(shownCrew().findIndex((x) => x.id === chosen) / CREW_PAGE);
        }

        if (viewing || form) {
            /* One page now: the title and the way back are those of the list. */
            const up = document.querySelector('.topbar-up');
            if (up) up.remove();
            document.querySelector('.topbar-title').textContent = 'Members';
        } else main.querySelectorAll('.members-tools, .members-count, .member-list, .page-primary').forEach((el) => el.remove());
        const panel = form ? formPanel(main, form === 'edit' ? 'Edit member' : 'Add member') : crewPanel(main);
        if (!viewing && !form) document.querySelectorAll('.topbar-more, #overflow-menu').forEach((el) => el.remove());

        const wrap = document.createElement('div');
        wrap.className = `dt-board dt-crew${form ? ' is-form' : ''}`;
        const chip = (key, label) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`;
        const active = rows.filter((x) => x.status === 'Active').length;
        wrap.innerHTML = `
    <div class="dt-tools"><strong class="dt-swap-title">${active} active ${active === 1 ? 'member' : 'members'}</strong><div class="dt-tools-end">
        <a class="button-secondary" href="#/rotation/import">Import rotation history</a><a class="button-secondary" href="#/members/import">Import from CSV</a><a class="button" href="#/members/create">${icon('plus')}<span>Add member</span></a></div></div>
    <div class="dt-columns"><section class="card dt-table" aria-label="Members">
        <div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search name, code or phone</span><input type="search" placeholder="Name or code" autocomplete="off" value="${esc(crew.q)}"></label>
            <div class="dt-chips" role="group" aria-label="Show">${chip('Active', 'Active')}${chip('Inactive', 'Inactive')}${chip('All', 'All')}</div>
            <select aria-label="Gender"><option value="">Everyone</option><option>Male</option><option>Female</option></select>
            <span class="sr-only dt-count" role="status"></span><div class="dt-picked" hidden></div></div>
        <table aria-label="Members"><thead></thead><tbody></tbody></table>
        ${PAGER}
        <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> open <kbd>Esc</kbd> close <span>Right-click a member for more</span></p>
    </section></div>`;
        wrap.querySelector('.dt-columns').append(panel);
        const header = main.querySelector('.page-header');
        if (header) header.after(wrap);
        else main.append(wrap);
        drawCrew();
        const body = panel.querySelector('.dt-panel-body');
        if (body && !form && crew.tops.id === chosen) body.scrollTop = crew.tops.y;
        if (crew.y !== null) window.scrollTo(0, crew.y);
        crew.y = null;
        if (form) focusForm(panel);
        else if (crew.go === 'panel' && chosen) panel.querySelector('.dt-panel-body :is(a, button)').focus({ preventScroll: true });
        else focusCrew(crew.at);
        crew.go = '';
    }

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const tr = target.closest('.dt-crew tbody tr[data-key]');
        crew.at = tr ? { key: tr.dataset.key, tick: target.matches('[data-dt-tick]') } : (target.matches('.dt-crew .dt-search input') ? { search: true } : null);
    });
    function focusCrew(at) {
        if (!at) return;
        const el = document.querySelector(at.create ? '.dt-crew .dt-tools-end .button' : at.search ? '.dt-crew .dt-search input' : `.dt-crew tr[data-key="${at.key}"] ${at.tick ? '[data-dt-tick]' : '[data-dt-main]'}`);
        if (!el) return;
        el.focus({ preventScroll: true });
        if (at.search) el.setSelectionRange(el.value.length, el.value.length);
    }

    function moveCrew(target, step) {
        const all = Array.from(document.querySelectorAll('.dt-crew tbody tr[data-key]'));
        const tr = target.closest('tr');
        const next = all[tr ? all.indexOf(tr) + step : (step > 0 ? 0 : all.length - 1)];
        if (next) next.querySelector(target.matches('[data-dt-tick]') ? '[data-dt-tick]' : '[data-dt-main]').focus();
        return true;
    }

    /** Esc: the selection first, then the panel. */
    function stopCrew(target) {
        if (target.closest('.dt-search') && crew.q) return false; /* clears the search, as in any search field */
        if (crew.form) return cancelForm();
        if (crew.ticked.size) { crew.ticked.clear(); drawCrew(); focusCrew(crew.at); return true; }
        if (!crew.chosen) return false;
        crew.at = { key: 'm' + crew.chosen };
        crew.y = window.scrollY;
        App.navigate('members/index', { replace: true });
        return true;
    }

    const crewItems = (x) => menuLink('#/members/view?id=' + x.id, 'user', 'Open profile') + menuLink('#/chats/view?with=m' + x.id, 'message', 'Message')
        + (x.phone.length > 2 ? menuLink('tel:' + x.phone, 'phone', 'Call') : '') + menuLink('#/members/edit?id=' + x.id, 'edit', 'Edit member')
        + (x.status === 'Active' ? menuButton(`data-dt-status="${x.id}"`, 'x', 'Mark inactive', ' is-danger') : menuButton(`data-dt-status="${x.id}"`, 'check', 'Make active'));

    /** The same form and question as in the ⋮ menu of the member's page. */
    function changeStatus(id) {
        const x = crewRow(id);
        const { upcomingPosts, upcomingSentence, firstName } = App.MemberTools;
        const posts = upcomingPosts(id);
        const form = document.createElement('form');
        form.method = 'post';
        form.hidden = true;
        form.dataset.action = x.status === 'Active' ? 'members/delete' : 'members/activate';
        if (x.status === 'Active') {
            Object.assign(form.dataset, { confirm: posts.length ? `${upcomingSentence(x.name, posts)} You can find a replacement right after.` : 'Their history is kept, and you can make them active again at any time.',
                confirmTitle: `Mark ${firstName(x.name)} inactive?`, confirmOk: 'Mark inactive' });
        }
        form.innerHTML = `${hidden({ id })}<button type="submit">Save</button>`;
        document.querySelector('.dt-crew').append(form);
        form.requestSubmit(form.querySelector('button'));
    }

    route('members/mark_many', ({ post }) => {
        const status = post && post.status === 'Active' ? 'Active' : 'Inactive';
        const ids = post ? String(post.members).split(',').map(Number).filter(Boolean) : [];
        const back = post && Number(post.back) ? 'members/view?id=' + Number(post.back) : 'members/index';
        const list = ids.filter((id) => { const now = DB.value('SELECT status FROM members WHERE id = :id', { id }); return now && now !== status; });
        if (!list.length) return redirect(back);
        App.undoPoint(status === 'Active' ? 'Make active' : 'Mark inactive');
        DB.transaction(() => list.forEach((id) => DB.run('UPDATE members SET status = :status WHERE id = :id', { status, id })));
        crew.ticked.clear();
        const posts = status === 'Active' ? 0 : list.reduce((n, id) => n + App.MemberTools.upcomingPosts(id).length, 0);
        setFlash('success', `${list.length} ${list.length === 1 ? 'member is' : 'members are'} now ${status.toLowerCase()}.${posts ? ` Replace them on ${posts} upcoming ${posts === 1 ? 'post' : 'posts'}.` : ''}`, { undo: true });
        return redirect(back);
    }, { post: true });

    document.addEventListener('click', (event) => {
        if (!onCrew()) return;
        const t = event.target;
        let el;
        if ((el = t.closest('[data-dt-show]'))) { Object.assign(crew, { show: el.dataset.dtShow, page: 0 }); drawCrew(); }
        else if ((el = t.closest('[data-dt-sort]'))) {
            const key = el.dataset.dtSort;
            Object.assign(crew, { down: crew.sort === key ? !crew.down : false, sort: key, page: 0 });
            drawCrew();
            document.querySelector(`.dt-crew [data-dt-sort="${key}"]`).focus();
        } else if ((el = t.closest('[data-dt-page]'))) { crew.page += Number(el.dataset.dtPage); drawCrew(); }
        else if (t.closest('[data-dt-clear]')) {
            Object.assign(crew, { q: '', show: 'All', gender: '', page: 0 });
            const input = document.querySelector('.dt-search input');
            input.value = '';
            drawCrew();
            input.focus();
        } else if (t.closest('[data-dt-close]')) stopCrewPanel();
        else if ((el = t.closest('[data-dt-status]'))) changeStatus(Number(el.dataset.dtStatus));
        else if (t.closest('[data-dt-untick]')) { crew.ticked.clear(); drawCrew(); }
        else if ((el = t.closest('[data-dt-tick-all]'))) {
            crewPage().forEach((x) => crew.ticked[el.checked ? 'add' : 'delete'](x.id));
            drawCrew();
            document.querySelector('[data-dt-tick-all]').focus();
        } else if ((el = t.closest('[data-dt-tick]'))) {
            const id = Number(el.dataset.dtTick);
            const ids = crewPage().map((x) => x.id);
            const [from, to] = [ids.indexOf(crew.last), ids.indexOf(id)].sort((a, b) => a - b);
            /* Shift takes everyone in between. */
            (event.shiftKey && from >= 0 ? ids.slice(from, to + 1) : [id]).forEach((x) => {
                crew.ticked[el.checked ? 'add' : 'delete'](x);
                const tr = document.querySelector(`.dt-crew tr[data-key="m${x}"]`);
                tr.classList.toggle('is-picked', el.checked);
                tr.querySelector('[data-dt-tick]').checked = el.checked;
            });
            crew.last = id;
            drawCrewPicked();
        } else if ((el = t.closest('.dt-crew tbody tr[data-key]')) && !t.closest('a, button, label') && !String(getSelection())) {
            const main = el.querySelector('[data-dt-main]');
            main.focus({ preventScroll: true });
            crew.go = 'row';
            main.click();
        }
    });
    function stopCrewPanel() {
        crew.ticked.clear();
        stopCrew(document.body);
    }

    /* Opening a member keeps the list where it is; with Enter the keyboard goes on in the panel. */
    document.addEventListener('click', (event) => {
        const el = event.target.closest('.dt-crew [data-dt-main]');
        if (!el) return;
        crew.y = window.scrollY;
        if (!crew.go) crew.go = event.detail === 0 ? 'panel' : 'row';
    }, true);

    document.addEventListener('input', (event) => {
        if (event.target.matches('.dt-crew .dt-search input')) Object.assign(crew, { q: event.target.value, page: 0 });
        else if (event.target.matches('.dt-crew .dt-table-tools select')) Object.assign(crew, { gender: event.target.value, page: 0 });
        else return;
        drawCrew();
    });

    /* ---------------------------------------------------------- Events */

    /*
     * One table for events/index and events/view, as on Members: on events/view the app's own page of the event
     * (when and where, next step, steps, posts and ushers, ⋮ actions) lies in the panel beside it.
     */
    const dates = { rows: [], chosen: 0, form: '', q: '', show: 'upcoming', type: '', sort: 'date', down: false, page: 0, ticked: new Set(), last: 0, at: null, go: '', y: null, link: '', tops: { id: 0, y: 0 } };
    const DATES_PAGE = 15;
    const DATES_COLUMNS = [['date', 'Date'], ['event', 'Event'], ['filled', 'Ushers'], ['state', 'Status']];
    const DATES_SHOW = {
        upcoming: ['Upcoming', (x) => !x.past],
        close: ['Needs closing', (x) => x.past && !x.closed],
        past: ['Past', (x) => x.past],
        all: ['All', () => true],
    };
    const onDates = () => !!document.querySelector('.dt-events');
    const dateRow = (id) => dates.rows.find((x) => x.id === id);

    function readDates() {
        const today = DB.today();
        const { fillByEvent, duplicateDate, addDays, timeRange } = App.EventTools;
        const fill = fillByEvent();
        const people = new Map(DB.all(`SELECT a.event_id, COUNT(DISTINCT a.member_id) AS assigned, COUNT(DISTINCT CASE WHEN t.id IS NULL THEN a.member_id END) AS missing
            FROM assignments a LEFT JOIN attendance t ON t.event_id = a.event_id AND t.member_id = a.member_id
            WHERE a.status IN ('Assigned', 'Served') GROUP BY a.event_id`).map((a) => [Number(a.event_id), a]));
        return DB.all('SELECT id, event_type, event_date, start_time, end_time, venue, status FROM events ORDER BY event_date, start_time, id').map((e, order) => {
            const id = Number(e.id);
            const { posts = 0, required = 0, filled = 0 } = fill.get(id) || {};
            const { assigned = 0, missing = 0 } = people.get(id) || {};
            const closed = e.status === 'Completed' || e.status === 'Cancelled';
            const past = e.event_date < today;
            const isToday = e.event_date === today;
            const again = duplicateDate(e);
            const state = !closed && isToday ? 'Today' : (!closed && past ? 'Needs closing' : e.status);
            const day = App.formatDate(e.event_date, 'short');
            return {
                key: 'e' + id, id, order, name: `${e.event_type}, ${day}`, type: e.event_type, day, time: timeRange(e.start_time, e.end_time), venue: e.venue || '',
                past, closed, cancelled: e.status === 'Cancelled', canClose: !closed && (past || isToday), state,
                pill: state === 'Today' ? App.pill(state, 'info') : (state === 'Needs closing' ? App.pill(state, 'warn') : App.statusPill(state)),
                posts, required, filled, assigned: Number(assigned), missing: Number(missing),
                again: again === addDays(e.event_date, 7) ? 'Duplicate for next week' : `Duplicate for ${App.formatDate(again, 'short')}`,
                words: [e.event_type, e.venue, App.formatDate(e.event_date, 'long'), day, state].filter(Boolean).join(' ').toLowerCase(),
            };
        });
    }

    /** The chosen event stays in the list while its page is open, also when it was just completed. */
    function shownDates() {
        const words = dates.q.toLowerCase().split(/\s+/).filter(Boolean);
        const way = dates.down ? -1 : 1;
        const by = {
            date: (a, b) => a.order - b.order,
            event: (a, b) => a.type.localeCompare(b.type),
            filled: (a, b) => (a.required ? a.filled / a.required : -1) - (b.required ? b.filled / b.required : -1),
            state: (a, b) => a.state.localeCompare(b.state),
        }[dates.sort];
        return dates.rows.filter((x) => (DATES_SHOW[dates.show][1](x) || x.id === dates.chosen) && (!dates.type || x.type === dates.type) && words.every((w) => x.words.includes(w)))
            .sort((a, b) => by(a, b) * way || a.order - b.order);
    }
    const datesPage = () => shownDates().slice(dates.page * DATES_PAGE, (dates.page + 1) * DATES_PAGE);

    /** What comes next is on top for coming services, the latest one for past services: as in the app. */
    function showDates(key) {
        Object.assign(dates, { show: key, sort: 'date', down: key !== 'upcoming', page: 0 });
    }

    function placesHtml(x) {
        if (x.cancelled) return '';
        if (!x.posts) return x.closed ? '<span class="dt-plan-no">No posts</span>' : App.pill('No posts', 'warn');
        const tone = x.filled >= x.required ? 'ok' : (x.filled ? 'some' : 'none');
        return `<span class="dt-seats" data-tone="${tone}"><span>${x.filled} of ${x.required}</span><i aria-hidden="true"><b style="width:${x.required ? Math.round(x.filled / x.required * 100) : 0}%"></b></i></span>`;
    }

    const dateHtml = (x, ticks) => `<tr data-key="${x.key}" class="${x.id === dates.chosen ? 'is-chosen' : ''}${dates.ticked.has(x.id) ? ' is-picked' : ''}${x.cancelled ? ' is-cancelled' : ''}">
            ${ticks ? `<td class="dt-tick">${x.canClose ? `<label><input type="checkbox" data-dt-tick="${x.id}"${dates.ticked.has(x.id) ? ' checked' : ''}><span class="sr-only">Select ${esc(x.name)}</span></label>` : ''}</td>` : ''}
            <th scope="row"><a class="dt-usher" href="${esc(link('events/view', { id: x.id }))}"${dates.chosen ? ' data-replace' : ''} data-dt-main${x.id === dates.chosen ? ' aria-current="true"' : ''}><span>${esc(x.day)}<small>${esc(x.time)}</small></span></a></th>
            <td class="dt-what"><span class="dt-clip" title="${esc(x.type)}">${esc(x.type)}</span><small class="dt-clip" title="${esc(x.venue)}">${esc(x.venue)}</small></td><td>${placesHtml(x)}</td><td>${x.pill}</td>
            <td class="dt-act"><button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td></tr>`;

    function drawDates() {
        const table = document.querySelector('.dt-events table');
        if (!table) return;
        const all = shownDates();
        const pages = Math.max(1, Math.ceil(all.length / DATES_PAGE));
        dates.page = Math.min(dates.page, pages - 1);
        const rows = datesPage();
        /* Only a service that can be closed out can be selected. */
        const ticks = !dates.form && rows.some((x) => x.canClose);
        table.tHead.innerHTML = `<tr>${ticks ? '<th scope="col" class="dt-tick"><label><input type="checkbox" data-dt-tick-all><span class="sr-only">Select every service on this page that can be closed out</span></label></th>' : ''}${sortHead(DATES_COLUMNS, dates.sort, dates.down)}<th scope="col"><span class="sr-only">Actions</span></th></tr>`;
        const plain = !dates.q && !dates.type;
        const none = { upcoming: 'No upcoming events. Create the next service to plan it.', close: 'Every past service is closed out.', past: 'No past events yet.' }[dates.show];
        table.tBodies[0].innerHTML = rows.map((x) => dateHtml(x, ticks)).join('')
            || `<tr class="dt-none"><td colspan="5"><p>${plain && none ? none : 'No matching events. Try another word or filter.'}</p><button type="button" class="button-secondary" data-dt-clear>Show all events</button></td></tr>`;
        document.querySelectorAll('.dt-events [data-dt-show]').forEach((el) => {
            const n = dates.rows.filter(DATES_SHOW[el.dataset.dtShow][1]).length;
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === dates.show));
            el.querySelector('b').textContent = n;
            el.hidden = el.dataset.dtShow === 'close' && !n && dates.show !== 'close';
        });
        const select = document.querySelector('.dt-events select');
        if (select) select.value = dates.type;
        document.querySelector('.dt-events .dt-count').textContent = `${all.length} ${all.length === 1 ? 'event' : 'events'} shown`;
        drawPager(dates.page, pages, DATES_PAGE, rows.length, all.length);
        drawDatesPicked();
    }

    function drawDatesPicked() {
        const open = datesPage().filter((x) => x.canClose);
        const on = open.filter((x) => dates.ticked.has(x.id)).length;
        const every = document.querySelector('.dt-events [data-dt-tick-all]');
        if (every) Object.assign(every, { checked: !!on && on === open.length, indeterminate: on > 0 && on < open.length });
        const picked = dates.rows.filter((x) => dates.ticked.has(x.id));
        const bar = document.querySelector('.dt-events .dt-picked');
        bar.hidden = !picked.length;
        document.querySelector('.dt-events .dt-table-tools').classList.toggle('is-under', !!picked.length);
        if (!picked.length) { bar.innerHTML = ''; return; }
        const missing = picked.filter((x) => x.missing);
        const question = missing.length
            ? `${missing.length === 1 ? `${missing[0].name} still has` : `${missing.length} of them still have`} members without attendance. You can record it later at any time.`
            : 'They stay in the list and in the reports.';
        bar.innerHTML = `<strong role="status">${picked.length} selected</strong>
            <form method="post" data-action="events/complete_many" data-confirm="${esc(question)}" data-confirm-title="Mark ${picked.length} ${picked.length === 1 ? 'event' : 'events'} as completed?" data-confirm-ok="Mark as completed">${hidden({ events: picked.map((x) => x.id).join(','), back: dates.chosen || '' })}<button type="submit" class="button-secondary" data-busy-label="Completing…">Mark as completed</button></form>
            <button type="button" class="button-ghost" data-dt-untick>Clear</button>`;
    }

    /** The app's page of the event, in the panel. */
    function datePanel(main) {
        const panel = document.createElement('aside');
        panel.className = 'card dt-panel';
        panel.setAttribute('aria-label', 'Event');
        if (!dates.chosen) {
            panel.innerHTML = `<div class="dt-hint">${icon('calendar')}<p>Choose an event to see its steps, its posts and who serves.</p></div>`;
            return panel;
        }
        panel.classList.add('is-on');
        panel.innerHTML = `<header><div class="dt-panel-top"></div><a class="button-icon button-ghost" href="${esc(link('events/edit', { id: dates.chosen }))}" aria-label="Edit event" title="Edit">${icon('edit')}</a><button type="button" class="button-icon button-ghost" data-dt-close aria-label="Close" title="Close (Esc)">${icon('x')}</button></header><div class="dt-panel-body" tabindex="0" role="region" aria-label="Event details"></div>`;
        const menu = document.createElement('div');
        moveMenu(menu);
        panel.querySelector('[data-dt-close]').before(menu.firstElementChild || '');
        panel.querySelector('.dt-panel-top').append(main.querySelector('.event-header'));
        const body = panel.querySelector('.dt-panel-body');
        body.append(...main.childNodes);
        /* The next step is seen without scrolling. */
        const next = body.querySelector('.next-step');
        if (next) body.querySelector('.event-steps').before(next);
        body.addEventListener('scroll', () => { dates.tops = { id: dates.chosen, y: body.scrollTop }; }, { passive: true });
        return panel;
    }

    function drawEvents(path, again) {
        const main = document.getElementById('main-content');
        const form = formKind(path);
        if (!main || (!form && notHereYet(main))) return;
        const viewing = path === 'events/view';
        if ((viewing && !main.querySelector('.event-header')) || (form && !main.querySelector('form[data-guard]'))) return;
        main.classList.add('dt-page');
        const rows = readDates();
        if (!rows.length) return; /* the app says how to create the first event */
        const chosen = viewing || form === 'edit' ? Number(App.currentRoute().query.id) || 0 : 0;
        const coming = rows.filter(DATES_SHOW.upcoming[1]).length;
        if (!again) {
            Object.assign(dates, { q: '', type: '', ticked: new Set(), last: 0, at: null, go: '', y: null });
            showDates(coming ? 'upcoming' : 'all');
        }
        const moved = chosen !== dates.chosen || !again;
        /* After a form, the keyboard is back where it came from. */
        if (dates.form && !form) dates.at = chosen ? { key: 'e' + chosen } : { create: true };
        Object.assign(dates, { rows, chosen, form });
        if (form) dates.ticked.clear();
        dates.ticked.forEach((id) => { if (!(dateRow(id) || {}).canClose) dates.ticked.delete(id); });
        if (!viewing && !form && (!again || (dates.link !== location.hash && location.hash.includes('?')))) {
            /* A link can bring its own filter: the app has read it. */
            const chip = main.querySelector('[data-filter-chip][aria-pressed="true"]');
            const key = chip && chip.dataset.filterChip.replace('when=', '');
            if (key && key !== dates.show && DATES_SHOW[key]) showDates(key);
        }
        dates.link = location.hash;
        if (chosen && moved) {
            /* A link, a copy or a new event can open one that the filter hides. */
            const x = dateRow(chosen);
            if (!DATES_SHOW[dates.show][1](x)) showDates(x.past ? 'past' : 'upcoming');
            if (!shownDates().includes(x)) Object.assign(dates, { q: '', type: '' });
            dates.page = Math.floor(shownDates().indexOf(x) / DATES_PAGE);
        }

        if (viewing || form) {
            /* One page now: the title and the way back are those of the list. */
            const up = document.querySelector('.topbar-up');
            if (up) up.remove();
            document.querySelector('.topbar-title').textContent = 'Events';
        } else main.querySelectorAll('.event-chips, .event-groups, .page-primary').forEach((el) => el.remove());
        const panel = form ? formPanel(main, form === 'edit' ? 'Edit event' : 'New event') : datePanel(main);

        const wrap = document.createElement('div');
        wrap.className = `dt-board dt-events${form ? ' is-form' : ''}`;
        const types = Array.from(new Set(rows.map((x) => x.type))).sort();
        wrap.innerHTML = `
    <div class="dt-tools"><strong class="dt-swap-title">${coming} upcoming ${coming === 1 ? 'event' : 'events'}</strong><div class="dt-tools-end">
        <a class="button" href="#/events/create">${icon('plus')}<span>New event</span></a></div></div>
    <div class="dt-columns"><section class="card dt-table" aria-label="Events">
        <div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search date, event or venue</span><input type="search" placeholder="Search" autocomplete="off" value="${esc(dates.q)}"></label>
            <div class="dt-chips" role="group" aria-label="Show">${Object.entries(DATES_SHOW).map(([key, [label]]) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`).join('')}</div>
            ${types.length > 1 ? `<select aria-label="Type of event"><option value="">Every type</option>${types.map((type) => `<option>${esc(type)}</option>`).join('')}</select>` : ''}
            <span class="sr-only dt-count" role="status"></span><div class="dt-picked" hidden></div></div>
        <table aria-label="Events"><thead></thead><tbody></tbody></table>
        ${PAGER}
        <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> open <kbd>Esc</kbd> close <span>Right-click an event for more</span></p>
    </section></div>`;
        wrap.querySelector('.dt-columns').append(panel);
        const header = main.querySelector('.page-header');
        if (header) header.after(wrap);
        else main.append(wrap);
        drawDates();
        const body = panel.querySelector('.dt-panel-body');
        if (body && !form && dates.tops.id === chosen) body.scrollTop = dates.tops.y;
        if (dates.y !== null) window.scrollTo(0, dates.y);
        dates.y = null;
        if (form) focusForm(panel);
        else if (dates.go === 'panel' && chosen) panel.querySelector('.dt-panel-body :is(a, button)').focus({ preventScroll: true });
        else focusDates(dates.at);
        dates.go = '';
    }

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const tr = target.closest('.dt-events tbody tr[data-key]');
        dates.at = tr ? { key: tr.dataset.key, tick: target.matches('[data-dt-tick]') } : (target.matches('.dt-events .dt-search input') ? { search: true } : null);
    });
    function focusDates(at) {
        if (!at) return;
        const el = document.querySelector(at.create ? '.dt-events .dt-tools-end .button' : at.search ? '.dt-events .dt-search input' : `.dt-events tr[data-key="${at.key}"] ${at.tick ? '[data-dt-tick]' : '[data-dt-main]'}`);
        if (!el) return;
        el.focus({ preventScroll: true });
        if (at.search) el.setSelectionRange(el.value.length, el.value.length);
    }

    function moveDates(target, step) {
        const what = target.matches('[data-dt-tick]') ? '[data-dt-tick]' : '[data-dt-main]';
        const all = Array.from(document.querySelectorAll(`.dt-events tbody ${what}`));
        const tr = target.closest('tr');
        const next = all[tr ? all.indexOf(tr.querySelector(what)) + step : (step > 0 ? 0 : all.length - 1)];
        if (next) next.focus();
        return true;
    }

    /** Esc: the selection first, then the panel. */
    function stopDates(target) {
        if (target.closest('.dt-search') && dates.q) return false; /* clears the search, as in any search field */
        if (dates.form) return cancelForm();
        if (dates.ticked.size) { dates.ticked.clear(); drawDates(); focusDates(dates.at); return true; }
        if (!dates.chosen) return false;
        dates.at = { key: 'e' + dates.chosen };
        dates.y = window.scrollY;
        App.navigate('events/index', { replace: true });
        return true;
    }

    const dateItems = (x) => menuLink('#/events/view?id=' + x.id, 'calendar', 'Open event') + menuLink('#/assignments/index?event_id=' + x.id, 'assignments', 'Open Assignments')
        + menuLink('#/schedule/index?event_id=' + x.id, 'share', 'Open Schedule') + menuLink('#/attendance/index?event_id=' + x.id, 'check', 'Open Attendance')
        + menuLink('#/events/edit?id=' + x.id, 'edit', 'Edit event') + menuButton(`data-dt-again="${x.id}"`, 'copy', esc(x.again))
        + (x.canClose ? menuButton(`data-dt-complete="${x.id}"`, 'check', 'Mark as completed') : '')
        + menuLink('#/events/delete?id=' + x.id, 'trash', 'Delete event').replace('overflow-item', 'overflow-item is-danger');

    /** The app's own form of the event page, with the same question. */
    function sendDate(action, id, question) {
        const form = document.createElement('form');
        form.method = 'post';
        form.hidden = true;
        form.dataset.action = action;
        Object.assign(form.dataset, question || {});
        form.innerHTML = `${hidden({ id })}<button type="submit">Save</button>`;
        document.querySelector('.dt-events').append(form);
        form.requestSubmit(form.querySelector('button'));
    }
    function completeDate(id) {
        const x = dateRow(id);
        sendDate('events/complete', id, {
            confirm: x.missing ? `${x.missing} of ${x.assigned} assigned members have no attendance recorded. Mark this event as completed anyway?` : 'Mark this event as completed?',
            confirmTitle: 'Mark as completed?', confirmOk: 'Mark as completed',
        });
    }

    route('events/complete_many', ({ post }) => {
        const back = post && Number(post.back) ? 'events/view?id=' + Number(post.back) : 'events/index';
        const ids = post ? String(post.events).split(',').map(Number).filter(Boolean) : [];
        /* The same rule as for one event: on or after its date, and not closed yet. */
        const list = ids.filter((id) => DB.value("SELECT id FROM events WHERE id = :id AND event_date <= :today AND status NOT IN ('Completed', 'Cancelled')", { id, today: DB.today() }));
        if (!list.length) return redirect(back);
        App.undoPoint('Mark as completed');
        DB.transaction(() => list.forEach((id) => DB.run("UPDATE events SET status = 'Completed' WHERE id = :id", { id })));
        dates.ticked.clear();
        setFlash('success', `${list.length} ${list.length === 1 ? 'event' : 'events'} marked as completed.`, { undo: true });
        return redirect(back);
    }, { post: true });

    document.addEventListener('click', (event) => {
        if (!onDates()) return;
        const t = event.target;
        let el;
        if ((el = t.closest('[data-dt-show]'))) { showDates(el.dataset.dtShow); drawDates(); }
        else if ((el = t.closest('[data-dt-sort]'))) {
            const key = el.dataset.dtSort;
            Object.assign(dates, { down: dates.sort === key ? !dates.down : false, sort: key, page: 0 });
            drawDates();
            document.querySelector(`.dt-events [data-dt-sort="${key}"]`).focus();
        } else if ((el = t.closest('[data-dt-page]'))) { dates.page += Number(el.dataset.dtPage); drawDates(); }
        else if (t.closest('[data-dt-clear]')) {
            Object.assign(dates, { q: '', type: '' });
            showDates('all');
            const input = document.querySelector('.dt-search input');
            input.value = '';
            drawDates();
            input.focus();
        } else if (t.closest('[data-dt-close]')) { dates.ticked.clear(); stopDates(document.body); }
        else if ((el = t.closest('[data-dt-again]'))) sendDate('events/duplicate', Number(el.dataset.dtAgain));
        else if ((el = t.closest('[data-dt-complete]'))) completeDate(Number(el.dataset.dtComplete));
        else if (t.closest('[data-dt-untick]')) { dates.ticked.clear(); drawDates(); }
        else if ((el = t.closest('[data-dt-tick-all]'))) {
            datesPage().filter((x) => x.canClose).forEach((x) => dates.ticked[el.checked ? 'add' : 'delete'](x.id));
            drawDates();
            document.querySelector('[data-dt-tick-all]').focus();
        } else if ((el = t.closest('[data-dt-tick]'))) {
            const id = Number(el.dataset.dtTick);
            const ids = datesPage().filter((x) => x.canClose).map((x) => x.id);
            const [from, to] = [ids.indexOf(dates.last), ids.indexOf(id)].sort((a, b) => a - b);
            /* Shift takes every one in between. */
            (event.shiftKey && from >= 0 ? ids.slice(from, to + 1) : [id]).forEach((x) => {
                dates.ticked[el.checked ? 'add' : 'delete'](x);
                const tr = document.querySelector(`.dt-events tr[data-key="e${x}"]`);
                tr.classList.toggle('is-picked', el.checked);
                tr.querySelector('[data-dt-tick]').checked = el.checked;
            });
            dates.last = id;
            drawDatesPicked();
        } else if ((el = t.closest('.dt-events tbody tr[data-key]')) && !t.closest('a, button, label') && !String(getSelection())) {
            const main = el.querySelector('[data-dt-main]');
            main.focus({ preventScroll: true });
            dates.go = 'row';
            main.click();
        }
    });

    /* Opening an event keeps the list where it is; with Enter the keyboard goes on in the panel. */
    document.addEventListener('click', (event) => {
        if (!event.target.closest('.dt-events [data-dt-main]')) return;
        dates.y = window.scrollY;
        if (!dates.go) dates.go = event.detail === 0 ? 'panel' : 'row';
    }, true);

    document.addEventListener('input', (event) => {
        if (event.target.matches('.dt-events .dt-search input')) Object.assign(dates, { q: event.target.value, page: 0 });
        else if (event.target.matches('.dt-events .dt-table-tools select')) Object.assign(dates, { type: event.target.value, page: 0 });
        else return;
        drawDates();
    });

    /* ----------------------------------------------- Posts ("Roles" in the menu) */

    /*
     * The posts of one service: every setting that folds open in the app is on its row, and the app's "Add a post" list
     * stands beside the table. The forms are the app's own; after each of them the table is drawn again from the schedule.
     */
    const slots = { event: 0, rows: [], editable: true, open: false, at: null, typed: null, html: '', asking: false };
    const onSlots = () => !!document.querySelector('.dt-roster');

    function readSlots() {
        const today = DB.today();
        const names = new Map();
        DB.all(`SELECT a.event_role_id, m.full_name FROM assignments a INNER JOIN members m ON m.id = a.member_id INNER JOIN events e ON e.id = a.event_id
            WHERE a.event_id = :id AND (a.status IN ('Assigned', 'Served') OR (a.status = 'Did Not Serve' AND e.event_date <= :today)) ORDER BY m.full_name`, { id: slots.event, today })
            .forEach((a) => names.set(Number(a.event_role_id), (names.get(Number(a.event_role_id)) || []).concat(window.BoardCore.niceName(a.full_name))));
        return App.PostTools.postsWithFill(slots.event).map((p, i, all) => ({
            key: 'r' + p.id, id: Number(p.id), name: p.role_name, need: Number(p.required_count) || 0, filled: Number(p.filled_count) || 0, extra: Math.max(0, (Number(p.serving_count) || 0) - (Number(p.required_count) || 0)),
            pair: p.pair_group || '', people: names.get(Number(p.id)) || [], first: !i, last: i === all.length - 1,
        }));
    }

    const slotsForm = (x, action, inner, attrs) => `<form method="post" data-action="event_roles/${action}"${attrs || ''}>${hidden({ event_id: slots.event, event_role_id: x.id })}${inner}</form>`;
    const slotsButton = (x, part, name, value, label, mark, off) => `<button type="submit" name="${name}" value="${value}" class="button-icon button-ghost" id="post-${x.id}-${part}" data-dt-col="${part}" aria-label="${esc(label)}" title="${esc(label)}"${off ? ' disabled' : ''}>${mark}</button>`;

    function slotsHtml(x) {
        const gap = Math.max(0, x.need - x.filled);
        const tone = !gap && !x.extra ? 'ok' : (x.filled ? 'some' : 'none');
        const { MIN, MAX } = App.PostTools;
        const on = slots.editable;
        return `<tr data-key="${x.key}">
            ${on ? `<td class="dt-order">${slotsForm(x, 'move', slotsButton(x, 'up', 'direction', 'up', `Move ${x.name} up`, icon('arrow-up'), x.first) + slotsButton(x, 'down', 'direction', 'down', `Move ${x.name} down`, icon('arrow-down'), x.last))}</td>` : ''}
            <th scope="row"><a class="dt-usher" href="${esc(link('assignments/index', { event_id: slots.event }))}" data-dt-main data-dt-col="name" title="Open Assignments"><span><span class="dt-clip" title="${esc(x.name)}">${esc(x.name)}</span><small class="dt-clip"${x.people.length ? ` title="${esc(x.people.join(', '))}"` : ''}>${esc(x.people.join(', ')) || 'No one yet'}</small></span></a></th>
            <td><span class="roster-fill" data-tone="${tone}">${gap && on ? `Needs ${gap}` : `${x.filled} of ${x.need}${x.extra ? ` · ${x.extra} extra` : ''}`}</span></td>
            <td>${on ? slotsForm(x, 'update', slotsButton(x, 'minus', 'delta', -1, `One fewer usher for ${x.name}`, '<span aria-hidden="true">−</span>', x.need <= MIN)
                + `<output>${x.need}<span class="sr-only"> ${x.need === 1 ? 'usher' : 'ushers'}</span></output>`
                + slotsButton(x, 'plus', 'delta', 1, `One more usher for ${x.name}`, '<span aria-hidden="true">+</span>', x.need >= MAX), ' class="dt-step"') : x.need}</td>
            <td>${on ? slotsForm(x, 'update', `<input type="hidden" name="field" value="pair_group"><input type="text" name="pair_group" id="post-${x.id}-pair" data-dt-col="pair" value="${esc(x.pair)}" maxlength="50" placeholder="None" autocomplete="off" data-autosubmit aria-label="Pair group for ${esc(x.name)}">`) : esc(x.pair)}</td>
            ${on ? `<td class="dt-act">${slotsForm(x, 'remove', `<button type="submit" class="button-icon button-ghost dt-quiet" data-dt-col="remove" aria-label="Remove ${esc(x.name)}" title="Remove this post">${icon('trash')}</button>`,
        /* With ushers on it the app refuses and says what to do: no need to ask first. */
        x.people.length ? '' : ` data-confirm="Remove ${esc(x.name)} from this event?" data-confirm-title="Remove post?" data-confirm-ok="Remove" data-confirm-danger`)}<button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td>` : ''}</tr>`;
    }

    function drawSlots(at) {
        const wrap = document.querySelector('.dt-roster');
        const { rows, editable } = slots;
        const need = rows.reduce((n, x) => n + x.need, 0);
        const filled = rows.reduce((n, x) => n + Math.min(x.filled, x.need), 0);
        wrap.querySelector('.dt-progress').innerHTML = rows.length ? `<strong>${rows.length} ${rows.length === 1 ? 'post' : 'posts'}, ${need} ${need === 1 ? 'usher' : 'ushers'}</strong><span>${filled} assigned</span>` : '<strong>No posts yet</strong>';
        const next = document.createElement('div');
        next.innerHTML = App.nextStep(slots.event, 'posts');
        const go = next.querySelector('a');
        wrap.querySelector('.dt-next-step').innerHTML = go ? `<a class="button-secondary" href="${esc(go.getAttribute('href'))}">${go.innerHTML}</a>` : '';
        const table = wrap.querySelector('table');
        table.hidden = !rows.length;
        table.tHead.innerHTML = `<tr>${editable ? '<th scope="col" class="dt-order">Order</th>' : ''}<th scope="col">Post</th><th scope="col" class="dt-fill-word">Assigned</th><th scope="col" class="dt-need">Ushers</th><th scope="col" class="dt-pair">Pair group</th>${editable ? '<th scope="col"><span class="sr-only">Actions</span></th>' : ''}</tr>`;
        table.tBodies[0].innerHTML = rows.map(slotsHtml).join('');
        wrap.querySelector('.dt-keys').hidden = !rows.length || !editable;
        /* What is being typed is not lost when the other device sends something. */
        const input = slots.typed && document.getElementById(slots.typed.id);
        if (input) input.value = slots.typed.value;
        focusSlots(at);
    }

    function focusSlots(at) {
        if (!at) return;
        const tr = at.key && document.querySelector(`.dt-roster tr[data-key="${at.key}"]`);
        let el = tr && tr.querySelector(`[data-dt-col="${at.col}"]`);
        /* The end of the list, or of the number, is reached: the other button. */
        const other = { up: 'down', down: 'up', minus: 'plus', plus: 'minus' }[at.col];
        if (el && el.disabled) el = tr.querySelector(`[data-dt-col="${other}"]`);
        if (at.add !== undefined) {
            const all = Array.from(document.querySelectorAll('.dt-roster .dt-panel-body button'));
            el = all[Math.min(at.add, all.length - 1)] || document.querySelector('.dt-roster [data-dt-main]');
        }
        if (!el) return;
        el.focus({ preventScroll: true });
        if (el.matches('input')) el.setSelectionRange(el.value.length, el.value.length);
    }

    /** The app's own list of posts that are not on the service yet. */
    function addListHtml() {
        slots.asking = true;
        slots.html = '';
        try { App.PostTools.openAddPost(slots.event); } finally { slots.asking = false; }
        return slots.html;
    }
    const openHere = App.openSheet;
    App.openSheet = (o) => {
        if (!o || o.id !== 'add-post-sheet' || !(slots.asking || onSlots())) return openHere(o);
        if (slots.asking) { slots.html = o.html; return null; }
        slots.open = true;
        const panel = document.querySelector('.dt-roster .dt-panel');
        panel.classList.add('is-on');
        (panel.querySelector('.dt-panel-body button') || panel).focus({ preventScroll: true });
        return panel;
    };

    function drawSlotsPage(again) {
        const main = document.getElementById('main-content');
        if (!main || notHereYet(main)) return;
        main.classList.add('dt-page');
        const bar = main.querySelector('.event-bar[data-event-bar]');
        const body = main.querySelector('.posts-body');
        if (!bar || !body) return; /* no event chosen: the app says what to do */
        const event = Number(bar.dataset.eventBar);
        if (!again || event !== slots.event) Object.assign(slots, { event, open: false, at: null, typed: null });
        slots.editable = DB.value('SELECT status FROM events WHERE id = :id', { id: event }) !== 'Cancelled';
        slots.rows = readSlots();
        const wrap = document.createElement('div');
        wrap.className = `dt-board dt-roster${slots.editable ? '' : ' is-closed'}`;
        wrap.innerHTML = `
    <div class="dt-tools"><div class="dt-progress"></div><div class="dt-tools-end"><span class="dt-next-step"></span>${slots.editable ? `<button type="button" class="button" data-add-post="${event}">${icon('plus')}<span>Add a post</span></button>` : ''}</div></div>
    <div class="dt-columns">${servicesHtml('event_roles/index', event)}
        <section class="card dt-table" aria-label="Posts of this service"><table aria-label="Posts of this service"><thead></thead><tbody></tbody></table>
            <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Tab</kbd> next setting <span>Right-click a post for more</span></p></section>
        ${slots.editable ? `<aside class="card dt-panel${slots.open ? ' is-on' : ''}" aria-labelledby="dt-add-heading" tabindex="-1"><header><div><h2 id="dt-add-heading">Add a post</h2><p>Click a post to add it at the end.</p></div><button type="button" class="button-icon button-ghost" data-dt-close aria-label="Close" title="Close (Esc)">${icon('x')}</button></header><div class="dt-panel-body" tabindex="0" role="region" aria-label="Posts to add">${addListHtml()}</div></aside>` : ''}
    </div>`;
        wrap.querySelector('.dt-tools').prepend(bar);
        /* No posts yet: the app's own words, with "Copy posts from …". */
        const empty = body.querySelector('.empty-state');
        if (empty) wrap.querySelector('.dt-table').prepend(empty);
        const notice = body.querySelector('.notice-warn');
        if (notice) wrap.querySelector('.dt-columns').before(notice);
        body.remove();
        main.querySelectorAll('.page-primary').forEach((el) => el.remove());
        main.querySelector('.page-header').after(wrap);
        drawSlots(slots.at);
    }

    /** After a tap was saved (or refused) by the app. */
    function redrawSlots() {
        const { at } = slots;
        slots.rows = readSlots();
        drawSlots(at);
    }

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const tr = target.closest('.dt-roster tbody tr[data-key]');
        const list = target.closest('.dt-roster .dt-panel-body') && Array.from(document.querySelectorAll('.dt-roster .dt-panel-body button'));
        slots.at = tr && target.dataset.dtCol ? { key: tr.dataset.key, col: target.dataset.dtCol } : (list && list.includes(target) ? { add: list.indexOf(target) } : null);
    });

    function moveSlots(target, step) {
        const tr = target.closest('.dt-roster tr');
        const col = target.dataset.dtCol;
        if (!tr || !col) return false;
        const all = Array.from(document.querySelectorAll('.dt-roster tbody tr'));
        for (let i = all.indexOf(tr) + step; all[i]; i += step) {
            const el = all[i].querySelector(`[data-dt-col="${col}"]`);
            if (!el.disabled) { el.focus(); break; }
        }
        return true;
    }

    function stopSlots() {
        const panel = document.querySelector('.dt-roster .dt-panel.is-on');
        if (!panel) return false;
        slots.open = false;
        panel.classList.remove('is-on');
        document.querySelector('.dt-roster .dt-tools [data-add-post]').focus();
        return true;
    }

    /* The menu presses the buttons of the row. */
    const slotsItems = (x) => [['up', 'arrow-up', 'Move up', x.first], ['down', 'arrow-down', 'Move down', x.last]]
        .filter(([, , , off]) => !off).map(([part, mark, label]) => menuButton(`data-dt-press="${part}" data-id="${x.key}"`, mark, label)).join('')
        + menuLink(link('assignments/index', { event_id: slots.event }), 'assignments', 'Open Assignments')
        + menuButton(`data-dt-press="remove" data-id="${x.key}"`, 'trash', 'Remove this post', ' is-danger');

    document.addEventListener('click', (event) => {
        if (!onSlots()) return;
        const press = event.target.closest('[data-dt-press]');
        if (press) {
            const el = document.querySelector(`.dt-roster tr[data-key="${press.dataset.id}"] [data-dt-col="${press.dataset.dtPress}"]`);
            el.focus({ preventScroll: true });
            el.click();
        } else if (event.target.closest('[data-dt-close]')) stopSlots();
    });
    document.addEventListener('input', ({ target }) => { if (target.matches('.dt-roster input[name="pair_group"]')) slots.typed = { id: target.id, value: target.value }; });
    document.addEventListener('submit', ({ target }) => { if (target.closest('.dt-roster')) slots.typed = null; }, true);

    /* -------------------------------------------------------- Messages */

    /*
     * chats/index and chats/view on one screen: the chats on the left, kept up to date by the database, and the app's own
     * chat (its messages, its box, its queue of messages being sent, its invite when someone has not joined) on the right.
     */
    const talks = { rows: null, people: [], chosen: '', q: '', unread: false, picking: false, error: '', key: '', unsub: null, typed: new Map(), at: null, y: 0 };
    const onTalks = () => !!document.querySelector('.dt-chats');
    const talkBox = () => document.querySelector('.dt-chats .chat-form textarea');

    function stopListening() {
        if (talks.unsub) talks.unsub();
        Object.assign(talks, { unsub: null, key: '', rows: null, error: '' });
    }

    function listenTalks(mine) {
        if (talks.unsub && talks.key === mine.key) return;
        stopListening();
        talks.key = mine.key;
        const { unreadOf } = App.ChatTools;
        const millis = (t) => (t && t.toMillis ? t.toMillis() : 0);
        talks.unsub = App.Online.internals.fb.db.collection('chats').where('members', 'array-contains', mine.key).onSnapshot((snap) => {
            const rows = [];
            snap.forEach((d) => {
                const c = d.data({ serverTimestamps: 'estimate' });
                const key = c.members.find((k) => k !== mine.key) || '';
                const last = c.last || {};
                rows.push({ key, saved: (c.names && c.names[key]) || '', at: millis(last.at), text: last.text ? (last.from === mine.key ? 'You: ' : '') + last.text : '', unread: unreadOf(c, mine.key) });
            });
            /* Offline, nothing here is not the same as no messages. */
            talks.rows = rows.length || !snap.metadata.fromCache ? rows.sort((a, b) => b.at - a.at) : null;
            talks.error = '';
            Object.assign(counts, { messages: rows.filter((x) => x.unread).length, readAt: Date.now() });
            drawBadges();
            drawTalks();
        }, (error) => {
            console.warn(error);
            Object.assign(talks, { unsub: null, error: App.Online.internals.plain(error) });
            drawTalks();
        });
    }

    async function readTalkPeople() {
        const { key } = talks;
        const people = (await App.OnlineChat.loadDirectory()).filter((p) => p.key !== key);
        if (key !== talks.key) return;
        talks.people = people;
        drawTalks();
    }

    /** Someone in the list: the name as it is now, and what the menu needs. */
    function talkPerson(x) {
        const p = talks.people.find((one) => one.key === x.key);
        const id = x.key.startsWith('m') ? Number(x.key.slice(1)) : 0;
        const m = id ? DB.one('SELECT full_name, phone FROM members WHERE id = :id', { id }) : null;
        const name = (p && p.name) || (m && m.full_name) || x.saved || 'Someone';
        return Object.assign({}, x, { name, leader: x.key.startsWith('l'), member: m ? id : 0, phone: String((m && m.phone) || '').replace(/[^\d+]/g, '') });
    }

    /** { chats, others }: others are people without a chat, or everyone while choosing who to write to. */
    function shownTalks() {
        const words = talks.q.toLowerCase().split(/\s+/).filter(Boolean);
        const match = (x) => words.every((w) => `${x.name} ${x.text || ''}`.toLowerCase().includes(w));
        const rows = (talks.rows || []).map(talkPerson);
        const chats = talks.picking ? [] : rows.filter((x) => (!talks.unread || x.unread || x.key === talks.chosen) && match(x));
        const others = !talks.picking && (!words.length || talks.unread) ? [] : talks.people.map(talkPerson)
            .filter((x) => match(x) && (talks.picking || !rows.some((one) => one.key === x.key)));
        return { chats, others };
    }

    const talkHtml = (x) => `<li data-key="${esc(x.key)}"${x.unread ? ' class="is-unread"' : ''}><a class="dt-talk" href="${esc(link('chats/view', { with: x.key }))}"${talks.chosen ? ' data-replace' : ''} data-dt-main${x.key === talks.chosen ? ' aria-current="true"' : ''}>
            ${App.Profiles.avatar(x.member, x.name, 'avatar chat-avatar', App.ChatTools.initials(x.name))}
            <span class="dt-talk-text"><strong title="${esc(x.name)}">${esc(x.name)}${x.leader ? '<span class="chat-role">Leader</span>' : ''}</strong>${x.at ? `<time>${esc(App.ChatTools.timeText(x.at))}</time>` : ''}
                ${x.text ? `<span title="${esc(x.text)}">${esc(x.text)}</span>` : ''}${x.unread ? '<b>New</b>' : ''}</span></a>
            <button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></li>`;

    function drawTalks() {
        const list = document.querySelector('.dt-talks');
        if (!list) return;
        const { chats, others } = shownTalks();
        const { at } = talks;
        const top = list.scrollTop;
        const note = (title, text, button) => `<div class="dt-hint">${icon('message')}<p><strong>${title}</strong></p><p>${esc(text)}</p>${button || ''}</div>`;
        const unread = (talks.rows || []).filter((x) => x.unread).length;
        let html = chats.length ? `<ul aria-label="Chats">${chats.map(talkHtml).join('')}</ul>` : '';
        if (others.length) html += `<h2>${talks.picking ? 'Who will you write to?' : 'Start a chat'}</h2><ul aria-label="People">${others.map(talkHtml).join('')}</ul>`;
        if (talks.error && !talks.picking) html = note('Can’t load the messages', talks.error, '<button type="button" class="button-secondary" data-dt-again>Try again</button>');
        else if (!html && talks.q) html = note('No one found', 'Try another name or word. Only people who use the app are here.', '<button type="button" class="button-secondary" data-dt-clear>Clear the search</button>');
        else if (!html && talks.picking) html = note('Nobody to message yet', 'People show here once they use the app.');
        else if (!talks.rows && !html) {
            html = navigator.onLine === false ? note('You are offline', 'The messages show here when this computer is connected again.')
                : `<div class="dt-talk-bones" role="status"><span class="sr-only">Getting the messages…</span>${bone('is-tall').repeat(5)}</div>`;
        } else if (!html) html = talks.unread ? note('No unread messages', 'You have read everything.') : note('No messages yet', 'Press New message to write to a leader or an usher.');
        list.innerHTML = html;
        list.scrollTop = top;
        document.querySelector('.dt-chats .dt-swap-title').textContent = unread ? `${unread} unread ${unread === 1 ? 'chat' : 'chats'}` : (talks.rows ? 'No unread chats' : 'Chats');
        document.querySelectorAll('.dt-chats [data-dt-show]').forEach((el) => el.setAttribute('aria-pressed', String((el.dataset.dtShow === 'unread') === talks.unread)));
        document.querySelector('.dt-chats .dt-chips').hidden = talks.picking;
        document.querySelector('.dt-chats [data-dt-pick]').innerHTML = talks.picking ? `${icon('x')}<span>Back to chats</span>` : `${icon('plus')}<span>New message</span>`;
        /* The list changed under the keyboard. */
        if (at && at.key && document.activeElement === document.body) focusTalk(at);
    }

    function talkPanel(main, title) {
        const panel = document.createElement('section');
        panel.className = 'card dt-talk-panel';
        if (!talks.chosen) {
            panel.setAttribute('aria-label', 'Chat');
            panel.innerHTML = `<div class="dt-hint">${icon('message')}<p>Choose a chat to read it and answer here.</p></div>`;
            return panel;
        }
        const x = talkPerson({ key: talks.chosen, saved: title });
        panel.setAttribute('aria-label', `Chat with ${x.name}`);
        panel.innerHTML = `<header>${App.Profiles.avatar(x.member, x.name, 'avatar chat-avatar', App.ChatTools.initials(x.name))}<h2>${esc(x.name)}${x.leader ? '<span class="chat-role">Leader</span>' : ''}${App.Presence.slot(x.member)}</h2>
            ${x.member ? `<a class="button-secondary" href="${esc(link('members/view', { id: x.member }))}">Open profile</a>` : ''}
            <button type="button" class="button-icon button-ghost" data-dt-close aria-label="Close" title="Close (Esc)">${icon('x')}</button></header>
            <div class="dt-talk-body"></div>`;
        const body = panel.querySelector('.dt-talk-body');
        body.append(...Array.from(main.childNodes).filter((el) => !(el.matches && el.matches('.page-header'))));
        body.querySelectorAll('.chat-log').forEach((el) => el.setAttribute('tabindex', '0')); /* the arrow keys scroll it, in every browser */
        if (body.querySelector('.chat-form')) body.insertAdjacentHTML('beforeend', '<p class="dt-keys"><kbd>Enter</kbd> send <span><kbd>Shift</kbd> + <kbd>Enter</kbd> new line</span> <span><kbd>Esc</kbd> close</span></p>');
        return panel;
    }

    function drawChats(path, again) {
        const main = document.getElementById('main-content');
        const { fb } = App.Online.internals;
        const mine = main && fb && fb.db ? App.ChatTools.me() : null;
        if (!mine) { stopListening(); return; } /* the app says how to sign in, or what went wrong */
        main.classList.add('dt-page');
        const chosen = path === 'chats/view' ? String(App.currentRoute().query.with || '') : '';
        if (!again) Object.assign(talks, { q: '', unread: false, picking: false, at: null, y: 0 });
        const moved = chosen !== talks.chosen || !again;
        if (moved && chosen) Object.assign(talks, talks.picking ? { picking: false, q: '' } : {});
        talks.chosen = chosen;
        const bar = document.querySelector('.topbar-title');
        const title = bar.textContent.replace(/ \(leader\)$/, '');
        const up = document.querySelector('.topbar-up');
        if (up) up.remove();
        bar.textContent = 'Messages';
        const panel = talkPanel(main, title);
        main.querySelectorAll('.chat-page').forEach((el) => el.remove());

        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-chats';
        wrap.innerHTML = `
    <div class="dt-tools"><strong class="dt-swap-title" role="status"></strong><div class="dt-tools-end"><button type="button" class="button" data-dt-pick>${icon('plus')}<span>New message</span></button></div></div>
    <div class="dt-talk-columns"><section class="card dt-talk-side" aria-label="Chats">
        <div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search a name or the last message</span><input type="search" placeholder="Search" autocomplete="off" value="${esc(talks.q)}"></label>
            <div class="dt-chips" role="group" aria-label="Show"><button type="button" data-dt-show="all">All</button><button type="button" data-dt-show="unread">Unread</button></div></div>
        <div class="dt-talks"></div>
    </section></div>`;
        wrap.querySelector('.dt-talk-columns').append(panel);
        const header = main.querySelector('.page-header');
        if (header) header.after(wrap);
        else main.append(wrap);
        listenTalks(mine);
        drawTalks();
        const list = wrap.querySelector('.dt-talks');
        list.scrollTop = talks.y;
        list.addEventListener('scroll', () => { talks.y = list.scrollTop; }, { passive: true });
        const box = talkBox();
        if (box && talks.typed.has(chosen)) {
            box.value = talks.typed.get(chosen);
            box.dispatchEvent(new Event('input', { bubbles: true }));
        }
        App.OnlineChat.fitChat();
        if (moved && box) box.focus({ preventScroll: true });
        else focusTalk(talks.at);
        if (!again || !talks.people.length) readTalkPeople();
    }

    /* What is typed stays with its chat, also after looking at another chat or page. */
    function keepTyped() {
        const box = talkBox();
        if (!box) return;
        const key = box.form.dataset.with;
        if (box.value.trim()) talks.typed.set(key, box.value);
        else talks.typed.delete(key);
    }
    window.addEventListener('hashchange', keepTyped, true);
    document.addEventListener('input', ({ target }) => {
        if (target.matches('.dt-chats .chat-form textarea')) keepTyped();
        else if (target.matches('.dt-chats .dt-search input')) { talks.q = target.value; document.querySelector('.dt-talks').scrollTop = 0; drawTalks(); }
    });
    document.addEventListener('submit', ({ target }) => { if (target.matches('.dt-chats .chat-form')) talks.typed.delete(target.dataset.with); }, true);

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const li = target.closest('.dt-talks li[data-key]');
        talks.at = li ? { key: li.dataset.key } : (target.matches('.dt-chats .dt-search input') ? { search: true } : (target.matches('.dt-chats .chat-form textarea') ? { box: true } : null));
    });
    function focusTalk(at) {
        if (!at) return;
        const el = at.box ? talkBox() : document.querySelector(at.search ? '.dt-chats .dt-search input' : `.dt-talks li[data-key="${CSS.escape(at.key)}"] [data-dt-main]`);
        if (!el) return;
        el.focus({ preventScroll: true });
        if (!at.key) el.setSelectionRange(el.value.length, el.value.length);
        else el.scrollIntoView({ block: 'nearest' });
    }

    function moveTalks(target, step) {
        const all = Array.from(document.querySelectorAll('.dt-talks [data-dt-main]'));
        const li = target.closest('li');
        const next = all[li ? all.indexOf(li.querySelector('[data-dt-main]')) + step : (step > 0 ? 0 : all.length - 1)];
        if (next) next.focus();
        return true;
    }

    function pickTalk(on) {
        Object.assign(talks, { picking: on, q: '', at: null });
        document.querySelector('.dt-chats .dt-search input').value = '';
        document.querySelector('.dt-talks').scrollTop = 0;
        drawTalks();
        if (on) { focusTalk({ search: true }); readTalkPeople(); } else document.querySelector('[data-dt-pick]').focus({ preventScroll: true });
    }

    /** Esc: the search, then choosing a person, then the chat. */
    function stopTalks(target) {
        if (target.closest('.dt-search') && talks.q) return false; /* clears the search, as in any search field */
        if (talks.picking) { pickTalk(false); return true; }
        if (!talks.chosen) return false;
        talks.at = { key: talks.chosen };
        App.navigate('chats/index', { replace: true });
        return true;
    }

    const talkItems = (x) => menuLink(link('chats/view', { with: x.key }), 'message', 'Open chat')
        + (x.member ? menuLink(link('members/view', { id: x.member }), 'user', 'Open profile') : '') + (x.phone.length > 2 ? menuLink('tel:' + x.phone, 'phone', 'Call') : '');
    const talkRows = () => { const { chats, others } = shownTalks(); return chats.concat(others); };

    document.addEventListener('click', ({ target }) => {
        if (!onTalks()) return;
        const show = target.closest('[data-dt-show]');
        if (show) { talks.unread = show.dataset.dtShow === 'unread'; drawTalks(); }
        else if (target.closest('[data-dt-pick]')) pickTalk(!talks.picking);
        else if (target.closest('[data-dt-clear]')) { talks.q = ''; document.querySelector('.dt-chats .dt-search input').value = ''; drawTalks(); focusTalk({ search: true }); }
        else if (target.closest('[data-dt-again]')) { listenTalks(App.ChatTools.me()); drawTalks(); }
        else if (target.closest('.dt-talk-panel [data-dt-close]')) { talks.picking = false; stopTalks(target); }
    });

    /* --------------------------------------------------- Announcements */

    /*
     * news/index: the app's list of what was posted, and its form beside it instead of behind a button. What is typed is
     * kept until it is posted: a change from another device draws the page again, and a post can fail.
     */
    const notices = { rows: [], q: '', pinned: false, typed: null, sent: null, at: null, y: null };
    const onNotices = () => !!document.querySelector('.dt-notices');
    const noticeForm = () => document.querySelector('.dt-notices #news-form');

    function drawNotices() {
        const words = notices.q.toLowerCase().split(/\s+/).filter(Boolean);
        let shown = 0;
        notices.rows.forEach((x) => {
            x.el.hidden = !((!notices.pinned || x.pinned) && words.every((w) => x.words.includes(w)));
            if (!x.el.hidden) shown++;
        });
        const none = document.querySelector('.dt-notices .dt-none');
        if (none) none.hidden = shown > 0;
        document.querySelectorAll('.dt-notices [data-dt-show]').forEach((el) => {
            el.setAttribute('aria-pressed', String((el.dataset.dtShow === 'pinned') === notices.pinned));
            el.querySelector('b').textContent = notices.rows.filter((x) => el.dataset.dtShow === 'all' || x.pinned).length;
        });
    }

    function drawNoticePage(again) {
        const main = document.getElementById('main-content');
        const form = main && main.querySelector('#news-form');
        if (!form) return; /* the app says to sign in first */
        main.classList.add('dt-page');
        if (!again) Object.assign(notices, { q: '', pinned: false, at: null, y: null });
        notices.rows = Array.from(main.querySelectorAll('.news-row')).map((el) => {
            const { newsMenu: id, newsTitle: name, newsPinned } = el.querySelector('[data-news-menu]').dataset;
            const x = { key: 'n' + id, id, name, pinned: !!newsPinned, el, words: el.textContent.toLowerCase() };
            el.dataset.key = x.key;
            el.querySelector('[data-news-menu]').remove();
            el.querySelector('.news-row-head').insertAdjacentHTML('beforeend', `<div class="dt-notice-act">
                <button type="button" class="button-ghost" data-dt-main data-dt-notice="pin" data-id="${esc(id)}" aria-label="${x.pinned ? 'Unpin' : 'Pin to top'}: ${esc(name)}">${icon('star')}<span>${x.pinned ? 'Unpin' : 'Pin'}</span></button>
                <button type="button" class="button-ghost" data-dt-notice="delete" data-id="${esc(id)}" aria-label="Delete: ${esc(name)}">${icon('trash')}<span>Delete</span></button></div>`);
            return x;
        });
        /* Posted: one that was not there before has the title that was sent. */
        const { sent } = notices;
        if (sent && notices.rows.some((x) => !sent.ids.includes(x.id) && x.name === sent.title)) notices.typed = null;
        notices.sent = null;

        const up = document.querySelector('.topbar-up');
        if (up) up.remove(); /* the menu is always there */
        const n = notices.rows.length;
        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-notices';
        const chip = (key, label) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`;
        wrap.innerHTML = `
    <div class="dt-tools"><strong class="dt-swap-title">${n ? `${n} ${n === 1 ? 'announcement' : 'announcements'} posted` : 'Announcements'}</strong></div>
    <div class="dt-notice-columns"><section class="card dt-notice-side" aria-label="Posted">
        ${n ? `<div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search the announcements</span><input type="search" placeholder="Search" autocomplete="off" value="${esc(notices.q)}"></label>
            <div class="dt-chips" role="group" aria-label="Show">${chip('all', 'All')}${chip('pinned', 'Pinned')}</div></div>` : ''}
        <div class="dt-notice-list"></div>
    </section><aside class="card dt-notice-panel" aria-label="New announcement"><header><h2>New announcement</h2><p>It shows on the members’ home screen, and every joined member gets a notification.</p></header></aside></div>`;
        const list = wrap.querySelector('.dt-notice-list');
        list.append(...main.querySelectorAll('.notice-danger, .news-posted > :not(.dash-section-head)'));
        const ul = list.querySelector('ul');
        if (ul) {
            ul.classList.remove('card');
            list.insertAdjacentHTML('beforeend', '<div class="dt-hint dt-none" hidden><p>No matching announcements.</p><button type="button" class="button-secondary" data-dt-clear>Show all</button></div>');
        }
        form.hidden = false;
        form.classList.remove('card');
        form.querySelector('#news-cancel').remove();
        form.insertAdjacentHTML('beforeend', '<button type="button" class="button-ghost button-block" data-dt-wipe hidden>Clear</button>');
        wrap.querySelector('.dt-notice-panel').append(form);
        main.querySelectorAll('#news-new, .news-posted').forEach((el) => el.remove());
        const header = main.querySelector('.page-header');
        header.after(wrap);

        if (notices.typed) {
            form.elements.title.value = notices.typed.title;
            form.elements.body.value = notices.typed.body;
            form.elements.pinned.checked = notices.typed.pinned;
            form.querySelector('[data-dt-wipe]').hidden = false;
        }
        drawNotices();
        if (again && notices.y !== null) window.scrollTo(0, notices.y);
        notices.y = null;
        focusNotice(notices.at);
    }

    function keepNotice() {
        const { title, body, pinned } = noticeForm().elements;
        notices.typed = title.value.trim() || body.value.trim() ? { title: title.value, body: body.value, pinned: pinned.checked } : null;
        noticeForm().querySelector('[data-dt-wipe]').hidden = !notices.typed;
    }

    document.addEventListener('input', ({ target }) => {
        if (target.closest('.dt-notices #news-form')) keepNotice();
        else if (target.matches('.dt-notices .dt-search input')) { notices.q = target.value; drawNotices(); }
    });
    document.addEventListener('submit', ({ target }) => {
        if (!target.closest('.dt-notices')) return;
        notices.y = window.scrollY;
        if (target.id === 'news-form') notices.sent = { title: target.elements.title.value.replace(/\s+/g, ' ').trim(), ids: notices.rows.map((x) => x.id) };
    }, true);
    /* A post goes to everyone's phone: Enter in the title only goes on to the message. */
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing || !event.target.matches('.dt-notices #news-title')) return;
        event.preventDefault();
        document.getElementById('news-body').focus();
    });

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const li = target.closest('.dt-notice-list li[data-key]');
        notices.at = li ? { key: li.dataset.key, part: target.dataset.dtNotice } : (target.matches('.dt-notices .dt-search input') ? { search: true } : (target.closest('.dt-notices #news-form') && target.name ? { name: target.name } : null));
    });
    function focusNotice(at) {
        if (!at) return;
        const el = at.name ? noticeForm().elements[at.name] : (at.search ? document.querySelector('.dt-notices .dt-search input')
            : document.querySelector(`.dt-notice-list li[data-key="${CSS.escape(at.key)}"] [data-dt-notice="${at.part}"]`));
        if (!el) return;
        el.focus({ preventScroll: true });
        if (el.setSelectionRange && el.type !== 'checkbox') el.setSelectionRange(el.value.length, el.value.length);
    }

    function moveNotices(target, step) {
        const part = target.dataset.dtNotice || 'pin';
        const all = Array.from(document.querySelectorAll(`.dt-notice-list li:not([hidden]) [data-dt-notice="${part}"]`));
        const at = all.indexOf(target);
        const next = all[at < 0 ? (step > 0 ? 0 : -1) : at + step];
        if (next) next.focus();
        return true;
    }

    const noticeItems = (x) => menuButton(`data-dt-notice="pin" data-id="${esc(x.id)}"`, 'star', x.pinned ? 'Unpin' : 'Pin to top') + menuButton(`data-dt-notice="delete" data-id="${esc(x.id)}"`, 'trash', 'Delete', ' is-danger');

    /** The same forms and question as in the app's ⋮ menu. */
    function sendNotice(id, action) {
        const x = notices.rows.find((row) => row.id === id);
        const form = document.createElement('form');
        form.method = 'post';
        form.hidden = true;
        form.dataset.action = 'news/' + action;
        if (action === 'delete') Object.assign(form.dataset, { confirm: 'Members will no longer see this announcement.', confirmTitle: 'Delete announcement?', confirmOk: 'Delete', confirmDanger: '' });
        form.innerHTML = `${hidden(action === 'pin' ? { id, pinned: x.pinned ? '0' : '1' } : { id })}<button type="submit">Save</button>`;
        document.querySelector('.dt-notices').append(form);
        form.requestSubmit(form.querySelector('button'));
    }

    document.addEventListener('click', async ({ target }) => {
        if (!onNotices()) return;
        const act = target.closest('[data-dt-notice]');
        const show = target.closest('[data-dt-show]');
        if (act) sendNotice(act.dataset.id, act.dataset.dtNotice);
        else if (show) { notices.pinned = show.dataset.dtShow === 'pinned'; drawNotices(); }
        else if (target.closest('[data-dt-clear]')) {
            Object.assign(notices, { q: '', pinned: false });
            document.querySelector('.dt-notices .dt-search input').value = '';
            drawNotices();
            focusNotice({ search: true });
        } else if (target.closest('[data-dt-wipe]') && await App.confirm({ title: 'Clear this announcement?', message: 'What you typed is removed. Nothing was posted.', ok: 'Clear' }) && noticeForm()) {
            noticeForm().reset();
            keepNotice();
            focusNotice({ name: 'title' });
        }
    });

    /* --------------------------------------------------- Notifications */

    /*
     * inbox/index: the app's own groups in one list with filters. A row says what a click does; the names behind the
     * answers for a service lie in the panel beside the list instead of in a fold.
     */
    const alerts = { chosen: '', show: 'all', q: '', at: null };
    const onAlerts = () => !!document.querySelector('.dt-alerts');
    const ALERT_KINDS = [['needs', 'Needs you'], ['twice', 'Changed by two leaders'], ['answers', 'Answers'], ['found', 'Replacements found'], ['news', 'Announcements']];
    const ALERT_DOES = [[/^#\/chats\//, 'Reply'], [/^#\/proxies\//, 'See replacements'], [/^#\/news\//, 'Read'], [/./, 'Open']];
    const alertRows = () => Array.from(document.querySelectorAll('.dt-alert-list li[data-key]'));

    function drawAlerts() {
        const words = alerts.q.toLowerCase().split(/\s+/).filter(Boolean);
        const rows = alertRows();
        const fits = (li, show) => show === 'all' || (show === 'new' ? !!li.querySelector('.inbox-dot') : li.dataset.kind === show);
        rows.forEach((li) => { li.hidden = !(fits(li, alerts.show) && words.every((w) => li.dataset.words.includes(w))); });
        document.querySelectorAll('.dt-alert-list .inbox-group').forEach((el) => { el.hidden = !el.querySelector('li[data-key]:not([hidden])'); });
        document.querySelector('.dt-alert-list .dt-none').hidden = rows.some((li) => !li.hidden);
        document.querySelectorAll('.dt-alerts [data-dt-show]').forEach((el) => {
            const n = rows.filter((li) => fits(li, el.dataset.dtShow)).length;
            el.querySelector('b').textContent = n;
            el.hidden = !n && !['all', alerts.show].includes(el.dataset.dtShow);
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === alerts.show));
        });
    }

    function drawAlertPanel() {
        const panel = document.querySelector('.dt-alert-panel');
        if (!panel) return;
        document.querySelectorAll('.dt-alert-list button[data-dt-main]').forEach((el) => {
            const on = el.closest('li').dataset.key === alerts.chosen;
            if (!on) { el.removeAttribute('aria-current'); return; }
            el.setAttribute('aria-current', 'true');
            panel.querySelector('h2').textContent = el.querySelector('.dash-row-title').firstChild.textContent;
        });
        panel.querySelectorAll('.inbox-names').forEach((el) => { el.hidden = el.dataset.of !== alerts.chosen; });
    }

    /** Something came in after the page was drawn: it is shown when asked, so the list does not move by itself. */
    function drawFreshAlerts() {
        const button = document.querySelector('.dt-alerts [data-dt-fresh]');
        if (!button) return;
        const n = App.OnlineBoard._bell.count;
        button.hidden = !n;
        button.querySelector('span').textContent = `Show ${n} new`;
    }

    function drawAlertPage(again) {
        const main = document.getElementById('main-content');
        const groups = main && main.querySelector('.inbox-groups');
        if (!main) return;
        const up = document.querySelector('.topbar-up');
        if (up) up.remove(); /* the menu is always there */
        main.classList.add('dt-page');
        if (!again) Object.assign(alerts, { chosen: '', show: 'all', q: '', at: null });
        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-alerts';
        const fresh = main.querySelectorAll('.inbox-dot').length;
        wrap.innerHTML = `
    <div class="dt-tools"><strong class="dt-swap-title">${fresh ? `${fresh} new` : (groups ? 'Nothing new since your last visit' : 'Notifications')}</strong><div class="dt-tools-end"><button type="button" class="button" data-dt-fresh hidden><span></span></button></div></div>
    <div class="dt-alert-columns"><section class="card dt-alert-side" aria-label="Notifications">
        ${groups ? `<div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search the notifications</span><input type="search" placeholder="Name or service" autocomplete="off" value="${esc(alerts.q)}"></label>
            <div class="dt-chips" role="group" aria-label="Show">${[['all', 'All'], ['new', 'New']].concat(ALERT_KINDS).map(([key, label]) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`).join('')}</div></div>` : ''}
        <div class="dt-alert-list"></div></section></div>`;
        const list = wrap.querySelector('.dt-alert-list');
        if (!groups) {
            list.append(...Array.from(main.childNodes).filter((el) => !(el.matches && el.matches('.page-header'))));
            main.append(wrap);
            drawFreshAlerts();
            return;
        }

        const names = [];
        groups.querySelectorAll('.inbox-group').forEach((group) => {
            const [kind] = ALERT_KINDS.find(([, label]) => label === group.querySelector('h2').textContent) || ['needs'];
            group.querySelector('ul').classList.remove('card');
            Array.from(group.querySelector('ul').children).forEach((li) => {
                li.dataset.kind = kind;
                li.dataset.words = li.textContent.toLowerCase();
                const fold = li.querySelector('details');
                if (!fold) {
                    const a = li.querySelector('a');
                    li.dataset.key = a.getAttribute('href') + ' ' + a.querySelector('.dash-row-title').textContent.replace(' (new)', '');
                    a.dataset.dtMain = '';
                    a.lastElementChild.outerHTML = `<span class="dt-does">${ALERT_DOES.find(([re]) => re.test(a.getAttribute('href')))[1]}${icon('chevron')}</span>`;
                    return;
                }
                li.dataset.key = fold.dataset.fold;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'dash-row';
                button.dataset.dtMain = '';
                button.append(...fold.querySelector('summary').childNodes);
                button.lastElementChild.outerHTML = `<span class="dt-does">See names${icon('chevron')}</span>`;
                const box = fold.querySelector('.inbox-names');
                box.dataset.of = li.dataset.key;
                names.push(box);
                fold.replaceWith(button);
            });
        });
        list.append(groups);
        list.insertAdjacentHTML('beforeend', '<div class="dt-hint dt-none" hidden><p>No matching notifications.</p><button type="button" class="button-secondary" data-dt-clear>Show all</button></div>');
        if (names.length) {
            const panel = document.createElement('aside');
            panel.className = 'card dt-alert-panel';
            panel.setAttribute('aria-label', 'Answers for this service');
            panel.innerHTML = '<header><h2></h2></header>';
            panel.append(...names);
            wrap.querySelector('.dt-alert-columns').append(panel);
            if (!names.some((el) => el.dataset.of === alerts.chosen)) alerts.chosen = names[0].dataset.of;
        } else wrap.classList.add('is-alone');
        main.append(wrap);
        drawAlerts();
        drawAlertPanel();
        drawFreshAlerts();
        focusAlert(alerts.at);
    }

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        const li = target.closest('.dt-alert-list li[data-key]');
        alerts.at = li ? { key: li.dataset.key } : (target.matches('.dt-alerts .dt-search input') ? { search: true } : null);
    });
    function focusAlert(at) {
        if (!at) return;
        const li = at.key && alertRows().find((el) => el.dataset.key === at.key);
        const el = at.search ? document.querySelector('.dt-alerts .dt-search input') : li && li.querySelector('[data-dt-main]');
        if (!el) return;
        el.focus({ preventScroll: true });
        if (at.search) el.setSelectionRange(el.value.length, el.value.length);
    }

    function moveAlerts(target, step) {
        const all = alertRows().filter((li) => !li.hidden).map((li) => li.querySelector('[data-dt-main]'));
        const at = all.indexOf(target);
        const next = all[at < 0 ? (step > 0 ? 0 : -1) : at + step];
        if (next) next.focus();
        return true;
    }

    document.addEventListener('input', ({ target }) => { if (target.matches('.dt-alerts .dt-search input')) { alerts.q = target.value; drawAlerts(); } });
    document.addEventListener('click', ({ target }) => {
        if (!onAlerts()) return;
        const show = target.closest('[data-dt-show]');
        const row = target.closest('.dt-alert-list button[data-dt-main]');
        if (show) { alerts.show = show.dataset.dtShow; drawAlerts(); }
        else if (row) { alerts.chosen = row.closest('li').dataset.key; drawAlertPanel(); }
        else if (target.closest('[data-dt-fresh]')) App.rerender();
        else if (target.closest('[data-dt-clear]')) {
            Object.assign(alerts, { q: '', show: 'all' });
            document.querySelector('.dt-alerts .dt-search input').value = '';
            drawAlerts();
            focusAlert({ search: true });
        }
    });

    /* --------------------------------------------------------- Reports */

    /*
     * The four reports are tabs. A report about one service has the list of services beside it instead of a page before
     * it. The tables and totals are the app's own, so what is printed stays the app's report.
     */
    const reports = { path: '', event: 0, chosen: 0, rows: [], show: 'coming', q: '', at: null, top: 0, find: '', status: 'All', page: 0, sort: '', down: false };
    const REPORT_PAGE = 20;
    const REPORTS = {
        'reports/statistics': ['Statistics', (e) => (e.answered ? App.pill(`${e.answered} answered`, 'ok') : App.pill('No answers', 'muted')), ''],
        'reports/assignments': ['Assignment report', (e) => (e.need ? App.fillPill(e.filled, e.need) : App.pill('No posts', 'muted')), ['assignments/index', 'Open Assignments']],
        'reports/attendance': ['Attendance report', (e) => (e.recorded ? App.pill(`${e.recorded} recorded`, 'ok') : (e.status === 'Cancelled' ? App.pill('Cancelled', 'muted') : (e.date > DB.today() ? App.pill('Not yet', 'muted') : App.pill('Not recorded', 'warn')))), ['attendance/index', 'Open Attendance']],
        'reports/member_history': ['Member history'],
    };
    const onReports = () => !!document.querySelector('.dt-reports');
    const reportLink = (path, id) => link(path, id ? { event_id: id } : {});

    /** Every service with the numbers its row shows, from the nearest coming one and then back from the latest past one. */
    function readServices() {
        const today = DB.today();
        const list = DB.all(`SELECT e.id, e.event_type, e.event_date, e.start_time, e.venue, e.status,
                COALESCE((SELECT SUM(er.required_count) FROM event_roles er WHERE er.event_id = e.id), 0) AS need,
                COALESCE((SELECT SUM(MIN(p.required_count, (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = p.id AND a.status IN ('Assigned', 'Served')))) FROM event_roles p WHERE p.event_id = e.id), 0) AS filled,
                (SELECT COUNT(*) FROM attendance t WHERE t.event_id = e.id) AS recorded,
                (SELECT COUNT(*) FROM availability v WHERE v.event_id = e.id) AS answered
            FROM events e ORDER BY e.event_date, e.start_time, e.id`).map((e) => {
            const row = {
                id: Number(e.id), type: e.event_type, date: e.event_date, past: e.event_date < today, status: e.status, need: Number(e.need) || 0, filled: Number(e.filled) || 0,
                recorded: Number(e.recorded) || 0, answered: Number(e.answered) || 0, day: App.formatDate(e.event_date, 'short'),
                about: [e.event_type, e.start_time ? App.formatDate(e.start_time, 'time').replace(' ', '\u00a0') : '', e.status === 'Cancelled' ? 'Cancelled' : ''].filter(Boolean).join(' · '),
            };
            row.words = [row.day, App.formatDate(e.event_date, 'long'), row.about, e.venue].join(' ').replace('\u00a0', ' ').toLowerCase();
            return row;
        });
        return list.filter((x) => !x.past).concat(list.filter((x) => x.past).reverse());
    }

    /** The service a report opens with: the one looked at last, else the one it most likely is about. */
    function firstService(path, rows) {
        if (rows.some((x) => x.id === reports.event)) return reports.event;
        const live = rows.filter((x) => x.status !== 'Cancelled');
        const x = (path === 'reports/attendance' && (live.find((e) => e.recorded) || live.find((e) => e.past))) || live[0] || rows[0];
        return x ? x.id : 0;
    }

    function drawServiceList() {
        const list = document.querySelector('.dt-report-list');
        if (!list) return;
        const words = reports.q.toLowerCase().split(/\s+/).filter(Boolean);
        const inShow = (x, show) => x.past === (show === 'past');
        const rows = reports.rows.filter((x) => inShow(x, reports.show) && words.every((w) => x.words.includes(w)));
        list.innerHTML = rows.map((x) => `<li><a href="${esc(reportLink(reports.path, x.id))}" data-replace data-dt-main data-key="e${x.id}"${x.id === reports.chosen ? ' aria-current="true"' : ''}>
            <span><strong>${esc(x.day)}</strong><small>${esc(x.about)}</small></span>${REPORTS[reports.path][1](x)}</a></li>`).join('')
            || `<li class="dt-none"><p>${words.length ? 'No service matches this search.' : (reports.show === 'past' ? 'No past services yet.' : 'No coming services.')}</p></li>`;
        document.querySelectorAll('.dt-report-side [data-dt-show]').forEach((el) => {
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === reports.show));
            el.querySelector('b').textContent = reports.rows.filter((x) => inShow(x, el.dataset.dtShow)).length;
        });
    }

    /** What a cell is sorted by: a time by the clock, a number by its size, anything else by its letters; empty ones come last. */
    function cellWorth(row, column) {
        const cell = row.cells[column];
        const text = 'worth' in cell.dataset ? cell.dataset.worth : cell.textContent.replace(/\s+/g, ' ').trim();
        if (!text || text === '—') return null;
        const time = text.match(/^(\d+):(\d+) ([AP])M$/);
        if (time) return (Number(time[1]) % 12 + (time[3] === 'P' ? 12 : 0)) * 60 + Number(time[2]);
        return /^\d+$/.test(text) ? Number(text) : text.toLowerCase();
    }

    /** The app's rows of the table, in the chosen order; Member history also has a search, a filter and pages. */
    function drawReportRows() {
        const table = document.querySelector('.dt-reports table.dt-sorted');
        if (!table) return;
        const body = table.tBodies[0];
        const way = reports.down ? -1 : 1;
        const all = Array.from(body.rows).filter((tr) => !tr.matches('.dt-none')).sort((a, b) => a.dataset.order - b.dataset.order);
        if (reports.sort) {
            const column = Number(reports.sort.slice(1));
            const worth = new Map(all.map((tr) => [tr, cellWorth(tr, column)]));
            all.sort((a, b) => {
                const [x, y] = [worth.get(a), worth.get(b)];
                if (x === null || y === null) return (x === null) - (y === null);
                return (x < y ? -1 : x > y ? 1 : 0) * way;
            });
        }
        const names = JSON.parse(table.dataset.names);
        table.tHead.innerHTML = `<tr>${sortHead(names.map((name, i) => ['c' + i, esc(name)]), reports.sort, reports.down)}</tr>`;
        body.append(...all);
        if (!table.matches('.history-table')) return;

        const words = reports.find.toLowerCase().split(/\s+/).filter(Boolean);
        const shown = all.filter((tr) => {
            tr.hidden = !((reports.status === 'All' || tr.dataset.status === reports.status) && words.every((w) => tr.dataset.search.toLowerCase().includes(w)));
            return !tr.hidden;
        });
        const pages = Math.max(1, Math.ceil(shown.length / REPORT_PAGE));
        reports.page = Math.min(reports.page, pages - 1);
        const from = reports.page * REPORT_PAGE;
        /* Rows of another page are only off the screen: the printed report has them all. */
        shown.forEach((tr, i) => tr.classList.toggle('dt-off', i < from || i >= from + REPORT_PAGE));
        body.querySelector('.dt-none').hidden = shown.length > 0;
        document.querySelectorAll('.dt-report-table [data-dt-show]').forEach((el) => {
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === reports.status));
            el.querySelector('b').textContent = all.filter((tr) => el.dataset.dtShow === 'All' || tr.dataset.status === el.dataset.dtShow).length;
        });
        document.querySelector('.dt-reports .dt-count').textContent = `${shown.length} ${shown.length === 1 ? 'member' : 'members'} shown`;
        drawPager(reports.page, pages, REPORT_PAGE, Math.min(REPORT_PAGE, shown.length - from), shown.length);
    }

    function sortableReport(table) {
        table.classList.add('dt-sorted');
        table.dataset.names = JSON.stringify(Array.from(table.tHead.rows[0].cells, (th) => th.textContent));
        Array.from(table.tBodies[0].rows).forEach((tr, i) => {
            tr.dataset.order = i;
            const main = tr.querySelector('.stack-head a');
            if (main) Object.assign(main.dataset, { dtMain: '', key: 'r' + i });
        });
    }

    const reportTools = (placeholder, value, chips) => `<div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">${placeholder}</span><input type="search" placeholder="${placeholder}" autocomplete="off" value="${esc(value)}"></label>
        <div class="dt-chips" role="group" aria-label="Show">${chips.map(([key, label]) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`).join('')}</div></div>`;

    function drawReport(path, again) {
        const main = document.getElementById('main-content');
        if (!main || notHereYet(main)) return;
        if (!again) Object.assign(reports, { path: '', event: 0, chosen: 0 });
        if (path === 'reports/index') { App.navigate('reports/statistics', { replace: true }); return; } /* the menu of reports is the row of tabs */
        const rows = readServices().filter((x) => path !== 'reports/statistics' || x.status !== 'Cancelled');
        const asked = new URLSearchParams(location.hash.split('?')[1] || '').get('event_id');
        const aboutService = path !== 'reports/member_history';
        if (aboutService && path !== 'reports/statistics' && !asked && rows.length) { App.navigate(`${path}?event_id=${firstService(path, rows)}`, { replace: true }); return; }

        main.classList.add('dt-page');
        const up = document.querySelector('.topbar-up');
        if (up) up.remove();
        const picker = main.querySelector('.report-filter select');
        const chosen = picker ? Number(picker.value) || 0 : 0;
        if (picker) picker.closest('form').remove(); /* the list of services does this */
        const x = rows.find((row) => row.id === chosen);
        const same = reports.path === path;
        if (!same) Object.assign(reports, { q: '', find: '', status: 'All', page: 0, sort: path === 'reports/member_history' || path === 'reports/attendance' ? 'c0' : '', down: false, at: null, top: 0 });
        if (x && (!same || chosen !== reports.chosen)) Object.assign(reports, { show: x.past ? 'past' : 'coming', q: rows.includes(x) && reports.q && !reports.q.toLowerCase().split(/\s+/).every((w) => x.words.includes(w)) ? '' : reports.q });
        const moved = !same || chosen !== reports.chosen;
        Object.assign(reports, { path, rows, chosen });

        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-reports';
        const print = document.querySelector('.topbar-more ~ .overflow-menu [data-report-print]');
        const more = document.querySelector('.topbar-more');
        const printHtml = print ? `<button type="button" class="button-secondary" data-report-print="${esc(print.dataset.reportPrint)}">${icon('print')}Print</button>` : '';
        if (print) { document.getElementById('overflow-menu').remove(); more.remove(); }
        wrap.innerHTML = `
    <nav class="dt-report-tabs" aria-label="Reports">${Object.entries(REPORTS).map(([key, [label]]) => `<a href="${esc(reportLink(key, key === 'reports/member_history' ? 0 : reports.event))}"${key === path ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
        const parts = Array.from(main.childNodes).filter((el) => !(el.matches && el.matches('.page-header')));

        if (path === 'reports/statistics') {
            const totals = main.querySelector('.report-stats');
            totals.insertAdjacentHTML('beforeend', `<div class="stat"><span class="stat-value">${DB.value('SELECT COUNT(*) FROM attendance')}</span><span class="stat-label">Attendance records</span></div>`);
            wrap.append(totals);
        }
        if (!aboutService) {
            const table = main.querySelector('.history-table');
            if (!table) wrap.append(...parts); /* no members yet: the app says what to do */
            else {
                const served = new Map(DB.all('SELECT sr.member_id, MAX(e.event_date) AS day FROM service_records sr INNER JOIN events e ON e.id = sr.event_id GROUP BY sr.member_id').map((m) => [String(m.member_id), m.day]));
                Array.from(table.tBodies[0].rows).forEach((tr) => {
                    tr.cells[0].dataset.worth = tr.querySelector('a').textContent;
                    tr.cells[3].dataset.worth = served.get(tr.querySelector('a').getAttribute('href').split('id=')[1]) || '';
                });
                sortableReport(table);
                table.tBodies[0].insertAdjacentHTML('beforeend', '<tr class="dt-none" hidden><td colspan="5"><p>No matching members. Try another name or code.</p><button type="button" class="button-secondary" data-dt-clear>Show everyone</button></td></tr>');
                const card = document.createElement('section');
                card.className = 'card dt-table dt-report-table';
                card.setAttribute('aria-label', 'Members');
                card.innerHTML = reportTools('Search name or code', reports.find, [['All', 'All'], ['Active', 'Active'], ['Inactive', 'Inactive']]) + '<span class="sr-only dt-count" role="status"></span>';
                card.querySelector('.dt-table-tools').insertAdjacentHTML('beforeend', `<div class="dt-tools-end">${printHtml}</div>`);
                card.append(table);
                card.insertAdjacentHTML('beforeend', PAGER + '<p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> open the member</p>');
                wrap.append(card);
                parts.forEach((el) => el.remove());
            }
        } else if (!rows.length) wrap.append(...parts.filter((el) => el.parentNode === main && !(el.matches && el.matches('.report-filter, h2'))));
        else {
            const columns = document.createElement('div');
            columns.className = 'dt-report-columns';
            columns.innerHTML = `<section class="card dt-report-side" aria-label="Services">${reportTools('Search date or service', reports.q, [['coming', 'Coming'], ['past', 'Past']])}<ul class="dt-report-list" tabindex="0" aria-label="Services"></ul></section><article class="dt-report"></article>`;
            const sheet = columns.querySelector('article');
            sheet.append(...parts.filter((el) => el.parentNode === main && !(el.matches && el.matches('.report-filter, .report-events'))));
            const head = sheet.querySelector('.report-event');
            const [, , open] = REPORTS[path];
            if (head) {
                const title = document.createElement('h2');
                title.textContent = x ? x.type : '';
                head.prepend(title);
                const opener = sheet.querySelector('.report-open');
                const buttons = document.createElement('div');
                buttons.className = 'dt-tools-end';
                buttons.innerHTML = (open && x && x.status !== 'Cancelled' ? `<a class="button-secondary" href="${esc(reportLink(open[0], chosen))}">${open[1]}</a>` : '') + printHtml;
                if (opener) { opener.className = 'button-secondary'; opener.textContent = 'Open Availability'; buttons.prepend(opener); }
                head.append(buttons);
            }
            if (path === 'reports/statistics') { const h = sheet.querySelector('.section-heading'); if (h) h.remove(); }
            sheet.querySelectorAll('.table-scroll').forEach((el) => el.classList.add('card', 'dt-table'));
            const people = Array.from(sheet.querySelectorAll('table')).find((el) => el.tHead.rows[0].cells[0].textContent === 'Member');
            if (people) sortableReport(people);
            wrap.append(columns);
        }
        main.append(wrap);
        drawServiceList();
        drawReportRows();
        const list = wrap.querySelector('.dt-report-list');
        if (list) {
            const on = list.querySelector('[aria-current]');
            list.scrollTop = reports.top;
            if (moved && on && (on.offsetTop < list.scrollTop || on.offsetTop + on.offsetHeight > list.scrollTop + list.clientHeight)) list.scrollTop = on.offsetTop - 80;
            list.addEventListener('scroll', () => { reports.top = list.scrollTop; }, { passive: true });
        }
        focusReport(reports.at);
    }

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        reports.at = !target.closest('.dt-reports') ? null : (target.matches('.dt-search input') ? 'search' : target.dataset.key || null);
    });
    function focusReport(at) {
        const el = at && document.querySelector(at === 'search' ? '.dt-reports .dt-search input' : `.dt-reports [data-key="${at}"]`);
        if (!el) return;
        el.focus({ preventScroll: true });
        if (at === 'search') el.setSelectionRange(el.value.length, el.value.length);
    }

    function moveReports(target, step) {
        const list = document.querySelector('.dt-report-list');
        const box = target.closest('tbody') || list || document.querySelector('.dt-report-table tbody');
        const all = Array.from(box.querySelectorAll('[data-dt-main]')).filter((el) => el.offsetParent);
        const at = all.indexOf(target);
        const next = all[at < 0 ? (step > 0 ? 0 : -1) : at + step];
        if (next) next.focus();
        return true;
    }

    document.addEventListener('input', ({ target }) => {
        if (!target.matches('.dt-reports .dt-search input')) return;
        if (target.closest('.dt-report-side')) { reports.q = target.value; drawServiceList(); }
        else { Object.assign(reports, { find: target.value, page: 0 }); drawReportRows(); }
    });
    document.addEventListener('click', ({ target }) => {
        if (!onReports()) return;
        let el;
        if ((el = target.closest('.dt-report-list a'))) reports.event = Number(el.dataset.key.slice(1));
        else if ((el = target.closest('.dt-report-side [data-dt-show]'))) { reports.show = el.dataset.dtShow; drawServiceList(); }
        else if ((el = target.closest('[data-dt-show]'))) { Object.assign(reports, { status: el.dataset.dtShow, page: 0 }); drawReportRows(); }
        else if ((el = target.closest('[data-dt-sort]'))) {
            const key = el.dataset.dtSort;
            Object.assign(reports, { down: reports.sort === key && !reports.down, sort: key, page: 0 });
            drawReportRows();
            document.querySelector(`.dt-reports [data-dt-sort="${key}"]`).focus();
        } else if ((el = target.closest('[data-dt-page]'))) {
            reports.page += Number(el.dataset.dtPage);
            drawReportRows();
            if (el.disabled) document.querySelector('.dt-pager button:not(:disabled)').focus();
        } else if (target.closest('[data-dt-clear]')) {
            Object.assign(reports, { find: '', status: 'All', page: 0 });
            document.querySelector('.dt-reports .dt-search input').value = '';
            drawReportRows();
            focusReport('search');
        } else if ((el = target.closest('.dt-report-table tbody tr[data-order]')) && !target.closest('a') && !String(getSelection())) el.querySelector('[data-dt-main]').click();
    });

    /* ------------------------------------------------------- AI helper */

    /*
     * The app's own questions and answers, with the questions it answers itself always beside them. A click on one goes
     * the app's way (data-ask-chip), so what it answers and what goes to the AI stays the app's.
     */
    const helper = { text: '', at: null };
    const HELPER_ASKS = [
        ['The next service', ['When is the next service?', 'Who is assigned for the next service?', 'Which posts are still open for the next service?', 'Who has not answered for the next service?', 'Who can serve for the next service?', 'Who cannot serve for the next service?']],
        ['Using the app', ['How do I assign ushers?', 'How do I record attendance?', 'How do I invite a member?', 'How do I post an announcement?']],
    ];
    const onHelper = () => !!document.querySelector('.dt-helper');
    const helperBox = () => document.querySelector('.dt-helper .chat-form textarea');

    /** Each answer can be copied, to put it in a message or an announcement. */
    function addCopies(log) {
        log.querySelectorAll('.chat-msg:not(.is-mine, .is-pending)').forEach((li) => {
            if (!li.querySelector('[data-dt-copy]')) li.insertAdjacentHTML('beforeend', `<button type="button" class="button-ghost" data-dt-copy>${icon('copy')}Copy</button>`);
        });
        /* The line for copying made the last answer longer: show its end, or a long answer from its start, as the app does. */
        const last = log.lastElementChild;
        if (last && last.offsetHeight <= log.clientHeight) log.scrollTop = log.scrollHeight;
        const box = helperBox();
        if (box) helper.text = box.value; /* a question without an answer is put back in the box */
    }

    function drawHelper(again) {
        const main = document.getElementById('main-content');
        if (!main) return;
        main.classList.add('dt-page');
        const up = document.querySelector('.topbar-up');
        if (up) up.remove(); /* the menu is always there */
        const screen = main.querySelector('.ask-screen');
        if (!screen) return; /* the app says how to sign in, or what went wrong */
        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-helper';
        wrap.innerHTML = `
    <section class="card dt-talk-panel" aria-label="Questions and answers"><div class="dt-talk-body"></div></section>
    <aside class="card dt-helper-side" aria-label="Questions to choose"><h2>Answered at once</h2>
        ${HELPER_ASKS.map(([title, list]) => `<h3>${title}</h3><ul>${list.map((q) => `<li><button type="button" data-ask-chip data-dt-main>${q}</button></li>`).join('')}</ul>`).join('')}</aside>`;
        const body = wrap.querySelector('.dt-talk-body');
        body.append(screen);
        screen.querySelector('.chat-log').setAttribute('tabindex', '0'); /* the arrow keys scroll it, in every browser */
        body.insertAdjacentHTML('beforeend', '<p class="dt-keys"><kbd>Enter</kbd> ask <span><kbd>Shift</kbd> + <kbd>Enter</kbd> new line</span></p>');
        wrap.querySelector('.dt-helper-side').append(main.querySelector('.ask-note'));
        main.append(wrap);
        const box = helperBox();
        const { text } = helper;
        const log = screen.querySelector('.chat-log');
        addCopies(log);
        new MutationObserver(() => addCopies(log)).observe(log, { childList: true });
        if (text) {
            box.value = text;
            box.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const at = again ? helper.at : 'box';
        const el = at === 'box' ? box : at && Array.from(wrap.querySelectorAll('.dt-helper-side button')).find((b) => b.textContent === at);
        if (el) el.focus({ preventScroll: true });
    }

    document.addEventListener('focusin', ({ target }) => {
        if (target.matches('h1')) return; /* the app starts a drawn page at its title */
        helper.at = target === helperBox() ? 'box' : (target.matches('.dt-helper-side button') ? target.textContent : null);
    });
    document.addEventListener('input', ({ target }) => { if (target === helperBox()) helper.text = target.value; });
    document.addEventListener('click', ({ target }) => {
        const button = target.closest('.dt-helper [data-dt-copy]');
        if (button) App.copy(button.closest('.chat-msg').querySelector('.chat-text').textContent, { toast: 'Answer copied' });
    });
    /* A question chosen from the list does not take away what is being typed. */
    document.addEventListener('click', ({ target }) => {
        const box = helperBox();
        const draft = box && target.closest('.dt-helper-side button') ? box.value : '';
        if (draft) setTimeout(() => { if (box.isConnected && !box.value) { box.value = draft; box.dispatchEvent(new Event('input', { bubbles: true })); } });
    }, true);
    function moveHelper(target, step) {
        const all = Array.from(document.querySelectorAll('.dt-helper-side button'));
        const next = all[all.indexOf(target) + step];
        if (next) next.focus();
        return true;
    }

    /* ------------------------------------------------------ My account */

    /*
     * The app's own form, with both parts open: it checks and saves as before. What only a phone has (the screen lock,
     * reminders, reset codes by text) is left out; a forgotten password goes through the online account (setup/forgot).
     */
    const onAccount = () => !!document.querySelector('.dt-account');

    function drawAccount() {
        const main = document.getElementById('main-content');
        const form = main && main.querySelector('.account-form');
        const theme = main && main.querySelector('.setting-theme');
        if (!form || !theme) return;
        main.classList.add('dt-page');
        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-account';
        const one = App.OnePassword.isOn(Session.user.id);
        const { full_name: name, username } = DB.one('SELECT full_name, username FROM users WHERE id = :id', { id: Session.user.id });
        main.querySelector('.page-desc').textContent = 'Your sign-in and settings on this computer.';
        wrap.innerHTML = `
    <section class="card dt-account-main" aria-labelledby="dt-account-name"><header><span class="avatar" aria-hidden="true">${esc(App.ChatTools.initials(name))}</span>
        <div><h2 id="dt-account-name">${esc(name)}</h2><p>Username: ${esc(username)}</p></div></header>
        <p class="dt-account-note">${one ? `Your password is the one of your online account (${esc(App.OnePassword.read().email)}), the same on your phone. The username is only for this computer.` : 'This sign-in is only for this computer. Your phone keeps its own username and password.'}</p></section>
    <div class="dt-account-side"><section class="card" aria-labelledby="dt-look"><h2 id="dt-look">Settings</h2></section>
        <section class="card dt-show" aria-labelledby="dt-show"></section>
        <section class="card" aria-labelledby="dt-lost"><h2 id="dt-lost">If you forget the password</h2><p>You get an e-mail with a link to choose a new one. It then works on all your devices. This needs the internet.</p></section>
        <section class="card" aria-labelledby="dt-phone-only"><h2 id="dt-phone-only">Only in the phone app</h2><p>The screen lock and the service reminders are set in My account on your phone.</p></section></div>`;

        const problems = main.querySelectorAll('.account-problem');
        const link = main.querySelector('.password-link');
        if (link) wrap.querySelector('#dt-lost').parentElement.append(link);
        const [details, password] = form.querySelectorAll('.online-fold');
        [[details, 'Name and username'], [password, 'Change password']].forEach(([fold, title]) => {
            const body = fold.querySelector('.online-fold-body');
            fold.open = true;
            fold.querySelector('summary').hidden = true;
            const h = document.createElement('h3');
            h.textContent = title;
            body.prepend(h);
        });
        const phone = form.querySelector('#phone').closest('.field');
        if (!phone.querySelector('[aria-invalid="true"], .field-error')) phone.hidden = true;
        const notice = details.querySelector('.notice');
        if (notice) notice.remove(); /* reset codes are text messages */
        const save = form.querySelector('#account-save');
        password.querySelector('.online-fold-body').append(save);
        wrap.querySelector('.dt-account-main').append(...problems, form);
        const list = document.createElement('ul');
        list.className = 'settings-list';
        const app = main.querySelector('[data-app-version]').closest('li');
        list.append(theme, app);
        wrap.querySelector('#dt-look').after(list);
        main.querySelectorAll('.settings, .account-signin').forEach((el) => el.remove());
        main.append(wrap);
        const current = form.querySelector('#current_password, [name="current_password"]');
        const eye = current.parentElement.querySelector('.password-toggle');
        if (eye) eye.remove();
        keepBlank(current);
        drawShowCard(wrap.querySelector('.dt-show'), Session.user);
    }

    /* ------------------------------------------- Show my password (PC) */

    /*
     * The password of this computer can be read back after Windows Hello (PIN, fingerprint or face). It is not a
     * check in the page that could be skipped: the copy is encrypted, and the key comes out of the passkey (WebAuthn
     * PRF) only after Windows Hello said yes. Turning it on makes a key pair. The public half is kept as it is, so a
     * new password is saved at each sign-in without asking; the private half is locked with the key of the passkey.
     * Everything is in this browser only, never in the database, the backups or online.
     */
    const boxKey = (id) => 'ushering-password-box:' + id;
    const readBox = (id) => { try { return JSON.parse(localStorage.getItem(boxKey(id))); } catch (_) { return null; } };
    const writeBox = (id, box) => localStorage.setItem(boxKey(id), JSON.stringify(box));
    const toText = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
    const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const random = (n) => crypto.getRandomValues(new Uint8Array(n));
    const CURVE = { name: 'ECDH', namedCurve: 'P-256' };

    async function aesFrom(secret, info) {
        const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
        return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    }
    async function seal(key, bytes) {
        const iv = random(12);
        return { iv: toText(iv), data: toText(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)) };
    }
    const unseal = (key, sealed) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: toBytes(sealed.iv) }, key, toBytes(sealed.data));

    async function sealPassword(box, password) {
        const theirs = await crypto.subtle.importKey('jwk', box.open, CURVE, false, []);
        const once = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
        const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, once.privateKey, 256);
        const sealed = await seal(await aesFrom(secret, 'password'), new TextEncoder().encode(password));
        return Object.assign(sealed, { once: await crypto.subtle.exportKey('jwk', once.publicKey) });
    }

    /** What Windows Hello gives back for this passkey, or null when it can't keep keys. */
    const secretOf = (credential) => {
        const { prf } = credential.getClientExtensionResults();
        return prf && prf.results && prf.results.first ? prf.results.first : null;
    };
    async function askHello(id, salt) {
        const credential = await navigator.credentials.get({ publicKey: {
            challenge: random(32), userVerification: 'required', timeout: 120000,
            allowCredentials: [{ type: 'public-key', id: toBytes(id), transports: ['internal'] }],
            extensions: { prf: { eval: { first: toBytes(salt) } } },
        } });
        if (!(new Uint8Array(credential.response.authenticatorData)[32] & 4)) throw new Error('not verified');
        return secretOf(credential);
    }

    async function turnOnShowing(user, password) {
        const salt = toText(random(32));
        const credential = await navigator.credentials.create({ publicKey: {
            challenge: random(32), rp: { name: 'Ushering Ministry (leader)' }, timeout: 120000, attestation: 'none',
            user: { id: random(16), name: user.username + ' (show my password)', displayName: 'Show my password' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
            authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
            hints: ['client-device'],
            extensions: { prf: { eval: { first: toBytes(salt) } } },
        } });
        const id = toText(credential.rawId);
        const { prf } = credential.getClientExtensionResults();
        /* Older browsers only give the key at the second question. */
        const secret = secretOf(credential) || (prf && prf.enabled === false ? null : await askHello(id, salt));
        if (!secret) throw Object.assign(new Error('no key'), { name: 'NotSupportedError' });
        const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
        const box = { id, salt, open: await crypto.subtle.exportKey('jwk', pair.publicKey) };
        box.locked = await seal(await aesFrom(secret, 'private key'), await crypto.subtle.exportKey('pkcs8', pair.privateKey));
        box.password = await sealPassword(box, password);
        writeBox(user.id, box);
    }

    const canShow = (id) => { const box = readBox(id); return !!(box && box.password); };
    let saving = Promise.resolve();
    Object.assign(App, {
        /** Each sign-in and password change: the copy follows by itself, without a question. */
        keepUsedPassword(id, password) {
            saving = saving.then(async () => {
                const box = readBox(id);
                if (box) writeBox(id, Object.assign(box, { password: await sealPassword(box, password) }));
            }).catch((error) => { console.warn(error); });
        },
        forgetPassword(id) { localStorage.removeItem(boxKey(id)); },
        passwordHidden() {},
        async revealPassword(id) {
            await saving;
            const box = readBox(id);
            if (!box || !box.password) return { ok: false, detail: 'gone', password: '' };
            let secret;
            try {
                secret = await askHello(box.id, box.salt);
            } catch (error) {
                console.warn(error);
                return { ok: false, detail: error.name === 'NotAllowedError' ? 'cancelled' : 'failed', password: '' };
            }
            try {
                const own = await crypto.subtle.importKey('pkcs8', await unseal(await aesFrom(secret, 'private key'), box.locked), CURVE, false, ['deriveBits']);
                const once = await crypto.subtle.importKey('jwk', box.password.once, CURVE, false, []);
                const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: once }, own, 256);
                return { ok: true, detail: 'ok', password: new TextDecoder().decode(await unseal(await aesFrom(shared, 'password'), box.password)) };
            } catch (error) {
                console.warn(error);
                return { ok: false, detail: 'gone', password: '' };
            }
        },
    });

    /** The button and the place where the password appears; the app's own code (pages-account.js) does the rest. */
    const showHtml = (id) => `<button type="button" class="button-secondary" data-show-password="${id}">${icon('lock')}<span>Show my password</span></button>
            <div class="password-shown" data-password-shown role="status" hidden></div>`;

    async function helloReady() {
        const api = window.PublicKeyCredential;
        try {
            return !!(api && window.isSecureContext && await api.isUserVerifyingPlatformAuthenticatorAvailable());
        } catch (_) {
            return false;
        }
    }

    async function drawShowCard(card, user) {
        const title = '<h2 id="dt-show">Show my password</h2>';
        if (canShow(user.id)) {
            card.innerHTML = `${title}<p>If you forget it, Windows asks for your PIN, fingerprint or face first. A new password is saved by itself.</p>${showHtml(user.id)}
            <button type="button" class="button-ghost" data-dt-show-off>Turn off and delete the saved copy</button>`;
            return;
        }
        const ready = await helloReady();
        card.innerHTML = ready
            ? `${title}<p>See your password when you forget it, after your Windows PIN, fingerprint or face. The copy stays on this computer, locked by Windows Hello.</p>
            <form class="dt-show-form" novalidate><div class="field"><label for="dt-show-password">Your password now</label><input id="dt-show-password" type="password" autocomplete="off"></div>
            <p class="field-error" role="alert" hidden></p><button type="submit" class="button-secondary">${icon('lock')}<span>Turn on</span></button></form>`
            : `${title}<p>This needs a Windows Hello PIN. In Windows, open Settings, Accounts, Sign-in options, and set up a PIN. Then open this page again.</p>`;
        const field = card.querySelector('input');
        if (field) keepBlank(field);
    }

    document.addEventListener('submit', async (event) => {
        const form = event.target.closest('.dt-show-form');
        if (!form) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const button = form.querySelector('button');
        if (button.disabled) return;
        const box = form.querySelector('input');
        const problem = form.querySelector('.field-error');
        const say = (text) => { problem.textContent = text; problem.hidden = !text; };
        const user = DB.one('SELECT id, username, password_hash FROM users WHERE id = :id', { id: Session.user.id });
        button.disabled = true;
        say('');
        try {
            if (!box.value) { say('Enter your password.'); box.focus(); return; }
            if (!await App.verifyPassword(box.value, user.password_hash)) { say('That password is not correct.'); box.focus(); return; }
            await turnOnShowing(user, box.value);
            await drawShowCard(form.closest('.card'), user);
            App.toast('Turned on. Your password now opens only with Windows Hello.', { kind: 'success' });
        } catch (error) {
            console.warn(error);
            say(error.name === 'NotAllowedError' ? 'Windows Hello was cancelled. Try again.'
                : 'This computer can’t lock the password yet. Update Windows 11 and Chrome, then try again. Nothing was saved.');
        } finally {
            button.disabled = false;
        }
    }, true);

    document.addEventListener('click', (event) => {
        const off = event.target.closest('[data-dt-show-off]');
        if (!off) return;
        App.forgetPassword(Session.user.id);
        drawShowCard(off.closest('.card'), Session.user);
        App.toast('Turned off. The saved copy is deleted.', { kind: 'info' });
    });

    /*
     * A password the browser fills in must not be readable with the eye button: anyone at the computer could press
     * it. In My account the box also stays empty until someone types in it.
     */
    function keepBlank(field) {
        field.readOnly = true;
        field.autocomplete = 'off';
        field.addEventListener('focus', () => { field.readOnly = false; });
        field.addEventListener('blur', () => { if (!field.value) field.readOnly = true; });
    }
    const filledIn = (field) => { try { return field.matches(':autofill'); } catch (_) { return false; } };
    document.addEventListener('beforeinput', ({ target }) => { if (target.type === 'password' && filledIn(target)) target.dataset.dtFilled = '1'; }, true);
    document.addEventListener('input', ({ target }) => { if (target.dataset && target.dataset.dtFilled && !target.value) delete target.dataset.dtFilled; }, true);
    document.addEventListener('click', (event) => {
        const eye = event.target.closest && event.target.closest('.password-toggle');
        const field = eye && eye.parentElement.querySelector('input');
        if (!field || field.type !== 'password' || !(field.dataset.dtFilled || filledIn(field))) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        App.toast('The browser filled this in, so it stays hidden. To see what you type, clear the box first.', { kind: 'info' });
    }, true);

    /* ------------------------------------------------ Backup & restore */

    /*
     * The app's own backup card, restore rows and "Check before you restore", side by side. A backup is downloaded
     * (Share needs a phone), and a file can also be dropped on the page. With the shared schedule on, a restore goes to
     * every device, so the page says so before the button.
     */
    const onBackup = () => !!document.querySelector('.dt-backup');

    function drawBackup() {
        const main = document.getElementById('main-content');
        const card = main && main.querySelector('.backup-card');
        const restore = main && main.querySelector('.restore-section');
        if (!card || !restore) return;
        main.classList.add('dt-page');
        const shared = usesShared();
        const about = shared
            ? 'The shared schedule is also online. A backup is a copy you can go back to if something goes wrong.'
            : 'All ministry data is kept only on this computer. Keep a recent backup somewhere safe.';

        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-backup';
        const heading = document.createElement('h2');
        heading.textContent = 'Back up';
        const line = document.createElement('p');
        line.className = 'dt-backup-about';
        line.textContent = about;
        card.prepend(heading, line);
        main.querySelector('.page-desc').remove(); /* said in the card */
        card.querySelector('[data-backup-share]').remove();
        const save = card.querySelector('[data-backup-save]');
        save.className = 'button';
        save.querySelector('.button-label').textContent = 'Download backup';
        const holds = card.querySelector('.form-help');
        holds.textContent = `It holds ${holds.textContent.trim()}`;
        holds.insertAdjacentHTML('afterend', '<p class="form-help">The file goes to your Downloads folder. Copy it to a USB drive or your own Google Drive. It has the names and numbers of your members, so don’t post it in a group chat.</p>');

        const everyone = 'The shared schedule changes too: your phone, the other leaders and the ushers get this data.';
        const preview = main.querySelector('.restore-preview');
        const undo = main.querySelector('.undo-restore');
        if (preview) {
            /* What there is now, where the backup has another number. */
            const now = ['members', 'events', 'assignments', 'attendance'].map((table) => Number(DB.value(`SELECT COUNT(*) FROM ${table}`)));
            const values = Array.from(preview.querySelectorAll('.stat'));
            values.forEach((stat, i) => {
                if (Number(stat.querySelector('.stat-value').textContent) !== now[i]) stat.insertAdjacentHTML('beforeend', `<span class="dt-now">Now ${now[i]}</span>`);
            });
            /* A new computer's first automatic copy is empty; restoring it would empty the shared schedule for everyone. */
            if (shared && now[0] && preview.querySelector('.button-danger') && Number(values[0].querySelector('.stat-value').textContent) === 0) {
                preview.querySelectorAll('.notice-warn, .restore-note').forEach((el) => el.remove());
                preview.querySelector('.button-danger').closest('form').remove();
                preview.querySelector('.form-actions').insertAdjacentHTML('beforebegin', '<div class="notice-danger dt-everyone"><p class="notice-title">This copy has no members</p><p>It is from before this computer got the shared schedule. Restoring it would empty the schedule for everyone, so it can’t be used here.</p></div>');
            }
        }
        if (shared) {
            /* From app 1.43 on, the app's own page says this. */
            if (preview && preview.querySelector('.button-danger') && !preview.querySelector('.restore-everyone')) {
                const warn = document.createElement('div');
                warn.className = 'notice-danger dt-everyone';
                warn.innerHTML = `<p class="notice-title">This is not only for this computer</p><p>${everyone}</p>`;
                preview.querySelector('.notice-warn').before(warn);
            }
            main.querySelectorAll('.undo-restore form, .import-card form').forEach((form) => { if (!form.dataset.confirm.includes('The shared schedule changes too')) form.dataset.confirm += ` ${everyone}`; });
        }

        const pick = restore.querySelector('.restore-options .file-pick');
        pick.classList.add('dt-drop');
        pick.querySelector('.dash-row-title').textContent = 'Choose a backup file, or drop it here';
        /* One thing at a time: the file being checked takes the place of the ways to choose one. */
        if (preview) restore.querySelector('.restore-options').replaceWith(preview);
        wrap.append(card, restore);
        if (undo) main.append(undo);
        main.append(wrap);
    }

    /* A file dropped beside the box must not replace the app with the file. */
    ['dragover', 'dragleave', 'drop'].forEach((type) => document.addEventListener(type, (event) => {
        if (!onBackup() || !event.dataTransfer || !Array.from(event.dataTransfer.types).includes('Files')) return;
        const box = event.target instanceof Element ? event.target.closest('.dt-drop') : null;
        const input = document.querySelector('.dt-drop input');
        if (type !== 'dragleave') event.preventDefault();
        if (type === 'dragover') event.dataTransfer.dropEffect = box ? 'copy' : 'none';
        document.querySelectorAll('.dt-drop').forEach((el) => el.classList.toggle('is-over', type === 'dragover' && el === box));
        if (type !== 'drop' || !box || !input || !event.dataTransfer.files.length) return;
        const one = new DataTransfer();
        one.items.add(event.dataTransfer.files[0]);
        input.files = one.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }));

    /* ---------------------------------------------------- Online & notifications */

    /*
     * The app's list of ushers as a table, with the app's own form (Invite, New code) in each row, beside the app's own
     * settings. 1.48: a test notification goes through the relay, so it can be sent from here too.
     */
    const joined = { rows: [], q: '', show: 'off', sort: 'name', down: false, page: 0, at: null };
    const JOINED_PAGE = 10;
    const JOINED_COLUMNS = [['name', 'Usher'], ['state', 'Status']];
    const onJoined = () => !!document.querySelector('.dt-online');

    function readJoined(main) {
        const members = new Map(DB.all(`SELECT m.id, m.full_name, m.gender, p.updated_at AS photo_updated_at FROM members m LEFT JOIN member_photos p ON p.member_id = m.id`).map((m) => [String(m.id), m]));
        return Array.from(main.querySelectorAll('#online-ushers > .online-usher')).map((li) => {
            const form = li.querySelector('form');
            const id = form.elements.member_id.value;
            const meta = li.querySelector('.online-usher-meta');
            const code = (/code (\S+)/.exec(meta ? meta.textContent : '') || [])[1] || '';
            const on = li.dataset.state === 'on';
            const push = on && !!li.querySelector('[data-usher-push="1"]');
            return { key: 'm' + id, id, name: li.dataset.search, face: App.memberAvatar(members.get(id), 'small'), form, on, push, code, state: on ? (push ? 3 : 2) : (code ? 1 : 0) };
        });
    }

    const JOINED_STATES = [['', 'Not invited yet', ''], ['', 'Invited', 'Has not used the code yet'], ['ok', 'On the app', 'Notifications not turned on yet'], ['ok', 'On the app', 'Notifications on']];

    function shownJoined() {
        const words = joined.q.toLowerCase().split(/\s+/).filter(Boolean);
        const way = joined.down ? -1 : 1;
        return joined.rows.map((x, order) => ({ x, order }))
            .filter(({ x }) => (joined.show === 'all' || x.on === (joined.show === 'on')) && words.every((w) => x.name.toLowerCase().includes(w)))
            .sort((a, b) => (joined.sort === 'state' ? (a.x.state - b.x.state) * way : (a.order - b.order) * way) || a.order - b.order).map(({ x }) => x);
    }

    function drawJoined() {
        const table = document.querySelector('.dt-online table');
        if (!table) return;
        const all = shownJoined();
        const pages = Math.max(1, Math.ceil(all.length / JOINED_PAGE));
        joined.page = Math.min(joined.page, pages - 1);
        const rows = all.slice(joined.page * JOINED_PAGE, (joined.page + 1) * JOINED_PAGE);
        table.tHead.innerHTML = `<tr>${sortHead(JOINED_COLUMNS, joined.sort, joined.down)}<th scope="col" class="dt-code">Invite code</th><th scope="col"><span class="sr-only">Actions</span></th></tr>`;
        table.tBodies[0].innerHTML = rows.map((x) => {
            const [tone, label, about] = JOINED_STATES[x.state];
            return `<tr data-key="${x.key}"><th scope="row"><a class="dt-usher" href="#/members/view?id=${x.id}" data-dt-main>${x.face}<span class="dt-clip" title="${esc(x.name)}">${esc(x.name)}</span></a></th>
                <td><span class="pill${tone ? ' pill-ok' : ''}">${label}</span>${about ? `<small>${about}</small>` : ''}${x.code ? `<small class="dt-code dt-code-under">${esc(x.code)}</small>` : ''}</td><td class="dt-code">${esc(x.code)}</td>
                <td class="dt-act"><button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td></tr>`;
        }).join('') || `<tr class="dt-none"><td colspan="4"><p>${joined.q ? 'No matching ushers. Try another name.' : joined.show === 'on' ? 'No one is on the app yet. Invite an usher to start.' : 'Everyone is on the app.'}</p><button type="button" class="button-secondary" data-dt-clear>Show everyone</button></td></tr>`;
        rows.forEach((x) => { if (!x.on) table.querySelector(`tr[data-key="${x.key}"] .dt-act`).prepend(x.form); });
        document.querySelectorAll('.dt-online [data-dt-show]').forEach((el) => {
            el.setAttribute('aria-pressed', String(el.dataset.dtShow === joined.show));
            el.querySelector('b').textContent = joined.rows.filter((x) => el.dataset.dtShow === 'all' || x.on === (el.dataset.dtShow === 'on')).length;
        });
        document.querySelector('.dt-online .dt-count').textContent = `${all.length} ${all.length === 1 ? 'usher' : 'ushers'} shown`;
        drawPager(joined.page, pages, JOINED_PAGE, rows.length, all.length);
    }

    function drawOnline(again) {
        const main = document.getElementById('main-content');
        if (!main) return;
        main.classList.add('dt-page', 'dt-online-page');
        const status = main.querySelector('#online-status');
        const folds = main.querySelector('.online-folds');
        if (!status || !folds) return; /* signing in, or a step before the schedule is online: the app's own card */
        const list = main.querySelector('#online-ushers');
        const section = main.querySelector('.online-section');
        if (!again) Object.assign(joined, { q: '', show: '', sort: 'name', down: false, page: 0, at: null });
        joined.rows = list ? readJoined(main) : [];
        if (!joined.show) joined.show = joined.rows.some((x) => !x.on) ? 'off' : 'on';

        const wrap = document.createElement('div');
        wrap.className = 'dt-board dt-online';
        const chip = (key, label) => `<button type="button" data-dt-show="${key}">${label} <b></b></button>`;
        const adopt = main.querySelector('form:has(input[value="adopt_shared"])');
        const problem = section.querySelector('.notice-danger');
        wrap.innerHTML = `<div class="dt-online-columns"><section class="card dt-table" aria-labelledby="dt-ushers">
        <h2 id="dt-ushers">Ushers on the app</h2>
        ${list ? `<div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search ushers</span><input type="search" placeholder="Search by name" autocomplete="off" value="${esc(joined.q)}"></label>
            <div class="dt-chips" role="group" aria-label="Show">${chip('off', 'Not yet')}${chip('on', 'On the app')}${chip('all', 'All')}</div><span class="sr-only dt-count" role="status"></span></div>
        <table><thead></thead><tbody></tbody></table>${PAGER}
        <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> open the member <span>Right-click an usher for more</span></p>` : ''}</section>
        <aside aria-label="Settings"></aside></div>`;
        if (problem) wrap.querySelector('h2').after(problem);
        wrap.prepend(status);
        if (adopt) wrap.prepend(adopt.closest('.online-card'));
        const leaders = folds.querySelector('[data-fold="leaders"]');
        if (!again && leaders) leaders.open = true;
        wrap.querySelector('aside').append(folds);
        main.querySelectorAll('.online-section').forEach((el) => el.remove());
        main.append(wrap);
        if (list) drawJoined();
        if (again && !App.isSheetOpen()) focusJoined(joined.at);
    }

    document.addEventListener('focusin', ({ target }) => {
        if (!onJoined() || target.matches('h1')) return; /* the app starts a drawn page at its title */
        const tr = target.closest('.dt-online tbody tr[data-key]');
        joined.at = tr ? { key: tr.dataset.key } : (target.matches('.dt-online .dt-search input') ? { search: true } : null);
    });
    function focusJoined(at) {
        const el = at && document.querySelector(at.search ? '.dt-online .dt-search input' : `.dt-online tr[data-key="${at.key}"] [data-dt-main]`);
        if (!el) return;
        el.focus({ preventScroll: true });
        if (at.search) el.setSelectionRange(el.value.length, el.value.length);
    }

    function moveJoined(target, step) {
        const all = Array.from(document.querySelectorAll('.dt-online tbody [data-dt-main]'));
        const tr = target.closest('tr');
        const next = all[tr ? all.findIndex((el) => tr.contains(el)) + step : (step > 0 ? 0 : all.length - 1)];
        if (next) next.focus();
        return true;
    }

    const joinedItems = (x) => (x.on ? menuLink('#/chats/view?with=m' + x.id, 'message', 'Message') : menuButton(`data-dt-invite="${x.key}"`, 'plus', x.code ? 'New code' : 'Invite'))
        + menuLink('#/members/view?id=' + x.id, 'user', 'Open profile') + (x.push ? menuButton(`data-dt-test="${x.key}"`, 'bell', 'Send a test notification') : '') + (x.on ? menuButton(`data-dt-unlink="${x.key}"`, 'trash', 'Remove from the app', ' is-danger') : '');

    document.addEventListener('input', ({ target }) => {
        if (!target.matches('.dt-online .dt-search input')) return;
        Object.assign(joined, { q: target.value, page: 0 });
        drawJoined();
    });
    document.addEventListener('click', ({ target }) => {
        if (!onJoined()) return;
        let el;
        if ((el = target.closest('[data-dt-show]'))) { Object.assign(joined, { show: el.dataset.dtShow, page: 0 }); drawJoined(); }
        else if ((el = target.closest('[data-dt-sort]'))) {
            const key = el.dataset.dtSort;
            Object.assign(joined, { down: joined.sort === key && !joined.down, sort: key, page: 0 });
            drawJoined();
            document.querySelector(`.dt-online [data-dt-sort="${key}"]`).focus();
        } else if ((el = target.closest('[data-dt-page]'))) {
            joined.page += Number(el.dataset.dtPage);
            drawJoined();
            if (el.disabled) document.querySelector('.dt-pager button:not(:disabled)').focus();
        } else if (target.closest('[data-dt-clear]')) {
            Object.assign(joined, { q: '', show: 'all', page: 0 });
            document.querySelector('.dt-online .dt-search input').value = '';
            drawJoined();
            focusJoined({ search: true });
        } else if ((el = target.closest('[data-dt-invite]'))) joined.rows.find((x) => x.key === el.dataset.dtInvite).form.querySelector('button').click();
        else if ((el = target.closest('[data-dt-test]'))) {
            const x = joined.rows.find((row) => row.key === el.dataset.dtTest);
            document.querySelectorAll('.dt-unlink-form').forEach((old) => old.remove());
            const form = document.createElement('form');
            form.className = 'dt-unlink-form';
            form.method = 'post';
            form.hidden = true;
            form.dataset.action = 'online/index';
            form.innerHTML = `${hidden({ member_id: x.id })}<button type="submit" name="action" value="test">Send</button>`;
            document.querySelector('.dt-online').append(form);
            form.querySelector('button').click();
        } else if ((el = target.closest('[data-dt-unlink]'))) {
            /* The same form and question as in the app's ⋮ menu. */
            const x = joined.rows.find((row) => row.key === el.dataset.dtUnlink);
            document.querySelectorAll('.dt-unlink-form').forEach((old) => old.remove());
            const form = document.createElement('form');
            form.className = 'dt-unlink-form';
            form.method = 'post';
            form.hidden = true;
            Object.assign(form.dataset, { action: 'online/index', confirm: `${x.name}’s phone will stop getting the schedule and notifications. You can invite them again later.`, confirmTitle: 'Remove from the app?', confirmOk: 'Remove', confirmDanger: '' });
            form.innerHTML = `${hidden({ member_id: x.id })}<button type="submit" name="action" value="unlink">Remove</button>`;
            document.querySelector('.dt-online').append(form);
            form.querySelector('button').click();
        } else if ((el = target.closest('.dt-online tbody tr[data-key]')) && !target.closest('a, button') && !String(getSelection())) el.querySelector('[data-dt-main]').click();
    });

    /* ----------------------------------------------------- every page */

    let ready = false; /* the copy on this computer is open: set by the first page drawn */
    let filling = false;
    let choosing = false;
    let lastPath = '';

    /** What of a page came in when its list stays beside it (App 1.53, core.js moveIn); null = the whole page. */
    App.motionPane = (from, to) => {
        const [module, page] = to.split('/');
        if (!wide.matches || from.split('/')[0] !== module || (from === to && page === 'index')) return null;
        const pane = { members: '.dt-crew .dt-panel', events: '.dt-events .dt-panel', chats: '.dt-chats .dt-talk-panel' }[module];
        return pane ? document.querySelector(pane) : null;
    };

    document.addEventListener('ushering-render', (event) => {
        ready = true;
        const { path } = event.detail || {};
        const chatting = ['chats/index', 'chats/view'].includes(path) && wide.matches && !!Session.user;
        if (!chatting) stopListening();
        if (path === 'auth/login') {
            if (!hasLogin()) { App.navigate('setup/index', { replace: true }); return; }
            const usher = document.querySelector('.auth-usher');
            if (usher) { usher.href = '../'; usher.textContent = 'I’m an usher: open the usher app'; }
            const forgot = document.querySelector('.auth-forgot');
            if (forgot) forgot.href = '#/setup/forgot';
        }
        if (!Session.user || (path || '').startsWith('setup/')) return;
        if (askAccount(path) || arriving(path)) return;
        shownMessage = '';
        drawSync();
        drawBadges();
        readMessages();
        filling = !!syncState().filling;
        if (path === 'index' && wide.matches) drawDashboard();
        if (path === 'assignments/index' && wide.matches && !onBoard()) drawAssignments();
        if (LISTS[path] && wide.matches) {
            if (onPeople()) redrawPeople();
            else drawPeoplePage(LISTS[path], lastPath === path);
        }
        if (path === 'proxies/index' && wide.matches && !onSwaps()) drawReplacements(lastPath === path);
        if (path === 'schedule/index' && wide.matches && !onPlan()) drawSchedule(lastPath === path);
        if ((['members/index', 'members/view'].includes(path) || (formKind(path) && path.startsWith('members/'))) && wide.matches && !onCrew()) drawMembers(path, lastPath.startsWith('members/'));
        if ((['events/index', 'events/view'].includes(path) || (formKind(path) && path.startsWith('events/'))) && wide.matches && !onDates()) drawEvents(path, lastPath.startsWith('events/'));
        if (path === 'event_roles/index' && wide.matches) {
            if (onSlots()) redrawSlots();
            else drawSlotsPage(lastPath === path);
        }
        if (chatting && !onTalks()) drawChats(path, lastPath.startsWith('chats/'));
        if (path === 'news/index' && wide.matches && !onNotices()) drawNoticePage(lastPath === path);
        if (path === 'inbox/index' && wide.matches && !onAlerts()) drawAlertPage(lastPath === path);
        if ((REPORTS[path] || path === 'reports/index') && wide.matches && !onReports()) drawReport(path, lastPath.startsWith('reports/'));
        if (path === 'ask/index' && wide.matches && !onHelper()) drawHelper(lastPath === path);
        if (path === 'account/index' && wide.matches && !onAccount()) drawAccount();
        if (path === 'backup/index' && wide.matches && !onBackup()) drawBackup();
        if (path === 'online/index' && wide.matches && !onJoined()) drawOnline(lastPath === path);
        lastPath = path;
        if (path === 'online/index') {
            /* The shared schedule was just chosen: show it coming in. */
            if (choosing && usesShared()) { choosing = false; App.navigate('index', { replace: true }); return; }
            choosing = !!sync().needsAdopt;
        }
    });

    function tick() {
        if (!ready || document.hidden || !Session.user) return;
        const here = App.currentRoute().path;
        if (here.startsWith('setup/') || askAccount(here)) return;
        if (arriving(here)) return;
        drawSync();
        drawBadges();
        /* The "getting the schedule" picture goes away by itself, also when the shared schedule is empty. */
        const now = !!syncState().filling;
        if (filling && !now && ['index', 'assignments/index', 'availability/index', 'attendance/index', 'proxies/index', 'schedule/index', 'members/index', 'events/index', 'event_roles/index'].includes(App.currentRoute().path)) App.rerender();
        /* The first answers came in without anything to tell: "Checking" is over. */
        else if (onSwaps() && swaps.live !== requestsLive() && !(App.isDirty && App.isDirty())) App.rerender();
        filling = now;
    }
    setInterval(tick, 2000);
    window.addEventListener('online', tick);
    window.addEventListener('offline', tick);
    /* A sheet of paper is narrower than the window: printing must not draw the page again. */
    let printing = false;
    window.addEventListener('beforeprint', () => { printing = true; });
    window.addEventListener('afterprint', () => { setTimeout(() => { printing = false; }, 300); });
    wide.addEventListener('change', () => { if (!printing && ready && Session.user && !(App.isDirty && App.isDirty())) App.rerender(); });

    if ('serviceWorker' in navigator && window.isSecureContext) {
        /* 1.22: a new version takes over by itself (sw.js); then open it, but never over someone's work:
         * right after the app was opened, or while nobody looks at it. */
        const hadController = !!navigator.serviceWorker.controller;
        let newer = false;
        const openNewer = async () => {
            const typing = Array.from(document.querySelectorAll('input:not([type="hidden"]), textarea')).some((el) => el.type !== 'checkbox' && el.type !== 'radio' && el.value !== el.defaultValue);
            const quiet = document.hidden || performance.now() < 20000;
            if (!quiet || typing || (App.isDirty && App.isDirty()) || document.querySelector('dialog[open], [role="dialog"], [aria-busy="true"]')) { setTimeout(openNewer, 3000); return; }
            if (Session.user && App.isOpen()) await DB.persist();
            location.reload();
        };
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!hadController || newer) return;
            newer = true;
            openNewer();
        });
        navigator.serviceWorker.register('sw.js').then((reg) => {
            document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
        }).catch((error) => console.warn(error));
    }

    window.UsheringDesktop = { start };
}());
