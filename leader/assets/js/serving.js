/*
 * A member's serving in numbers (1.53). The leader's Member page and what the member sees both come from here, so they
 * always say the same: publishing sends serving/m<id> (serving-core.js shows it in the members' apps).
 * Never sent: the notes on attendance, on a service and on the member, arrival times, and who replaced whom.
 */
(function () {
    'use strict';

    const LIST_MOST = 300;

    const SUMS = `
        SELECT m.id,
            (SELECT COUNT(*) FROM service_records sr WHERE sr.member_id = m.id) AS total_services,
            (SELECT MAX(e.event_date) FROM service_records sr INNER JOIN events e ON e.id = sr.event_id WHERE sr.member_id = m.id) AS last_service_date,
            (SELECT COUNT(*) FROM assignments a WHERE a.member_id = m.id AND a.assignment_type = 'Replacement') AS replacement_count,
            (SELECT COUNT(*) FROM attendance att WHERE att.member_id = m.id AND att.status = 'Absent') AS absent_count,
            (SELECT COUNT(*) FROM attendance att WHERE att.member_id = m.id AND att.status = 'Late') AS late_count
        FROM members m`;

    /** The numbers of one member. */
    const stats = (id) => DB.one(`${SUMS} WHERE m.id = :id`, { id: Number(id) });

    /** Every member's serving, as documents to publish. */
    function addDocs(docs) {
        const lists = new Map();
        const add = (id, key, item) => {
            if (!lists.has(id)) lists.set(id, { list: [], missed: [] });
            const list = lists.get(id)[key];
            if (list.length < LIST_MOST) list.push(item);
        };
        for (const r of DB.all(`
            SELECT sr.member_id, sr.service_type, e.event_type, e.event_date, e.venue, r.role_name, att.status
            FROM service_records sr
            INNER JOIN events e ON e.id = sr.event_id
            LEFT JOIN assignments a ON a.id = sr.assignment_id
            LEFT JOIN event_roles er ON er.id = a.event_role_id
            LEFT JOIN roles r ON r.id = er.role_id
            LEFT JOIN attendance att ON att.event_id = sr.event_id AND att.member_id = sr.member_id
            ORDER BY e.event_date DESC, sr.created_at DESC, sr.id DESC`)) {
            add(r.member_id, 'list', { d: r.event_date, t: r.event_type, v: r.venue || '', r: r.role_name || '', k: r.service_type, s: r.status || '' });
        }
        for (const r of DB.all(`
            SELECT att.member_id, att.status, e.event_type, e.event_date, e.venue
            FROM attendance att INNER JOIN events e ON e.id = att.event_id
            WHERE att.status IN ('Absent', 'Excused')
            ORDER BY e.event_date DESC, att.id DESC`)) {
            add(r.member_id, 'missed', { d: r.event_date, t: r.event_type, v: r.venue || '', r: '', k: '', s: r.status });
        }
        for (const m of DB.all(SUMS)) {
            docs.set('serving/m' + m.id, Object.assign({
                served: Number(m.total_services), replacements: Number(m.replacement_count), absent: Number(m.absent_count), late: Number(m.late_count), last: m.last_service_date || null,
            }, lists.get(m.id) || { list: [], missed: [] }));
        }
    }

    window.App.Serving = { stats, addDocs };
}());
