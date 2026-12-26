/*
 * 1.56: a member's own username and password, for the Android app and the members' web app (account.js there).
 *
 * A member still joins with one invite code from the leader. The username and password are then added to that same
 * sign-in (its uid and ushers/{uid} stay), so after installing the app again, or on another phone, they come back by
 * themselves. Forgotten: the leader gives a new code, and the same username can be used again (the relay checks that
 * it is the same member). Firebase needs an e-mail: it is made from the username and no message is ever sent to it.
 *
 *   create({ T, esc, icon, auth(), db(), now(), timeout(promise), relay(path, body), device(), platform, version(), tokenField() })
 */
(function () {
    'use strict';

    const DOMAIN = '@members.usheringministry.pages.dev'; /* the same in the rules and the relay */
    const NAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;
    const MIN = 6;
    const MAX_PHONES = 5;

    const emailOf = (username) => username + DOMAIN;
    const usernameOf = (user) => (user && user.email && user.email.endsWith(DOMAIN) ? user.email.slice(0, -DOMAIN.length) : '');
    /** A member's sign-in: without a name yet, or with a username. A leader has an own e-mail. */
    const isMember = (user) => !!user && (user.isAnonymous || !!usernameOf(user));
    const clean = (text) => String(text || '').trim().toLowerCase();
    /** "Dela Cruz, Juan P." → "juan.delacruz" */
    function suggest(name) {
        const plain = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
        const [last, first] = String(name || '').includes(',') ? String(name).split(',') : ['', name];
        const text = [plain(first).split(' ')[0], plain(last).replace(/ /g, '')].filter(Boolean).join('.').slice(0, 30);
        return NAME.test(text) ? text : '';
    }

    function create(o) {
        const { T, esc } = o;
        const say = (en, tl) => Object.assign(new Error(T(en, tl)), { told: true });
        const words = {
            name: () => say('A username has 3 to 30 small letters or numbers. It may have a dot, a dash or _ inside.', 'Ang username ay 3 hanggang 30 na maliliit na letra o numero. Puwedeng may tuldok, gitling o _ sa loob.'),
            short: () => say(`Choose a password with at least ${MIN} characters.`, `Pumili ng password na ${MIN} characters o higit pa.`),
            same: () => say('The two passwords are not the same.', 'Hindi magkapareho ang dalawang password.'),
            wrong: () => say('That username and password don’t match.', 'Hindi tugma ang username at password.'),
            taken: () => say('Someone else uses that username. Choose another one.', 'May gumagamit na ng username na iyan. Pumili ng iba.'),
            many: () => say('Too many tries. Wait a few minutes and try again.', 'Masyadong maraming subok. Maghintay ng ilang minuto at subukan ulit.'),
            off: () => say('No internet connection. Try again when you are online.', 'Walang internet. Subukan ulit kapag may internet na.'),
        };
        function told(error) {
            const code = String(error && error.code || '');
            if (error && error.told) return error;
            if (/invalid-credential|invalid-login|wrong-password|user-not-found|user-disabled/.test(code)) return words.wrong();
            if (/weak-password/.test(code)) return words.short();
            if (/too-many/.test(code)) return words.many();
            if (/network|unavailable|timeout/.test(code)) return words.off();
            return error;
        }
        const wrap = (job) => async (...args) => { try { return await job(...args); } catch (error) { throw told(error); } };

        function checkNew(password, again) {
            if (String(password || '').length < MIN) throw words.short();
            if (password !== again) throw words.same();
        }

        /** Adds a username and password to the sign-in this phone already has. */
        const make = wrap(async (post) => {
            const username = clean(post.username);
            if (!NAME.test(username)) throw words.name();
            checkNew(post.password, post.again);
            const user = o.auth().currentUser;
            const link = () => o.timeout(user.linkWithCredential(o.emailCredential(emailOf(username), post.password)));
            try {
                await link();
            } catch (error) {
                if (!/email-already-in-use|credential-already-in-use/.test(String(error && error.code))) throw error;
                /* Their own username from before, with a password they forgot? The relay looks. */
                const answer = await o.relay('/account', { username });
                if (!answer || !answer.ok) throw answer && answer.error === 'too-many' ? words.many() : words.taken();
                await link();
            }
            /* From now on the sign-in says who it is (the rules look at it). */
            await user.getIdToken(true).catch(() => null);
            return username;
        });

        /** → { memberId, memberName } of this account, or null when the leader took it off the schedule. */
        const signIn = wrap(async (post) => {
            const username = clean(post.username).replace(DOMAIN, '');
            if (!username || !post.password) throw say('Type your username and password.', 'I-type ang username at password mo.');
            if (!NAME.test(username)) throw words.wrong();
            const { user } = await o.timeout(o.auth().signInWithEmailAndPassword(emailOf(username), post.password));
            const mine = await o.timeout(o.db().doc('ushers/' + user.uid).get({ source: 'server' }));
            return { uid: user.uid, username, member: mine.exists ? mine.data() : null };
        });

        const change = wrap(async (post) => {
            if (!post.current) throw say('Type the password you have now.', 'I-type ang password mo ngayon.');
            checkNew(post.password, post.again);
            const user = o.auth().currentUser;
            try {
                await o.timeout(user.reauthenticateWithCredential(o.emailCredential(user.email, post.current)));
            } catch (error) {
                throw /invalid|wrong/.test(String(error && error.code)) ? say('That is not the password you have now.', 'Hindi iyan ang password mo ngayon.') : error;
            }
            await o.timeout(user.updatePassword(post.password));
        });

        /* ------------------------------------------ this phone's notifications */

        /** Saves this phone's push token. One account can be on several phones: each has its own place in tokens. */
        async function saveToken(uid, token) {
            const ref = o.db().doc('ushers/' + uid);
            const plain = { pushToken: token, tokenAt: o.now(), platform: o.platform, appVersion: o.version() };
            try {
                const snap = await o.timeout(ref.get({ source: 'server' }));
                const old = snap.exists && snap.data().tokens || {};
                const mine = 'd' + o.device();
                const more = { ['tokens.' + mine]: { t: token, p: o.platform, at: Date.now() } };
                /* The phones used longest ago make room; so does another name of this same phone. */
                const others = Object.keys(old).filter((k) => k !== mine).sort((a, b) => (old[b].at || 0) - (old[a].at || 0));
                others.forEach((k, i) => { if (i >= MAX_PHONES - 1 || old[k].t === token) more['tokens.' + k] = o.gone(); });
                await o.timeout(ref.update(Object.assign(more, plain)));
            } catch (error) {
                if (!/permission-denied/.test(String(error && error.code))) throw error;
                await o.timeout(ref.update(plain)); /* rules from before 1.57 */
            }
        }

        /** This phone leaves: with a username only its notifications stop, without one the phone is taken off. */
        async function leave(uid) {
            const ref = o.db().doc('ushers/' + uid);
            if (!usernameOf(o.auth().currentUser)) return o.timeout(ref.delete());
            const snap = await o.timeout(ref.get({ source: 'server' }));
            if (!snap.exists) return null;
            const u = snap.data();
            const mine = 'd' + o.device();
            const here = u.tokens && u.tokens[mine] && u.tokens[mine].t;
            const rest = Object.keys(u.tokens || {}).filter((k) => k !== mine);
            const out = {};
            if (here) out['tokens.' + mine] = o.gone();
            if (!rest.length || u.pushToken === here) out.pushToken = null;
            return Object.keys(out).length ? o.timeout(ref.update(out)) : null;
        }

        /* ---------------------------------------------------------- screens */

        const field = (id, name, label, attrs, help) => `<label for="${id}">${label}</label>
                <input id="${id}" name="${name}" ${attrs}${help ? ` aria-describedby="${id}-help"` : ''}>${help ? `<p class="help uh-aside" id="${id}-help">${help}</p>` : ''}`;
        const userAttrs = (value) => `type="text" value="${esc(value || '')}" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="30"`;
        const pass = (kind) => `type="password" autocomplete="${kind}" maxlength="100"`;
        const problemHtml = (problem) => (problem ? `<p class="auth-error notice notice-danger" role="alert"><span>${esc(problem)}</span></p>` : '');
        const button = (text, busy) => `<button type="submit" class="button button-block" data-busy-label="${busy}">${text}</button>`;

        const signInFields = (v, problem) => `${problemHtml(problem)}
                ${field('acc-name', 'username', 'Username', userAttrs(v && v.username))}
                ${field('acc-pass', 'password', 'Password', pass('current-password'))}
                ${button(T('Sign in', 'Mag-sign in'), T('Signing in…', 'Nagsa-sign in…'))}`;
        const forgotHtml = () => `<p class="uh-aside help">${T('Forgot it? Ask your leader for a new code. Your duties and answers stay.', 'Nakalimutan? Humingi ng bagong code sa leader mo. Mananatili ang mga duty at sagot mo.')}</p>`;

        const makeFields = (v, problem, name) => `<p>${T('With these you can come back by yourself, also after installing the app again or on another phone. No new code needed.', 'Ito ang gagamitin mo para makabalik nang mag-isa, kahit i-install ulit ang app o magpalit ka ng phone. Hindi na kailangan ng bagong code.')}</p>
                ${problemHtml(problem)}
                ${field('acc-name', 'username', 'Username', userAttrs(v && v.username !== undefined ? v.username : suggest(name)), T('Small letters and numbers. Write it down.', 'Maliliit na letra at numero. Isulat mo para hindi makalimutan.'))}
                ${field('acc-pass', 'password', 'Password', pass('new-password'), T(`At least ${MIN} characters.`, `${MIN} characters o higit pa.`))}
                ${field('acc-again', 'again', T('Password again', 'Password ulit'), pass('new-password'))}
                ${button(T('Save', 'I-save'), T('Saving…', 'Sine-save…'))}`;

        const changeFields = (problem) => `${problemHtml(problem)}
                ${field('acc-now', 'current', T('Password now', 'Password mo ngayon'), pass('current-password'))}
                ${field('acc-pass', 'password', T('New password', 'Bagong password'), pass('new-password'), T(`At least ${MIN} characters.`, `${MIN} characters o higit pa.`))}
                ${field('acc-again', 'again', T('New password again', 'Bagong password ulit'), pass('new-password'))}
                ${button(T('Change password', 'Palitan ang password'), T('Saving…', 'Sine-save…'))}`;

        /** Is everything this member did online? Waits a moment for what is still on its way. */
        async function allSent(ms) {
            if (navigator.onLine === false) return false;
            return Promise.race([o.db().waitForPendingWrites().then(() => true, () => false), new Promise((resolve) => { setTimeout(() => resolve(false), ms || 4000); })]);
        }
        /** One line: may this app be uninstalled without losing anything? */
        function safeText(user, sent) {
            const username = usernameOf(user);
            if (!sent) return { ok: false, text: T('Something is not sent yet. Don’t uninstall the app yet; open it with internet first.', 'May hindi pa naipapadala. Huwag munang i-uninstall ang app; buksan muna ito nang may internet.') };
            if (!username) return { ok: false, text: T('Make a username and password first. Without them you need a new code after uninstalling.', 'Gumawa muna ng username at password. Kung wala, kailangan mo ng bagong code pagkatapos mag-uninstall.') };
            return { ok: true, text: T(`Everything is saved online. You can uninstall the app and sign in again as ${username}.`, `Nasa internet na ang lahat. Puwede mong i-uninstall ang app at mag-sign in ulit bilang ${username}.`) };
        }

        return { make, signIn, change, saveToken, leave, signInFields, forgotHtml, makeFields, changeFields, allSent, safeText, username: () => usernameOf(o.auth() && o.auth().currentUser) };
    }

    /** How many phones of this member get notifications. */
    const getsPush = (u) => !!(u && (u.pushToken || Object.values(u.tokens || {}).some((x) => x && x.t)));

    window.AccountCore = { create, isMember, usernameOf, suggest, emailOf, getsPush, DOMAIN };
}());
