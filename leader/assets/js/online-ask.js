/*
 * 1.19: the AI helper in the Android app: usher/ask (members) and ask/index (leaders).
 * The screen itself is ask-core.js (the same file as web/ask.js); the relay answers (POST /ask).
 * 1.20: ask-core.js answers the common questions itself, from the facts given here.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, redirect, layout } = App;
    const O = () => App.Online;
    const I = () => App.Online.internals;
    const usher = () => !!(O() && O().usherMode());
    const T = (en, tl) => (usher() && App.UsherLang ? App.UsherLang.t(en, tl) : en);

    App.addIcons({ helper: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8"/><path d="M12 16.6v.1"/>' });

    const helper = window.AskCore.create({
        T, esc,
        leader: () => !usher(),
        /* A leader's app is in English, but many ask in Taglish: the AI follows the question. */
        lang: () => (usher() && App.UsherLang ? App.UsherLang.lang() : 'en'),
        relayUrl: () => App.OnlineAvail.relayUrlFresh(),
        idToken: async () => { const user = I().currentUser(); return user ? user.getIdToken() : ''; },
        sendLabel: () => App.icon('next'),
        facts: () => {
            const today = I().todayIso();
            const time = new Date().toTimeString().slice(0, 5);
            /* A leader's phone has the whole schedule itself, so this works offline and is never old. */
            if (!usher()) return Object.assign({ me: 0, today, time, cached: false, local: true }, App.OnlineBoard.localFacts());
            const me = I().usherInfo();
            return me ? window.AskCore.memberFacts(I().fb.db, me.memberId, today, time) : null;
        },
    });

    async function page() {
        await I().withTimeout(O().ensureFirebase(), 15000, T('The AI helper needs the internet.', 'Kailangan ng internet ng AI helper.'));
        const user = I().currentUser();
        if (!user || (!usher() && user.isAnonymous)) {
            return `<div class="notice-warn" role="status"><p>${T('Sign in to the online account first.', 'Mag-sign in muna sa online account.')}${usher() ? '' : ' <a href="#/online/index">Online &amp; notifications</a>'}</p></div>`;
        }
        return helper.html(user.uid);
    }
    const problem = (error) => `<div class="notice-danger" role="alert"><p>${esc(I().plain(error))}</p></div>`;

    route('usher/ask', async () => {
        if (!usher()) return redirect('usher/join');
        const body = await page().catch(problem);
        return I().usherPage('AI helper', body, { back: 'usher/home', bandTitle: 'AI helper' });
    }, { public: true });

    route('ask/index', async () => {
        const body = await page().catch(problem);
        return layout('AI helper', body, { parent: 'index', hideTabs: true });
    });

    App.onForm('form[data-ask-form]', (form) => { helper.send(form.querySelector('textarea').value); });

    /** The button on the member's home screen, when the relay has the AI turned on. */
    async function usherEntry() {
        if (!(await helper.ready())) return '';
        return `<a class="button-secondary button-block usher-messages" href="#/usher/ask">${App.icon('helper')}<span class="button-label">${T('Ask the AI helper', 'Magtanong sa AI helper')}</span></a>`;
    }

    App.OnlineAsk = { usherEntry, helper };
}());
