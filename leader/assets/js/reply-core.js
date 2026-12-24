/*
 * 1.21: accept or decline a post, and helping to find who takes a declined one (Kyle's rules):
 *   - until 11:59 PM of the day before the service, an assigned member answers "I accept" or "I can't".
 *     Who declines gives a reason (leaders only) and must help look: ask all members in the app, or
 *     suggest a name. The Director chooses the replacement, who may also decline.
 *   - on the service day the member finds the replacement (proxies/, online-proxy.js and app.js).
 *
 * The same file is web/reply.js in the web app (copy it there when it changes). The Android app
 * (online-reply.js) and the web app (app.js) give what differs as env, see create().
 *
 * Firestore
 *   replies/{assignmentId} { assignmentId, eventId, memberId, memberName, date, status: 'accepted'|'declined', reason, suggest, at }
 *   calls/{assignmentId}   { assignmentId, eventId, date, start, eventType, venue, role, memberId, memberName,
 *                            status: 'open'|'cancelled'|'closed', willing: { m<memberId>: { n, at } }, at }
 * An answer to "Can you serve?" counts too, so nobody answers the same thing twice: see dutyState.
 */
(function (root) {
    'use strict';

    const ID = /^[0-9]{1,20}$/;
    const NAME_MAX = 80;
    const ms = (t) => (root.BoardCore ? root.BoardCore.ms(t) : 0);

    /**
     * A member's own word on their post: { s: 'yes'|'no'|'none', reason, from: 'reply'|'answer' }.
     * reply = replies/ doc, answer = { status, by, at, reason } from "Can you serve?". The newest one counts;
     * a leader's mark is not the member's word (only "can't serve" counts, while the member said nothing).
     * The relay (worker.js dutyState) has the same rule.
     */
    function dutyState(reply, answer) {
        const own = answer && answer.by === 'member' ? answer : null;
        /* A write still on its way has no time yet: it is the newest. */
        const time = (d) => (d.at ? ms(d.at) : Infinity);
        if (own && (!reply || time(own) > time(reply))) {
            return { s: own.status === 'Unavailable' ? 'no' : 'yes', reason: own.status === 'Unavailable' ? own.reason || '' : '', from: 'answer' };
        }
        if (reply) return { s: reply.status === 'declined' ? 'no' : 'yes', reason: reply.reason || '', from: 'reply' };
        return answer && answer.status === 'Unavailable' ? { s: 'no', reason: answer.reason || '', from: 'answer' } : { s: 'none', reason: '', from: '' };
    }

    /** Who offered to take the post, first come first: [{ id, name }]. */
    function willingOf(call) {
        return Object.entries((call && call.willing) || {}).filter(([k, v]) => /^m\d+$/.test(k) && v)
            .sort((a, b) => ms(a[1].at) - ms(b[1].at)).map(([k, v]) => ({ id: Number(k.slice(1)), name: v.n || '' }));
    }

    /**
     * env = { T, esc, nice(name), db(), ts(), del(), info() (memberId, name), today(), addDays(iso, n), dayText(iso),
     *         when(d), relay(type, id), withTimeout(promise, ms), plain(error), confirm(title, text, ok) -> Promise<bool>,
     *         redraw() -> Promise, share(text), link(id), markMine(eventIds, status), answers() -> Promise<Map>,
     *         reasonPicker(prefix, current), reasonText(form), cls: { warn, ok, okBox, help, error, section, list, card, field, choices, choice, date, title, when, yes },
     *         go(id), toast(text) }
     */
    function create(env) {
        const { T, esc } = env;
        const C = env.cls;
        let note = null;
        let working = false;
        let last = null;
        let loadedAt = 0;

        const early = (d) => d.date > env.today();
        const meId = () => Number(env.info().memberId);
        const button = (act, id, label, cls, extra) => `<button type="button" class="${cls} button-block" data-rp="${act}" data-id="${esc(id)}"${extra || ''}>${label}</button>`;
        const noteHtml = (id) => (note && note.id === String(id)
            ? `<p class="${note.kind === 'error' ? C.error : C.ok}" role="${note.kind === 'error' ? 'alert' : 'status'}">${esc(note.text)}</p>` : '');

        /** { replies: Map, calls: Map } for the coming days; null = the online rules are older than 1.21. */
        async function load() {
            const db = env.db();
            const get = async (query) => {
                try {
                    return await env.withTimeout(query.get(), 12000);
                } catch (error) {
                    if (error && error.code === 'permission-denied') throw error;
                    return query.get({ source: 'cache' });
                }
            };
            try {
                const [r, c] = await Promise.all([get(mineQuery(db)), get(callsQuery(db))]);
                const map = (snap) => { const m = new Map(); snap.forEach((d) => m.set(d.id, Object.assign({ id: d.id }, d.data()))); return m; };
                last = { replies: map(r), calls: map(c) };
                loadedAt = Date.now();
            } catch (error) {
                console.warn(error);
                last = null;
            }
            return last;
        }
        const mineQuery = (db) => db.collection('replies').where('memberId', '==', meId());
        const callsQuery = (db) => db.collection('calls').where('date', '>', env.today());

        /** What the page shows of them, as one text: the open page is drawn again when it changes. */
        function sig(replies, calls) {
            const list = (x) => (x ? Array.from(typeof x.values === 'function' ? x.values() : x) : []);
            return list(replies).filter(early).map((r) => [r.id, r.status, r.suggest].join('|')).sort().join('\n') + '\n\n'
                + list(calls).filter(early).map((c) => [c.id, c.status, willingOf(c).map((w) => w.id).join(',')].join('|')).sort().join('\n');
        }

        const names = (people) => people.map((p) => p.name);
        const deadline = (d) => `${esc(env.dayText(env.addDays(d.date, -1)))}, 11:59 PM`;

        function suggestField(id, people) {
            return `<div class="${C.field}"><label for="rp-name-${esc(id)}">${T('Name of who can take your place', 'Pangalan ng puwedeng pumalit')}</label>
                <input id="rp-name-${esc(id)}" class="text-input" type="text" name="suggest" maxlength="${NAME_MAX}" list="rp-people-${esc(id)}" autocomplete="off">
                <datalist id="rp-people-${esc(id)}">${names(people).map((n) => `<option value="${esc(env.nice(n))}">`).join('')}</datalist></div>`;
        }

        function declineForm(d, people, label) {
            const id = String(d.id);
            const open = note && note.id === id && note.open;
            return `<details class="rp-cant"${open ? ' open' : ''}><summary class="button-secondary button-block">${label}</summary>
                <form data-rp-form="decline" data-id="${esc(id)}" class="rp-form" novalidate>
                    ${env.reasonPicker('rp-' + id, '')}
                    <p class="${C.help}">${T('Only leaders see the reason.', 'Mga leader lang ang makakakita ng dahilan.')}</p>
                    <fieldset class="${C.choices} rp-help"><legend>${T('Help find who takes your place', 'Tumulong maghanap ng papalit sa iyo')}</legend>
                        <label class="${C.choice}"><input type="radio" name="help" value="all" checked><span>${T('Ask all members in the app', 'Tanungin ang lahat ng member sa app')}</span></label>
                        <label class="${C.choice}"><input type="radio" name="help" value="name"><span>${T('I know someone who can', 'May kilala akong puwede')}</span></label>
                        <div class="rp-name" hidden>${suggestField(id, people)}</div></fieldset>
                    <button type="submit" class="button button-block">${T('Send to my Director', 'Ipadala sa Director')}</button>
                </form></details>`;
        }

        /**
         * On a duty card, before the service day. '' when it doesn't apply (then the card is as before 1.21).
         * people = who can be suggested: on the app, without a post in this service.
         */
        function dutyBox(d, data, answers, people) {
            if (!data || d.status !== 'Assigned' || d.eventStatus === 'Cancelled' || !early(d)) return '';
            const id = String(d.id);
            const reply = data.replies.get(id);
            const call = data.calls.get(id);
            const st = dutyState(reply, answers && answers.get(Number(d.eventId)));
            const box = (kind, html) => `<div class="${kind} rp-box" role="note" id="reply-${esc(id)}" data-state="${st.s}">${html}${noteHtml(id)}</div>`;
            if (st.s === 'none') {
                return box(C.warn, `<p><strong>${T('Do you accept this post?', 'Tanggap mo ba ang duty na ito?')}</strong></p>
                    <p>${T(`Answer by ${deadline(d)}. On the service day itself, you find your own replacement.`, `Sagutin hanggang ${deadline(d)}. Sa mismong araw ng service, ikaw na ang maghahanap ng kapalit.`)}</p>
                    ${button('accept', id, `✓ ${T('I accept', 'Tanggap ko')}`, 'button')}
                    ${declineForm(d, people, T('I can’t…', 'Hindi ko kaya…'))}`);
            }
            if (st.s === 'yes') {
                return box(C.okBox, `<p><strong>✓ ${T('You accepted this post.', 'Tinanggap mo ang duty na ito.')}</strong>${st.from === 'answer' ? ' ' + T('You said you can serve.', 'Sinabi mong makakapag-serve ka.') : ''}</p>
                    ${declineForm(d, people, T('I can’t after all…', 'Hindi ko na pala kaya…'))}`);
            }
            const asked = !!call && call.status === 'open';
            const willing = willingOf(call);
            const suggest = reply && reply.status === 'declined' ? reply.suggest : '';
            const helped = asked || !!suggest;
            return box(C.warn, `<p><strong>${helped ? T('Your Director is choosing who takes your place', 'Pinipili na ng Director ang papalit sa iyo') : T('Help find who takes your place', 'Tumulong maghanap ng papalit sa iyo')}</strong></p>
                <p>${T('You said you can’t. The post is still yours until someone takes your place.', 'Sinabi mong hindi mo kaya. Sa iyo pa rin ang post hangga’t wala pang papalit.')}</p>
                ${suggest ? `<p>${T('You suggested: ', 'Iminungkahi mo: ')}<strong>${esc(env.nice(suggest))}</strong></p>` : ''}
                ${asked ? `<p>${willing.length ? T('Can take it: ', 'Puwedeng pumalit: ') + `<strong>${esc(willing.map((w) => env.nice(w.name)).join(', '))}</strong>` : T('All members were asked. Nobody has answered yet.', 'Natanong na ang lahat ng member. Wala pang sumasagot.')}</p>` : ''}
                ${asked ? button('share', id, T('Share in Messenger', 'I-share sa Messenger'), 'button-secondary') : button('ask', id, T('Ask all members', 'Tanungin ang lahat ng member'), helped ? 'button-secondary' : 'button')}
                <details class="rp-suggest"${note && note.id === id && note.open === 'suggest' ? ' open' : ''}><summary class="button-secondary button-block">${suggest ? T('Suggest someone else', 'Magmungkahi ng iba') : T('Suggest a name', 'Magmungkahi ng pangalan')}</summary>
                    <form data-rp-form="suggest" data-id="${esc(id)}" class="rp-form" novalidate>${suggestField(id, people)}
                        <button type="submit" class="button button-block">${T('Send to my Director', 'Ipadala sa Director')}</button></form></details>
                ${button('accept', id, T('I can after all: I accept', 'Kaya ko na pala: tanggap ko'), 'button-ghost')}`);
        }

        /** Posts that others declined: "who can take it?". wanted = the one a notification or link opened. */
        function callList(data, duties, wanted, known) {
            if (!data) return '';
            const me = meId();
            const busy = new Set(duties.filter((d) => d.status === 'Assigned' || d.status === 'Served').map((d) => Number(d.eventId)));
            const cards = [];
            for (const c of Array.from(data.calls.values()).sort((a, b) => a.date.localeCompare(b.date))) {
                const mine = !!(c.willing && c.willing['m' + me]);
                /* 1.21.1: a service the leader deleted. */
                if (known && !known.has(Number(c.eventId))) continue;
                if (Number(c.memberId) === me || !early(c) || (c.status !== 'open' && !mine) || (busy.has(Number(c.eventId)) && String(wanted) !== c.id)) continue;
                const head = `<p class="${C.date}">${esc(env.dayText(c.date))}</p><h3 class="${C.title}">${esc(c.role)}</h3><p class="${C.when}">${esc(c.eventType)} · ${esc(env.when(c))}</p>`;
                const who = esc(env.nice(c.memberName));
                let body;
                if (c.status !== 'open') body = `<p>${T('This one is settled. Thank you for offering!', 'Ayos na ito. Salamat sa pag-alok!')}</p>`;
                else if (busy.has(Number(c.eventId))) body = `<p>${T('You already have a post in this service.', 'May post ka na sa service na ito.')}</p>`;
                else if (mine) {
                    body = `<p class="${C.yes}">✓ ${T('You offered to take it. Your Director chooses, and you get a notification if it is you.', 'Sinabi mong puwede ka. Ang Director ang pipili, at aabisuhan ka kung ikaw.')}</p>
                        ${button('unwilling', c.id, T('I can’t after all', 'Hindi na pala ako puwede'), 'button-ghost')}`;
                } else {
                    body = `<p>${T(`${who} can’t serve. Can you take this post?`, `Hindi makakapag-serve si ${who}. Puwede ka bang pumalit?`)}</p>
                        ${button('willing', c.id, `✓ ${T('I can', 'Puwede ako')}`, 'button')}`;
                }
                cards.push(`<li class="${C.card}" id="call-${esc(c.id)}">${head}${body}${noteHtml(c.id)}</li>`);
            }
            return cards.length ? `<h2 class="${C.section}">${T('Replacement wanted', 'Kailangan ng papalit')}</h2><ul class="${C.list}">${cards.join('')}</ul>` : '';
        }

        /** In "Can you serve?": the post is answered on the duty card, not here a second time. '' = ask here as before. */
        function answeredOnDuty(duty, data) {
            if (!data || !duty || duty.status !== 'Assigned' || !early(duty)) return '';
            return `<p>${T('You have a post in this service. Answer on your duty.', 'May duty ka sa service na ito. Sa duty mo ito sasagutin.')}</p>
                ${button('go', String(duty.id), T('Go to my duty', 'Pumunta sa duty ko'), 'button-secondary')}`;
        }

        /* ---------------------------------------------------------- changes */

        const server = (path) => env.withTimeout(env.db().doc(path).get({ source: 'server' }), 15000);

        async function myPost(id) {
            const snap = await server('assignments/' + id);
            const a = snap.exists ? snap.data() : null;
            if (!a || Number(a.memberId) !== meId() || a.status !== 'Assigned') throw new Error(T('This post is no longer yours.', 'Hindi na sa iyo ang post na ito.'));
            if (!early(a)) throw new Error(T('It is already the service day. Use “Find a replacement” on your duty.', 'Araw na ng service. Gamitin ang “Hanap ng kapalit” sa duty mo.'));
            return a;
        }

        /** Writes the answer (and the same answer to "Can you serve?", unless a leader set that one). */
        async function answer(id, status, reason, suggest, ask) {
            const [a, answers] = await Promise.all([myPost(id), env.answers()]);
            const callSnap = await server('calls/' + id);
            const db = env.db();
            const info = env.info();
            const batch = db.batch();
            batch.set(db.doc('replies/' + id), {
                assignmentId: Number(id), eventId: a.eventId, memberId: meId(), memberName: info.name, date: a.date, status, reason, suggest, at: env.ts(),
            });
            const old = answers.get(Number(a.eventId));
            const free = !old || old.by !== 'leader';
            const serve = status === 'declined' ? 'Unavailable' : 'Available';
            if (free) {
                batch.set(db.doc(`availability/${Number(a.eventId)}_${meId()}`), {
                    eventId: Number(a.eventId), memberId: meId(), memberName: info.name || '', date: a.date, eventType: a.eventType || '',
                    status: serve, reason, by: 'member', fromAway: null, at: env.ts(),
                });
            }
            const had = callSnap.exists ? callSnap.data() : null;
            if (ask) putCall(batch, id, a, had);
            else if (status === 'accepted' && had && had.status === 'open') batch.update(db.doc('calls/' + id), { status: 'cancelled', at: env.ts() });
            await env.withTimeout(batch.commit(), 20000);
            if (free) await env.markMine([Number(a.eventId)], serve);
            const sent = await env.relay('reply', id);
            if (ask) await env.relay('call', id);
            return sent;
        }

        function putCall(batch, id, a, had) {
            const ref = env.db().doc('calls/' + id);
            if (had) {
                batch.update(ref, { status: 'open', at: env.ts() });
                return;
            }
            batch.set(ref, {
                assignmentId: Number(id), eventId: a.eventId, date: a.date, start: a.start, eventType: a.eventType, venue: a.venue, role: a.role,
                memberId: a.memberId, memberName: env.info().name, status: 'open', willing: {}, at: env.ts(),
            });
        }

        const told = (sent) => (sent.ok ? T('Sent to your Director.', 'Naipadala na sa Director.') : T('Saved. Your Director sees it in the app.', 'Na-save. Makikita ito ng Director sa app.'));

        const jobs = {
            async accept(id) {
                await answer(id, 'accepted', null, null, false);
                return T('Thank you! Your Director sees it.', 'Salamat! Makikita ito ng Director.');
            },
            async decline(id, form) {
                const reason = env.reasonText(form);
                if (!reason) throw Object.assign(new Error(T('Choose why you can’t serve.', 'Pumili kung bakit hindi ka makakapag-serve.')), { keep: true });
                const help = (form.querySelector('input[name="help"]:checked') || {}).value;
                const name = form.querySelector('input[name="suggest"]').value.trim().slice(0, NAME_MAX);
                if (help === 'name' && !name) throw Object.assign(new Error(T('Type the name, or choose to ask all members.', 'Ilagay ang pangalan, o piliing tanungin ang lahat.')), { keep: true });
                return told(await answer(id, 'declined', reason, help === 'name' ? name : null, help !== 'name'));
            },
            async suggest(id, form) {
                const name = form.querySelector('input[name="suggest"]').value.trim().slice(0, NAME_MAX);
                if (!name) throw Object.assign(new Error(T('Type the name.', 'Ilagay ang pangalan.')), { keep: 'suggest' });
                return told(await answer(id, 'declined', await reasonNow(id), name, false));
            },
            async ask(id) {
                const a = await myPost(id);
                const snap = await server('calls/' + id);
                const batch = env.db().batch();
                putCall(batch, id, a, snap.exists ? snap.data() : null);
                await env.withTimeout(batch.commit(), 20000);
                const sent = await env.relay('call', id);
                return sent.ok ? T('All members were asked.', 'Natanong na ang lahat ng member.') : T('Saved. Members see it when they open the app.', 'Na-save. Makikita ito ng mga member kapag binuksan nila ang app.');
            },
            async willing(id) {
                const snap = await server('calls/' + id);
                const c = snap.exists ? snap.data() : null;
                if (!c || c.status !== 'open' || !early(c)) throw new Error(T('This one is settled already. Thank you!', 'Ayos na ito. Salamat!'));
                const db = env.db();
                const batch = db.batch();
                batch.update(db.doc('calls/' + id), { ['willing.m' + meId()]: { n: env.info().name, at: env.ts() } });
                const old = (await env.answers()).get(Number(c.eventId));
                /* "I can" is also the answer to "Can you serve?": when chosen, nobody asks again. */
                const free = !old || old.by !== 'leader';
                if (free) {
                    batch.set(db.doc(`availability/${Number(c.eventId)}_${meId()}`), {
                        eventId: Number(c.eventId), memberId: meId(), memberName: env.info().name || '', date: c.date, eventType: c.eventType || '',
                        status: 'Available', reason: null, by: 'member', fromAway: null, at: env.ts(),
                    });
                }
                await env.withTimeout(batch.commit(), 20000);
                if (free) await env.markMine([Number(c.eventId)], 'Available');
                await env.relay('willing', id);
                return T('Thank you! Your Director was told.', 'Salamat! Nasabihan na ang Director.');
            },
            async unwilling(id) {
                await env.withTimeout(env.db().doc('calls/' + id).update({ ['willing.m' + meId()]: env.del() }), 15000);
                return T('OK, you are no longer on the list.', 'Sige, wala ka na sa listahan.');
            },
        };

        /** The reason already given, for a change of the suggestion only. */
        async function reasonNow(id) {
            const a = await myPost(id);
            const r = last && last.replies.get(id);
            return dutyState(r, (await env.answers()).get(Number(a.eventId))).reason || 'Other';
        }

        async function run(act, id, form, el) {
            if (working || !ID.test(id)) return;
            working = true;
            const label = el.innerHTML;
            el.disabled = true;
            el.textContent = T('Sending…', 'Ipinapadala…');
            let keep = false;
            try {
                note = { id, kind: 'ok', text: await jobs[act](id, form) };
            } catch (error) {
                console.warn(error);
                keep = !!(error && error.keep);
                note = {
                    id, kind: 'error', open: error && error.keep,
                    text: error && error.code === 'permission-denied' ? T('That can’t be changed any more. It may be settled already, or it is the service day.', 'Hindi na ito mababago. Baka ayos na, o araw na ng service.') : env.plain(error),
                };
            } finally {
                working = false;
            }
            if (keep) {
                /* What was filled in stays. */
                el.disabled = false;
                el.innerHTML = label;
                const old = form.querySelector('.rp-error');
                if (old) old.remove();
                form.insertAdjacentHTML('beforeend', `<div class="rp-error">${noteHtml(id)}</div>`);
                note = null;
                return;
            }
            const text = note.text;
            await env.redraw();
            const box = document.getElementById('reply-' + id) || document.getElementById('call-' + id);
            if (box) box.scrollIntoView({ block: 'center' });
            else if (env.toast) env.toast(text);
            note = null;
        }

        document.addEventListener('click', async (e) => {
            const el = e.target instanceof Element ? e.target.closest('[data-rp]') : null;
            if (!el || el.disabled) return;
            const act = el.getAttribute('data-rp');
            const id = el.getAttribute('data-id');
            if (act === 'go') return env.go(id);
            if (act === 'share') {
                const c = last && last.calls.get(id);
                if (!c) return;
                const p = [c.role, c.eventType, env.when(c)].join(' · ');
                return env.share(T(`Hi! I can’t serve: ${p}. Can you take my place? Tap this to say you can: ${env.link(id)}`,
                    `Hi! Hindi ako makakapag-serve: ${p}. Puwede ka bang pumalit sa akin? Pindutin ito kung puwede ka: ${env.link(id)}`), el);
            }
            if (act === 'ask' && !(await env.confirm(T('Ask all members?', 'Tanungin ang lahat ng member?'), T('Everyone on the app without a post in that service gets a notification. Your Director chooses.', 'Makakatanggap ng notification ang lahat ng nasa app na walang post sa service na iyon. Ang Director ang pipili.'), T('Yes, ask', 'Oo, tanungin')))) return;
            if (jobs[act]) await run(act, id, null, el);
        });
        document.addEventListener('submit', (e) => {
            const form = e.target instanceof Element ? e.target.closest('[data-rp-form]') : null;
            if (!form) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            run(form.getAttribute('data-rp-form'), form.getAttribute('data-id'), form, form.querySelector('button[type="submit"]'));
        }, true);
        document.addEventListener('change', (e) => {
            if (!(e.target instanceof Element) || !e.target.matches('.rp-help input[name="help"]')) return;
            const box = e.target.form.querySelector('.rp-name');
            box.hidden = e.target.value !== 'name';
            if (!box.hidden) box.querySelector('input').focus();
        });

        /** Something is being sent, or a form is half filled in: the page is not drawn again now. */
        const busy = () => working || Array.from(document.querySelectorAll('[data-rp-form] input')).some((i) => (/^(radio|checkbox)$/.test(i.type) ? i.checked !== i.defaultChecked : i.value !== i.defaultValue));
        /** The open calls for the bell; read again only when they are older than a minute. */
        async function feedCalls() {
            const data = last && Date.now() - loadedAt < 60000 ? last : await load();
            return data ? Array.from(data.calls.values()).filter(early) : [];
        }

        return { load, sig, dutyBox, callList, answeredOnDuty, mineQuery, callsQuery, feedCalls, busy };
    }

    root.ReplyCore = { create, dutyState, willingOf };
}(window));
