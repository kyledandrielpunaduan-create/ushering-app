/*
 * 1.13 Fair rotation (replaces the 1.9 points helper). It follows the Director's rules
 * from the rotation record, in this order:
 *
 *   1. Only active members who did not say they can't come. A member who has not
 *      answered can be suggested, marked "Ask first" (the leader asks, then assigns).
 *   2. The Director's own picks always win: the helper only fills spots that are open.
 *   3. A new member who has not served yet comes first.
 *   4. Then whoever has waited longest since they last served.
 *   5. Same wait: fewer serves first.
 *   6. At least 3 weeks of rest after a duty. Someone with less rest is only suggested
 *      after everyone rested, with a warning.
 *   7. Every pair is one new member + one experienced member.
 *   8. Not the same post as last time; better a post they have not done yet.
 *   9. Pairs change, so everyone gets to know each other.
 *  10. Try to have brothers in the line-up, for carrying the chairs.
 *
 * Exceptions: someone who was Absent, said they couldn't come, or was replaced at a
 * recent service did not serve (it doesn't count) and goes first next time.
 *
 * Rules 1-6 make the queue ("next in line"); rules 7-10 decide who goes to which post.
 * Everything runs on this phone with the app's own data (free, no internet). It only
 * suggests: the leader still picks. The numbers below are easy to change.
 */
