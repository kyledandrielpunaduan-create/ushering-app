/*
 * 1.19: the AI helper's screen, shared by the Android app (assets/js/ask-core.js) and the web app
 * (web/ask.js). Copy the file when it changes.
 *
 * 1.20: the app itself answers the common questions (own duty, who is with me, the next service,
 * how to ...) from the schedule it already holds: AskCore.instant(). That works offline and uses
 * none of the day's questions. Everything else goes through the relay (POST /ask, Cloudflare
 * Workers AI). It only answers: it can't change anything. The questions and answers stay on this
 * phone, in memory, until the app is closed.
 *
 * AskCore.create({ T, esc, leader(), lang(), relayUrl(), idToken(), sendLabel(), facts() })
 * facts() -> { me, today, time, events, boards, requests, cached, local } (see instant()), or null;
 * local: true = read from this phone's own database, so it is read again for every question.
 */
(function (root) {
    'use strict';

    const MAX = 400;
    const READY_KEY = 'ushering-ai-ready';
    const HOUR = 3600 * 1000;

    /* ================================================================ INSTANT ANSWERS (1.20)
     *
     * A question is answered here only when every one of its words is known for that kind of
     * question. One unknown word (a name, "kahapon", "bakit", "not") and the AI gets it: a wrong
     * answer is worse than a slower one. Never the reason someone can't serve: the data given to
     * this file has none.
     */

    const words = (text) => new Set(text.split(/\s+/).filter(Boolean));
    const FILL = words('ang ng mga na ba po opo sa yung yong ung iyong nga kaya bang please pls hi hello hey ay the a an is are do does will of for to in on at there any this');
    const MINE = words('ko kong ako akong akin aking my i im am mine me');
    const DUTY = words('duty duties duti schedule sched iskedyul post posts pwesto puwesto assignment assignments assigned naka assign nakaassign naassign magse magseserve seserve serve serving magsisilbi');
    const SERVICE = words('service services serbisyo event events');
    const NEXT = words('next susunod sunod darating upcoming coming');
    const WHEN = words('kailan kelan when anong ano what oras time araw day date petsa saan where which may mayroon meron have');
    const WHO = words('sino sinu sinong sinosino who whos names name pangalan');
    const WITH = words('kasama kasamahan kasabay katuwang makakasama with partner partners together');
    const LINEUP = words('naka assign nakaassign assigned assign lineup line up magse magseserve seserve serve serves serving duty');
    const NOT = words('hindi di not cant cannot');
    const NOANSWER = words('hindi di not no hasnt havent wala walang');
    const ANSWERED = words('sumasagot sumagot nakakasagot nakasagot sagot answered answer answers responded replied');
    const YET = words('has have pa pang yet still nakaka');
    const CAN = words('available puwede pwede puwedeng pwedeng makakapagserve makakapag serve makaka magserve can could');
    const OPENPOST = words('bakante bakanteng open vacant kulang unfilled');
    const POST = words('post posts pwesto puwesto role roles');
    const HOW = words('paano paanong pano papaano how');
    const DAYS = { sunday: 0, monday: 1, lunes: 1, tuesday: 2, martes: 2, wednesday: 3, miyerkules: 3, miyerkoles: 3, thursday: 4, huwebes: 4, friday: 5, biyernes: 5, saturday: 6, sabado: 6 };
    const MONTH = { jan: 1, january: 1, enero: 1, feb: 2, february: 2, pebrero: 2, mar: 3, march: 3, marso: 3, apr: 4, april: 4, abril: 4, may: 5, mayo: 5, jun: 6, june: 6, hunyo: 6, jul: 7, july: 7, hulyo: 7, aug: 8, august: 8, agosto: 8, sep: 9, sept: 9, september: 9, setyembre: 9, oct: 10, october: 10, oktubre: 10, nov: 11, november: 11, nobyembre: 11, dec: 12, december: 12, disyembre: 12 };
    const TAGALOG = words('ang ng mga na ba po opo sa si ni kay sina nina ay ko kong ako akong akin aking mo ka mong ikaw siya kami tayo namin natin nila sila kailan kelan ano anong saan sino sinu sinong bakit ilan ilang mayroon meron paano paanong pano papaano susunod darating hindi wala walang ngayon ngayong bukas puwede pwede kung lang naman din rin ito yung yong gusto kailangan salamat');

    const tokens = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ')
        .replace(/\b(can you |could you |please |paki )*(tell|show|give|sabihin|ipakita)( mo)?( sa akin| me)( kung)?\b/, ' ').trim().split(' ').filter(Boolean);

    /**
     * Takes the day out of the question. → { rest, day: iso | '' } or null when the day is not sure:
     * "ngayong linggo" is this week, "next Sunday" can be two different days.
     */
    function findDay(list, today) {
        const plus = (n) => root.BoardCore.addDays(today, n);
        const wd = new Date(today + 'T12:00:00').getDay();
        const rest = [];
        const found = [];
        for (let i = 0; i < list.length; i++) {
            const w = list[i];
            const before = list[i - 1] || '';
            let day = '';
            if (w === 'ngayon' || w === 'today') day = today;
            else if (w === 'ngayong' && list[i + 1] === 'araw') { day = today; i++; }
            else if (w === 'bukas' || w === 'tomorrow') day = plus(1);
            else if (w === 'linggo') {
                if (before !== 'sa') return null; /* also the word for week */
                day = plus((7 - wd) % 7);
            } else if (w in DAYS) {
                if (NEXT.has(before) || (before === 'na' && NEXT.has(list[i - 2]))) return null;
                day = plus((DAYS[w] - wd + 7) % 7);
            } else if (w in MONTH && /^\d{1,2}$/.test(list[i + 1] || '')) {
                const md = `-${String(MONTH[w]).padStart(2, '0')}-${String(list[i + 1]).padStart(2, '0')}`;
                for (let n = 0; n <= root.BoardCore.SCHEDULE_DAYS && !day; n++) if (plus(n).endsWith(md)) day = plus(n);
                if (!day) return null; /* past, or later than the schedule on this phone */
                i++;
            } else { rest.push(w); continue; }
            found.push(day);
        }
        /* "sa Linggo, Dec 27" names one day twice; two different days are for the AI. */
        if (new Set(found).size > 1) return null;
        return { rest, day: found[0] || '' };
    }

    /** need: every set must be in the question. Beyond those sets, `also` and the small words, nothing may be. */
    function fits(list, need, also) {
        if (!need.every((set) => list.some((w) => set.has(w)))) return false;
        const known = need.concat(also || [], FILL);
        return list.every((w) => known.some((set) => set.has(w)));
    }

    /**
     * How-to questions: [leader?, needs, also, English, Taglish]. The answer is in the language of the question;
     * a button is written {English|Taglish} and shown as it is on this person's screen.
     */
    const GUIDE = [
        [false, [HOW, words('kapalit replacement proxy substitute')], [words('humanap hahanap hinahanap naghahanap maghanap hanap makahanap maghahanap makakahanap find get look ako ko i my')],
            'On the day of the service: on the home screen, tap “{Find a replacement|Hanap ng kapalit}” on your duty. Ask all members, ask one member in chat, or get a link for Messenger. The post stays yours until someone accepts.\nBefore that day: tap “{I can’t…|Hindi ko kaya…}” on your duty, pick a reason, then ask all members or suggest a name. Your Director chooses who takes your place.',
            'Sa mismong araw ng service: sa home screen, pindutin ang “{Find a replacement|Hanap ng kapalit}” sa duty mo. Puwedeng tanungin ang lahat ng member, isang member sa chat, o kumuha ng link para sa Messenger. Sa iyo pa rin ang post hangga’t walang tumatanggap.\nBago ang araw na iyon: pindutin ang “{I can’t…|Hindi ko kaya…}” sa duty mo, pumili ng dahilan, tapos tanungin ang lahat ng member o magmungkahi ng pangalan. Ang Director ang pipili ng papalit sa iyo.'],
        [false, [HOW, words('hindi cant cannot'), words('makakapagserve makakapag puwede pwede makakapunta serve makaka')], [words('kung if what ako i magserve makakapagserve serve')],
            'Before the service day: on the home screen, under “{Can you serve?|Makakapag-serve ka ba?}”, tap “{I can’t serve…|Hindi ako makakapag-serve…}”, pick a reason and tap “{Send to my leaders|Ipadala sa mga leader}”. Only leaders see the reason. If you already have a post, tap “{I can’t…|Hindi ko kaya…}” on your duty instead.\nOn the service day itself: tap “{Find a replacement|Hanap ng kapalit}” on your duty.',
            'Bago ang araw ng service: sa home screen, sa “{Can you serve?|Makakapag-serve ka ba?}”, pindutin ang “{I can’t serve…|Hindi ako makakapag-serve…}”, pumili ng dahilan, tapos “{Send to my leaders|Ipadala sa mga leader}”. Mga leader lang ang nakakakita ng dahilan. Kung may duty ka na, ang “{I can’t…|Hindi ko kaya…}” sa duty mo ang pindutin.\nSa mismong araw ng service: pindutin ang “{Find a replacement|Hanap ng kapalit}” sa duty mo.'],
        [false, [HOW, words('sumagot sagot sagutin palitan magpalit baguhin mabago change answer')], [words('ko ako my i sagot answer available availability')],
            'On the home screen, under “{Can you serve?|Makakapag-serve ka ba?}”, tap “{I can serve|Makakapag-serve ako}” or “{I can’t serve…|Hindi ako makakapag-serve…}”. You can change the answer the same way until 11:59 PM of the day before the service. If a leader set your answer, only a leader can change it.',
            'Sa home screen, sa “{Can you serve?|Makakapag-serve ka ba?}”, pindutin ang “{I can serve|Makakapag-serve ako}” o “{I can’t serve…|Hindi ako makakapag-serve…}”. Mapapalitan mo ang sagot sa ganoon ding paraan hanggang 11:59 PM ng araw bago ang service. Kung leader ang naglagay ng sagot mo, leader lang ang makakapagpalit.'],
        [false, [HOW, words('notification notifications notif notifs abiso')], [words('i on ion buksan paganahin turn enable get makatanggap makakuha ako my')],
            'On the home screen, tap “{Turn on notifications|I-on ang notifications}”. If that button is not there, allow notifications for the app in your phone’s settings. On an iPhone, first add the app to the Home Screen from Safari’s Share button.',
            'Sa home screen, pindutin ang “{Turn on notifications|I-on ang notifications}”. Kung wala ang button, payagan ang notifications ng app sa settings ng phone mo. Sa iPhone, idagdag muna ang app sa Home Screen mula sa Share button ng Safari.'],
        [true, [HOW, words('invite imbitahin magimbita mag imbita iimbita')], [words('member members miyembro usher ushers ako i')],
            'Open the menu, then Online & notifications. Make an invite code for the member there and send it to them. They type the code when they open the app.',
            'Buksan ang menu, tapos Online & notifications. Gumawa doon ng invite code para sa member at ipadala sa kanya. Ita-type niya ang code pagbukas ng app.'],
        [true, [HOW, words('announcement announcements anunsyo announce')], [words('mag post magpost gumawa make create send maglagay ako i')],
            'Open the menu, then Announcements, and tap “New announcement”. Write the title and message, then tap “Post and notify members”. You can also pin it to the top; to pin or delete a posted one, tap ⋮ beside it.',
            'Buksan ang menu, tapos Announcements, at pindutin ang “New announcement”. Isulat ang title at message, tapos pindutin ang “Post and notify members”. Puwede rin itong i-pin sa itaas; para i-pin o burahin ang naka-post na, pindutin ang ⋮ sa tabi nito.'],
        [true, [HOW, words('assign magassign mag iassign')], [words('assign usher ushers member members ako i')],
            'Open the Assign tab, choose the service, then a post. “Suggest who to assign” proposes ushers by fair rotation: tick them and tap “Assign ticked”.',
            'Buksan ang Assign tab, piliin ang service, tapos ang post. Ang “Suggest who to assign” ang magmumungkahi ng ushers ayon sa patas na rotation: i-check sila at pindutin ang “Assign ticked”.'],
        [true, [HOW, words('attendance')], [words('mag record magrecord take ilagay kunin i ako')],
            'Open the Attendance tab on or after the service and mark each usher. “Mark the rest Present” fills in the rest.',
            'Buksan ang Attendance tab sa araw ng service o pagkatapos, at markahan ang bawat usher. Ang “Mark the rest Present” ang pupuno sa natitira.'],
    ];

    /**
     * The app's own answer, or null = ask the AI.
     * f: { me: memberId or 0, leader, today: 'YYYY-MM-DD', time: 'HH:MM', lang: 'en' | 'tl',
     *      events: [{ id, type, date, start, end, venue, status, roster, slots }] of the next 4 weeks,
     *      boards: Map(eventId → { people }), requests, cached: true when it is the last loaded copy }
     * → { text, lang, follow: true when the question names no service ("Sino ang kasama ko?"), so it may be
     *   about the answer before it. Own duty, a day and "susunod" always stand on their own. }
     */
    function instant(question, f) {
        const B = root.BoardCore;
        const all = tokens(question);
        if (!f || !B || !all.length || all.length > 16) return null;
        const lang = all.some((w) => TAGALOG.has(w)) ? 'tl' : (all.some((w) => HOW.has(w) || WHEN.has(w) || WHO.has(w) || FILL.has(w)) ? 'en' : f.lang);
        const T = (en, tl) => (lang === 'tl' ? tl : en);
        const say = (text, follow) => ({ text: text + (f.cached && follow !== undefined ? '\n' + T('(Offline: from the last schedule this phone loaded.)', '(Offline: mula sa huling schedule na na-load ng phone na ito.)') : ''), lang, follow: !!follow });
        const loose = !all.some((w) => NEXT.has(w));

        for (const [leader, need, also, en, tl] of GUIDE) if (leader === !!f.leader && fits(all, need, also)) {
            return say(T(en, tl).replace(/\{([^|}]+)\|([^}]+)\}/g, (_, e, t) => (f.lang === 'tl' ? t : e)));
        }

        if (!Array.isArray(f.events)) return null;
        const found = findDay(all, f.today);
        if (!found) return null;
        const { rest, day } = found;
        const unnamed = loose && !day;
        const mine = Number(f.me) || 0;
        const isMe = (r) => mine && Number(r.memberId) === mine;
        const ctx = { T, today: f.today };
        const swapped = f.events.map((e) => {
            const v = B.withProxies(e, f.boards && f.boards.get(Number(e.id)), f.requests);
            return Object.assign({}, v.ev, { board: v.board });
        }).filter((e) => e.date >= f.today).sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
        const open = swapped.filter((e) => e.status !== 'Cancelled' && e.status !== 'Completed' && !(e.date === f.today && e.end && String(e.end).slice(0, 5) <= f.time));
        const what = (e) => [B.dateText(ctx, e.date), B.timeText(e.start), e.type && e.type !== 'Other' ? e.type : 'Service'].filter(Boolean).join(', ') + (e.venue ? T(' at ', ' sa ') + e.venue : '');
        const roster = (e) => (Array.isArray(e.roster) ? e.roster : []);
        const myPosts = (e) => roster(e).filter(isMe).map((r) => r.role).filter(Boolean).join(', ');
        const byPost = (list) => {
            const m = new Map();
            for (const r of list) m.set(r.role || '', (m.get(r.role || '') || []).concat(isMe(r) ? T('you', 'ikaw') : B.niceName(r.name)));
            return [...m].map(([role, names]) => `• ${role ? role + ': ' : ''}${names.join(', ')}`).join('\n');
        };
        const onDay = day ? swapped.filter((e) => e.date === day && e.status !== 'Cancelled') : [];
        /** Nothing on that day: said the same way for every question. */
        const noService = () => {
            const off = swapped.filter((e) => e.date === day);
            const d = B.dateText(ctx, day);
            return off.length ? say(T(`The service on that day is cancelled: ${off.map(what).join('; ')}.`, `Cancelled ang service sa araw na iyon: ${off.map(what).join('; ')}.`), false)
                : say(T(`There is no service in the schedule for ${d}.`, `Walang service sa schedule para sa ${d}.`), false);
        };

        /* Own duty: "Kailan ang susunod kong duty?", "May duty ba ako sa Linggo?", "What is my post?" */
        const askedSelf = mine && fits(rest, [MINE, DUTY], [WHEN, NEXT, SERVICE]);
        /* "Sino ang kasama ko?" */
        const askedWith = mine && fits(rest, [WHO, WITH, MINE], [LINEUP, SERVICE, NEXT, DUTY]);
        if (askedSelf || askedWith) {
            const duties = (day ? onDay : open).filter((e) => roster(e).some(isMe));
            if (day && !onDay.length) return noService();
            if (!duties.length) {
                return say(day ? T(`You have no duty on ${B.dateText(ctx, day)}. The service: ${onDay.map(what).join('; ')}.`, `Wala kang duty sa ${B.dateText(ctx, day)}. Ang service: ${onDay.map(what).join('; ')}.`)
                    : T('You have no duty in the next 4 weeks. You’ll get a notification when a leader assigns you.', 'Wala kang duty sa susunod na 4 na linggo. Makakatanggap ka ng notification kapag na-assign ka ng leader.'), false);
            }
            const lead = day ? T('Yes, you have a duty', 'Oo, may duty ka') : T('Your next duty', 'Ang susunod mong duty');
            const first = duties[0];
            if (askedWith) {
                return say((day ? duties : [first]).map((e) => {
                    const others = roster(e).filter((r) => !isMe(r));
                    return others.length ? T(`With you on ${what(e)}:`, `Kasama mo sa ${what(e)}:`) + '\n' + byPost(others)
                        : T(`Nobody else is assigned yet on ${what(e)}.`, `Wala ka pang kasamang naka-assign sa ${what(e)}.`);
                }).join('\n\n'), unnamed);
            }
            const line = (e) => {
                const p = e.board && e.board.people && e.board.people['m' + mine];
                return `${what(e)}. Post: ${myPosts(e) || T('not set', 'wala pa')}.` + (p && p.s === 'Unavailable'
                    ? T(' Your answer is that you can’t serve, but the post is still yours until a leader changes it or someone takes it.', ' Ang sagot mo ay hindi ka makakapag-serve, pero sa iyo pa rin ang post hanggang palitan ka ng leader o may pumalit.') : '');
            };
            const more = duties.slice(1, 5);
            return say(`${lead}: ${line(first)}` + (more.length ? '\n' + T('After that:', 'Kasunod:') + '\n' + more.map((e) => '• ' + line(e)).join('\n') : ''), false);
        }

        /* The rest is about one service: the day asked for, or the next one. */
        const about = day ? onDay : open.slice(0, 1);
        const asked = fits(rest, [WHO, NOANSWER, ANSWERED], [SERVICE, NEXT, YET]) ? 'none'
            : fits(rest, [WHO, NOT, CAN], [SERVICE, NEXT]) ? 'no'
                : fits(rest, [WHO, CAN], [SERVICE, NEXT]) && rest.some((w) => /^(available|pu?wede(ng)?|makaka.*|can)$/.test(w)) ? 'yes'
                    : fits(rest, [OPENPOST], [POST, SERVICE, NEXT, WHEN, YET]) && rest.some((w) => POST.has(w) || w.startsWith('bakante')) ? 'open'
                        : fits(rest, [WHO, LINEUP], [SERVICE, NEXT]) ? 'lineup'
                            : fits(rest, [WHEN, SERVICE], [NEXT]) || (day && fits(rest, [new Set([...SERVICE, 'schedule', 'sched', 'iskedyul'])], [WHEN])) ? 'service' : '';
        if (!asked) return null;
        if (day && !onDay.length) return noService();
        if (!about.length) return say(T('There is no service in the schedule for the next 4 weeks.', 'Walang service sa schedule sa susunod na 4 na linggo.'), unnamed);

        const out = [];
        for (const e of about) {
            if (asked === 'service') {
                const post = myPosts(e);
                const own = !mine ? '' : (post ? T(` You are assigned: ${post}.`, ` Naka-assign ka: ${post}.`) : T(' You are not assigned.', ' Hindi ka naka-assign.'));
                out.push(`${day ? T('Service', 'Service') : T('The next service', 'Ang susunod na service')}: ${what(e)}.${own}`);
            } else if (asked === 'lineup') {
                out.push(roster(e).length ? T(`Assigned on ${what(e)}:`, `Naka-assign sa ${what(e)}:`) + '\n' + byPost(roster(e)) : T(`Nobody is assigned yet on ${what(e)}.`, `Wala pang naka-assign sa ${what(e)}.`));
            } else if (asked === 'open') {
                if (!Array.isArray(e.slots) || !e.slots.length) return null; /* not known on this phone */
                const need = new Map();
                for (const s of e.slots) need.set(s.role || '', (need.get(s.role || '') || 0) + Math.max(0, Number(s.need) || 0));
                const free = [...need].map(([role, n]) => [role, n - roster(e).filter((r) => (r.role || '') === role).length]).filter(([, n]) => n > 0);
                out.push(free.length ? T(`Posts still open on ${what(e)}:`, `Mga bakante pa sa ${what(e)}:`) + '\n' + free.map(([role, n]) => `• ${role}: ${n}`).join('\n') : T(`No open posts on ${what(e)}.`, `Wala nang bakanteng post sa ${what(e)}.`));
            } else {
                const people = e.board && e.board.people;
                if (!people || !Object.keys(people).length) return null;
                const g = B.groups(e.board, mine)[asked].map((p) => (p.me ? T('you', 'ikaw') : p.name));
                const head = asked === 'yes' ? T('Can serve on', 'Makakapag-serve sa') : (asked === 'no' ? T('Can’t serve on', 'Hindi makakapag-serve sa') : T('No answer yet for', 'Wala pang sagot para sa'));
                out.push(`${head} ${what(e)}: ${g.length}${g.length ? '\n' + g.map((n) => '• ' + n).join('\n') : ''}`);
            }
        }
        return say(out.join('\n\n'), unnamed);
    }

    function create(o) {
        const { T, esc } = o;
        const list = []; /* { role: 'user' | 'assistant' | 'error', text, quick: the question the app answered itself } */
        let left = null;
        let waiting = false;

        const chips = () => (o.leader() ? [
            'Who has not answered for the next service?',
            'Which posts are still open?',
            'Who is assigned for the next service?',
            'How do I invite a member?',
        ] : [
            T('When is my next duty?', 'Kailan ang susunod kong duty?'),
            T('Who serves with me?', 'Sino ang mga kasama ko?'),
            T('When is the next service?', 'Kailan ang susunod na service?'),
            T('How do I find a replacement?', 'Paano humanap ng kapalit?'),
        ]);
        const chipsHtml = () => `<li class="ask-chips">${chips().map((c) => `<button type="button" class="button-secondary" data-ask-chip>${esc(c)}</button>`).join('')}</li>`;

        function logHtml() {
            const rows = list.map((m, i) => (m.role === 'error'
                ? `<li class="ask-error" role="alert">${esc(m.text)}</li>${m.chips && i === list.length - 1 ? chipsHtml() : ''}`
                : `<li class="chat-msg${m.role === 'user' ? ' is-mine' : ''}"><p class="chat-text">${esc(m.text)}</p>${m.quick ? `<p class="ask-source">${T('Answered by the app', 'Sagot ng app')}${i === list.length - 1 && !waiting ? ` <button type="button" class="ask-more" data-ask-ai>${T('Ask the AI instead', 'Itanong sa AI')}</button>` : ''}</p>` : ''}</li>`)).join('');
            const empty = `<li class="chat-empty">${T('Ask about your duties, the schedule, or how to use the app.', 'Magtanong tungkol sa duty mo, sa schedule, o kung paano gamitin ang app.')}</li>
                ${chipsHtml()}`;
            return (rows || empty) + (waiting ? `<li class="chat-msg is-pending"><p class="chat-text">${T('Thinking…', 'Nag-iisip…')}</p></li>` : '');
        }
        const leftText = () => (left === null ? '' : T(`${left} AI question${left === 1 ? '' : 's'} left today.`, `${left} tanong pa sa AI ngayong araw.`));

        let owner = '';
        /** who: the signed-in person; someone else on this phone starts with an empty page. */
        function html(who) {
            if (owner !== who) { clear(); owner = who; }
            if (known && Date.now() - known.at > 10000) known = null; /* opened again: the newest schedule */
            factsNow();
            return `
            <p class="ask-note">${T('The app answers common questions at once, with no limit. The rest goes to an AI, and it can be wrong: check important things in the Schedule.', 'Agad na sinasagot ng app ang karaniwang tanong, walang limit. Sa AI ang iba, at puwede itong magkamali: i-check sa Schedule ang mahalaga.')} <span id="ask-left">${leftText()}</span></p>
            <div class="chat-screen ask-screen">
                <ul class="chat-log" id="chat-log" data-ask-log aria-live="polite" aria-label="${T('Questions and answers', 'Mga tanong at sagot')}">${logHtml()}</ul>
                <form class="chat-form" data-ask-form>
                    <label class="sr-only" for="chat-text">${T('Your question', 'Tanong mo')}</label>
                    <textarea id="chat-text" name="text" rows="1" maxlength="${MAX}" placeholder="${T('Type your question', 'I-type ang tanong mo')}" enterkeyhint="send" autocomplete="off"></textarea>
                    <button type="submit" class="button chat-send" aria-label="${T('Ask', 'Itanong')}"${waiting ? ' disabled' : ''}>${o.sendLabel()}</button>
                </form>
            </div>`;
        }

        function draw() {
            const log = document.querySelector('[data-ask-log]');
            if (!log) return;
            log.innerHTML = logHtml();
            /* A long answer is read from its start. */
            const last = log.lastElementChild;
            if (last && last.offsetHeight > log.clientHeight) last.scrollIntoView({ block: 'start' });
            else log.scrollTop = log.scrollHeight;
            const n = document.getElementById('ask-left');
            if (n) n.textContent = leftText();
            const b = document.querySelector('[data-ask-form] .chat-send');
            if (b) b.disabled = waiting;
        }

        function problem(code) {
            if (code === 'my-limit') return T('You used all your AI questions for today. You can ask again after 8:00 AM. The app still answers these:', 'Naubos mo na ang mga tanong mo sa AI ngayong araw. Puwede ka ulit magtanong pagkalipas ng 8:00 AM. Nasasagot pa rin ng app ang mga ito:');
            if (code === 'ai-limit') return T('The free AI is used up for today. It is back at 8:00 AM. The app still answers these:', 'Ubos na ang libreng AI ngayong araw. Babalik ito nang 8:00 AM. Nasasagot pa rin ng app ang mga ito:');
            if (code === 'too-many') return T('Too many questions at once. Wait a minute and try again.', 'Masyadong sunod-sunod ang tanong. Maghintay ng isang minuto at subukan ulit.');
            if (code === 'ai-off' || code === 'no-relay' || code === 'not-found') return T('The AI helper is not turned on yet.', 'Hindi pa naka-on ang AI helper.');
            if (code === 'ai-busy') return T('The AI is busy. Try again in a moment.', 'Busy ang AI. Subukan ulit maya-maya.');
            if (code === 'not-signed-in' || code === 'sign-in-expired' || code === 'not-allowed') return T('Sign in to the online account first.', 'Kailangan munang naka-join ang phone na ito sa schedule.');
            return T('The AI needs the internet and no answer came. Without internet, the app still answers these:', 'Kailangan ng AI ang internet at walang dumating na sagot. Kahit walang internet, nasasagot ng app ang mga ito:');
        }

        async function call(question, history) {
            const url = await o.relayUrl();
            if (!url) return { ok: false, error: 'no-relay' };
            const token = await o.idToken();
            if (!token) return { ok: false, error: 'not-signed-in' };
            const stop = new AbortController();
            const timer = setTimeout(() => stop.abort(), 45000);
            try {
                const res = await fetch(url + '/ask', {
                    method: 'POST',
                    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ q: question, history, lang: o.lang() }),
                    signal: stop.signal,
                });
                const body = await res.json().catch(() => ({}));
                return Object.assign({}, body, { ok: res.ok && !!body.answer });
            } finally {
                clearTimeout(timer);
            }
        }

        /* The schedule for the app's own answers: loaded when the screen opens, kept for a minute. */
        let known = null;
        function factsNow() {
            if (!o.facts) return Promise.resolve(null);
            if (!known || Date.now() - known.at > 60000) {
                const mine = { at: Date.now(), job: null };
                mine.job = Promise.resolve().then(o.facts).then((f) => { if (f && f.cached) mine.at -= 45000; if (f && f.local) mine.at = 0; return f; })
                    .catch((error) => { console.warn('ask facts', error); mine.at = 0; return null; });
                known = mine;
            }
            return known.job;
        }
        async function own(question) {
            const base = { leader: o.leader(), lang: o.lang() };
            /* A how-to needs no schedule, so it doesn't wait for one. */
            const guide = instant(question, base);
            if (guide) return guide;
            const f = await factsNow();
            return f ? instant(question, Object.assign({}, f, base)) : null;
        }

        /** again: the question the app answered, now for the AI. */
        async function send(text, again) {
            const question = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX);
            if (!question || waiting) return;
            let past = list.filter((m) => m.role !== 'error');
            if (again) past = past.slice(0, -2);
            const history = past.slice(-4).map((m) => ({ role: m.role, text: m.text }));
            const last = past[past.length - 1];
            if (!again) {
                list.push({ role: 'user', text: question });
                const box = document.querySelector('[data-ask-form] textarea');
                if (box) { box.value = ''; box.style.height = ''; }
            }
            waiting = true;
            draw();
            const started = owner;
            let quick = null;
            if (!again) {
                try { quick = await own(question); } catch (error) { console.warn('ask', error); }
            }
            /* After an answer of the AI, "Sino ang kasama ko?" can be about that answer: the AI goes first. */
            const first = quick && !(quick.follow && last && last.role === 'assistant' && !last.quick);
            let r = null;
            if (!first) {
                try { r = await call(question, history); } catch (error) { console.warn('ask', error); r = { ok: false, error: 'offline' }; }
            }
            if (started !== owner) return; /* someone else signed in meanwhile */
            waiting = false;
            if (r && r.ok) {
                list.push({ role: 'assistant', text: String(r.answer) });
                if (Number.isFinite(r.left)) left = r.left;
            } else {
                if (r && r.error === 'my-limit') left = 0;
                if (quick) list.push({ role: 'assistant', text: quick.text, quick: question });
                else {
                    /* The question goes back in the box, so it can be sent again without typing. */
                    if (!again) list.pop();
                    list.push({ role: 'error', text: problem(r.error), chips: /^(my-limit|ai-limit|offline)$/.test(r.error) || !r.error });
                    const box = document.querySelector('[data-ask-form] textarea');
                    if (box && !box.value) box.value = question;
                }
            }
            draw();
        }

        /**
         * True when the relay has the AI turned on. Asked again after a day (yes) or 10 minutes (no).
         * The home screen waits for this, so after 2 seconds it goes on with what was known before.
         */
        function ready() {
            let saved = null;
            try { saved = JSON.parse(localStorage.getItem(READY_KEY) || 'null'); } catch (_) { /* ask the relay */ }
            if (saved && Date.now() - saved.at < (saved.on ? 24 * HOUR : HOUR / 6)) return Promise.resolve(saved.on);
            const old = !!(saved && saved.on);
            return Promise.race([askRelay(old), new Promise((resolve) => { setTimeout(() => resolve(old), 2000); })]);
        }
        async function askRelay(old) {
            const stop = new AbortController();
            const timer = setTimeout(() => stop.abort(), 10000);
            try {
                const url = await o.relayUrl();
                if (!url) return false;
                const res = await fetch(url + '/health', { signal: stop.signal });
                const body = await res.json();
                const on = !!(body && body.ai);
                try { localStorage.setItem(READY_KEY, JSON.stringify({ on, at: Date.now() })); } catch (_) { /* full */ }
                return on;
            } catch (_) {
                return old; /* offline: as it was */
            } finally {
                clearTimeout(timer);
            }
        }

        function clear() { list.length = 0; left = null; known = null; waiting = false; owner = ''; }

        document.addEventListener('click', (event) => {
            const chip = event.target instanceof Element && event.target.closest('[data-ask-chip]');
            if (chip) send(chip.textContent);
            const more = event.target instanceof Element && event.target.closest('[data-ask-ai]');
            const m = list[list.length - 1];
            if (more && m && m.quick) send(m.quick, true);
        });

        return { html, send, ready, clear, MAX };
    }

    /**
     * The member's facts from Firestore, the same queries as the home screen, so the phone's offline
     * copy has them. Offline or slow: that copy. db: Firestore; today: 'YYYY-MM-DD'; time: 'HH:MM'.
     */
    async function memberFacts(db, me, today, time) {
        let cached = false;
        const read = async (query) => {
            if (root.navigator.onLine !== false) {
                let timer;
                try {
                    return await Promise.race([query.get({ source: 'server' }), new Promise((_, no) => { timer = setTimeout(() => no(new Error('slow')), 5000); })]);
                } catch (error) {
                    if (error && error.code === 'permission-denied') throw error;
                } finally { clearTimeout(timer); }
            }
            cached = true;
            return query.get({ source: 'cache' });
        };
        const docs = (snap) => { const out = []; if (snap) snap.forEach((d) => out.push(Object.assign({}, d.data(), { id: Number(d.id) || d.id }))); return out; };
        const until = root.BoardCore.addDays(today, root.BoardCore.SCHEDULE_DAYS);
        const [events, boards, requests] = await Promise.all([
            read(db.collection('events').where('date', '>=', today).where('date', '<=', until).orderBy('date').limit(40)),
            read(db.collection('board').where('date', '>=', today).limit(40)).catch(() => null),
            read(db.collection('proxies').where('date', '==', today)).catch(() => null),
        ]);
        /* An empty offline copy means "never loaded", not "no services". */
        if (cached && events.empty) return null;
        return { me: Number(me), today, time, cached, events: docs(events), boards: new Map(docs(boards).map((b) => [Number(b.id), b])), requests: docs(requests) };
    }

    root.AskCore = { create, instant, memberFacts };
}(typeof window !== 'undefined' ? window : globalThis));
