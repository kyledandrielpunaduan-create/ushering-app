/*
 * reports/, backup/ and auth/restore.
 *
 * The data lives only on this computer, so the backup page says when the last
 * backup was made, sends a backup to Drive, Gmail or Messenger in two taps,
 * and makes restoring safe (E1, E3): it shows what a backup holds first,
 * warns that sign-in changes with it, keeps a copy of the current data and
 * offers "Undo restore". auth/restore is the same restore for someone who
 * can't sign in (A4).
 */
(function () {
    'use strict';

    const { esc, toInt, plural, setFlash, route, redirect, layout, eventPickerOptions, Session } = window.App;

    const RESTORE_KEY = 'ushering-last-restore';
    const PENDING_EXPORT_KEY = 'ushering-pending-export';
    const BEFORE_RESTORE = 'before-restore';
    const STAGE_MS = 15 * 60 * 1000;
    const BACKUP_MIME = 'application/octet-stream';

    /* ------------------------------------------------------------ helpers */

    const icon = (name) => window.App.icon(name);

    /** App.formatDate from ui.js, with a plain fallback. */
    function fmt(value, style) {
        if (typeof window.App.formatDate === 'function') return window.App.formatDate(value, style);
        return window.App.phpDate(style === 'time' ? 'g:i A' : 'D, M j, Y', value);
    }

    const pill = (label, tone) => (typeof window.App.pill === 'function' ? window.App.pill(label, tone) : `<span class="pill pill-${tone}">${esc(label)}</span>`);
    const statusPill = (status) => (typeof window.App.statusPill === 'function' ? window.App.statusPill(status) : pill(status, 'muted'));
    const fillPill = (filled, required) => (typeof window.App.fillPill === 'function' ? window.App.fillPill(filled, required) : pill(`${filled}/${required}`, 'muted'));

    function emptyState(o) {
        if (typeof window.App.emptyState === 'function') return window.App.emptyState(o);
        return `<div class="empty-state"><p class="empty-state-title">${esc(o.title)}</p>${o.text ? `<p class="empty-state-text">${esc(o.text)}</p>` : ''}</div>`;
    }

    function bridgeWith(name) {
        return DB.hasBridge() && typeof window.AndroidBridge[name] === 'function' ? window.AndroidBridge : null;
    }

    function storageGet(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }

    function storageSet(key, value) {
        try {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
        } catch (_) { /* private mode */ }
    }

    function storageJson(key) {
        const raw = storageGet(key);
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (_) { return null; }
    }

    function toast(message, kind, extra) {
        if (typeof window.App.toast === 'function') window.App.toast(message, Object.assign({ kind: kind || 'info' }, extra || {}));
    }

    function haptic(kind) {
        if (typeof window.App.haptic === 'function') window.App.haptic(kind);
    }

    const count = (n, word, many) => `${n} ${plural(n, word, many)}`;

    const readFileBytes = (file) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(file);
    });

    const readFileText = (file) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).replace(/^﻿/, ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(file);
    });

    const isFile = (value) => typeof File !== 'undefined' && value instanceof File && value.name !== '';

    /** "today, 9:14 AM", "yesterday, 6:02 PM" or "Thu, Sep 24, 9:14 AM". */
    function whenText(value) {
        const date = value instanceof Date ? value : new Date(value);
        if (!Number.isFinite(date.getTime())) return '';
        const relative = fmt(date, 'relative');
        const day = ['today', 'yesterday', 'tomorrow'].includes(relative) ? relative : fmt(date, 'short');
        return `${day}, ${fmt(date, 'time')}`;
    }

    /** One report row: icon (optional), title, meta lines and ›. */
    function linkRow(href, iconName, title, meta, trail) {
        const metas = (Array.isArray(meta) ? meta : [meta]).filter(Boolean);
        return `
        <li><a class="list-row" href="${esc(href)}">
            ${iconName ? `<span class="list-row-lead report-icon">${icon(iconName)}</span>` : ''}
            <span class="list-row-main"><span class="list-row-title">${esc(title)}</span>${metas.map((m) => `<span class="list-row-meta">${esc(m)}</span>`).join('')}</span>
            ${trail ? `<span class="list-row-trail">${trail}</span>` : ''}
            <span class="list-row-chevron">${icon('chevron')}</span>
        </a></li>`;
    }

    const stat = (value, label, tone) => `<div class="stat"${tone ? ` data-tone="${tone}"` : ''}><span class="stat-value">${esc(value)}</span><span class="stat-label">${esc(label)}</span></div>`;

    /** Four numbers: one row on wide screens, two by two on a phone (nothing cut off). */
    const statGrid = (label, items) => `<div class="stat-strip report-stats" aria-label="${esc(label)}">${items.join('')}</div>`;

    /* -------------------------------------------------------- printing */

    /* Print from the ⋮ menu (the sheet closes first, so it isn't printed). */
    document.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-report-print]') : null;
        if (!button) return;
        const name = button.getAttribute('data-report-print') || document.title;
        setTimeout(() => {
            const bridge = bridgeWith('print');
            try {
                if (bridge) bridge.print(name);
                else window.print();
            } catch (error) {
                console.error(error);
            }
        }, 350);
    });

    const printAction = (name) => ({ label: 'Print', icon: 'print', data: { reportPrint: name } });

    /* ---------------------------------------------------------- reports */

    route('reports/index', () => {
        const totals = DB.one(`
            SELECT (SELECT COUNT(*) FROM members WHERE status = 'Active') AS members,
                   (SELECT COUNT(*) FROM events WHERE status <> 'Cancelled') AS events,
                   (SELECT COUNT(*) FROM assignments WHERE status IN ('Assigned', 'Served')) AS assignments,
                   (SELECT COUNT(*) FROM attendance) AS attendance
        `);
        return layout('Reports', `
    <div class="page-header"><h1>Reports</h1><p class="page-desc">Live figures from your events, assignments, attendance and service history.</p></div>
    ${statGrid('Summary', [
        stat(totals.members, 'Active members'),
        stat(totals.events, 'Active events'),
        stat(totals.assignments, 'Active assignments'),
        stat(totals.attendance, 'Attendance records'),
    ])}
    <h2 class="section-heading">Operations</h2>
    <ul class="list report-list">
        ${linkRow('#/reports/assignments', 'assignments', 'Assignment report', 'Who is on each post, and which posts still need people')}
        ${linkRow('#/reports/attendance', 'attendance', 'Attendance report', 'Who came to each event, and when they arrived')}
    </ul>
    <h2 class="section-heading">Members and insights</h2>
    <ul class="list report-list">
        ${linkRow('#/reports/member_history', 'members', 'Member history', 'Services and attendance for each member')}
        ${linkRow('#/reports/statistics', 'reports', 'Statistics', 'Ministry totals and availability for an event')}
    </ul>`);
    });

    const EVENT_COLUMNS = 'id, event_type, event_date, start_time, venue, status';

    const eventLabel = (ev) => `${ev.event_type} · ${fmt(ev.event_date, 'medium')}`;

    /** A compact event picker (GET; core replaces the page's history entry). */
    function eventFilter(path, events, selectedId) {
        return `
    <form method="get" data-action="${path}" class="report-filter">
        <label for="event_id">Event</label>
        <select id="event_id" name="event_id" data-autosubmit>
            <option value="">Choose an event</option>
            ${events.map((ev) => `<option value="${ev.id}"${ev.id === selectedId ? ' selected' : ''}>${esc(eventLabel(ev))}</option>`).join('')}
        </select>
    </form>`;
    }

    /** "Thursday, September 24, 2026", then "5:30 PM · CBM-201", then the event's status. */
    function eventSummary(ev, extra) {
        const meta = [ev.start_time ? fmt(ev.start_time, 'time') : '', ev.venue || ''].filter(Boolean).join(' · ');
        return `
    <div class="report-event">
        <p class="report-event-when">${esc(fmt(ev.event_date, 'long'))}</p>
        ${meta ? `<p class="report-event-meta">${esc(meta)}</p>` : ''}
        <p class="report-event-pills">${statusPill(ev.status)}${extra || ''}</p>
    </div>`;
    }

    /**
     * Event rows split into Upcoming and Past, each opening the report for
     * that event. Like the events list: the date is the title, then the type.
     */
    function eventRows(path, events, trailFor) {
        const today = DB.today();
        const upcoming = events.filter((ev) => ev.event_date >= today).reverse();
        const past = events.filter((ev) => ev.event_date < today);
        const rows = (list) => list.map((ev) => linkRow(`#/${path}?event_id=${ev.id}`, '', fmt(ev.event_date, 'short'), [
            ev.event_type,
            [ev.start_time ? fmt(ev.start_time, 'time') : '', ev.venue, ev.status === 'Cancelled' || ev.status === 'Completed' ? ev.status : ''].filter(Boolean).join(' · '),
        ], trailFor(ev))).join('');
        return `
    <ul class="list report-events">
        ${upcoming.length ? `<li class="list-heading">Upcoming</li>${rows(upcoming)}` : ''}
        ${past.length ? `<li class="list-heading">Past</li>${rows(past)}` : ''}
    </ul>`;
    }

    route('reports/assignments', ({ query }) => {
        const eventId = toInt(query.event_id) || 0;
        const event = eventId > 0 ? DB.one(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = :id`, { id: eventId }) : null;
        const events = DB.all(`
            SELECT e.id, e.event_type, e.event_date, e.start_time, e.venue, e.status,
                   COALESCE((SELECT SUM(er.required_count) FROM event_roles er WHERE er.event_id = e.id), 0) AS required_total,
                   COALESCE((SELECT SUM(MIN(er2.required_count, (SELECT COUNT(*) FROM assignments a2 WHERE a2.event_role_id = er2.id AND a2.status IN ('Assigned', 'Served'))))
                             FROM event_roles er2 WHERE er2.event_id = e.id), 0) AS filled_total
            FROM events e
            ORDER BY e.event_date DESC, e.start_time DESC
        `);

        if (event) {
            const roleRows = DB.all(`
                SELECT er.id AS event_role_id, r.role_name, er.required_count, er.pair_group,
                       (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = er.id AND a.status IN ('Assigned', 'Served')) AS filled_count
                FROM event_roles er JOIN roles r ON er.role_id = r.id
                WHERE er.event_id = :event_id
                ORDER BY er.display_order ASC
            `, { event_id: eventId });
            const assignRows = DB.all(`
                SELECT a.id, r.role_name, m.full_name AS member_name, m.member_code, m.id AS member_id,
                       a.assignment_type, a.status, orig_m.full_name AS replaced_member_name
                FROM assignments a
                JOIN event_roles er ON a.event_role_id = er.id
                JOIN roles r ON er.role_id = r.id
                JOIN members m ON a.member_id = m.id
                LEFT JOIN assignments orig_a ON a.replaces_assignment_id = orig_a.id
                LEFT JOIN members orig_m ON orig_a.member_id = orig_m.id
                WHERE a.event_id = :event_id
                ORDER BY er.display_order ASC, r.role_name ASC, a.assigned_at ASC
            `, { event_id: eventId });
            const summary = events.find((ev) => ev.id === eventId);
            const required = roleRows.reduce((sum, role) => sum + role.required_count, 0);

            return layout('Assignment report', `
    <div class="page-header"><h1>Assignment report</h1><p class="page-desc">Post fill status and assignment history for one event.</p></div>
    ${eventFilter('reports/assignments', events, eventId)}
    ${eventSummary(event, required ? ' ' + fillPill(summary ? summary.filled_total : 0, required) : '')}
    <h2 class="section-heading">Post fill status</h2>
    ${!roleRows.length ? emptyState({ icon: 'roles', title: 'No posts yet', text: 'This event has no posts set up.', action: { label: 'Set up posts', href: `event_roles/index?event_id=${eventId}` } }) : `
    <div class="table-scroll"><table class="stack-mobile report-table">
        <thead><tr><th>Post</th><th>Pair group</th><th>Filled</th></tr></thead>
        <tbody>${roleRows.map((role) => `
            <tr>
                <td class="stack-head" data-label="Post">${esc(role.role_name)}</td>
                <td data-label="Pair group"${role.pair_group ? '' : ' class="stack-empty"'}>${esc(role.pair_group || '—')}</td>
                <td data-label="Filled" class="stack-trail">${fillPill(role.filled_count, role.required_count)}</td>
            </tr>`).join('')}
        </tbody>
    </table></div>`}
    <h2 class="section-heading">Assignment history</h2>
    ${!assignRows.length ? emptyState({ icon: 'assignments', title: 'No assignments yet', text: 'Nobody has been assigned to this event.', action: { label: 'Assign members', href: `assignments/index?event_id=${eventId}` } }) : `
    <div class="table-scroll"><table class="stack-mobile report-table">
        <thead><tr><th>Member</th><th>Post</th><th>Type</th><th>Status</th><th>Notes</th></tr></thead>
        <tbody>${assignRows.map((row) => `
            <tr>
                <td class="stack-head" data-label="Member"><a href="#/members/view?id=${row.member_id}">${esc(row.member_name)}</a>${row.member_code ? ` <span class="report-code">${esc(row.member_code)}</span>` : ''}</td>
                <td data-label="Post">${esc(row.role_name)}</td>
                <td data-label="Type">${esc(row.assignment_type)}</td>
                <td data-label="Status" class="stack-trail">${statusPill(row.status)}</td>
                <td data-label="Notes" class="stack-wide${row.replaced_member_name ? '' : ' stack-empty'}">${row.replaced_member_name ? 'Replacing ' + esc(row.replaced_member_name) : '—'}</td>
            </tr>`).join('')}
        </tbody>
    </table></div>`}`, {
                parent: 'reports/assignments',
                actions: [printAction(`Assignment report - ${event.event_type} - ${fmt(event.event_date, 'medium')}`)],
            });
        }

        return layout('Assignment report', `
    <div class="page-header"><h1>Assignment report</h1><p class="page-desc">Post fill status and assignment history by event.</p></div>
    ${eventId > 0 ? '<div class="notice-warn" role="alert"><p>That event was not found. Choose another one below.</p></div>' : ''}
    ${!events.length
        ? emptyState({ icon: 'events', title: 'No events yet', text: 'Create an event to see who is assigned to it.', action: { label: 'Create event', href: 'events/create' } })
        : `<p class="report-hint">Choose an event to see its posts and assignments.</p>
    ${eventRows('reports/assignments', events, (ev) => (ev.required_total > 0 ? fillPill(ev.filled_total, ev.required_total) : pill('No posts', 'muted')))}`}`, { parent: 'reports/index' });
    });

    route('reports/attendance', ({ query }) => {
        const eventId = toInt(query.event_id);
        const events = DB.all(`
            SELECT e.id, e.event_type, e.event_date, e.start_time, e.venue, e.status,
                   (SELECT COUNT(*) FROM attendance a WHERE a.event_id = e.id) AS recorded
            FROM events e
            ORDER BY e.event_date DESC, e.start_time DESC
        `);
        const event = eventId ? DB.one(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = :event_id LIMIT 1`, { event_id: eventId }) : null;

        if (event) {
            const rows = DB.all(`
                SELECT m.id AS member_id, m.full_name, m.member_code, a.status, a.arrival_time, a.notes
                FROM attendance a INNER JOIN members m ON m.id = a.member_id
                WHERE a.event_id = :event_id
                ORDER BY m.full_name ASC
            `, { event_id: eventId });
            const tally = { Present: 0, Late: 0, Absent: 0, Excused: 0 };
            rows.forEach((row) => { if (row.status in tally) tally[row.status]++; });
            return layout('Attendance report', `
    <div class="page-header"><h1>Attendance report</h1><p class="page-desc">Who came to one event, and when they arrived.</p></div>
    ${eventFilter('reports/attendance', events, eventId)}
    ${eventSummary(event)}
    ${!rows.length
        ? emptyState({ icon: 'attendance', title: 'No attendance recorded', text: 'Attendance for this event has not been taken yet.', action: { label: 'Record attendance', href: `attendance/index?event_id=${eventId}` } })
        : `
    ${statGrid('Attendance totals', [stat(tally.Present, 'Present', 'ok'), stat(tally.Late, 'Late', 'warn'), stat(tally.Absent, 'Absent', 'danger'), stat(tally.Excused, 'Excused')])}
    <div class="table-scroll"><table class="stack-mobile report-table">
        <thead><tr><th>Member</th><th>Status</th><th>Arrival</th><th>Notes</th></tr></thead>
        <tbody>${rows.map((row) => `
            <tr>
                <td class="stack-head" data-label="Member"><a href="#/members/view?id=${row.member_id}">${esc(row.full_name)}</a>${row.member_code ? ` <span class="report-code">${esc(row.member_code)}</span>` : ''}</td>
                <td data-label="Status" class="stack-trail">${statusPill(row.status)}</td>
                <td data-label="Arrival"${row.arrival_time ? '' : ' class="stack-empty"'}>${row.arrival_time ? esc(fmt(row.arrival_time, 'time')) : '—'}</td>
                <td data-label="Notes" class="stack-wide${row.notes ? '' : ' stack-empty'}">${esc(row.notes || '—')}</td>
            </tr>`).join('')}
        </tbody>
    </table></div>`}`, {
                parent: 'reports/attendance',
                actions: rows.length ? [printAction(`Attendance - ${event.event_type} - ${fmt(event.event_date, 'medium')}`)] : [],
            });
        }

        const today = DB.today();
        return layout('Attendance report', `
    <div class="page-header"><h1>Attendance report</h1><p class="page-desc">Attendance records and totals by event.</p></div>
    ${eventId ? '<div class="notice-warn" role="alert"><p>That event was not found. Choose another one below.</p></div>' : ''}
    ${!events.length
        ? emptyState({ icon: 'events', title: 'No events yet', text: 'Attendance is recorded for each event.', action: { label: 'Create event', href: 'events/create' } })
        : `<p class="report-hint">Choose an event to see who came.</p>
    ${eventRows('reports/attendance', events, (ev) => {
        if (ev.recorded > 0) return pill(`${ev.recorded} recorded`, 'ok');
        if (ev.status === 'Cancelled') return pill('Cancelled', 'muted');
        return ev.event_date > today ? pill('Not yet', 'muted') : pill('Not recorded', 'warn');
    })}`}`, { parent: 'reports/index' });
    });

    /* On phones each member is one row that opens the profile; wide screens and print keep the table. */
    route('reports/member_history', () => {
        const members = DB.all(`
            SELECT m.id, m.full_name, m.member_code, m.status,
                   (SELECT COUNT(*) FROM service_records sr WHERE sr.member_id = m.id) AS service_count,
                   (SELECT MAX(e.event_date) FROM service_records sr INNER JOIN events e ON e.id = sr.event_id WHERE sr.member_id = m.id) AS last_served,
                   (SELECT COUNT(*) FROM attendance a WHERE a.member_id = m.id AND a.status IN ('Present', 'Late')) AS attended_count
            FROM members m
            ORDER BY m.full_name ASC
        `);
        const active = members.filter((m) => m.status === 'Active').length;
        return layout('Member history', `
    <div class="page-header"><h1>Member history</h1><p class="page-desc">Services recorded and attendance for every member.</p></div>
    ${!members.length ? emptyState({ icon: 'members', title: 'No members yet', text: 'Add members to see their service history.', action: { label: 'Add member', href: 'members/create' } }) : `
    <div class="report-search">
        <label class="sr-only" for="history-search">Search members</label>
        <input type="search" id="history-search" placeholder="Search by name or code" data-filter="#history-rows" autocomplete="off">
        <div class="chip-row" role="group" aria-label="Member status" data-chip-group="#history-rows">
            <button type="button" class="chip" data-filter-chip="status=all" aria-pressed="true">All <span class="chip-count">${members.length}</span></button>
            <button type="button" class="chip" data-filter-chip="status=Active" data-tone="ok" aria-pressed="false">Active <span class="chip-count">${active}</span></button>
            <button type="button" class="chip" data-filter-chip="status=Inactive" data-tone="muted" aria-pressed="false">Inactive <span class="chip-count">${members.length - active}</span></button>
        </div>
        <p class="report-count muted" data-filter-count="#history-rows" data-noun="member" data-noun-plural="members">${count(members.length, 'member')}</p>
    </div>
    <div class="table-scroll"><table class="stack-mobile report-table history-table" id="history-table">
        <thead><tr><th>Member</th><th>Status</th><th>Services</th><th>Last served</th><th>Present or late</th></tr></thead>
        <tbody id="history-rows">${members.map((m) => `
            <tr data-search="${esc(m.full_name + ' ' + (m.member_code || ''))}" data-status="${esc(m.status)}">
                <td class="stack-head" data-label="Member"><a href="#/members/view?id=${m.id}">${esc(m.full_name)}</a>${m.member_code ? ` <span class="report-code">${esc(m.member_code)}</span>` : ''}${m.status === 'Active' ? '' : ` <span class="history-status">· ${esc(m.status)}</span>`}
                    <span class="history-meta">${m.last_served ? 'Last served ' + esc(fmt(m.last_served, 'short')) : 'Has not served yet'}${m.last_served || m.attended_count ? ` · attended ${m.attended_count}` : ''}</span></td>
                <td data-label="Status" class="stack-trail">${statusPill(m.status)}</td>
                <td data-label="Services" class="history-count">${m.service_count}<span class="history-go">${icon('chevron')}</span></td>
                <td data-label="Last served">${m.last_served ? esc(fmt(m.last_served, 'short')) : '<span class="muted">Not yet</span>'}</td>
                <td data-label="Present or late">${m.attended_count}</td>
            </tr>`).join('')}
        </tbody>
    </table></div>
    <div data-filter-empty="#history-rows" hidden>${emptyState({ icon: 'search', title: 'No members match', text: 'Try another name, or choose All.' })}</div>`}`, {
            parent: 'reports/index',
            actions: members.length ? [printAction('Member history')] : [],
        });
    });

    route('reports/statistics', ({ query }) => {
        let eventId = toInt(query.event_id);
        if (!eventId && !('event_id' in query) && typeof window.App.currentEventId === 'function') {
            try { eventId = window.App.currentEventId() || null; } catch (_) { eventId = null; }
        }
        const events = eventPickerOptions(eventId || null);
        const summary = DB.one(`
            SELECT
                (SELECT COUNT(*) FROM members WHERE status = 'Active') AS active_members,
                (SELECT COUNT(*) FROM events WHERE status <> 'Cancelled') AS active_events,
                (SELECT COUNT(*) FROM assignments WHERE status IN ('Assigned', 'Served')) AS active_assignments,
                (SELECT COUNT(*) FROM service_records) AS service_records
        `);
        const event = eventId ? events.find((ev) => ev.id === eventId) || null : null;
        const availability = event ? DB.one(`
            SELECT SUM(status = 'Available') AS available_count, SUM(status = 'Unavailable') AS unavailable_count, COUNT(*) AS submitted_count
            FROM availability WHERE event_id = :event_id
        `, { event_id: eventId }) : null;
        const notAnswered = event ? DB.value(`
            SELECT COUNT(*) FROM members m
            WHERE m.status = 'Active' AND NOT EXISTS (SELECT 1 FROM availability av WHERE av.event_id = :event_id AND av.member_id = m.id)
        `, { event_id: eventId }) : 0;

        return layout('Statistics', `
    <div class="page-header"><h1>Statistics</h1><p class="page-desc">Ministry totals, and availability for an event.</p></div>
    ${statGrid('Ministry totals', [
        stat(summary.active_members, 'Active members'),
        stat(summary.active_events, 'Active events'),
        stat(summary.active_assignments, 'Active assignments'),
        stat(summary.service_records, 'Service records'),
    ])}
    <h2 class="section-heading">Availability by event</h2>
    ${eventFilter('reports/statistics', events, eventId)}
    ${event ? `
    ${eventSummary(event)}
    ${statGrid('Availability for ' + eventLabel(event), [
        stat(availability.submitted_count || 0, 'Answered'),
        stat(availability.available_count || 0, 'Available', 'ok'),
        stat(availability.unavailable_count || 0, "Can't serve", 'danger'),
        stat(notAnswered, 'Not answered', notAnswered ? 'warn' : ''),
    ])}
    <a class="button-secondary button-block report-open" href="#/availability/index?event_id=${event.id}">${icon('availability')}<span class="button-label">Open availability for this event</span></a>`
        : `<p class="report-hint">${eventId ? 'That event was not found. ' : ''}Choose an event to see how many members can serve.</p>`}`, { parent: 'reports/index' });
    });

    /* ------------------------------------------------- backup / restore */

    const backupFileName = () => `ushering-backup-${DB.today()}.sqlite`;

    /** "Last backup: 9 days ago · 34 changes since" (E1). */
    function backupStatusHtml() {
        let status = { lastBackupAt: null, daysSince: null, changesSince: 0 };
        try { status = DB.backupStatus(); } catch (error) { console.error(error); }
        const changes = Number(status.changesSince) || 0;
        let line;
        let tone;
        if (!status.lastBackupAt) {
            line = 'No backup yet';
            tone = 'warn';
        } else {
            const days = Number(status.daysSince) || 0;
            line = 'Last backup: ' + (days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`);
            /* Same thresholds as the Dashboard reminder: more than 7 days or more than 20 changes. */
            tone = days > 7 || changes > 20 ? 'warn' : 'ok';
        }
        const changeText = !status.lastBackupAt ? '' : (changes ? `${count(changes, 'change')} since` : 'no changes since');
        return `
        <div class="backup-status" id="backup-status" data-tone="${tone}">
            <div class="backup-status-text">
                <p class="backup-status-line"><strong>${esc(line)}</strong>${changeText ? ` · ${esc(changeText)}` : ''}</p>
                <p class="backup-status-detail">${status.lastBackupAt ? esc(fmt(status.lastBackupAt, 'datetime')) : 'Download a backup so your data is safe if this computer is lost or broken.'}</p>
            </div>
        </div>`;
    }

    function refreshBackupStatus() {
        const box = document.getElementById('backup-status');
        if (box) box.outerHTML = backupStatusHtml();
    }

    /** A backup was shared or saved: record it and save that to the phone. */
    async function backupDone() {
        try {
            DB.markBackup();
        } catch (error) {
            console.error(error);
            return;
        }
        if (typeof window.App.persist === 'function') await window.App.persist();
        else await DB.persist();
        refreshBackupStatus();
    }

    let backupBusy = false;

    function setButtonBusy(button, label) {
        if (!button) return;
        const text = button.querySelector('.button-label');
        if (label) {
            button.dataset.idleLabel = text ? text.textContent : '';
            button.disabled = true;
            if (text) text.textContent = label;
        } else {
            button.disabled = false;
            if (text && button.dataset.idleLabel) text.textContent = button.dataset.idleLabel;
        }
    }

    /** "Share backup": the Android share sheet with the backup file (Drive, Gmail, Messenger…). */
    async function shareBackup(button) {
        if (backupBusy) return;
        backupBusy = true;
        setButtonBusy(button, 'Preparing…');
        let result = 'unavailable';
        try {
            const bytes = DB.exportBytes();
            if (typeof window.App.shareFile === 'function') result = await window.App.shareFile(bytes, backupFileName(), BACKUP_MIME);
        } catch (error) {
            console.error(error);
            result = 'unavailable';
        }
        backupBusy = false;
        setButtonBusy(button, null);
        if (result === 'chosen') {
            /* Android only tells that an app was picked, not that it took the file (Messenger can refuse it). */
            const arrived = await window.App.confirm({
                title: 'Did the backup arrive?',
                message: 'Look in the app you picked. If it showed an error, choose “No” and use Save to a file.',
                ok: 'Yes, it arrived',
                cancel: 'No',
            });
            if (!arrived) {
                toast('Not counted as a backup. Use Save to a file instead.', 'info');
                return;
            }
            await backupDone();
            haptic('confirm');
            toast('Backup shared.', 'success');
        } else if (result === 'shown') {
            toast('The backup was not shared.', 'info');
        } else {
            haptic('reject');
            toast("Sharing isn't available on this computer. Use Save to a file instead.", 'error');
        }
    }

    /** "Save to a file": Android's Save dialog (the answer comes to App.exportResult), or a download. */
    async function saveBackup(button) {
        if (backupBusy) return;
        const name = backupFileName();
        let bytes;
        try {
            bytes = DB.exportBytes();
        } catch (error) {
            console.error(error);
            toast('The backup could not be made. ' + (DB.humanizeError ? DB.humanizeError(error) : ''), 'error');
            return;
        }
        const bridge = bridgeWith('exportFile');
        if (bridge) {
            /* Kept in storage: Android may restart the app before the answer comes back. */
            storageSet(PENDING_EXPORT_KEY, JSON.stringify({ kind: 'backup', name, at: Date.now() }));
            try {
                bridge.exportFile(DB.bytesToBase64(bytes), name, BACKUP_MIME);
            } catch (error) {
                console.error(error);
                storageSet(PENDING_EXPORT_KEY, null);
                toast('Backup was not saved. Try Share backup instead.', 'error');
            }
            return;
        }
        backupBusy = true;
        setButtonBusy(button, 'Saving…');
        const url = URL.createObjectURL(new Blob([bytes], { type: BACKUP_MIME }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        await backupDone();
        backupBusy = false;
        setButtonBusy(button, null);
        toast('Backup saved', 'success');
    }

    /**
     * Native: the file from exportFile was saved (ok) or not; detail is saved,
     * cancelled, failed or unavailable. Only a backup counts as a backup.
     */
    function exportResult(ok, detail) {
        const saved = ok === true || ok === 'true';
        const pending = storageJson(PENDING_EXPORT_KEY);
        storageSet(PENDING_EXPORT_KEY, null);
        let handled = false;
        try {
            const event = new CustomEvent('ushering-export-result', { detail: { ok: saved, detail: detail || '', backup: !!(pending && pending.kind === 'backup') }, cancelable: true });
            handled = !window.dispatchEvent(event);
        } catch (_) { /* old WebView */ }
        if (handled) return;
        if (!pending || pending.kind !== 'backup') {
            if (saved) toast('File saved.', 'success');
            else if (detail === 'unavailable') toast('No app on this computer can save files.', 'error');
            else if (detail !== 'cancelled') toast("The file wasn't saved.", 'error');
            return;
        }
        if (saved) {
            backupDone().then(() => {
                haptic('confirm');
                toast('Backup saved', 'success');
            });
            return;
        }
        /* The person closed the Save screen themselves: nothing to say (the status line still shows the last backup). */
        if (detail === 'cancelled') return;
        if (detail === 'unavailable') toast('Backup was not saved. No app on this computer can save files; use Share backup instead.', 'error');
        else toast('Backup was not saved. Try again, or use Share backup.', 'error');
    }

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const share = target.closest('[data-backup-share]');
        if (share) {
            shareBackup(share);
            return;
        }
        const save = target.closest('[data-backup-save], [data-download-backup]');
        if (save) saveBackup(save);
    });

    /* A chosen file shows its name; an import button waits for its file. */
    document.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !input.closest('.file-pick')) return;
        const file = input.files && input.files[0];
        const label = input.closest('.file-pick').querySelector('.button-label, .list-row-title, .dash-row-title');
        if (label && file) label.textContent = input.hasAttribute('data-autosubmit') ? 'Checking the file…' : file.name;
        const form = input.form;
        const submit = form ? form.querySelector('[data-needs-file]') : null;
        if (!submit) return;
        submit.disabled = !file;
        /* One filled button per screen (A5): the import button is outlined until a file is chosen, then red. */
        const ready = submit.getAttribute('data-ready-class');
        if (ready) {
            submit.classList.toggle(ready, !!file);
            submit.classList.toggle('button-secondary', !file);
        }
    });

    /* --- restore (E3, A4) --- */

    /* The backup waiting for "Replace my data": checked bytes and what they hold. */
    let staged = null;

    function newToken() {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }

    /** Checks bytes and keeps them for the confirm step; returns an error message or ''. */
    function stage(bytes, source, label, scope) {
        const info = DB.inspectBackup(bytes);
        if (!info.ok) {
            staged = null;
            return info.error || 'That file is not an Ushering Ministry backup.';
        }
        staged = { token: newToken(), bytes, info, source, label, scope, at: Date.now() };
        revealPreview = true;
        return '';
    }

    function stagedFor(scope, token) {
        if (!staged || staged.scope !== scope || Date.now() - staged.at > STAGE_MS) return null;
        if (token !== undefined && staged.token !== token) return null;
        return staged;
    }

    /*
     * 1.43: with the shared schedule on (online, more than one leader), a restore is sent to every phone and what the backup
     * lacks is deleted there too, so the page says so. Read from storage: it must also work before anyone is signed in.
     */
    const EVERYONE = 'The shared schedule changes too: the other leaders and the ushers get this data.';

    window.App.sharesSchedule = sharesSchedule;
    function sharesSchedule() {
        try {
            if (localStorage.getItem('ushering-online-enabled') !== '1') return false;
            for (let i = 0; i < localStorage.length; i += 1) {
                const key = localStorage.key(i);
                if (key.startsWith('ushering-online-data-init:') && localStorage.getItem(key) === '1') return true;
            }
        } catch (_) { /* no storage */ }
        return false;
    }

    /** A copy without members, such as the first automatic copy of a new phone, would empty the shared schedule for everyone. */
    function wouldEmptyShared(info) {
        return !info.counts.members && sharesSchedule() && Number(DB.value('SELECT COUNT(*) FROM members')) > 0;
    }

    function previewHtml(stageInfo, action) {
        const info = stageInfo.info;
        const c = info.counts;
        const blocked = wouldEmptyShared(info);
        const summary = `This backup has ${count(c.members, 'member')}, ${count(c.events, 'event')}${info.lastChange ? `, last change ${fmt(info.lastChange, 'short')}` : ''}.`;
        const users = info.users || [];
        const signIn = users.length
            ? `After restoring, sign in with the username and password saved in this backup (${users.join(', ')}).`
            : 'After restoring, sign in with the username and password saved in this backup.';
        return `
    <section class="card restore-preview" id="restore-preview" aria-labelledby="preview-heading">
        <h2 class="card-heading" id="preview-heading">Check before you restore</h2>
        <p class="restore-source">${icon(stageInfo.source === 'daily' ? 'clock' : 'note')}<span>${esc(stageInfo.label)}</span></p>
        <p class="restore-summary"><strong>${esc(summary)}</strong></p>
        ${statGrid('What the backup holds', [stat(c.members, 'Members'), stat(c.events, 'Events'), stat(c.assignments, 'Assignments'), stat(c.attendance, 'Attendance')])}
        ${blocked ? `<div class="notice-danger restore-everyone">
            <p class="notice-title">This copy has no members</p>
            <p>Restoring it would empty the shared schedule for everyone, so it can’t be used while the schedule is shared.</p>
        </div>` : `${sharesSchedule() ? `<div class="notice-danger restore-everyone">
            <p class="notice-title">This is not only for this computer</p>
            <p>${esc(EVERYONE)}</p>
        </div>` : ''}
        <div class="notice-warn">
            <p class="notice-title">Your sign-in will change</p>
            <p>${esc(signIn)}</p>
        </div>
        <p class="restore-note">Everything on this computer now is replaced. A copy of your current data is kept first, so you can undo the restore.</p>`}
        <div class="form-actions">
            ${blocked ? '' : `<form method="post" data-action="${action}">
                <input type="hidden" name="action" value="restore">
                <input type="hidden" name="token" value="${esc(stageInfo.token)}">
                <button type="submit" class="button-danger" data-busy-label="Restoring…">Replace my data</button>
            </form>`}
            <form method="post" data-action="${action}">
                <input type="hidden" name="action" value="cancel_restore">
                <button type="submit" class="button-secondary" data-busy-label="Cancelling…">Cancel</button>
            </form>
        </div>
    </section>`;
    }

    /** The before-restore copy, when it belongs to the latest restore (so Undo puts back the right data). */
    async function undoableRestore() {
        const marker = storageJson(RESTORE_KEY);
        if (!marker || typeof marker.at !== 'number') return null;
        const info = await DB.copyInfo(BEFORE_RESTORE);
        if (!info.exists || !info.modified || Math.abs(info.modified - (marker.copyAt || 0)) > 5000) return null;
        return marker;
    }

    function undoHtml(marker, action) {
        const imported = marker.kind === 'import';
        const what = imported ? 'You imported an SQL export' : 'You restored a backup';
        const undoLabel = imported ? 'Undo import' : 'Undo restore';
        return `
    <div class="notice-warn undo-restore" id="undo-restore">
        <p class="notice-title">${esc(what)} ${esc(whenText(marker.at))}</p>
        <p>${esc(undoLabel)} puts back the data you had before. Changes made since then would be lost.</p>
        <div class="notice-actions">
            <form method="post" data-action="${action}" data-confirm="Put back the data you had before? Changes made since then will be lost.${sharesSchedule() ? ` ${esc(EVERYONE)}` : ''}" data-confirm-title="${esc(undoLabel)}?" data-confirm-ok="${esc(undoLabel)}" data-confirm-danger>
                <input type="hidden" name="action" value="undo_restore">
                <button type="submit" class="button-secondary" data-busy-label="Restoring…">${icon('undo')}<span class="button-label">${esc(undoLabel)}</span></button>
            </form>
            <button type="button" class="button-ghost" data-restore-keep>Keep this data</button>
        </div>
    </div>`;
    }

    /* "Keep this data": the Undo offer goes away (the copy itself stays until the next restore). */
    document.addEventListener('click', (event) => {
        const keep = event.target instanceof Element ? event.target.closest('[data-restore-keep]') : null;
        if (!keep) return;
        storageSet(RESTORE_KEY, null);
        const notice = keep.closest('#undo-restore');
        if (notice) notice.remove();
        toast('Kept the restored data.', 'success');
    });

    /* After a backup is chosen, bring "Check before you restore" into view (the page keeps its scroll position). */
    let revealPreview = false;

    document.addEventListener('ushering-render', () => {
        if (!revealPreview) return;
        revealPreview = false;
        const preview = document.getElementById('restore-preview');
        if (!preview) return;
        requestAnimationFrame(() => requestAnimationFrame(() => {
            preview.scrollIntoView({ block: 'start' });
            const heading = preview.querySelector('#preview-heading');
            if (heading) {
                heading.setAttribute('tabindex', '-1');
                heading.focus({ preventScroll: true });
            }
        }));
    });

    /**
     * A file that can't be restored or imported throws a plain Error whose
     * message the page shows (bad SQL, records that point to missing data,
     * not a backup, an SQLite constraint). Those are handled, so they are not
     * logged; a TypeError or anything else unexpected still is.
     */
    function logUnexpected(error) {
        if (!(error instanceof Error) || error.constructor !== Error) console.error(error);
    }

    /** The plain-language reason a restore or import failed. */
    function failureText(error, fallback) {
        if (!(error instanceof Error) || error.constructor !== Error || !error.message) return fallback;
        return typeof DB.humanizeError === 'function' ? DB.humanizeError(error) : error.message;
    }

    /**
     * Keeps a copy of the current data, then runs swap(). Returns an error
     * message or ''; `fallback` is the message for an unexpected error.
     */
    async function replaceData(swap, kind, label, fallback) {
        const copied = await DB.saveCopy(BEFORE_RESTORE);
        if (!copied) return "A copy of your current data couldn't be kept, so nothing was replaced. Free up some storage on this computer and try again.";
        const info = await DB.copyInfo(BEFORE_RESTORE);
        try {
            await swap();
        } catch (error) {
            logUnexpected(error);
            return failureText(error, fallback || 'The data could not be replaced. Nothing was changed.');
        }
        storageSet(RESTORE_KEY, JSON.stringify({ at: Date.now(), copyAt: info.modified || Date.now(), kind, label }));
        return '';
    }

    async function undoRestore() {
        const bytes = await DB.loadCopy(BEFORE_RESTORE);
        if (!bytes) return 'The copy from before the restore could not be found.';
        try {
            DB.restoreBytes(bytes);
        } catch (error) {
            logUnexpected(error);
            return failureText(error, 'The copy could not be opened.');
        }
        storageSet(RESTORE_KEY, null);
        return '';
    }

    /** The signed-in leader's sign-in as it is now, taken before the data is replaced. */
    function signInNow() {
        const current = Session.user;
        if (!current) return null;
        return DB.one('SELECT id, username, password_hash FROM users WHERE id = :id', { id: current.id }) || null;
    }

    /**
     * After the data was replaced under a signed-in leader: they stay signed
     * in only when the new data has the same account with the same username
     * and password (so a restored file can't open someone else's data), else
     * they are signed out and sign in with the new data's details. Returns
     * true when still signed in.
     */
    function settleSession(before) {
        if (!Session.user) return false;
        const user = before ? DB.one('SELECT id, username, full_name, password_hash FROM users WHERE id = :id', { id: before.id }) : null;
        if (user && user.username === before.username && user.password_hash === before.password_hash) {
            Session.login({ id: user.id, username: user.username, full_name: user.full_name });
            return true;
        }
        Session.logout();
        return false;
    }

    function firstUsername() {
        return DB.value('SELECT username FROM users ORDER BY is_active DESC, id LIMIT 1') || '';
    }

    /** 1.51: with one password, the password stays the one of the online account, also after a restore. */
    const signInWith = (which) => (window.App.OnePassword.user() ? 'Sign in with the password of your online account.' : `Sign in with the username and password ${which}.`);

    function signInAgain(message) {
        setFlash('success', message);
        const username = firstUsername();
        return redirect('auth/login' + (username ? '?username=' + encodeURIComponent(username) : ''));
    }

    async function dailyCopyRow() {
        const info = await DB.copyInfo('daily');
        if (!info.exists) {
            return `
            <li><div class="dash-row">
                <span class="dash-row-icon">${icon('clock')}</span>
                <span class="dash-row-text"><span class="dash-row-title">No automatic copy yet</span>
                    <span class="dash-row-meta">Made once a day, the first time you change something</span></span>
            </div></li>`;
        }
        return `
            <li><form method="post" data-action="backup/index" class="list-form">
                <input type="hidden" name="action" value="inspect_daily">
                <button type="submit" class="dash-row" data-busy-label="Opening…">
                    <span class="dash-row-icon">${icon('clock')}</span>
                    <span class="dash-row-text"><span class="dash-row-title button-label">Automatic copy: ${esc(whenText(info.modified))}</span>
                        <span class="dash-row-meta">Go back to your data as it was then</span></span>
                    ${icon('chevron')}
                </button>
            </form></li>`;
    }

    route('backup/index', async ({ post }) => {
        let problem = '';
        let importProblem = '';

        if (post) {
            const action = post.action;
            if (action === 'inspect') {
                const file = post.backup_file;
                if (!isFile(file)) {
                    problem = 'Choose a backup file first.';
                } else {
                    try {
                        problem = stage(await readFileBytes(file), 'file', `File: ${file.name}`, 'backup');
                    } catch (error) {
                        console.error(error);
                        problem = 'That file could not be read. Try choosing it again.';
                    }
                }
            } else if (action === 'inspect_daily') {
                const info = await DB.copyInfo('daily');
                const bytes = info.exists ? await DB.loadCopy('daily') : null;
                problem = bytes ? stage(bytes, 'daily', `The automatic copy from ${whenText(info.modified)}`, 'backup') : 'The automatic copy could not be opened.';
            } else if (action === 'cancel_restore') {
                staged = null;
            } else if (action === 'restore') {
                const ready = stagedFor('backup', post.token);
                if (!ready) {
                    problem = 'That restore is no longer ready. Choose the backup again.';
                } else if (wouldEmptyShared(ready.info)) {
                    problem = 'This copy has no members. Restoring it would empty the shared schedule for everyone.';
                } else {
                    const before = signInNow();
                    problem = await replaceData(() => DB.restoreBytes(ready.bytes), ready.source, ready.label);
                    if (!problem) {
                        staged = null;
                        if (!settleSession(before)) return signInAgain('Backup restored. ' + signInWith('saved in the backup'));
                        setFlash('success', 'Backup restored. Your data now matches the backup.');
                        return redirect('backup/index');
                    }
                }
            } else if (action === 'undo_restore') {
                const before = signInNow();
                problem = await undoRestore();
                if (!problem) {
                    if (!settleSession(before)) return signInAgain('Restore undone. ' + signInWith('you had before'));
                    setFlash('success', 'Restore undone. Your data is back to how it was before.');
                    return redirect('backup/index');
                }
            } else if (action === 'import_sql') {
                const file = post.backup_file;
                if (!isFile(file)) {
                    importProblem = 'Choose the SQL export first.';
                } else {
                    let text = null;
                    try {
                        text = await readFileText(file);
                    } catch (error) {
                        console.error(error);
                        importProblem = 'That file could not be read. Try choosing it again.';
                    }
                    if (text !== null) {
                        let counts = null;
                        const before = signInNow();
                        const failed = await replaceData(() => { counts = DB.importMysqlDump(text); }, 'import', `File: ${file.name}`, 'Something unexpected went wrong.');
                        if (failed) {
                            importProblem = counts === null ? 'The SQL file could not be imported. Nothing was changed. ' + failed : failed;
                        } else {
                            staged = null;
                            const message = `Imported ${counts.members} members, ${counts.events} events, ${counts.assignments} assignments, ${counts.availability} availability and ${counts.attendance} attendance records from the MySQL export.`;
                            if (!settleSession(before)) return signInAgain(message + ' Sign in with an account from the export.');
                            setFlash('success', message);
                            return redirect('backup/index');
                        }
                    }
                }
            }
        }

        const counts = DB.one(`
            SELECT (SELECT COUNT(*) FROM members) AS members, (SELECT COUNT(*) FROM events) AS events,
                   (SELECT COUNT(*) FROM assignments) AS assignments, (SELECT COUNT(*) FROM attendance) AS attendance
        `);
        const preview = stagedFor('backup');
        const undo = await undoableRestore();

        return layout('Backup & restore', `
    <div class="page-header"><h1>Backup &amp; restore</h1><p class="page-desc">${sharesSchedule() ? 'The shared schedule is also online. A backup is a copy you can go back to if something goes wrong.' : 'All ministry data is kept only on this computer. Keep a recent backup somewhere safe.'}</p></div>
    ${undo && !preview ? undoHtml(undo, 'backup/index') : ''}
    ${preview ? previewHtml(preview, 'backup/index') : ''}
    <section class="card backup-card" aria-label="Back up">
        ${backupStatusHtml()}
        <div class="backup-actions">
            <button type="button" class="button button-block" data-backup-share>${icon('share')}<span class="button-label">Share backup</span></button>
            <button type="button" class="button-secondary button-block" data-backup-save data-download-backup>${icon('backup')}<span class="button-label">Save to a file</span></button>
        </div>
        <p class="form-help">${count(counts.members, 'member')}, ${count(counts.events, 'event')}, ${count(counts.assignments, 'assignment')} and ${count(counts.attendance, 'attendance record')}.</p>
    </section>
    <section class="restore-section" aria-labelledby="restore-heading">
        <div class="dash-section-head"><h2 id="restore-heading">Restore</h2></div>
        ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
        <ul class="card dash-rows restore-options">
            <li><form method="post" data-action="backup/index" class="list-form">
                <input type="hidden" name="action" value="inspect">
                <label class="dash-row file-pick">
                    <span class="dash-row-icon">${icon('upload')}</span>
                    <span class="dash-row-text"><span class="dash-row-title">Restore a backup file</span>
                        <span class="dash-row-meta">You’ll see what’s in it before anything changes</span></span>
                    ${icon('chevron')}
                    <input type="file" id="backup_file" name="backup_file" data-autosubmit>
                </label>
            </form></li>
            ${await dailyCopyRow()}
            <li><details class="online-fold import-card"${importProblem ? ' open' : ''}>
                <summary class="dash-row">
                    <span class="dash-row-icon">${icon('upload')}</span>
                    <span class="dash-row-text"><span class="dash-row-title">Import from the old system</span>
                        <span class="dash-row-meta">Only for data from the PHP version</span></span>
                    ${icon('chevron')}
                </summary>
                <div class="online-fold-body">
                    <p>Replaces everything on this computer with a database export from phpMyAdmin (Export → SQL). A copy of your current data is kept first.</p>
                    ${importProblem ? `<div class="notice-danger" role="alert"><p>${esc(importProblem)}</p></div>` : ''}
                    <form method="post" data-action="backup/index" data-confirm="Replace all data on this computer with the contents of the SQL export?${sharesSchedule() ? ` ${esc(EVERYONE)}` : ''}" data-confirm-title="Replace your data?" data-confirm-ok="Replace my data" data-confirm-danger data-busy-label="Importing…">
                        <input type="hidden" name="action" value="import_sql">
                        <label class="button-secondary button-block file-pick">${icon('upload')}<span class="button-label">Choose the SQL export</span><input type="file" id="sql_file" name="backup_file"></label>
                        <div class="form-actions"><button type="submit" class="button-secondary" data-needs-file data-ready-class="button-danger" disabled data-busy-label="Importing…">Import SQL export</button></div>
                    </form>
                </div>
            </details></li>
        </ul>
    </section>`);
    });

    /* --- restore without signing in (A4) --- */

    /* The signed-out screen from pages-account.js (pink band, Back arrow). */
    function publicPage(title, content) {
        if (typeof window.App.recoveryPage === 'function') return window.App.recoveryPage(title, content, 'auth/forgot');
        document.title = `${title} — Ushering Ministry`;
        document.body.className = 'recovery-page';
        return `<div class="recovery-screen"><main class="recovery-main" id="main-content">${content}</main></div>`;
    }

    route('auth/restore', async ({ post }) => {
        if (Session.user) return redirect('backup/index');
        let problem = '';
        if (post) {
            const action = post.action;
            if (action === 'inspect') {
                const file = post.backup_file;
                if (!isFile(file)) {
                    problem = 'Choose a backup file first.';
                } else {
                    try {
                        problem = stage(await readFileBytes(file), 'file', `File: ${file.name}`, 'public');
                    } catch (error) {
                        console.error(error);
                        problem = 'That file could not be read. Try choosing it again.';
                    }
                }
            } else if (action === 'cancel_restore') {
                staged = null;
            } else if (action === 'restore') {
                const ready = stagedFor('public', post.token);
                if (!ready) {
                    problem = 'That restore is no longer ready. Choose the backup again.';
                } else if (wouldEmptyShared(ready.info)) {
                    problem = 'This copy has no members. Restoring it would empty the shared schedule for everyone.';
                } else {
                    problem = await replaceData(() => DB.restoreBytes(ready.bytes), ready.source, ready.label);
                    if (!problem) {
                        staged = null;
                        return signInAgain('Backup restored. ' + signInWith('saved in the backup'));
                    }
                }
            } else if (action === 'undo_restore') {
                problem = await undoRestore();
                if (!problem) return signInAgain('Restore undone. ' + signInWith('you had before'));
            }
        }

        const preview = stagedFor('public');
        const undo = await undoableRestore();
        return publicPage('Restore a backup file', `
            <h1 class="recovery-title">Restore a backup file</h1>
            <p class="recovery-lead">Use a backup you shared or saved from this app. The data on this computer, and the username and password, become the backup's.</p>
            ${problem ? `<div class="notice-danger" role="alert"><p>${esc(problem)}</p></div>` : ''}
            ${undo && !preview ? undoHtml(undo, 'auth/restore') : ''}
            ${preview ? previewHtml(preview, 'auth/restore') : `
            <form method="post" data-action="auth/restore" class="restore-pick">
                <input type="hidden" name="action" value="inspect">
                <label class="button button-block file-pick">${icon('upload')}<span class="button-label">Choose a backup file</span><input type="file" id="backup_file" name="backup_file" data-autosubmit></label>
            </form>
            <p class="form-help">You'll see what's in the file before anything changes, and a copy of the data on this computer is kept first.</p>`}
            <p class="recovery-foot"><a class="button-ghost button-block" href="#/auth/forgot" data-back>Other ways back in</a></p>`);
    }, { public: true });

    Object.assign(window.App, { exportResult, readFileText: window.App.readFileText || readFileText });
})();
