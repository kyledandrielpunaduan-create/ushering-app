/*
 * 1.11: language of the usher screens (review N6). The usher picks Taglish or
 * English on their own phone; the leader screens stay in English.
 *
 *   App.UsherLang.t('English text', 'Taglish text')  → the text in the chosen language
 *   App.UsherLang.lang()                            → 'tl' | 'en'
 *   App.UsherLang.switcher()                        → the Taglish | English buttons
 *
 * What the usher sends (the reason they can't serve) is saved in English, so
 * the leader always reads the same words; only the labels change.
 */
(function () {
    'use strict';

    const KEY = 'ushering-usher-lang';
    const DEFAULT = 'tl';

    function lang() {
        let v = null;
        try { v = localStorage.getItem(KEY); } catch (_) { /* private mode */ }
        return v === 'en' || v === 'tl' ? v : DEFAULT;
    }

    function setLang(v) {
        try { localStorage.setItem(KEY, v === 'en' ? 'en' : 'tl'); } catch (_) { /* private mode */ }
        document.documentElement.lang = v === 'en' ? 'en' : 'tl';
    }

    const t = (en, tl) => (lang() === 'tl' && tl ? tl : en);

    /* The reasons are stored in English; these are only the labels. */
    const REASON_TL = { Work: 'Trabaho', Sick: 'May sakit', 'Out of town': 'Wala sa bayan', Family: 'Pamilya', Other: 'Iba pa' };

    /** "Sick: fever" → "May sakit: fever" in Taglish. */
    function reason(text) {
        const raw = String(text || '');
        if (lang() !== 'tl') return raw;
        const key = Object.keys(REASON_TL).find((k) => raw === k || raw.startsWith(k + ': '));
        return key ? REASON_TL[key] + raw.slice(key.length) : raw;
    }

    const DAYS_TL = ['Linggo', 'Lunes', 'Martes', 'Miyerkules', 'Huwebes', 'Biyernes', 'Sabado'];

    /** The date label above a card: "today" / "in 3 days" → "Ngayon" / "Sa loob ng 3 araw". */
    function relative(iso, englishText) {
        if (lang() !== 'tl') return englishText;
        const en = String(englishText || '').toLowerCase();
        if (en === 'today') return 'Ngayong araw';
        if (en === 'tomorrow') return 'Bukas';
        if (en === 'yesterday') return 'Kahapon';
        let m = /^in (\d+) days$/.exec(en);
        if (m) {
            const n = Number(m[1]);
            if (n <= 6 && /^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) {
                const [y, mo, d] = iso.split('-').map(Number);
                return 'Sa ' + DAYS_TL[new Date(y, mo - 1, d).getDay()];
            }
            return `Pagkalipas ng ${n} araw`;
        }
        m = /^(\d+) days ago$/.exec(en);
        if (m) return `${m[1]} araw na ang nakalipas`;
        return englishText;
    }

    function switcher() {
        const cur = lang();
        const b = (v, label) => `<button type="button" class="usher-lang-btn" data-usher-lang="${v}" aria-pressed="${cur === v}">${label}</button>`;
        return `<div class="usher-lang" role="group" aria-label="${t('Language', 'Wika')}">
            <span class="usher-lang-label">${t('Language', 'Wika')}:</span>${b('tl', 'Taglish')}${b('en', 'English')}</div>`;
    }

    document.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-usher-lang]');
        if (!btn) return;
        setLang(btn.getAttribute('data-usher-lang'));
        if (window.App && typeof window.App.rerender === 'function') window.App.rerender();
    });

    window.App = window.App || {};
    window.App.UsherLang = { lang, setLang, t, reason, relative, switcher, REASON_TL };
}());
