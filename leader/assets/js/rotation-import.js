/*
 * 1.13 Rotation history import (leader only). Brings in the past duties from the
 * Director's rotation record, so the fair-rotation helper (suggest.js) knows who
 * served, when and where.
 *
 * The record is a private CSV file that only the leader opens on this phone: no names
 * are inside the app itself. It has up to two parts, each starting with its heading row:
 *
 *   pangalan,ibang tawag,kasarian,status          (members; optional)
 *   Perez Juan,Juan,Male,Active
 *
 *   petsa,lugar,post,pangalan,status,pinalitan ni,dahilan   (duties)
 *   2026-07-16,GYM,Before Attendance,Perez Juan,Nag-serve,,
 *
 * English headings work too (name, aliases, gender, status / date, venue, post, name,
 * status, replaced by, reason), and the columns can be in any order. Only duties with
 * status "Nag-serve" (Served) or "Absent" are brought in; anything unconfirmed is left out.
 *
 * Nothing is saved until the leader has checked every name: each person in the file is
 * matched to a member already in the app (same name, a nickname, or a close spelling),
 * or added as a new member, or skipped. Duties already in the app are never changed.
 */
(function () {
    'use strict';

    const App = window.App;
    const { esc, route, layout, setFlash, redirect } = App;
    const icon = (name) => App.icon(name);
    const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
    const pill = (label, tone) => (typeof App.pill === 'function' ? App.pill(label, tone) : `<span class="pill">${esc(label)}</span>`);

    const MEMBER_HEAD = { name: /^(buong\s*)?pangalan$|^(full\s*)?name$/i, aliases: /ibang\s*tawag|nickname|alias/i, gender: /kasarian|gender|sex/i, status: /^(status|active\??)$/i };
    const DUTY_HEAD = { date: /^(petsa|date)$/i, venue: /^(lugar|venue)$/i, post: /^post$/i, name: /^(pangalan|name)$/i, status: /^status$/i, replacedBy: /pinalitan\s*ni|replaced\s*by/i, reason: /dahilan|reason|note/i };
    const NOT_SURE = /^(hindi\s*sigurado|not\s*sure|unknown)?$/i;
    /* Post names in the record that differ from the app's own. */
    const POST_ALIASES = { 'attendance c/o': 'attendance', 'attendance co': 'attendance' };

    /* ------------------------------------------------------------ names */

    function norm(name) {
        return String(name || '').toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9\s-]/g, ' ').replace(/-/g, ' ')
            .replace(/\b(iii|ii|iv|jr|sr)\b/g, ' ')
            .replace(/\s+/g, ' ').trim();
    }

    function lev(a, b) {
        const m = a.length;
        const n = b.length;
        if (!m || !n) return Math.max(m, n);
        let prev = Array.from({ length: n + 1 }, (_, j) => j);
        for (let i = 1; i <= m; i++) {
            const cur = [i];
            for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            prev = cur;
        }
        return prev[n];
    }

    /** How alike two names are, 0..1. Every word of the shorter name starting a word of the other counts as alike. */
    function likeness(a, b) {
        const x = norm(a);
        const y = norm(b);
        if (!x || !y) return 0;
        if (x === y) return 1;
        const ratio = 1 - lev(x, y) / Math.max(x.length, y.length);
        const wx = x.split(' ').filter((w) => w.length > 1);
        const wy = y.split(' ').filter((w) => w.length > 1);
        const [short, long] = wx.length <= wy.length ? [wx, wy] : [wy, wx];
        const prefix = short.length >= 2 && short.every((w) => long.some((v) => v.startsWith(w) || w.startsWith(v)));
        return Math.max(ratio, prefix ? 0.85 : 0);
    }

    /** The member already in the app for a person in the file: { id, how } or null. */
    function findMember(person, members, taken) {
        const keys = [person.name].concat(person.aliases).map(norm).filter(Boolean);
        for (const how of ['same name', 'nickname']) {
            const pool = how === 'same name' ? [norm(person.name)] : keys.slice(1);
            const hit = members.find((m) => !taken.has(m.id) && pool.includes(norm(m.full_name)));
            if (hit) return { id: hit.id, how };
        }
        let best = null;
        members.forEach((m) => {
            if (taken.has(m.id)) return;
            const score = Math.max(...keys.map((k) => likeness(k, m.full_name)));
            if (score >= 0.8 && (!best || score > best.score)) best = { id: m.id, how: 'close spelling', score };
        });
        return best ? { id: best.id, how: best.how } : null;
    }

    /* ------------------------------------------------------------ parse */

    function columns(row, heads) {
        const cells = row.map((c) => String(c || '').trim());
        const map = {};
        for (const [key, re] of Object.entries(heads)) map[key] = cells.findIndex((c) => re.test(c));
        return map;
    }

    function gender(value, notes) {
        const t = String(value || '').trim().toLowerCase();
        if (/^(m|male|lalaki|bro\.?)$/.test(t)) return 'Male';
        if (/^(f|female|babae|sis\.?)$/.test(t)) return 'Female';
        if (/\bbro\b/i.test(notes || '')) return 'Male';
        if (/\bsis\b/i.test(notes || '')) return 'Female';
        return '';
    }

    function memberStatus(value) {
        const t = String(value || '').trim().toLowerCase();
        if (/^(active|oo|yes|aktibo)$/.test(t)) return 'Active';
        if (/^(inactive|hindi|no|left|wala na)$/.test(t)) return 'Inactive';
        return '';
    }

    function dutyKind(value) {
        const t = String(value || '').trim().toLowerCase();
        if (/^(nag-?serve|served|present|late)$/.test(t)) return 'served';
        if (/^absent$/.test(t)) return 'absent';
        return '';
    }

    /**
     * The record as data: { people: [{ key, name, aliases, gender, status }],
     * duties: [{ date, venue, post, key, kind, replacedBy }], left: n (rows left out) }.
     */
    function parse(text) {
        const rows = App.parseCsv(String(text || '').replace(/^\uFEFF/, ''));
        const people = new Map();
        const duties = [];
        let left = 0;
        let mode = '';
        let cols = null;
        const person = (name) => {
            const key = norm(name);
            if (!people.has(key)) people.set(key, { key, name: String(name).trim(), aliases: [], gender: '', status: '' });
            return people.get(key);
        };
        rows.forEach((row) => {
            const first = String(row[0] || '').trim();
            if (!first || first.startsWith('#')) return;
            if (DUTY_HEAD.date.test(first)) { mode = 'duty'; cols = columns(row, DUTY_HEAD); return; }
            if (MEMBER_HEAD.name.test(first)) { mode = 'member'; cols = columns(row, MEMBER_HEAD); return; }
            const cell = (k) => (cols && cols[k] >= 0 ? String(row[cols[k]] || '').trim() : '');
            if (mode === 'member') {
                const name = cell('name');
                if (!name || NOT_SURE.test(name)) return;
                const p = person(name);
                p.aliases = cell('aliases').split(/[;\/]/).map((s) => s.trim()).filter((s) => s && !/^\(?wala\)?$/i.test(s));
                p.gender = gender(cell('gender'), row.join(' '));
                p.status = memberStatus(cell('status'));
            } else if (mode === 'duty') {
                const date = cell('date');
                const name = cell('name');
                const kind = dutyKind(cell('status'));
                if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name || NOT_SURE.test(name) || !kind || !cell('post')) { left += 1; return; }
                person(name);
                const replacedBy = cell('replacedBy');
                duties.push({ date, venue: NOT_SURE.test(cell('venue')) ? '' : cell('venue'), post: cell('post'), key: norm(name), kind, replacedBy: NOT_SURE.test(replacedBy) ? '' : replacedBy });
            }
        });
        /* People named only by a nickname in the duties belong to the member who has it. */
        const list = Array.from(people.values());
        list.forEach((p) => {
            if (p.aliases.length || p.status) return;
            const owner = list.find((o) => o !== p && o.aliases.some((a) => norm(a) === p.key));
            if (owner) {
                duties.forEach((d) => { if (d.key === p.key) d.key = owner.key; });
                people.delete(p.key);
            }
        });
        return { people: Array.from(people.values()), duties, left };
    }

    /* ------------------------------------------------------------ pages */

    function uploadPage(error) {
        return layout('Import rotation history', `
    <div class="page-header">
        <h1>Import rotation history</h1>
        <p class="page-desc">Bring in who served before, from your rotation record, so “Suggest who to assign” follows your fair rotation.</p>
    </div>
    ${error ? `<div class="notice-danger" role="alert"><p>${esc(error)}</p></div>` : ''}
    <section class="card import-help" aria-labelledby="rot-format-heading">
        <h2 class="card-heading" id="rot-format-heading">What the file needs</h2>
        <ul class="import-format">
            <li><strong>Duties:</strong> a part that starts with <code>petsa,lugar,post,pangalan,status</code> (date, venue, post, name, status).</li>
            <li><strong>Members (optional):</strong> a part that starts with <code>pangalan,ibang tawag,kasarian,status</code>, for nicknames, gender and who is still active.</li>
        </ul>
        <p class="muted">Only “Nag-serve” and “Absent” rows are brought in. You check every name before anything is saved, and duties already in the app are not changed. Keep this file private: it has the members’ names.</p>
    </section>
    <form method="post" data-action="rotation/import" class="import-upload">
        <input type="hidden" name="action" value="preview">
        <label class="button button-block import-file">${icon('upload')}<span>Choose the record file</span><input id="rotation_file" type="file" name="record_file" accept=".csv,.txt,text/csv,text/plain" data-csv-input></label>
    </form>
    <details class="card rot-paste">
        <summary>Or paste the text</summary>
        <form method="post" data-action="rotation/import">
            <input type="hidden" name="action" value="preview">
            <div class="field"><label for="rotation_text">Record text</label><textarea id="rotation_text" name="record_text" rows="8" spellcheck="false"></textarea></div>
            <button type="submit" class="button button-block" data-busy-label="Reading…">Check the names</button>
        </form>
    </details>`, { parent: 'members/index', hideTabs: true });
    }

    function members() {
        return DB.all('SELECT id, full_name, gender, status FROM members ORDER BY full_name COLLATE NOCASE');
    }

    /** Each person with the default choice: { p, match, duties, served, absent }. */
    function plan(data) {
        const all = members();
        const taken = new Set();
        return data.people.map((p) => {
            const match = findMember(p, all, taken);
            if (match) taken.add(match.id);
            const own = data.duties.filter((d) => d.key === p.key);
            return { p, match, served: own.filter((d) => d.kind === 'served').length, absent: own.filter((d) => d.kind === 'absent').length, member: match ? all.find((m) => m.id === match.id) : null };
        }).sort((a, b) => (a.match ? 1 : 0) - (b.match ? 1 : 0) || a.p.name.localeCompare(b.p.name));
    }

    function previewPage(data, sourceName) {
        const rows = plan(data);
        const all = members();
        const dates = new Set(data.duties.map((d) => d.date));
        const newCount = rows.filter((r) => !r.match).length;
        const rowHtml = (r, i) => {
            const p = r.p;
            const what = [r.served ? plural(r.served, 'serve') : '', r.absent ? plural(r.absent, 'absence', 'absences') : ''].filter(Boolean).join(' · ') || 'No duties';
            const options = [`<option value="new"${r.match ? '' : ' selected'}>Add as a new member</option>`, '<option value="skip">Skip (leave out)</option>']
                .concat(all.map((m) => `<option value="${m.id}"${r.match && r.match.id === m.id ? ' selected' : ''}>${esc(m.full_name)}${m.status !== 'Active' ? ' (inactive)' : ''}</option>`));
            const note = r.match
                ? (r.match.how === 'same name' ? '' : `Matched by ${r.match.how}. Check it.`)
                : 'Not in the app yet: they will be added as a new member.';
            const statusNote = r.member && p.status && p.status !== r.member.status
                ? `<label class="check rot-status"><input type="checkbox" name="setstatus_${i}" value="${p.status}"${p.status === 'Inactive' ? ' checked' : ''}><span>Mark ${p.status === 'Inactive' ? 'inactive' : 'active'}, as in the record</span></label>` : '';
            const g = p.gender || '';
            return `
            <li class="import-row${note && r.match ? ' is-flagged' : ''}" data-rot-row="${i}">
                <div class="list-row">
                    <span class="list-row-lead import-row-number" aria-hidden="true">${i + 1}</span>
                    <span class="list-row-main">
                        <span class="list-row-title">${esc(p.name)}</span>
                        <span class="list-row-meta">${esc(what)}${p.aliases.length ? ' · also ' + esc(p.aliases.join(', ')) : ''}${p.status ? ' · ' + esc(p.status) : ''}</span>
                        ${note ? `<span class="import-note">${icon('alert')}<span>${esc(note)}</span></span>` : ''}
                    </span>
                    ${r.match ? '' : `<span class="list-row-trail">${pill('New', 'info')}</span>`}
                </div>
                <input type="hidden" name="key_${i}" value="${esc(p.key)}">
                <div class="field rot-choice"><label for="who_${i}">This is</label><select id="who_${i}" name="who_${i}">${options.join('')}</select></div>
                <div class="field rot-gender"${r.match ? ' hidden' : ''}><label for="gender_${i}">If new: gender</label><select id="gender_${i}" name="gender_${i}">
                    <option value="Female"${g === 'Male' ? '' : ' selected'}>Female</option><option value="Male"${g === 'Male' ? ' selected' : ''}>Male</option></select></div>
                ${statusNote}
            </li>`;
        };
        return layout('Import rotation history', `
    <div class="page-header"><h1>Check the names</h1><p class="page-desc">${esc(sourceName || 'Pasted text')}</p></div>
    <p class="import-summary">${esc(plural(data.duties.length, 'duty', 'duties'))} on ${esc(plural(dates.size, 'date'))}, ${esc(plural(rows.length, 'person', 'people'))}.
        ${newCount ? `<strong>${esc(plural(newCount, 'person is', 'people are'))} not in the app yet.</strong>` : 'Everyone was found in the app.'}
        ${data.left ? `${esc(plural(data.left, 'row'))} left out (not confirmed as served or absent).` : ''}</p>
    <form method="post" data-action="rotation/import" class="import-preview rot-preview">
        <input type="hidden" name="action" value="import">
        <input type="hidden" name="data" value="${esc(JSON.stringify(data))}">
        <input type="hidden" name="count" value="${rows.length}">
        <section class="card rot-dates" aria-labelledby="rot-dates-heading">
            <h2 class="card-heading" id="rot-dates-heading">Dates to bring in</h2>
            <p class="muted">Untick a date you are not sure about. Its duties are left out.</p>
            <div class="rot-date-list">${Array.from(dates).sort().map((d) => {
                const n = data.duties.filter((x) => x.date === d).length;
                const venue = (data.duties.find((x) => x.date === d && x.venue) || {}).venue || 'venue not recorded';
                return `<label class="check rot-date"><input type="checkbox" name="dates[]" value="${esc(d)}" checked><span>${esc(App.formatDate ? App.formatDate(d, 'short') : d)} · ${esc(plural(n, 'duty', 'duties'))} · ${esc(venue)}</span></label>`;
            }).join('')}</div>
        </section>
        <h2 class="rot-people-heading">People</h2>
        <ul class="list import-list">${rows.map(rowHtml).join('')}</ul>
        <div class="form-actions">
            <button type="submit" class="button" data-busy-label="Importing…">Import the ticked dates</button>
            <a class="button-secondary" href="#/rotation/import" data-replace>Choose another file</a>
        </div>
        <p class="ops-pick-hint">You can undo the whole import right after.</p>
    </form>`, { parent: 'members/index', hideTabs: true });
    }

    /* ------------------------------------------------------------ save */

    function roleFor(post, made) {
        const key = norm(post);
        const want = POST_ALIASES[String(post).trim().toLowerCase()] || key;
        const roles = DB.all("SELECT id, role_name FROM roles");
        const hit = roles.find((r) => norm(r.role_name) === want) || roles.find((r) => norm(r.role_name) === key);
        if (hit) return hit.id;
        const { lastInsertId } = DB.run("INSERT INTO roles (role_name, category, is_active) VALUES (:n, 'Ushering Post', 1)", { n: String(post).trim() });
        made.roles += 1;
        return lastInsertId;
    }

    function eventFor(date, venue, made) {
        const found = DB.one("SELECT id FROM events WHERE event_date = :d ORDER BY (event_type = 'Thursday Fellowship') DESC, id LIMIT 1", { d: date });
        if (found) return found.id;
        const { lastInsertId } = DB.run(`INSERT INTO events (event_type, event_date, start_time, end_time, venue, status, notes)
            VALUES ('Thursday Fellowship', :d, '17:30:00', '19:00:00', :v, 'Completed', 'From the rotation record')`, { d: date, v: venue || 'Not recorded' });
        made.events += 1;
        return lastInsertId;
    }

    function postFor(eventId, roleId) {
        const found = DB.one('SELECT id FROM event_roles WHERE event_id = :e AND role_id = :r', { e: eventId, r: roleId });
        if (found) return found.id;
        const order = (DB.value('SELECT MAX(display_order) FROM event_roles WHERE event_id = :e', { e: eventId }) || 0) + 1;
        return DB.run('INSERT INTO event_roles (event_id, role_id, required_count, display_order) VALUES (:e, :r, 2, :o)', { e: eventId, r: roleId, o: order }).lastInsertId;
    }

    function save(data, post) {
        const n = Number(post.count) || 0;
        const who = new Map();
        const made = { members: 0, events: 0, roles: 0, served: 0, absent: 0, kept: 0, status: 0, skipped: 0 };
        for (let i = 0; i < n; i++) {
            const key = String(post['key_' + i] || '');
            const p = data.people.find((x) => x.key === key);
            if (!p) continue;
            const choice = String(post['who_' + i] || 'skip');
            if (choice === 'skip') { who.set(key, null); continue; }
            if (choice === 'new') {
                const g = post['gender_' + i] === 'Male' ? 'Male' : 'Female';
                const { lastInsertId } = DB.run(`INSERT INTO members (full_name, gender, status, member_code, notes)
                    VALUES (:n, :g, :s, :c, :notes)`, { n: p.name.slice(0, 150), g, s: p.status || 'Active', c: App.generateMemberCode(), notes: p.aliases.length ? 'Also called: ' + p.aliases.join(', ') : null });
                who.set(key, lastInsertId);
                made.members += 1;
                continue;
            }
            const id = Number(choice);
            if (!DB.value('SELECT id FROM members WHERE id = :id', { id })) { who.set(key, null); continue; }
            who.set(key, id);
            const set = post['setstatus_' + i];
            if (set === 'Active' || set === 'Inactive') {
                DB.run('UPDATE members SET status = :s WHERE id = :id AND status <> :s', { s: set, id });
                made.status += 1;
            }
        }

        const raw = post.dates && typeof post.dates === 'object' ? Object.values(post.dates) : [];
        const keep = new Set(raw.map(String));
        const byDuty = new Map();
        data.duties.filter((d) => keep.has(d.date)).slice().sort((a, b) => a.date.localeCompare(b.date)).forEach((d) => {
            const memberId = who.get(d.key);
            if (!memberId) { made.skipped += 1; return; }
            const eventId = eventFor(d.date, d.venue, made);
            const eventRoleId = postFor(eventId, roleFor(d.post, made));
            if (DB.value('SELECT id FROM assignments WHERE event_id = :e AND member_id = :m LIMIT 1', { e: eventId, m: memberId })) { made.kept += 1; return; }
            const served = d.kind === 'served';
            const { lastInsertId } = DB.run(`INSERT INTO assignments (event_id, event_role_id, member_id, assignment_type, status)
                VALUES (:e, :er, :m, 'Regular', :s)`, { e: eventId, er: eventRoleId, m: memberId, s: served ? 'Served' : 'Assigned' });
            byDuty.set(`${d.date}|${d.key}`, { id: lastInsertId, eventId, eventRoleId, memberId });
            if (!DB.value('SELECT id FROM attendance WHERE event_id = :e AND member_id = :m', { e: eventId, m: memberId })) {
                DB.run('INSERT INTO attendance (event_id, member_id, status, notes) VALUES (:e, :m, :s, :n)', { e: eventId, m: memberId, s: served ? 'Present' : 'Absent', n: 'From the rotation record' });
            }
            if (served) {
                DB.run(`INSERT INTO service_records (event_id, member_id, service_type, assignment_id, notes)
                    VALUES (:e, :m, 'Regular Ushering', :a, 'From the rotation record')`, { e: eventId, m: memberId, a: lastInsertId });
                made.served += 1;
            } else made.absent += 1;
        });
        /* An absence with the person who served instead: the same link "Someone else served…" makes. */
        data.duties.filter((d) => d.kind === 'absent' && d.replacedBy).forEach((d) => {
            const gone = byDuty.get(`${d.date}|${d.key}`);
            const sub = byDuty.get(`${d.date}|${norm(d.replacedBy)}`);
            if (!gone || !sub) return;
            DB.run("UPDATE assignments SET status = 'Replaced' WHERE id = :id", { id: gone.id });
            DB.run("UPDATE assignments SET assignment_type = 'Replacement', replaces_assignment_id = :old WHERE id = :id", { old: gone.id, id: sub.id });
            DB.run("UPDATE service_records SET service_type = 'Replacement' WHERE assignment_id = :id", { id: sub.id });
        });
        /* A post never shows more people than it has room for. */
        DB.run(`UPDATE event_roles SET required_count = (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = event_roles.id AND a.status IN ('Assigned', 'Served'))
                WHERE required_count < (SELECT COUNT(*) FROM assignments a WHERE a.event_role_id = event_roles.id AND a.status IN ('Assigned', 'Served'))`);
        return made;
    }

    /* "If new: gender" only shows while "Add as a new member" is chosen. */
    document.addEventListener('change', (event) => {
        const select = event.target;
        if (!(select instanceof HTMLSelectElement) || !/^who_\d+$/.test(select.name)) return;
        const row = select.closest('[data-rot-row]');
        const g = row && row.querySelector('.rot-gender');
        if (g) g.hidden = select.value !== 'new';
    });

    route('rotation/import', async ({ post }) => {
        if (!post) return uploadPage('');
        const action = post.action || 'preview';
        if (action === 'import') {
            let data = null;
            try { data = JSON.parse(String(post.data || '')); } catch (_) { data = null; }
            if (!data || !Array.isArray(data.people) || !Array.isArray(data.duties)) return uploadPage('The check page was out of date. Choose the file again.');
            App.undoPoint('Import history');
            let made;
            try {
                made = DB.transaction(() => save(data, post));
            } catch (e) {
                console.error(e);
                return uploadPage('The history could not be saved. Nothing was changed.');
            }
            const parts = [`${plural(made.served, 'serve')} and ${plural(made.absent, 'absence', 'absences')} added`];
            if (made.members) parts.push(`${plural(made.members, 'new member')}`);
            if (made.events) parts.push(`${plural(made.events, 'past service')} added`);
            if (made.kept) parts.push(`${plural(made.kept, 'duty', 'duties')} already in the app kept as they were`);
            if (made.status) parts.push(`${plural(made.status, 'status', 'statuses')} updated`);
            if (made.skipped) parts.push(`${plural(made.skipped, 'duty', 'duties')} of skipped people left out`);
            setFlash('success', `History imported: ${parts.join(', ')}.`, { undo: true });
            return redirect('members/index');
        }
        let text = '';
        let name = '';
        const file = post.record_file;
        if (file instanceof File && file.name !== '') {
            try { text = await App.readFileText(file); } catch (_) { return uploadPage('The file could not be read. Please choose it again.'); }
            name = file.name;
        } else {
            text = String(post.record_text || '');
        }
        if (!text.trim()) return uploadPage('Choose the record file, or paste its text.');
        const data = parse(text);
        if (!data.duties.length) return uploadPage('No duties were found. The duties part must start with the heading row “petsa,lugar,post,pangalan,status”.');
        return previewPage(data, name);
    });


    /* ------------------------------------------------ 1.13.1 import fix */

    /*
     * On 2026-12-22 the rotation record was opened in Members > Import from CSV, which takes
     * column 1 as a name: dates and headings became "members", and the record's real names
     * were added as Male without nicknames. This finds that batch (members added in the same
     * second as a member named like a date or a heading) so the leader can remove it.
     */
    const JUNK_SQL = `(full_name GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        OR lower(trim(full_name)) IN ('pangalan', 'petsa', 'buong pangalan', 'ibang tawag', 'kasarian', 'status', 'post', 'lugar', 'dahilan')
        OR full_name LIKE '#%')`;

    function noHistory(id) {
        return !DB.value(`SELECT (SELECT COUNT(*) FROM assignments WHERE member_id = :id) + (SELECT COUNT(*) FROM attendance WHERE member_id = :id)
            + (SELECT COUNT(*) FROM availability WHERE member_id = :id) + (SELECT COUNT(*) FROM service_records WHERE member_id = :id)`, { id });
    }

    function findBadImport() {
        if (!DB.value(`SELECT COUNT(*) FROM members WHERE ${JUNK_SQL}`)) return [];
        const batch = DB.all(`SELECT m.id, m.full_name, m.member_code, m.gender, m.status, m.created_at FROM members m
            WHERE EXISTS (SELECT 1 FROM members j WHERE ${JUNK_SQL.replace(/full_name/g, 'j.full_name')}
                AND abs(julianday(m.created_at) - julianday(j.created_at)) * 86400 <= 5)
            ORDER BY m.id`);
        const ids = new Set(batch.map((b) => b.id));
        const others = DB.all('SELECT id, full_name FROM members').filter((m) => !ids.has(m.id));
        return batch.map((b) => {
            const isJunk = !!DB.value(`SELECT 1 FROM members WHERE id = :id AND ${JUNK_SQL}`, { id: b.id });
            let twin = null;
            if (!isJunk) {
                let best = 0;
                others.forEach((o) => { const l = likeness(b.full_name, o.full_name); if (l >= 0.8 && l > best) { best = l; twin = o.full_name; } });
            }
            return Object.assign(b, { junk: isJunk, twin, safe: noHistory(b.id) });
        });
    }

    function fixPage() {
        const list = findBadImport();
        if (!list.length) {
            return layout('Fix the CSV import', `
    <div class="page-header"><h1>Fix the CSV import</h1></div>
    <div class="notice-success" role="status"><p>Nothing to fix: no member is named like a date or a heading.</p>
        <div class="notice-actions"><a class="button" href="#/members/index" data-replace>See members</a></div></div>`, { parent: 'members/index', hideTabs: true });
        }
        const junk = list.filter((m) => m.junk).length;
        const real = list.length - junk;
        const row = (m) => {
            const meta = [m.member_code, m.gender];
            const note = m.junk ? 'A date or a heading, not a person.'
                : (m.twin ? `Same person as “${m.twin}”, added twice.` : 'Added as Male, with no nickname. Import rotation history adds them again, correctly.');
            return `<li class="import-row${m.safe ? '' : ' is-skipped'}">
                <label class="list-row fix-row">
                    <input type="checkbox" name="ids[]" value="${m.id}"${m.safe ? ' checked' : ' disabled'}>
                    <span class="list-row-main">
                        <span class="list-row-title">${esc(m.full_name)}</span>
                        <span class="list-row-meta">${esc(meta.join(' · '))}</span>
                        <span class="import-note">${icon('alert')}<span>${esc(m.safe ? note : 'Already has duties or answers, so it stays.')}</span></span>
                    </span>
                    <span class="list-row-trail">${m.junk ? pill('Not a person', 'danger') : pill(m.twin ? 'Duplicate' : 'From the record', 'warn')}</span>
                </label></li>`;
        };
        return layout('Fix the CSV import', `
    <div class="page-header"><h1>Fix the CSV import</h1>
        <p class="page-desc">The rotation record went into “Import from CSV”, which made a member of every line. Remove what that import added, then use “Import rotation history”.</p></div>
    <p class="import-summary"><strong>${esc(plural(list.length, 'member'))}</strong> came from that import: ${esc(plural(junk, 'date or heading', 'dates and headings'))}, and ${esc(plural(real, 'name'))} from the record. Members you had before are not listed and are not touched.</p>
    <form method="post" data-action="members/fix_import" class="import-preview fix-import" data-confirm="The ticked members are deleted. You can undo it right after." data-confirm-title="Remove the ticked members?" data-confirm-ok="Remove" data-confirm-danger>
        <ul class="list import-list">${list.map(row).join('')}</ul>
        <div class="form-actions">
            <button type="submit" class="button button-danger" id="fix-remove" data-busy-label="Removing…">${icon('trash')}<span class="button-label">Remove the ticked members</span></button>
            <a class="button-secondary" href="#/members/index">Not now</a>
        </div>
        <p class="ops-pick-hint">Only members with no duties, attendance or answers can be removed. You can undo it right after.</p>
    </form>`, { parent: 'members/index', hideTabs: true });
    }

    route('members/fix_import', ({ post }) => {
        if (!post) return fixPage();
        const raw = post.ids && typeof post.ids === 'object' ? Object.values(post.ids) : (post.ids ? [post.ids] : []);
        const allowed = new Set(findBadImport().filter((m) => m.safe).map((m) => m.id));
        const ids = raw.map(Number).filter((id) => allowed.has(id));
        if (!ids.length) {
            setFlash('error', 'Nothing was removed: tick at least one member.');
            return redirect('members/fix_import');
        }
        App.undoPoint('Fix import');
        DB.transaction(() => ids.forEach((id) => {
            if (!noHistory(id)) return;
            DB.run('DELETE FROM member_photos WHERE member_id = :id', { id });
            DB.run('DELETE FROM members WHERE id = :id', { id });
        }));
        setFlash('success', `Removed ${plural(ids.length, 'member')} that the CSV import added. Next: Members ⋮ > Import rotation history.`, { undo: true });
        return redirect('members/index');
    });

    App.ImportFix = { find: findBadImport, count: () => { try { return findBadImport().length; } catch (_) { return 0; } } };

    App.RotationImport = { parse, likeness, norm };
}());
