/* auth/, index.php (Dashboard) and members/ */
(function () {
    'use strict';

    const { esc, nl2br, toInt, field, byteLength, plural, phpDate, Session, setFlash, takeFlash, route, redirect, layout, link, photoField, photoStamps, savePhotoFromPost } = window.App;

    /* ------------------------------------------------------------ helpers */

    const icon = (name) => App.icon(name);

    /** Readable dates (D3) from ui.js, with a plain fallback. */
    function fmtDate(value, style) {
        if (typeof App.formatDate === 'function') return App.formatDate(value, style);
        return style === 'time' ? phpDate('g:i A', value) : phpDate('D, M j, Y', value);
    }

    const statusPill = (status, label) => (typeof App.statusPill === 'function' ? App.statusPill(status, label) : `<span class="pill">${esc(label || status)}</span>`);
    const pill = (label, tone) => (typeof App.pill === 'function' ? App.pill(label, tone) : `<span class="pill">${esc(label)}</span>`);

    function emptyState(options) {
        if (typeof App.emptyState === 'function') return App.emptyState(options);
        return `<p class="empty">${esc(options.title || '')} ${esc(options.text || '')}</p>`;
    }

    /** "Juan Perez" → "Juan"; "Dela-cruz,Kyle G." → "Kyle". */
    function firstName(fullName) {
        const raw = String(fullName || '').trim();
        const comma = raw.indexOf(',');
        const given = comma > 0 ? raw.slice(comma + 1).trim() : raw;
        return given.split(/\s+/)[0] || raw;
    }

    /** "a", "a and b", "a, b and c". */
    function joinWords(items) {
        if (items.length <= 1) return items.join('');
        return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
    }

    const count = (n, word, many) => `${n} ${plural(n, word, many)}`;

    /** Phone numbers are stored as typed but normalised: digits, with a leading + kept (B5). */
    function normalizePhone(value) {
        const raw = String(value || '').trim();
        if (!raw) return '';
        const digits = raw.replace(/\D/g, '');
        if (!digits) return '';
        return (raw.startsWith('+') ? '+' : '') + digits;
    }

    const phoneDigits = (phone) => String(phone || '').replace(/\D/g, '').length;
    const phoneValid = (phone) => phoneDigits(phone) >= 7 && phoneDigits(phone) <= 15;

    /* -------------------------------------------------------------- auth */

    const EYE_OPEN = '<svg class="icon-eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z"/><circle cx="12" cy="12" r="3"/></svg>';
    const EYE_CLOSED = '<svg class="icon-eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

    /** password_verify(): PHP's $2y$ bcrypt hashes are the same algorithm as $2a$. */
    async function verifyPassword(password, hash) {
        const normalized = String(hash).replace(/^\$2y\$/, '$2a$');
        try {
            return await window.dcodeIO.bcrypt.compare(password, normalized);
        } catch (_) {
            return false;
        }
    }

    /*
     * Show/hide password. A single listener on the document serves every render
     * of the login page. Binding to the button on each render could attach two
     * listeners to one button, so a tap showed and re-hid the password at once.
     */
    document.addEventListener('mousedown', (event) => {
        /* Keep focus, and the on-screen keyboard, on the password box. */
        if (event.target instanceof Element && event.target.closest('.password-toggle')) event.preventDefault();
    });

    document.addEventListener('click', (event) => {
        const toggle = event.target instanceof Element ? event.target.closest('.password-toggle') : null;
        if (!toggle) return;
        const input = toggle.parentElement.querySelector('input');
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggle.innerHTML = show ? EYE_CLOSED : EYE_OPEN;
        toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        toggle.setAttribute('aria-pressed', String(show));
    });

    /* The keyboard's Next key on the username moves to the password instead of signing in. */
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || event.target.id !== 'username') return;
        const form = event.target.closest('form[data-login-form]');
        const password = form && form.querySelector('#password');
        if (!password || password.value !== '') return;
        event.preventDefault();
        password.focus();
    });

    /* After the sign-in page is drawn, the cursor waits where typing starts (password when the username is known). */
    document.addEventListener('ushering-render', (event) => {
        const detail = event.detail || {};
        if (detail.inline || detail.path !== 'auth/login') return;
        const form = document.querySelector('#app form[data-login-form]');
        if (!form) return;
        const invalid = form.querySelector('[aria-invalid="true"]');
        const username = form.querySelector('#username');
        const target = invalid || (username && username.value ? form.querySelector('#password') : username);
        if (target) {
            target.focus({ preventScroll: true });
            if (invalid && typeof invalid.select === 'function') invalid.select();
        }
    });

    Object.assign(window.App, { verifyPassword, EYE_OPEN });

    route('auth/login', async ({ query, post }) => {
        if (Session.user) return redirect('index');
        const flashed = takeFlash();
        let error = flashed.error || '';
        const invalid = { username: false, password: false };
        const next = post && typeof post.next === 'string' ? post.next : (typeof query.next === 'string' ? query.next : '');
        let username = field(query.username) || (typeof Session.lastUsername === 'function' ? Session.lastUsername() : '');

        if (post) {
            username = field(post.username);
            const password = typeof post.password === 'string' ? post.password : '';
            if (username === '' || password === '') {
                error = username === '' && password === '' ? 'Enter your username and password.'
                    : (username === '' ? 'Enter your username.' : 'Enter your password.');
                invalid.username = username === '';
                invalid.password = username !== '' && password === '';
            } else {
                const byEmail = username.includes('@') ? await App.emailSignIn(username, password) : null;
                const found = byEmail ? null : DB.one('SELECT id, username, full_name, password_hash FROM users WHERE username = :username LIMIT 1', { username });
                const opened = byEmail || (found ? await App.OnePassword.open(found, password) : {});
                const user = opened.user;
                if (user) {
                    Session.login({ id: user.id, username: user.username, full_name: user.full_name });
                    if (!byEmail || App.OnePassword.isOn(user.id)) window.App.keepUsedPassword(user.id, password);
                    /* Core sends the leader on to App.safeNext(next), replacing this page. */
                    return redirect('index');
                }
                error = opened.problem || 'That username and password don’t match. Please try again.';
                invalid.password = true;
            }
        }

        document.title = 'Sign in — Ushering Ministry';
        document.body.className = 'auth-page';
        const action = 'auth/login' + (next ? '?next=' + encodeURIComponent(next) : '');
        const errorAttrs = (name) => (invalid[name] ? ' aria-invalid="true" aria-describedby="login-error"' : '');

        return `
    <div class="auth-screen">
        <header class="auth-band">
            <img class="auth-heart" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <p class="auth-brand">Ushering Ministry</p>
        </header>
        <main class="auth-main" id="main-content">
            <h1 class="auth-title">Sign in</h1>
            ${flashed.success && !post ? `<p class="notice-success auth-notice" role="status">${esc(flashed.success)}</p>` : ''}
            <p class="auth-error" id="login-error" role="alert"${error ? '' : ' hidden'}>${error ? icon('alert') + `<span>${esc(error)}</span>` : ''}</p>
            ${App.newPhoneHint ? App.newPhoneHint() : ''}
            <form method="post" data-action="${esc(action)}" class="auth-form" data-login-form novalidate>
                <input type="hidden" name="next" value="${esc(next)}">
                <div class="field">
                    <label for="username">Username or e-mail</label>
                    <input id="username" type="text" name="username" value="${esc(username)}" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"${errorAttrs('username')}>
                </div>
                <div class="field">
                    <label for="password">Password</label>
                    <span class="password-field">
                        <input id="password" type="password" name="password" autocomplete="current-password" enterkeyhint="go"${errorAttrs('password')}>
                        <button type="button" id="toggle-password" class="password-toggle" aria-pressed="false" aria-label="Show password">${EYE_OPEN}</button>
                    </span>
                </div>
                <button type="submit" class="button button-block auth-submit" data-busy-label="Signing in…">Sign in</button>
            </form>
            <a class="button-ghost button-block auth-forgot" href="#/auth/forgot">Forgot username or password?</a>
            <a class="button-ghost button-block auth-usher" href="#/usher/join">I'm an usher: join with an invite code</a>
        </main>
    </div>`;
    }, { public: true });

    /* Signing out goes back to the sign-in page; core replaces the history so Back can't return. */
    route('auth/logout', () => {
        Session.logout();
        return redirect('auth/login');
    }, { public: true });

    /* --------------------------------------------------------- dashboard */

    /** "Record attendance 0/8": the next step of an event with its count. */
    function stepState(p) {
        switch (p.step) {
            case 'posts': return 'Set up posts';
            case 'availability': return `Collect availability ${p.submitted}/${p.activeMembers}`;
            case 'assign': return `Assign members ${p.filled}/${p.required}`;
            case 'attendance': return `Record attendance ${p.attendanceRecorded}/${p.assignedCount}`;
            case 'close': return 'Close out the event';
            case 'share': return `Fully assigned ${p.filled}/${p.required}`;
            default: return p.stepLabel || '';
        }
    }

    /** "Thu, Oct 22 · 5:30 PM · CBM-201", breaking only between the parts. */
    const eventWhen = (parts) => parts.filter(Boolean).map((part) => `<span class="nowrap">${esc(part)}</span>`).join(' · ');

    /*
     * 1.23: the Dashboard says one thing first ("Do first", the charcoal card), then lists the rest
     * ("To do next"), then shows the next service once, with its line-up.
     * To-do item: { title, meta (html), button, href, kicker, row, rowMeta, icon, notice }; row and
     * rowMeta are for the list, where the whole row is the button.
     */
    const names = (list, max) => list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');
    const doFirst = (date) => {
        const relative = date ? fmtDate(date, 'relative') : '';
        return 'Do first' + (relative ? ` · service is ${relative}` : '');
    };

    /** Members who can't serve, and today's posts without a replacement. */
    function replacementItems() {
        const items = [];
        const nice = window.BoardCore ? window.BoardCore.niceName : (n) => n;
        const todo = App.OnlineReply ? App.OnlineReply.todo() : null;
        const out = todo ? todo.idle.concat(todo.declined) : [];
        if (out.length) {
            const p = out[0];
            const offers = p.call ? window.ReplyCore.willingOf(p.call).length : 0;
            const facts = out.length === 1
                ? [p.role_name, 'can’t serve' + (p.reason ? `: ${p.reason}` : ''), offers ? `${count(offers, 'member')} offered` : '']
                : [names(out.map((x) => `${nice(x.full_name)} (${x.role_name})`), 4)];
            const text = facts.filter(Boolean).join(' · ');
            const title = out.length === 1 ? `Replace ${nice(p.full_name)}` : `Replace ${out.length} members`;
            items.push({ kicker: doFirst(p.event_date), title, meta: text, button: out.length === 1 ? 'Choose replacement' : 'Choose replacements', href: '#/proxies/index', row: title, rowMeta: text, icon: 'members' });
        }
        const today = App.OnlineProxy ? App.OnlineProxy.pendingInfo() : null;
        if (today) {
            const text = names(today.list.map((r) => `${nice(r.memberName)} (${r.role})`), 4);
            items.push({ kicker: doFirst(DB.today()), title: today.title, meta: text, button: 'See replacements', href: '#/proxies/index', row: today.title, rowMeta: text, icon: 'members' });
        }
        return items;
    }

    /** From 6 PM the day before: who has not answered yet. */
    function silentItem() {
        const late = App.OnlineReply ? App.OnlineReply.todo().late : [];
        if (!late.length) return null;
        const nice = window.BoardCore ? window.BoardCore.niceName : (n) => n;
        const title = `${late.length === 1 ? '1 member has' : `${late.length} members have`} not answered`;
        const text = names(late.map((p) => nice(p.full_name)), 4);
        return { kicker: doFirst(late[0].event_date), title, meta: text, button: 'See who', href: '#/proxies/index', row: title, rowMeta: text, icon: 'clock' };
    }

    /** A past service that is still open: attendance or closing left. */
    function pastItem(p) {
        const e = p.event;
        const date = fmtDate(e.event_date, 'short');
        const done = { assign: `${p.filled} of ${p.required}`, attendance: `${p.attendanceRecorded} of ${p.assignedCount}` }[p.step];
        return {
            kicker: 'Do first', title: e.event_type, titleHref: link('events/view', { id: e.id }), meta: `${date} · ${stepState(p)}`,
            button: p.nextLabel || 'View event', href: p.nextRoute ? '#/' + p.nextRoute : link('events/view', { id: e.id }),
            row: p.nextLabel || e.event_type, rowMeta: [p.nextLabel ? e.event_type : '', date, done].filter(Boolean).join(' · '), icon: p.step === 'attendance' ? 'attendance' : 'events',
        };
    }

    const firstCard = (item) => `
    <section class="card dash-card dash-attention" aria-labelledby="dash-attention-heading">
        <p class="dash-kicker">${esc(item.kicker)}</p>
        <h2 class="dash-event-title" id="dash-attention-heading">${item.titleHref ? `<a href="${esc(item.titleHref)}">${esc(item.title)}</a>` : esc(item.title)}</h2>
        <p class="dash-event-meta">${esc(item.meta)}</p>
        <a class="button button-block dash-event-action" href="${esc(item.href)}">${esc(item.button)}</a>
    </section>`;

    const todoRow = (item) => `
            <li><a class="dash-row" href="${esc(item.href)}"${item.notice ? ` data-dash-notice="${item.notice}"` : ''}>
                <span class="dash-row-icon">${icon(item.icon)}</span>
                <span class="dash-row-text"><span class="dash-row-title">${esc(item.row)}</span><span class="dash-row-meta">${esc(item.rowMeta)}</span></span>
                ${icon('chevron')}
            </a></li>`;

    /** The next service, once: when and where, the line-up, the answers, and what to do with it. */
    function nextServiceCard(p, filled) {
        const e = p.event;
        const relative = fmtDate(e.event_date, 'relative');
        const share = p.step === 'share';
        const step = p.nextRoute && !share
            ? `<a class="${filled ? 'button' : 'button-secondary'} dash-next-action" href="#/${esc(p.nextRoute)}">${esc(p.nextLabel)}</a>`
            : `<a class="button-secondary dash-next-action" href="${esc(link('assignments/index', { event_id: e.id }))}">Assignments</a>`;
        return `
    <section class="dash-next" aria-labelledby="dash-next-heading">
        <div class="dash-section-head"><h2 id="dash-next-heading">${p.isToday ? 'Today’s service' : 'Next service'}</h2>${relative && !p.isToday && relative !== fmtDate(e.event_date) ? `<span class="dash-next-relative">${esc(relative)}</span>` : ''}</div>
        <div class="card dash-card">
            <a class="dash-next-event" href="${esc(link('events/view', { id: e.id }))}">
                <span class="dash-next-head"><span class="dash-next-title">${esc(e.event_type)}</span>${pill(p.stepLabel, p.stepTone)}</span>
                <span class="dash-next-when">${eventWhen([fmtDate(e.event_date, 'short'), fmtDate(e.start_time, 'time'), e.venue])}</span>
            </a>
            ${App.OnlineBoard ? App.OnlineBoard.dashboardLineup(e.id) : ''}
            <div class="dash-next-actions">
                ${step}
                ${p.posts ? `<button type="button" class="${filled && share ? 'button' : 'button-secondary'}" data-ops-share="${e.id}">Share schedule</button>` : ''}
            </div>
        </div>
    </section>`;
    }

    route('index', () => {
        const today = DB.today();
        const user = Session.user;

        /* Past services still open (attendance or closing left), newest first. */
        const pastOpen = DB.all(`
            SELECT id FROM events
            WHERE status NOT IN ('Completed', 'Cancelled') AND event_date < :today
            ORDER BY event_date DESC, start_time DESC, id DESC
        `, { today });
        const attention = pastOpen.slice(0, 5).map((row) => App.eventProgress(row.id)).filter(Boolean);

        /* The next service from today on (today's service shows here, once). */
        const upcoming = DB.all(`
            SELECT id FROM events
            WHERE status NOT IN ('Completed', 'Cancelled') AND event_date >= :today
            ORDER BY event_date ASC, start_time ASC, id ASC
        `, { today });
        const upcomingProgress = upcoming.map((row) => App.eventProgress(row.id)).filter(Boolean);
        const next = upcomingProgress[0] || null;

        const phone = user ? DB.value('SELECT phone FROM users WHERE id = :id', { id: user.id }) : null;
        const needsRecovery = !!user && !String(phone || '').trim();

        const backup = typeof DB.backupStatus === 'function' ? DB.backupStatus() : { lastBackupAt: null, daysSince: null, changesSince: 0 };
        const backupDue = !backup.lastBackupAt || (backup.daysSince !== null && backup.daysSince > 7) || backup.changesSince > 20;
        let backupText = '';
        if (!backup.lastBackupAt) {
            backupText = App.sharesSchedule && App.sharesSchedule() ? 'Keep a copy of your data' : 'Keep a copy of your data';
        } else {
            const when = backup.daysSince === 0 ? 'today' : (backup.daysSince === 1 ? 'yesterday' : `${backup.daysSince} days ago`);
            backupText = `Last backup: ${when}` + (backup.changesSince > 0 ? ` · ${count(backup.changesSince, 'change')} since then` : '');
        }

        const greeting = user && user.fullName ? `Hello ${firstName(user.fullName)}. ` : '';

        const silent = silentItem();
        const todo = [...replacementItems(), ...attention.map(pastItem), ...(silent ? [silent] : [])];
        const first = todo.shift() || null;
        const extra = pastOpen.length - attention.length;
        if (extra > 0) todo.push({ row: `See ${count(extra, 'more event')}`, rowMeta: 'Attendance or closing left', href: '#/events/index', icon: 'events' });
        if (needsRecovery) todo.push({ row: 'Set up password recovery', rowMeta: 'Save your phone number in My account', href: '#/account/index', icon: 'lock', notice: 'recovery' });
        if (backupDue) todo.push({ row: backup.lastBackupAt ? 'Time for a backup' : 'Make your first backup', rowMeta: backupText, href: '#/backup/index', icon: 'backup', notice: 'backup' });

        /* One filled button per screen (A5): "Do first", or else the next service's own step. */
        return layout('Dashboard', `
    <div class="page-header">
        <h1>Dashboard</h1>
        <p class="page-desc">${esc(greeting)}Here is what needs doing for your services.</p>
    </div>
    ${first ? firstCard(first) : ''}
    ${todo.length ? `
    <section class="dash-todo" aria-labelledby="dash-todo-heading">
        <div class="dash-section-head"><h2 id="dash-todo-heading">${first ? 'To do next' : 'To do'}</h2><span>${todo.length}</span></div>
        <ul class="card dash-rows">${todo.map(todoRow).join('')}
        </ul>
    </section>` : ''}
    ${next ? nextServiceCard(next, !first) : `
    <section class="dash-next" aria-labelledby="dash-next-heading">
        <div class="dash-section-head"><h2 id="dash-next-heading">Next service</h2></div>
        <div class="card dash-card">
            <p class="dash-next-none">No upcoming service yet. Create the next one to plan its posts, availability and attendance.</p>
            <a class="${first ? 'button-secondary' : 'button'} button-block dash-next-action" href="#/events/create">${icon('plus')}<span>Create the next event</span></a>
        </div>
    </section>`}
    <nav class="dash-shortcuts" aria-labelledby="dash-shortcuts-heading">
        <div class="dash-section-head"><h2 id="dash-shortcuts-heading">Shortcuts</h2></div>
        <div class="dash-shortcut-grid">
            <a href="#/events/create">${icon('events')}<span>New event</span></a>
            <a href="#/news/index">${icon('megaphone')}<span>Announce</span></a>
            <a href="#/chats/index">${icon('message')}<span>Message</span></a>
            <a href="#/online/index">${icon('members')}<span>Invite</span></a>
        </div>
    </nav>`, {
            actions: [{ label: 'Create event', href: 'events/create', icon: 'plus' }],
        });
    });

    /* ----------------------------------------------------------- members */

    /** includes/member_code.php */
    function generateMemberCode() {
        const next = (DB.value(`
            SELECT MAX(CAST(SUBSTR(member_code, 5) AS INTEGER))
            FROM members
            WHERE member_code LIKE 'USH-%'
        `) || 0) + 1;
        return 'USH-' + String(next).padStart(4, '0');
    }

    /*
     * Back to the list keeps its chip and search. ui.js saves them in the
     * history entry, but core re-tags the entry when Back arrives and that
     * drops them, so the values are read when Back starts (popstate comes
     * before core's hashchange) and put back for this entry.
     */
    let poppedFilters = null;

    window.addEventListener('popstate', () => {
        const state = history.state;
        poppedFilters = state && state.um && state.uiFilters ? { gen: state.gen, idx: state.idx, filters: state.uiFilters } : null;
    });

    /** The members list filter saved in this history entry ({ q, chips }), or null on a fresh visit. */
    function returningListFilter() {
        const popped = poppedFilters;
        poppedFilters = null;
        const state = history.state;
        if (!popped || !state || state.gen !== popped.gen || state.idx !== popped.idx) return null;
        if (!state.uiFilters) {
            try { history.replaceState(Object.assign({}, state, { uiFilters: popped.filters }), ''); } catch (_) { /* history unavailable */ }
        }
        return popped.filters['#member-list'] || null;
    }

    route('members/index', ({ query }) => {
        let search = field(query.search);
        let status = field(query.status);
        /* Active is the default; ?status=All (or the old "All statuses", an empty status=) shows everyone. */
        if (status === '' && Object.prototype.hasOwnProperty.call(query, 'status')) status = 'All';
        const saved = returningListFilter();
        if (saved) {
            const chip = (Array.isArray(saved.chips) ? saved.chips : []).map((c) => /^status=(All|Active|Inactive)$/.exec(String(c))).find(Boolean);
            if (chip) status = chip[1];
            if (typeof saved.q === 'string') search = saved.q;
        }
        if (!['Active', 'Inactive', 'All'].includes(status)) status = 'Active';

        const members = DB.all(`
            SELECT m.id, m.full_name, m.gender, m.status, m.member_code, p.updated_at AS photo_updated_at
            FROM members m
            LEFT JOIN member_photos p ON p.member_id = m.id
            ORDER BY m.full_name ASC, m.id ASC
        `);
        const active = members.filter((m) => m.status === 'Active').length;
        const inactive = members.length - active;
        const shown = status === 'All' ? members.length : (status === 'Active' ? active : inactive);

        const chip = (value, label, n) => `<button type="button" class="chip" data-filter-chip="status=${value}" aria-pressed="${status === value ? 'true' : 'false'}">${esc(label)} <span class="chip-count">${n}</span></button>`;

        const row = (m) => {
            const meta = [m.member_code, m.gender].filter(Boolean).join(' · ');
            return `
            <li data-search="${esc([m.full_name, m.member_code].filter(Boolean).join(' '))}" data-status="${esc(m.status)}"${status !== 'All' && m.status !== status ? ' hidden' : ''}>
                <a class="list-row member-row" href="${esc(link('members/view', { id: m.id }))}">
                    <span class="list-row-lead">${App.memberAvatar ? App.memberAvatar(m, 'small') : App.avatar(m.id, m.full_name, 'small')}</span>
                    <span class="list-row-main"><span class="list-row-title">${esc(m.full_name)}</span>${meta ? `<span class="list-row-meta">${esc(meta)}</span>` : ''}</span>
                    ${m.status !== 'Active' ? `<span class="list-row-trail">${statusPill(m.status)}</span>` : ''}
                    <span class="list-row-chevron">${icon('chevron')}</span>
                </a>
            </li>`;
        };

        const content = !members.length
            ? emptyState({ icon: 'members', title: 'No members yet', text: 'Add the ushers one by one, or import them all from a CSV file.', action: { label: 'Add member', href: 'members/create' }, secondary: { label: 'Import from CSV', href: 'members/import' } })
            : `
    <div class="members-tools">
        <div class="search-box">
            <label class="sr-only" for="member-search">Search members</label>
            ${icon('search')}
            <input type="search" id="member-search" data-filter="#member-list" value="${esc(search)}" placeholder="Search by name or code" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false">
        </div>
        <div class="chip-row" role="group" aria-label="Show members" data-chip-group="#member-list">
            ${chip('All', 'All', members.length)}${chip('Active', 'Active', active)}${chip('Inactive', 'Inactive', inactive)}
        </div>
    </div>
    <p class="members-count" data-filter-count="#member-list" data-noun="member" data-noun-plural="members">${count(shown, 'member')}</p>
    <ul class="list member-list" id="member-list">
        ${members.map(row).join('')}
        <li class="member-list-empty" data-filter-empty hidden>
            ${emptyState({ icon: 'search', title: 'No matching members', text: 'Try another name or member code, or choose All.' })}
        </li>
    </ul>`;

        /* 1.13.1: members made by opening the rotation record in Import from CSV. */
        const badImport = App.ImportFix ? App.ImportFix.count() : 0;
        const fixNotice = badImport ? `
    <div class="notice-warn fix-notice" role="status">
        <p class="notice-title">${count(badImport, 'member')} came from a wrong import</p>
        <p>The rotation record was opened in “Import from CSV”, so dates and headings became members. Check the list and remove them.</p>
        <div class="notice-actions"><a class="button" id="fix-import-link" href="#/members/fix_import">Fix the import</a></div>
    </div>` : '';
        return layout('Members', `
    <div class="page-header">
        <h1>Members</h1>
        <p class="page-desc">Everyone in the ushering ministry. Tap a member to see their history.</p>
    </div>
    ${fixNotice}
    ${content}`, {
            primary: { label: 'Add member', href: 'members/create', icon: 'plus' },
            actions: [{ label: 'Import from CSV', href: 'members/import', icon: 'upload' }, { label: 'Import rotation history', href: 'rotation/import', icon: 'upload' }],
        });
    });

    /* Upcoming posts a member still holds: events not Completed/Cancelled from today on (A3). */
    function upcomingPosts(memberId) {
        return DB.all(`
            SELECT a.id, a.event_id, e.event_date, e.start_time, e.event_type, r.role_name
            FROM assignments a
            INNER JOIN events e ON e.id = a.event_id
            INNER JOIN event_roles er ON er.id = a.event_role_id
            INNER JOIN roles r ON r.id = er.role_id
            WHERE a.member_id = :id AND a.status = 'Assigned'
              AND e.status NOT IN ('Completed', 'Cancelled') AND e.event_date >= :today
            ORDER BY e.event_date ASC, e.start_time ASC, er.display_order ASC, a.id ASC
        `, { id: memberId, today: DB.today() });
    }

    /** "Before Attendance on Thu, Oct 22 and 1st Post on Tue, Oct 27" (at most three, then "and 2 more"). */
    function postsText(posts) {
        const items = posts.map((p) => `${p.role_name} on ${fmtDate(p.event_date, 'short')}`);
        if (items.length > 3) return items.slice(0, 2).join(', ') + ` and ${items.length - 2} more`;
        return joinWords(items);
    }

    /** "Juan has 1 upcoming post: Before Attendance on Thu, Oct 22." */
    const upcomingSentence = (name, posts) => `${firstName(name)} has ${count(posts.length, 'upcoming post')}: ${postsText(posts)}.`;

    /** True when a member has no assignments, attendance, availability or service records (E6). */
    function hasNoHistory(memberId) {
        return !DB.value(`
            SELECT (SELECT COUNT(*) FROM assignments WHERE member_id = :id)
                 + (SELECT COUNT(*) FROM attendance WHERE member_id = :id)
                 + (SELECT COUNT(*) FROM availability WHERE member_id = :id)
                 + (SELECT COUNT(*) FROM service_records WHERE member_id = :id)
        `, { id: memberId });
    }

    /* ------------------------------------------------- add / edit member */

    const GENDERS = ['Male', 'Female'];
    const STATUSES = ['Active', 'Inactive'];

    /**
     * Field errors for the member form (E7). status is only checked on edit.
     * Returns { values, errors } with the cleaned values.
     */
    function readMemberPost(post, memberId, editing) {
        const values = {
            full_name: field(post.full_name),
            member_code: field(post.member_code),
            gender: field(post.gender),
            phone: normalizePhone(post.phone),
            phone_typed: field(post.phone),
            status: editing ? field(post.status) : 'Active',
            notes: field(post.notes),
        };
        const errors = {};
        if (values.full_name === '') errors.full_name = 'Enter the member’s full name.';
        else if (byteLength(values.full_name) > 150) errors.full_name = 'The name is too long. Use 150 characters or fewer.';
        if (!GENDERS.includes(values.gender)) errors.gender = 'Choose Male or Female.';
        if (editing && !STATUSES.includes(values.status)) errors.status = 'Choose Active or Inactive.';
        if (byteLength(values.notes) > 2000) errors.notes = 'The notes are too long. Use 2,000 characters or fewer.';
        if (values.phone_typed !== '' && !phoneValid(values.phone)) errors.phone = 'Enter a phone number with 7 to 15 digits.';
        if (values.member_code !== '') {
            if (byteLength(values.member_code) > 30) {
                errors.member_code = 'The code is too long. Use 30 characters or fewer.';
            } else if (DB.value('SELECT id FROM members WHERE member_code = :code AND id <> :id LIMIT 1', { code: values.member_code, id: memberId || 0 })) {
                errors.member_code = 'Another member already uses that code.';
            }
        }
        return { values, errors };
    }

    /** Turns a failed save into a field error where one fits, else a sentence for the form (E7). */
    function saveFailure(error, errors) {
        if (error && error.photoError) {
            errors.photo = error.message;
            return '';
        }
        const text = typeof DB.humanizeError === 'function' ? DB.humanizeError(error) : String(error && error.message ? error.message : error);
        if (/member code|member_code/i.test(text) || /members\.member_code/i.test(String(error && error.message))) {
            errors.member_code = 'Another member already uses that code.';
            return '';
        }
        return text;
    }

    function applyPhoto(memberId, post) {
        try {
            return savePhotoFromPost(memberId, post);
        } catch (error) {
            error.photoError = true;
            throw error;
        }
    }

    const radio = (name, value, checked, extra) => `<label class="segment choice"><input type="radio" name="${name}" value="${esc(value)}"${checked ? ' checked' : ''}${extra || ''}><span>${esc(value)}</span></label>`;

    /** The add/edit member form. opts: { mode: 'create'|'edit', id, values, errors, formError, photo, upcoming } */
    function memberForm(opts) {
        const editing = opts.mode === 'edit';
        const v = opts.values;
        const fe = App.fieldErrors(opts.errors || {});
        const action = editing ? `members/edit?id=${opts.id}` : 'members/create';
        const back = editing ? `members/view?id=${opts.id}` : 'members/index';
        const nextCode = generateMemberCode();
        const groupAttrs = (name) => (fe.has(name) ? ` aria-invalid="true" aria-describedby="err-${name}"` : '');
        /* Changing an active member with upcoming posts to Inactive asks first (A3). */
        const warning = editing && opts.upcoming && opts.upcoming.length && opts.originalStatus === 'Active'
            ? `${upcomingSentence(v.full_name || opts.originalName, opts.upcoming)} You can find a replacement right after.`
            : '';

        return `
    ${opts.formError ? `<div class="notice-danger form-alert" role="alert"><p>${esc(opts.formError)}</p></div>` : ''}
    <form method="post" data-action="${esc(action)}" class="member-form form-box" data-guard data-draft="${editing ? 'member-' + opts.id : 'member-new'}" data-member-form${warning ? ` data-inactive-warning="${esc(warning)}" data-confirm-title="Mark ${esc(firstName(v.full_name || opts.originalName))} inactive?" data-confirm-ok="Save and mark inactive"` : ''} novalidate>
        <div class="field field-photo">
            <span class="field-label" id="photo-label">Photo</span>
            ${photoField(editing ? opts.id : null, v.full_name, opts.photo || null)}
            ${fe.error('photo')}
        </div>
        <div class="field">
            <label for="full_name">Full name</label>
            <input id="full_name" type="text" name="full_name" maxlength="150" value="${esc(v.full_name)}" autocapitalize="words" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next"${fe.attrs('full_name')}>
            ${fe.error('full_name')}
        </div>
        <fieldset class="field field-choice"${groupAttrs('gender')}>
            <legend>Gender</legend>
            <div class="segmented segmented-block choice-group">${GENDERS.map((g) => radio('gender', g, v.gender === g)).join('')}</div>
            ${fe.error('gender')}
        </fieldset>
        <div class="field">
            <label for="phone">Phone number <span class="field-optional">(optional)</span></label>
            <input id="phone" type="tel" name="phone" inputmode="tel" autocomplete="tel" maxlength="30" value="${esc(v.phone_typed !== undefined ? v.phone_typed : v.phone)}" enterkeyhint="next" aria-describedby="${fe.has('phone') ? 'err-phone ' : ''}help-phone"${fe.has('phone') ? ' aria-invalid="true"' : ''}>
            <p class="form-help" id="help-phone">For Call and Text on the member’s page.</p>
            ${fe.error('phone')}
        </div>
        <div class="field">
            <label for="member_code">Member code${editing ? '' : ' <span class="field-optional">(optional)</span>'}</label>
            <input id="member_code" type="text" name="member_code" maxlength="30" value="${esc(v.member_code)}" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next"${editing ? '' : ` placeholder="${esc(nextCode)}"`} aria-describedby="${fe.has('member_code') ? 'err-member_code ' : ''}help-member_code"${fe.has('member_code') ? ' aria-invalid="true"' : ''}>
            <p class="form-help" id="help-member_code">${editing ? 'Each member has their own code.' : `Leave blank to use the next code, ${esc(nextCode)}.`}</p>
            ${fe.error('member_code')}
        </div>
        ${editing ? `
        <fieldset class="field field-choice"${groupAttrs('status')}>
            <legend>Status</legend>
            <div class="segmented segmented-block choice-group">${STATUSES.map((s) => radio('status', s, v.status === s)).join('')}</div>
            <p class="form-help">Inactive members keep their history but aren’t offered for new posts.</p>
            ${fe.error('status')}
        </fieldset>` : ''}
        <div class="field">
            <label for="notes">Notes <span class="field-optional">(optional)</span></label>
            <textarea id="notes" name="notes" rows="3" maxlength="2000" aria-describedby="${fe.has('notes') ? 'err-notes ' : ''}help-notes"${fe.has('notes') ? ' aria-invalid="true"' : ''}>${esc(v.notes || '')}</textarea>
            <p class="form-help" id="help-notes">Service preferences, times they can’t serve, or anything the team should know.</p>
            ${fe.error('notes')}
        </div>
        <div class="form-actions">
            <button type="submit" class="button" data-busy-label="Saving…">${editing ? 'Save changes' : 'Add member'}</button>
            <button type="button" class="button-secondary" data-cancel data-href="${esc(back)}">Cancel</button>
        </div>
    </form>`;
    }

    /* After a form comes back with errors, core focuses the first one and centres it with its label. */

    /* Switching Status to Inactive on the edit form asks first when the member has upcoming posts (A3). */
    document.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.name !== 'status' || !input.form || !input.form.hasAttribute('data-member-form')) return;
        const form = input.form;
        const warning = form.getAttribute('data-inactive-warning');
        if (!warning) return;
        const inactive = form.querySelector('input[name="status"][value="Inactive"]');
        if (inactive && inactive.checked) {
            form.setAttribute('data-confirm', warning);
        } else {
            form.removeAttribute('data-confirm');
        }
    });

    route('members/create', ({ post }) => {
        let values = { full_name: '', member_code: '', gender: '', phone: '', phone_typed: '', notes: '' };
        let errors = {};
        let formError = '';
        let photo = null;
        if (post) {
            const read = readMemberPost(post, null, false);
            values = read.values;
            errors = read.errors;
            if (!Object.keys(errors).length) {
                try {
                    let newId = null;
                    DB.transaction(() => {
                        const { lastInsertId } = DB.run(`
                            INSERT INTO members (full_name, gender, status, member_code, notes, phone)
                            VALUES (:full_name, :gender, 'Active', :member_code, :notes, :phone)
                        `, {
                            full_name: values.full_name,
                            gender: values.gender,
                            member_code: values.member_code !== '' ? values.member_code : generateMemberCode(),
                            notes: values.notes !== '' ? values.notes : null,
                            phone: values.phone !== '' ? values.phone : null,
                        });
                        newId = lastInsertId;
                        applyPhoto(lastInsertId, post);
                    });
                    if (typeof App.discardHeldPhoto === 'function') App.discardHeldPhoto();
                    setFlash('success', `${values.full_name} was added.`);
                    return redirect('members/index');
                } catch (error) {
                    console.error(error);
                    formError = saveFailure(error, errors);
                }
            }
            photo = { pending: post.photo_data, removing: post.photo_remove };
        } else {
            /* A camera photo that came back after Android restarted the app (A10). */
            const held = typeof App.takeHeldPhoto === 'function' ? App.takeHeldPhoto('new') : '';
            if (held) photo = { pending: held, readyMessage: 'Photo from the camera is ready. It is saved when you add the member.' };
        }
        return layout('Add member', `
    <div class="page-header"><h1>Add member</h1></div>
    ${memberForm({ mode: 'create', values, errors, formError, photo })}`, { parent: 'members/index', hideTabs: true });
    });

    route('members/edit', ({ query, post }) => {
        const id = toInt(query.id);
        if (!id) return redirect('members/index');
        const member = DB.one('SELECT id, full_name, member_code, gender, status, notes, phone FROM members WHERE id = :id LIMIT 1', { id });
        if (!member) {
            setFlash('error', 'That member could not be found.');
            return redirect('members/index');
        }
        let values = {
            full_name: member.full_name,
            member_code: member.member_code || '',
            gender: member.gender,
            phone: member.phone || '',
            phone_typed: member.phone || '',
            status: member.status,
            notes: member.notes || '',
        };
        let errors = {};
        let formError = '';
        let photo = null;
        const upcoming = upcomingPosts(id);

        if (post) {
            const read = readMemberPost(post, id, true);
            values = read.values;
            errors = read.errors;
            if (!Object.keys(errors).length) {
                try {
                    DB.transaction(() => {
                        DB.run(`
                            UPDATE members
                            SET full_name = :full_name, gender = :gender, status = :status, notes = :notes,
                                member_code = :member_code, phone = :phone
                            WHERE id = :id
                        `, {
                            full_name: values.full_name,
                            gender: values.gender,
                            status: values.status,
                            notes: values.notes !== '' ? values.notes : null,
                            /* A blank code leaves the member's code as it was. */
                            member_code: values.member_code !== '' ? values.member_code : member.member_code,
                            phone: values.phone !== '' ? values.phone : null,
                            id,
                        });
                        applyPhoto(id, post);
                    });
                    let message = 'Changes saved.';
                    if (member.status === 'Active' && values.status === 'Inactive') {
                        message = `${firstName(values.full_name)} is now inactive.` + (upcoming.length ? ` Replace them on ${count(upcoming.length, 'upcoming post')}.` : '');
                    } else if (member.status === 'Inactive' && values.status === 'Active') {
                        message = `${firstName(values.full_name)} is active again.`;
                    }
                    setFlash('success', message);
                    return redirect('members/view?id=' + id);
                } catch (error) {
                    console.error(error);
                    formError = saveFailure(error, errors);
                }
            }
            photo = { pending: post.photo_data, removing: post.photo_remove };
        }

        return layout('Edit member', `
    <div class="page-header"><h1>Edit member</h1><p class="page-desc">${esc(member.full_name)}</p></div>
    ${memberForm({ mode: 'edit', id, values, errors, formError, photo, upcoming, originalStatus: member.status, originalName: member.full_name })}`, { parent: 'members/view?id=' + id, hideTabs: true });
    });

    /*
     * Profile picture changed from the member's page (POST, from the photo
     * sheet). GET shows a camera photo recovered after Android restarted the
     * app, ready to save or discard (A10).
     */
    route('members/photo', ({ query, post }) => {
        if (!post) {
            const memberId = toInt(query.id);
            const member = memberId ? DB.one('SELECT id, full_name FROM members WHERE id = :id', { id: memberId }) : null;
            if (!member) return redirect('members/index');
            const held = typeof App.heldPhoto === 'function' ? App.heldPhoto(member.id) : '';
            if (!held) return redirect('members/view?id=' + member.id);
            return layout('New photo', `
    <div class="page-header"><h1>Photo from the camera is ready</h1><p class="page-desc">For ${esc(member.full_name)}</p></div>
    <form method="post" data-action="members/photo" class="photo-confirm card">
        <input type="hidden" name="id" value="${member.id}">
        <input type="hidden" name="photo_data" value="${esc(held)}">
        <img class="photo-confirm-image" src="${esc(held)}" alt="New photo of ${esc(member.full_name)}">
        <p class="photo-confirm-text">Save it as the profile photo of <strong>${esc(member.full_name)}</strong>?</p>
        <div class="form-actions">
            <button type="submit" class="button" data-busy-label="Saving…">Save photo</button>
            <button type="button" class="button-secondary" data-photo-discard data-href="${esc('members/view?id=' + member.id)}">Discard</button>
        </div>
    </form>`, { parent: 'members/view?id=' + member.id, hideTabs: true });
        }
        const memberId = toInt(post.id);
        const member = memberId ? DB.one('SELECT id, full_name FROM members WHERE id = :id', { id: memberId }) : null;
        if (!member) {
            setFlash('error', 'That member could not be found.');
            return redirect('members/index');
        }
        App.undoPoint('Photo');
        try {
            const result = savePhotoFromPost(memberId, post);
            if (result === 'saved') setFlash('success', 'Photo saved.');
            else if (result === 'removed') setFlash('success', 'Photo removed.');
            if (typeof App.discardHeldPhoto === 'function') App.discardHeldPhoto();
        } catch (photoError) {
            setFlash('error', photoError.message);
        }
        return redirect('members/view?id=' + memberId);
    });

    /* Mark inactive. Soft delete: history, attendance, availability and assignments stay for reports. */
    App.MemberTools = { upcomingPosts, upcomingSentence, firstName };

    route('members/delete', ({ post }) => {
        if (!post) return redirect('members/index');
        const memberId = toInt(post.id);
        if (!memberId) {
            setFlash('error', 'That member could not be found.');
            return redirect('members/index');
        }
        const member = DB.one('SELECT id, full_name, status FROM members WHERE id = :id', { id: memberId });
        if (!member) {
            setFlash('error', 'That member could not be found.');
            return redirect('members/index');
        }
        if (member.status === 'Inactive') {
            setFlash('error', `${member.full_name} is already inactive.`);
            return redirect('members/view?id=' + memberId);
        }
        App.undoPoint('Mark inactive');
        DB.run("UPDATE members SET status = 'Inactive' WHERE id = :id", { id: memberId });
        const upcoming = upcomingPosts(memberId);
        setFlash('success', `${member.full_name} was marked inactive.` + (upcoming.length ? ` Replace them on ${count(upcoming.length, 'upcoming post')}.` : ''), { undo: true });
        return redirect('members/view?id=' + memberId);
    }, { post: true });

    route('members/activate', ({ post }) => {
        if (!post) return redirect('members/index');
        const memberId = toInt(post.id);
        const member = memberId ? DB.one('SELECT id, full_name, status FROM members WHERE id = :id', { id: memberId }) : null;
        if (!member) {
            setFlash('error', 'That member could not be found.');
            return redirect('members/index');
        }
        if (member.status !== 'Active') {
            App.undoPoint('Make active');
            DB.run("UPDATE members SET status = 'Active' WHERE id = :id", { id: memberId });
            setFlash('success', `${member.full_name} is active again.`, { undo: true });
        }
        return redirect('members/view?id=' + memberId);
    }, { post: true });

    /* Real delete (E6), only for a member with no history at all; Undo puts them back. */
    route('members/remove', ({ post }) => {
        if (!post) return redirect('members/index');
        const memberId = toInt(post.id);
        const member = memberId ? DB.one('SELECT id, full_name FROM members WHERE id = :id', { id: memberId }) : null;
        if (!member) {
            setFlash('error', 'That member could not be found.');
            return redirect('members/index');
        }
        if (!hasNoHistory(memberId)) {
            setFlash('error', `${member.full_name} already has history, so they can’t be deleted. Mark them inactive instead.`);
            return redirect('members/view?id=' + memberId);
        }
        App.undoPoint('Delete member');
        DB.transaction(() => {
            DB.run('DELETE FROM member_photos WHERE member_id = :id', { id: memberId });
            DB.run('DELETE FROM members WHERE id = :id', { id: memberId });
        });
        App.Profiles.removed(memberId);
        setFlash('success', `${member.full_name} was deleted.`, { undo: true });
        return redirect('members/index');
    }, { post: true });

    /* --------------------------------------------------------- profile */

    const PROFILE_TABS = [
        { key: 'assignments', label: 'Assignments' },
        { key: 'attendance', label: 'Attendance' },
        { key: 'availability', label: 'Availability' },
        { key: 'service', label: 'Service' },
    ];

    /* The history tab last opened per member, for coming back to the profile. */
    const profileTabs = new Map();

    /** A stacked history row: title, meta lines, then the status pills, so nothing is squeezed on a phone. */
    function historyRow(href, title, metaLines, pills) {
        const meta = metaLines.filter(Boolean).map((line) => `<span class="list-row-meta">${esc(line)}</span>`).join('');
        const inner = `<span class="list-row-main"><span class="list-row-title">${esc(title)}</span>${meta}${pills ? `<span class="history-pills">${pills}</span>` : ''}</span>`;
        return href
            ? `<li><a class="list-row history-row" href="${esc(href)}">${inner}<span class="list-row-chevron">${icon('chevron')}</span></a></li>`
            : `<li><div class="list-row history-row">${inner}</div></li>`;
    }

    function historyList(rows, emptyTitle) {
        if (!rows.length) return `<div class="history-empty">${emptyState({ title: emptyTitle })}</div>`;
        return `<ul class="list history-list">${rows.join('')}</ul>`;
    }

    route('members/view', ({ query }) => {
        const memberId = toInt(query.id);
        if (!memberId) return redirect('members/index');
        const member = DB.one(`
            SELECT id, member_code, full_name, gender, status, notes, phone, created_at, updated_at
            FROM members WHERE id = :member_id LIMIT 1
        `, { member_id: memberId });
        if (!member) {
            setFlash('error', 'That member could not be found.');
            return redirect('members/index');
        }
        const p = { member_id: memberId };

        const stats = DB.one(`
            SELECT
                (SELECT COUNT(*) FROM service_records sr WHERE sr.member_id = :member_id) AS total_services,
                (SELECT MAX(e.event_date) FROM service_records sr INNER JOIN events e ON e.id = sr.event_id
                  WHERE sr.member_id = :member_id) AS last_service_date,
                (SELECT COUNT(*) FROM assignments a WHERE a.member_id = :member_id AND a.assignment_type = 'Replacement') AS replacement_count,
                (SELECT COUNT(*) FROM attendance att WHERE att.member_id = :member_id AND att.status = 'Absent') AS absent_count,
                (SELECT COUNT(*) FROM attendance att WHERE att.member_id = :member_id AND att.status = 'Late') AS late_count
        `, p);

        const assignmentHistory = DB.all(`
            SELECT a.event_id, a.assignment_type, a.status, a.assigned_at,
                   e.event_type, e.event_date, e.venue, r.role_name,
                   original_member.full_name AS replaced_member_name,
                   (SELECT replacement_member.full_name
                    FROM assignments replacement
                    INNER JOIN members replacement_member ON replacement_member.id = replacement.member_id
                    WHERE replacement.replaces_assignment_id = a.id
                    ORDER BY replacement.assigned_at ASC, replacement.id ASC
                    LIMIT 1) AS replacement_member_name
            FROM assignments a
            INNER JOIN events e ON e.id = a.event_id
            INNER JOIN event_roles er ON er.id = a.event_role_id
            INNER JOIN roles r ON r.id = er.role_id
            LEFT JOIN assignments original_assignment ON original_assignment.id = a.replaces_assignment_id
            LEFT JOIN members original_member ON original_member.id = original_assignment.member_id
            WHERE a.member_id = :member_id
            ORDER BY e.event_date DESC, a.assigned_at DESC, a.id DESC
        `, p);

        const attendanceHistory = DB.all(`
            SELECT att.event_id, att.status, att.arrival_time, att.notes, att.recorded_at, e.event_type, e.event_date, e.venue
            FROM attendance att INNER JOIN events e ON e.id = att.event_id
            WHERE att.member_id = :member_id
            ORDER BY e.event_date DESC, att.recorded_at DESC, att.id DESC
        `, p);

        const availabilityHistory = DB.all(`
            SELECT av.event_id, av.status, av.reason, av.submitted_at, av.updated_at, e.event_type, e.event_date, e.venue
            FROM availability av INNER JOIN events e ON e.id = av.event_id
            WHERE av.member_id = :member_id
            ORDER BY e.event_date DESC, av.updated_at DESC, av.id DESC
        `, p);

        const serviceHistory = DB.all(`
            SELECT sr.event_id, sr.service_type, sr.notes, sr.created_at,
                   e.event_type, e.event_date, e.venue,
                   r.role_name
            FROM service_records sr
            INNER JOIN events e ON e.id = sr.event_id
            LEFT JOIN assignments a ON a.id = sr.assignment_id
            LEFT JOIN event_roles er ON er.id = a.event_role_id
            LEFT JOIN roles r ON r.id = er.role_id
            WHERE sr.member_id = :member_id
            ORDER BY e.event_date DESC, sr.created_at DESC, sr.id DESC
        `, p);

        const upcoming = upcomingPosts(memberId);
        const noHistory = !assignmentHistory.length && !attendanceHistory.length && !availabilityHistory.length && !serviceHistory.length;
        const name = member.full_name;
        const first = firstName(name);
        const eventHref = (id) => link('events/view', { id });

        const assignmentRows = assignmentHistory.map((a) => {
            let relationship = '';
            if (a.assignment_type === 'Replacement') relationship = 'Replaces ' + (a.replaced_member_name || 'the original usher');
            else if (a.status === 'Replaced') relationship = a.replacement_member_name ? 'Replaced by ' + a.replacement_member_name : 'Replaced';
            const trail = statusPill(a.status) + (a.assignment_type === 'Replacement' ? pill('Replacement', 'warn') : '');
            return historyRow(eventHref(a.event_id), a.role_name, [`${a.event_type} · ${fmtDate(a.event_date, 'short')}`, relationship], trail);
        });
        const attendanceRows = attendanceHistory.map((a) => historyRow(eventHref(a.event_id), a.event_type, [
            fmtDate(a.event_date, 'short') + (a.arrival_time ? ` · arrived ${fmtDate(a.arrival_time, 'time')}` : ''),
            a.notes || '',
        ], statusPill(a.status)));
        const availabilityRows = availabilityHistory.map((a) => historyRow(eventHref(a.event_id), a.event_type, [
            fmtDate(a.event_date, 'short'),
            a.reason || '',
        ], statusPill(a.status, a.status === 'Unavailable' ? 'Can’t serve' : 'Available')));
        const serviceRows = serviceHistory.map((s) => historyRow(eventHref(s.event_id), s.service_type, [
            [s.event_type, fmtDate(s.event_date, 'short'), s.role_name].filter(Boolean).join(' · '),
            s.notes || '',
        ], ''));

        const panels = {
            assignments: { rows: assignmentRows, empty: 'No assignments yet' },
            attendance: { rows: attendanceRows, empty: 'No attendance recorded yet' },
            availability: { rows: availabilityRows, empty: 'No availability answers yet' },
            service: { rows: serviceRows, empty: 'No service records yet' },
        };
        let tab = profileTabs.get(memberId) || '';
        if (!panels[tab]) tab = (PROFILE_TABS.find((t) => panels[t.key].rows.length) || PROFILE_TABS[0]).key;

        const tabs = `
    <div class="profile-tabs" role="tablist" aria-label="History">
        ${[PROFILE_TABS.slice(0, 2), PROFILE_TABS.slice(2)].map((pair) => `<div class="profile-tab-pair" role="none">${pair.map((t) => `<button type="button" role="tab" class="profile-tab" id="tab-${t.key}" aria-controls="panel-${t.key}" aria-selected="${t.key === tab ? 'true' : 'false'}" tabindex="${t.key === tab ? '0' : '-1'}" data-profile-tab="${t.key}" data-member-id="${memberId}"><span class="profile-tab-label">${esc(t.label)}</span><span class="profile-tab-count">${panels[t.key].rows.length}</span></button>`).join('')}</div>`).join('')}
    </div>
    ${PROFILE_TABS.map((t) => `<div class="profile-panel" role="tabpanel" id="panel-${t.key}" aria-labelledby="tab-${t.key}" tabindex="0"${t.key === tab ? '' : ' hidden'}>${historyList(panels[t.key].rows, panels[t.key].empty)}</div>`).join('')}`;

        /* One line of numbers: "12 served · 2 replacements · 1 absence". */
        const statLine = [
            `${stats.total_services} served`,
            count(stats.replacement_count, 'replacement'),
            count(stats.absent_count, 'absence'),
        ];
        if (stats.late_count) statLine.push(`${stats.late_count} late`);

        /* 1.22: Message (the free chat in the app) is always there; Call and Text need a phone number. */
        const contact = `
    <div class="profile-contact">
        <a class="button-secondary profile-contact-button profile-message" href="#/chats/view?with=m${Number(member.id)}" aria-label="Message ${esc(name)} in the app">${icon('message')}<span>Message</span></a>
        ${member.phone ? `<a class="button-secondary profile-contact-button" href="${esc('tel:' + member.phone)}" aria-label="Call ${esc(name)}">${icon('phone')}<span>Call</span></a>
        <a class="button-secondary profile-contact-button" href="${esc('smsto:' + member.phone)}" aria-label="Text ${esc(name)}">${icon('sms')}<span>Text</span></a>`
        : `<a class="button-ghost profile-add-phone" href="${esc(link('members/edit', { id: member.id }))}">${icon('phone')}<span>Add a phone number</span></a>`}
    </div>`;

        /*
         * Inactive but still on upcoming posts: one Replace button per post (A3). It opens
         * the assignment board with that post's replace sheet already open (?replace=).
         */
        const replaceLabel = (u) => `Replace on ${fmtDate(u.event_date, 'short')}`
            + (upcoming.filter((x) => x.event_id === u.event_id).length > 1 ? ` · ${u.role_name}` : '');
        const replaceNotice = member.status === 'Inactive' && upcoming.length ? `
    <div class="notice-warn profile-replace" role="status">
        <p class="notice-title">${esc(first)} is inactive but still has ${count(upcoming.length, 'upcoming post')}</p>
        <p>${esc(postsText(upcoming))}.</p>
        <div class="notice-actions">${upcoming.map((u) => `<a class="button-secondary" href="${esc(link('assignments/index', { event_id: u.event_id, replace: u.id }))}">${esc(replaceLabel(u))}</a>`).join('')}</div>
    </div>` : '';

        const nextPost = member.status === 'Active' && upcoming.length
            ? `<p class="profile-next">${icon('calendar')}<span>Next post: ${esc(upcoming[0].role_name)} · ${esc(fmtDate(upcoming[0].event_date, 'short'))}</span></p>`
            : '';

        /* Overflow actions: Edit, Mark inactive / Make active, Delete (no history only). */
        const actions = [{ label: 'Edit member', href: link('members/edit', { id: member.id }).slice(2), icon: 'edit' }];
        if (member.status === 'Active') {
            actions.push({
                label: 'Mark inactive',
                icon: 'user',
                post: {
                    action: 'members/delete',
                    fields: { id: member.id },
                    confirm: upcoming.length
                        ? `${upcomingSentence(name, upcoming)} You can find a replacement right after.`
                        : 'Their history is kept, and you can make them active again at any time.',
                    confirmTitle: `Mark ${first} inactive?`,
                    confirmOk: 'Mark inactive',
                    busyLabel: 'Saving…',
                },
            });
        } else {
            actions.push({ label: 'Make active', icon: 'check', post: { action: 'members/activate', fields: { id: member.id }, busyLabel: 'Saving…' } });
        }
        if (noHistory) {
            actions.push({
                label: 'Delete member',
                icon: 'trash',
                danger: true,
                post: {
                    action: 'members/remove',
                    fields: { id: member.id },
                    confirm: `${name} is removed from the app. You can undo right after.`,
                    confirmTitle: 'Delete member?',
                    confirmOk: 'Delete member',
                    busyLabel: 'Deleting…',
                    danger: true,
                },
            });
        }

        const meta = [member.member_code, member.gender].filter(Boolean).join(' · ');

        return layout('Member', `
    <div class="profile-head">
        <button type="button" class="profile-avatar-button" data-photo-sheet="${member.id}" aria-label="Change the photo of ${esc(name)}">
            ${App.avatar(member.id, name, 'large')}
            <span class="profile-avatar-badge" aria-hidden="true">${icon('camera')}</span>
        </button>
        <div class="profile-id">
            <h1 class="profile-name">${esc(name)}</h1>
            ${meta ? `<p class="profile-meta">${esc(meta)}</p>` : ''}
            ${member.phone ? `<p class="profile-phone">${esc(member.phone)}</p>` : ''}
            <p class="profile-status">${statusPill(member.status)}</p>
        </div>
    </div>
    ${contact}
    ${replaceNotice}
    <div class="profile-summary">
        <p class="profile-stats">${esc(statLine.join(' · '))}</p>
        ${stats.last_service_date ? `<p class="profile-last">Last served ${esc(fmtDate(stats.last_service_date, 'medium'))}</p>` : ''}
        ${nextPost}
    </div>
    <div class="profile-notes" data-bio-of="${member.id}" hidden><h2 class="profile-notes-title">Bio</h2><p class="profile-bio"></p></div>
    ${member.notes !== null && String(member.notes).trim() !== '' ? `<div class="profile-notes"><h2 class="profile-notes-title">Notes</h2><p>${nl2br(member.notes)}</p></div>` : ''}
    <section class="profile-history" aria-label="History">
        ${tabs}
    </section>`, {
            parent: 'members/index',
            actions,
        });
    });

    /* History tabs: tap or arrow keys; the choice is remembered for this member. */
    function selectProfileTab(button, focus) {
        const list = button.closest('[role="tablist"]');
        if (!list) return;
        list.querySelectorAll('[role="tab"]').forEach((tab) => {
            const selected = tab === button;
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            const panel = document.getElementById(tab.getAttribute('aria-controls'));
            if (panel) panel.hidden = !selected;
        });
        const memberId = toInt(button.getAttribute('data-member-id') || '');
        if (memberId) profileTabs.set(memberId, button.getAttribute('data-profile-tab'));
        if (focus) button.focus();
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    document.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-profile-tab]') : null;
        if (button) selectProfileTab(button, false);
    });

    document.addEventListener('keydown', (event) => {
        const current = event.target instanceof Element ? event.target.closest('[data-profile-tab]') : null;
        if (!current || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = Array.from(current.closest('[role="tablist"]').querySelectorAll('[role="tab"]'));
        let index = tabs.indexOf(current);
        if (event.key === 'ArrowLeft') index = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'ArrowRight') index = (index + 1) % tabs.length;
        else if (event.key === 'Home') index = 0;
        else index = tabs.length - 1;
        event.preventDefault();
        selectProfileTab(tabs[index], true);
    });

    /* ------------------------------------------------------ CSV import */

    /* fgetcsv() */
    function parseCsv(text) {
        const rows = [];
        let row = [];
        let value = '';
        let inQuotes = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"' && text[i + 1] === '"') { value += '"'; i++; }
                else if (ch === '"') inQuotes = false;
                else value += ch;
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                row.push(value); value = '';
            } else if (ch === '\n' || ch === '\r') {
                if (ch === '\r' && text[i + 1] === '\n') i++;
                row.push(value); rows.push(row); row = []; value = '';
            } else {
                value += ch;
            }
        }
        if (value !== '' || row.length) { row.push(value); rows.push(row); }
        return rows;
    }

    const readFileText = (file) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).replace(/^﻿/, ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(file);
    });

    /** Gender as written in a CSV file: m, male, f, female in any case (A12). null when not recognised. */
    function csvGender(value) {
        const text = String(value || '').trim().toLowerCase();
        if (text === 'm' || text === 'male') return 'Male';
        if (text === 'f' || text === 'female') return 'Female';
        return null;
    }

    const HEADER_WORD = /^(full\s*name|name|member(\s*name)?|gender|sex|phone(\s*number)?|mobile(\s*number)?|cell(\s*phone)?|contact(\s*number)?|number|tel)$/i;

    /** Which column holds the name, gender and phone; a first row of headings is skipped. */
    function csvColumns(rows) {
        const first = (rows[0] || []).map((c) => String(c || '').trim());
        const header = first.some((c) => HEADER_WORD.test(c)) && !csvGender(first[1]);
        if (!header) return { header: false, name: 0, gender: 1, phone: 2 };
        const find = (pattern) => first.findIndex((c) => pattern.test(c));
        const name = find(/name|member/i);
        return {
            header: true,
            name: name >= 0 ? name : 0,
            gender: find(/gender|sex/i),
            phone: find(/phone|mobile|cell|contact|number|tel/i),
        };
    }

    /** Rows of a CSV file for the preview: { full_name, gender, genderNote, phone, phoneNote, duplicate }. */
    function csvPreview(text) {
        const rows = parseCsv(text);
        const columns = csvColumns(rows);
        const seen = new Set();
        const preview = [];
        rows.forEach((cols, index) => {
            if (columns.header && index === 0) return;
            const fullName = (cols[columns.name] || '').trim();
            if (fullName === '') return;
            const rawGender = columns.gender >= 0 ? (cols[columns.gender] || '').trim() : '';
            let gender = csvGender(rawGender);
            let genderNote = '';
            if (!gender) {
                gender = 'Male';
                genderNote = rawGender === ''
                    ? 'No gender given, so Male was chosen. Change it if needed.'
                    : `“${rawGender}” isn’t a gender this app knows, so Male was chosen. Change it if needed.`;
            }
            const rawPhone = columns.phone >= 0 ? (cols[columns.phone] || '').trim() : '';
            let phone = normalizePhone(rawPhone);
            let phoneNote = '';
            if (rawPhone !== '' && !phoneValid(phone)) {
                phoneNote = `“${rawPhone}” doesn’t look like a phone number, so it was left out.`;
                phone = '';
            }
            const key = fullName.toLowerCase();
            let duplicate = '';
            if (byteLength(fullName) > 150) duplicate = 'The name is longer than 150 characters, so this row will be skipped.';
            else if (/^\d{4}-\d{2}-\d{2}/.test(fullName) || fullName.startsWith('#')) duplicate = 'This looks like a date or a note, not a name, so it will be skipped.';
            else if (seen.has(key)) duplicate = 'This name is in the file twice; only the first is added.';
            else if (DB.value('SELECT id FROM members WHERE full_name = :full_name LIMIT 1', { full_name: fullName })) duplicate = 'Already a member, so this row will be skipped.';
            seen.add(key);
            preview.push({ full_name: fullName, gender, genderNote, phone, phoneNote, duplicate });
        });
        return preview;
    }

    function importUploadPage(error) {
        return layout('Import members', `
    <div class="page-header">
        <h1>Import members</h1>
        <p class="page-desc">Add many members at once from a spreadsheet saved as CSV.</p>
    </div>
    ${error ? `<div class="notice-danger" role="alert"><p>${esc(error)}</p></div>` : ''}
    <section class="card import-help" aria-labelledby="import-format-heading">
        <h2 class="card-heading" id="import-format-heading">What the file needs</h2>
        <ul class="import-format">
            <li><strong>Column 1:</strong> full name</li>
            <li><strong>Column 2:</strong> gender: Male or Female (M or F works too)</li>
            <li><strong>Column 3 (optional):</strong> phone number</li>
        </ul>
        <p class="muted">A first row with headings such as “Name, Gender, Phone” is fine. Names already in the app are skipped. You’ll see every row before anything is added.</p>
    </section>
    <form method="post" data-action="members/import" class="import-upload">
        <input type="hidden" name="action" value="preview">
        <label class="button button-block import-file">${icon('upload')}<span>Choose CSV file</span><input id="csv_file" type="file" name="csv_file" accept=".csv,text/csv,text/comma-separated-values,text/plain" data-csv-input></label>
        <noscript><input type="submit" value="Preview"></noscript>
    </form>`, { parent: 'members/index', hideTabs: true });
    }

    /* Choosing the file shows the preview at once. */
    document.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || !input.hasAttribute('data-csv-input')) return;
        if (input.files && input.files.length && input.form) input.form.requestSubmit();
    });

    route('members/import', async ({ post }) => {
        if (!post) return importUploadPage('');
        const action = post.action || 'preview';

        if (action === 'undo') {
            /* "Undo import": remove the members this import added, unless they already have history (E6). */
            const ids = String(post.ids || '').split(',').map((v) => toInt(v)).filter(Boolean);
            let removed = 0;
            let kept = 0;
            DB.transaction(() => {
                for (const id of ids) {
                    if (!DB.value('SELECT id FROM members WHERE id = :id', { id })) continue;
                    if (!hasNoHistory(id)) { kept++; continue; }
                    DB.run('DELETE FROM member_photos WHERE member_id = :id', { id });
                    DB.run('DELETE FROM members WHERE id = :id', { id });
                    removed++;
                }
            });
            setFlash('success', `Import undone: ${count(removed, 'member')} removed.` + (kept ? ` ${count(kept, 'member')} kept because they already have history.` : ''));
            return redirect('members/index');
        }

        if (action === 'import') {
            const rows = post.rows && typeof post.rows === 'object' ? Object.values(post.rows) : [];
            const toAdd = [];
            /* Rows the preview already marked as skipped come along by name. */
            const skipped = (post.skipped && typeof post.skipped === 'object' ? Object.values(post.skipped) : [])
                .map((name) => field(name)).filter(Boolean);
            const names = new Set();
            for (const row of rows) {
                const fullName = field(row.full_name);
                if (fullName === '') continue;
                const gender = csvGender(row.gender) || 'Male';
                let phone = normalizePhone(row.phone);
                if (phone && !phoneValid(phone)) phone = '';
                const key = fullName.toLowerCase();
                if (byteLength(fullName) > 150) { skipped.push(fullName); continue; }
                if (names.has(key) || DB.one('SELECT id FROM members WHERE full_name = :full_name LIMIT 1', { full_name: fullName })) {
                    skipped.push(fullName);
                    continue;
                }
                names.add(key);
                toAdd.push({ fullName, gender, phone });
            }
            if (!toAdd.length) {
                return importUploadPage(rows.length || skipped.length ? 'Nothing was added: everyone in the file is already a member.' : 'There was nothing to import. Choose the file again.');
            }
            App.undoPoint('Import');
            const added = [];
            DB.transaction(() => {
                for (const item of toAdd) {
                    const { lastInsertId } = DB.run(`INSERT INTO members (full_name, gender, status, member_code, phone)
                            VALUES (:full_name, :gender, 'Active', :member_code, :phone)`,
                    { full_name: item.fullName, gender: item.gender, member_code: generateMemberCode(), phone: item.phone || null });
                    added.push(lastInsertId);
                }
            });
            setFlash('success', `Added ${count(added.length, 'member')}.` + (skipped.length ? ` ${skipped.length} skipped.` : ''), { undo: true });
            return layout('Import members', `
    <div class="page-header"><h1>Import members</h1></div>
    <div class="notice-success import-result" role="status">
        <p class="notice-title">Added ${esc(count(added.length, 'member'))}</p>
        ${skipped.length ? `<p>${esc(count(skipped.length, 'row'))} skipped (already a member or listed twice): ${esc(joinWords(skipped.slice(0, 5)) + (skipped.length > 5 ? ` and ${skipped.length - 5} more` : ''))}.</p>` : '<p>Nobody was skipped.</p>'}
        <div class="notice-actions">
            <a class="button" href="#/members/index" data-replace>See members</a>
            <form method="post" data-action="members/import" class="import-undo" data-confirm="${esc(`The ${count(added.length, 'member')} just added are removed again.`)}" data-confirm-title="Undo import?" data-confirm-ok="Undo import">
                <input type="hidden" name="action" value="undo">
                <input type="hidden" name="ids" value="${esc(added.join(','))}">
                <button type="submit" class="button-secondary" data-busy-label="Undoing…">${icon('undo')}<span>Undo import</span></button>
            </form>
        </div>
    </div>`, { parent: 'members/index', hideTabs: true });
        }

        /* Preview */
        const file = post.csv_file;
        if (!(file instanceof File) || file.name === '') return importUploadPage('Choose a CSV file first.');
        if (!/\.(csv|txt)$/i.test(file.name)) return importUploadPage('That isn’t a CSV file. In your spreadsheet app, use “Save as” or “Download” and choose CSV.');
        let text = null;
        try { text = await readFileText(file); } catch (_) { return importUploadPage('The file could not be read. Please choose it again.'); }
        /* 1.13.1: the rotation record has its own import (names are checked against the members). */
        if (/^\s*(#.*rotation|petsa\s*,|pangalan\s*,\s*ibang)/im.test(text)) {
            return importUploadPage('This is the rotation record, not a list of members. Use “Import rotation history” instead (Members ⋮ menu): it checks every name before adding anyone.');
        }
        const preview = csvPreview(text);
        if (!preview.length) return importUploadPage('No names were found in that file. The first column must hold the full names.');

        const addable = preview.filter((r) => !r.duplicate);
        const flagged = addable.filter((r) => r.genderNote || r.phoneNote).length;
        const rowHtml = (r, i) => {
            /* A guessed gender is shown as the choice below the row, not repeated here. */
            const meta = [r.duplicate || r.genderNote ? '' : r.gender, r.duplicate ? '' : r.phone].filter(Boolean).join(' · ');
            const notes = [r.duplicate, r.duplicate ? '' : r.genderNote, r.duplicate ? '' : r.phoneNote].filter(Boolean);
            return `
            <li class="import-row${r.duplicate ? ' is-skipped' : ''}${!r.duplicate && (r.genderNote || r.phoneNote) ? ' is-flagged' : ''}">
                <div class="list-row">
                    <span class="list-row-lead import-row-number" aria-hidden="true">${i + 1}</span>
                    <span class="list-row-main">
                        <span class="list-row-title">${esc(r.full_name)}</span>
                        ${meta ? `<span class="list-row-meta">${esc(meta)}</span>` : ''}
                        ${notes.map((n) => `<span class="import-note">${icon('alert')}<span>${esc(n)}</span></span>`).join('')}
                    </span>
                    ${r.duplicate ? `<span class="list-row-trail">${pill('Skipped', 'muted')}</span>` : ''}
                </div>
                ${r.duplicate ? `<input type="hidden" name="skipped[${i}]" value="${esc(r.full_name)}">` : `
                <input type="hidden" name="rows[${i}][full_name]" value="${esc(r.full_name)}">
                <input type="hidden" name="rows[${i}][phone]" value="${esc(r.phone)}">
                ${r.genderNote ? `
                <fieldset class="import-gender">
                    <legend class="sr-only">Gender of ${esc(r.full_name)}</legend>
                    <div class="segmented segmented-block choice-group">${GENDERS.map((g) => radio(`rows[${i}][gender]`, g, r.gender === g)).join('')}</div>
                </fieldset>` : `<input type="hidden" name="rows[${i}][gender]" value="${esc(r.gender)}">`}`}
            </li>`;
        };

        return layout('Import members', `
    <div class="page-header"><h1>Check the import</h1><p class="page-desc">${esc(file.name)}</p></div>
    <p class="import-summary">${esc(count(preview.length, 'person', 'people'))} in ${esc(file.name)}.
        ${esc(count(addable.length, 'member'))} will be added${preview.length - addable.length ? `, ${preview.length - addable.length} skipped` : ''}.
        ${flagged ? `<strong>${esc(count(flagged, 'row needs', 'rows need'))} a look.</strong>` : ''}</p>
    <form method="post" data-action="members/import" class="import-preview">
        <input type="hidden" name="action" value="import">
        <ul class="list import-list">${preview.map(rowHtml).join('')}</ul>
        <div class="form-actions">
            ${addable.length ? `<button type="submit" class="button" data-busy-label="Adding…">Add ${esc(count(addable.length, 'member'))}</button>` : ''}
            <a class="button-secondary" href="#/members/import" data-replace>Choose another file</a>
        </div>
    </form>`, { parent: 'members/index', hideTabs: true });
    });

    window.App.readFileText = readFileText;
    /* 1.13: used by the rotation history import (rotation-import.js). */
    window.App.parseCsv = parseCsv;
    window.App.generateMemberCode = generateMemberCode;
})();
