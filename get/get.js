/*
 * One download link for every device: finds out what opened the page and shows the app with the one button for it.
 *  - Android: the APK in this folder. iPhone and iPad: no file, the web app goes on the Home Screen.
 *  - Computer: the browser installs the web app when it can, else it opens it.
 * Messenger's own browser often blocks downloads and installing, so there the button first goes to Chrome or Safari.
 * A link like …/get/#code=ABCD1234 also shows the invite code and hands it to the web app.
 *
 * New APK: put it in this folder, delete the old one, change APK below and the link in index.html's noscript.
 * Never an APK older than 1.48: those hold the members' names.
 */
(function () {
    'use strict';

    const APK = { version: '1.51', file: 'UsheringMinistry-1.51.apk', size: '1.4 MB', android: '7' };
    const APP = '../';
    const LANG_KEY = 'ushering-usher-lang'; // the web app's own choice of language
    const page = document.getElementById('page');
    const ua = navigator.userAgent;

    /* On the Home Screen or installed: this is the app, not the download page. */
    if (navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches)) {
        location.replace(APP + location.hash);
        return;
    }

    const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) { /* private mode */ } return null; };
    let lang = store(LANG_KEY) === 'en' ? 'en' : 'tl';
    const T = (en, tl) => (lang === 'tl' ? tl : en);

    function detect() {
        if (/Android/i.test(ua)) return 'android';
        /* An iPad says it is a Mac; a Mac has no touch screen. */
        if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
        return 'pc';
    }
    const found = detect();
    let device = found;
    const inApp = found !== 'pc' && (/FBAN|FBAV|FB_IAB|Messenger|Instagram|\bLine\/|TikTok|; wv\)/i.test(ua) || (found === 'ios' && !/Safari\//.test(ua)));
    const notSafari = found === 'ios' && !inApp && /CriOS|FxiOS|EdgiOS|OPT\/|DuckDuckGo/.test(ua);
    const macSafari = found === 'pc' && /Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrom(e|ium)\//.test(ua);
    const firefox = /Firefox\//.test(ua);

    const m = /code=([A-Za-z0-9-]+)/.exec(location.hash || '');
    const code = m ? m[1].replace(/-/g, '').toUpperCase().slice(0, 8) : '';
    const shown = code.length > 4 ? code.slice(0, 4) + '-' + code.slice(4) : code;
    const appLink = APP + (code ? '#code=' + code : '');
    const here = location.href.split('#')[0].split('?')[0] + (code ? '#code=' + code : '');

    /* Android reads what follows the last "#" as the intent, so the code before it survives. */
    const chromeLink = 'intent://' + here.replace(/^https?:\/\//, '') + '#Intent;scheme=https;package=com.android.chrome;end';
    const safariLink = 'x-safari-' + here;

    let installPrompt = null;
    let copied = '';

    const link = (href, text, more) => `<a class="main-button" href="${href}"${more || ''}>${text}</a>`;
    const steps = (list) => `<ol class="steps">${list.map((s) => `<li>${s}</li>`).join('')}</ol>`;
    const copyButton = (what, text, cls) => `<button type="button" class="${cls}" data-act="copy-${what}">${copied === what ? T('Copied', 'Nakopya na') : text}</button>`;
    const share = '<span class="share-icon" aria-hidden="true"></span>';

    function android() {
        const direct = `${APK.file}" download="${APK.file}`;
        const facts = `Version ${APK.version}, ${APK.size}. ${T(`For Android ${APK.android} and newer.`, `Para sa Android ${APK.android} pataas.`)}`;
        const away = inApp && found === 'android';
        return {
            action: away
                ? `${link(chromeLink, T('Open in Chrome to download', 'Buksan sa Chrome para ma-download'))}
                   <p>${T('Messenger often blocks downloads. If the button does nothing, tap ⋮ at the top, then “Open in external browser”.', 'Madalas harangan ng Messenger ang download. Kung walang nangyari sa button, pindutin ang ⋮ sa itaas, tapos “Open in external browser”.')}</p>
                   <p><a href="${direct}">${T('Download here anyway', 'Dito na lang mag-download')}</a></p>`
                : `${link(direct, T('Download for Android', 'I-download para sa Android'))}<p>${facts}</p>`,
            title: T('After you download', 'Pagkatapos ma-download'),
            steps: steps([
                T('Open the downloaded file: in the notification, or in <strong>Files</strong>, then <strong>Downloads</strong>.', 'Buksan ang na-download na file: sa notification, o sa <strong>Files</strong>, tapos <strong>Downloads</strong>.'),
                T('If your phone asks, tap <strong>Settings</strong>, turn on <strong>Allow from this source</strong>, then go back.', 'Kung magtanong ang phone, pindutin ang <strong>Settings</strong>, i-on ang <strong>Allow from this source</strong>, tapos bumalik.'),
                T('Tap <strong>Install</strong>, then <strong>Open</strong>.', 'Pindutin ang <strong>Install</strong>, tapos <strong>Open</strong>.'),
                T('Tap <strong>I’m an usher: join with an invite code</strong> and type your code.', 'Pindutin ang <strong>I’m an usher: join with an invite code</strong> at i-type ang code mo.'),
            ]),
            extra: `<h3>${T('It will not install?', 'Ayaw ma-install?')}</h3><p>${T('Your phone may warn you because the app is not from the Play Store. You can also use the app in Chrome, with nothing to download.', 'Puwedeng magbabala ang phone dahil hindi galing sa Play Store ang app. Puwede mo ring gamitin ang app sa Chrome, walang ida-download.')}</p>
                <p><a class="second-button" href="${appLink}">${T('Use it in the browser', 'Gamitin sa browser')}</a></p>`,
        };
    }

    function ios() {
        const away = inApp && found === 'ios';
        const other = away || notSafari;
        return {
            action: other
                ? `${link(safariLink, T('Open in Safari', 'Buksan sa Safari'))}
                   <p>${away ? T('It can’t be installed inside Messenger. If the button does nothing, tap ••• and choose “Open in external browser”, or copy the link and paste it in Safari.', 'Hindi ito mai-install sa loob ng Messenger. Kung walang nangyari sa button, pindutin ang ••• at piliin ang “Open in external browser”, o kopyahin ang link at i-paste sa Safari.')
        : T('Notifications need the app to be added from Safari. If the button does nothing, copy the link and paste it in Safari.', 'Para gumana ang abiso, sa Safari dapat i-install ang app. Kung walang nangyari sa button, kopyahin ang link at i-paste sa Safari.')}</p>
                   <p>${copyButton('link', T('Copy the link', 'Kopyahin ang link'), 'link-button')}</p>`
                : `${link('#install', T('Install on iPhone', 'I-install sa iPhone'), ' data-act="to-steps"')}
                   <p>${T('No file to download: you add the app to your Home Screen in 3 steps.', 'Walang file na ida-download: ilalagay mo ang app sa Home Screen sa 3 hakbang.')}</p>`,
            title: T('Add it to your Home Screen', 'Ilagay sa Home Screen'),
            steps: steps([
                T(`In Safari, tap <strong>Share</strong> ${share}. If you don’t see it, tap <strong>•••</strong> first.`, `Sa Safari, pindutin ang <strong>Share</strong> ${share}. Kung wala, pindutin muna ang <strong>•••</strong>.`),
                T('Scroll down and tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.', 'Mag-scroll pababa at pindutin ang <strong>Add to Home Screen</strong>, tapos <strong>Add</strong>.'),
                T('Open <strong>Ushering</strong> from your Home Screen and type your invite code.', 'Buksan ang <strong>Ushering</strong> sa Home Screen mo at i-type ang invite code mo.'),
            ]),
            extra: `<p>${T('Notifications need iOS 16.4 or newer. On an older iPhone you can still see your duties.', 'Kailangan ng iOS 16.4 pataas para sa abiso. Sa mas lumang iPhone, makikita mo pa rin ang mga duty mo.')}</p>`,
        };
    }

    function pc() {
        const open = T('Open the app', 'Buksan ang app');
        const how = macSafari ? T('In Safari, choose <strong>File</strong>, then <strong>Add to Dock</strong>.', 'Sa Safari, piliin ang <strong>File</strong>, tapos <strong>Add to Dock</strong>.')
            : (firefox ? T('To install it like a program, open this link in <strong>Chrome</strong> or <strong>Edge</strong>.', 'Para ma-install na parang program, buksan ang link na ito sa <strong>Chrome</strong> o <strong>Edge</strong>.')
                : T('In Chrome or Edge, click the <strong>install icon</strong> at the right end of the address bar, then <strong>Install</strong>.', 'Sa Chrome o Edge, i-click ang <strong>install icon</strong> sa dulong kanan ng address bar, tapos <strong>Install</strong>.'));
        return {
            action: installPrompt
                ? `<button type="button" class="main-button" data-act="install">${T('Install on this computer', 'I-install sa computer na ito')}</button>
                   <p><a href="${appLink}">${T('Or open it in the browser', 'O buksan na lang sa browser')}</a></p>`
                : `${link(appLink, open)}<p>${T('Works right in the browser, nothing to download.', 'Gumagana agad sa browser, walang ida-download.')}</p>`,
            title: T('How to install it', 'Paano i-install'),
            steps: steps([
                installPrompt ? T('Click <strong>Install on this computer</strong>, then <strong>Install</strong>.', 'I-click ang <strong>I-install sa computer na ito</strong>, tapos <strong>Install</strong>.') : how,
                T('Open <strong>Ushering Ministry</strong> from your desktop or Start menu.', 'Buksan ang <strong>Ushering Ministry</strong> sa desktop o Start menu.').replace(/desktop (or|o) Start menu/, macSafari ? 'Dock' : '$&'),
                T('Type your invite code.', 'I-type ang invite code mo.'),
            ]),
            extra: '',
        };
    }

    const NAMES = { android: 'Android', ios: 'iPhone / iPad', pc: 'Computer' };

    function draw() {
        document.documentElement.lang = lang;
        document.title = T('Get the Ushering Ministry app', 'I-download ang Ushering Ministry app');
        const v = { android, ios, pc }[device]();
        const wide = device === 'pc';
        const langs = [['tl', 'Taglish'], ['en', 'English']].map(([k, n]) => `<button type="button" data-act="lang" data-value="${k}" aria-pressed="${lang === k}">${n}</button>`).join('');
        const devices = Object.keys(NAMES).map((k) => `<button type="button" data-act="device" data-value="${k}" aria-pressed="${device === k}">${NAMES[k]}</button>`).join('');
        page.className = wide ? 'is-pc' : 'is-phone';
        page.innerHTML = `
            <header class="hero"><div class="hero-in">
                <div class="say">
                    <div class="top"><img src="../logo-heart.png" width="96" height="79" alt=""><div class="langs" role="group" aria-label="${T('Language', 'Wika')}">${langs}</div></div>
                    <h1>Ushering Ministry</h1>
                    <p class="lead">${T('See your duties, answer your leader and message fellow ushers.', 'Makita ang duty mo, sumagot sa leader at mag-message sa kapwa usher.')}</p>
                    <div class="action" id="action">${v.action}</div>
                </div>
                <div class="shot"><img src="${wide ? 'pc.webp' : 'phone.webp'}" width="${wide ? 1425 : 588}" height="${wide ? 640 : 1279}" alt="${T('The app’s home screen: your next duty, with buttons to accept or decline.', 'Home screen ng app: ang susunod mong duty, may button para tanggapin o tanggihan.')}"></div>
            </div></header>
            <main>
                <section class="how" id="install" tabindex="-1"><h2>${v.title}</h2>
                    ${shown ? `<p class="code">${T('Your invite code:', 'Ang invite code mo:')} <strong>${shown}</strong> ${copyButton('code', T('Copy', 'Kopyahin'), 'second-button')}</p>` : ''}
                    ${v.steps}
                    ${shown ? '' : `<p class="quiet">${T('No invite code yet? Ask your leader for one.', 'Wala ka pang invite code? Humingi sa leader mo.')}</p>`}
                    ${v.extra}</section>
                <section class="other"><h2>${T('Using another device?', 'Ibang device ang gamit mo?')}</h2>
                    <div class="devices" role="group" aria-label="Device">${devices}</div></section>
            </main>`;
    }

    async function copy(what) {
        const text = what === 'code' ? shown : here;
        try { await navigator.clipboard.writeText(text); } catch (_) {
            const box = document.createElement('textarea');
            box.value = text;
            box.className = 'off';
            document.body.appendChild(box);
            box.select();
            const ok = document.execCommand('copy');
            box.remove();
            if (!ok) return void window.prompt(T('Copy this:', 'Kopyahin ito:'), text);
        }
        copied = what;
        draw();
        const b = page.querySelector(`[data-act="copy-${what}"]`);
        if (b) b.focus();
        setTimeout(() => {
            copied = '';
            const now = page.querySelector(`[data-act="copy-${what}"]`);
            if (now) now.textContent = what === 'code' ? T('Copy', 'Kopyahin') : T('Copy the link', 'Kopyahin ang link');
        }, 2500);
    }

    page.addEventListener('click', async (e) => {
        const el = e.target.closest('[data-act]');
        if (!el) return;
        const act = el.getAttribute('data-act');
        const value = el.getAttribute('data-value');
        if (act === 'to-steps') {
            e.preventDefault(); // the address keeps its code
            const how = document.getElementById('install');
            how.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
            how.focus({ preventScroll: true });
        } else if (act === 'copy-code' || act === 'copy-link') {
            copy(act.slice(5));
        } else if (act === 'install' && installPrompt) {
            const p = installPrompt;
            installPrompt = null; // a browser lets it be used once
            p.prompt();
            await p.userChoice.catch(() => {});
            draw();
        } else if (act === 'lang' || act === 'device') {
            if (act === 'lang') { lang = value; store(LANG_KEY, value); } else device = value;
            draw();
            if (act === 'device') window.scrollTo(0, 0);
            const b = page.querySelector(`[data-act="${act}"][data-value="${value}"]`);
            if (b) b.focus({ preventScroll: true });
        }
    });

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        if (found !== 'pc') return;
        installPrompt = e;
        if (device === 'pc') draw();
    });

    draw();
})();
