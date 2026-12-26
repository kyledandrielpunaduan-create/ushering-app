/*
 * events/ and event_roles/: the list of services, the event page with its
 * steps, the create and edit forms, delete (with "Mark as cancelled
 * instead"), close-out, and the posts editor.
 *
 * Version 1.3: tappable rows with readable dates (C9), a new event filled in
 * from the last one of its type with its posts copied (C10), "Duplicate for
 * next week", forms that keep unsaved work and show errors under each field
 * (B2, E7), a delete page that says what goes and offers Undo (E2), and a
 * posts editor that saves each tap in place (A8, E4).
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, toInt, field, plural, toSqlTime, setFlash, flashHtml, route, redirect, layout, link } = App;

    const EVENT_TYPES = ['Thursday Fellowship', 'Tuesday Prayer', 'Other'];
    const EVENT_STATUSES = ['Draft', 'Approved', 'Completed', 'Cancelled'];
    /* The weekday each kind of service usually falls on (0 = Sunday). */
    const TYPE_WEEKDAY = { 'Thursday Fellowship': 4, 'Tuesday Prayer': 2 };
    const MAX_USHERS = 20;
    const MIN_USHERS = 1;
    const DEFAULT_USHERS = 2;

    /* Kept for pages-reports.js, which still uses the old status colours. */
    const eventStatusClass = (status) => (status === 'Completed' ? 'status-success' : (status === 'Cancelled' ? 'status-danger' : 'status-info'));

    /* ------------------------------------------------------------ helpers */

    const icon = (name) => App.icon(name);
    const today = () => DB.today();

    /** Readable date (D3): 'short' "Thu, Sep 24", 'medium' "Thu, Sep 24, 2026", 'long', 'time'. */
    function fmt(value, style) {
        if (typeof App.formatDate === 'function') return App.formatDate(value, style);
        return App.phpDate(style === 'time' ? 'g:i A' : 'D, M j, Y', value);
    }

    /** "5:30 – 7:00 PM", or "11:30 AM – 1:00 PM" across noon. */
    function timeRange(start, end) {
        const s = start ? fmt(start, 'time') : '';
        const e = end ? fmt(end, 'time') : '';
        if (!s) return e;
        if (!e) return s;
        if (s.slice(-2) === e.slice(-2)) return `${s.slice(0, -3)} – ${e}`;
        return `${s} – ${e}`;
    }

    /** "Thu, Sep 24 · 5:30 – 7:00 PM · CBM-201" */
    const eventLine = (ev, dateStyle) => [fmt(ev.event_date, dateStyle || 'short'), timeRange(ev.start_time, ev.end_time), ev.venue].filter(Boolean).join(' · ');

    const pad = (n) => String(n).padStart(2, '0');
    const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    function parseIso(value) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
        if (!m) return null;
        const d = new Date(+m[1], +m[2] - 1, +m[3]);
        return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
    }

    function addDays(iso, days) {
        const d = parseIso(iso);
        if (!d) return iso;
        d.setDate(d.getDate() + days);
        return isoOf(d);
    }

    const hhmm = (time) => (time ? String(time).slice(0, 5) : '');
    const count = (n, word, many) => `${n} ${plural(n, word, many)}`;

    /** Number of ushers, "8 ushers". */
    const ushers = (n) => count(n, 'usher');

    function pill(label, tone) {
        return typeof App.pill === 'function' ? App.pill(label, tone) : `<span class="pill pill-${esc(tone)}">${esc(label)}</span>`;
    }

    function statusPill(status) {
        return typeof App.statusPill === 'function' ? App.statusPill(status) : pill(status, 'muted');
    }

    function fillPill(filled, required) {
        return typeof App.fillPill === 'function' ? App.fillPill(filled, required) : pill(`${filled}/${required}`, 'muted');
    }

    /** "Thursday Fellowship on Thu, Sep 24" */
    const eventName = (ev) => `${ev.event_type} on ${fmt(ev.event_date, 'short')}`;

    /* ------------------------------------------------------------ queries */

    const EVENT_FIELDS = 'id, event_type, event_date, start_time, end_time, venue, status, notes';

    function getEvent(id) {
        return id ? DB.one(`SELECT ${EVENT_FIELDS} FROM events WHERE id = :id LIMIT 1`, { id }) : null;
    }

    /** Another event of this type on this date (the UNIQUE (event_date, event_type) rule). */
    function findDuplicate(type, date, exceptId) {
        return DB.value('SELECT id FROM events WHERE event_type = :type AND event_date = :date AND id <> :except LIMIT 1',
            { type, date, except: exceptId || 0 }) || null;
    }

    const duplicateMessage = (type, date) => `There is already a ${type} on ${fmt(date, 'short')}.`;

    /* MySQL rejected a second event of the same type on the same date (uq_event_date_type). */
    function isDuplicateEvent(error) {
        return /UNIQUE constraint failed: events\.event_date, events\.event_type/.test(String(error && error.message));
    }

    function humanize(error) {
        if (typeof DB.humanizeError === 'function') return DB.humanizeError(error);
        return String(error && error.message ? error.message : error);
    }

    /**
     * Posts of an event in order, with how many ushers fill each. From the
     * event day on, "Did Not Serve" still fills the post (as App.eventProgress counts).
     */
    function postsWithFill(eventId) {
        return DB.all(`
            SELECT er.id, er.role_id, r.role_name, er.required_count, er.pair_group, er.display_order,
                   (SELECT COUNT(*) FROM assignments a
                     WHERE a.event_role_id = er.id
                       AND (a.status IN ('Assigned', 'Served') OR (a.status = 'Did Not Serve' AND e.event_date <= :today))) AS filled_count,
                   (SELECT COUNT(*) FROM assignments x WHERE x.event_role_id = er.id AND x.status IN ('Assigned', 'Served')) AS serving_count
            FROM event_roles er
            JOIN roles r ON r.id = er.role_id
            JOIN events e ON e.id = er.event_id
            WHERE er.event_id = :event_id
            ORDER BY er.display_order ASC, er.id ASC
        `, { event_id: eventId, today: today() });
    }

    /** The most recent event of this type with posts to copy: {id, event_date, posts, ushers} or null. */
    function copySource(type, exceptId) {
        const source = DB.one(`
            SELECT e.id, e.event_date, COUNT(er.id) AS posts, COALESCE(SUM(er.required_count), 0) AS ushers
            FROM events e
            JOIN event_roles er ON er.event_id = e.id
            JOIN roles r ON r.id = er.role_id AND r.is_active = 1
            WHERE e.event_type = :type AND e.id <> :except
            GROUP BY e.id
            ORDER BY (e.status = 'Cancelled') ASC, e.event_date DESC, e.id DESC
            LIMIT 1
        `, { type, except: exceptId || 0 });
        return source && source.posts > 0 ? source : null;
    }

    const copyLabel = (source) => `Copy posts from ${fmt(source.event_date, 'short')} (${count(source.posts, 'post')}, ${ushers(source.ushers)})`;

    /** Copies the active posts of one event to another (role, count, pair group, order). Returns the number copied. */
    function copyPosts(toEventId, fromEventId) {
        return DB.run(`
            INSERT INTO event_roles (event_id, role_id, required_count, pair_group, display_order)
            SELECT :to_id, er.role_id, er.required_count, er.pair_group, er.display_order
            FROM event_roles er
            JOIN roles r ON r.id = er.role_id AND r.is_active = 1
            WHERE er.event_id = :from_id
              AND er.role_id NOT IN (SELECT role_id FROM event_roles WHERE event_id = :to_id)
            ORDER BY er.display_order ASC, er.id ASC
        `, { to_id: toEventId, from_id: fromEventId }).changes;
    }

    /*
     * One rule for every "next" date (the New event form, the Dashboard's
     * "Create the next event" and "Duplicate for …"): a past day never counts, and today counts
     * only while that service hasn't started yet.
     */
    function stillAhead(date, startTime) {
        const now = today();
        if (date !== now) return date > now;
        const clock = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(clock.getHours())}:${pad(clock.getMinutes())}` < (hhmm(startTime) || '17:30');
    }

    /** The next date for this type (today if its service is still ahead) that has no event of the type yet. */
    function suggestDate(type, startTime) {
        let weekday = TYPE_WEEKDAY[type];
        if (weekday === undefined) {
            const last = DB.value('SELECT event_date FROM events WHERE event_type = :type ORDER BY event_date DESC LIMIT 1', { type });
            const lastDate = parseIso(last);
            weekday = lastDate ? lastDate.getDay() : null;
        }
        let date = today();
        if (weekday !== null) {
            while (parseIso(date).getDay() !== weekday) date = addDays(date, 1);
        }
        const step = weekday !== null ? 7 : 1;
        for (let i = 0; i < 104 && (!stillAhead(date, startTime) || findDuplicate(type, date, 0)); i++) date = addDays(date, step);
        return date;
    }

    /** What a new event of this type starts with: date, times and venue from the last one, and its posts. */
    function typeDefaults(type) {
        const order = "ORDER BY (status = 'Cancelled') ASC, event_date DESC, start_time DESC, id DESC LIMIT 1";
        const last = DB.one(`SELECT start_time, end_time, venue FROM events WHERE event_type = :type ${order}`, { type })
            || DB.one(`SELECT start_time, end_time, venue FROM events ${order}`)
            || {};
        const source = copySource(type, 0);
        return {
            date: suggestDate(type, last.start_time),
            start: hhmm(last.start_time) || '17:30',
            end: hhmm(last.end_time) || '19:00',
            venue: last.venue || '',
            copy: source ? { id: source.id, label: copyLabel(source) } : null,
        };
    }

    /** Venues used before, most recent first, for the venue suggestions. */
    function knownVenues() {
        return DB.all(`
            SELECT venue FROM events WHERE TRIM(venue) <> ''
            GROUP BY venue ORDER BY MAX(event_date) DESC LIMIT 30
        `).map((r) => r.venue);
    }

    function defaultType() {
        return DB.value("SELECT event_type FROM events ORDER BY (status = 'Cancelled') ASC, event_date DESC, id DESC LIMIT 1") || EVENT_TYPES[0];
    }

    /**
     * "Duplicate for next week": one week later, moved on by weeks until it is
     * still ahead and free (same rule as the New event form, so both offer the same day).
     */
    function duplicateDate(ev) {
        let date = addDays(ev.event_date, 7);
        for (let i = 0; i < 520 && (!stillAhead(date, ev.start_time) || findDuplicate(ev.event_type, date, 0)); i++) date = addDays(date, 7);
        return date;
    }

    /* --------------------------------------------------------- event form */

    function readEvent(post) {
        const time = (value) => {
            const text = field(value);
            return /^\d{2}:\d{2}:\d{2}$/.test(text) ? text.slice(0, 5) : text;
        };
        return {
            event_type: field(post.event_type),
            event_date: field(post.event_date),
            start_time: time(post.start_time),
            end_time: time(post.end_time),
            venue: field(post.venue),
            status: field(post.status),
        };
    }

    /** Per-field problems (E7): {field: message}. */
    function validateEvent(values, withStatus) {
        const errors = {};
        if (!EVENT_TYPES.includes(values.event_type)) errors.event_type = 'Choose the kind of event.';
        if (!parseIso(values.event_date)) errors.event_date = values.event_date === '' ? 'Choose a date.' : 'Enter a valid date.';
        if (!/^\d{2}:\d{2}$/.test(values.start_time)) errors.start_time = 'Choose a start time.';
        if (!/^\d{2}:\d{2}$/.test(values.end_time)) errors.end_time = 'Choose an end time.';
        else if (!errors.start_time && values.end_time <= values.start_time) errors.end_time = 'The end time must be after the start time.';
        if (values.venue === '') errors.venue = 'Enter a venue.';
        else if (values.venue.length > 100) errors.venue = 'Keep the venue under 100 characters.';
        if (withStatus && !EVENT_STATUSES.includes(values.status)) errors.status = 'Choose a status.';
        return errors;
    }

    /** A short error toast for a form that came back with field errors. */
    function fieldErrorToast(errors) {
        const n = Object.keys(errors).filter((k) => k !== '_form').length;
        if (n) flashHtml(n === 1 ? 'Please fix the highlighted field.' : `Please fix the ${n} highlighted fields.`, null);
    }

    /**
     * The create/edit form. opts: {mode: 'create'|'edit', id, values, errors,
     * duplicateId, suggestions (create), copyChecked (create)}.
     */
    function eventForm(opts) {
        const v = opts.values;
        const errors = opts.errors || {};
        const fe = App.fieldErrors(errors);
        const create = opts.mode === 'create';
        const draft = create ? 'event-create' : `event-edit-${opts.id}`;
        const described = (name, help) => {
            const ids = [help ? `${name}-help` : '', fe.has(name) ? `err-${name}` : ''].filter(Boolean).join(' ');
            return (fe.has(name) ? ' aria-invalid="true"' : '') + (ids ? ` aria-describedby="${ids}"` : '');
        };
        /* data-auto: the value the form filled in itself, which a change of type may replace. */
        const suggestion = create ? opts.suggestions[v.event_type] || null : null;
        const auto = (key) => (suggestion && suggestion[key] !== undefined && suggestion[key] !== null ? ` data-auto="${esc(suggestion[key])}"` : '');
        const venues = knownVenues();
        const copy = create && suggestion ? suggestion.copy : null;
        const datePreview = parseIso(v.event_date) ? fmt(v.event_date, 'long') : '';

        return `
    <form method="post" class="card event-form" novalidate data-action="${create ? 'events/create' : `events/edit?id=${opts.id}`}" data-event-form="${create ? 'create' : 'edit'}"${create ? '' : ` data-event-was="${esc(opts.was)}"`} data-guard data-draft="${draft}"
        data-busy-label="${create ? 'Creating…' : 'Saving…'}"${create ? ` data-suggestions="${esc(JSON.stringify(opts.suggestions))}"` : ''}>
        ${errors._form ? `<div class="notice notice-danger" role="alert"><p>${esc(errors._form)}</p></div>` : ''}
        <div class="field">
            <label for="event_type">Event</label>
            <select id="event_type" name="event_type"${described('event_type')}>
                ${EVENT_TYPES.map((t) => `<option value="${esc(t)}"${v.event_type === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}
            </select>
            ${fe.error('event_type')}
        </div>
        <div class="field">
            <label for="event_date">Date</label>
            <input id="event_date" type="date" name="event_date" value="${esc(v.event_date)}" required${auto('date')}${described('event_date', true)}>
            <p class="form-help event-date-preview" id="event_date-help" data-date-preview aria-live="polite">${esc(datePreview)}</p>
            ${fe.error('event_date')}
            ${opts.duplicateId ? `<a class="button-ghost event-open-duplicate" href="${link('events/view', { id: opts.duplicateId })}">${icon('next')}<span>Open that event</span></a>` : ''}
        </div>
        <div class="field-pair">
            <div class="field">
                <label for="start_time">Starts</label>
                <input id="start_time" type="time" name="start_time" value="${esc(v.start_time)}" required${auto('start')}${described('start_time')}>
                ${fe.error('start_time')}
            </div>
            <div class="field">
                <label for="end_time">Ends</label>
                <input id="end_time" type="time" name="end_time" value="${esc(v.end_time)}" required${auto('end')}${described('end_time')}>
                ${fe.error('end_time')}
            </div>
        </div>
        <div class="field">
            <label for="venue">Venue</label>
            <input id="venue" type="text" name="venue" value="${esc(v.venue)}" maxlength="100" autocomplete="off" required${venues.length ? ' list="venue-options"' : ''}${auto('venue')}${described('venue')}>
            ${venues.length ? `<datalist id="venue-options">${venues.map((name) => `<option value="${esc(name)}"></option>`).join('')}</datalist>` : ''}
            ${fe.error('venue')}
        </div>
        ${create ? '' : `
        <div class="field">
            <label for="status">Status</label>
            <select id="status" name="status"${described('status')}>
                ${EVENT_STATUSES.map((s) => `<option value="${esc(s)}"${v.status === s ? ' selected' : ''}>${esc(s)}</option>`).join('')}
            </select>
            ${fe.error('status')}
        </div>`}
        ${create ? `
        <div class="field copy-posts"${copy ? '' : ' hidden'} data-copy-posts>
            <label class="check-row"><input type="checkbox" name="copy_from" value="${copy ? copy.id : ''}"${opts.copyChecked !== false ? ' checked' : ''}><span data-copy-label>${esc(copy ? copy.label : '')}</span></label>
        </div>` : ''}
        <div class="form-actions">
            <button type="submit" class="button">${create ? 'Create event' : 'Save changes'}</button>
            <a class="button-secondary" href="#/${create ? 'events/index' : `events/view?id=${opts.id}`}" data-cancel>Cancel</a>
        </div>
    </form>`;
    }

    /* -------------------------------------------------------- events list */

    /** Posts, ushers needed and seats filled per event (filled counts each post up to its need). */
    function fillByEvent() {
        const map = new Map();
        DB.all(`
            SELECT er.event_id, er.required_count,
                   (SELECT COUNT(*) FROM assignments a
                     WHERE a.event_role_id = er.id
                       AND (a.status IN ('Assigned', 'Served') OR (a.status = 'Did Not Serve' AND e.event_date <= :today))) AS filled
            FROM event_roles er
            JOIN events e ON e.id = er.event_id
        `, { today: today() }).forEach((row) => {
            const entry = map.get(row.event_id) || { posts: 0, required: 0, filled: 0 };
            entry.posts += 1;
            entry.required += row.required_count || 0;
            entry.filled += Math.min(row.filled || 0, row.required_count || 0);
            map.set(row.event_id, entry);
        });
        return map;
    }

    function eventRow(ev, fill, now) {
        const closed = ev.status === 'Completed' || ev.status === 'Cancelled';
        let state;
        if (!closed && ev.event_date === now) state = pill('Today', 'info');
        else if (!closed && ev.event_date < now) state = pill('Needs closing', 'warn');
        else state = statusPill(ev.status);
        let fillHtml = '';
        if (ev.status !== 'Cancelled') fillHtml = fill && fill.posts ? fillPill(fill.filled, fill.required) : pill('No posts', 'warn');
        const when = ev.event_date >= now ? 'upcoming' : 'past';
        const search = [ev.event_type, ev.venue, fmt(ev.event_date, 'medium'), ev.status].join(' ');
        return `
            <li data-search="${esc(search)}" data-when="${when}">
                <a class="list-row event-row${ev.status === 'Cancelled' ? ' is-cancelled' : ''}" href="${link('events/view', { id: ev.id })}">
                    <span class="list-row-main">
                        <span class="list-row-title">${esc(fmt(ev.event_date, 'short'))}</span>
                        <span class="list-row-meta event-row-type">${esc(ev.event_type)}</span>
                        <span class="list-row-meta">${esc([timeRange(ev.start_time, ev.end_time), ev.venue].filter(Boolean).join(' · '))}</span>
                    </span>
                    <span class="list-row-trail event-row-trail">${state}${fillHtml}</span>
                    <span class="list-row-chevron">${icon('chevron')}</span>
                </a>
            </li>`;
    }

    App.EventTools = { fillByEvent, duplicateDate, addDays, timeRange };

    route('events/index', () => {
        const now = today();
        const events = DB.all(`SELECT ${EVENT_FIELDS} FROM events ORDER BY event_date ASC, start_time ASC, id ASC`);
        const fill = fillByEvent();
        const upcoming = events.filter((ev) => ev.event_date >= now);
        const past = events.filter((ev) => ev.event_date < now).reverse();
        const primary = { label: 'New event', href: 'events/create', icon: 'plus' };
        const header = `
    <div class="page-header">
        <h1>Events</h1>
        <p class="page-desc">Services with their dates, times and venues. Tap one to plan it.</p>
    </div>`;

        if (!events.length) {
            return layout('Events', `${header}
    ${App.emptyState({ icon: 'calendar', title: 'No events yet', text: 'Create your first service to plan its posts, availability and attendance.', action: { label: 'New event', href: 'events/create' } })}`, { primary, tab: '' });
        }

        const initial = upcoming.length ? 'upcoming' : 'all';
        const chip = (key, label, n) => `<button type="button" class="chip" data-filter-chip="when=${key}" aria-pressed="${initial === key ? 'true' : 'false'}">${esc(label)} <span class="chip-count">${n}</span></button>`;
        const both = upcoming.length > 0 && past.length > 0;
        const group = (key, title, list) => (list.length ? `
        <section class="event-group" data-filter-group${initial !== 'all' && initial !== key ? ' hidden' : ''} aria-label="${esc(title)}">
            ${both ? `<h2 class="section-heading event-group-title">${esc(title)}</h2>` : ''}
            <ul class="list event-list">${list.map((ev) => eventRow(ev, fill.get(ev.id), now).replace('<li ', initial !== 'all' && initial !== key ? '<li hidden ' : '<li ')).join('')}</ul>
        </section>` : '');

        return layout('Events', `${header}
    <div class="chip-row event-chips" role="group" aria-label="Show events" data-chip-group="#event-groups">
        ${chip('upcoming', 'Upcoming', upcoming.length)}${chip('past', 'Past', past.length)}${chip('all', 'All', events.length)}
    </div>
    <div class="event-groups" id="event-groups">
        ${group('upcoming', 'Upcoming', upcoming)}
        ${group('past', 'Past', past)}
        <div data-filter-empty hidden>
            ${App.emptyState({ icon: 'calendar', title: 'No events here', text: 'Nothing matches this filter. Try another one, or create a new event.', action: { label: 'New event', href: 'events/create' } })}
        </div>
    </div>`, { primary, tab: '' });
    });

    /* ------------------------------------------------------- create, edit */

    route('events/create', ({ post }) => {
        const suggestions = {};
        EVENT_TYPES.forEach((type) => { suggestions[type] = typeDefaults(type); });
        let values;
        let errors = {};
        let duplicateId = null;
        let copyChecked = true;

        if (post) {
            values = readEvent(post);
            errors = validateEvent(values, false);
            copyChecked = !!post.copy_from;
            const copyFrom = toInt(post.copy_from || '');
            if (!Object.keys(errors).length) {
                duplicateId = findDuplicate(values.event_type, values.event_date, 0);
                if (duplicateId) errors.event_date = duplicateMessage(values.event_type, values.event_date);
            }
            if (!Object.keys(errors).length) {
                try {
                    const created = DB.transaction(() => {
                        const { lastInsertId } = DB.run(`
                            INSERT INTO events (event_type, event_date, start_time, end_time, venue, status)
                            VALUES (:event_type, :event_date, :start_time, :end_time, :venue, 'Draft')
                        `, { event_type: values.event_type, event_date: values.event_date, start_time: toSqlTime(values.start_time), end_time: toSqlTime(values.end_time), venue: values.venue });
                        const source = copyFrom ? getEvent(copyFrom) : null;
                        return { id: lastInsertId, copied: source ? copyPosts(lastInsertId, source.id) : 0 };
                    });
                    setFlash('success', created.copied ? `Event created with ${count(created.copied, 'post')}.` : 'Event created.');
                    return redirect('events/view?id=' + created.id);
                } catch (e) {
                    if (isDuplicateEvent(e)) {
                        errors.event_date = duplicateMessage(values.event_type, values.event_date);
                        duplicateId = findDuplicate(values.event_type, values.event_date, 0);
                    } else {
                        errors._form = humanize(e);
                    }
                }
            }
            fieldErrorToast(errors);
        } else {
            const type = defaultType();
            const s = suggestions[type];
            values = { event_type: type, event_date: s.date, start_time: s.start, end_time: s.end, venue: s.venue };
        }

        return layout('New event', `
    <div class="page-header">
        <h1>New event</h1>
        <p class="page-desc">Filled in from the last event of this kind. Change anything you need.</p>
    </div>
    ${eventForm({ mode: 'create', values, errors, duplicateId, suggestions, copyChecked })}`, { parent: 'events/index', hideTabs: true });
    });

    /* 1.57: saving with the status changed to Cancelled asks first: the assigned ushers are told. Before core.js reads the form. */
    document.addEventListener('submit', (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement) || !form.dataset.eventWas) return;
        if (form.elements.status.value === 'Cancelled' && form.dataset.eventWas !== 'Cancelled') {
            Object.assign(form.dataset, {
                confirm: 'Members see that this service is cancelled, and the assigned ushers are told. Its posts and assignments are kept.',
                confirmTitle: 'Cancel this service?', confirmOk: 'Yes, cancel it', confirmCancel: 'Go back', confirmDanger: '',
            });
        } else {
            form.removeAttribute('data-confirm');
        }
    }, true);

    route('events/edit', ({ query, post }) => {
        const id = toInt(query.id);
        if (!id) return redirect('events/index');
        const event = getEvent(id);
        if (!event) return redirect('events/index');
        let values = { event_type: event.event_type, event_date: event.event_date, start_time: hhmm(event.start_time), end_time: hhmm(event.end_time), venue: event.venue, status: event.status };
        let errors = {};
        let duplicateId = null;

        if (post) {
            values = readEvent(post);
            errors = validateEvent(values, true);
            if (!Object.keys(errors).length) {
                duplicateId = findDuplicate(values.event_type, values.event_date, id);
                if (duplicateId) errors.event_date = duplicateMessage(values.event_type, values.event_date);
            }
            if (!Object.keys(errors).length) {
                try {
                    DB.run(`
                        UPDATE events
                        SET event_type = :event_type, event_date = :event_date, start_time = :start_time,
                            end_time = :end_time, venue = :venue, status = :status
                        WHERE id = :id
                    `, { event_type: values.event_type, event_date: values.event_date, start_time: toSqlTime(values.start_time), end_time: toSqlTime(values.end_time), venue: values.venue, status: values.status, id });
                    setFlash('success', 'Event updated.');
                    return redirect('events/view?id=' + id);
                } catch (e) {
                    if (isDuplicateEvent(e)) {
                        errors.event_date = duplicateMessage(values.event_type, values.event_date);
                        duplicateId = findDuplicate(values.event_type, values.event_date, id);
                    } else {
                        errors._form = humanize(e);
                    }
                }
            }
            fieldErrorToast(errors);
        }

        return layout('Edit event', `
    <div class="page-header">
        <h1>Edit event</h1>
        <p class="page-desc">${esc(eventName(event))}</p>
    </div>
    ${eventForm({ mode: 'edit', id, was: event.status, values, errors, duplicateId })}`, {
            parent: 'events/view?id=' + id,
            hideTabs: true,
            actions: [{ label: 'Delete event', href: 'events/delete?id=' + id, icon: 'trash', danger: true }],
        });
    });

    /* ------------------------------------------------- delete and cancel */

    function deleteCounts(id) {
        return DB.one(`
            SELECT (SELECT COUNT(*) FROM event_roles WHERE event_id = :id) AS posts,
                   (SELECT COUNT(*) FROM assignments WHERE event_id = :id) AS assignments,
                   (SELECT COUNT(*) FROM availability WHERE event_id = :id) AS availability,
                   (SELECT COUNT(*) FROM attendance WHERE event_id = :id) AS attendance,
                   (SELECT COUNT(*) FROM service_records WHERE event_id = :id) AS services
        `, { id });
    }

    route('events/delete', ({ query, post }) => {
        if (!post) {
            /* The confirmation page: what goes with the event, and the gentler choice (E2). */
            const id = toInt(query.id);
            const event = getEvent(id);
            if (!event) return redirect('events/index');
            const c = deleteCounts(id);
            const item = (n, one, many) => `<li class="${n ? '' : 'is-zero'}"><span class="delete-count">${n}</span> <span>${esc(plural(n, one, many))}</span></li>`;
            const history = c.assignments + c.attendance + c.services > 0;
            return layout('Delete event', `
    <div class="page-header">
        <h1>Delete this event?</h1>
    </div>
    <section class="card delete-event">
        <p class="delete-event-name">${esc(event.event_type)}</p>
        <p class="delete-event-when">${esc(eventLine(event, 'medium'))}</p>
        <p class="delete-event-lead">Deleting it also deletes:</p>
        <ul class="delete-counts">
            ${item(c.posts, 'post', 'posts')}
            ${item(c.assignments, 'assignment', 'assignments')}
            ${item(c.availability, 'availability answer', 'availability answers')}
            ${item(c.attendance, 'attendance record', 'attendance records')}
            ${item(c.services, 'service record', 'service records')}
        </ul>
        ${event.status !== 'Cancelled' ? `<div class="notice"><p>${history
                ? 'Members’ history and reports use these records. Mark the event as cancelled instead to keep them.'
                : 'If the service just isn’t happening, you can mark it as cancelled instead and keep it on the list.'}</p></div>` : ''}
        <div class="form-actions delete-actions">
            <form method="post" data-action="events/delete" data-busy-label="Deleting…">
                <input type="hidden" name="id" value="${id}">
                <button type="submit" class="button-danger button-block">${icon('trash')}<span class="button-label">Delete event</span></button>
            </form>
            ${event.status !== 'Cancelled' ? `
            <form method="post" data-action="events/cancel" data-busy-label="Saving…">
                <input type="hidden" name="id" value="${id}">
                <button type="submit" class="button-secondary button-block"><span class="button-label">Mark as cancelled instead</span></button>
            </form>` : ''}
            <a class="button-ghost button-block" href="#/events/view?id=${id}" data-cancel>Keep this event</a>
        </div>
    </section>`, { parent: 'events/view?id=' + id, hideTabs: true });
        }

        const eventId = toInt(post.id);
        if (!eventId) {
            setFlash('error', 'That event could not be found.');
            return redirect('events/index');
        }
        const event = getEvent(eventId);
        if (!event) {
            setFlash('error', 'That event could not be found. It may already be deleted.');
            return redirect('events/index');
        }
        App.undoPoint('Delete event');
        /* Related records are removed automatically by the foreign keys. */
        try {
            DB.transaction(() => DB.run('DELETE FROM events WHERE id = :id', { id: eventId }));
            setFlash('success', `${eventName(event)} was deleted.`, { undo: true });
        } catch (e) {
            setFlash('error', 'The event could not be deleted. ' + humanize(e));
        }
        return redirect('events/index');
    });

    route('events/cancel', ({ post }) => {
        if (!post) return redirect('events/index');
        const eventId = toInt(post.id);
        const event = getEvent(eventId);
        if (!event) {
            setFlash('error', 'That event could not be found.');
            return redirect('events/index');
        }
        if (event.status === 'Cancelled') {
            setFlash('success', 'This event is already cancelled.');
            return redirect('events/view?id=' + eventId);
        }
        App.undoPoint('Cancel event');
        DB.run("UPDATE events SET status = 'Cancelled' WHERE id = :id", { id: eventId });
        setFlash('success', 'Event marked as cancelled. Its history is kept.', { undo: true });
        return redirect('events/view?id=' + eventId);
    }, { post: true });

    /* --------------------------------------------- complete and duplicate */

    route('events/complete', ({ post }) => {
        if (!post) return redirect('events/index');
        const eventId = toInt(post.id);
        if (!eventId) {
            setFlash('error', 'That event could not be found.');
            return redirect('events/index');
        }
        const event = DB.one('SELECT id, status, (event_date <= CURDATE()) AS has_started FROM events WHERE id = :id', { id: eventId });
        if (!event) {
            setFlash('error', 'That event could not be found.');
            return redirect('events/index');
        }
        let refusal = null;
        if (event.status === 'Completed') refusal = 'This event is already marked as completed.';
        else if (event.status === 'Cancelled') refusal = 'A cancelled event cannot be marked as completed.';
        else if (!event.has_started) refusal = 'An event can only be marked as completed on or after its date.';
        if (refusal) {
            setFlash('error', refusal);
            return redirect('events/view?id=' + eventId);
        }
        App.undoPoint('Mark as completed');
        DB.run("UPDATE events SET status = 'Completed' WHERE id = :id", { id: eventId });

        /* Completion does not lock the event, so say plainly what is still open. */
        const missing = DB.value(`
            SELECT COUNT(DISTINCT a.member_id)
            FROM assignments a
            LEFT JOIN attendance t ON t.event_id = a.event_id AND t.member_id = a.member_id
            WHERE a.event_id = :event_id AND a.status IN ('Assigned', 'Served') AND t.id IS NULL
        `, { event_id: eventId });
        setFlash('success', 'Event marked as completed.' + (missing > 0
            ? ` ${missing} assigned member${missing === 1 ? '' : 's'} still ${missing === 1 ? 'has' : 'have'} no attendance recorded; you can record it at any time.`
            : ''), { undo: true });
        return redirect('events/view?id=' + eventId);
    });

    route('events/duplicate', ({ post }) => {
        if (!post) return redirect('events/index');
        const sourceId = toInt(post.id);
        const source = getEvent(sourceId);
        if (!source) {
            setFlash('error', 'That event could not be found.');
            return redirect('events/index');
        }
        const date = duplicateDate(source);
        if (findDuplicate(source.event_type, date, 0)) {
            setFlash('error', duplicateMessage(source.event_type, date));
            return redirect('events/view?id=' + sourceId);
        }
        App.undoPoint('Duplicate event');
        const created = DB.transaction(() => {
            const { lastInsertId } = DB.run(`
                INSERT INTO events (event_type, event_date, start_time, end_time, venue, status)
                VALUES (:event_type, :event_date, :start_time, :end_time, :venue, 'Draft')
            `, { event_type: source.event_type, event_date: date, start_time: source.start_time, end_time: source.end_time, venue: source.venue });
            return { id: lastInsertId, copied: copyPosts(lastInsertId, sourceId) };
        });
        setFlash('success', `${source.event_type} on ${fmt(date, 'short')} is ready${created.copied ? `, with ${count(created.copied, 'post')}` : ''}.`, { undo: true });
        /* from= lets Undo land back on the event this one was copied from. */
        return redirect(`events/view?id=${created.id}&from=${sourceId}`);
    }, { post: true });

    /* ---------------------------------------------------------- event page */

    /** The steps of an event as large rows (C9), with done ticks and the current step highlighted. */
    function stepsHtml(event, p, close) {
        const id = event.id;
        const now = today();
        const started = event.event_date <= now;
        const cancelled = event.status === 'Cancelled';
        const completed = event.status === 'Completed';
        const assigned = p.required - p.open;
        const current = cancelled ? '' : p.step;
        const steps = [
            {
                key: 'posts', title: 'Posts', href: link('event_roles/index', { event_id: id }),
                meta: p.posts ? `${count(p.posts, 'post')} · ${ushers(p.required)}` : 'No posts yet',
                done: p.posts > 0,
            },
            {
                key: 'availability', title: 'Availability', href: link('availability/index', { event_id: id }),
                meta: `${p.submitted} of ${p.activeMembers} answered`,
                done: (p.activeMembers > 0 && p.notSubmitted === 0) || (p.posts > 0 && p.open === 0) || started || completed,
            },
            {
                key: 'assign', title: 'Assigned', href: link('assignments/index', { event_id: id }),
                meta: p.required ? `${assigned} of ${p.required}` : 'Set up posts first',
                done: p.required > 0 && p.open === 0,
            },
            {
                key: 'share', title: 'Schedule', href: link('schedule/index', { event_id: id }),
                meta: 'Share',
                done: completed || (started && p.posts > 0 && p.open === 0),
            },
            {
                key: 'attendance', title: 'Attendance', href: link('attendance/index', { event_id: id }),
                meta: started || p.assignedCount > 0 ? `${p.attendanceRecorded} of ${p.assignedCount}${started ? '' : ' · on the day'}` : 'On the day',
                done: started && p.assignedCount > 0 && p.attendanceRecorded >= p.assignedCount,
            },
        ];

        const lead = (step, n) => `<span class="list-row-lead step-mark" aria-hidden="true">${step.done ? icon('check') : n}</span>`;
        const state = (step) => (step.done ? '<span class="sr-only">, done</span>' : '');
        /* "Next" sits beside the title and drops under it when large text leaves no room (B11). */
        const head = (title, step) => `<span class="step-head"><span class="list-row-title">${esc(title)}</span>${current === step.key ? '<span class="step-next">Next</span>' : ''}</span>`;
        const rows = steps.map((step, i) => `
            <li class="event-step${step.done ? ' is-done' : ''}${current === step.key ? ' is-current' : ''}">
                <a class="list-row" href="${step.href}"${current === step.key ? ' aria-current="step"' : ''}>
                    ${lead(step, i + 1)}
                    <span class="list-row-main">${head(step.title, step)}<span class="list-row-meta">${esc(step.meta)}</span></span>
                    <span class="list-row-trail">${state(step)}</span>
                    <span class="list-row-chevron">${icon('chevron')}</span>
                </a>
            </li>`);

        /* Close out: a button on or after the event day, a plain row otherwise. */
        const closeStep = { key: 'close', title: 'Close out', done: completed };
        let closeRow;
        if (close.canComplete) {
            const meta = close.missing > 0 ? `Mark as completed · ${close.missing} without attendance` : 'Mark as completed';
            closeRow = `
            <li class="event-step${current === 'close' ? ' is-current' : ''}">
                <form method="post" data-action="events/complete" data-confirm="${esc(close.confirm)}" data-confirm-title="Mark as completed?" data-confirm-ok="Mark as completed" data-busy-label="Completing…">
                    <input type="hidden" name="id" value="${id}">
                    <button type="submit" class="list-row"${current === 'close' ? ' aria-current="step"' : ''}>
                        ${lead(closeStep, 6)}
                        <span class="list-row-main">${head('Close out', closeStep)}<span class="list-row-meta button-label">${esc(meta)}</span></span>
                        <span class="list-row-trail">${state(closeStep)}</span>
                    </button>
                </form>
            </li>`;
        } else {
            const meta = completed ? 'Completed' : (cancelled ? 'Cancelled' : `After the service on ${fmt(event.event_date, 'short')}`);
            closeRow = `
            <li class="event-step${completed ? ' is-done' : ' is-waiting'}">
                <div class="list-row">
                    ${lead(closeStep, 6)}
                    <span class="list-row-main">${head('Close out', closeStep)}<span class="list-row-meta">${esc(meta)}</span></span>
                    <span class="list-row-trail">${state(closeStep)}</span>
                </div>
            </li>`;
        }
        return `<ol class="list event-steps${cancelled ? ' is-cancelled' : ''}" aria-label="Steps for this event">${rows.join('')}${closeRow}</ol>`;
    }

    /** Posts with their ushers: one row per post that opens the assignments (1.31). */
    function rosterHtml(event, posts) {
        const id = event.id;
        if (!posts.length) {
            return App.emptyState({ icon: 'star', title: 'No posts yet', text: 'Set up the posts this service needs, then assign ushers to them.', action: { label: 'Set up posts', href: `event_roles/index?event_id=${id}` } });
        }
        const people = DB.all(`
            SELECT a.event_role_id, a.assignment_type, a.status, m.full_name, m.status AS member_status
            FROM assignments a
            JOIN members m ON m.id = a.member_id
            WHERE a.event_id = :event_id AND a.status IN ('Assigned', 'Served', 'Did Not Serve')
            ORDER BY m.full_name ASC
        `, { event_id: id });
        const open = event.status !== 'Completed' && event.status !== 'Cancelled';
        const nice = (name) => (window.BoardCore ? window.BoardCore.niceName(name) : name);
        /* A name, and only what is out of the ordinary about it. */
        const person = (row) => {
            const notes = [
                row.assignment_type && row.assignment_type !== 'Regular' ? row.assignment_type.toLowerCase() : '',
                row.status === 'Did Not Serve' ? 'did not serve' : '',
                row.member_status === 'Inactive' ? 'inactive' : '',
            ].filter(Boolean);
            return `<span class="roster-person">${esc(nice(row.full_name))}${notes.length ? ` <span class="roster-note">(${esc(notes.join(', '))})</span>` : ''}</span>`;
        };
        const items = posts.map((post) => {
            const names = people.filter((row) => row.event_role_id === post.id).map(person);
            const gap = Math.max(0, post.required_count - post.filled_count);
            const tone = gap === 0 ? 'ok' : (post.filled_count > 0 ? 'some' : 'none');
            return `
                <li>
                    <a class="dash-row roster-post" href="${link('assignments/index', { event_id: id })}">
                        <span class="dash-row-text"><span class="dash-row-title">${esc(post.role_name)}${post.pair_group ? `<span class="roster-pair"> · Pair ${esc(post.pair_group)}</span>` : ''}</span>
                            <span class="dash-row-meta">${names.join(', ') || 'No one yet'}</span></span>
                        <span class="roster-fill" data-tone="${tone}">${open && gap ? `Needs ${gap}` : `${post.filled_count}/${post.required_count}`}</span>
                        ${icon('chevron')}
                    </a>
                </li>`;
        }).join('');
        return `<ul class="card dash-rows event-roster" aria-label="Posts and ushers">${items}</ul>`;
    }

    route('events/view', ({ query }) => {
        const id = toInt(query.id);
        if (!id) return redirect('events/index');
        const event = getEvent(id);
        if (!event) {
            /* After Undo of "Duplicate for next week", go back to the original event. */
            const from = toInt(query.from || '');
            if (from && getEvent(from)) return redirect('events/view?id=' + from);
            return redirect('events/index');
        }
        if (event.status !== 'Cancelled' && typeof App.rememberEvent === 'function') App.rememberEvent(id);

        const progress = App.eventProgress(id) || { posts: 0, required: 0, open: 0, submitted: 0, activeMembers: 0, notSubmitted: 0, assignedCount: 0, attendanceRecorded: 0, step: 'done' };
        const posts = postsWithFill(id);
        const started = event.event_date <= today();
        const canComplete = started && event.status !== 'Completed' && event.status !== 'Cancelled';

        /* The close-out warning, as before: who still has no attendance. */
        const check = DB.one(`
            SELECT COUNT(DISTINCT a.member_id) AS assigned_members,
                   COUNT(DISTINCT CASE WHEN t.id IS NULL THEN a.member_id END) AS missing_attendance
            FROM assignments a
            LEFT JOIN attendance t ON t.event_id = a.event_id AND t.member_id = a.member_id
            WHERE a.event_id = :event_id AND a.status IN ('Assigned', 'Served')
        `, { event_id: id }) || { assigned_members: 0, missing_attendance: 0 };
        const assigned = check.assigned_members;
        const missing = check.missing_attendance;
        const close = {
            canComplete,
            missing,
            confirm: missing > 0
                ? `${missing} of ${assigned} assigned members have no attendance recorded. Mark this event as completed anyway?`
                : 'Mark this event as completed?',
        };

        const relative = fmt(event.event_date, 'relative');
        const showRelative = relative && relative !== fmt(event.event_date, 'medium');
        const dupDate = duplicateDate(event);
        const dupLabel = dupDate === addDays(event.event_date, 7) ? 'Duplicate for next week' : `Duplicate for ${fmt(dupDate, 'short')}`;
        const showNext = !['close', 'done'].includes(progress.step) && event.status !== 'Cancelled';

        return layout(event.event_type, `
    <div class="page-header event-header">
        <h1>${esc(event.event_type)}</h1>
    </div>
    <section class="card event-summary" aria-label="When and where">
        <p class="event-summary-date">${esc(fmt(event.event_date, 'long'))}</p>
        <p class="event-summary-meta">${esc([timeRange(event.start_time, event.end_time), event.venue].filter(Boolean).join(' · '))}</p>
        <p class="event-summary-status">${statusPill(event.status)}${showRelative ? `<span class="event-summary-relative">${esc(relative.charAt(0).toUpperCase() + relative.slice(1))}</span>` : ''}</p>
    </section>
    ${event.status === 'Cancelled' ? '<div class="notice notice-warn"><p>This event is cancelled. Its records are kept for history. To use it again, edit the event and change its status.</p></div>' : ''}
    ${stepsHtml(event, progress, close)}
    ${showNext && typeof App.nextStep === 'function' ? App.nextStep(id, '') : ''}
    <h2 class="section-heading">Posts and ushers</h2>
    ${rosterHtml(event, posts)}`, {
            parent: 'events/index',
            tab: '',
            actions: [
                { label: 'Edit event', href: 'events/edit?id=' + id, icon: 'edit' },
                { label: dupLabel, icon: 'copy', post: { action: 'events/duplicate', fields: { id }, busyLabel: 'Duplicating…' } },
                { label: 'Delete event', href: 'events/delete?id=' + id, icon: 'trash', danger: true },
            ],
        });
    });

    /* --------------------------------------------------- posts (event_roles) */

    /* The posts opened on the page: they stay open through a save, until the page is left. */
    const openPosts = new Set();

    /** 1.47: how many more are assigned than the post needs. Someone who did not serve and their substitute count as one. */
    const extraOf = (post) => Math.max(0, (post.serving_count || 0) - (post.required_count || 0));

    /** One post: a row with its fill that opens in place to its ushers, order, pair group and Remove. */
    function postRow(post, eventId, editable, count0) {
        const id = post.id;
        const n = post.required_count;
        const name = esc(post.role_name);
        const extra = extraOf(post);
        const tone = extra ? 'some' : (post.filled_count >= n ? 'ok' : (post.filled_count > 0 ? 'some' : 'none'));
        const head = `
                    <span class="dash-row-text"><span class="dash-row-title post-name">${name}</span>
                        <span class="dash-row-meta">${esc(ushers(n))}${post.pair_group ? ` · Pair ${esc(post.pair_group)}` : ''}</span></span>
                    <span class="roster-fill" data-tone="${tone}">${post.filled_count}/${n}<span class="sr-only"> assigned</span>${extra ? ` · ${extra} extra` : ''}</span>`;
        if (!editable) {
            return `
            <li class="post-item" id="post-${id}">
                <div class="dash-row">${head}
                </div>
            </li>`;
        }
        const hidden = `<input type="hidden" name="event_id" value="${eventId}"><input type="hidden" name="event_role_id" value="${id}">`;
        const first = post.position === 0;
        const last = post.position === count0 - 1;
        return `
            <li class="post-item" id="post-${id}" data-post-id="${id}">
                <details class="post-fold" data-post-fold="${id}"${openPosts.has(id) ? ' open' : ''}>
                <summary class="dash-row">${head}
                    ${icon('chevron')}
                </summary>
                <div class="post-fold-body">
                    <form method="post" data-action="event_roles/update" class="post-line" role="group" aria-label="Ushers needed for ${name}">
                        ${hidden}
                        <span class="post-line-label">Ushers</span>
                        <span class="post-line-set stepper">
                            <button type="submit" name="delta" value="-1" class="button-icon" id="post-${id}-minus" aria-label="One fewer usher for ${name}" data-busy-label="Saving"${n <= MIN_USHERS ? ' disabled' : ''}><span aria-hidden="true">−</span><span class="button-label sr-only"></span></button>
                            <output class="stepper-value" id="post-${id}-count"><span class="stepper-number">${n}</span><span class="sr-only"> ${n === 1 ? 'usher' : 'ushers'}</span></output>
                            <button type="submit" name="delta" value="1" class="button-icon" id="post-${id}-plus" aria-label="One more usher for ${name}" data-busy-label="Saving"${n >= MAX_USHERS ? ' disabled' : ''}><span aria-hidden="true">+</span><span class="button-label sr-only"></span></button>
                        </span>
                    </form>
                    <form method="post" data-action="event_roles/move" class="post-line" role="group" aria-label="Order of ${name}">
                        ${hidden}
                        <span class="post-line-label">Order</span>
                        <span class="post-line-set">
                            <button type="submit" name="direction" value="up" class="button-icon" id="post-${id}-up" aria-label="Move ${name} up" data-busy-label="Moving"${first ? ' disabled' : ''}>${icon('arrow-up')}<span class="button-label sr-only"></span></button>
                            <button type="submit" name="direction" value="down" class="button-icon" id="post-${id}-down" aria-label="Move ${name} down" data-busy-label="Moving"${last ? ' disabled' : ''}>${icon('arrow-down')}<span class="button-label sr-only"></span></button>
                        </span>
                    </form>
                    <form method="post" data-action="event_roles/update">
                        ${hidden}
                        <input type="hidden" name="field" value="pair_group">
                        <label class="post-line"><span class="post-line-label">Pair group</span>
                            <input type="text" name="pair_group" value="${esc(post.pair_group || '')}" maxlength="50" placeholder="None" autocomplete="off" enterkeyhint="done" data-autosubmit aria-label="Pair group for ${name}">
                        </label>
                    </form>
                    <form method="post" data-action="event_roles/remove" data-confirm="Remove ${name} from this event?" data-confirm-title="Remove post?" data-confirm-ok="Remove" data-confirm-danger>
                        ${hidden}
                        <button type="submit" class="post-remove" id="post-${id}-remove" aria-label="Remove ${name}" data-busy-label="Removing…">${icon('trash')}<span class="button-label">Remove this post</span></button>
                    </form>
                </div>
                </details>
            </li>`;
    }

    function postListHtml(posts, eventId, editable) {
        return `<ul class="card dash-rows post-list" id="post-list" aria-label="Posts">${posts.map((post, i) => postRow(Object.assign({ position: i }, post), eventId, editable, posts.length)).join('')}</ul>`;
    }

    function postsSummaryHtml(posts) {
        const required = posts.reduce((sum, p) => sum + (p.required_count || 0), 0);
        const filled = posts.reduce((sum, p) => sum + Math.min(p.filled_count || 0, p.required_count || 0), 0);
        return `<p class="posts-summary" id="posts-summary">${posts.length ? esc(`${count(posts.length, 'post')} · ${ushers(required)} · ${filled} assigned`) : ''}</p>`;
    }

    const postsNextHtml = (eventId) => `<div class="posts-next" id="posts-next">${typeof App.nextStep === 'function' ? App.nextStep(eventId, 'posts') : ''}</div>`;

    /** The posts part of the page; replaced in place after per-tap saves. */
    function postsBodyHtml(event) {
        const eventId = event.id;
        const editable = event.status !== 'Cancelled';
        const posts = postsWithFill(eventId);
        let main;
        if (posts.length) {
            main = postsSummaryHtml(posts) + postListHtml(posts, eventId, editable);
        } else if (!editable) {
            main = App.emptyState({ icon: 'star', title: 'No posts', text: 'This event is cancelled, so its posts can’t be changed.' });
        } else {
            const source = copySource(event.event_type, eventId);
            main = `
        <div class="empty-state posts-empty">
            <span class="empty-state-icon">${icon('star')}</span>
            <p class="empty-state-title">No posts yet</p>
            <p class="empty-state-text">Add the posts this service needs${source ? ', or copy them from the last ' + esc(event.event_type) : ''}.</p>
            ${source ? `
            <form method="post" data-action="event_roles/copy" data-busy-label="Copying…">
                <input type="hidden" name="event_id" value="${eventId}">
                <input type="hidden" name="source_event_id" value="${source.id}">
                <button type="submit" class="button button-block">${icon('copy')}<span class="button-label">${esc(copyLabel(source))}</span></button>
            </form>` : ''}
            <button type="button" class="${source ? 'button-secondary' : 'button'} button-block" data-add-post="${eventId}">${icon('plus')}<span>Add a post</span></button>
        </div>`;
        }
        return `
    <div class="posts-body" id="posts-body">
        ${editable ? '' : '<div class="notice notice-warn"><p>This event is cancelled, so its posts can’t be changed.</p></div>'}
        ${main}
        ${postsNextHtml(eventId)}
    </div>`;
    }

    App.PostTools = { postsWithFill, openAddPost, MIN: MIN_USHERS, MAX: MAX_USHERS };

    route('event_roles/index', ({ query }) => {
        const eventId = typeof App.resolveEventId === 'function' ? App.resolveEventId(query) : toInt(query.event_id);
        const event = getEvent(eventId);
        const header = `
    <div class="page-header">
        <h1>Posts</h1>
        <p class="page-desc">The posts each event needs and how many ushers each one takes.</p>
    </div>`;
        if (!event) {
            const any = DB.value('SELECT COUNT(*) FROM events');
            return layout('Posts', `${header}
    ${any ? App.eventBar(null, { route: 'event_roles/index' }) : ''}
    ${App.emptyState(any
        ? { icon: 'calendar', title: 'Choose an event', text: 'Pick the event whose posts you want to set up.', action: { label: 'See all events', href: 'events/index' } }
        : { icon: 'calendar', title: 'No events yet', text: 'Create an event first, then set up its posts.', action: { label: 'New event', href: 'events/create' } })}`, { tab: '' });
        }
        const editable = event.status !== 'Cancelled';
        return layout('Posts', `${header}
    ${App.eventBar(event.id, { route: 'event_roles/index' })}
    ${postsBodyHtml(event)}`, {
            tab: '',
            primary: editable ? { label: 'Add a post', icon: 'plus', data: { addPost: event.id } } : null,
        });
    });

    /** The default number of ushers for a role: the count used last time, else 2. */
    function lastCountForRole(roleId) {
        return DB.value(`
            SELECT er.required_count FROM event_roles er JOIN events e ON e.id = er.event_id
            WHERE er.role_id = :role_id ORDER BY e.event_date DESC, er.id DESC LIMIT 1
        `, { role_id: roleId }) || DEFAULT_USHERS;
    }

    /*
     * Adds a post (event_id, role_id; required_count and display_order are
     * optional). For a post the event already has it only changes the count
     * and a pair group that was given: it never moves the post or clears its
     * pair group (A8).
     */
    route('event_roles/save', ({ post }) => {
        if (!post) return redirect('event_roles/index');
        const eventId = toInt(post.event_id);
        const roleId = toInt(post.role_id);
        const back = 'event_roles/index' + (eventId ? '?event_id=' + eventId : '');
        const given = (value) => value !== undefined && value !== null && String(value).trim() !== '';
        const hasCount = given(post.required_count);
        const hasOrder = given(post.display_order);
        const requiredCount = hasCount ? toInt(post.required_count) : null;
        const displayOrder = hasOrder ? toInt(post.display_order) : null;
        const pairGroup = field(post.pair_group).slice(0, 50);

        if (!eventId || !roleId) {
            setFlash('error', 'Choose an event and a post.');
            return redirect(back);
        }
        if (hasCount && (!requiredCount || requiredCount < MIN_USHERS || requiredCount > MAX_USHERS)) {
            setFlash('error', `A post needs between ${MIN_USHERS} and ${MAX_USHERS} ushers.`);
            return redirect(back);
        }
        if (hasOrder && (!displayOrder || displayOrder < 1 || displayOrder > 99)) {
            setFlash('error', 'Choose a position between 1 and 99.');
            return redirect(back);
        }
        if (!getEvent(eventId)) {
            setFlash('error', 'That event could not be found.');
            return redirect('event_roles/index');
        }
        const role = DB.one('SELECT id, role_name FROM roles WHERE id = :role_id AND is_active = 1 LIMIT 1', { role_id: roleId });
        if (!role) {
            setFlash('error', 'That post is not available any more.');
            return redirect(back);
        }
        const existing = DB.one('SELECT id FROM event_roles WHERE event_id = :event_id AND role_id = :role_id LIMIT 1', { event_id: eventId, role_id: roleId });
        if (existing) {
            const sets = [];
            const params = { id: existing.id };
            if (hasCount) { sets.push('required_count = :required_count'); params.required_count = requiredCount; }
            if (pairGroup !== '') { sets.push('pair_group = :pair_group'); params.pair_group = pairGroup; }
            if (sets.length) DB.run(`UPDATE event_roles SET ${sets.join(', ')} WHERE id = :id`, params);
        } else {
            const order = hasOrder ? displayOrder
                : Math.min(99, (DB.value('SELECT MAX(display_order) FROM event_roles WHERE event_id = :event_id', { event_id: eventId }) || 0) + 1);
            const { lastInsertId } = DB.run(`INSERT INTO event_roles (event_id, role_id, required_count, pair_group, display_order)
                    VALUES (:event_id, :role_id, :required_count, :pair_group, :display_order)`,
            { event_id: eventId, role_id: roleId, required_count: hasCount ? requiredCount : lastCountForRole(roleId), pair_group: pairGroup !== '' ? pairGroup : null, display_order: order });
            /* The new post shows open, ready for its count. */
            openPosts.clear();
            openPosts.add(lastInsertId);
        }
        setFlash('success', 'Post saved.');
        return redirect('event_roles/index?event_id=' + eventId);
    });

    /** Looks up a post of an event for the per-tap routes; null when it is gone. */
    function findPost(eventId, eventRoleId) {
        if (!eventId || !eventRoleId) return null;
        return DB.one(`
            SELECT er.id, er.required_count, er.pair_group, r.role_name, e.status AS event_status
            FROM event_roles er JOIN roles r ON r.id = er.role_id JOIN events e ON e.id = er.event_id
            WHERE er.id = :id AND er.event_id = :event_id
        `, { id: eventRoleId, event_id: eventId });
    }

    /** The inline answer when a per-tap save can't go ahead: a message and a fresh posts section. */
    function postsRefusal(eventId, message) {
        const event = getEvent(eventId);
        return App.inline({ ok: false, message, replace: event ? { '#posts-body': postsBodyHtml(event) } : {} });
    }

    /** Pieces of the posts page that change after a count or pair-group save. */
    function postsReplace(eventId, eventRoleId) {
        const posts = postsWithFill(eventId);
        const index = posts.findIndex((p) => p.id === eventRoleId);
        const replace = { '#posts-summary': postsSummaryHtml(posts), '#posts-next': postsNextHtml(eventId) };
        if (index >= 0) replace['#post-' + eventRoleId] = postRow(Object.assign({ position: index }, posts[index]), eventId, true, posts.length);
        return replace;
    }

    /* One tap on − / + (delta), an exact count (required_count), or the pair group (field=pair_group). */
    route('event_roles/update', ({ post }) => {
        if (!post) return redirect('event_roles/index');
        const eventId = toInt(post.event_id);
        const eventRoleId = toInt(post.event_role_id);
        const row = findPost(eventId, eventRoleId);
        if (!row) return postsRefusal(eventId, 'That post is no longer on this event.');
        if (row.event_status === 'Cancelled') return postsRefusal(eventId, 'This event is cancelled, so its posts can’t be changed.');

        if (post.field === 'pair_group' || (post.pair_group !== undefined && post.delta === undefined && post.required_count === undefined)) {
            const pairGroup = field(post.pair_group).slice(0, 50);
            if ((row.pair_group || '') === pairGroup) return App.inline({ ok: true, replace: {} });
            DB.run('UPDATE event_roles SET pair_group = :pair_group WHERE id = :id', { pair_group: pairGroup !== '' ? pairGroup : null, id: row.id });
            return App.inline({
                ok: true,
                message: pairGroup ? `Pair group saved for ${row.role_name}.` : `Pair group cleared for ${row.role_name}.`,
                replace: postsReplace(eventId, row.id),
            });
        }

        let next;
        const delta = toInt(post.delta === undefined ? '' : post.delta);
        if (delta !== null) next = row.required_count + Math.max(-1, Math.min(1, delta));
        else next = toInt(post.required_count === undefined ? '' : post.required_count);
        const button = delta !== null && delta < 0 ? 'minus' : 'plus';
        if (next === null || next < MIN_USHERS) return App.inline({ ok: false, message: `A post needs at least ${MIN_USHERS} usher.`, replace: postsReplace(eventId, row.id), focus: `#post-${row.id}-plus` });
        if (next > MAX_USHERS) return App.inline({ ok: false, message: `A post can take at most ${MAX_USHERS} ushers.`, replace: postsReplace(eventId, row.id), focus: `#post-${row.id}-minus` });
        DB.run('UPDATE event_roles SET required_count = :n WHERE id = :id', { n: next, id: row.id });
        /* Keep focus on the tapped button, or the other one when this end is reached. */
        let focus = `#post-${row.id}-${button}`;
        if ((button === 'minus' && next <= MIN_USHERS) || (button === 'plus' && next >= MAX_USHERS)) focus = `#post-${row.id}-${button === 'minus' ? 'plus' : 'minus'}`;
        const now = postsWithFill(eventId).find((p) => p.id === row.id);
        const extra = now ? extraOf(now) : 0;
        const note = extra ? `. ${now.serving_count} are assigned, so ${extra} ${extra === 1 ? 'is' : 'are'} extra. Remove ${extra === 1 ? 'one' : extra} in Assignments.` : '';
        return App.inline({ ok: true, message: `${row.role_name}: ${ushers(next)}${note}`, replace: postsReplace(eventId, row.id), focus });
    }, { post: true });

    /* Up / down arrows: swaps with the neighbour and numbers the posts 1, 2, 3… */
    route('event_roles/move', ({ post }) => {
        if (!post) return redirect('event_roles/index');
        const eventId = toInt(post.event_id);
        const eventRoleId = toInt(post.event_role_id);
        const row = findPost(eventId, eventRoleId);
        if (!row) return postsRefusal(eventId, 'That post is no longer on this event.');
        if (row.event_status === 'Cancelled') return postsRefusal(eventId, 'This event is cancelled, so its posts can’t be changed.');
        const up = post.direction === 'up';
        const ids = DB.all('SELECT id FROM event_roles WHERE event_id = :event_id ORDER BY display_order ASC, id ASC', { event_id: eventId }).map((r) => r.id);
        const from = ids.indexOf(row.id);
        const to = up ? from - 1 : from + 1;
        if (to < 0 || to >= ids.length) {
            return App.inline({ ok: false, message: up ? `${row.role_name} is already first.` : `${row.role_name} is already last.`, replace: {} });
        }
        [ids[from], ids[to]] = [ids[to], ids[from]];
        DB.transaction(() => ids.forEach((id, i) => {
            DB.run('UPDATE event_roles SET display_order = :position WHERE id = :id AND display_order <> :position', { position: i + 1, id });
        }));
        const posts = postsWithFill(eventId);
        let focus = `#post-${row.id}-${up ? 'up' : 'down'}`;
        if (up && to === 0) focus = `#post-${row.id}-down`;
        if (!up && to === ids.length - 1) focus = `#post-${row.id}-up`;
        return App.inline({
            ok: true,
            message: `Moved ${row.role_name} ${up ? 'up' : 'down'}.`,
            replace: { '#post-list': postListHtml(posts, eventId, true) },
            focus,
        });
    }, { post: true });

    route('event_roles/remove', ({ post }) => {
        if (!post) return redirect('event_roles/index');
        const eventId = toInt(post.event_id);
        const eventRoleId = toInt(post.event_role_id);
        if (!eventId || !eventRoleId) {
            setFlash('error', 'That post could not be found.');
            return redirect('event_roles/index' + (eventId ? '?event_id=' + eventId : ''));
        }
        const back = 'event_roles/index?event_id=' + eventId;
        const row = findPost(eventId, eventRoleId);
        if (!row) {
            setFlash('error', 'That post is no longer on this event.');
            return redirect(back);
        }
        /* Assignments belong to the post; keep them (and their history) safe. */
        if (DB.one('SELECT id FROM assignments WHERE event_role_id = :event_role_id LIMIT 1', { event_role_id: eventRoleId })) {
            setFlash('error', `${row.role_name} has ushers assigned. Remove them on the Assign page first.`);
            return redirect(back);
        }
        App.undoPoint('Remove post');
        DB.run('DELETE FROM event_roles WHERE id = :id AND event_id = :event_id', { id: eventRoleId, event_id: eventId });
        setFlash('success', 'Post removed.', { undo: true });
        return redirect(back);
    });

    /* "Copy posts from Thu, Sep 24": the posts of an earlier event, added to an event that has none yet. */
    route('event_roles/copy', ({ post }) => {
        if (!post) return redirect('event_roles/index');
        const eventId = toInt(post.event_id);
        const sourceId = toInt(post.source_event_id);
        const back = 'event_roles/index' + (eventId ? '?event_id=' + eventId : '');
        const event = getEvent(eventId);
        const source = getEvent(sourceId);
        if (!event || !source || eventId === sourceId) {
            setFlash('error', 'Those posts could not be copied.');
            return redirect(back);
        }
        if (event.status === 'Cancelled') {
            setFlash('error', 'This event is cancelled, so its posts can’t be changed.');
            return redirect(back);
        }
        App.undoPoint('Copy posts');
        const copied = DB.transaction(() => copyPosts(eventId, sourceId));
        setFlash('success', copied ? `${count(copied, 'post')} copied from ${fmt(source.event_date, 'short')}.` : 'This event already has those posts.', { undo: copied > 0 });
        return redirect(back);
    }, { post: true });

    /* ------------------------------------------------- delegated behaviour */

    /** Bottom sheet listing the posts not on the event yet; one tap adds one. */
    function openAddPost(eventId) {
        if (typeof App.openSheet !== 'function') return;
        const roles = DB.all(`
            SELECT r.id, r.role_name, r.category FROM roles r
            WHERE r.is_active = 1 AND r.id NOT IN (SELECT role_id FROM event_roles WHERE event_id = :event_id)
            ORDER BY r.role_name ASC
        `, { event_id: eventId });
        const html = roles.length ? `
            <p class="sheet-help">Tap a post to add it at the end. You can change the number of ushers after.</p>
            <ul class="list add-post-list">${roles.map((role) => {
                const n = lastCountForRole(role.id);
                return `
                <li>
                    <form method="post" data-action="event_roles/save" data-busy-label="Adding…">
                        <input type="hidden" name="event_id" value="${eventId}">
                        <input type="hidden" name="role_id" value="${role.id}">
                        <button type="submit" class="list-row">
                            <span class="list-row-lead">${icon('plus')}</span>
                            <span class="list-row-main"><span class="list-row-title button-label">${esc(role.role_name)}</span><span class="list-row-meta">${esc(`${ushers(n)} · ${role.category}`)}</span></span>
                        </button>
                    </form>
                </li>`;
            }).join('')}</ul>`
            : App.emptyState({ icon: 'check', title: 'Every post is on this event', text: 'Each post can be added once. Change the number of ushers on the post instead.' });
        App.openSheet({ title: 'Add a post', html, id: 'add-post-sheet' });
    }

    /** New event form: a change of type refreshes what the form filled in itself, never what was typed. */
    function applyTypeSuggestions(form) {
        let suggestions = null;
        try { suggestions = JSON.parse(form.dataset.suggestions || 'null'); } catch (_) { suggestions = null; }
        const select = form.querySelector('select[name="event_type"]');
        if (!suggestions || !select) return;
        const s = suggestions[select.value];
        if (!s) return;
        const fields = { date: 'event_date', start: 'start_time', end: 'end_time', venue: 'venue' };
        Object.keys(fields).forEach((key) => {
            const input = form.querySelector(`[name="${fields[key]}"]`);
            if (!input || s[key] === null || s[key] === undefined) return;
            if (input.value === (input.dataset.auto || '') || input.value === '') {
                input.value = s[key];
                input.dataset.auto = s[key];
                if (key === 'date') updateDatePreview(input);
            }
        });
        const copy = form.querySelector('[data-copy-posts]');
        if (copy) {
            const box = copy.querySelector('input[name="copy_from"]');
            const label = copy.querySelector('[data-copy-label]');
            copy.hidden = !s.copy;
            if (box) {
                box.value = s.copy ? String(s.copy.id) : '';
                box.disabled = !s.copy;
            }
            if (label) label.textContent = s.copy ? s.copy.label : '';
        }
    }

    function updateDatePreview(input) {
        const form = input.form;
        const help = form && form.querySelector('[data-date-preview]');
        if (!help) return;
        const text = parseIso(input.value) ? fmt(input.value, 'long') : '';
        if (help.textContent !== text) help.textContent = text;
    }

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const add = target && target.closest('[data-add-post]');
        if (!add) return;
        event.preventDefault();
        const eventId = toInt(add.getAttribute('data-add-post'));
        if (eventId) openAddPost(eventId);
    });

    document.addEventListener('change', (event) => {
        const target = event.target;
        if (!(target instanceof HTMLSelectElement) || target.name !== 'event_type') return;
        const form = target.closest('form[data-event-form="create"]');
        if (form) applyTypeSuggestions(form);
    });

    document.addEventListener('input', (event) => {
        const target = event.target;
        if (target instanceof HTMLInputElement && target.name === 'event_date' && target.closest('form[data-event-form]')) updateDatePreview(target);
    });

    /* "Discard" on a restored draft resets the form: put the type's own suggestions back. */
    document.addEventListener('reset', (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement) || !form.matches('form[data-event-form]')) return;
        setTimeout(() => {
            form.querySelectorAll('[data-auto]').forEach((input) => { input.dataset.auto = input.defaultValue; });
            const date = form.querySelector('[name="event_date"]');
            if (date) updateDatePreview(date);
            if (form.matches('[data-event-form="create"]')) applyTypeSuggestions(form);
        }, 0);
    });

    /* Which posts are open; forgotten once another page shows. */
    document.addEventListener('toggle', (event) => {
        const id = event.target.dataset && toInt(event.target.dataset.postFold);
        if (!id || !event.target.isConnected) return;
        if (event.target.open) openPosts.add(id);
        else openPosts.delete(id);
    }, true);
    document.addEventListener('ushering-render', () => {
        if (!/^#\/event_roles\//.test(location.hash)) openPosts.clear();
    });

    /* After a per-tap save the focused control may have moved off screen (a post moved up): bring it back. */
    document.addEventListener('ushering-render', (event) => {
        if (!event.detail || !event.detail.inline) return;
        const active = document.activeElement;
        if (!active || active === document.body || !active.closest('#posts-body')) return;
        const rect = active.getBoundingClientRect();
        const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 56;
        if (rect.top < top + 72 || rect.bottom > window.innerHeight - 96) {
            try { active.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { active.scrollIntoView(); }
        }
    });

    window.App.eventStatusClass = eventStatusClass;
})();
