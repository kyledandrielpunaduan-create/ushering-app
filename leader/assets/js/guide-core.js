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
 *
 * 1.60: the page for new ushers (parts 'new:...', changed by leaders in the same way) and its card on Home, which stays
 * until "I have read it" is tapped on this phone. A line "Title: text" is shown with its title.
 *     .newPage()  .newCard()  .newBack(fn)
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
    /* What a new usher reads before the first duty. Deadlines: Kyle's rules of Dec 22 and 23, 2026, newer than the minutes. */
    const NEW = {
        'new:what': ['What is ushering?', 'Ano ang ushering?'],
        'new:day': ['Service day', 'Araw ng service'],
        'new:duty': ['When you have a duty', 'Kapag may duty ka'],
        'new:attitude': ['An usher’s attitude', 'Ugali ng usher'],
        'new:outside': ['Outside the service', 'Sa labas ng service'],
    };
    Object.assign(PARTS, {
        'new:what': {
            en: lines(['It is part of serving God.',
                'It is a privilege, not a burden. Do it willingly, with your whole heart.',
                'New people first get to know CCCM through you.']),
            tl: lines(['Parte ito ng pagse-serve kay God.',
                'Privilege ito, hindi burden. Gawin nang buong puso at kusang-loob.',
                'Sa iyo unang nakikilala ng mga bagong dating ang CCCM.']),
        },
        'new:day': {
            en: lines(['Service: Thursday, 5:30 PM to 7:00 PM',
                'Arrive: At your post by 5:15 PM',
                'Wear: Uniform. If you don’t have one yet, wear a white shirt. Tell the Director if you want one made.']),
            tl: lines(['Service: Thursday, 5:30 PM hanggang 7:00 PM',
                'Dating: Nasa post na bago mag-5:15 PM',
                'Suot: Uniform. Kung wala ka pa, white shirt muna. Sabihan ang Director kung gusto mong magpagawa.']),
        },
        'new:duty': {
            en: lines(['Monday: The schedule is in the app. Check if you have a post.',
                'Until Wednesday, 11:59 PM: Tap “I accept” or “I can’t”. If you can’t, give the reason and help look for a replacement. The Director chooses.',
                'Thursday, 12:00 AM to 5:30 PM: If you suddenly can’t come, you find your own replacement. Use “Find a replacement” on your duty.',
                'If you are late: If there is still work when you arrive, you take over and get the credit. If it is done, the replacement gets the credit.']),
            tl: lines(['Monday: Nasa app na ang schedule. Tingnan kung may post ka.',
                'Hanggang Wednesday, 11:59 PM: Pindutin ang “Tanggap ko” o “Hindi ko kaya”. Kung hindi mo kaya, ilagay ang dahilan at tumulong maghanap ng kapalit. Ang Director ang pipili.',
                'Thursday, 12:00 AM hanggang 5:30 PM: Kung biglang hindi ka puwede, ikaw na ang maghahanap ng kapalit. Gamitin ang “Hanap ng kapalit” sa duty mo.',
                'Kung na-late ka: Kung may gawain pa pagdating mo, ikaw ang magpapatuloy at sa iyo ang credit. Kung tapos na, sa pumalit ang credit.']),
        },
        'new:attitude': {
            en: lines(['Approachable: A real smile, not a fake one. Make guests feel welcome and heard.',
                'Accountable: Know your responsibility and do it for the Lord.',
                'Observant: Notice who needs help.',
                'Shows initiative: Act without being told.']),
            tl: lines(['Approachable: Totoong ngiti, hindi plastikan. Iparamdam sa guest na welcome siya at pinakikinggan.',
                'Accountable: Alamin ang responsibilidad mo at gawin ito para sa Lord.',
                'Observant: Tingnan kung sino ang nangangailangan ng tulong.',
                'May initiative: Kumilos kahit hindi inuutusan.']),
        },
        'new:outside': {
            en: lines(['Take this attitude everywhere. Smile at people you meet, on or off campus.',
                'Greet fellow members even if you are not often together.',
                'Be a blessing on social media. Be careful with your notes and posts.',
                'Tell the Director about your decisions in the ministry.']),
            tl: lines(['Dalhin ang ugaling ito kahit saan. Ngumiti kapag may nakasalubong, sa loob o labas ng campus.',
                'Pansinin ang kapwa miyembro kahit hindi mo siya madalas makasama.',
                'Maging blessing sa social media. Mag-ingat sa mga note at post mo.',
                'Ipaalam sa Director ang mga desisyon mo sa ministry.']),
        },
    });
    const MAX = 1500;

    /** The part of a post. "Attendance", "Attendance C/O" and "attendance c/o." are the same post. */
    const keyOf = (role) => 'post:' + String(role || '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/\s*\bc\s*\/\s*o\b\.?$/, '').slice(0, 80);

    /** The steps of a text: one on each line, without the marks people type before them. */
    const steps = (text) => String(text || '').split('\n').map((l) => l.replace(/^\s*(?:[•*–-]\s+|[•])/, '').trim()).filter(Boolean);

    /** "Monday: the schedule is out" → ['Monday', 'the schedule is out']; a line without a title → ['', line]. */
    const titled = (step) => { const m = /^([^:]{1,40}(?::\d\d[^:]{0,40})*): +(.+)$/.exec(step); return m ? [m[1], m[2]] : ['', step]; };

    /** The steps as a list, each with its title when it has one. */
    const listHtml = (items, esc) => {
        const all = items.map(titled);
        if (!all.length) return '';
        return all.some(([t]) => t) ? `<ul class="gd-titled">${all.map(([t, text]) => `<li>${t ? `<strong>${esc(t)}</strong>` : ''}<span>${esc(text)}</span></li>`).join('')}</ul>`
            : `<ul class="gd-steps">${items.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`;
    };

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

        /* 1.60: the page for new ushers. */
        const readKey = o.store + '-new-read';
        const wasRead = () => { try { return !!localStorage.getItem(readKey); } catch (_) { return false; } };
        let back = null;

        function newPage() {
            return `${Object.keys(NEW).map((k) => `<section class="uh-card gd-card" data-new="${k.slice(4)}"><h2>${T(...NEW[k])}</h2>${listHtml(steps(words(part(saved, k), o.lang())), esc)}</section>`).join('')}
                <div class="gd-end"><a class="button-secondary button-block" href="${esc(o.guideHref)}">${T('Guide for each post', 'Gabay sa bawat post')}</a>
                ${wasRead() ? '' : `<button type="button" class="button button-block" data-gd-read>${T('I have read it', 'Nabasa ko na')}</button>`}</div>`;
        }

        /** On Home, until it was read on this phone. */
        const newCard = () => (wasRead() ? '' : `<section class="uh-card gd-card gd-new" aria-labelledby="gd-new-title"><h2 id="gd-new-title">${T('New to ushering?', 'Bago ka lang sa ushering?')}</h2>
            <p>${T('Read this before your first duty: the time, what to wear, and what to do when you can’t come.', 'Basahin muna ito bago ang una mong duty: oras, suot, at ang gagawin kapag hindi ka puwede.')}</p>
            <a class="button button-block" href="${esc(o.newHref)}">${T('Read', 'Basahin')}</a></section>`);

        document.addEventListener('click', (e) => {
            if (!e.target.closest || !e.target.closest('[data-gd-read]')) return;
            try { localStorage.setItem(readKey, String(Date.now())); } catch (_) { /* full storage: the card stays */ }
            if (back) back();
        });

        /** Draws an open page again after refresh(), with the same posts open. box = the element that holds page(role). */
        function redraw(box, role) {
            const open = Array.from(box.querySelectorAll('details[open] > summary')).map((s) => s.textContent);
            box.innerHTML = page(role);
            box.querySelectorAll('details').forEach((d) => { d.open = open.includes(d.querySelector('summary').textContent); });
        }

        return { newPage, newCard, newBack: (fn) => { back = fn; }, page, link, refresh, redraw, titles, keep, saved: () => saved };
    }

    root.GuideCore = { create, keyOf, steps, clean, part, posts, listHtml, NEW, PARTS, GENERAL, MAX,
        ICON: '<path d="M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2Z"/><path d="M4 20a2 2 0 0 0 2 1h13v-3M8 7h7M8 11h5"/>' };
}(typeof window !== 'undefined' ? window : globalThis));
