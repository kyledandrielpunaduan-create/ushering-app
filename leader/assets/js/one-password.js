/*
 * 1.51: one password for the leader app on every device. It is the password of the online leader account.
 * Each device keeps a hash of it in users.password_hash, so the app also opens without internet.
 *
 * - Signing in asks the online account when there is internet. A password that was changed on another device
 *   works here at once, and the old one stops working. Without internet, the password this device knows opens it.
 * - Changing the password changes the online account first, then this device. Firebase then ends the online
 *   sign-in of the other devices; they go to the sign-in page and take the new password there.
 * - `pending` is the hash of a new password whose change was started: when the internet drops halfway, both the
 *   old and the new password open this device until the online account says which one is right.
 * - A device without an online account keeps a password of its own, as before.
 */
(function () {
    'use strict';

    const { esc, route, redirect, layout, setFlash, Session } = window.App;
    const online = () => window.App.Online.internals;
    /* { email, userId, username, one: true when it is one password, pending, differs, later, hash (1.46-1.50) } */
    const KEY = 'ushering-leader-login';
    const EMAIL_KEY = 'ushering-leader-email';
    const ASK_MS = 8000;
    const CHECK_MS = 60000;
    const LATER_MS = 7 * 24 * 3600 * 1000;
    const WRONG = ['auth/invalid-credential', 'auth/invalid-login-credentials', 'auth/wrong-password', 'auth/user-not-found'];
    /* Without a clear "no" from Firebase, the change may still have happened. */
    const NO_ANSWER = ['timeout', 'auth/network-request-failed', 'auth/internal-error', 'auth/timeout', 'auth/user-token-expired'];
    const CHANGED = 'Your password was changed on another device. Sign in with the new one.';

    const read = () => online().getJson(KEY, null) || {};
    const write = (values) => online().setJson(KEY, Object.assign(read(), values));
    const hashOf = (password) => window.dcodeIO.bcrypt.hash(password, 10);
    const userById = (id) => DB.one('SELECT id, username, full_name, password_hash FROM users WHERE id = :id', { id }) || null;

    /** The saved link when this user's password is the online one. A restored backup with other users doesn't count. */
    function linkOf(user) {
        const link = read();
        return link.one && user && link.userId === user.id && link.username === user.username ? link : null;
    }
    const isOn = (userId) => !!linkOf(userById(userId));

    /** The online account's e-mail, when it is this user's: the only sign-in on this device, or the one it was used with. */
    function emailFor(user) {
        const link = linkOf(user);
        if (link) return link.email;
        const saved = read();
        const mine = saved.userId ? saved.userId === user.id : DB.value('SELECT COUNT(*) FROM users') === 1;
        if (!mine || !online().onlineEnabled()) return '';
        const account = online().currentUser();
        return String((account && !online().memberUser(account) && account.email) || saved.email || online().getItem(EMAIL_KEY) || '').toLowerCase();
    }

    /** Asks the online account. → { answer: 'yes' | 'no' | 'unknown' | 'none', email, error } */
    async function ask(user, password, ms, typedEmail) {
        const o = online();
        if (window.App.Online.usherMode() || !o.onlineEnabled() || !window.App.Online.config()) return { answer: 'none' };
        if (navigator.onLine === false) return { answer: 'unknown', error: { code: 'unavailable' } };
        let email = '';
        try {
            await o.withTimeout(window.App.Online.ensureFirebase(), ms);
            email = typedEmail || emailFor(user);
            if (!email) return { answer: 'none' };
            await o.withTimeout(o.fb.auth.signInWithEmailAndPassword(email, password), ms);
            return { answer: 'yes', email };
        } catch (error) {
            console.warn(error);
            return { answer: WRONG.includes(error && error.code) ? 'no' : 'unknown', email, error };
        }
    }

    /** From now on this user's password here is the online one. */
    async function adopt(user, password, email) {
        const now = userById(user.id);
        const same = await window.App.verifyPassword(password, now.password_hash);
        if (!same) {
            DB.run('UPDATE users SET password_hash = :hash WHERE id = :id', { hash: await hashOf(password), id: user.id });
            await DB.persist();
        }
        online().setJson(KEY, { email: email.toLowerCase(), userId: now.id, username: now.username, one: true });
        online().setItem(EMAIL_KEY, email.toLowerCase());
        window.App.keepUsedPassword(now.id, password);
        return !same;
    }

    /** The online sign-in was renewed: the shared schedule goes on. */
    function goOn() {
        window.App.Online.pushData().catch((error) => console.warn(error));
        online().scheduleSync(3000);
    }

    /**
     * Checks a typed password. → { user } or { problem }
     * `email`: the leader signed in with the e-mail of the online account instead of the username.
     */
    async function open(user, password, email) {
        const linked = linkOf(user);
        const strict = !!linked || !!email;
        const saved = read();
        let known = await window.App.verifyPassword(password, user.password_hash);
        if (!known && linked && linked.pending) known = await window.App.verifyPassword(password, linked.pending);
        if (!known && !linked && email && saved.hash) known = await window.App.verifyPassword(password, saved.hash);
        if (known && !strict) {
            /* Not one password yet. If they happen to be the same, it becomes one by itself; asked once per password. */
            if (saved.differs !== user.password_hash) {
                ask(user, password, online().NET_TIMEOUT_MS).then(async (r) => {
                    if (r.answer === 'yes') { await adopt(user, password, r.email); goOn(); }
                    else if (r.answer === 'no') write({ differs: user.password_hash });
                }).catch((error) => console.warn(error));
            }
            return { user };
        }
        const { answer, email: account, error } = await ask(user, password, known ? ASK_MS : online().NET_TIMEOUT_MS, email);
        if (answer === 'yes') {
            const role = await online().readRole().catch(() => null); /* not reached: the password itself was right */
            if (role === 'other' && !known) return { problem: 'That account is not a leader account.' };
            const changed = await adopt(user, password, account);
            if (changed && !linked) setFlash('success', 'One password now: this device uses the password of your online account.');
            goOn();
            return { user };
        }
        if (answer === 'no') {
            return { problem: known && linked ? CHANGED : '' };
        }
        if (known) return { user };
        if (answer === 'unknown' && strict) {
            return { problem: ['auth/too-many-requests', 'auth/user-disabled'].includes(error && error.code) ? online().plain(error)
                : 'This device could not reach your online account to check that password. If you just changed it on another device, connect to the internet and try again.' };
        }
        return { problem: '' };
    }

    /**
     * Changes the password for every device. → {} or { current, problem }: what to say under "Current password",
     * or above the form. Nothing here changes unless the online account changed.
     */
    async function change(user, current, next) {
        const o = online();
        const offline = 'Changing your password needs the internet, because it changes on all your devices. Nothing was changed.';
        const first = await ask(user, current, o.NET_TIMEOUT_MS);
        if (first.answer === 'no') {
            const old = await window.App.verifyPassword(current, user.password_hash);
            return { current: old ? 'Your password was changed on another device. Type the new one here.' : 'Your current password is not correct.' };
        }
        if (first.answer !== 'yes') {
            const plain = first.error ? o.plain(first.error) : '';
            return { problem: !plain || /^No internet/.test(plain) ? offline : `${plain} Nothing was changed.` };
        }
        write({ pending: await hashOf(next) });
        try {
            await o.withTimeout(o.currentUser().updatePassword(next), o.NET_TIMEOUT_MS);
        } catch (error) {
            console.warn(error);
            if (!NO_ANSWER.includes(error && error.code)) {
                write({ pending: null });
                return { problem: `${o.plain(error)} Nothing was changed.` };
            }
            const { answer } = await ask(user, next, ASK_MS);
            if (answer === 'no') return { problem: 'Your password was not changed. Check the internet and try again.' };
            if (answer !== 'yes') {
                return { problem: 'The internet stopped while your password was changing, so it may have changed already. Next time, sign in with the new password first; if that is not right, use the old one.' };
            }
        }
        await adopt(user, next, first.email);
        return {};
    }

    /** "Is this the password?" for saving the name or number; a password changed elsewhere is taken over. */
    async function check(user, password) {
        if (await window.App.verifyPassword(password, user.password_hash)) return true;
        if (!linkOf(user)) return false;
        const { answer, email } = await ask(user, password, online().NET_TIMEOUT_MS);
        if (answer !== 'yes') return false;
        await adopt(user, password, email);
        return true;
    }

    async function sendLink(email) {
        const o = online();
        await o.withTimeout(window.App.Online.ensureFirebase(), o.NET_TIMEOUT_MS);
        await o.withTimeout(o.fb.auth.sendPasswordResetEmail(email), o.NET_TIMEOUT_MS);
        return `If there is an account for ${email}, an e-mail to choose a new password is on its way. Look in Spam too. Then sign in here with the new password.`;
    }

    /* ----------------------------------------- changed on another device */

    let ended = false;

    /** Goes to the sign-in page, but never over something that is being typed or saved. */
    function endSession() {
        if (!ended || !Session.user) { ended = false; return; }
        if (window.App.isDirty() || document.querySelector('dialog[open], .sheet, [aria-busy="true"], body.is-busy')) {
            setTimeout(endSession, 3000);
            return;
        }
        ended = false;
        Session.logout();
        setFlash('error', CHANGED);
        window.App.navigate('auth/login', { replace: true });
    }

    const watching = () => !window.App.Online.usherMode() && window.App.isOpen() && !!Session.user && online().onlineEnabled() && isOn(Session.user.id);

    /** pages-online.js calls this when the online sign-in starts or ends. It ends when the password changes elsewhere. */
    function accountChanged(account) {
        if (account || ended || !watching()) return;
        ended = true;
        setTimeout(endSession, 0);
    }

    let checkedAt = 0;
    /** While the app is open: is the online sign-in still good? */
    async function look() {
        const { auth } = online().fb;
        if (document.hidden || navigator.onLine === false || !auth || ended || Date.now() - checkedAt < CHECK_MS || !watching()) return;
        checkedAt = Date.now();
        const account = auth.currentUser;
        if (account) {
            await account.reload().catch((error) => console.warn(error)); /* an ended sign-in comes back through accountChanged */
            return;
        }
        /* Opened without internet after the online sign-in had ended: ask for the password once Firebase can be reached. */
        try {
            await auth.fetchSignInMethodsForEmail(read().email);
        } catch (error) {
            if (NO_ANSWER.includes(error && error.code)) return;
        }
        if (!auth.currentUser) accountChanged(null);
    }
    const lookSoon = () => { setTimeout(() => { look().catch((error) => console.warn(error)); }, 1500); };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) lookSoon(); });
    window.addEventListener('online', lookSoon);
    setInterval(lookSoon, CHECK_MS);

    /* ----------------------------------------- making it one password */

    /** This leader has an online account here, but still a password of its own on this device. */
    function canJoin(userId) {
        const user = userById(userId);
        return !!user && !window.App.Online.usherMode() && online().onlineEnabled() && !linkOf(user) && !!emailFor(user);
    }

    /** For the top of the Dashboard. */
    function cardHtml() {
        if (!Session.user || !canJoin(Session.user.id) || Date.now() - (read().later || 0) < LATER_MS) return '';
        return `<div class="card signin-card one-password-card" role="status"><p><strong>Use one password on all your devices.</strong> This device still has a password of its own.</p>
                <a class="button" href="#/account/one-password">Use one password</a>
                <button type="button" class="button-ghost" data-one-password-later>Not now</button></div>`;
    }
    document.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-one-password-later]') : null;
        if (!button) return;
        write({ later: Date.now() });
        button.closest('.signin-card').remove();
    });

    route('account/one-password', async ({ post }) => {
        const user = userById(Session.user.id);
        if (!user || !canJoin(user.id)) return redirect('account/index');
        const email = emailFor(user);
        let problem = '';
        let sent = '';
        if (post && post.action === 'email_link') {
            try {
                sent = await sendLink(email);
            } catch (error) {
                console.warn(error);
                problem = online().plain(error);
            }
        } else if (post) {
            const password = typeof post.password === 'string' ? post.password : '';
            if (!password) problem = 'Enter the password of your online account.';
            else {
                const { answer, error } = await ask(user, password, online().NET_TIMEOUT_MS, email);
                if (answer === 'yes') {
                    await adopt(user, password, email);
                    goOn();
                    setFlash('success', 'Done. This device now uses the password of your online account.');
                    return redirect('account/index');
                }
                problem = answer === 'no' ? 'That is not the password of this online account.' : online().plain(error);
            }
        }
        return layout('Use one password', `
    <div class="page-header"><h1>Use one password</h1></div>
    <section class="card one-password">
        <p>The password of your online account then opens the leader app on your phone and your computer. You only change it once.</p>
        <p>Online account: <strong>${esc(email)}</strong></p>
        ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
        ${sent ? `<div class="notice-success" role="status"><p>${esc(sent)}</p></div>` : ''}
        <form method="post" data-action="account/one-password" class="one-password-form" novalidate>
            <div class="field"><label for="one-password">Password of your online account</label>
                <span class="password-field"><input id="one-password" type="password" name="password" autocomplete="current-password">
                    <button type="button" class="password-toggle" data-pw-toggle aria-pressed="false" aria-label="Show password">${window.App.EYE_OPEN}</button></span>
                <p class="form-help">It replaces the password this device has now. Your username stays the same. This needs the internet once.</p></div>
            <button type="submit" class="button" data-busy-label="Checking…">Use this password here</button>
        </form>
        <form method="post" data-action="account/one-password"><input type="hidden" name="action" value="email_link">
            <button type="submit" class="button-ghost" data-busy-label="Sending…"><span class="button-label">Forgot it? E-mail me a link</span></button></form>
    </section>`, { tab: '' });
    });

    window.App.OnePassword = {
        open, change, check, adopt, sendLink, isOn, canJoin, cardHtml, accountChanged,
        read, emailFor,
        /** The user whose password is the online one, or null. */
        user() {
            const user = userById(read().userId);
            return linkOf(user) ? user : null;
        },
        renamed(userId, username) { if (read().userId === userId) write({ username }); },
        /** Signed out of the online account: this device keeps the last password as its own. */
        leave() { if (read().one) write({ one: false, pending: null }); },
    };
}());
