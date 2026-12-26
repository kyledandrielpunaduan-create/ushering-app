/*
 * 1.56: the screens for a member's username and password on Android (what they do is in account-core.js).
 */
(function () {
    'use strict';

    const { App } = window;
    const { esc, icon, route, redirect } = App;
    const O = () => App.Online;
    const I = () => O().internals;
    const T = (en, tl) => App.UsherLang.t(en, tl);

    const core = window.AccountCore.create({
        T, esc,
        auth: () => I().fb.auth,
        db: () => I().fb.db,
        now: () => I().serverTime(),
        gone: () => window.firebase.firestore.FieldValue.delete(),
        emailCredential: (email, password) => window.firebase.auth.EmailAuthProvider.credential(email, password),
        timeout: (promise) => I().withTimeout(promise, I().NET_TIMEOUT_MS),
        relay: (path, body) => App.OnlineAvail.relayPost(path, body),
        device: () => I().deviceId(),
        platform: 'android',
        version: () => I().appVersion(),
    });

    const page = (title, html, back) => I().usherPage(title, `<div class="uh-home uh-join uh-account">
            <h1 class="recovery-title">${title}</h1>
            ${App.UsherLang.switcher()}${html}</div>`, { back });
    const form = (action, html) => `<form method="post" data-action="${action}" class="auth-form uh-card" novalidate>${html}</form>`;
    const open = () => I().withTimeout(O().ensureFirebase(), I().NET_TIMEOUT_MS);
    const words = (error) => (error.told ? error.message : I().memberWords(I().plain(error)));

    route('usher/signin', async ({ post }) => {
        let problem = '';
        if (post) {
            try {
                await open();
                const mine = await core.signIn(post);
                if (!mine.member) {
                    App.setFlash('error', T('Your username is right, but your leader took you off the schedule. Type a new code from your leader.', 'Tama ang username mo, pero inalis ka ng leader mo sa schedule. I-type ang bagong code mula sa leader mo.'));
                    return redirect('usher/join');
                }
                I().openAsMember(mine.uid, mine.member);
                await App.Settings.sync();
                await I().askNotifications();
                App.setFlash('success', T('Welcome back! Your duties and answers are here.', 'Welcome ulit! Nandito pa ang mga duty at sagot mo.'));
                return redirect('usher/home');
            } catch (error) {
                console.warn(error);
                problem = words(error);
            }
        }
        return page(T('Sign in as an usher', 'Mag-sign in bilang usher'), `${form('usher/signin', core.signInFields(post, problem))}
            ${core.forgotHtml()}
            <a class="button-ghost button-block" href="#/usher/join" data-replace>${T('I have an invite code', 'May invite code ako')}</a>`, 'auth/login');
    }, { public: true });

    route('usher/account', async ({ post, query }) => {
        if (!O().usherMode() || !I().usherInfo()) return redirect('usher/join');
        const first = !!(query && query.first) || !!(post && post.first);
        let problem = '';
        try {
            await open();
        } catch (error) {
            problem = words(error);
        }
        const username = core.username();
        if (post && !problem) {
            try {
                if (username) {
                    await core.change(post);
                    App.setFlash('success', T('Your password was changed.', 'Napalitan na ang password mo.'));
                } else {
                    const name = await core.make(post);
                    App.setFlash('success', T(`Saved. Your username is ${name}.`, `Na-save na. Ang username mo ay ${name}.`));
                }
                return redirect('usher/home');
            } catch (error) {
                console.warn(error);
                problem = words(error);
            }
        }
        const later = first && !username ? `<a class="button-ghost button-block" href="#/usher/home" data-replace>${T('Later', 'Mamaya na')}</a>` : '';
        const body = username
            ? `<p class="uh-card uh-account-name">${T('Your username:', 'Username mo:')} <strong>${esc(username)}</strong></p>${form('usher/account', core.changeFields(problem))}${core.forgotHtml()}`
            : form('usher/account', `${first ? '<input type="hidden" name="first" value="1">' : ''}${core.makeFields(post, problem, I().usherInfo().name)}`) + later;
        return page(username ? T('My username and password', 'Username at password ko') : T('Make a username and password', 'Gumawa ng username at password'), body, 'usher/home');
    }, { public: true });

    /** On Home until there is a username. Members who joined before 1.56 also see it. */
    function reminder() {
        const user = I().currentUser();
        if (!user || core.username()) return '';
        return `<section class="uh-card uh-state uh-account-card"><span class="uh-row-icon">${icon('lock')}</span>
            <h2>${T('Make a username and password', 'Gumawa ng username at password')}</h2>
            <p>${T('So you can come back by yourself after installing the app again or on another phone.', 'Para makabalik ka nang mag-isa kapag na-install ulit ang app o nagpalit ka ng phone.')}</p>
            <a class="button button-block" href="#/usher/account">${T('Make one now', 'Gumawa ngayon')}</a></section>`;
    }

    /** Fills in the line of the menu: may the app be uninstalled? */
    async function safeLine(el) {
        if (!el) return;
        const sent = await core.allSent() && await App.Settings.sync().catch(() => false);
        if (!el.isConnected) return;
        const safe = core.safeText(I().currentUser(), sent);
        el.innerHTML = `${icon(safe.ok ? 'check' : 'alert')}<span>${esc(safe.text)}</span>`;
        el.hidden = false;
    }

    const leaveText = () => (core.username()
        ? T(`This phone will stop showing your duties and getting notifications. You can sign in again as ${core.username()}.`, `Hindi na lalabas ang mga duty mo at wala ka nang matatanggap na notification sa phone na ito. Puwede kang mag-sign in ulit bilang ${core.username()}.`)
        : T('This phone will stop showing your duties and getting notifications. You will need a new code from your leader to join again.', 'Hindi na lalabas ang mga duty mo at wala ka nang matatanggap na notification sa phone na ito. Kailangan mo ng bagong code mula sa leader para makasali ulit.'));
    const joinLink = () => {
        const user = I().currentUser();
        const name = window.AccountCore.usernameOf(user);
        return `${name ? `<p class="uh-aside uh-join-foot">${T(`Signed in as ${esc(name)}. The code is added to this username.`, `Naka-sign in bilang ${esc(name)}. Idadagdag ang code sa username na ito.`)}</p>` : ''}
            <a class="button-secondary button-block" href="#/usher/signin" data-replace>${T('I have a username: sign in', 'May username na ako: mag-sign in')}</a>`;
    };

    App.MemberAccount = { username: () => (I().fb.auth ? core.username() : ''), saveToken: core.saveToken, leave: core.leave, reminder, safeLine, leaveText, joinLink };
}());
