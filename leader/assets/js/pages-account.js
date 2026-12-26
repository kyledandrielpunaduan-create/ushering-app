/*
 * My account, the app settings, service reminders, and getting back in after
 * forgetting the username or password.
 *
 * Ways back in (A4), offered in this order when they are available:
 * 1. the phone's own screen lock (fingerprint, face, PIN or pattern), then a
 *    new password;
 * 2. a 6-digit code texted to the phone number saved on the account (only a
 *    hash of the code is stored; it expires after 10 minutes or 5 wrong tries);
 * 3. restoring a backup file (auth/restore, in pages-reports.js).
 *
 * "Show my password" (1.44) comes before these when the phone has the password:
 * it is kept encrypted at each sign-in and password change (1.45), unless turned
 * off in My account, and opens only after the phone's fingerprint or screen lock
 * (PasswordVault.java). The database still has only the hash.
 *
 * 1.51: when the password is the one of the online account (one-password.js), it only changes there. The
 * screen lock and the texted code then open the app, and a new password is chosen through an e-mailed link.
 */
(function () {
    'use strict';

    const { esc, field, byteLength, Session, setFlash, route, redirect, layout } = window.App;

    const CODE_MINUTES = 10;
    const MAX_ATTEMPTS = 5;
    const RESEND_SECONDS = 60;
    const MIN_PASSWORD = 8;
    const SMS_WAIT_MS = 120000;
    const UNLOCK_GRANT_MS = 10 * 60 * 1000;
    const REMINDERS_KEY = 'ushering-reminders';
    const REMINDER_DAYS = 60;
    const MAX_REMINDERS = 60;

    /* ------------------------------------------------------------ helpers */

    const icon = (name) => window.App.icon(name);
    const toInt = (value) => (typeof window.App.toInt === 'function' ? window.App.toInt(value) : (/^\d+$/.test(String(value || '')) ? parseInt(value, 10) : null));

    /** App.formatDate from ui.js, with a plain fallback. */
    function fmt(value, style) {
        if (typeof window.App.formatDate === 'function') return window.App.formatDate(value, style);
        return window.App.phpDate(style === 'time' ? 'g:i A' : 'D, M j, Y', value);
    }

    /** The Android bridge when it has this method, else null (desktop browser, older app). */
    function bridgeWith(name) {
        return DB.hasBridge() && typeof window.AndroidBridge[name] === 'function' ? window.AndroidBridge : null;
    }

    function storageGet(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }

    function storageSet(key, value) {
        try { localStorage.setItem(key, value); } catch (_) { /* private mode: the setting lasts until the app closes */ }
    }

    function toast(message, kind, extra) {
        if (typeof window.App.toast === 'function') window.App.toast(message, Object.assign({ kind: kind || 'info' }, extra || {}));
    }

    function haptic(kind) {
        if (typeof window.App.haptic === 'function') window.App.haptic(kind);
    }

    const unlockAvailable = () => typeof window.App.deviceUnlockAvailable === 'function' && !!window.App.deviceUnlockAvailable();

    /** password_verify(): PHP's $2y$ bcrypt hashes are the same algorithm as $2a$. */
    async function verifyPassword(password, hash) {
        try {
            return await window.dcodeIO.bcrypt.compare(password, String(hash).replace(/^\$2y\$/, '$2a$'));
        } catch (_) {
            return false;
        }
    }

    const hashPassword = (password) => window.dcodeIO.bcrypt.hash(password, 10);

    /**
     * "Dela-cruz,Kyle G." → "Kyle G. Dela-cruz", the way the top bar and the
     * lock screen show the signed-in name. Names without a comma stay as typed.
     */
    function displayName(fullName) {
        if (typeof window.App.displayName === 'function') return window.App.displayName(fullName);
        const raw = String(fullName || '').trim();
        const comma = raw.indexOf(',');
        if (comma <= 0) return raw;
        return [raw.slice(comma + 1).trim(), raw.slice(0, comma).trim()].filter(Boolean).join(' ');
    }

    /* "1:05" for 65 seconds. */
    const minutesSeconds = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

    /* ------------------------------------------------- show/hide password */

    const EYE_OPEN = '<svg class="icon-eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z"/><circle cx="12" cy="12" r="3"/></svg>';
    const EYE_CLOSED = '<svg class="icon-eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

    /*
     * These pages' own toggles ([data-pw-toggle]). The capture listener stops
     * the click here, so the sign-in page's toggle handler (pages-members.js)
     * can't flip the field straight back.
     */
    document.addEventListener('click', (event) => {
        const toggle = event.target instanceof Element ? event.target.closest('[data-pw-toggle]') : null;
        if (!toggle) return;
        event.stopPropagation();
        const input = toggle.parentElement ? toggle.parentElement.querySelector('input') : null;
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggle.innerHTML = show ? EYE_CLOSED : EYE_OPEN;
        toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        toggle.setAttribute('aria-pressed', String(show));
    }, true);

    /* Keep focus, and the on-screen keyboard, on the password box. */
    document.addEventListener('mousedown', (event) => {
        if (event.target instanceof Element && event.target.closest('[data-pw-toggle]')) event.preventDefault();
    });

    /* ------------------------------------------------------- form fields */

    /**
     * One labelled field with its help text and its own error (E7):
     * fieldHtml(errors, { name, label, value, type, attrs, help, password }).
     */
    function fieldHtml(errors, o) {
        const name = o.name;
        const error = errors[name] || '';
        const describedBy = [o.help ? `help-${name}` : '', error ? `err-${name}` : ''].filter(Boolean).join(' ');
        const common = `id="${name}" name="${name}" value="${esc(o.value || '')}"${o.attrs ? ' ' + o.attrs : ''}${error ? ' aria-invalid="true"' : ''}${describedBy ? ` aria-describedby="${describedBy}"` : ''}`;
        const control = o.password
            ? `<span class="password-field"><input type="password" ${common}><button type="button" class="password-toggle" data-pw-toggle aria-pressed="false" aria-label="Show password">${EYE_OPEN}</button></span>`
            : `<input type="${o.type || 'text'}" ${common}>`;
        return `
            <div class="field">
                <label for="${name}">${esc(o.label)}</label>
                ${control}
                ${o.help ? `<p class="form-help" id="help-${name}">${esc(o.help)}</p>` : ''}
                ${error ? `<p class="field-error" id="err-${name}">${esc(error)}</p>` : ''}
            </div>`;
    }

    function usernameError(username, userId) {
        if (username === '') return 'Username is required.';
        if (!/^[A-Za-z0-9._-]+$/.test(username)) return 'Username can only use letters, numbers, dots, dashes and underscores.';
        if (username.length > 50) return 'Username must be 50 characters or fewer.';
        if (DB.one('SELECT id FROM users WHERE username = :username AND id <> :id', { username, id: userId || 0 })) return 'That username is already taken.';
        return '';
    }

    /** Adds new_password / confirm_password errors; returns true when a new password was typed. */
    function checkNewPassword(password, confirm, errors, required) {
        if (!required && password === '' && confirm === '') return false;
        if (password.length < MIN_PASSWORD) errors.new_password = `The new password must be at least ${MIN_PASSWORD} characters.`;
        else if (byteLength(password) > 72) errors.new_password = 'The new password must be 72 characters or fewer.';
        else if (password !== confirm) errors.confirm_password = 'The two new passwords do not match.';
        return true;
    }

    const postText = (post, name) => (post && typeof post[name] === 'string' ? post[name] : '');

    /* ------------------------------------------------------------ phones */

    /** Keeps a leading + and the digits: "0917 123-4567" -> "09171234567". */
    function normalizePhone(value) {
        const text = field(value);
        const digits = text.replace(/\D/g, '');
        return (text.startsWith('+') ? '+' : '') + digits;
    }

    const validPhone = (phone) => /^\+?\d{7,15}$/.test(phone);

    /* 0917…, 63917… and +63917… are the same number: compare the last 10 digits. */
    const phoneKey = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);

    /** "+639171234567" -> "•••• ••• 4567" */
    const maskPhone = (phone) => '•••• ••• ' + String(phone || '').replace(/\D/g, '').slice(-4);

    /* -------------------------------------------------------------- SMS */

    const waiting = new Map();

    /** Called by the Android app when a text has been handed to the network (or failed). */
    function smsResult(id, status, detail) {
        const entry = waiting.get(id);
        if (entry) entry.finish({ status, detail: detail || '' });
    }

    const canSendSms = () => !!bridgeWith('sendSms') && (!bridgeWith('canSendSms') || !!window.AndroidBridge.canSendSms());

    /**
     * Sends a text from this phone. Resolves to { status: sent|denied|blocked|
     * failed|unsupported|timeout, detail, stopped }. While it waits, a page's
     * #sms-wait panel shows a countdown and "Stop waiting" (E5).
     */
    function sendSms(number, text) {
        if (!bridgeWith('sendSms')) {
            return Promise.resolve({ status: 'unsupported', detail: 'Text messages can only be sent from the Android app.' });
        }
        const id = 'sms-' + Date.now() + '-' + Math.random().toString(36).slice(2);
        return new Promise((resolve) => {
            /* Long enough for the leader to answer Android's permission prompt. */
            const timer = setTimeout(() => finish({ status: 'timeout', detail: '' }), SMS_WAIT_MS);
            function finish(result) {
                if (!waiting.has(id)) return;
                waiting.delete(id);
                clearTimeout(timer);
                hideSmsWait(id);
                resolve(result);
            }
            waiting.set(id, { finish });
            showSmsWait(id, Date.now() + SMS_WAIT_MS);
            try {
                window.AndroidBridge.sendSms(id, number, text);
            } catch (error) {
                smsResult(id, 'failed', error && error.message ? error.message : String(error));
            }
        });
    }

    /** The waiting panel a page puts where the countdown should appear. */
    function smsWaitHtml() {
        return `
            <div class="notice sms-wait" id="sms-wait" role="status" hidden>
                <p class="notice-title">Sending the text… <span class="sms-wait-left" data-sms-left aria-hidden="true"></span></p>
                <p>Waiting for the phone to confirm the text was sent. If Android asks, choose Allow.</p>
                <div class="notice-actions"><button type="button" class="button-secondary" data-sms-stop>Stop waiting</button></div>
            </div>`;
    }

    function showSmsWait(id, deadline) {
        const panel = document.getElementById('sms-wait');
        if (!panel) return;
        panel.dataset.smsId = id;
        const left = panel.querySelector('[data-sms-left]');
        if (left) {
            left.setAttribute('data-countdown-until', String(deadline));
            left.textContent = minutesSeconds(Math.ceil(SMS_WAIT_MS / 1000));
        }
        panel.hidden = false;
        startTicker();
    }

    function hideSmsWait(id) {
        const panel = document.getElementById('sms-wait');
        if (!panel || panel.dataset.smsId !== id) return;
        panel.hidden = true;
        const left = panel.querySelector('[data-sms-left]');
        if (left) left.removeAttribute('data-countdown-until');
    }

    document.addEventListener('click', (event) => {
        const stop = event.target instanceof Element ? event.target.closest('[data-sms-stop]') : null;
        if (!stop) return;
        const panel = stop.closest('#sms-wait');
        const entry = panel ? waiting.get(panel.dataset.smsId) : null;
        if (entry) entry.finish({ status: 'timeout', detail: '', stopped: true });
    });

    function smsErrorMessage(result) {
        switch (result.status) {
            case 'denied':
                return 'The code was not sent because the app was not allowed to send text messages. Try again and choose Allow.';
            case 'blocked':
                return 'Text messages are turned off for this app. Turn them on in Settings > Apps > Ushering Ministry > Permissions > SMS, then try again.';
            case 'unsupported':
                return result.detail || 'This device cannot send text messages.';
            default:
                return 'The text could not be sent. ' + (result.detail || 'Check the phone has signal and SMS load, then try again.');
        }
    }

    /* ------------------------------------------------------- countdowns */

    /*
     * One timer serves every [data-countdown-until="<ms>"] on screen (the SMS
     * wait and "Send a new code"); it stops when there are none. At zero,
     * data-countdown-enable names a button to enable and data-countdown-hide
     * an element to hide.
     */
    let ticker = null;

    function tick() {
        const items = document.querySelectorAll('[data-countdown-until]');
        if (!items.length) {
            clearInterval(ticker);
            ticker = null;
            return;
        }
        const now = Date.now();
        items.forEach((el) => {
            const left = Math.max(0, Math.ceil((Number(el.getAttribute('data-countdown-until')) - now) / 1000));
            const text = minutesSeconds(left);
            if (el.textContent !== text) el.textContent = text;
            if (left > 0 || el.hasAttribute('data-sms-left')) return;
            el.removeAttribute('data-countdown-until');
            const enable = el.getAttribute('data-countdown-enable');
            const hide = el.getAttribute('data-countdown-hide');
            const button = enable ? document.querySelector(enable) : null;
            const box = hide ? document.querySelector(hide) : null;
            if (button) button.disabled = false;
            if (box) box.hidden = true;
        });
    }

    function startTicker() {
        tick();
        if (!ticker && document.querySelector('[data-countdown-until]')) ticker = setInterval(tick, 1000);
    }

    document.addEventListener('ushering-render', startTicker);

    /* ------------------------------------------------------------ codes */

    function newCode() {
        const value = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
        return String(value).padStart(6, '0');
    }

    async function hashCode(resetSalt, code) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(resetSalt + ':' + code));
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    }

    /** The newest reset that can still be used, with its user. */
    function pendingReset() {
        return DB.one(`
            SELECT r.id, r.user_id, r.code_hash, r.sent_to, r.attempts, r.created_at, r.expires_at, u.username
            FROM account_resets r INNER JOIN users u ON u.id = r.user_id
            WHERE r.expires_at > :now AND r.attempts < :max
            ORDER BY r.id DESC LIMIT 1
        `, { now: Date.now(), max: MAX_ATTEMPTS });
    }

    /** Active accounts with a phone number for reset codes. */
    const recoveryUsers = () => DB.all("SELECT id, username, phone FROM users WHERE is_active = 1 AND phone IS NOT NULL AND phone <> '' ORDER BY id");

    /* ---------------------------------------------------- public pages */

    /**
     * A screen for someone who isn't signed in (forgot, reset, restore): the
     * sign-in page's pink band with a Back arrow, then the content. `back` is
     * where the arrow goes when there is no earlier screen to return to.
     */
    function publicPage(title, content, back) {
        document.title = `${title} — Ushering Ministry`;
        document.body.className = 'recovery-page';
        return `
    <div class="recovery-screen">
        <header class="recovery-band">
            <a class="recovery-up" href="#/${esc(back || 'auth/login')}" data-back aria-label="Back">${icon('up')}</a>
            <img class="recovery-heart" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <p class="recovery-brand">Ushering Ministry</p>
        </header>
        <main class="recovery-main" id="main-content">
            ${content}
        </main>
    </div>`;
    }

    /** { email, username } when the password here is the one of the online account. */
    function oneAccount() {
        const user = window.App.OnePassword.user();
        return user ? { id: user.id, username: user.username, email: window.App.OnePassword.emailFor(user) } : null;
    }
    const maskEmail = (email) => String(email).replace(/^(.{1,2})[^@]*/, '$1•••');

    const backToSignIn = '<p class="recovery-foot"><a class="button-ghost button-block" href="#/auth/login" data-replace>Back to sign in</a></p>';

    /** "Forgot your username or password?" with the ways back in this phone offers. */
    function optionsStep(problem, note) {
        const one = oneAccount();
        const unlock = unlockAvailable();
        const phones = recoveryUsers();
        const sms = canSendSms();
        const rows = [];
        const savedUsers = DB.all('SELECT id, username FROM users ORDER BY is_active DESC, id').filter((u) => window.App.passwordSaved(u.id));
        savedUsers.forEach((user) => {
            rows.push(`
                <li><button type="button" class="list-row" data-show-password="${user.id}">
                    <span class="list-row-lead">${icon('lock')}</span>
                    <span class="list-row-main"><span class="list-row-title">Show my password${savedUsers.length > 1 ? ` (${esc(user.username)})` : ''}</span>
                        <span class="list-row-meta">Confirm with your fingerprint or screen lock, then read it here.</span></span>
                    <span class="list-row-chevron">${icon('chevron')}</span>
                </button></li>`);
        });
        if (unlock) {
            rows.push(`
                <li><button type="button" class="list-row" data-forgot-unlock>
                    <span class="list-row-lead">${icon('lock')}</span>
                    <span class="list-row-main"><span class="list-row-title">${one ? "Open the app with this phone's screen lock" : "Reset with this phone's screen lock"}</span>
                        <span class="list-row-meta">${one ? "Confirm it's you with your fingerprint, face, PIN or pattern. Your password stays the same." : "Confirm it's you with your fingerprint, face, PIN or pattern. Then you'll see your username and choose a new password."}</span></span>
                    <span class="list-row-chevron">${icon('chevron')}</span>
                </button></li>`);
        }
        if (one) {
            rows.push(`
                <li><form method="post" data-action="auth/forgot" class="list-form">
                    <input type="hidden" name="action" value="email_link">
                    <button type="submit" class="list-row" data-busy-label="Sending the e-mail…">
                        <span class="list-row-lead">${icon('message')}</span>
                        <span class="list-row-main"><span class="list-row-title button-label">E-mail me a link for a new password</span>
                            <span class="list-row-meta">Goes to ${esc(maskEmail(one.email))}. The new password then works on all your devices.</span></span>
                        <span class="list-row-chevron">${icon('chevron')}</span>
                    </button>
                </form></li>`);
        }
        phones.forEach((user) => {
            rows.push(`
                <li><form method="post" data-action="auth/forgot" class="list-form">
                    <input type="hidden" name="action" value="send">
                    <input type="hidden" name="user_id" value="${user.id}">
                    <button type="submit" class="list-row" data-busy-label="Sending the code…"${sms ? '' : ' disabled'}>
                        <span class="list-row-lead">${icon('message')}</span>
                        <span class="list-row-main"><span class="list-row-title button-label">Text a code to ${esc(maskPhone(user.phone))}</span>
                            <span class="list-row-meta">${sms ? 'The number saved under My account. The code is sent as a normal text from this phone, so it uses your load or plan.' : "This device can't send text messages. Use another way."}</span></span>
                        <span class="list-row-chevron">${icon('chevron')}</span>
                    </button>
                </form></li>`);
        });
        rows.push(`
                <li><a class="list-row" href="#/auth/restore">
                    <span class="list-row-lead">${icon('upload')}</span>
                    <span class="list-row-main"><span class="list-row-title">Restore a backup file</span>
                        <span class="list-row-meta">Replaces the data on this phone with a backup you shared or saved. ${one ? '' : "You then sign in with the backup's username and password. "}A copy of the data on this phone is kept first.</span></span>
                    <span class="list-row-chevron">${icon('chevron')}</span>
                </a></li>`);

        let hint = '';
        if (one) {
            hint = `<p class="form-help">You can also sign in with the e-mail of your online account instead of your username.</p>`;
        } else if (!unlock && !phones.length) {
            hint = `<div class="notice-warn"><p class="notice-title">Only a backup file can get you back in on this phone</p><p>No screen lock is set up on this phone and no phone number is saved for reset codes. If you have no backup, set up a screen lock (PIN, pattern or fingerprint) in your phone's Settings, then come back to this page.</p></div>`;
        } else if (!phones.length) {
            hint = '<p class="form-help">No phone number is saved for reset codes yet. After you sign in, add one under My account.</p>';
        } else if (!unlock) {
            hint = "<p class=\"form-help\">Tip: if you set up a screen lock (PIN, pattern or fingerprint) in your phone's Settings, you can also reset your password with it here.</p>";
        }

        return publicPage('Forgot username or password', `
            <h1 class="recovery-title">Forgot your username or password?</h1>
            <p class="recovery-lead">Choose a way back in. Your ministry data stays on this phone.</p>
            ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
            ${note ? `<div class="notice-success" role="status"><p>${esc(note)}</p></div>` : ''}
            ${savedUsers.length ? '<div class="password-shown" data-password-shown role="status" hidden></div>' : ''}
            <ul class="list recovery-options">${rows.join('')}</ul>
            ${smsWaitHtml()}
            ${hint}
            ${backToSignIn}`);
    }

    /** "Enter the code": the code, an optional new password, and "Send a new code" after a minute. */
    function verifyStep(reset, errors, opts) {
        const o = opts || {};
        const errs = errors || {};
        const values = o.values || {};
        const left = MAX_ATTEMPTS - reset.attempts;
        const resendAt = reset.created_at + RESEND_SECONDS * 1000;
        const waitLeft = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
        return publicPage('Enter the code', `
            <h1 class="recovery-title">Enter the code</h1>
            <p class="recovery-lead">Enter the 6-digit code texted to ${esc(maskPhone(reset.sent_to))}. It works until ${esc(fmt(new Date(reset.expires_at), 'time'))}${left < MAX_ATTEMPTS ? ` and allows ${left} more ${left === 1 ? 'try' : 'tries'}` : ''}.</p>
            ${o.warn ? `<div class="notice-warn" role="status"><p>${esc(o.warn)}</p></div>` : ''}
            ${o.note ? `<div class="notice-success" role="status"><p>${esc(o.note)}</p></div>` : ''}
            <form method="post" data-action="auth/forgot" novalidate>
                <input type="hidden" name="action" value="verify">
                ${fieldHtml(errs, { name: 'code', label: 'Code', value: values.code, attrs: 'inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required' })}
                ${window.App.OnePassword.isOn(reset.user_id) ? '' : `${fieldHtml(errs, { name: 'new_password', label: 'New password', value: values.new_password, password: true, attrs: `autocomplete="new-password" minlength="${MIN_PASSWORD}"`, help: 'Leave both password boxes blank if you only forgot your username.' })}
                ${fieldHtml(errs, { name: 'confirm_password', label: 'Confirm new password', value: values.confirm_password, password: true, attrs: 'autocomplete="new-password"' })}`}
                <div class="form-actions"><button type="submit" class="button" data-busy-label="Checking…">Continue</button></div>
            </form>
            <form method="post" data-action="auth/forgot" class="resend-form">
                <input type="hidden" name="action" value="resend">
                <p class="resend-line">Didn't get the text?<span class="resend-wait" data-resend-wait${waitLeft > 0 ? '' : ' hidden'}> You can ask for a new code in <span data-countdown-until="${resendAt}" data-countdown-enable="#resend-code" data-countdown-hide="[data-resend-wait]">${minutesSeconds(waitLeft)}</span>.</span></p>
                <button type="submit" id="resend-code" class="button-secondary" data-busy-label="Sending code…"${waitLeft > 0 ? ' disabled' : ''}>Send a new code</button>
            </form>
            ${smsWaitHtml()}
            <form method="post" data-action="auth/forgot" class="inline-form">
                <input type="hidden" name="action" value="restart">
                <p class="login-help"><button type="submit" class="link-button">Try another way</button></p>
            </form>
            ${backToSignIn}`);
    }

    /** Creates a code for this account and texts it. */
    async function sendCode(user) {
        const last = DB.one('SELECT created_at FROM account_resets WHERE user_id = :id ORDER BY id DESC LIMIT 1', { id: user.id });
        const wait = last ? Math.ceil((last.created_at + RESEND_SECONDS * 1000 - Date.now()) / 1000) : 0;
        const current = pendingReset();
        if (wait > 0 && current) return verifyStep(current, {}, { warn: `A code was sent less than a minute ago. Wait ${wait} seconds before asking for another.` });

        const code = newCode();
        const now = Date.now();
        const salt = now + '-' + user.id;
        const { lastInsertId } = DB.run(`
            INSERT INTO account_resets (user_id, code_hash, sent_to, attempts, created_at, expires_at)
            VALUES (:user_id, :code_hash, :sent_to, 0, :created_at, :expires_at)
        `, { user_id: user.id, code_hash: salt + '$' + await hashCode(salt, code), sent_to: user.phone, created_at: now, expires_at: now + CODE_MINUTES * 60000 });
        DB.run('DELETE FROM account_resets WHERE id <> :id', { id: lastInsertId });
        /* Kept on the phone before waiting, so the code still works if the app is closed meanwhile. */
        await DB.persist();

        const result = await sendSms(user.phone, `Ushering Ministry code: ${code}. Use it within ${CODE_MINUTES} minutes to recover your username or password. If you did not ask for it, ignore this text.`);
        if (result.status !== 'sent' && result.status !== 'timeout') {
            DB.run('DELETE FROM account_resets WHERE id = :id', { id: lastInsertId });
            return optionsStep(smsErrorMessage(result));
        }
        const reset = pendingReset();
        if (!reset) return optionsStep('The code could not be kept on this phone. Try again.');
        if (result.status === 'sent') return verifyStep(reset, {}, { note: `Code sent to ${maskPhone(user.phone)}.` });
        return verifyStep(reset, {}, {
            warn: result.stopped
                ? 'Stopped waiting. If a code arrives, enter it below.'
                : 'The phone did not confirm the text was sent. If a code arrives, enter it below.',
        });
    }

    /** The screen lock or the code proved who it is; the password of the online account stays as it is. */
    function openWithoutPassword(userId) {
        const user = DB.one('SELECT id, username, full_name FROM users WHERE id = :id', { id: userId });
        Session.login(user);
        setFlash('success', 'You are signed in. For a new password, open My account and choose “Forgot your current password?”');
        return redirect('index');
    }

    route('auth/forgot', async ({ post }) => {
        if (Session.user) return redirect('account/index');
        const action = post ? post.action : null;

        /* "Try another way": back to the list. A code already sent keeps working. */
        if (action === 'restart') return optionsStep();

        if (action === 'email_link') {
            const one = oneAccount();
            if (!one) return optionsStep();
            try {
                return optionsStep('', await window.App.OnePassword.sendLink(one.email));
            } catch (error) {
                console.warn(error);
                return optionsStep(window.App.Online.internals.plain(error));
            }
        }

        if (action === 'send') {
            let user = null;
            const userId = toInt(post.user_id);
            if (userId) {
                user = recoveryUsers().find((u) => u.id === userId) || null;
            } else if (typeof post.phone === 'string') {
                const phone = normalizePhone(post.phone);
                if (!validPhone(phone)) return optionsStep('Enter the phone number with digits only, for example 09171234567.');
                user = recoveryUsers().find((u) => phoneKey(u.phone) === phoneKey(phone)) || null;
                if (!user) return optionsStep('That number is not saved on any account. Use the number you added under My account.');
            }
            if (!user) return optionsStep('That account has no phone number for reset codes any more.');
            return sendCode(user);
        }

        if (action === 'resend') {
            const latest = DB.one('SELECT user_id FROM account_resets ORDER BY id DESC LIMIT 1');
            const user = latest ? recoveryUsers().find((u) => u.id === latest.user_id) : null;
            if (!user) return optionsStep();
            return sendCode(user);
        }

        const reset = pendingReset();

        if (action === 'verify') {
            if (!reset) return optionsStep('That code has expired. Ask for a new one.');
            const values = { code: field(post.code), new_password: postText(post, 'new_password'), confirm_password: postText(post, 'confirm_password') };
            const code = values.code.replace(/\s/g, '');
            const [salt, expected] = String(reset.code_hash).split('$');
            if (!/^\d{6}$/.test(code) || (await hashCode(salt, code)) !== expected) {
                DB.run('UPDATE account_resets SET attempts = attempts + 1 WHERE id = :id', { id: reset.id });
                const left = MAX_ATTEMPTS - reset.attempts - 1;
                if (left <= 0) {
                    DB.run('DELETE FROM account_resets WHERE id = :id', { id: reset.id });
                    return optionsStep('That code was wrong too many times. Ask for a new one.');
                }
                return verifyStep({ ...reset, attempts: reset.attempts + 1 },
                    { code: code === '' ? 'Enter the 6-digit code from the text.' : `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` },
                    { values: { new_password: values.new_password, confirm_password: values.confirm_password } });
            }

            if (window.App.OnePassword.isOn(reset.user_id)) {
                DB.run('DELETE FROM account_resets WHERE user_id = :id', { id: reset.user_id });
                return openWithoutPassword(reset.user_id);
            }

            const errors = {};
            const changingPassword = checkNewPassword(values.new_password, values.confirm_password, errors, false);
            if (errors.new_password || errors.confirm_password) {
                return verifyStep(reset, errors, {
                    note: 'The code is right. Fix the new password below, or leave both boxes blank.',
                    values: { code: values.code, new_password: errors.new_password ? '' : values.new_password, confirm_password: '' },
                });
            }

            const passwordHash = changingPassword ? await hashPassword(values.new_password) : null;
            DB.transaction(() => {
                if (passwordHash) DB.run('UPDATE users SET password_hash = :hash WHERE id = :id', { hash: passwordHash, id: reset.user_id });
                DB.run('DELETE FROM account_resets WHERE user_id = :id', { id: reset.user_id });
            });
            if (changingPassword) window.App.keepUsedPassword(reset.user_id, values.new_password);
            setFlash('success', `Code accepted. Your username is ${reset.username}. ` + (changingPassword ? 'Your password has been changed; sign in with the new one.' : 'Your password was not changed.'));
            return redirect('auth/login?username=' + encodeURIComponent(reset.username));
        }

        if (reset) return verifyStep(reset);
        return optionsStep();
    }, { public: true });

    /* ------------------------------------------- show my password (1.44) */

    const PASSWORD_SHOWN_MS = 30000;
    let shownTimer = 0;

    function hideShownPassword() {
        if (!shownTimer) return;
        clearTimeout(shownTimer);
        shownTimer = 0;
        document.querySelectorAll('[data-password-shown]').forEach((box) => { box.hidden = true; box.textContent = ''; });
        document.querySelectorAll('[data-show-password]').forEach((button) => { button.hidden = false; });
        window.App.passwordHidden();
    }

    async function showPassword(button) {
        if (button.getAttribute('aria-busy') === 'true') return;
        const user = DB.one('SELECT id, username, password_hash FROM users WHERE id = :id', { id: toInt(button.getAttribute('data-show-password')) });
        if (!user) return;
        button.setAttribute('aria-busy', 'true');
        const result = await window.App.revealPassword(user.id);
        /* A restored backup can bring back another password: never show one that no longer signs in. */
        const current = result.ok && await verifyPassword(result.password, user.password_hash);
        button.removeAttribute('aria-busy');
        if (current) {
            const box = document.querySelector('[data-password-shown]');
            if (!box || !button.isConnected || document.visibilityState === 'hidden') {
                window.App.passwordHidden();
                return;
            }
            hideShownPassword();
            haptic('confirm');
            box.innerHTML = `
                <p class="password-shown-label">Username</p><p class="password-shown-value">${esc(user.username)}</p>
                <p class="password-shown-label">Password</p><p class="password-shown-value" data-password-value>${esc(result.password)}</p>
                <p class="form-help">Hides by itself after 30 seconds.</p>
                <button type="button" class="button-secondary button-block" data-hide-password>Hide</button>`;
            box.hidden = false;
            button.hidden = true;
            shownTimer = setTimeout(hideShownPassword, PASSWORD_SHOWN_MS);
            box.scrollIntoView({ block: 'nearest' });
            return;
        }
        haptic('reject');
        if (result.ok || result.detail === 'gone') {
            window.App.passwordHidden();
            window.App.forgetPassword(user.id);
            toast(Session.user
                ? 'The saved password can no longer be used. Type your password once to save it again.'
                : 'The saved password can no longer be used. Choose another way below.', 'error');
            window.App.rerender();
        } else if (/cancel/i.test(result.detail)) toast('Your password was not shown.', 'info');
        else if (result.detail === 'lockout') toast('Too many tries. Wait a moment, then try again.', 'error');
        else if (result.detail === 'unavailable') toast('This phone has no screen lock set up.', 'error');
        else toast("That didn't work. Try again.", 'error');
    }

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const show = target.closest('[data-show-password]');
        if (show) showPassword(show);
        else if (target.closest('[data-hide-password]')) hideShownPassword();
    });
    window.addEventListener('hashchange', hideShownPassword);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hideShownPassword(); });

    /** The "Show my password" row of the Sign-in card; only the Android app can keep a password. */
    function showPasswordFold(user, error) {
        if (!window.App.passwordKeepable()) return '';
        if (!unlockAvailable()) {
            return accountFold('lock', 'Show my password', 'Needs a screen lock on this phone', false, `
                <p>Set up a fingerprint, PIN or pattern in your phone's Settings first. Then this app can show your password after you confirm it's you.</p>`);
        }
        if (window.App.passwordSaved(user.id)) {
            return accountFold('lock', 'Show my password', 'Asks for your fingerprint or screen lock', false, `
                <button type="button" class="button-secondary button-block" data-show-password="${user.id}">${icon('lock')}<span>Show my password</span></button>
                <div class="password-shown" data-password-shown role="status" hidden></div>
                <form method="post" data-action="account/index" data-confirm="The saved copy of your password is deleted from this computer. Your password itself stays the same." data-confirm-title="Turn off “Show my password”?" data-confirm-ok="Turn off" data-confirm-danger>
                    <input type="hidden" name="action" value="forget_password">
                    <button type="submit" class="button-ghost button-block">Turn off and delete the saved copy</button>
                </form>`);
        }
        const off = window.App.passwordKeepOff(user.id);
        return accountFold('lock', 'Show my password', off ? 'Off' : 'Ready after your next sign-in', !!error, `
            <p>${off ? 'You turned this off.' : 'The next time you sign in with your password, it is saved here by itself.'} To have it now, type your password once. The copy is encrypted and opens only with this phone's fingerprint or screen lock.</p>
            <form method="post" class="keep-password" data-action="account/index" autocomplete="off" novalidate>
                <input type="hidden" name="action" value="keep_password">
                ${fieldHtml(error ? { keep_password: error } : {}, { name: 'keep_password', label: 'Your password now', value: '', password: true, attrs: 'autocomplete="current-password" required' })}
                <div class="form-actions"><button type="submit" class="button">${off ? 'Turn on' : 'Save it now'}</button></div>
            </form>`);
    }

    /* --------------------------------------------- reset with screen lock */

    /* Set when the phone's screen lock was confirmed on the Forgot page; lasts 10 minutes in memory only. */
    let unlockGrant = 0;
    const grantValid = () => unlockGrant > 0 && Date.now() - unlockGrant < UNLOCK_GRANT_MS;

    async function forgotUnlock(button) {
        if (button.getAttribute('aria-busy') === 'true') return;
        if (typeof window.App.deviceUnlock !== 'function') {
            toast('Unlocking with the phone is not available here. Use another way below.', 'error');
            return;
        }
        button.setAttribute('aria-busy', 'true');
        let result = null;
        try {
            result = await window.App.deviceUnlock({ title: oneAccount() ? 'Open the app' : 'Reset your password', subtitle: "Confirm it's you with your phone's screen lock" });
        } catch (error) {
            console.error(error);
        }
        button.removeAttribute('aria-busy');
        if (result && result.ok) {
            unlockGrant = Date.now();
            haptic('confirm');
            window.App.navigate('auth/reset');
            return;
        }
        haptic('reject');
        const detail = result && result.detail ? String(result.detail) : '';
        if (/cancel/i.test(detail)) toast('The screen lock check was cancelled.', 'info');
        else if (detail === 'unavailable') toast('This phone has no screen lock set up. Use another way below.', 'error');
        else toast("That didn't work. Try again, or use another way below.", 'error');
    }

    document.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-forgot-unlock]') : null;
        if (button) forgotUnlock(button);
    });

    route('auth/reset', async ({ query, post }) => {
        if (Session.user) return redirect('account/index');
        if (!grantValid()) {
            setFlash('error', "Confirm it's you with the phone's screen lock first.");
            return redirect('auth/forgot');
        }
        const users = DB.all('SELECT id, username, full_name FROM users ORDER BY is_active DESC, id');
        const chosen = toInt(post ? post.user_id : query.user);
        const user = users.length === 1 ? users[0] : users.find((u) => u.id === chosen);

        if (!user) {
            return publicPage('Choose your account', `
            <h1 class="recovery-title">Choose your account</h1>
            <p class="recovery-lead">This phone has more than one account. Which one do you want to reset?</p>
            <ul class="list recovery-options">${users.map((u) => `
                <li><a class="list-row" href="#/auth/reset?user=${u.id}" data-replace>
                    <span class="list-row-lead">${icon('user')}</span>
                    <span class="list-row-main"><span class="list-row-title">${esc(displayName(u.full_name))}</span><span class="list-row-meta">Username: ${esc(u.username)}</span></span>
                    <span class="list-row-chevron">${icon('chevron')}</span>
                </a></li>`).join('')}</ul>
            ${backToSignIn}`);
        }

        if (window.App.OnePassword.isOn(user.id)) {
            unlockGrant = 0;
            return openWithoutPassword(user.id);
        }

        const errors = {};
        const values = { username: user.username, new_password: '', confirm_password: '' };
        if (post) {
            values.username = field(post.username);
            values.new_password = postText(post, 'new_password');
            values.confirm_password = postText(post, 'confirm_password');
            const nameError = usernameError(values.username, user.id);
            if (nameError) errors.username = nameError;
            checkNewPassword(values.new_password, values.confirm_password, errors, true);
            if (!Object.keys(errors).length) {
                const hash = await hashPassword(values.new_password);
                DB.transaction(() => {
                    DB.run('UPDATE users SET username = :username, password_hash = :hash WHERE id = :id', { username: values.username, hash, id: user.id });
                    DB.run('DELETE FROM account_resets WHERE user_id = :id', { id: user.id });
                });
                unlockGrant = 0;
                Session.login({ id: user.id, full_name: user.full_name, username: values.username });
                window.App.keepUsedPassword(user.id, values.new_password);
                const renamed = values.username !== user.username;
                setFlash('success', 'Your new password is saved and you are signed in.' + (renamed ? ` Your username is now ${values.username}.` : ''));
                return redirect('index');
            }
            if (errors.new_password) values.new_password = '';
            values.confirm_password = '';
        }

        return publicPage('Choose a new password', `
            <h1 class="recovery-title">Choose a new password</h1>
            <p class="recovery-lead">Your screen lock confirmed it's you. Set a new password for <strong>${esc(displayName(user.full_name))}</strong>, then you're signed in.</p>
            <form method="post" data-action="auth/reset" data-guard novalidate>
                <input type="hidden" name="user_id" value="${user.id}">
                ${fieldHtml(errors, { name: 'username', label: 'Username', value: values.username, attrs: 'maxlength="50" autocapitalize="none" autocomplete="username" spellcheck="false" required', help: 'This is your username. You can change it here too.' })}
                ${fieldHtml(errors, { name: 'new_password', label: 'New password', value: values.new_password, password: true, attrs: `autocomplete="new-password" minlength="${MIN_PASSWORD}" required`, help: `At least ${MIN_PASSWORD} characters.` })}
                ${fieldHtml(errors, { name: 'confirm_password', label: 'Confirm new password', value: values.confirm_password, password: true, attrs: 'autocomplete="new-password" required' })}
                <div class="form-actions"><button type="submit" class="button" data-busy-label="Signing in…">Save and sign in</button></div>
            </form>
            ${backToSignIn}`);
    }, { public: true });

    /* ------------------------------------------------------- reminders */

    const remindersEnabled = () => storageGet(REMINDERS_KEY) === 'on';

    function addDays(iso, days) {
        const [y, m, d] = iso.split('-').map(Number);
        const date = new Date(y, m - 1, d + days);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }

    /**
     * Reminders for the events in the next 60 days that are not Completed or
     * Cancelled (B10): the evening before at 6:00 PM ("Thursday Fellowship
     * tomorrow") and 30 minutes before the start ("… in 30 minutes"). Only
     * times still to come, earliest first.
     */
    function reminderItems(nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const today = DB.today();
        const events = DB.all(`
            SELECT e.id, e.event_type, e.event_date, e.start_time, e.venue,
                   (SELECT COUNT(*) FROM event_roles er WHERE er.event_id = e.id) AS posts,
                   (SELECT COALESCE(SUM(er.required_count), 0) FROM event_roles er WHERE er.event_id = e.id) AS required,
                   (SELECT COALESCE(SUM(MIN(er.required_count, (
                        SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = er.id AND a.status IN ('Assigned', 'Served')
                   ))), 0) FROM event_roles er WHERE er.event_id = e.id) AS filled
            FROM events e
            WHERE e.status NOT IN ('Completed', 'Cancelled') AND e.event_date >= :from AND e.event_date <= :until
            ORDER BY e.event_date ASC, e.start_time ASC
        `, { from: today, until: addDays(today, REMINDER_DAYS) });
        const items = [];
        for (const ev of events) {
            const [y, m, d] = String(ev.event_date).split('-').map(Number);
            const [hh, mm] = String(ev.start_time || '00:00').split(':').map(Number);
            const start = new Date(y, m - 1, d, hh || 0, mm || 0).getTime();
            const evening = new Date(y, m - 1, d - 1, 18, 0).getTime();
            const name = ev.event_type === 'Other' ? 'Service' : ev.event_type;
            const posts = Number(ev.posts) || 0;
            const required = Number(ev.required) || 0;
            const open = Math.max(0, required - (Number(ev.filled) || 0));
            let fill;
            if (!posts || !required) fill = 'No posts are set up yet';
            else if (open === 0) fill = posts === 1 ? 'The post is filled' : `All ${posts} posts are filled`;
            else fill = `${open} of ${required} ushers still needed`;
            const when = fmt(ev.start_time, 'time') + (ev.venue ? ` at ${ev.venue}` : '');
            items.push({
                id: `ev${ev.id}-eve`,
                at: evening,
                title: `${name} tomorrow`,
                text: `${fill}. Starts ${when}.`,
                route: open > 0 || !posts ? `assignments/index?event_id=${ev.id}` : `schedule/index?event_id=${ev.id}`,
            });
            items.push({
                id: `ev${ev.id}-start`,
                at: start - 30 * 60000,
                title: `${name} in 30 minutes`,
                text: 'Open attendance to mark who came.',
                route: `attendance/index?event_id=${ev.id}`,
            });
        }
        return items.filter((item) => item.at > now).sort((a, b) => a.at - b.at).slice(0, MAX_REMINDERS);
    }

    let sentReminders = null;

    /**
     * Hands the reminder list to Android (B10). Core calls this on start and
     * after every save; it only reaches the bridge when the list changed.
     */
    function syncReminders() {
        let payload;
        try {
            payload = remindersEnabled() ? { enabled: true, items: reminderItems() } : { enabled: false, items: [] };
        } catch (error) {
            console.error(error);
            return null;
        }
        const json = JSON.stringify(payload);
        const bridge = bridgeWith('setReminders');
        if (bridge && json !== sentReminders) {
            try {
                if (bridge.setReminders(json) !== false) sentReminders = json;
            } catch (error) {
                console.error(error);
            }
        }
        return payload;
    }

    /* ---------------------------------------------------------- settings */

    const THEME_CHOICES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']];
    const THEME_NOTES = {
        system: "Follows this computer's dark mode setting.",
        light: 'Always light.',
        dark: 'Always dark. Easier on the eyes in a dim hall.',
    };

    function appVersion() {
        const bridge = bridgeWith('appVersion');
        if (bridge) {
            try {
                const version = String(bridge.appVersion() || '').trim();
                if (version) return version;
            } catch (_) { /* fall through */ }
        }
        return '1.49';
    }

    function lockMeta(available) {
        return available
            ? 'When the app opens, and after 5 minutes away, it asks for your fingerprint, face, PIN or pattern.'
            : "This phone has no screen lock. Set up a PIN, pattern or fingerprint in your phone's Settings to use this.";
    }

    function reminderMeta() {
        let text = 'The evening before each service, and 30 minutes before it starts.';
        if (remindersEnabled()) {
            let next = null;
            try { next = reminderItems()[0] || null; } catch (error) { console.error(error); }
            text += next ? ` Next: ${next.title}, ${fmt(new Date(next.at), 'short')}, ${fmt(new Date(next.at), 'time')}.` : ' No services in the next 60 days.';
        }
        if (!bridgeWith('setReminders')) text += ' Reminders appear in the Android app.';
        return text;
    }

    function notificationNow() {
        if (typeof window.App.notificationStatusNow === 'function') {
            try { return window.App.notificationStatusNow(); } catch (_) { return 'granted'; }
        }
        return 'granted';
    }

    /** The note under the reminders switch when Android won't show notifications. */
    function reminderNoteHtml(status) {
        if (status === 'blocked') {
            return `<div class="notice-warn setting-note" data-reminder-note role="status"><p>Notifications are turned off for this app, so reminders can't appear. Turn them on in Settings, then switch reminders on again.</p>${bridgeWith('openAppSettings') ? '<div class="notice-actions"><button type="button" class="button-secondary" data-open-settings>Open settings</button></div>' : ''}</div>`;
        }
        if (status === 'denied') {
            return '<div class="notice-warn setting-note" data-reminder-note role="status"><p>Reminders need permission to show notifications. Switch them on again and choose Allow.</p></div>';
        }
        return '<div class="setting-note" data-reminder-note hidden></div>';
    }

    function settingsHtml() {
        const pref = typeof window.App.themePref === 'function' ? window.App.themePref() : 'system';
        const dark = document.documentElement.getAttribute('data-theme') === 'dark';
        const lockAvailable = unlockAvailable();
        const lockOn = Session.lockEnabled();
        const remindersOn = remindersEnabled();
        const status = notificationNow();
        return `
    <section class="settings" aria-labelledby="settings-heading">
        <h2 class="section-heading" id="settings-heading">Settings</h2>
        <ul class="list settings-list">
            ${window.App.Settings.safeRow()}
            <li class="setting-theme">
                <div class="list-row">
                    <span class="list-row-lead" data-theme-icon>${icon(dark ? 'moon' : 'sun')}</span>
                    <span class="list-row-main"><span class="list-row-title" id="theme-label">Theme</span><span class="list-row-meta" data-theme-note>${esc(THEME_NOTES[pref] || THEME_NOTES.system)}</span></span>
                </div>
                <div class="segmented segmented-block theme-choice" role="group" aria-labelledby="theme-label">
                    ${THEME_CHOICES.map(([value, label]) => `<button type="button" class="segment" data-theme-pref="${value}" aria-pressed="${value === pref}">${label}</button>`).join('')}
                </div>
            </li>
            <li>
                <label class="list-row setting-switch${lockAvailable ? '' : ' is-disabled'}" for="setting-lock">
                    <span class="list-row-lead">${icon('lock')}</span>
                    <span class="list-row-main"><span class="list-row-title">Ask for the screen lock when opening the app</span>
                        <span class="list-row-meta" id="setting-lock-meta">${esc(lockMeta(lockAvailable))}</span></span>
                    <span class="list-row-trail"><input type="checkbox" role="switch" class="switch" id="setting-lock" data-setting="lock" aria-describedby="setting-lock-meta"${lockOn && lockAvailable ? ' checked' : ''}${lockAvailable ? '' : ' disabled'}></span>
                </label>
            </li>
            <li>
                <label class="list-row setting-switch" for="setting-reminders">
                    <span class="list-row-lead">${icon('bell')}</span>
                    <span class="list-row-main"><span class="list-row-title">Service reminders</span>
                        <span class="list-row-meta" id="setting-reminders-meta" data-reminder-meta>${esc(reminderMeta())}</span></span>
                    <span class="list-row-trail"><input type="checkbox" role="switch" class="switch" id="setting-reminders" data-setting="reminders" aria-describedby="setting-reminders-meta"${remindersOn ? ' checked' : ''}></span>
                </label>
                ${reminderNoteHtml(remindersOn ? status : 'granted')}
            </li>
            <li>
                <div class="list-row">
                    <span class="list-row-lead">${icon('info')}</span>
                    <span class="list-row-main"><span class="list-row-title">App version</span></span>
                    <span class="list-row-trail app-version" data-app-version>${esc(appVersion())}</span>
                </div>
            </li>
        </ul>
    </section>`;
    }

    function replaceReminderNote(status) {
        const note = document.querySelector('[data-reminder-note]');
        if (note) note.outerHTML = reminderNoteHtml(status);
    }

    function refreshReminderMeta() {
        const meta = document.querySelector('[data-reminder-meta]');
        if (meta) meta.textContent = reminderMeta();
    }

    /** The theme row as it is now: picked here or in another tab, or changed by the computer (System). */
    function refreshThemeRow() {
        const row = document.querySelector('.setting-theme');
        if (!row || typeof window.App.themePref !== 'function') return;
        const pref = window.App.themePref();
        row.querySelectorAll('[data-theme-pref]').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-theme-pref') === pref)));
        row.querySelector('[data-theme-note]').textContent = THEME_NOTES[pref];
        row.querySelector('[data-theme-icon]').innerHTML = icon(document.documentElement.getAttribute('data-theme') === 'dark' ? 'moon' : 'sun');
    }
    window.addEventListener('ushering-theme-change', refreshThemeRow);
    window.addEventListener('storage', refreshThemeRow);

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const choice = target.closest('[data-theme-pref]');
        if (choice && typeof window.App.setThemePref === 'function') {
            window.App.setThemePref(choice.getAttribute('data-theme-pref'));
            refreshThemeRow();
            haptic('tap');
            return;
        }
        if (target.closest('[data-open-settings]')) {
            const bridge = bridgeWith('openAppSettings');
            let opened = false;
            try { opened = !!(bridge && bridge.openAppSettings('notifications')); } catch (error) { console.error(error); }
            if (!opened) toast("Settings couldn't be opened. Open Settings > Apps > Ushering Ministry > Notifications.", 'error');
        }
    });

    async function changeLock(input) {
        if (!input.checked) {
            Session.setLockEnabled(false);
            toast('The app no longer asks for the screen lock.', 'success');
            return;
        }
        if (!unlockAvailable() || typeof window.App.deviceUnlock !== 'function') {
            input.checked = false;
            toast("This phone has no screen lock. Set one up in your phone's Settings first.", 'error');
            return;
        }
        input.disabled = true;
        let result = null;
        try {
            result = await window.App.deviceUnlock({ title: 'Turn on the app lock', subtitle: "Confirm with your phone's screen lock" });
        } catch (error) {
            console.error(error);
        }
        input.disabled = false;
        if (result && result.ok && Session.setLockEnabled(true)) {
            input.checked = true;
            haptic('confirm');
            toast('The app will ask for your screen lock when it opens.', 'success');
            return;
        }
        input.checked = false;
        haptic('reject');
        const detail = result && result.detail ? String(result.detail) : '';
        toast(/cancel/i.test(detail) ? 'The app lock was not turned on.' : "The screen lock didn't confirm, so the app lock is still off.", /cancel/i.test(detail) ? 'info' : 'error');
    }

    async function changeReminders(input) {
        if (!input.checked) {
            storageSet(REMINDERS_KEY, 'off');
            syncReminders();
            replaceReminderNote('granted');
            refreshReminderMeta();
            toast('Service reminders are off.', 'success');
            return;
        }
        input.disabled = true;
        let status = notificationNow();
        if (status === 'denied' && typeof window.App.requestNotifications === 'function') {
            try { status = await window.App.requestNotifications(); } catch (error) { console.error(error); status = notificationNow(); }
        }
        input.disabled = false;
        if (status !== 'granted') {
            input.checked = false;
            storageSet(REMINDERS_KEY, 'off');
            syncReminders();
            replaceReminderNote(status);
            refreshReminderMeta();
            haptic('reject');
            return;
        }
        storageSet(REMINDERS_KEY, 'on');
        syncReminders();
        replaceReminderNote('granted');
        refreshReminderMeta();
        haptic('confirm');
        toast('Service reminders are on.', 'success');
    }

    document.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || !input.hasAttribute('data-setting')) return;
        const setting = input.getAttribute('data-setting');
        if (setting === 'lock') changeLock(input);
        else if (setting === 'reminders') changeReminders(input);
    });

    /* Back from Android's Settings: show whether notifications are allowed now. */
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || !document.querySelector('[data-reminder-note]')) return;
        replaceReminderNote(remindersEnabled() ? notificationNow() : 'granted');
        refreshReminderMeta();
    });

    /* ---------------------------------------------------------- account */

    /** 0917 555 0100, as numbers are written here. */
    const showPhone = (phone) => String(phone).replace(/^(0\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');

    /** A row of the Sign-in card (same look as the Settings rows on Online & notifications). */
    function accountFold(iconName, title, meta, open, html) {
        return `
                <details class="online-fold"${open ? ' open' : ''}>
                    <summary class="dash-row"><span class="dash-row-icon">${icon(iconName)}</span>
                        <span class="dash-row-text"><span class="dash-row-title">${title}</span>
                            <span class="dash-row-meta">${esc(meta)}</span></span>${icon('chevron')}</summary>
                    <div class="online-fold-body">${html}</div>
                </details>`;
    }

    /* Both parts are saved by one form: Current password and Save go to the last one that is open. */
    document.addEventListener('toggle', (event) => {
        const form = event.target instanceof Element ? event.target.closest('.account-form') : null;
        const save = document.getElementById('account-save');
        if (!form || !save) return;
        const open = form.querySelectorAll('.online-fold[open] > .online-fold-body');
        const home = open[open.length - 1];
        if (home && save.parentElement !== home) home.append(save);
    }, true);

    route('account/index', async ({ post }) => {
        const userId = Session.user.id;
        const user = DB.one('SELECT id, username, full_name, phone, password_hash FROM users WHERE id = :id', { id: userId });
        if (!user) {
            Session.logout();
            return redirect('auth/login');
        }
        const form = { username: user.username, full_name: user.full_name, phone: user.phone || '', new_password: '', confirm_password: '', current_password: '' };
        const errors = {};
        const { OnePassword } = window.App;
        let formProblem = '';
        let note = '';

        if (post && post.action === 'email_link') {
            try {
                note = await OnePassword.sendLink(OnePassword.emailFor(user));
            } catch (error) {
                console.warn(error);
                formProblem = window.App.Online.internals.plain(error);
            }
            post = null;
        }

        if (post && post.action === 'test') {
            if (!user.phone) {
                setFlash('error', 'Save a phone number first.');
            } else {
                const result = await sendSms(user.phone, 'Ushering Ministry: this number will receive your account reset codes.');
                if (result.status === 'sent') setFlash('success', `A test text was sent to ${maskPhone(user.phone)}. Check that it arrived.`);
                else if (result.status === 'timeout') setFlash('error', result.stopped ? 'Stopped waiting. Check whether the test text arrived.' : 'The phone did not confirm the test text was sent. Check whether it arrived.');
                else setFlash('error', smsErrorMessage(result));
            }
            return redirect('account/index');
        }

        if (post && post.action === 'forget_password') {
            window.App.forgetPassword(userId);
            window.App.setPasswordKeepOff(userId, true);
            setFlash('success', 'The saved copy of your password was deleted.');
            return redirect('account/index');
        }

        let keepError = '';
        if (post && post.action === 'keep_password') {
            const typed = postText(post, 'keep_password');
            const stored = DB.value('SELECT password_hash FROM users WHERE id = :id', { id: userId });
            if (typed === '') keepError = 'Enter your password.';
            else if (!(await verifyPassword(typed, stored))) keepError = 'That is not your current password.';
            else if (!window.App.savePassword(userId, typed)) keepError = "This phone couldn't save it. Check that a screen lock is set up, then try again.";
            else {
                window.App.setPasswordKeepOff(userId, false);
                setFlash('success', 'Done. You can now see your password with your fingerprint or screen lock.');
                return redirect('account/index');
            }
        } else if (post) {
            form.username = field(post.username);
            form.full_name = field(post.full_name);
            form.phone = field(post.phone);
            form.new_password = postText(post, 'new_password');
            form.confirm_password = postText(post, 'confirm_password');
            form.current_password = postText(post, 'current_password');
            const phone = form.phone === '' ? '' : normalizePhone(form.phone);

            if (form.full_name === '') errors.full_name = 'Full name is required.';
            else if (byteLength(form.full_name) > 150) errors.full_name = 'Full name must be 150 characters or fewer.';
            const nameError = usernameError(form.username, userId);
            if (nameError) errors.username = nameError;
            if (phone !== '' && !validPhone(phone)) errors.phone = 'Enter the phone number with digits only, for example 09171234567 or +639171234567.';
            else if (phone !== '' && DB.all('SELECT phone FROM users WHERE id <> :id AND phone IS NOT NULL', { id: userId }).some((u) => phoneKey(u.phone) === phoneKey(phone))) errors.phone = 'That phone number is already on another account.';
            const changingPassword = checkNewPassword(form.new_password, form.confirm_password, errors, false);
            if (form.current_password === '') {
                errors.current_password = 'Enter your current password to save changes.';
            } else if (!Object.keys(errors).length) {
                if (changingPassword && OnePassword.isOn(userId)) {
                    /* The online account first; this device only follows when that worked. */
                    const result = await OnePassword.change(user, form.current_password, form.new_password);
                    if (result.current) errors.current_password = result.current;
                    formProblem = result.problem || '';
                } else if (!(await OnePassword.check(user, form.current_password))) errors.current_password = 'Your current password is not correct.';
            }

            if (!Object.keys(errors).length && !formProblem) {
                const one = OnePassword.isOn(userId);
                const passwordHash = changingPassword && !one ? await hashPassword(form.new_password) : null;
                DB.transaction(() => {
                    DB.run(`
                        UPDATE users
                        SET username = :username, full_name = :full_name, phone = :phone,
                            password_hash = COALESCE(:password_hash, password_hash)
                        WHERE id = :id
                    `, { username: form.username, full_name: form.full_name, phone: phone || null, password_hash: passwordHash, id: userId });
                    if (phoneKey(phone) !== phoneKey(user.phone) || changingPassword) {
                        DB.run('DELETE FROM account_resets WHERE user_id = :id', { id: userId });
                    }
                });
                if (one) OnePassword.renamed(userId, form.username);
                Session.login({ id: userId, full_name: form.full_name, username: form.username });
                window.App.keepUsedPassword(userId, changingPassword ? form.new_password : form.current_password);
                setFlash('success', 'Your account was updated.' + (changingPassword ? (one ? ' Your new password now works on all your devices. They ask for it the next time they are online.' : ' Use your new password next time you sign in.') : ''));
                return redirect('account/index');
            }
            /* Keep what was typed, except a password box that was wrong. */
            if (errors.new_password) { form.new_password = ''; form.confirm_password = ''; }
            if (errors.confirm_password) form.confirm_password = '';
            if (errors.current_password) form.current_password = '';
        }

        /* After a refused save, the parts with a problem or with something typed are open. */
        const one = OnePassword.isOn(userId);
        const canJoin = !one && OnePassword.canJoin(userId);
        const openPassword = !!(errors.new_password || errors.confirm_password || form.new_password);
        const openDetails = !!(errors.full_name || errors.username || errors.phone) || (!!post && !keepError
            && (!openPassword || form.full_name !== user.full_name || form.username !== user.username || form.phone !== (user.phone || '')));
        const saveBlock = `
                    <div class="account-save" id="account-save">
                        ${formProblem && post ? `<div class="notice-danger account-save-problem" role="alert"><p>${esc(formProblem)}</p></div>` : ''}
                        ${fieldHtml(errors, { name: 'current_password', label: 'Current password', value: form.current_password, password: true, attrs: 'autocomplete="current-password" required', help: 'Needed to save any change.' })}
                        <div class="form-actions"><button type="submit" class="button">Save changes</button></div>
                    </div>`;

        return layout('My account', `
    <div class="page-header"><h1>My account</h1><p class="page-desc">Settings for this phone, your sign-in details, and the phone number used if you forget them.</p></div>
    ${settingsHtml()}
    <section class="account-signin" aria-labelledby="signin-heading">
        <div class="dash-section-head"><h2 id="signin-heading">Sign-in</h2></div>
        ${formProblem && !post ? `<div class="notice-danger account-problem" role="alert"><p>${esc(formProblem)}</p></div>` : ''}
        ${note ? `<div class="notice-success account-problem" role="status"><p>${esc(note)}</p></div>` : ''}
        ${canJoin ? `<div class="notice-info account-problem"><p><strong>This device still has a password of its own.</strong> Use the password of your online account here too, then you only change it once.</p>
            <a class="button" href="#/account/one-password">Use one password</a></div>` : ''}
        <div class="card online-folds">
            <form method="post" class="account-form" data-action="account/index" autocomplete="off" data-guard novalidate>
                <input type="hidden" name="action" value="save">
                ${accountFold('account', 'Name, username and number', `${user.full_name} · ${user.username} · ${user.phone ? showPhone(user.phone) : 'no number for reset codes'}`, openDetails, `
                    ${!user.phone ? '<div class="notice"><p>Add your phone number so you can get a reset code by text if you forget your username or password.</p></div>' : ''}
                    ${fieldHtml(errors, { name: 'full_name', label: 'Full name', value: form.full_name, attrs: 'maxlength="150" autocomplete="name" required' })}
                    ${fieldHtml(errors, { name: 'username', label: 'Username', value: form.username, attrs: 'maxlength="50" autocapitalize="none" autocomplete="username" spellcheck="false" required' })}
                    ${fieldHtml(errors, { name: 'phone', label: 'Phone number for reset codes', type: 'tel', value: form.phone, attrs: 'inputmode="tel" autocomplete="tel" maxlength="30"', help: 'A mobile number such as 0917\u00a0123\u00a04567. If you forget your username or password, a code is texted to this number from this phone.' })}
                    ${openDetails && !openPassword ? saveBlock : ''}`)}
                ${accountFold('lock', 'Change password', one ? 'For all your devices · needs the internet' : (canJoin ? 'Only for this device' : 'Asks for your current password'), openPassword, `
                    ${fieldHtml(errors, { name: 'new_password', label: 'New password', value: form.new_password, password: true, attrs: `autocomplete="new-password" minlength="${MIN_PASSWORD}"`, help: `At least ${MIN_PASSWORD} characters. Leave blank to keep your current password.` })}
                    ${fieldHtml(errors, { name: 'confirm_password', label: 'Confirm new password', value: form.confirm_password, password: true, attrs: 'autocomplete="new-password"' })}
                    ${openDetails && !openPassword ? '' : saveBlock}`)}
            </form>
            ${one ? accountFold('message', 'Forgot your current password?', `A link goes to ${OnePassword.emailFor(user)}`, false, `
                <p>Choose a new password through the link in the e-mail. It then works on all your devices.</p>
                <form method="post" class="password-link" data-action="account/index">
                    <input type="hidden" name="action" value="email_link">
                    <button type="submit" class="button-secondary" data-busy-label="Sending…"><span class="button-label">E-mail me a link</span></button>
                </form>`) : ''}
            ${showPasswordFold(user, keepError)}
            ${user.phone ? accountFold('message', 'Test your number', `Sends a text to ${maskPhone(user.phone)}`, false, `
                <p>Check that reset codes will arrive. It is a normal text from this phone, so it uses your SMS load or plan.</p>
                <form method="post" class="test-number" data-action="account/index">
                    <input type="hidden" name="action" value="test">
                    <button type="submit" class="button-secondary" data-busy-label="Sending…">${icon('message')}<span class="button-label">Send a test text</span></button>
                </form>
                ${smsWaitHtml()}`) : ''}
        </div>
    </section>`, { tab: '' });
    });

    Object.assign(window.App, { smsResult, sendSms, canSendSms, normalizePhone, maskPhone, syncReminders, reminderItems, recoveryPage: publicPage });
})();
