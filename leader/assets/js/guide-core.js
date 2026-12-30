/*
 * 1.58: "What do I do?": the guide for each post, before, during and after the service.
 * The same file as web/guide.js. The words below come from the ministry's minutes (Aug 2 and Dec 6, 2026) and
 * are always there, also offline. A leader can change each part: config/guide
 *   { parts: { before | during | after | 'post:<name>': { tl, en, name } }, at, by }   (rules 1.58)
 * and a part that is not there keeps the words below. Text: one step on each line; in a post, the first line
 * is what the post is for.
 *
 *   GuideCore.create({ T, lang, esc, icon, db: async () => firestore, store: 'key' })
 *     .page(role)   → html of the usher's page
 *     .refresh()    → asks the server; true when the words changed
 */
(function (root) {
    'use strict';

    const GENERAL = ['before', 'during', 'after'];
    const lines = (list) => list.join('\n');
    const PARTS = {
        before: {
            en: lines(['If your class ends at 4:00 PM, help clean up and set up the chairs.',
                'If you have a class until 5:00 PM, bring your uniform or white shirt so you don’t need to go home first.',
                'Be at your post by 5:15 PM. Don’t swap posts.',
                'Don’t set out all the chairs at once, so the front fills up first. Add more only when needed.',
                'Watch the chairs that are not set out yet, so guests don’t just take them.']),
            tl: lines(['Kung 4:00 PM ang labas mo, tumulong sa paglilinis at pag-aayos ng upuan.',
                'Kung may 5:00 PM class ka, dalhin na ang uniform o white shirt para hindi ka na umuwi.',
                'Pumuwesto sa post mo bago mag-5:15 PM. Huwag makipagpalitan ng post.',
                'Huwag ilatag agad ang lahat ng upuan, para mapuno muna ang harap. Magdagdag lang kapag kulang.',
                'Bantayan ang mga upuang hindi pa nakalatag, para hindi basta kumuha ang mga guest.']),
        },
        during: {
            en: lines(['Smile, even when they don’t smile back.',
                'You go to the guest first. Don’t wait for them to come to you.',
                'Avoid chatting and crowding at the attendance area. It can be heard on the live stream.',
                'Don’t use your phone.',
                'After the testimony, take an empty seat with the congregation.',
                'One of the two ushers at Attendance C/O stays at the back, beside the attendance, for late comers.']),
            tl: lines(['Ngumiti kahit hindi ka nginingitian.',
                'Ikaw ang unang lumapit. Huwag hintaying lumapit ang guest.',
                'Iwasan ang kuwentuhan at ang pagkukumpulan sa attendance area. Naririnig ito sa live stream.',
                'Huwag gumamit ng phone.',
                'Pagkatapos ng testimony, umupo sa bakanteng upuan kasama ng congregation.',
                'Isa sa dalawang Attendance C/O ang maiiwan sa likod, sa tabi ng attendance, para sa mga late.']),
        },
        after: {
            en: lines(['Talk to the guests and invite them to the next fellowship.',
                'Don’t go home yet. Help pack up the chairs and tables, and clean up.']),
            tl: lines(['Kausapin ang mga guest at yayaing bumalik sa susunod na fellowship.',
                'Huwag munang umuwi. Tumulong magligpit ng upuan at mesa, at maglinis.']),
        },
        'post:1st post': {
            name: '1st Post',
            en: lines(['You are the first face a guest sees.',
                'Greet everyone who arrives with a smile.',
                'Go to the guest. Don’t wait for them to come to you.',
                'Don’t chat with your partner while you are ushering.']),
            tl: lines(['Ikaw ang unang mukhang makikita ng guest.',
                'Batiin ang bawat dumarating nang nakangiti.',
                'Lapitan ang guest. Huwag hintaying siya ang lumapit.',
                'Huwag makipagkuwentuhan sa kapareha mo habang nag-u-usher.']),
        },
        'post:before attendance': {
            name: 'Before Attendance',
            en: lines(['You welcome the guests before they reach the attendance area.',
                'Meet the guest with a smile. Make them feel welcome.',
                'You go to them first. Don’t wait for them to come to you.',
                'Look for anyone who needs help, and help without being told.',
                'Don’t chat with your partner while you are ushering.']),
            tl: lines(['Ikaw ang sasalubong sa mga guest bago sila makarating sa attendance area.',
                'Salubungin ang guest nang nakangiti. Iparamdam na welcome siya.',
                'Ikaw ang unang lumapit. Huwag hintaying siya ang lumapit.',
                'Tingnan kung may nangangailangan ng tulong, at tumulong kahit hindi inuutusan.',
                'Huwag makipagkuwentuhan sa kapareha mo habang nag-u-usher.']),
        },
        'post:attendance': {
            name: 'Attendance C/O',
            en: lines(['You welcome and guide the guests at the attendance.',
                'Smile and be friendly to every guest who comes to the attendance.',
                'Keep the attendance area quiet. Don’t crowd or chat here, because it can be heard on the live stream.',
                'After the testimony, one of you two stays at the back, beside the attendance, to welcome and seat late comers.']),
            tl: lines(['Ikaw ang sasalubong at gagabay sa mga guest sa attendance.',
                'Ngumiti at maging magiliw sa bawat guest na lumalapit sa attendance.',
                'Panatilihing tahimik ang attendance area. Huwag magkumpulan o magkuwentuhan dito, dahil naririnig ito sa live stream.',
                'Pagkatapos ng testimony, isa sa inyong dalawa ang maiiwan sa likod, sa tabi ng attendance. Siya ang sasalubong at magpapaupo sa mga late.']),
        },
        'post:after attendance': {
            name: 'After Attendance',
            en: lines(['You bring the guest to a seat.',
                'Lead the guest to the front.',
                'If they don’t want the front, don’t insist. Seat them in the middle.',
                'Show the way with an open hand. Don’t point with a finger.']),
            tl: lines(['Ikaw ang maghahatid sa guest sa upuan niya.',
                'Dalhin ang guest sa harap.',
                'Kung ayaw niya sa harap, huwag pilitin. Paupuin siya sa gitna.',
                'Bukas na palad ang gamitin sa pagtuturo ng daan. Huwag manuro gamit ang daliri.']),
        },
    };
    const MAX = 1500;

    /** The part of a post. "Attendance", "Attendance C/O" and "attendance c/o." are the same post. */
    const keyOf = (role) => 'post:' + String(role || '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/\s*\bc\s*\/\s*o\b\.?$/, '').slice(0, 80);

    /** The steps of a text: one on each line, without the marks people type before them. */
    const steps = (text) => String(text || '').split('\n').map((l) => l.replace(/^\s*(?:[•*–-]\s+|[•])/, '').trim()).filter(Boolean);

    /** What was typed, tidied: the same steps, no empty lines. */
    const clean = (text) => steps(String(text || '').replace(/\r\n?/g, '\n')).join('\n').slice(0, MAX);

    /** One part: the leaders' words, else the built-in ones, else null. */
    function part(saved, key) {
        const own = saved && saved[key];
        const base = PARTS[key];
        if (!own || !String(own.tl || own.en || '').trim()) return base ? { tl: base.tl, en: base.en, name: base.name, own: false } : null;
        return { tl: String(own.tl || ''), en: String(own.en || ''), name: String(own.name || (base && base.name) || ''), own: true };
    }

    /** In the chosen language; a part written in one language only is shown in that one. */
    const words = (p, lang) => (lang === 'en' ? p.en || p.tl : p.tl || p.en);

    /** The posts with a guide, in the order of the line-up, then the ones a leader added. */
    function posts(saved) {
        const keys = Object.keys(PARTS).filter((k) => k.startsWith('post:'));
        for (const k of Object.keys(saved || {}).sort()) if (k.startsWith('post:') && !keys.includes(k)) keys.push(k);
        return keys.map((key) => Object.assign({ key }, part(saved, key))).filter((p) => p.name);
    }

    function create(o) {
        const { T, esc } = o;
        let saved = read();

        function read() {
            try { return JSON.parse(localStorage.getItem(o.store)) || {}; } catch (_) { return {}; }
        }
        function keep(parts) {
            const next = parts && typeof parts === 'object' ? parts : {};
            const changed = JSON.stringify(sorted(next)) !== JSON.stringify(sorted(saved));
            saved = next;
            try { localStorage.setItem(o.store, JSON.stringify(next)); } catch (_) { /* full storage */ }
            return changed;
        }
        const sorted = (m) => Object.keys(m).sort().map((k) => [k, m[k].tl, m[k].en, m[k].name]);

        /** Asks the server. Not there yet, or older rules: the built-in words. */
        async function refresh() {
            const db = await o.db();
            const snap = await db.doc('config/guide').get();
            if (!snap.exists && snap.metadata.fromCache) return false;
            return keep(snap.exists ? (snap.data() || {}).parts : {});
        }

        const list = (items) => (items.length ? `<ul class="gd-steps">${items.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : '');
        const postHtml = (p) => {
            const [lead, ...rest] = steps(words(p, o.lang()));
            return `<p class="gd-lead">${esc(lead)}</p>${list(rest)}`;
        };
        const titles = () => ({ before: T('Before the service', 'Bago ang service'), during: T('During the service', 'Habang may service'), after: T('After the service', 'Pagkatapos ng service') });

        /** The usher's page: their own post on top (role), what every post does, then the other posts. */
        function page(role) {
            const all = posts(saved);
            const mine = role ? all.find((p) => p.key === keyOf(role)) : null;
            const others = all.filter((p) => p !== mine);
            const t = titles();
            return `${role ? `<section class="uh-card gd-card gd-mine"><p class="uh-aside">${T('Your post', 'Duty mo')}</p><h2>${esc(role)}</h2>
                ${mine ? postHtml(mine) : `<p>${T('There is no guide for this post yet. Ask your Director.', 'Wala pang gabay para sa post na ito. Magtanong sa Director.')}</p>`}</section>` : ''}
                <section class="uh-card gd-card"><h2>${T('For every post', 'Para sa lahat ng post')}</h2>
                ${GENERAL.map((k) => `<h3>${t[k]}</h3>${list(steps(words(part(saved, k), o.lang())))}`).join('')}</section>
                <section class="uh-card gd-card gd-others"><h2>${role ? T('The other posts', 'Ang ibang post') : T('Each post', 'Bawat post')}</h2>
                ${others.map((p) => `<details class="gd-post"><summary><span>${esc(p.name)}</span>${o.icon('chevron')}</summary>${postHtml(p)}</details>`).join('')}</section>`;
        }

        /** The way to the page from a duty. */
        const link = (href) => `<a class="gd-link" href="${esc(href)}">${o.icon('guide')}<span>${T('What do I do?', 'Ano ang gagawin ko?')}</span>${o.icon('chevron')}</a>`;

        /** Draws an open page again after refresh(), with the same posts open. box = the element that holds page(role). */
        function redraw(box, role) {
            const open = Array.from(box.querySelectorAll('details[open] > summary')).map((s) => s.textContent);
            box.innerHTML = page(role);
            box.querySelectorAll('details').forEach((d) => { d.open = open.includes(d.querySelector('summary').textContent); });
        }

        return { page, link, refresh, redraw, titles, keep, saved: () => saved };
    }

    root.GuideCore = { create, keyOf, steps, clean, part, posts, PARTS, GENERAL, MAX,
        ICON: '<path d="M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2Z"/><path d="M4 20a2 2 0 0 0 2 1h13v-3M8 7h7M8 11h5"/>' };
}(typeof window !== 'undefined' ? window : globalThis));
