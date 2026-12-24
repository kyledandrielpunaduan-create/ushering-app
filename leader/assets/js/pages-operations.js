/*
 * availability/, assignments/, attendance/ and schedule/: the pages for one
 * event, in the order a leader works through them.
 *
 * Version 1.3 turns them into phone screens: one event bar at the top, rows
 * and cards you tap, saves that happen on the tap (availability and
 * attendance), sheets for picking people, and Undo for the risky changes.
 * The ministry rules from the PHP system are unchanged: a member must be
 * active and available to be assigned, a post never takes more people than
 * it needs, nobody holds two posts at one event, an assigned member can't be
 * marked unavailable, and Present or Late means the member served (assignment
 * Served plus a service record), anything else takes that back.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, toInt, field, toSqlTime, setFlash, route, redirect, layout, inline, icon } = App;

    /* ------------------------------------------------------------ helpers */

    class UserError extends Error {}

    const NOTE_LIMIT = 255;
    const ATTENDANCE_STATUSES = ['Present', 'Late', 'Absent', 'Excused'];
    const ATTENDANCE_TONES = { Present: 'ok', Late: 'warn', Absent: 'danger', Excused: 'muted' };

    /** Characters as a person counts them (an emoji or ñ is one), as MySQL's VARCHAR(255) did. */
    const charLength = (value) => [...String(value === null || value === undefined ? '' : value)].length;

    const plural = (count, one, many) => `${count} ${count === 1 ? one : (many || one + 's')}`;

    const pad = (n) => String(n).padStart(2, '0');

    /** "17:42" for the time on this phone right now. */
    function nowTime() {
        const d = new Date();
        return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    /** "Ana Cruz, Ben Reyes and 2 more" for a toast. */
    function nameList(names, max) {
        const limit = max || 4;
        if (names.length <= limit) {
            if (names.length < 2) return names.join('');
            return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
        }
        return names.slice(0, limit).join(', ') + ` and ${names.length - limit} more`;
    }

    const PHOTO = '(SELECT p.updated_at FROM member_photos p WHERE p.member_id = m.id) AS photo_updated_at';

    function eventRow(eventId) {
        if (!eventId) return null;
        return DB.one('SELECT id, event_type, event_date, start_time, end_time, venue, status FROM events WHERE id = :id', { id: eventId });
    }

    /** An event that is not cancelled, as every save requires. */
    function activeEvent(eventId) {
        if (!eventId) return null;
        return DB.one(`
            SELECT id, event_type, event_date, start_time, venue, status
            FROM events WHERE id = :event_id AND status <> 'Cancelled' LIMIT 1
        `, { event_id: eventId });
    }

    /** "Thu, Sep 24" for an event row. */
    const shortDate = (event) => App.formatDate(event.event_date, 'short');

    /** A phone number as a tel:/sms: link takes it: digits with a leading + kept. */
    function dialNumber(raw) {
        const text = String(raw === null || raw === undefined ? '' : raw).trim();
        const digits = text.replace(/[^\d]/g, '');
        if (digits.length < 3) return '';
        return (text.startsWith('+') ? '+' : '') + digits;
    }

    /** 1.24, Assignments: Call (with a number) and Message, the free chat in the app. Text is in the person's sheet. */
    function callAndMessage(person, name) {
        const number = dialNumber(person.phone);
        return `<span class="ops-contact">`
            + (number ? `<a class="button-icon button-ghost" href="tel:${esc(number)}" aria-label="Call ${esc(name)}">${icon('phone')}</a>` : '')
            + `<a class="button-icon button-ghost" href="#/chats/view?with=m${Number(person.member_id)}" aria-label="Message ${esc(name)}">${icon('message')}</a>`
            + `</span>`;
    }

    /** "Reyes, Ana" → "Ana Reyes", as on the Dashboard. */
    const niceName = (name) => (window.BoardCore ? window.BoardCore.niceName(name) : String(name || ''));

    const avatar = (member) => App.memberAvatar(member, 'small');

    function hiddenFields(fields) {
        return Object.entries(fields)
            .filter(([, value]) => value !== null && value !== undefined)
            .map(([name, value]) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`).join('');
    }

    /** The page title (hidden on phones, where the top bar shows it) and a line for wide screens. */
    function pageHeader(title, description) {
        return `<div class="page-header ops-header"><h1>${esc(title)}</h1><p class="page-desc">${esc(description)}</p></div>`;
    }

    /** "Next: Assign members →" at the bottom; replaced after inline saves. */
    function nextStepHtml(eventId, step) {
        return `<div class="ops-next" id="ops-next">${eventId ? App.nextStep(eventId, step) : ''}</div>`;
    }

    /** What to show instead of the page when there is no usable event. */
    function eventProblem(eventId, event, purpose) {
        const anyEvent = DB.value('SELECT COUNT(*) FROM events');
        if (!anyEvent) {
            return App.emptyState({ icon: 'calendar', title: 'No events yet', text: `Create an event first, then come back to ${purpose}.`, action: { label: 'Create event', href: 'events/create' } });
        }
        if (!event) {
            return App.emptyState({ icon: 'calendar', title: 'Choose an event', text: `Pick the event above to ${purpose}.` });
        }
        if (event.status === 'Cancelled') {
            return App.emptyState({ icon: 'calendar', title: 'This event was cancelled', text: 'Choose another event above.', action: { label: 'See all events', href: 'events/index' } });
        }
        return '';
    }

    /**
     * One event page: title, the event bar, the body (or why there is none)
     * and the next step. opts: {title, description, route, step, tab, purpose,
     * query, actions(event), body(event), primary(event), noBanner, quietNext}.
     */
    function eventPage(opts) {
        const eventId = App.resolveEventId(opts.query);
        const event = eventRow(eventId);
        const problem = eventProblem(eventId, event, opts.purpose);
        const body = problem || opts.body(event);
        const ok = !problem;
        return layout(opts.title, `
    ${pageHeader(opts.title, opts.description)}
    ${App.eventBar(eventId, { route: opts.route })}
    ${App.OnlineProxy && !opts.noBanner ? App.OnlineProxy.banner() : ''}
    ${body}
    ${ok ? (opts.quietNext ? nextStepHtml(event.id, opts.step).replace('class="button ', 'class="button-secondary ') : nextStepHtml(event.id, opts.step)) : ''}`, {
            tab: opts.tab,
            actions: ok && opts.actions ? opts.actions(event) : [],
            primary: ok && opts.primary ? opts.primary(event) : null,
        });
    }

    const eventDetailsAction = (event) => ({ label: 'Event details', href: 'events/view?id=' + event.id, icon: 'calendar' });

    /** Back to an event page after a save (the same page keeps its scroll position). */
    const backTo = (path, eventId) => path + (eventId ? '?event_id=' + eventId : '');

    /* --------------------------------------------- people for a picker */

    /**
     * Active members without a post at this event, in the three groups a
     * picker shows: available, not answered, can't make it.
     */
    function candidateGroups(eventId) {
        const rows = DB.all(`
            SELECT m.id, m.full_name, m.member_code, m.phone, ${PHOTO},
                   av.status AS answer, av.reason,
                   (SELECT MAX(e2.event_date) FROM service_records sr INNER JOIN events e2 ON e2.id = sr.event_id
                     WHERE sr.member_id = m.id) AS last_served
            FROM members m
            LEFT JOIN availability av ON av.member_id = m.id AND av.event_id = :event_id
            WHERE m.status = 'Active'
              AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.event_id = :event_id AND a.member_id = m.id AND a.status IN ('Assigned', 'Served'))
            ORDER BY m.full_name ASC
        `, { event_id: eventId });
        return {
            available: rows.filter((r) => r.answer === 'Available'),
            none: rows.filter((r) => !r.answer),
            unavailable: rows.filter((r) => r.answer === 'Unavailable'),
        };
    }

    /**
     * A searchable list of members inside a sheet; each one is a small form
     * that posts opts.action with opts.fields and opts.memberField=<id>.
     * opts: {action, fields, memberField, groups, markNotAnswered,
     * allowUnavailable, empty: {title, text, action}}.
     */
    /** 1.11 (review N9): the helper's warnings (absences, another duty nearby) on their own line. */
    function warnHtml(m) {
        const w = (m && m.warnings) || [];
        return w.length ? `<span class="list-row-meta ops-suggest-warn">${icon('alert')}<span>${esc(w.join(' · '))}</span></span>` : '';
    }

    function pickerHtml(opts) {
        let g = opts.groups;
        /* 1.9: the smart helper's top picks go first, with the reasons (not repeated below). */
        const suggested = (opts.suggested || []).filter((m) => g.available.some((x) => x.id === m.id) || (opts.markNotAnswered && g.none.some((x) => x.id === m.id)));
        if (suggested.length) {
            const ids = new Set(suggested.map((m) => m.id));
            const lastServed = new Map([...g.available, ...g.none].map((m) => [m.id, m.last_served]));
            suggested.forEach((m) => { m.last_served = lastServed.get(m.id); });
            g = { available: g.available.filter((m) => !ids.has(m.id)), none: g.none.filter((m) => !ids.has(m.id)), unavailable: g.unavailable };
        }
        const total = g.available.length + g.none.length + g.unavailable.length + suggested.length;
        if (!total || (!g.available.length && !suggested.length && !opts.markNotAnswered && !opts.allowUnavailable)) {
            return App.emptyState(Object.assign({ icon: 'user' }, opts.empty));
        }
        const row = (m, kind) => {
            let meta;
            if (kind === 'suggested') meta = (m.good || m.reasons).join(' · ');
            else if (kind === 'unavailable') meta = "Can't make it" + (m.reason ? ' · ' + m.reason : '');
            else if (m.last_served) meta = 'Last served ' + App.formatDate(m.last_served, 'short');
            else meta = "Hasn't served yet";
            const trail = kind === 'suggested' ? (m === suggested[0] ? `<span class="ops-top-pick">${esc(opts.topLabel || 'Top pick')}</span>` : '')
                : kind === 'none' ? App.statusPill('Not submitted', 'Not answered')
                : (kind === 'unavailable' ? App.statusPill('Unavailable', "Can't") : '');
            const inner = `<span class="list-row-lead">${avatar(m)}</span>`
                + `<span class="list-row-main"><span class="list-row-title">${esc(m.full_name)}</span><span class="list-row-meta">${esc(meta)}</span>${warnHtml(m)}</span>`
                + (trail ? `<span class="list-row-trail">${trail}</span>` : '');
            const search = esc([m.full_name, m.member_code].filter(Boolean).join(' '));
            if (kind === 'unavailable' && !opts.allowUnavailable) {
                return `<li data-search="${search}"><div class="list-row ops-pick-row is-disabled" aria-disabled="true">${inner}</div></li>`;
            }
            const fields = Object.assign({}, opts.fields, { [opts.memberField]: m.id });
            if (kind === 'suggested' ? m.answer !== 'Available' && opts.markNotAnswered : kind !== 'available' && opts.markNotAnswered) fields.mark_available = '1';
            return `<li data-search="${search}"><form method="post" data-action="${esc(opts.action)}">${hiddenFields(fields)}`
                + `<button type="submit" class="list-row ops-pick-row" data-busy-label="Saving…">${inner}</button></form></li>`;
        };
        const section = (title, hint, members, kind) => (members.length ? `
            <section class="ops-pick-group" data-filter-group>
                <h3 class="sheet-section-title">${esc(title)}</h3>
                ${hint ? `<p class="ops-pick-hint">${esc(hint)}</p>` : ''}
                <ul class="list ops-pick-list">${members.map((m) => row(m, kind)).join('')}</ul>
            </section>` : '');
        const search = total > 6 ? `
            <div class="ops-pick-search">
                <label class="sr-only" for="ops-pick-q">Search members</label>
                <input id="ops-pick-q" type="search" data-filter="#ops-pick" placeholder="Search by name" autocomplete="off" enterkeyhint="search">
            </div>` : '';
        return `${search}
            <div id="ops-pick" class="ops-pick">
                ${section(opts.suggestTitle || 'Suggested', opts.suggestHint || 'Next in line by your fair-rotation rules: new members first, then the longest rest. “Ask first” means they haven’t answered yet. You still decide.', suggested, 'suggested')}
                ${section(suggested.length ? 'Other available' : 'Available', '', g.available, 'available')}
                ${opts.markNotAnswered || opts.allowUnavailable ? section("Haven't answered", opts.markNotAnswered ? 'Picking someone here also marks them Available.' : '', g.none, 'none') : ''}
                ${opts.markNotAnswered || opts.allowUnavailable ? section("Said they can't", opts.allowUnavailable ? 'They will be marked Available, since they served.' : 'Change their availability first if they can serve after all.', g.unavailable, 'unavailable') : ''}
                <p class="ops-pick-empty" data-filter-empty hidden>No one matches “<span data-filter-query></span>”.</p>
            </div>`;
    }

    /* ---------------------------------------------------- availability */

    function availabilityRows(eventId, memberId) {
        return DB.all(`
            SELECT m.id, m.full_name, m.member_code, m.phone, ${PHOTO},
                   av.status AS answer, av.reason, av.set_by, av.submitted_at,
                   (SELECT event_date FROM events WHERE id = :event_id) AS event_date,
                   (SELECT a.id FROM assignments a WHERE a.event_id = :event_id AND a.member_id = m.id
                      AND a.status IN ('Assigned', 'Served') ORDER BY a.id LIMIT 1) AS assignment_id,
                   (SELECT r.role_name FROM assignments a INNER JOIN event_roles er ON er.id = a.event_role_id
                      INNER JOIN roles r ON r.id = er.role_id
                     WHERE a.event_id = :event_id AND a.member_id = m.id AND a.status IN ('Assigned', 'Served')
                     ORDER BY a.id LIMIT 1) AS assigned_post
            FROM members m
            LEFT JOIN availability av ON av.member_id = m.id AND av.event_id = :event_id
            WHERE m.status = 'Active' ${memberId ? 'AND m.id = :member_id' : ''}
            ORDER BY m.full_name ASC
        `, { event_id: eventId, member_id: memberId || null });
    }

    const answerKey = (answer) => (answer === 'Available' ? 'available' : (answer === 'Unavailable' ? 'unavailable' : 'none'));

    /**
     * One member: name, the Available / Can't toggle that saves on the tap, and why they can't come.
     * The reason is text with Edit (1.25); opts.editReason opens its field, right after a tap on Can't.
     * opts.conflict shows why "Can't" was refused; opts.reason/opts.error keep a reason that failed.
     */
    function availabilityRow(eventId, m, opts) {
        const o = opts || {};
        const key = answerKey(m.answer);
        const name = niceName(m.full_name);
        const facts = [];
        if (m.assignment_id) facts.push(`<span class="sr-only">Assigned to </span>${esc(m.assigned_post)}`);
        /* The member can't change an answer that a leader set. */
        if (m.set_by === 'leader' && key !== 'none') facts.push('Set by leader');
        if (key === 'available' && m.reason) facts.push(esc(m.reason));
        const editing = key === 'unavailable' && !!(o.error || o.editReason);
        const reasonValue = o.reason !== undefined ? o.reason : (m.reason || '');
        const why = key === 'unavailable' && !editing
            ? `<span class="ops-av-line ops-av-why">${m.reason ? `<span>${esc(m.reason)}</span>` : ''}<button type="button" class="ops-av-edit" data-av-edit aria-controls="av-${m.id}-why" aria-expanded="false">${m.reason ? 'Edit' : 'Add reason'}<span class="sr-only">${m.reason ? ' reason' : ''} for ${esc(name)}</span></button></span>`
            : '';
        let replace = '';
        if (key === 'unavailable' && m.assignment_id && !o.conflict) {
            /* 1.13: said before the service day = the leader picks the next in line; on the day itself = the member finds a proxy. */
            const late = m.set_by === 'member' && App.Suggest && App.Suggest.afterDeadline(m.event_date, m.submitted_at);
            replace = `<div class="ops-av-replace">${late ? '<p>Backed out on the service day: they find their own replacement.</p>' : ''}
                <a class="button-secondary" href="#/assignments/index?event_id=${eventId}&amp;replace=${m.assignment_id}" data-ops-replace-link>${late ? 'Record replacement' : 'Choose replacement'}</a></div>`;
        }
        const fe = App.fieldErrors(o.error ? { [`av-${m.id}-reason`]: o.error } : {});
        const base = { inline: '1', event_id: eventId, member_id: m.id };
        return `<li id="av-${m.id}" class="ops-av-item" data-search="${esc([m.full_name, m.member_code].filter(Boolean).join(' '))}" data-answer="${key}">
            <div class="list-row ops-av-row">
                <span class="list-row-lead">${avatar(m)}</span>
                <span class="list-row-main"><span class="list-row-title">${esc(name)}</span>${facts.length ? `<span class="ops-av-line">${facts.join(' · ')}</span>` : ''}${why}</span>
                <form method="post" data-action="availability/update" class="ops-av-toggle">
                    ${hiddenFields(base)}
                    <div class="segmented" role="group" aria-label="Can ${esc(name)} serve?">
                        <button type="submit" name="status" value="Available" id="av-${m.id}-yes" class="segment" data-tone="ok" aria-pressed="${key === 'available'}">Available</button>
                        <button type="submit" name="status" value="Unavailable" id="av-${m.id}-no" class="segment" data-tone="danger" aria-pressed="${key === 'unavailable'}">Can't</button>
                    </div>
                </form>
            </div>
            ${o.conflict ? `<p class="ops-av-conflict">${icon('alert')}<span>Assigned to ${esc(m.assigned_post)}. <a href="#/assignments/index?event_id=${eventId}&amp;replace=${m.assignment_id}" data-ops-replace-link>Replace…</a></span></p>` : ''}
            ${key === 'unavailable' ? `
            <form method="post" data-action="availability/update" class="ops-av-reason" id="av-${m.id}-why" data-guard${o.error ? ' data-dirty' : ''}${editing ? '' : ' hidden'}>
                ${hiddenFields(Object.assign({}, base, { status: 'Unavailable' }))}
                <label class="sr-only" for="av-${m.id}-reason">Why ${esc(name)} can't serve</label>
                <input id="av-${m.id}-reason" type="text" name="reason" maxlength="${NOTE_LIMIT}" value="${esc(reasonValue)}" placeholder="Reason (optional)" autocomplete="off"${fe.attrs(`av-${m.id}-reason`)}>
                <button type="submit" id="av-${m.id}-save" class="button-secondary ops-small-button">Save</button>
                ${fe.error(`av-${m.id}-reason`)}
            </form>` : ''}
            ${replace}
        </li>`;
    }

    function notAnsweredCount(eventId) {
        return DB.value(`
            SELECT COUNT(*) FROM members m
            WHERE m.status = 'Active'
              AND NOT EXISTS (SELECT 1 FROM availability av WHERE av.event_id = :event_id AND av.member_id = m.id)
        `, { event_id: eventId }) || 0;
    }

    /** The latest earlier event (not cancelled) that has availability answers, for "Copy answers". */
    function previousAnsweredEvent(event) {
        return DB.one(`
            SELECT e.id, e.event_type, e.event_date, e.start_time
            FROM events e
            WHERE e.id <> :id AND e.status <> 'Cancelled'
              AND (e.event_date < :event_date OR (e.event_date = :event_date AND e.start_time < :start_time))
              AND EXISTS (SELECT 1 FROM availability av WHERE av.event_id = e.id)
            ORDER BY e.event_date DESC, e.start_time DESC, e.id DESC
            LIMIT 1
        `, { id: event.id, event_date: event.event_date, start_time: event.start_time });
    }

    /** Active members with no answer here but one at the earlier event. */
    function copyableAnswers(eventId, fromEventId) {
        return DB.all(`
            SELECT m.id, m.full_name, prev.status, prev.reason
            FROM members m
            INNER JOIN availability prev ON prev.member_id = m.id AND prev.event_id = :from_event_id
            WHERE m.status = 'Active'
              AND NOT EXISTS (SELECT 1 FROM availability av WHERE av.event_id = :event_id AND av.member_id = m.id)
            ORDER BY m.full_name ASC
        `, { event_id: eventId, from_event_id: fromEventId });
    }

    /** "Mark all Available" and "Copy from …" on top of the members who haven't answered. */
    function availabilityBulk(event) {
        const missing = notAnsweredCount(event.id);
        if (!missing) return '<div id="av-bulk" hidden></div>';
        const verb = missing === 1 ? "hasn't" : "haven't";
        const previous = previousAnsweredEvent(event);
        const copyable = previous ? copyableAnswers(event.id, previous.id).length : 0;
        const previousDate = previous ? shortDate(previous) : '';
        return `<div id="av-bulk" class="ops-bulk">
            <form method="post" data-action="availability/bulk" data-confirm="Mark the ${plural(missing, 'member')} who ${verb} answered as Available?" data-confirm-title="Mark as Available?" data-confirm-ok="Mark available">
                ${hiddenFields({ event_id: event.id, mode: 'available' })}
                <button type="submit" class="button-secondary button-block" data-busy-label="Saving…"><span class="button-label">Mark all Available</span></button>
            </form>
            ${copyable ? `
            <form method="post" data-action="availability/bulk" data-confirm="Copy the answers from ${esc(previous.event_type)}, ${esc(previousDate)} for the ${plural(copyable, 'member')} who ${copyable === 1 ? "hasn't" : "haven't"} answered here?" data-confirm-title="Copy answers?" data-confirm-ok="Copy answers">
                ${hiddenFields({ event_id: event.id, mode: 'copy', from_event_id: previous.id })}
                <button type="submit" class="button-secondary button-block" data-busy-label="Copying…"><span class="button-label">Copy from ${esc(previousDate.replace(/^[A-Za-z]+, /, ''))}</span></button>
            </form>` : ''}
        </div>`;
    }

    const AVAILABILITY_FILTERS = { available: 'available', unavailable: 'unavailable', not_submitted: 'none' };

    function availabilityBody(event, query) {
        const rows = availabilityRows(event.id);
        if (!rows.length) {
            return App.emptyState({ icon: 'user', title: 'No active members', text: 'Add members first, then collect their availability.', action: { label: 'Add member', href: 'members/create' } });
        }
        const counts = { all: rows.length, available: 0, unavailable: 0, none: 0 };
        rows.forEach((r) => { counts[answerKey(r.answer)]++; });
        const pressed = AVAILABILITY_FILTERS[field(query.filter)] || 'all';
        const chip = (value, label) => `<button type="button" class="chip ops-count-chip" data-filter-chip="answer=${value}" aria-pressed="${pressed === value}"><span class="ops-count-number" data-av-count="${value}">${counts[value]}</span> ${esc(label)}</button>`;
        /*
         * 1.25: grouped by answer, who still has to be asked first. A row stays where it is after a tap
         * (so nothing jumps under the thumb) and moves to its new group when the page is opened again.
         */
        const nice = new Map(rows.map((r) => [r.id, niceName(r.full_name)]));
        const group = (key, title, top) => {
            const people = rows.filter((r) => answerKey(r.answer) === key).sort((a, b) => nice.get(a.id).localeCompare(nice.get(b.id)));
            return people.length ? `<section class="card ops-av-group" data-filter-group aria-labelledby="av-group-${key}">
            <div class="ops-av-head"><h2 id="av-group-${key}">${esc(title)}</h2><span class="ops-post-full" data-av-count="${key}">${counts[key]}</span></div>
            ${top || ''}
            <ul class="ops-people">${people.map((r) => availabilityRow(event.id, r)).join('')}</ul>
        </section>` : '';
        };
        return `
    <div class="ops-filters">
        <div class="ops-count-chips" role="group" aria-label="Show" data-chip-group="#availability-list">
            ${chip('all', 'All')}${chip('none', 'No answer')}${chip('unavailable', "Can't")}${chip('available', 'Available')}
        </div>
        <div class="ops-search">
            <label class="sr-only" for="av-search">Search members</label>
            <input id="av-search" type="search" data-filter="#availability-list" placeholder="Search by name" autocomplete="off" enterkeyhint="search">
            <span class="sr-only" data-filter-count="#availability-list" data-noun="member">${plural(rows.length, 'member')}</span>
        </div>
    </div>
    <div class="ops-av-groups" id="availability-list">
        ${group('none', 'No answer yet', availabilityBulk(event))}
        ${group('unavailable', "Can't serve")}
        ${group('available', 'Available')}
        <div class="ops-filter-empty" data-filter-empty hidden>${App.emptyState({ icon: 'search', title: 'No matching members', text: 'Try another name, or choose All.' })}</div>
    </div>`;
    }

    route('availability/index', ({ query }) => eventPage({
        title: 'Availability',
        description: 'Tap Available or Can\'t for each member. Every tap is saved right away.',
        route: 'availability/index',
        step: 'availability',
        tab: 'availability',
        purpose: 'collect availability',
        query,
        noBanner: true, /* 1.25: each member's row says it; the other services are on the Dashboard. */
        actions: (event) => [eventDetailsAction(event)],
        body: (event) => availabilityBody(event, query),
    }));

    /**
     * availability/update.php: saves one member's answer. Returns {ok, message}
     * plus {conflict} when an assigned member can't be marked unavailable.
     * Without a reason field the reason is kept, except that switching back
     * to Available clears the reason they couldn't come.
     */
    function saveAvailability(post) {
        const eventId = toInt(post.event_id);
        const memberId = toInt(post.member_id);
        const status = field(post.status);
        const hasReason = typeof post.reason === 'string';
        const reason = field(post.reason);
        const fail = (message, extra) => Object.assign({ ok: false, message, eventId, memberId }, extra || {});

        if (!eventId || !memberId) return fail('Invalid event or member.');
        if (!['Available', 'Unavailable'].includes(status)) return fail('Invalid availability status.');
        if (charLength(reason) > NOTE_LIMIT) return fail(`Keep the reason to ${NOTE_LIMIT} characters or fewer.`, { field: 'reason' });
        if (!activeEvent(eventId)) return fail('Event not found or cancelled.');
        const member = DB.one("SELECT id, full_name FROM members WHERE id = :member_id AND status = 'Active' LIMIT 1", { member_id: memberId });
        if (!member) return fail('Member not found or inactive.');

        if (status === 'Unavailable') {
            const assigned = DB.one(`
                SELECT a.id, r.role_name FROM assignments a
                INNER JOIN event_roles er ON er.id = a.event_role_id
                INNER JOIN roles r ON r.id = er.role_id
                WHERE a.event_id = :event_id AND a.member_id = :member_id AND a.status IN ('Assigned', 'Served') LIMIT 1
            `, { event_id: eventId, member_id: memberId });
            if (assigned) {
                return fail(`${member.full_name} is assigned to ${assigned.role_name}. Replace them first, or leave them Available.`, { conflict: assigned.id });
            }
        }
        const existing = DB.one('SELECT status, reason FROM availability WHERE event_id = :event_id AND member_id = :member_id', { event_id: eventId, member_id: memberId });
        let finalReason;
        if (hasReason) finalReason = reason !== '' ? reason : null;
        else if (!existing) finalReason = null;
        else if (status === 'Available') finalReason = existing.status === 'Available' ? existing.reason : null;
        else finalReason = existing.reason;
        try {
            /* The unique event/member key makes this save atomic and duplicate-safe. */
            DB.run(`
                INSERT INTO availability (event_id, member_id, status, reason, set_by)
                VALUES (:event_id, :member_id, :status, :reason, 'leader')
                ON CONFLICT (event_id, member_id) DO UPDATE SET status = excluded.status, reason = excluded.reason, set_by = 'leader'
            `, { event_id: eventId, member_id: memberId, status, reason: finalReason });
        } catch (e) {
            console.error(e);
            return fail('Availability could not be saved. Please try again.');
        }
        return { ok: true, status, reason: finalReason, eventId, memberId, name: member.full_name };
    }

    /** The row, the bulk card and the next step, redrawn in place after a save. */
    function availabilityInline(result, post) {
        const eventId = result.eventId;
        const memberId = result.memberId;
        const replace = {};
        const event = eventId ? eventRow(eventId) : null;
        if (event && memberId) {
            const row = availabilityRows(eventId, memberId)[0] || null;
            if (!row) {
                replace['#av-' + memberId] = null;
            } else {
                const keepReason = !result.ok && result.field === 'reason';
                replace['#av-' + memberId] = availabilityRow(eventId, row, {
                    conflict: !!result.conflict,
                    reason: keepReason ? String(post.reason) : undefined,
                    error: keepReason ? result.message : '',
                    editReason: result.ok && post.reason === undefined && !row.reason,
                });
            }
            replace['#av-bulk'] = availabilityBulk(event);
            replace['#ops-next'] = nextStepHtml(eventId, 'availability');
        }
        const focus = result.ok ? null : (result.field === 'reason' ? `#av-${memberId}-reason` : `#av-${memberId}-yes`);
        return inline({
            ok: result.ok,
            message: result.ok ? 'Saved' : (result.field === 'reason' && result.name ? result.name + ': ' : '') + result.message,
            replace,
            focus,
        });
    }

    App.saveAvailability = saveAvailability;
    App.writeAttendance = writeAttendance;

    route('availability/update', ({ post }) => {
        if (!post) return redirect('availability/index');
        const result = saveAvailability(post);
        if (post.inline === '1') return availabilityInline(result, post);
        /* An older form: save, then reload the page with the message. */
        setFlash(result.ok ? 'success' : 'error', result.ok ? 'Availability updated for this member.' : result.message);
        return redirect(backTo('availability/index', result.eventId));
    }, { post: true });

    /** "Mark everyone not answered as Available" and "Copy answers from <last event>" (C3). */
    route('availability/bulk', ({ post }) => {
        if (!post) return redirect('availability/index');
        const eventId = toInt(post.event_id);
        const mode = field(post.mode);
        const back = backTo('availability/index', eventId);
        const event = activeEvent(eventId);
        if (!event) {
            setFlash('error', 'Event not found or cancelled.');
            return redirect(back);
        }
        if (mode === 'available') {
            App.undoPoint('Mark available');
            const count = DB.transaction(() => DB.run(`
                INSERT INTO availability (event_id, member_id, status, reason)
                SELECT :event_id, m.id, 'Available', NULL FROM members m
                WHERE m.status = 'Active'
                  AND NOT EXISTS (SELECT 1 FROM availability av WHERE av.event_id = :event_id AND av.member_id = m.id)
            `, { event_id: eventId }).changes);
            if (count) setFlash('success', `Marked ${plural(count, 'member')} as Available.`, { undo: true });
            else setFlash('success', 'Everyone has already answered. Nothing was changed.');
            return redirect(back);
        }
        if (mode === 'copy') {
            const from = eventRow(toInt(post.from_event_id));
            if (!from || from.status === 'Cancelled' || from.id === eventId) {
                setFlash('error', 'The earlier event was not found.');
                return redirect(back);
            }
            App.undoPoint('Copy answers');
            const skipped = [];
            let available = 0;
            let unavailable = 0;
            DB.transaction(() => {
                for (const answer of copyableAnswers(eventId, from.id)) {
                    if (answer.status === 'Unavailable') {
                        const assigned = DB.one(`
                            SELECT r.role_name FROM assignments a
                            INNER JOIN event_roles er ON er.id = a.event_role_id
                            INNER JOIN roles r ON r.id = er.role_id
                            WHERE a.event_id = :event_id AND a.member_id = :member_id AND a.status IN ('Assigned', 'Served') LIMIT 1
                        `, { event_id: eventId, member_id: answer.id });
                        if (assigned) {
                            skipped.push(`${answer.full_name} — assigned to ${assigned.role_name}`);
                            continue;
                        }
                    }
                    DB.run(`
                        INSERT INTO availability (event_id, member_id, status, reason)
                        VALUES (:event_id, :member_id, :status, :reason)
                        ON CONFLICT (event_id, member_id) DO NOTHING
                    `, { event_id: eventId, member_id: answer.id, status: answer.status, reason: answer.reason || null });
                    if (answer.status === 'Available') available++;
                    else unavailable++;
                }
            });
            const copied = available + unavailable;
            const when = shortDate(from);
            let message = copied
                ? `Copied ${plural(copied, 'answer')} from ${when} (${available} Available, ${unavailable} Can't).`
                : `No answers were copied from ${when}.`;
            if (skipped.length) message += ` ${skipped.length} skipped: ${skipped.join('; ')}.`;
            setFlash(copied ? 'success' : 'error', message, { undo: copied > 0 });
            return redirect(back);
        }
        setFlash('error', 'Unknown action.');
        return redirect(back);
    }, { post: true });

    /* ----------------------------------------------------- assignments */

    function assignmentPosts(eventId) {
        return DB.all(`
            SELECT er.id, er.required_count, er.pair_group, er.display_order, r.role_name, r.category,
                   (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = er.id AND a.status IN ('Assigned', 'Served')) AS filled_count
            FROM event_roles er INNER JOIN roles r ON r.id = er.role_id
            WHERE er.event_id = :event_id
            ORDER BY er.display_order ASC, er.id ASC
        `, { event_id: eventId });
    }

    /** Available active members who don't hold a post yet: the auto-fill pool. */
    function freeAvailableCount(eventId) {
        return DB.value(`
            SELECT COUNT(*) FROM members m
            INNER JOIN availability av ON av.member_id = m.id AND av.event_id = :event_id
            WHERE m.status = 'Active' AND av.status = 'Available'
              AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.event_id = :event_id AND a.member_id = m.id AND a.status IN ('Assigned', 'Served'))
        `, { event_id: eventId }) || 0;
    }

    function personBadges(person) {
        const badges = [];
        if (person.status === 'Served') badges.push(App.statusPill('Served'));
        else if (person.status !== 'Assigned') badges.push(App.statusPill(person.status));
        if (person.assignment_type === 'Replacement') badges.push(App.statusPill('Replacement'));
        else if (person.assignment_type === 'Manual') badges.push(App.pill('Manual', 'muted'));
        if (person.member_status && person.member_status !== 'Active') badges.push(App.statusPill('Inactive'));
        return badges.join('');
    }

    /**
     * 1.24: what the row says under the name, and whether a replacement is needed. words(memberId) gives
     * the person's own answer; it is null for a past service, where only the badges matter.
     */
    function personState(person, words) {
        const type = person.assignment_type === 'Manual' || person.assignment_type === 'Replacement' ? person.assignment_type : '';
        const badges = [];
        if (person.status !== 'Assigned') badges.push(App.statusPill(person.status));
        if (person.member_status && person.member_status !== 'Active') badges.push(App.statusPill('Inactive'));
        const w = words && person.status === 'Assigned' ? words(person.member_id) : null;
        const text = [w ? w.word : '', w ? w.reason : '', type].filter(Boolean).join(' · ');
        const line = w ? `<span class="lineup-mark">${icon(w.mark)}</span><span>${esc(text)}</span>` : (text ? `<span>${esc(text)}</span>` : '');
        return { tone: w ? w.tone : '', html: line + badges.join('') };
    }

    /**
     * The button under someone who can't serve or asked for a replacement today; '' for everyone else.
     * It opens the Replacements page when that lists them, else the Replace sheet.
     */
    function replaceButton(person, tone) {
        if (person.status !== 'Assigned') return '';
        const id = Number(person.id);
        const today = App.OnlineProxy ? App.OnlineProxy.pendingInfo() : null;
        const asked = today && today.list.find((r) => Number(r.id) === id);
        if (asked) return `<a class="button-secondary" href="#/proxies/index">${asked.status === 'named' ? 'Confirm replacement' : 'See replacement request'}</a>`;
        if (tone !== 'no') return '';
        const todo = App.OnlineReply ? App.OnlineReply.todo() : null;
        if (todo && todo.declined.concat(todo.idle).some((x) => Number(x.id) === id)) return '<a class="button-secondary" href="#/proxies/index">Choose replacement</a>';
        return `<button type="button" class="button-secondary" data-ops-replace="${id}">Choose replacement</button>`;
    }

    function personRow(person, words) {
        const name = niceName(person.full_name);
        const state = personState(person, words);
        const replace = replaceButton(person, state.tone);
        return `<li data-search="${esc(person.full_name)}">
            <div class="list-row ops-person"${state.tone ? ` data-tone="${state.tone}"` : ''}>
                <button type="button" class="ops-person-main" data-ops-person="${person.id}" aria-haspopup="dialog">
                    <span class="list-row-lead">${avatar(Object.assign({}, person, { id: person.member_id }))}</span>
                    <span class="list-row-main"><span class="list-row-title">${esc(name)}</span>${state.html ? `<span class="ops-person-state">${state.html}</span>` : ''}</span>
                </button>
                ${callAndMessage(person, name)}
            </div>
            ${replace ? `<div class="ops-person-replace">${replace}</div>` : ''}
        </li>`;
    }

    function postCard(post, people, words) {
        const open = Math.max(0, post.required_count - post.filled_count);
        return `<section class="card ops-post" id="post-${post.id}" aria-labelledby="post-${post.id}-title">
            <h2 class="ops-post-title" id="post-${post.id}-title"><span class="ops-post-name">${esc(post.role_name)}</span><span class="ops-post-sep" aria-hidden="true"> · </span>${open
                ? App.pill(`Needs ${open}`, 'warn') : `<span class="ops-post-full">${post.filled_count} of ${post.required_count}${post.filled_count > post.required_count ? ` · ${post.filled_count - post.required_count} extra` : ''}</span>`}</h2>
            ${post.pair_group ? `<p class="ops-post-meta">Pair group ${esc(post.pair_group)}</p>` : ''}
            ${people.length || open ? `<ul class="ops-people">
                ${people.map((x) => personRow(x, words)).join('')}
                ${open ? `<li><button type="button" class="ops-add" data-ops-add="${post.id}" aria-haspopup="dialog"><span class="ops-add-icon">${icon('plus')}</span><span class="list-row-main"><span class="list-row-title">Add someone<span class="sr-only"> to ${esc(post.role_name)}</span></span><span class="ops-person-state">${plural(open, 'open place')}</span></span></button></li>` : ''}
            </ul>` : ''}
        </section>`;
    }

    /** How full the event is: { required, filled, open }. */
    function placesOf(posts) {
        const sum = { required: 0, filled: 0, open: 0 };
        posts.forEach((p) => {
            sum.required += p.required_count;
            sum.filled += Math.min(p.filled_count, p.required_count);
            sum.open += Math.max(0, p.required_count - p.filled_count);
        });
        return sum;
    }

    /** The top of the board: how full it is, and Suggest while places are open (C5, B3). */
    function assignmentSummary(event, posts) {
        const { required, filled, open } = placesOf(posts);
        if (!open) {
            return `<div class="card ops-summary is-done"><p class="ops-summary-line">${icon('check')}<span>All ${plural(required, 'place')} are filled.</span></p></div>`;
        }
        const head = `<div class="ops-summary-head"><h2>${filled} of ${required} places filled</h2>${App.pill(`Needs ${open} more`, 'warn')}</div>
            <div class="ops-progress" aria-hidden="true">${'<i class="is-filled"></i>'.repeat(filled)}${'<i></i>'.repeat(open)}</div>`;
        if (!freeAvailableCount(event.id)) {
            return `<div class="card ops-summary">${head}
                <p class="ops-summary-help">No available member is free. Use “Add someone” on a post to pick someone who hasn't answered, or collect more availability.</p>
                <div class="ops-summary-actions"><a class="button-secondary button-block" href="#/availability/index?event_id=${event.id}">${icon('availability')}<span>Go to Availability</span></a></div>
            </div>`;
        }
        return `<div class="card ops-summary">${head}
            <button type="button" class="button button-block" data-ops-suggest="${event.id}" aria-haspopup="dialog">${icon('star')}<span class="button-label">Suggest who to assign</span></button>
            <p class="ops-summary-help">You check the names before they are assigned.</p>
        </div>`;
    }

    /** Auto-fill in the ⋮ menu (1.24), only while there is an open place and someone free for it. */
    function autoFillAction(event) {
        const { open } = placesOf(assignmentPosts(event.id));
        const pool = open ? freeAvailableCount(event.id) : 0;
        if (!pool) return [];
        const fill = Math.min(open, pool);
        const confirm = fill < open
            ? `Fill ${fill} of the ${plural(open, 'open spot')} with available members who have gone longest without serving? Only ${plural(pool, 'available member is', 'available members are')} free, so ${open - fill} will stay open.`
            : `Fill ${fill === 1 ? 'the open spot' : `all ${fill} open spots`} with available members who have gone longest without serving?`;
        return [{ label: 'Auto-fill open posts', icon: 'members', post: {
            action: 'assignments/auto_fill', fields: { event_id: event.id }, confirm: confirm + ' They are assigned right away. You can undo it.',
            confirmTitle: 'Auto-fill open posts?', confirmOk: 'Auto-fill', busyLabel: 'Filling posts…',
        } }];
    }

    function assignmentsBody(event) {
        const posts = assignmentPosts(event.id);
        if (!posts.length) {
            return App.emptyState({ icon: 'roles', title: 'No posts set up yet', text: 'Add the posts this event needs, then assign members to them.', action: { label: 'Set up posts', href: 'event_roles/index?event_id=' + event.id } });
        }
        const people = DB.all(`
            SELECT a.id, a.event_role_id, a.member_id, a.assignment_type, a.status,
                   m.full_name, m.member_code, m.phone, m.status AS member_status,
                   (SELECT p.updated_at FROM member_photos p WHERE p.member_id = m.id) AS photo_updated_at
            FROM assignments a
            INNER JOIN members m ON m.id = a.member_id
            WHERE a.event_id = :event_id AND a.status IN ('Assigned', 'Served', 'Did Not Serve')
            ORDER BY m.full_name ASC
        `, { event_id: event.id });
        const words = App.OnlineBoard && event.event_date >= DB.today() && event.status !== 'Completed' ? App.OnlineBoard.postWords(event.id) : null;
        return `
    ${assignmentSummary(event, posts)}
    <div class="ops-posts">
        ${posts.map((p) => postCard(p, people.filter((x) => x.event_role_id === p.id), words)).join('')}
    </div>`;
    }

    route('assignments/index', ({ query }) => eventPage({
        title: 'Assignments',
        description: 'Fill each post with available members. Tap a person to replace or remove them.',
        route: 'assignments/index',
        step: 'assign',
        tab: 'assign',
        purpose: 'assign members',
        query,
        noBanner: true, /* 1.24: each person's row says it; the other services are on the Dashboard. */
        actions: (event) => [
            ...autoFillAction(event),
            { label: 'Edit posts', href: 'event_roles/index?event_id=' + event.id, icon: 'edit' },
            { label: 'Schedule', href: 'schedule/index?event_id=' + event.id, icon: 'schedule' },
            eventDetailsAction(event),
        ],
        body: assignmentsBody,
    }));

    /* The sheets of the board: a person, Replace and Add. */

    function assignmentInfo(assignmentId) {
        return DB.one(`
            SELECT a.id, a.event_id, a.event_role_id, a.member_id, a.assignment_type, a.status,
                   m.full_name, m.member_code, m.phone, m.status AS member_status,
                   (SELECT p.updated_at FROM member_photos p WHERE p.member_id = m.id) AS photo_updated_at,
                   r.role_name
            FROM assignments a
            INNER JOIN members m ON m.id = a.member_id
            INNER JOIN event_roles er ON er.id = a.event_role_id
            INNER JOIN roles r ON r.id = er.role_id
            WHERE a.id = :id
        `, { id: assignmentId });
    }

    function openPersonSheet(assignmentId) {
        const a = assignmentInfo(assignmentId);
        if (!a) {
            App.toast('That assignment has changed. The page shows the latest.', { kind: 'info' });
            App.rerender();
            return;
        }
        const number = dialNumber(a.phone);
        const badges = personBadges(a);
        const actions = a.status === 'Assigned' ? `
            <button type="button" class="button button-block" data-ops-replace="${a.id}">${icon('swap')}<span>Replace…</span></button>
            <form method="post" data-action="assignments/remove" data-confirm="Remove ${esc(niceName(a.full_name))} from ${esc(a.role_name)}? You can undo this right after." data-confirm-title="Remove from post?" data-confirm-ok="Remove" data-confirm-danger>
                ${hiddenFields({ event_id: a.event_id, assignment_id: a.id })}
                <button type="submit" class="button-secondary button-danger button-block" data-busy-label="Removing…">${icon('trash')}<span class="button-label">Remove</span></button>
            </form>` : `<p class="ops-sheet-note">${a.status === 'Served'
            ? 'Marked as served on the Attendance page. Clear their attendance mark there to change this post.'
            : 'This assignment is closed and can no longer be changed.'}</p>`;
        const html = `
            <div class="ops-sheet-person">
                ${App.memberAvatar(Object.assign({}, a, { id: a.member_id }), 'small')}
                <div><p class="ops-sheet-name">${esc(a.role_name)}</p>${badges ? `<p class="ops-badges">${badges}</p>` : ''}</div>
            </div>
            ${a.member_status !== 'Active' ? `<p class="notice-warn ops-sheet-warn">${esc(a.full_name)} is marked inactive. Consider replacing them.</p>` : ''}
            ${number ? `<div class="ops-sheet-contact">
                <a class="button-secondary" href="tel:${esc(number)}">${icon('phone')}<span>Call</span></a>
                <a class="button-secondary" href="sms:${esc(number)}">${icon('sms')}<span>Text</span></a>
            </div>` : ''}
            <div class="ops-sheet-actions">${actions}
                <a class="button-ghost button-block" href="#/members/view?id=${a.member_id}">${icon('user')}<span>View profile</span></a>
            </div>`;
        App.openSheet({ title: niceName(a.full_name), html, id: 'ops-person-sheet', className: 'ops-sheet' });
    }

    /** The smart helper's top 3 for a post (1.9). Not-answered members only where picking them is allowed. */
    function suggestFor(eventId, eventRoleId, includeNotAnswered, leavingId) {
        if (!App.Suggest) return [];
        try {
            return App.Suggest.rank(eventId, eventRoleId, leavingId)
                .filter((m) => includeNotAnswered || m.answer === 'Available')
                .slice(0, 3);
        } catch (e) {
            console.warn('suggest', e);
            return [];
        }
    }

    /** 1.9: one suggestion per open spot; the leader unticks anyone, then assigns the rest. */
    function openSuggestSheet(eventId) {
        const plan = App.Suggest ? App.Suggest.plan(eventId) : [];
        const found = plan.filter((p) => p.member);
        if (!plan.length) {
            App.toast('All spots are filled.', { kind: 'info' });
            App.rerender();
            return;
        }
        const rows = plan.map((p, i) => {
            if (!p.member) {
                return `<li class="list-row ops-suggest-row is-empty"><span class="list-row-main"><span class="list-row-title">${esc(p.roleName)}</span>
                    <span class="list-row-meta">Nobody else can be suggested. Use “Add someone” to pick.</span></span></li>`;
            }
            const m = p.member;
            return `<li><label class="list-row ops-suggest-row" for="sg-${i}">
                <input type="checkbox" id="sg-${i}" name="picks[]" value="${p.eventRoleId}:${m.id}" checked>
                <span class="list-row-lead">${avatar(m)}</span>
                <span class="list-row-main"><span class="list-row-title">${esc(m.full_name)}</span>
                    <span class="list-row-meta"><strong>${esc(p.roleName)}</strong> · ${esc((m.good || m.reasons).join(' · '))}</span>${warnHtml(m)}</span>
            </label></li>`;
        }).join('');
        const html = `<p class="ops-sheet-intro">${found.length
            ? `Suggested for ${plural(plan.length, 'open spot')}. Untick anyone you don’t want, then assign.`
            : 'Nobody can be suggested: no one free has said they are available or left it unanswered.'}</p>
            <form method="post" data-action="assignments/apply_suggestions" class="ops-suggest-form">
                ${hiddenFields({ event_id: eventId })}
                <ul class="list ops-suggest-list">${rows}</ul>
                ${found.length ? `<button type="submit" class="button button-block" data-busy-label="Assigning…">${icon('check')}<span class="button-label">Assign ticked</span></button>` : ''}
                <p class="ops-pick-hint">Not answered yet? Assigning them also marks them Available. You can undo it.</p>
            </form>`;
        App.openSheet({ title: 'Suggested assignments', html, id: 'ops-suggest-sheet', className: 'ops-sheet' });
    }

    route('assignments/apply_suggestions', ({ post }) => {
        if (!post) return redirect('assignments/index');
        const eventId = toInt(post.event_id);
        const back = backTo('assignments/index', eventId);
        let raw = post.picks || [];
        if (!Array.isArray(raw)) raw = typeof raw === 'object' ? Object.values(raw) : [raw];
        const picks = raw.map((v) => /^(\d+):(\d+)$/.exec(String(v))).filter(Boolean).map((m) => ({ role: Number(m[1]), member: Number(m[2]) }));
        if (!eventId || !activeEvent(eventId)) {
            setFlash('error', 'Invalid event.');
            return redirect(back);
        }
        if (!picks.length) {
            setFlash('error', 'Nobody was ticked, so nobody was assigned.');
            return redirect(back);
        }
        App.undoPoint('Suggested assignments');
        const placed = [];
        const skipped = [];
        try {
            DB.transaction(() => {
                const seen = new Set();
                for (const p of picks) {
                    const role = DB.one(`SELECT er.id, er.required_count, r.role_name FROM event_roles er INNER JOIN roles r ON r.id = er.role_id
                        WHERE er.id = :id AND er.event_id = :event_id`, { id: p.role, event_id: eventId });
                    const member = DB.one("SELECT id, full_name FROM members WHERE id = :id AND status = 'Active'", { id: p.member });
                    if (!role || !member || seen.has(p.member)) continue;
                    const filled = DB.value(`SELECT COUNT(*) FROM assignments WHERE event_role_id = :id AND status IN ('Assigned', 'Served')`, { id: role.id });
                    if (filled >= role.required_count) { skipped.push(`${member.full_name} (${role.role_name} is full)`); continue; }
                    if (DB.one(`SELECT id FROM assignments WHERE event_id = :e AND member_id = :m AND status IN ('Assigned', 'Served') LIMIT 1`, { e: eventId, m: member.id })) {
                        skipped.push(`${member.full_name} (already assigned)`);
                        continue;
                    }
                    const answer = DB.value('SELECT status FROM availability WHERE event_id = :e AND member_id = :m', { e: eventId, m: member.id });
                    if (answer === 'Unavailable') { skipped.push(`${member.full_name} (can’t come)`); continue; }
                    if (!answer) DB.run("INSERT INTO availability (event_id, member_id, status) VALUES (:e, :m, 'Available')", { e: eventId, m: member.id });
                    DB.run(`INSERT INTO assignments (event_id, event_role_id, member_id, assignment_type, status)
                            VALUES (:e, :r, :m, 'Regular', 'Assigned')`, { e: eventId, r: role.id, m: member.id });
                    seen.add(member.id);
                    placed.push(`${member.full_name} (${role.role_name})`);
                }
            });
        } catch (e) {
            console.error(e);
            setFlash('error', 'The assignments could not be saved. Please try again.');
            return redirect(back);
        }
        let message = placed.length ? `Assigned ${placed.length}: ${nameList(placed, 5)}.` : 'Nobody was assigned.';
        if (skipped.length) message += ` Skipped: ${nameList(skipped, 3)}.`;
        setFlash(placed.length ? 'success' : 'error', message, { undo: placed.length > 0 });
        return redirect(back);
    }, { post: true });

    function openReplaceSheet(assignmentId) {
        const a = assignmentInfo(assignmentId);
        if (!a || a.status !== 'Assigned') {
            if (a) openPersonSheet(assignmentId);
            else App.toast('That assignment has changed. The page shows the latest.', { kind: 'info' });
            return;
        }
        const html = `<p class="ops-sheet-intro">Who takes ${esc(a.full_name)}'s place at ${esc(a.role_name)}?</p>`
            + pickerHtml({
                action: 'assignments/replace',
                fields: { event_id: a.event_id, assignment_id: a.id },
                memberField: 'new_member_id',
                groups: candidateGroups(a.event_id),
                /* 1.13: the next in line, asked first, as in the Director's rotation. */
                suggested: suggestFor(a.event_id, a.event_role_id, true, a.member_id),
                suggestTitle: 'Next in line',
                suggestHint: 'Ask them in this order. Tap the one who said yes. Someone who hasn’t answered is marked Available when you pick them.',
                topLabel: 'Ask first',
                markNotAnswered: true,
                empty: { title: 'No one else is available', text: 'Mark more members available, then try again.', action: { label: 'Go to Availability', href: 'availability/index?event_id=' + a.event_id } },
            });
        App.openSheet({ title: `Replace ${a.full_name}`, html, id: 'ops-replace-sheet', className: 'ops-sheet' });
    }

    function openAddSheet(eventRoleId) {
        const post = DB.one(`
            SELECT er.id, er.event_id, er.required_count, r.role_name,
                   (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = er.id AND a.status IN ('Assigned', 'Served')) AS filled_count
            FROM event_roles er INNER JOIN roles r ON r.id = er.role_id WHERE er.id = :id
        `, { id: eventRoleId });
        if (!post) {
            App.rerender();
            return;
        }
        const open = post.required_count - post.filled_count;
        if (open <= 0) {
            App.toast(`${post.role_name} is already full.`, { kind: 'info' });
            return;
        }
        const html = `<p class="ops-sheet-intro">${plural(open, 'spot')} open. Tap a name to add them.</p>`
            + pickerHtml({
                action: 'assignments/assign',
                fields: { event_id: post.event_id, event_role_id: post.id },
                memberField: 'member_id',
                groups: candidateGroups(post.event_id),
                suggested: suggestFor(post.event_id, post.id, true),
                markNotAnswered: true,
                empty: { title: 'Everyone is busy', text: 'Every active member already has a post at this event.' },
            });
        App.openSheet({ title: `Add to ${post.role_name}`, html, id: 'ops-add-sheet', className: 'ops-sheet' });
    }

    /* assignments/index?replace=<id> (the "Replace…" link on Availability) opens the sheet once. */
    const replaceHandled = new Set();

    function openReplaceFromLink() {
        const { query } = App.currentRoute();
        const id = toInt(query.replace || '');
        if (!id || replaceHandled.has(location.hash)) return;
        replaceHandled.add(location.hash);
        const a = assignmentInfo(id);
        if (!a || a.event_id !== toInt(query.event_id || '')) return;
        openReplaceSheet(id);
    }

    route('assignments/assign', ({ post }) => {
        if (!post) return redirect('assignments/index');
        const eventId = toInt(post.event_id);
        const eventRoleId = toInt(post.event_role_id);
        let raw = post.member_ids !== undefined ? post.member_ids : [post.member_id];
        if (!Array.isArray(raw)) raw = typeof raw === 'object' && raw !== null ? Object.values(raw) : [raw];
        const memberIds = Array.from(new Set(raw.map(toInt).filter((id) => id !== null && id > 0)));
        const markAvailable = post.mark_available === '1';
        const back = backTo('assignments/index', eventId);

        if (!eventId || !eventRoleId || !memberIds.length) {
            setFlash('error', 'Invalid assignment data.');
            return redirect(back);
        }
        App.undoPoint('Assign');
        const names = [];
        let marked = 0;
        let postName = '';
        try {
            DB.transaction(() => {
                const eventRole = DB.one(`SELECT er.id, er.event_id, er.required_count, r.role_name FROM event_roles er INNER JOIN roles r ON r.id = er.role_id
                    WHERE er.id = :event_role_id AND er.event_id = :event_id`, { event_role_id: eventRoleId, event_id: eventId });
                if (!eventRole) throw new UserError('Event role not found.');
                postName = eventRole.role_name;
                const current = DB.value(`SELECT COUNT(*) FROM assignments WHERE event_id = :event_id AND event_role_id = :event_role_id AND status IN ('Assigned', 'Served')`,
                    { event_id: eventId, event_role_id: eventRoleId });
                const openSlots = eventRole.required_count - current;
                if (openSlots <= 0) throw new UserError('This role is already fully assigned.');
                if (memberIds.length > openSlots) throw new UserError(`This role has only ${openSlots} open slot${openSlots === 1 ? '' : 's'}.`);

                for (const memberId of memberIds) {
                    const member = DB.one('SELECT id, full_name, status FROM members WHERE id = :member_id', { member_id: memberId });
                    if (!member) throw new UserError('One or more selected members could not be found.');
                    if (markAvailable && member.status === 'Active') {
                        /* Picked from "Haven't answered": they are available now, in the same save. */
                        const answer = DB.one('SELECT status FROM availability WHERE event_id = :event_id AND member_id = :member_id', { event_id: eventId, member_id: memberId });
                        if (answer && answer.status === 'Unavailable') throw new UserError(`${member.full_name} said they can't make it. Change their availability first.`);
                        if (!answer) {
                            DB.run("INSERT INTO availability (event_id, member_id, status) VALUES (:event_id, :member_id, 'Available')", { event_id: eventId, member_id: memberId });
                            marked++;
                        }
                    }
                    if (!DB.one(`SELECT m.id FROM members m INNER JOIN availability a ON a.member_id = m.id AND a.event_id = :event_id
                                 WHERE m.id = :member_id AND m.status = 'Active' AND a.status = 'Available' LIMIT 1`, { event_id: eventId, member_id: memberId })) {
                        throw new UserError(memberIds.length === 1 ? `${member.full_name} must be active and available for this event.` : 'Each selected member must be active and available for this event.');
                    }
                    if (DB.one(`SELECT id FROM assignments WHERE event_id = :event_id AND member_id = :member_id AND status IN ('Assigned', 'Served') LIMIT 1`, { event_id: eventId, member_id: memberId })) {
                        throw new UserError(memberIds.length === 1 ? `${member.full_name} is already assigned to this event.` : 'A selected member is already assigned to this event.');
                    }
                    names.push(member.full_name);
                }
                for (const memberId of memberIds) {
                    DB.run(`INSERT INTO assignments (event_id, event_role_id, member_id, assignment_type, status)
                            VALUES (:event_id, :event_role_id, :member_id, 'Manual', 'Assigned')`,
                    { event_id: eventId, event_role_id: eventRoleId, member_id: memberId });
                }
            });
        } catch (e) {
            if (!(e instanceof UserError)) console.error(e);
            setFlash('error', e instanceof UserError ? e.message : 'The assignment could not be saved. Please try again.');
            return redirect(back);
        }
        const message = names.length === 1
            ? `${names[0]} added to ${postName}.${marked ? ' They are now marked Available.' : ''}`
            : `${memberIds.length} members assigned successfully.`;
        setFlash('success', message, { undo: true });
        return redirect(back);
    });

    route('assignments/auto_fill', ({ post }) => {
        if (!post) return redirect('assignments/index');
        const eventId = toInt(post.event_id);
        if (!eventId) {
            setFlash('error', 'Invalid event.');
            return redirect('assignments/index');
        }
        const back = backTo('assignments/index', eventId);
        App.undoPoint('Auto-fill');
        try {
            DB.transaction(() => {
                const roles = DB.all(`SELECT er.id, er.required_count, r.role_name FROM event_roles er INNER JOIN roles r ON r.id = er.role_id
                    WHERE er.event_id = :event_id ORDER BY er.display_order ASC, er.id ASC`, { event_id: eventId });
                if (!roles.length) throw new UserError('This event has no posts configured yet.');

                /* Active, available members not already holding a post, longest without serving first. */
                const pool = DB.all(`
                    SELECT m.id, m.full_name
                    FROM members m
                    INNER JOIN availability a ON a.member_id = m.id AND a.event_id = :event_id
                    LEFT JOIN (
                        SELECT member_id, MAX(assigned_at) AS last_assigned_at
                        FROM assignments
                        WHERE status IN ('Assigned', 'Served', 'Replaced', 'Cancelled')
                        GROUP BY member_id
                    ) last_assign ON last_assign.member_id = m.id
                    WHERE m.status = 'Active' AND a.status = 'Available'
                      AND m.id NOT IN (SELECT member_id FROM assignments WHERE event_id = :event_id AND status IN ('Assigned', 'Served'))
                    ORDER BY (last_assign.last_assigned_at IS NULL) DESC, last_assign.last_assigned_at ASC, m.full_name ASC
                `, { event_id: eventId });

                let totalNeeded = 0;
                let poolIndex = 0;
                const placed = [];
                for (const role of roles) {
                    let needed = role.required_count - DB.value(`SELECT COUNT(*) FROM assignments WHERE event_id = :event_id AND event_role_id = :event_role_id AND status IN ('Assigned', 'Served')`,
                        { event_id: eventId, event_role_id: role.id });
                    if (needed <= 0) continue;
                    totalNeeded += needed;
                    while (needed > 0 && poolIndex < pool.length) {
                        DB.run(`INSERT INTO assignments (event_id, event_role_id, member_id, assignment_type, status)
                                VALUES (:event_id, :event_role_id, :member_id, 'Regular', 'Assigned')`,
                        { event_id: eventId, event_role_id: role.id, member_id: pool[poolIndex].id });
                        placed.push(`${pool[poolIndex].full_name} (${role.role_name})`);
                        poolIndex++;
                        needed--;
                    }
                }
                const filled = placed.length;
                const who = nameList(placed, 5);
                if (totalNeeded === 0) setFlash('success', 'All posts for this event are already filled.');
                else if (filled === 0) setFlash('error', 'No open posts could be filled — no eligible members are available. Mark more people available, then try again.');
                else if (filled < totalNeeded) setFlash('success', `Filled ${filled} of ${totalNeeded} open spots: ${who}. Not enough available members for the rest — mark more people available, then try again.`, { undo: true });
                else setFlash('success', `Filled ${filled === 1 ? 'the open spot' : `all ${filled} open spots`}: ${who}.`, { undo: true });
            });
        } catch (e) {
            if (!(e instanceof UserError)) console.error(e);
            setFlash('error', e instanceof UserError ? e.message : 'Auto-fill could not be completed. No changes were saved.');
        }
        return redirect(back);
    });

    route('assignments/remove', ({ post }) => {
        if (!post) return redirect('assignments/index');
        const eventId = toInt(post.event_id);
        const assignmentId = toInt(post.assignment_id);
        const back = backTo('assignments/index', eventId);
        if (!eventId || !assignmentId) {
            setFlash('error', 'Invalid assignment.');
            return redirect(back);
        }
        const assignment = DB.one(`
            SELECT a.id, a.status, m.full_name, r.role_name FROM assignments a
            INNER JOIN members m ON m.id = a.member_id
            INNER JOIN event_roles er ON er.id = a.event_role_id
            INNER JOIN roles r ON r.id = er.role_id
            WHERE a.id = :assignment_id AND a.event_id = :event_id
        `, { assignment_id: assignmentId, event_id: eventId });
        if (!assignment) {
            setFlash('error', 'Assignment not found.');
        } else if (assignment.status !== 'Assigned') {
            setFlash('error', 'Only a currently Assigned member can be removed.');
        } else {
            App.undoPoint('Remove');
            /* Keep assignment history while removing it from active scheduling. */
            DB.run("UPDATE assignments SET status = 'Cancelled' WHERE id = :assignment_id AND event_id = :event_id", { assignment_id: assignmentId, event_id: eventId });
            setFlash('success', `${assignment.full_name} removed from ${assignment.role_name}.`, { undo: true });
        }
        return redirect(back);
    });

    /** Someone takes over an Assigned post; the result is the flash message, with Undo. → true when it was saved. */
    function replaceAssignment({ eventId, assignmentId, memberId: newMemberId, markAvailable, offered }) {
        let ok = false;
        App.undoPoint('Replace');
        try {
            DB.transaction(() => {
                const old = DB.one(`
                    SELECT a.id, a.event_id, a.event_role_id, a.member_id, a.status, m.full_name, r.role_name
                    FROM assignments a
                    INNER JOIN members m ON m.id = a.member_id
                    INNER JOIN event_roles er ON er.id = a.event_role_id
                    INNER JOIN roles r ON r.id = er.role_id
                    WHERE a.id = :assignment_id AND a.event_id = :event_id
                `, { assignment_id: assignmentId, event_id: eventId });
                if (!old) throw new UserError('Assignment not found.');
                if (old.status !== 'Assigned') throw new UserError('Only a currently Assigned member can be replaced.');
                const member = DB.one('SELECT id, full_name FROM members WHERE id = :member_id', { member_id: newMemberId });
                if (!member) throw new UserError('Replacement member not found.');
                /* 1.13: picking someone who hasn't answered (the leader asked them) marks them Available. */
                if (offered) {
                    /* 1.21: they offered in the app, which this phone's list may not show yet. */
                    DB.run(`INSERT INTO availability (event_id, member_id, status, set_by) VALUES (:event_id, :member_id, 'Available', 'member')
                        ON CONFLICT (event_id, member_id) DO UPDATE SET status = 'Available', reason = NULL WHERE set_by IS NOT 'leader'`, { event_id: eventId, member_id: newMemberId });
                }
                if (markAvailable && !DB.one('SELECT id FROM availability WHERE event_id = :event_id AND member_id = :member_id', { event_id: eventId, member_id: newMemberId })) {
                    DB.run("INSERT INTO availability (event_id, member_id, status) VALUES (:event_id, :member_id, 'Available')", { event_id: eventId, member_id: newMemberId });
                }
                if (!DB.one(`SELECT m.id FROM members m INNER JOIN availability a ON a.member_id = m.id AND a.event_id = :event_id
                             WHERE m.id = :member_id AND m.status = 'Active' AND a.status = 'Available' LIMIT 1`, { event_id: eventId, member_id: newMemberId })) {
                    throw new UserError('The replacement member is not active or has not marked themselves available.');
                }
                if (DB.one(`SELECT id FROM assignments WHERE event_id = :event_id AND member_id = :member_id AND status IN ('Assigned', 'Served') LIMIT 1`, { event_id: eventId, member_id: newMemberId })) {
                    throw new UserError('That member is already assigned to this event.');
                }
                DB.run("UPDATE assignments SET status = 'Replaced' WHERE id = :id", { id: old.id });
                DB.run(`INSERT INTO assignments (event_id, event_role_id, member_id, assignment_type, status, replaces_assignment_id)
                        VALUES (:event_id, :event_role_id, :member_id, 'Replacement', 'Assigned', :replaces_assignment_id)`,
                { event_id: eventId, event_role_id: old.event_role_id, member_id: newMemberId, replaces_assignment_id: old.id });
                setFlash('success', `${member.full_name} replaces ${old.full_name} at ${old.role_name}.`, { undo: true });
            });
            ok = true;
        } catch (e) {
            if (!(e instanceof UserError)) console.error(e);
            setFlash('error', e instanceof UserError ? e.message : 'The replacement could not be saved. Please try again.');
        }
        return ok;
    }
    App.replaceAssignment = replaceAssignment;

    route('assignments/replace', ({ post }) => {
        if (!post) return redirect('assignments/index');
        const eventId = toInt(post.event_id);
        const assignmentId = toInt(post.assignment_id);
        const newMemberId = toInt(post.new_member_id);
        const back = backTo('assignments/index', eventId);
        if (!eventId || !assignmentId || !newMemberId) {
            setFlash('error', 'Invalid replacement request.');
            return redirect(back);
        }
        replaceAssignment({ eventId, assignmentId, memberId: newMemberId, markAvailable: post.mark_available === '1' });
        return redirect(back);
    });

    /* ------------------------------------------------------ attendance */

    /** Members with an active assignment at the event, whatever their member status (A3). */
    function attendanceRows(eventId, memberId) {
        return DB.all(`
            SELECT a.id AS assignment_id, a.assignment_type, a.status AS assignment_status,
                   m.id, m.full_name, m.member_code, m.phone, m.status AS member_status, ${PHOTO},
                   r.role_name, r.category, er.display_order,
                   t.status AS attendance_status, t.arrival_time, t.notes, er.id AS event_role_id
            FROM assignments a
            INNER JOIN members m ON m.id = a.member_id
            INNER JOIN event_roles er ON er.id = a.event_role_id
            INNER JOIN roles r ON r.id = er.role_id
            LEFT JOIN attendance t ON t.event_id = a.event_id AND t.member_id = m.id
            WHERE a.event_id = :event_id AND a.status IN ('Assigned', 'Served') ${memberId ? 'AND m.id = :member_id' : ''}
            ORDER BY er.display_order ASC, r.role_name ASC, m.full_name ASC
        `, { event_id: eventId, member_id: memberId || null });
    }

    /** Checks one row as typed; returns {field: message} for what is wrong. */
    function attendanceErrors(status, arrival, notes) {
        const errors = {};
        if (status !== '' && !ATTENDANCE_STATUSES.includes(status)) errors.status = 'Choose Present, Late, Absent or Excused.';
        const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(arrival);
        if (arrival !== '' && (!m || +m[1] > 23 || +m[2] > 59 || (m[3] !== undefined && +m[3] > 59))) errors.arrival_time = 'Enter the arrival time as hours and minutes.';
        const length = charLength(notes);
        if (length > NOTE_LIMIT) errors.notes = `Keep the note to ${NOTE_LIMIT} characters (it has ${length}).`;
        return errors;
    }

    /** Takes back what a Present or Late mark did: assignment back to Assigned, its service record gone. */
    function revertService(eventId, memberId) {
        DB.run("UPDATE assignments SET status = 'Assigned' WHERE event_id = :event_id AND member_id = :member_id AND status = 'Served'", { event_id: eventId, member_id: memberId });
        DB.run('DELETE FROM service_records WHERE event_id = :event_id AND member_id = :member_id AND assignment_id IS NOT NULL', { event_id: eventId, member_id: memberId });
    }

    /**
     * Saves one attendance mark, keeping the assignment status and service
     * history in sync: Present or Late means the member served.
     */
    function writeAttendance(eventId, memberId, status, arrivalTime, notes) {
        /* Arrival time is only meaningful for Present or Late. */
        const arrival = status === 'Absent' || status === 'Excused' ? '' : arrivalTime;
        const values = { status, arrival_time: arrival !== '' ? toSqlTime(arrival) : null, notes: notes !== '' ? notes : null };
        const existing = DB.one('SELECT id FROM attendance WHERE event_id = :event_id AND member_id = :member_id LIMIT 1', { event_id: eventId, member_id: memberId });
        if (existing) {
            DB.run('UPDATE attendance SET status = :status, arrival_time = :arrival_time, notes = :notes WHERE id = :id', Object.assign({ id: existing.id }, values));
        } else {
            DB.run(`INSERT INTO attendance (event_id, member_id, status, arrival_time, notes)
                    VALUES (:event_id, :member_id, :status, :arrival_time, :notes)`, Object.assign({ event_id: eventId, member_id: memberId }, values));
        }
        if (status === 'Present' || status === 'Late') {
            const assignment = DB.one(`
                SELECT a.id AS assignment_id, a.assignment_type, r.category
                FROM assignments a
                INNER JOIN event_roles er ON er.id = a.event_role_id
                INNER JOIN roles r ON r.id = er.role_id
                WHERE a.event_id = :event_id AND a.member_id = :member_id AND a.status = 'Assigned'
                LIMIT 1
            `, { event_id: eventId, member_id: memberId });
            if (assignment) {
                DB.run("UPDATE assignments SET status = 'Served' WHERE id = :id", { id: assignment.assignment_id });
                if (!DB.one('SELECT id FROM service_records WHERE assignment_id = :assignment_id LIMIT 1', { assignment_id: assignment.assignment_id })) {
                    const serviceType = assignment.category === 'Prayer' ? 'Opening Prayer'
                        : (assignment.assignment_type === 'Replacement' ? 'Replacement' : 'Regular Ushering');
                    DB.run(`INSERT INTO service_records (event_id, member_id, service_type, assignment_id)
                            VALUES (:event_id, :member_id, :service_type, :assignment_id)`,
                    { event_id: eventId, member_id: memberId, service_type: serviceType, assignment_id: assignment.assignment_id });
                }
            }
        } else {
            revertService(eventId, memberId);
        }
    }

    /** "Clear": the mark is gone and so is everything the mark did. */
    function clearAttendance(eventId, memberId) {
        DB.run('DELETE FROM attendance WHERE event_id = :event_id AND member_id = :member_id', { event_id: eventId, member_id: memberId });
        revertService(eventId, memberId);
    }

    /**
     * One usher: name, Call and ⋮, and the four marks that save on the tap.
     * The arrival time and note show as text with Edit; the rest is behind ⋮
     * (1.27). state: {values, errors, noteOpen} keeps what was typed when a
     * save is refused.
     */
    function attendanceCard(eventId, m, state) {
        const s = state || {};
        const v = s.values || {};
        const errors = s.errors || {};
        const current = m.attendance_status || '';
        const arrival = v.arrival_time !== undefined ? v.arrival_time : (m.arrival_time ? m.arrival_time.slice(0, 5) : '');
        const notes = v.notes !== undefined ? v.notes : (m.notes || '');
        const timeName = `att-${m.id}-time`;
        const noteName = `att-${m.id}-note`;
        const fe = App.fieldErrors({ [timeName]: errors.arrival_time, [noteName]: errors.notes });
        /* The arrival time shows for Late (filled in on the tap), or for Present when one was entered. */
        const timed = current === 'Late' || (current === 'Present' && arrival !== '') || !!errors.arrival_time;
        const showNote = notes !== '' || !!errors.notes || !!s.noteOpen;
        const open = !!(s.dirty || s.noteOpen || Object.keys(errors).length);
        const name = niceName(m.full_name);
        const number = dialNumber(m.phone);
        const said = [timed && arrival ? `Arrived ${App.formatDate(arrival, 'time')}` : '', notes].filter(Boolean).join(' · ');
        const meta = [];
        if (m.assignment_type === 'Replacement') meta.push(App.statusPill('Replacement'));
        if (m.member_status !== 'Active') meta.push(App.statusPill('Inactive'));
        const chips = ATTENDANCE_STATUSES.map((st) => `<button type="submit" name="status" value="${st}" id="att-${m.id}-${st.toLowerCase()}" class="segment ops-att-chip" data-tone="${ATTENDANCE_TONES[st]}" aria-pressed="${current === st}">${st}</button>`).join('');
        return `<li class="ops-att-card" id="att-${m.id}" data-search="${esc([m.full_name, name, m.role_name].join(' '))}" data-att="${current ? current.toLowerCase() : 'none'}">
            <form method="post" data-action="attendance/mark" class="ops-att-form" data-guard${s.dirty ? ' data-dirty' : ''} novalidate>
                ${hiddenFields({ event_id: eventId, member_id: m.id, current })}
                <div class="ops-att-head">
                    ${avatar(m)}
                    <div class="ops-att-who">
                        <p class="ops-att-name">${esc(name)}</p>
                        ${meta.length ? `<p class="ops-att-meta">${meta.join('')}</p>` : ''}
                        ${said && !open ? `<p class="ops-att-line"><span>${esc(said)}</span><button type="button" class="ops-av-edit" data-att-edit="${m.id}" aria-controls="att-${m.id}-details" aria-expanded="false">Edit<span class="sr-only"> arrival time or note for ${esc(name)}</span></button></p>` : ''}
                    </div>
                    <span class="ops-contact">${number ? `<a class="button-icon button-ghost" href="tel:${esc(number)}" aria-label="Call ${esc(name)}">${icon('phone')}</a>` : ''}<button type="button" class="button-icon button-ghost" id="att-${m.id}-more" data-att-more="${m.id}" data-event-id="${eventId}" aria-haspopup="dialog" aria-label="More for ${esc(name)}">${icon('more')}</button></span>
                </div>
                <div class="segmented segmented-block ops-att-chips" role="group" aria-label="Attendance for ${esc(name)}">${chips}</div>
                ${errors.status ? `<p class="field-error">${esc(errors.status)}</p>` : ''}
                <div class="ops-att-details" id="att-${m.id}-details"${open ? '' : ' hidden'}>
                    <div class="ops-att-field ops-att-time"${timed ? '' : ' hidden'}>
                        <label for="${timeName}">Arrived at</label>
                        <input type="time" id="${timeName}" name="arrival_time" value="${esc(arrival)}"${fe.attrs(timeName)}>
                        ${fe.error(timeName)}
                    </div>
                    <div class="ops-att-field ops-att-note"${showNote ? '' : ' hidden'}>
                        <label for="${noteName}">Note</label>
                        <input type="text" id="${noteName}" name="notes" maxlength="${NOTE_LIMIT}" value="${esc(notes)}" placeholder="Optional" autocomplete="off"${fe.attrs(noteName)}>
                        ${fe.error(noteName)}
                    </div>
                    <button type="submit" name="save_details" value="1" id="att-${m.id}-save" class="button-secondary ops-small-button ops-att-save">Save</button>
                </div>
                ${current ? `<button type="submit" name="clear" value="1" id="att-${m.id}-clear" hidden>Clear</button>` : ''}
            </form>
        </li>`;
    }

    /** ⋮ on an usher: Message, Text, note, Someone else served…, Clear. */
    function openAttendanceSheet(eventId, memberId) {
        const m = attendanceRows(eventId, memberId)[0];
        if (!m) {
            App.toast('That post has changed. The page shows the latest.', { kind: 'info' });
            App.rerender();
            return;
        }
        const number = dialNumber(m.phone);
        const item = (attrs, iconName, label, danger) => `<button type="button" class="overflow-item${danger ? ' is-danger' : ''}" ${attrs}>${icon(iconName)}<span class="action-label">${label}</span></button>`;
        const html = `<div class="overflow-list">
            <a class="overflow-item" href="#/chats/view?with=m${m.id}">${icon('message')}<span class="action-label">Message in the app</span></a>
            ${number ? `<a class="overflow-item" href="sms:${esc(number)}">${icon('sms')}<span class="action-label">Text</span></a>` : ''}
            ${item(`data-att-note="${m.id}"`, 'note', m.notes ? 'Edit note' : 'Add note')}
            ${m.assignment_status === 'Assigned' ? item(`data-att-sub="${m.assignment_id}" aria-haspopup="dialog"`, 'swap', 'Someone else served…') : ''}
            ${m.attendance_status ? item(`data-att-clear="${m.id}"`, 'x', `Clear the ${esc(m.attendance_status)} mark`, true) : ''}
        </div>
        ${m.attendance_status === 'Late' && m.assignment_status === 'Served' ? `<p class="ops-att-hint">${icon('info')}<span>Late but still did the task: the credit stays with them. If a back-up already finished it before they came, clear this mark, then use “Someone else served…”, so the back-up gets the credit.</span></p>` : ''}`;
        App.openSheet({ title: niceName(m.full_name), html, id: 'ops-att-sheet', className: 'ops-sheet' });
    }

    /** Shows the arrival time and note fields of a card; withNote: also an empty note, with the cursor in it. */
    function openAttendanceDetails(memberId, withNote) {
        const card = document.getElementById('att-' + memberId);
        if (!card) return;
        card.querySelector('.ops-att-details').hidden = false;
        const line = card.querySelector('.ops-att-line');
        if (line) line.hidden = true;
        const note = card.querySelector('.ops-att-note');
        const time = card.querySelector('.ops-att-time');
        if (withNote) note.hidden = false;
        const input = (withNote || time.hidden ? note : time).querySelector('input');
        input.focus();
    }

    /** "5 of 8 recorded" with the count per mark, and "Mark the rest Present". */
    function attendanceSummary(eventId, rows) {
        const counts = { Present: 0, Late: 0, Absent: 0, Excused: 0 };
        let missing = 0;
        rows.forEach((r) => {
            if (r.attendance_status && counts[r.attendance_status] !== undefined) counts[r.attendance_status]++;
            else missing++;
        });
        const total = rows.length;
        const line = ATTENDANCE_STATUSES.filter((st) => counts[st]).map((st) => `${counts[st]} ${st}`).join(' · ');
        const bar = ATTENDANCE_STATUSES.map((st) => `<i data-tone="${ATTENDANCE_TONES[st]}"></i>`.repeat(counts[st])).join('') + '<i></i>'.repeat(missing);
        return `<div id="att-summary" class="card ops-summary${missing ? '' : ' is-done'}">
            <div class="ops-summary-head"><h2>${total - missing} of ${total} recorded</h2>${line ? `<span class="ops-att-counts">${line}</span>` : ''}</div>
            <div class="ops-progress" aria-hidden="true">${bar}</div>
            ${missing ? `
            <form method="post" data-action="attendance/mark_all" data-confirm="Mark the ${plural(missing, 'usher')} with no mark yet as Present?" data-confirm-title="Mark as Present?" data-confirm-ok="Mark present">
                ${hiddenFields({ event_id: eventId })}
                <button type="submit" class="button button-block" data-busy-label="Saving…">${icon('check')}<span class="button-label">Mark ${missing === total ? 'everyone' : 'the rest'} Present</span></button>
            </form>` : ''}
        </div>`;
    }

    /** People with a mark but no active post any more (replaced or removed after the mark). */
    function otherAttendance(eventId) {
        const rows = DB.all(`
            SELECT m.id, m.full_name, ${PHOTO}, t.status, t.arrival_time
            FROM attendance t
            INNER JOIN members m ON m.id = t.member_id
            WHERE t.event_id = :event_id
              AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.event_id = :event_id AND a.member_id = m.id AND a.status IN ('Assigned', 'Served'))
            ORDER BY m.full_name ASC
        `, { event_id: eventId });
        if (!rows.length) return '';
        return `<details class="ops-others">
            <summary>Also recorded (${rows.length}) · not on a post now</summary>
            <ul class="list">${rows.map((r) => `<li><div class="list-row">
                <span class="list-row-lead">${avatar(r)}</span>
                <span class="list-row-main"><span class="list-row-title">${esc(niceName(r.full_name))}</span>${r.arrival_time ? `<span class="list-row-meta">Arrived ${esc(App.formatDate(r.arrival_time, 'time'))}</span>` : ''}</span>
                <span class="list-row-trail">${App.statusPill(r.status)}</span>
            </div></li>`).join('')}</ul>
        </details>`;
    }

    function attendanceBody(event) {
        const rows = attendanceRows(event.id);
        if (!rows.length) {
            return App.emptyState({ icon: 'user', title: 'No one is assigned yet', text: 'Assign members to posts first, then record attendance here.', action: { label: 'Assign members', href: 'assignments/index?event_id=' + event.id } });
        }
        const search = rows.length > 8 ? `<div class="ops-search">
            <label class="sr-only" for="att-search">Search ushers</label>
            <input id="att-search" type="search" data-filter="#attendance-list" placeholder="Search by name or post" autocomplete="off" enterkeyhint="search">
        </div>` : '';
        /* One card per post, in the order of the posts. */
        const posts = new Map();
        rows.forEach((r) => {
            if (!posts.has(r.event_role_id)) posts.set(r.event_role_id, { name: r.role_name, rows: [] });
            posts.get(r.event_role_id).rows.push(r);
        });
        return `
    ${attendanceSummary(event.id, rows)}
    ${search}
    <div class="ops-att-list" id="attendance-list">
        ${Array.from(posts, ([id, p]) => `<section class="card ops-att-post" data-filter-group aria-labelledby="att-post-${id}">
            <h2 id="att-post-${id}">${esc(p.name)}</h2>
            <ul>${p.rows.map((r) => attendanceCard(event.id, r)).join('')}</ul>
        </section>`).join('')}
        <div class="ops-filter-empty" data-filter-empty hidden>
            <div class="empty-state"><span class="empty-state-icon">${icon('search')}</span><p class="empty-state-title">No one matches “<span data-filter-query></span>”</p><p class="empty-state-text">Try another name or post.</p></div>
        </div>
    </div>
    ${otherAttendance(event.id)}`;
    }

    route('attendance/index', ({ query }) => eventPage({
        title: 'Attendance',
        description: 'Tap Present, Late, Absent or Excused for each assigned usher. Every tap is saved right away.',
        route: 'attendance/index',
        step: 'attendance',
        tab: 'attendance',
        noBanner: true, /* 1.27: the other services are on the Dashboard and Replacements. */
        purpose: 'record attendance',
        query,
        actions: (event) => [eventDetailsAction(event)],
        body: attendanceBody,
    }));

    /** The card, the summary and the next step after a per-tap save. */
    function attendanceReplacements(eventId, memberId, card) {
        const replace = {};
        replace['#att-' + memberId] = card;
        replace['#att-summary'] = attendanceSummary(eventId, attendanceRows(eventId));
        replace['#ops-next'] = nextStepHtml(eventId, 'attendance');
        return replace;
    }

    /** One card, saved on a tap (C4, B2): a mark, Save (time and note) or Clear. */
    route('attendance/mark', ({ post }) => {
        if (!post) return redirect('attendance/index');
        const eventId = toInt(post.event_id);
        const memberId = toInt(post.member_id);
        if (!eventId || !memberId || !activeEvent(eventId)) {
            return inline({ ok: false, message: 'Event not found or cancelled.' });
        }
        const row = attendanceRows(eventId, memberId)[0];
        if (!row) {
            return inline({ ok: false, message: 'This member no longer has a post at this event. The list was updated.', replace: attendanceReplacements(eventId, memberId, null) });
        }
        const name = row.full_name;
        const arrivalTyped = field(post.arrival_time);
        const notes = field(post.notes);
        const typed = { arrival_time: typeof post.arrival_time === 'string' ? post.arrival_time : undefined, notes: typeof post.notes === 'string' ? post.notes : undefined };

        if (post.clear === '1') {
            if (!row.attendance_status) {
                return inline({ ok: true, message: `${name} has no mark to clear.`, replace: attendanceReplacements(eventId, memberId, attendanceCard(eventId, row)) });
            }
            App.undoPoint('Clear');
            DB.transaction(() => clearAttendance(eventId, memberId));
            const fresh = attendanceRows(eventId, memberId)[0];
            return inline({ ok: true, message: `Cleared ${name}'s mark.`, replace: attendanceReplacements(eventId, memberId, attendanceCard(eventId, fresh)), focus: `#att-${memberId}-present` });
        }

        const status = typeof post.status === 'string' ? field(post.status) : field(post.current);
        const errors = attendanceErrors(status, arrivalTyped, notes);
        if (status === '') errors.status = 'Choose Present, Late, Absent or Excused first, then save.';
        const keys = Object.keys(errors);
        if (keys.length) {
            const first = errors.notes || errors.arrival_time || errors.status;
            return inline({
                ok: false,
                message: `${name}: ${first}`,
                replace: attendanceReplacements(eventId, memberId, attendanceCard(eventId, row, { values: typed, errors, noteOpen: typed.notes !== undefined && notes !== '', dirty: true })),
                focus: errors.notes ? `#att-${memberId}-note` : (errors.arrival_time ? `#att-${memberId}-time` : `#att-${memberId}-present`),
            });
        }
        /* Late fills in the time it is now, unless a time was already entered. */
        const arrival = status === 'Late' && arrivalTyped === '' ? nowTime() : arrivalTyped;
        try {
            DB.transaction(() => writeAttendance(eventId, memberId, status, arrival, notes));
        } catch (e) {
            console.error(e);
            return inline({
                ok: false,
                message: `${name}: the mark could not be saved. Please try again.`,
                replace: attendanceReplacements(eventId, memberId, attendanceCard(eventId, row, { values: typed, dirty: true })),
            });
        }
        const fresh = attendanceRows(eventId, memberId)[0];
        const saved = { ok: true, message: 'Saved', replace: attendanceReplacements(eventId, memberId, attendanceCard(eventId, fresh)) };
        if (post.save_details === '1') saved.focus = `#att-${memberId}-more`; /* Save itself folds away. */
        return inline(saved);
    }, { post: true });

    /** "Mark the rest Present". */
    route('attendance/mark_all', ({ post }) => {
        if (!post) return redirect('attendance/index');
        const eventId = toInt(post.event_id);
        const back = backTo('attendance/index', eventId);
        if (!eventId || !activeEvent(eventId)) {
            setFlash('error', 'Event not found or cancelled.');
            return redirect(back);
        }
        const rows = attendanceRows(eventId).filter((r) => !r.attendance_status);
        if (!rows.length) {
            setFlash('success', 'Everyone already has a mark. Nothing was changed.');
            return redirect(back);
        }
        App.undoPoint('Mark present');
        try {
            DB.transaction(() => rows.forEach((r) => writeAttendance(eventId, r.id, 'Present', '', '')));
        } catch (e) {
            console.error(e);
            setFlash('error', 'Attendance could not be saved. Nothing was changed.');
            return redirect(back);
        }
        setFlash('success', `Saved ${rows.length}: ${nameList(rows.map((r) => r.full_name), 5)} marked Present.`, { undo: true });
        return redirect(back);
    }, { post: true });

    /**
     * "Someone else served…": in one save the original assignment becomes
     * Replaced, the substitute gets a Replacement assignment on the same post,
     * is marked Available and Present, with the same service record a normal
     * Present creates.
     */
    route('attendance/substitute', ({ post }) => {
        if (!post) return redirect('attendance/index');
        const eventId = toInt(post.event_id);
        const assignmentId = toInt(post.assignment_id);
        const memberId = toInt(post.member_id);
        const back = backTo('attendance/index', eventId);
        if (!eventId || !assignmentId || !memberId || !activeEvent(eventId)) {
            setFlash('error', 'Event or member not found.');
            return redirect(back);
        }
        App.undoPoint('Someone else served');
        try {
            DB.transaction(() => {
                const old = DB.one(`
                    SELECT a.id, a.event_role_id, a.member_id, a.status, m.full_name, r.role_name
                    FROM assignments a
                    INNER JOIN members m ON m.id = a.member_id
                    INNER JOIN event_roles er ON er.id = a.event_role_id
                    INNER JOIN roles r ON r.id = er.role_id
                    WHERE a.id = :assignment_id AND a.event_id = :event_id
                `, { assignment_id: assignmentId, event_id: eventId });
                if (!old) throw new UserError('Assignment not found.');
                if (old.status === 'Served') throw new UserError(`${old.full_name} is marked as having served. Clear that mark first.`);
                if (old.status !== 'Assigned') throw new UserError('This assignment was already changed. The page shows the latest.');
                const sub = DB.one('SELECT id, full_name, status FROM members WHERE id = :id', { id: memberId });
                if (!sub) throw new UserError('Member not found.');
                if (sub.id === old.member_id) throw new UserError(`Pick someone other than ${old.full_name}.`);
                if (sub.status !== 'Active') throw new UserError(`${sub.full_name} is inactive. Only active members can be recorded.`);
                if (DB.one(`SELECT id FROM assignments WHERE event_id = :event_id AND member_id = :member_id AND status IN ('Assigned', 'Served') LIMIT 1`, { event_id: eventId, member_id: sub.id })) {
                    throw new UserError(`${sub.full_name} already has a post at this event.`);
                }
                DB.run("UPDATE assignments SET status = 'Replaced' WHERE id = :id", { id: old.id });
                DB.run(`INSERT INTO assignments (event_id, event_role_id, member_id, assignment_type, status, replaces_assignment_id)
                        VALUES (:event_id, :event_role_id, :member_id, 'Replacement', 'Assigned', :replaces_assignment_id)`,
                { event_id: eventId, event_role_id: old.event_role_id, member_id: sub.id, replaces_assignment_id: old.id });
                const answer = DB.one('SELECT status, reason FROM availability WHERE event_id = :event_id AND member_id = :member_id', { event_id: eventId, member_id: sub.id });
                DB.run(`
                    INSERT INTO availability (event_id, member_id, status, reason)
                    VALUES (:event_id, :member_id, 'Available', NULL)
                    ON CONFLICT (event_id, member_id) DO UPDATE SET status = 'Available', reason = :reason
                `, { event_id: eventId, member_id: sub.id, reason: answer && answer.status === 'Available' ? answer.reason : null });
                const existing = DB.one('SELECT notes FROM attendance WHERE event_id = :event_id AND member_id = :member_id', { event_id: eventId, member_id: sub.id });
                writeAttendance(eventId, sub.id, 'Present', '', existing && existing.notes ? existing.notes : '');
                setFlash('success', `Saved: ${sub.full_name} served ${old.role_name} in place of ${old.full_name}.`, { undo: true });
            });
        } catch (e) {
            if (!(e instanceof UserError)) console.error(e);
            setFlash('error', e instanceof UserError ? e.message : 'The change could not be saved. Nothing was changed.');
        }
        return redirect(back);
    }, { post: true });

    function openSubstituteSheet(assignmentId) {
        const a = assignmentInfo(assignmentId);
        if (!a || a.status !== 'Assigned') {
            App.toast('That post has changed. The page shows the latest.', { kind: 'info' });
            App.rerender();
            return;
        }
        const html = `<p class="ops-sheet-intro">Who served ${esc(a.role_name)} instead of ${esc(a.full_name)}? They will be recorded as Present.</p>`
            + pickerHtml({
                action: 'attendance/substitute',
                fields: { event_id: a.event_id, assignment_id: a.id },
                memberField: 'member_id',
                groups: candidateGroups(a.event_id),
                allowUnavailable: true,
                empty: { title: 'No one to pick', text: 'Every active member already has a post at this event.' },
            });
        App.openSheet({ title: 'Someone else served', html, id: 'ops-sub-sheet', className: 'ops-sheet' });
    }

    /**
     * attendance/save.php: the whole list in one form (kept for older links).
     * Each row is checked on its own; good rows are saved, the rest are named
     * with the reason, and "Not recorded" clears an earlier mark (A3, A13).
     */
    route('attendance/save', ({ post }) => {
        if (!post) return redirect('attendance/index');
        const eventId = toInt(post.event_id);
        const data = post.attendance === undefined ? {} : post.attendance;
        const back = backTo('attendance/index', eventId);
        const fail = (message) => {
            setFlash('error', message);
            return redirect(back);
        };
        if (!eventId) return fail('Invalid event.');
        if (data === null || typeof data !== 'object') return fail('Invalid attendance data.');
        if (!activeEvent(eventId)) return fail('Event not found or cancelled.');

        const assigned = new Map(attendanceRows(eventId).map((r) => [r.id, r]));
        const saves = [];
        const clears = [];
        const skipped = [];
        for (const [key, row] of Object.entries(data)) {
            const memberId = toInt(key);
            if (!memberId || row === null || typeof row !== 'object') continue;
            const status = field(row.status);
            const arrival = field(row.arrival_time);
            const notes = field(row.notes);
            const member = assigned.get(memberId);
            if (!member) {
                if (status !== '') {
                    const name = DB.value('SELECT full_name FROM members WHERE id = :id', { id: memberId });
                    skipped.push(`${name || 'Member #' + memberId} — not on a post at this event`);
                }
                continue;
            }
            if (status === '') {
                if (member.attendance_status) clears.push(member);
                continue;
            }
            const errors = attendanceErrors(status, arrival, notes);
            const first = errors.status || errors.arrival_time || errors.notes;
            if (first) {
                skipped.push(`${member.full_name} — ${first.charAt(0).toLowerCase()}${first.slice(1).replace(/\.$/, '')}`);
                continue;
            }
            saves.push({ member, status, arrival, notes });
        }
        try {
            DB.transaction(() => {
                saves.forEach((s) => writeAttendance(eventId, s.member.id, s.status, s.arrival, s.notes));
                clears.forEach((m) => clearAttendance(eventId, m.id));
            });
        } catch (e) {
            console.error(e);
            return fail('Attendance could not be saved. Nothing was changed.');
        }
        const parts = [];
        if (saves.length || !clears.length) parts.push(`Saved ${saves.length}`);
        if (clears.length) parts.push(`cleared ${clears.length}`);
        let message = parts.join(', ');
        if (skipped.length) message += `, ${skipped.length} skipped: ${skipped.join('; ')}`;
        message += '.';
        if (!saves.length && !clears.length && !skipped.length) message = 'Nothing to save: no attendance marks were chosen.';
        setFlash(skipped.length && !saves.length && !clears.length ? 'error' : 'success', message);
        return redirect(back);
    });

    /* -------------------------------------------------------- schedule */

    /** Posts in schedule order with the people on them. */
    function scheduleData(eventId) {
        const posts = DB.all(`
            SELECT er.id, er.required_count, er.pair_group, er.display_order, r.role_name
            FROM event_roles er INNER JOIN roles r ON r.id = er.role_id
            WHERE er.event_id = :event_id
            ORDER BY er.display_order ASC, r.role_name ASC
        `, { event_id: eventId });
        const people = DB.all(`
            SELECT a.event_role_id, a.assignment_type, a.status, m.id, m.full_name, m.member_code, m.phone, ${PHOTO}
            FROM assignments a INNER JOIN members m ON m.id = a.member_id
            WHERE a.event_id = :event_id AND a.status IN ('Assigned', 'Served')
            ORDER BY m.full_name ASC
        `, { event_id: eventId });
        return posts.map((p) => Object.assign({}, p, { people: people.filter((x) => x.event_role_id === p.id) }));
    }

    /** "Thursday Fellowship · Thu, Oct 15 · 5:30 PM · CBM-201" then one line per post (B4). */
    function scheduleText(event, posts) {
        const lines = posts.map((p) => {
            const names = p.people.map((x) => x.full_name);
            for (let i = names.length; i < p.required_count; i++) names.push('(open)');
            return `${p.role_name}: ${names.length ? names.join(', ') : '(open)'}`;
        });
        return `${event.event_type} · ${App.eventSummary(event)}\n\n${lines.join('\n')}`;
    }

    /** Name for the PDF or print job: "Schedule - Thursday Fellowship - Thu, Sep 24, 2026". */
    const printJobName = (event) => `Schedule - ${event.event_type} - ${App.formatDate(event.event_date, 'medium')}`;

    function schedulePhones(posts) {
        const numbers = [];
        const missing = [];
        posts.forEach((p) => p.people.forEach((x) => {
            const number = dialNumber(x.phone);
            if (number) {
                if (!numbers.includes(number)) numbers.push(number);
            } else if (!missing.includes(x.full_name)) {
                missing.push(x.full_name);
            }
        }));
        return { numbers, missing };
    }

    function scheduleBody(event) {
        const posts = scheduleData(event.id);
        if (!posts.length) {
            return App.emptyState({ icon: 'roles', title: 'No posts set up yet', text: 'Add the posts this event needs, then assign members to them.', action: { label: 'Set up posts', href: 'event_roles/index?event_id=' + event.id } });
        }
        const pairs = posts.some((p) => p.pair_group);
        const blocks = posts.map((p) => {
            const open = Math.max(0, p.required_count - p.people.length);
            const names = p.people.map((x) => `<li><span class="ops-sched-name">${esc(niceName(x.full_name))}</span>${x.assignment_type === 'Replacement' ? App.statusPill('Replacement') : ''}${x.status === 'Served' ? App.statusPill('Served') : ''}</li>`);
            if (open) names.push(`<li class="ops-sched-open">${plural(open, 'open place')}</li>`);
            return `<section class="ops-sched-post">
                <h2 class="ops-post-name">${esc(p.role_name)}${p.pair_group ? `<span class="ops-post-meta">Pair group ${esc(p.pair_group)}</span>` : ''}</h2>
                <ul class="ops-sched-names">${names.join('') || '<li class="ops-sched-none">No places</li>'}</ul>
            </section>`;
        }).join('');
        const tableRows = posts.map((p) => {
            const rows = p.people.map((x) => ({ name: x.full_name + (x.assignment_type === 'Replacement' ? ' (replacement)' : ''), status: x.status }));
            for (let i = rows.length; i < p.required_count; i++) rows.push({ name: 'Unfilled', status: '' });
            if (!rows.length) rows.push({ name: 'Unfilled', status: '' });
            return rows.map((r, i) => `<tr>
                ${i === 0 ? `<th scope="rowgroup" rowspan="${rows.length}">${esc(p.role_name)}</th>${pairs ? `<td rowspan="${rows.length}">${esc(p.pair_group || '—')}</td>` : ''}` : ''}
                <td>${esc(r.name)}</td><td>${esc(r.status || '—')}</td>
            </tr>`).join('');
        }).join('');
        return `<div class="ops-sched">
        <div class="screen-only">
            <div class="card ops-sched-list">${blocks}</div>
            <div class="ops-send">
                <button type="button" class="button" data-ops-share="${event.id}">${icon('share')}<span>Share schedule</span></button>
                <button type="button" class="button-secondary" data-ops-copy="${event.id}">${icon('copy')}<span>Copy</span></button>
                <button type="button" class="button-secondary" data-ops-print="${event.id}">${icon('print')}<span>Print or PDF</span></button>
            </div>
        </div>
        <div class="print-only ops-print">
            <h2 class="ops-print-title">${esc(event.event_type)}</h2>
            <p class="ops-print-when">${esc([App.formatDate(event.event_date, 'long'), App.formatDate(event.start_time, 'time'), event.venue].filter(Boolean).join(' · '))}</p>
            <div class="table-scroll"><table class="ops-print-table">
                <thead><tr><th scope="col">Post</th>${pairs ? '<th scope="col">Pair group</th>' : ''}<th scope="col">Usher</th><th scope="col">Status</th></tr></thead>
                <tbody>${tableRows}</tbody>
            </table></div>
        </div>
    </div>`;
    }

    route('schedule/index', ({ query }) => eventPage({
        title: 'Schedule',
        description: 'Who serves where. Share it with the team, text them, or print it.',
        route: 'schedule/index',
        step: 'share',
        tab: '',
        noBanner: true, /* 1.27: the other services are on the Dashboard and Replacements. */
        quietNext: true, /* Share is the filled button here. */
        purpose: 'see its schedule',
        query,
        actions: (event) => [
            { label: 'Text assigned ushers', icon: 'sms', data: { opsSms: event.id } },
            { label: 'Manage assignments', href: 'assignments/index?event_id=' + event.id, icon: 'assignments' },
            eventDetailsAction(event),
        ],
        body: scheduleBody,
    }));

    function scheduleFor(button, attr) {
        const event = eventRow(toInt(button.getAttribute(attr) || ''));
        if (!event) {
            App.toast('This event no longer exists.', { kind: 'error' });
            return null;
        }
        return { event, posts: scheduleData(event.id) };
    }

    async function shareSchedule(button) {
        const s = scheduleFor(button, 'data-ops-share');
        if (!s) return;
        App.haptic('tap');
        await App.share({ title: `${s.event.event_type} schedule`, text: scheduleText(s.event, s.posts) });
    }

    function textUshers(button) {
        const s = scheduleFor(button, 'data-ops-sms');
        if (!s) return;
        const { numbers, missing } = schedulePhones(s.posts);
        if (!numbers.length) {
            App.toast(!s.posts.some((p) => p.people.length) ? 'No one is assigned yet.' : 'No assigned usher has a phone number yet. Add numbers on their member profiles.', { kind: 'info' });
            return;
        }
        const e = s.event;
        const when = [shortDate(e), App.formatDate(e.start_time, 'time')].filter(Boolean).join(', ');
        const body = `Hi! A reminder that you're serving as an usher at ${e.event_type} on ${when}${e.venue ? ' at ' + e.venue : ''}. Please check your post on the schedule. Thank you!`;
        const opened = App.composeSms(numbers, body);
        if (opened && missing.length) {
            App.toast(`${plural(missing.length, 'usher', 'ushers')} not included (no phone number): ${nameList(missing, 3)}.`, { kind: 'info' });
        }
    }

    function printSchedule(button) {
        const s = scheduleFor(button, 'data-ops-print');
        if (!s) return;
        printPage(printJobName(s.event));
    }

    /** Android's print dialog (window.print() does nothing in the app), else the browser's. */
    function printPage(jobName) {
        const name = jobName || document.title.replace(/\s+—\s+Ushering Ministry$/, '');
        if (DB.hasBridge() && typeof window.AndroidBridge.print === 'function') {
            window.AndroidBridge.print(name);
            return;
        }
        /* The browser names the PDF after the page title. */
        const title = document.title;
        document.title = name;
        try {
            window.print();
        } finally {
            document.title = title;
        }
    }

    /* ------------------------------------------------------- listeners */

    /** The filter chips count what the rows now say (after every inline save). */
    function updateAvailabilityCounts() {
        const list = document.getElementById('availability-list');
        if (!list) return;
        const counts = { all: 0, available: 0, unavailable: 0, none: 0 };
        list.querySelectorAll('li[data-answer]').forEach((li) => {
            counts.all++;
            if (counts[li.dataset.answer] !== undefined) counts[li.dataset.answer]++;
        });
        document.querySelectorAll('[data-av-count]').forEach((el) => {
            const value = String(counts[el.dataset.avCount] || 0);
            if (el.textContent !== value) el.textContent = value;
        });
    }

    document.addEventListener('ushering-render', (event) => {
        const detail = event.detail || {};
        if (detail.path === 'availability/index') updateAvailabilityCounts();
        if (detail.path === 'assignments/index' && !detail.inline) openReplaceFromLink();
    });

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        let el;

        if ((el = target.closest('[data-ops-person]'))) {
            openPersonSheet(toInt(el.getAttribute('data-ops-person')));
        } else if ((el = target.closest('[data-ops-replace]'))) {
            openReplaceSheet(toInt(el.getAttribute('data-ops-replace')));
        } else if ((el = target.closest('[data-ops-suggest]'))) {
            openSuggestSheet(toInt(el.getAttribute('data-ops-suggest')));
        } else if ((el = target.closest('[data-ops-add]'))) {
            openAddSheet(toInt(el.getAttribute('data-ops-add')));
        } else if ((el = target.closest('[data-av-edit]'))) {
            /* "Edit" swaps the reason text for its field. */
            const form = document.getElementById(el.getAttribute('aria-controls'));
            if (!form) return;
            form.hidden = false;
            el.closest('.ops-av-why').hidden = true;
            const input = form.querySelector('input[name="reason"]');
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        } else if ((el = target.closest('[data-att-more]'))) {
            openAttendanceSheet(toInt(el.getAttribute('data-event-id')), toInt(el.getAttribute('data-att-more')));
        } else if ((el = target.closest('[data-att-edit]'))) {
            openAttendanceDetails(el.getAttribute('data-att-edit'), false);
        } else if ((el = target.closest('[data-att-sub], [data-att-note], [data-att-clear]'))) {
            /* From the ⋮ sheet: core closes that sheet first, right after this tap. */
            const { attSub, attNote, attClear } = el.dataset;
            setTimeout(() => {
                if (attSub) openSubstituteSheet(toInt(attSub));
                else if (attNote) openAttendanceDetails(attNote, true);
                else {
                    const clear = document.getElementById(`att-${attClear}-clear`);
                    if (clear) clear.click();
                }
            }, 0);
        } else if ((el = target.closest('[data-ops-share]'))) {
            shareSchedule(el);
        } else if ((el = target.closest('[data-ops-sms]'))) {
            if (!el.disabled) textUshers(el);
        } else if ((el = target.closest('[data-ops-copy]'))) {
            const s = scheduleFor(el, 'data-ops-copy');
            if (s) App.copy(scheduleText(s.event, s.posts), { toast: 'Schedule copied' });
        } else if ((el = target.closest('[data-ops-print]'))) {
            printSchedule(el);
        } else if ((el = target.closest('[data-print]'))) {
            /* Any other print button: data-print-job names the PDF. */
            printPage(el.getAttribute('data-print-job') || '');
        } else if ((el = target.closest('[data-ops-replace-link]'))) {
            /* Core opens the link; the board then opens the Replace sheet again, even for the same link. */
            replaceHandled.delete(el.getAttribute('href'));
        }
    });
})();
