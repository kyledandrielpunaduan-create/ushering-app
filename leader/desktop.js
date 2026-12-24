/*
 * The leader app on a computer (so far: setup, sidebar, Dashboard and Assignments).
 *
 * The app itself is the same code as the Android app; build.py copies it here. This file only adds
 * what a wide screen needs, so the Android app never loads it:
 *  - one tab at a time (two tabs would save over each other's copy of the schedule),
 *  - the first screen on a new computer: a sign-in for this computer (the site ships without data),
 *  - whether this computer is up to date, badges in the menu, and a message when it is not connected,
 *  - the Dashboard in two columns, with the next services as a table,
 *  - Assignments as a table with a panel beside it.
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
        const post = `<th scope="row">${esc(x.post)}${x.group ? `<small>${esc(x.group)}</small>` : ''}</th>`;
        if (x.open) {
            return `<tr data-key="${x.key}" class="is-open">${post}
            <td><span class="dt-usher"><span class="dt-plus">${icon('plus')}</span>Open place</span></td><td></td><td class="dt-served"></td>
            <td class="dt-act"><button type="button" class="button-secondary" data-dt-main data-ops-add="${x.postId}">Add someone<span class="sr-only"> to ${esc(x.post)}</span></button></td></tr>`;
        }
        const replace = x.request || (x.assigned && x.tone === 'no' ? `<button type="button" class="button-secondary" data-ops-replace="${x.id}">Replace<span class="sr-only"> ${esc(x.name)}</span></button>` : '');
        return `<tr data-key="${x.key}"${x.tone ? ` data-tone="${x.tone}"` : ''}>${post}
            <td><button type="button" class="dt-usher" data-dt-main data-ops-person="${x.id}">${x.face}<span>${esc(x.name)}</span></button></td>
            <td><span class="dt-answer">${x.state}</span></td>
            <td class="dt-served">${x.served ? `${esc(App.formatDate(x.served, 'short'))} · ${x.times}×` : 'Not yet'}</td>
            <td class="dt-act">${replace}<a class="button-icon button-ghost dt-quiet" href="#/chats/view?with=m${x.member}" aria-label="Message ${esc(x.name)}" title="Message">${icon('message')}</a><button type="button" class="button-icon button-ghost" data-dt-menu aria-haspopup="menu" aria-label="More for ${esc(x.name)}" title="More">${icon('more')}</button></td></tr>`;
    }

    function drawRows() {
        const table = document.querySelector('.dt-assign table');
        if (!table) return;
        const rows = shownRows();
        table.tHead.innerHTML = `<tr>${COLUMNS.map(([key, label]) => {
            const on = (board.sort || 'post') === key;
            return `<th scope="col" class="dt-${key}" aria-sort="${on ? (board.down ? 'descending' : 'ascending') : 'none'}"><button type="button" data-dt-sort="${key}">${label}<span aria-hidden="true">${on ? (board.down ? '↓' : '↑') : '↕'}</span></button></th>`;
        }).join('')}<th scope="col"><span class="sr-only">Actions</span></th></tr>`;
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

    function servicesHtml() {
        const rows = DB.all(`SELECT id FROM events WHERE status <> 'Cancelled' AND event_date >= :today ORDER BY event_date, start_time, id LIMIT ${SERVICES_MAX}`, { today: DB.today() });
        if (!rows.some((x) => Number(x.id) === board.event)) rows.unshift({ id: board.event });
        return `<nav class="card dt-services" aria-labelledby="dt-services-heading"><h2 id="dt-services-heading">Services</h2>
            <ul>${rows.map((x) => App.eventProgress(x.id)).filter(Boolean).map((p) => `<li><a href="${esc(link('assignments/index', { event_id: p.event.id }))}" data-replace${Number(p.event.id) === board.event ? ' aria-current="true"' : ''}>
                <strong>${esc(App.formatDate(p.event.event_date, 'short'))} · ${esc(App.formatDate(p.event.start_time, 'time'))}</strong><span>${esc([p.event.event_type, p.event.venue].filter(Boolean).join(' · '))}</span>${App.pill(p.stepLabel, p.stepTone)}</a></li>`).join('')}</ul>
            <button type="button" class="button-ghost" data-event-switch="assignments/index" data-event-id="${board.event}" aria-haspopup="dialog">Other services</button></nav>`;
    }

    const boardFillingHtml = () => `<div class="card dt-board-filling" role="status"><span class="sr-only">Getting the schedule…</span>${bone('is-title')}${bone('is-tall').repeat(7)}</div>`;

    function drawAssignments() {
        const main = document.getElementById('main-content');
        if (!main) return;
        const state = syncState();
        if (!hasMembers() && (state.filling || state.setup)) {
            main.classList.add('dt-dash', 'is-empty');
            main.insertAdjacentHTML('beforeend', state.setup ? setupHtml() : boardFillingHtml().replace('card ', 'card dt-filling '));
            return;
        }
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
        wrap.className = 'dt-assign';
        wrap.innerHTML = `
    <div class="dt-tools"><div class="dt-progress"><strong>${open ? `${filled} of ${board.rows.length} places filled` : `All ${filled} places are filled`}</strong>
        <span class="ops-progress" aria-hidden="true">${'<i class="is-filled"></i>'.repeat(filled)}${'<i></i>'.repeat(open)}</span></div><div class="dt-tools-end"></div></div>
    ${collect ? `<p class="notice-info dt-help">${esc(help.textContent)}</p>` : ''}
    <div class="dt-columns">${servicesHtml()}
        <section class="card dt-table" aria-label="Posts and ushers">
            <div class="dt-table-tools"><label class="dt-search">${icon('search')}<span class="sr-only">Search name or post</span><input type="search" placeholder="Search name or post" autocomplete="off" value="${esc(board.q)}"></label>
                <div class="dt-chips" role="group" aria-label="Show">${Object.entries(FILTERS).map(([key, [label, test]]) => `<button type="button" data-dt-show="${key}">${label} ${board.rows.filter(test).length}</button>`).join('')}</div>
                <span class="sr-only dt-count" role="status"></span></div>
            <table><thead></thead><tbody></tbody></table>
            <p class="dt-keys"><kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> open <kbd>Esc</kbd> close <span>Right-click a row for more</span></p>
        </section>
        <aside class="card dt-panel" aria-label="Details" tabindex="-1"></aside>
    </div>`;
        wrap.querySelector('.dt-tools').prepend(bar);
        const end = wrap.querySelector('.dt-tools-end');
        if (suggest) end.append(suggest);
        else if (collect) end.append(collect);
        /* The page's ⋮ menu stands beside the main button. */
        const more = document.querySelector('.topbar-more');
        if (more) {
            const box = document.createElement('div');
            box.className = 'dt-more';
            box.append(more, document.getElementById('overflow-menu'));
            end.append(box);
        }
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
        panel.innerHTML = `<header><div><h2>${esc(x ? (o.kind === 'replace' ? 'Replace ' : '') + x.name : o.title)}</h2>${x ? `<p>${esc([x.post, x.answer].filter(Boolean).join(' · '))}</p>` : ''}</div>
            <button type="button" class="button-icon button-ghost" data-dt-close aria-label="Close" title="Close (Esc)">${icon('x')}</button></header>
            <div class="dt-panel-body ops-sheet">${offers ? offers.html : ''}${o.html}</div>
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
        const from = menu.contains(document.activeElement) && document.querySelector(`.dt-assign tr[data-key="${menu.dataset.key}"] [data-dt-main]`);
        menu.remove();
        if (from) from.focus({ preventScroll: true });
        return true;
    }

    function openMenu(x, left, top) {
        closeMenu();
        const button = (attrs, mark, label, cls) => `<button type="button" role="menuitem" class="overflow-item${cls || ''}" ${attrs}>${icon(mark)}<span>${label}</span></button>`;
        const anchor = (href, mark, label) => `<a role="menuitem" class="overflow-item" href="${esc(href)}">${icon(mark)}<span>${label}</span></a>`;
        const menu = document.createElement('div');
        menu.className = 'overflow-menu dt-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', x.open ? x.post : x.name);
        menu.dataset.key = x.key;
        menu.innerHTML = x.open ? button(`data-ops-add="${x.postId}"`, 'plus', 'Add someone') : [
            x.assigned ? button(`data-ops-replace="${x.id}"`, 'swap', 'Replace') : '',
            anchor('#/chats/view?with=m' + x.member, 'message', 'Message'),
            x.phone.length > 2 ? anchor('tel:' + x.phone, 'phone', 'Call') : '',
            anchor('#/members/view?id=' + x.member, 'user', 'Open profile'),
            x.assigned ? button(`data-dt-remove="${x.id}"`, 'x', 'Remove', ' is-danger') : '',
        ].join('');
        document.querySelector('.dt-assign').append(menu);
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

    document.addEventListener('click', (event) => {
        if (!onBoard()) return;
        const t = event.target;
        const menuButton = t.closest('[data-dt-menu]');
        if (menuButton) {
            const at = menuButton.getBoundingClientRect();
            openMenu(board.rows.find((x) => x.key === menuButton.closest('tr').dataset.key), at.right - 232, at.bottom + 4);
            return;
        }
        closeMenu();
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
        const tr = event.target.closest('.dt-assign tbody tr[data-key]');
        if (!tr) return;
        event.preventDefault();
        const box = tr.getBoundingClientRect();
        const byKey = !event.clientX && !event.clientY;
        openMenu(board.rows.find((x) => x.key === tr.dataset.key), byKey ? box.left + 200 : event.clientX, byKey ? box.bottom : event.clientY);
    });

    document.addEventListener('input', (event) => {
        if (!event.target.matches('.dt-search input')) return;
        board.q = event.target.value;
        drawRows();
    });

    document.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || !onBoard() || App.isSheetOpen()) return;
        const menu = document.querySelector('.dt-menu');
        if (event.key === 'Escape') {
            if (event.target.closest('.dt-more')) return; /* the app closes its own menu */
            if (closeMenu() || closePanel()) event.preventDefault();
            return;
        }
        if (menu && event.key === 'Tab') { closeMenu(); return; }
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (!step) return;
        const inMenu = menu && menu.contains(event.target);
        if (!inMenu && !event.target.closest('.dt-assign tbody, .dt-search')) return;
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
        if (path === 'assignments/index' && wide.matches && !onBoard()) drawAssignments();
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
        if (filling && !now && ['index', 'assignments/index'].includes(App.currentRoute().path)) App.rerender();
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