(function () {
    'use strict';

    const App = window.App;

    const RULES = {
        restDays: 21,          // rule 6: 3 weeks
        newMaxServes: 1,       // "new" = served at most this many times
        missDays: 14,          // a miss this recent (and after the last serve) goes first
        deadlineHour: 0,       // Kyle, Dec 22: from 12:00 AM of the service day until it starts, the member finds a proxy
        brothersWanted: 2,     // rule 10: brothers wanted in a full line-up
        cost: {                // rules 7-10, for placing people in posts (lower is better)
            pairBothNew: 200,
            pairBothExperienced: 120,
            sameAsLastPost: 60,
            newPost: -10,
            pairedBefore: 8,
            noBrotherInPair: 2,
        },
    };

    const DAY = 86400000;
    function days(fromIso, toIso) {
        const a = Date.parse(String(fromIso).slice(0, 10) + 'T00:00:00Z');
        const b = Date.parse(String(toIso).slice(0, 10) + 'T00:00:00Z');
        return Math.round((b - a) / DAY);
    }
    function weeksText(n) {
        if (n < 7) return n <= 1 ? 'a day' : `${n} days`;
        const w = Math.round(n / 7);
        return w === 1 ? 'a week' : `${w} weeks`;
    }
    const short = (iso) => (App.formatDate ? App.formatDate(iso, 'short') : iso);

    /**
     * What everyone did, as seen from this event: per member {served, last, lastRole,
     * roles:Set, near:[dates], missed:date|null, partners:Map}.
     */
    function history(event) {
        const D = event.event_date;
        /* A duty counts as served unless the member was marked Absent or Excused. An
           Assigned duty at a past service with no mark counts, as in the rotation record. */
        const duties = DB.all(`
            SELECT a.member_id, a.event_id, a.event_role_id, e.event_date, er.role_id
            FROM assignments a
            INNER JOIN events e ON e.id = a.event_id
            INNER JOIN event_roles er ON er.id = a.event_role_id
            LEFT JOIN attendance t ON t.event_id = a.event_id AND t.member_id = a.member_id
            WHERE a.event_id <> :id AND e.status <> 'Cancelled'
              AND a.status IN ('Assigned', 'Served')
              AND (t.status IS NULL OR t.status IN ('Present', 'Late'))
            ORDER BY e.event_date ASC, a.id ASC
        `, { id: event.id });
        const misses = DB.all(`
            SELECT member_id, event_date FROM (
                SELECT t.member_id, e.event_date FROM attendance t INNER JOIN events e ON e.id = t.event_id
                 WHERE t.status = 'Absent' AND e.status <> 'Cancelled'
                UNION ALL
                SELECT v.member_id, e.event_date FROM availability v INNER JOIN events e ON e.id = v.event_id
                 WHERE v.status = 'Unavailable' AND e.status <> 'Cancelled'
                UNION ALL
                SELECT a.member_id, e.event_date FROM assignments a INNER JOIN events e ON e.id = a.event_id
                 WHERE a.status IN ('Replaced', 'Did Not Serve') AND e.status <> 'Cancelled'
            ) WHERE event_date < :d AND event_date >= date(:d, '-${RULES.missDays} days')
        `, { d: D });

        const by = new Map();
        const get = (id) => {
            if (!by.has(id)) by.set(id, { served: 0, last: null, lastRole: null, roles: new Set(), near: [], missed: null, partners: new Map() });
            return by.get(id);
        };
        const crews = new Map();
        duties.forEach((d) => {
            const h = get(d.member_id);
            if (Math.abs(days(d.event_date, D)) < RULES.restDays) h.near.push(d.event_date);
            if (d.event_date < D) {
                h.served += 1;
                h.last = d.event_date;
                h.lastRole = d.role_id;
                h.roles.add(d.role_id);
                if (!crews.has(d.event_role_id)) crews.set(d.event_role_id, []);
                crews.get(d.event_role_id).push(d.member_id);
            }
        });
        crews.forEach((ids) => ids.forEach((a) => ids.forEach((b) => {
            if (a !== b) { const p = get(a).partners; p.set(b, (p.get(b) || 0) + 1); }
        })));
        misses.forEach((m) => {
            const h = get(m.member_id);
            if ((!h.last || m.event_date > h.last) && (!h.missed || m.event_date > h.missed)) h.missed = m.event_date;
        });
        return { get, D };
    }

    function loadEvent(eventId) {
        return DB.one('SELECT id, event_date FROM events WHERE id = :id', { id: eventId });
    }

    /** The queue for this event (rules 1-6), best first. */
    function queue(event, hist) {
        const rows = DB.all(`
            SELECT m.id, m.full_name, m.member_code, m.phone, m.gender,
                   (SELECT p.updated_at FROM member_photos p WHERE p.member_id = m.id) AS photo_updated_at,
                   av.status AS answer
            FROM members m
            LEFT JOIN availability av ON av.member_id = m.id AND av.event_id = :event_id
            WHERE m.status = 'Active'
              AND (av.status IS NULL OR av.status = 'Available')
              AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.event_id = :event_id AND a.member_id = m.id AND a.status IN ('Assigned', 'Served'))
        `, { event_id: event.id });

        const list = rows.map((m) => {
            const h = hist.get(m.id);
            const reasons = [];
            const warnings = [];
            const rested = h.near.length === 0;
            if (h.missed) reasons.push(`Missed ${short(h.missed)}: goes first`);
            if (!h.served) reasons.push('New: hasn’t served yet');
            else reasons.push(`Last served ${weeksText(Math.max(0, days(h.last, event.event_date)))} ago · ${h.served}×`);
            reasons.push(m.answer === 'Available' ? 'Available' : 'Ask first');
            if (!rested) {
                const closest = h.near.slice().sort((a, b) => Math.abs(days(a, event.event_date)) - Math.abs(days(b, event.event_date)))[0];
                const gap = Math.abs(days(closest, event.event_date));
                const w = gap === 0 ? `Also serving ${short(closest)}` : `Only ${weeksText(gap)} from the ${short(closest)} duty (3 weeks needed)`;
                reasons.push(w);
                warnings.push(w);
            }
            return Object.assign({}, m, {
                served: h.served, last_date: h.last, lastRole: h.lastRole, roles: h.roles, partners: h.partners,
                missed: h.missed, rested, isNew: h.served <= RULES.newMaxServes, reasons, warnings,
            });
        });
        list.sort((a, b) => (b.rested - a.rested)
            || ((b.missed ? 1 : 0) - (a.missed ? 1 : 0))
            || ((a.served ? 1 : 0) - (b.served ? 1 : 0))
            || (a.last_date || '').localeCompare(b.last_date || '')
            || (a.served - b.served)
            || ((b.answer === 'Available') - (a.answer === 'Available'))
            || a.full_name.localeCompare(b.full_name));
        list.forEach((m, i) => { m.score = list.length - i; m.place = i + 1; });
        return list;
    }

    function finish(m) {
        const good = m.reasons.filter((r) => !m.warnings.includes(r));
        return Object.assign(m, { good });
    }

    /** Post and pair notes for one person (rules 7-9). */
    function postNotes(m, roleId, roleName, mates) {
        const extra = [];
        const warn = [];
        if (roleId) {
            if (m.lastRole === roleId) warn.push(`Did ${roleName} last time`);
            else if (!m.roles.has(roleId)) extra.push(`Hasn’t done ${roleName} yet`);
        }
        (mates || []).forEach((p) => {
            if (p.isNew === m.isNew) warn.push(m.isNew ? `Both new with ${p.full_name}` : `Both experienced with ${p.full_name}`);
            else extra.push('New + experienced pair');
            if (m.partners.get(p.id)) warn.push(`Paired with ${p.full_name} before`);
        });
        return { extra, warn };
    }

    /** People already in a post, with what the pair rules need. */
    function occupants(eventRoleId, hist) {
        return DB.all(`SELECT m.id, m.full_name, m.gender FROM assignments a INNER JOIN members m ON m.id = a.member_id
                       WHERE a.event_role_id = :id AND a.status IN ('Assigned', 'Served')`, { id: eventRoleId })
            .map((p) => { const h = hist.get(p.id); return Object.assign(p, { isNew: h.served <= RULES.newMaxServes, partners: h.partners }); });
    }

    /**
     * Everyone who could take a spot in this event's post (eventRoleId may be null for
     * "any post"), in queue order: [{ id, full_name, member_code, phone, photo_updated_at,
     * answer, score, place, reasons, good, warnings }].
     * leavingId = who is being replaced (1.21.1): not a partner of the one who comes in.
     */
    function rank(eventId, eventRoleId, leavingId) {
        const event = loadEvent(eventId);
        if (!event) return [];
        const hist = history(event);
        const list = queue(event, hist);
        let roleId = null;
        let roleName = '';
        let mates = [];
        if (eventRoleId) {
            const r = DB.one('SELECT er.role_id, r.role_name FROM event_roles er INNER JOIN roles r ON r.id = er.role_id WHERE er.id = :id', { id: eventRoleId });
            if (r) { roleId = r.role_id; roleName = r.role_name; }
            mates = occupants(eventRoleId, hist).filter((p) => Number(p.id) !== Number(leavingId));
        }
        return list.map((m) => {
            const n = postNotes(m, roleId, roleName, mates);
            m.reasons = m.reasons.concat(n.extra, n.warn);
            m.warnings = m.warnings.concat(n.warn);
            return finish(m);
        });
    }

    /** Cost of a post's final crew (rules 7-10); lower is better. */
    function crewCost(crew, roleId) {
        const C = RULES.cost;
        let cost = 0;
        crew.forEach((m) => {
            if (!m.placed) return;
            if (m.lastRole === roleId) cost += C.sameAsLastPost;
            else if (!m.roles.has(roleId)) cost += C.newPost;
        });
        for (let i = 0; i < crew.length; i++) {
            for (let j = i + 1; j < crew.length; j++) {
                const a = crew[i];
                const b = crew[j];
                if (!a.placed && !b.placed) continue;
                if (a.isNew && b.isNew) cost += C.pairBothNew;
                else if (!a.isNew && !b.isNew) cost += C.pairBothExperienced;
                cost += C.pairedBefore * (a.partners.get(b.id) || 0);
            }
        }
        if (crew.length >= 2 && crew.some((m) => m.placed) && !crew.some((m) => m.gender === 'Male')) cost += C.noBrotherInPair;
        return cost;
    }

    /** Puts the chosen people in the open spots with the lowest total cost. */
    function arrange(posts, people) {
        const slots = [];
        posts.forEach((p, pi) => { for (let i = 0; i < p.open; i++) slots.push(pi); });
        const n = Math.min(slots.length, people.length);
        const total = (assign) => posts.reduce((sum, p, pi) => sum + crewCost(p.current.concat(assign[pi] || []), p.roleId), 0);
        let best = null;
        let bestCost = Infinity;
        if (people.length <= 9) {
            /* Every way to fill the spots (people in the same post in queue order, so each crew once). */
            const pick = new Array(slots.length).fill(-1);
            const used = new Array(people.length).fill(false);
            const walk = (s, filled) => {
                if (filled === n || s === slots.length) {
                    if (filled < n) return;
                    const assign = posts.map(() => []);
                    pick.forEach((pi, si) => { if (pi >= 0) assign[slots[si]].push(people[pi]); });
                    const c = total(assign);
                    if (c < bestCost) { bestCost = c; best = assign; }
                    return;
                }
                const prev = s > 0 && slots[s - 1] === slots[s] ? pick[s - 1] : -1;
                for (let i = Math.max(0, prev + 1); i < people.length; i++) {
                    if (used[i]) continue;
                    used[i] = true; pick[s] = i;
                    walk(s + 1, filled + 1);
                    used[i] = false; pick[s] = -1;
                }
                if (slots.length - s > n - filled) walk(s + 1, filled);
            };
            walk(0, 0);
        } else {
            /* Larger: start in queue order, then swap two people while it helps. */
            const order = slots.slice(0, n).map((pi, i) => ({ pi, m: people[i] }));
            const build = () => { const a = posts.map(() => []); order.forEach((o) => a[o.pi].push(o.m)); return a; };
            bestCost = total(build());
            let improved = true;
            while (improved) {
                improved = false;
                for (let i = 0; i < order.length; i++) {
                    for (let j = i + 1; j < order.length; j++) {
                        if (order[i].pi === order[j].pi) continue;
                        [order[i].m, order[j].m] = [order[j].m, order[i].m];
                        const c = total(build());
                        if (c < bestCost) { bestCost = c; improved = true; } else [order[i].m, order[j].m] = [order[j].m, order[i].m];
                    }
                }
            }
            best = build();
        }
        return best || posts.map(() => []);
    }

    /**
     * One suggestion for every open spot of the event, post by post in their order,
     * nobody twice: [{ eventRoleId, roleName, member (from rank) | null }].
     */
    function plan(eventId) {
        const event = loadEvent(eventId);
        if (!event) return [];
        const hist = history(event);
        const posts = DB.all(`
            SELECT er.id, er.role_id, er.required_count, r.role_name,
                   (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = er.id AND a.status IN ('Assigned', 'Served')) AS filled
            FROM event_roles er INNER JOIN roles r ON r.id = er.role_id
            WHERE er.event_id = :event_id ORDER BY er.display_order ASC, er.id ASC
        `, { event_id: eventId }).map((p) => ({
            id: p.id, roleId: p.role_id, roleName: p.role_name, open: Math.max(0, p.required_count - p.filled),
            current: occupants(p.id, hist),
        }));
        const open = posts.reduce((s, p) => s + p.open, 0);
        if (!open) return [];
        const q = queue(event, hist);
        const chosen = q.slice(0, open);

        /* Rule 10: brothers in the line-up. The last sisters picked make way for the next rested brothers. */
        const want = Math.min(RULES.brothersWanted, posts.filter((p) => p.open + p.current.length >= 2).length);
        let brothers = posts.reduce((s, p) => s + p.current.filter((m) => m.gender === 'Male').length, 0) + chosen.filter((m) => m.gender === 'Male').length;
        const spare = q.slice(open).filter((m) => m.gender === 'Male' && m.rested);
        for (let i = chosen.length - 1; i >= 0 && brothers < want && spare.length; i--) {
            if (chosen[i].gender === 'Male') continue;
            const b = spare.shift();
            b.reasons.push('Brother, for the chairs');
            chosen[i] = b;
            brothers += 1;
        }
        chosen.forEach((m) => { m.placed = true; });

        const assign = arrange(posts, chosen);
        const out = [];
        posts.forEach((p, pi) => {
            const crew = assign[pi] || [];
            for (let i = 0; i < p.open; i++) {
                const m = crew[i] || null;
                if (m) {
                    const mates = p.current.concat(crew.filter((x) => x !== m));
                    const n = postNotes(m, p.roleId, p.roleName, mates);
                    m.reasons = m.reasons.concat(n.extra, n.warn);
                    m.warnings = m.warnings.concat(n.warn);
                    finish(m);
                }
                out.push({ eventRoleId: p.id, roleName: p.roleName, member: m });
            }
        });
        return out;
    }

    /** The whole queue for an event ("next in line"), for the leader to read. */
    function nextInLine(eventId) {
        const event = loadEvent(eventId);
        if (!event) return [];
        return queue(event, history(event)).map(finish);
    }

    /* The answer deadline (12:00 AM of the service day): from then until the service starts, the member finds their own replacement. */
    const pad = (n) => String(n).padStart(2, '0');
    function deadlineOf(dateIso) {
        return `${String(dateIso).slice(0, 10)} ${pad(RULES.deadlineHour)}:00:00`;
    }
    /** "YYYY-MM-DD HH:MM:SS" (phone time) is at or after the deadline of the service on dateIso. */
    function afterDeadline(dateIso, localDateTime) {
        return !!localDateTime && String(localDateTime) >= deadlineOf(dateIso);
    }
    function nowLocal() {
        const d = new Date();
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    App.Suggest = { rank, plan, nextInLine, rules: RULES, deadlineOf, afterDeadline, nowLocal };
}());
