/*
 * 1.46: one sign-in on every phone. The e-mail and password of the online leader account open the app on a
 * new phone, and the shared schedule replaces the starting data by itself (dataReady in pages-online.js).
 * A phone that already has its own data keeps its username and password; there the e-mail only works when
 * it is the online account this phone is signed in to.
 * 1.51: that password is then the only one, also for the username (one-password.js).
 */
(function () {
    'use strict';

    const { esc, icon, field, route, redirect, Session } = window.App;
    const online = () => window.App.Online.internals;

    /** A new phone: nothing of its own yet, and no online account. */
    const isNewPhone = () => !!window.App.Online.config() && !online().onlineEnabled() && DB.sync.isStartingCopy();

    async function connect(email, password) {
        const o = online();
        const { leader } = window.App.Online;
        await o.withTimeout(window.App.Online.ensureFirebase(), o.NET_TIMEOUT_MS);
        const before = o.currentUser();
        await o.withTimeout(o.fb.auth.signInWithEmailAndPassword(email, password), o.NET_TIMEOUT_MS);
        leader.role = null;
        try {
            await o.readRole();
            if (!o.isLeaderRole()) throw new Error('That account is not a leader account. Use the e-mail shown in Online & notifications on your other phone.');
        } catch (error) {
            if (!before) await o.fb.auth.signOut();
            leader.role = null;
            throw error;
        }
        o.setItem('ushering-online-enabled', '1');
        return leader.role;
    }

    /** The starting login is the main leader's; another leader gets a login of their own. */
    function loginFor(email, role) {
        const main = DB.one('SELECT id, username, full_name FROM users ORDER BY id LIMIT 1');
        if (role === 'owner' && main) return main;
        const name = email.split('@')[0].replace(/[^A-Za-z0-9._-]/g, '').slice(0, 30);
        let username = name.length < 3 ? 'leader' : name;
        for (let n = 2; DB.one('SELECT id FROM users WHERE username = :username', { username }); n++) username = `${name.slice(0, 26) || 'leader'}${n}`;
        /* No password of its own: this login opens with the e-mail until one is set. */
        DB.run('INSERT INTO users (username, password_hash, full_name) VALUES (:username, :hash, :full_name)', { username, hash: '!', full_name: name || 'Leader' });
        return DB.one('SELECT id, username, full_name FROM users WHERE username = :username', { username });
    }

    function fetchSchedule() {
        window.App.Online.pushData().catch((error) => console.warn(error));
    }

    /** The sign-in page calls this when an e-mail was typed. → { user } or { problem } */
    window.App.emailSignIn = async (email, password) => {
        const o = online();
        const { OnePassword } = window.App;
        const saved = OnePassword.read();
        const known = saved.email === email.toLowerCase()
            ? DB.one('SELECT id, username, full_name, password_hash FROM users WHERE id = :id', { id: saved.userId }) : null;
        if (known && (o.onlineEnabled() || await window.App.verifyPassword(password, known.password_hash))) {
            const opened = await OnePassword.open(known, password, email);
            return opened.user ? opened : { problem: opened.problem || o.plain({ code: 'auth/invalid-credential' }) };
        }
        try {
            if (known || isNewPhone()) {
                const role = await connect(email, password);
                const user = known || loginFor(email, role);
                await OnePassword.adopt(user, password, email);
                await DB.persist();
                fetchSchedule();
                return { user };
            }
            if (o.onlineEnabled()) await o.withTimeout(window.App.Online.ensureFirebase(), o.NET_TIMEOUT_MS);
            const account = o.onlineEnabled() ? o.currentUser() : null;
            if (!account || String(account.email || '').toLowerCase() !== email.toLowerCase()) {
                return { problem: 'On this phone, sign in with your username.' };
            }
            await connect(email, password);
            const user = DB.one('SELECT id, username, full_name FROM users ORDER BY id LIMIT 1');
            await OnePassword.adopt(user, password, email);
            return { user };
        } catch (error) {
            console.warn(error);
            return { problem: o.plain(error) };
        }
    };

    window.App.newPhoneHint = () => (isNewPhone()
        ? '<p class="signin-hint">Leader on a new phone? Use the e-mail and password of your online account. All members, services and assignments then come in by themselves.</p>' : '');

    /* Signed in with the username on a new phone: the same step from the Dashboard. */
    route('setup/connect', async ({ post }) => {
        if (!isNewPhone()) return redirect('index');
        const email = post ? field(post.email) : '';
        let problem = '';
        if (post) {
            const password = typeof post.password === 'string' ? post.password : '';
            if (!email || !password) problem = 'Enter the e-mail and password.';
            else {
                try {
                    await connect(email, password);
                    await window.App.OnePassword.adopt(Session.user, password, email);
                    fetchSchedule();
                    return redirect('index');
                } catch (error) {
                    console.warn(error);
                    problem = online().plain(error);
                }
            }
        }
        document.title = 'Get the schedule — Ushering Ministry';
        document.body.className = 'auth-page';
        return `
    <div class="auth-screen">
        <header class="auth-band">
            <img class="auth-heart" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <p class="auth-brand">Ushering Ministry</p>
        </header>
        <main class="auth-main" id="main-content">
            <h1 class="auth-title">Get the schedule</h1>
            <p class="signin-hint">Use the e-mail and password of your online leader account, the same one as on your other phone or computer.</p>
            <p class="auth-error" role="alert"${problem ? '' : ' hidden'}>${problem ? icon('alert') + `<span>${esc(problem)}</span>` : ''}</p>
            <form method="post" data-action="setup/connect" class="auth-form" novalidate>
                <div class="field"><label for="email">E-mail</label>
                    <input id="email" type="email" name="email" value="${esc(email)}" autocomplete="username" autocapitalize="none" spellcheck="false"></div>
                <div class="field"><label for="connect-password">Password</label>
                    <input id="connect-password" type="password" name="password" autocomplete="current-password"></div>
                <button type="submit" class="button button-block auth-submit" data-busy-label="Signing in…">Sign in</button>
            </form>
            <a class="button-ghost button-block" href="#/index">Not now</a>
        </main>
    </div>`;
    });

    /** The card on top of the Dashboard of a new phone: what to do, what is happening, or what went wrong. */
    function cardHtml() {
        if (isNewPhone()) {
            return `<div class="notice-warn signin-card" role="status"><p><strong>This phone still has the starting data.</strong> Sign in to your online leader account to get the real schedule.</p>
                <a class="button" href="#/setup/connect">Get the schedule</a></div>`;
        }
        if (!online().onlineEnabled() || !DB.sync.isStartingCopy()) return window.App.OnePassword.cardHtml();
        const { data } = window.App.Online;
        if (data.error) {
            return `<div class="notice-danger signin-card" role="alert"><p>The schedule could not be fetched. ${esc(data.error)}</p>
                <button type="button" class="button-secondary" data-signin-retry>Try again</button></div>`;
        }
        if (data.waitingOwner) return '<div class="notice-warn signin-card" role="status"><p>The schedule is not online yet. Open Online &amp; notifications on the main leader’s phone.</p></div>';
        if (data.lastPull) return window.App.OnePassword.cardHtml();
        return '<div class="notice-info signin-card" role="status"><p><strong>Getting the schedule…</strong> Members, services and assignments come in by themselves.</p></div>';
    }

    let shown = '';
    function draw(force) {
        const main = document.getElementById('main-content');
        const here = Session.user && !window.App.Online.usherMode() && window.App.currentRoute().path === 'index' && main;
        if (!here) return;
        const html = cardHtml();
        const card = main.querySelector('.signin-card');
        if (!force && html === shown) return;
        shown = html;
        if (card) card.remove();
        if (html) main.insertAdjacentHTML('afterbegin', html);
    }
    document.addEventListener('ushering-render', () => { ready = true; draw(true); });
    let ready = false;
    setInterval(() => { if (ready && !document.hidden) draw(false); }, 2000);
    document.addEventListener('click', (event) => {
        const button = event.target.closest('[data-signin-retry]');
        if (!button) return;
        button.disabled = true;
        window.App.Online.pushData().then(() => { shown = ''; draw(false); });
    });
}());
