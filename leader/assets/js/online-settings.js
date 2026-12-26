/*
 * 1.56: what goes online of the settings on this device (settings-core.js), for a leader and for a member, and the
 * line on My account that says if the app may be uninstalled without losing anything.
 * On purpose only on the device: the saved password behind the fingerprint, and the push token.
 */
(function () {
    'use strict';

    const { App } = window;
    const { esc, icon } = App;
    const O = () => App.Online;
    const I = () => O().internals;
    const online = () => (O().usherMode() ? !!I().usherInfo() : !!(App.Session.user && I().onlineEnabled() && I().dataShared()));

    const get = (name) => { try { return localStorage.getItem(name); } catch (_) { return null; } };
    const put = (name, value) => { try { if (value === null) localStorage.removeItem(name); else localStorage.setItem(name, value); } catch (_) { /* full */ } };
    const kept = (name, more) => Object.assign({ get: () => get(name), set: (v) => put(name, v) }, more);
    const readList = (name) => ({
        get: () => { const v = get(name); return v ? window.SettingsCore.joinRead(v, '{}') : null; },
        set: (v) => put(name, v),
        join: window.SettingsCore.joinRead,
    });
    const theme = { get: () => { const v = get('ushering-theme'); return v || null; }, set: (v) => App.setThemePref(v) };

    const me = () => (App.Session.user ? DB.one('SELECT id, username, full_name, phone FROM users WHERE id = :id', { id: App.Session.user.id }) : null);
    function setMine(col, value) {
        const user = me();
        if (!user) return;
        DB.run(`UPDATE users SET ${col} = :value WHERE id = :id`, { value, id: user.id });
        const now = me();
        App.Session.login({ id: now.id, full_name: now.full_name, username: now.username });
        DB.persist();
    }
    const mine = (col, live) => ({ get: () => (me() || {})[col], set: (v) => setMine(col, v), live });

    const settings = { storage: window.localStorage, now: () => I().serverTime(), ref: (key) => I().fb.db.doc('settings/' + key) };
    const uid = () => { const user = I().currentUser(); return user ? user.uid : ''; };

    const forLeader = window.SettingsCore.create(Object.assign({}, settings, {
        key: () => (!O().usherMode() && online() && uid() && !I().memberUser(I().currentUser()) ? 'l' + uid() : null),
        fields: {
            full_name: mine('full_name', true),
            phone: mine('phone', true),
            username: {
                get: () => (me() || {}).username,
                set: (v) => { if (!DB.one('SELECT 1 FROM users WHERE username = :v AND id <> :id', { v, id: me().id })) setMine('username', v); },
            },
            reminders: kept('ushering-reminders'),
            theme,
            link: kept('ushering-online-download-link', { live: true }),
            webLink: kept('ushering-online-web-link', { live: true }),
            inbox: readList('ushering-inbox-leader'),
        },
        changed: async (names) => {
            if (names.includes('username')) App.OnePassword.renamed(App.Session.user.id, App.Session.user.username);
            if (names.includes('reminders')) {
                /* Installed again: Android asks once more if the app may show them. */
                try {
                    if (get('ushering-reminders') === 'on' && App.requestNotifications && await App.notificationStatus() === 'denied') await App.requestNotifications();
                } catch (error) { console.warn(error); }
                App.syncReminders();
            }
            show(names);
        },
    }));

    const forMember = window.SettingsCore.create(Object.assign({}, settings, {
        key: () => { const info = O().usherMode() && I().usherInfo(); return info && uid() === info.uid ? 'm' + info.memberId : null; },
        fields: { lang: kept('ushering-usher-lang'), theme, inbox: readList('ushering-inbox-member') },
        changed: (names) => {
            if (names.includes('lang')) App.UsherLang.setLang(get('ushering-usher-lang'));
            show(names);
        },
    }));

    /** The page shows the new values, unless something is being typed or open on it. */
    function show(names) {
        if (!names.some((n) => n !== 'inbox')) return;
        const at = document.activeElement;
        if (document.querySelector('.sheet, form[data-dirty]') || (at && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return;
        App.rerender();
    }

    const now = () => (O().usherMode() ? forMember : forLeader);

    /* ------------------------------------------------ safe to uninstall? */

    function safe() {
        const pending = DB.sync.pendingCount();
        if (!I().onlineEnabled()) return { ok: false, title: 'Only on this phone', text: 'Sign in under Online & notifications before you uninstall the app. Until then nothing here is saved online.' };
        if (!uid() || !I().dataShared()) return { ok: false, title: 'Checking what is online…', text: 'Connect to the internet and wait a moment before you uninstall the app.' };
        if (pending || forLeader.waiting()) {
            return { ok: false, title: 'Not everything is online yet', text: `${pending ? `${pending} change${pending === 1 ? ' is' : 's are'} waiting to be sent.` : 'Your settings are waiting to be sent.'} Don’t uninstall the app yet: open it with internet first.` };
        }
        const email = (I().currentUser() || {}).email || 'your e-mail';
        if (!window.AndroidBridge) return { ok: true, title: 'Everything is online', text: `Sign in with ${email} on any phone or computer and all of it is there.` };
        return { ok: true, title: 'Everything is online', text: `You can uninstall the app. After installing it again, sign in with ${email} and all of it comes back.` };
    }
    function safeRow() {
        const s = safe();
        return `<li data-safe="${s.ok ? 'yes' : 'no'}"><div class="list-row"><span class="list-row-lead">${icon(s.ok ? 'check' : 'alert')}</span>
                <span class="list-row-main"><span class="list-row-title">${esc(s.title)}</span><span class="list-row-meta">${esc(s.text)}</span></span></div></li>`;
    }
    setInterval(() => {
        const row = document.querySelector('[data-safe]');
        if (!row || document.hidden) return;
        const s = safe();
        if (row.dataset.safe !== (s.ok ? 'yes' : 'no') || row.querySelector('.list-row-meta').textContent !== s.text) row.outerHTML = safeRow();
    }, 2000);

    App.Settings = {
        sync: () => now().sync(),
        setUp: () => now().setUp(),
        forget: () => { forMember.forget(); put('ushering-inbox-member', null); },
        waiting: () => now().waiting(),
        safeRow, safe,
    };
    forLeader.start();
    forMember.start();
}());
