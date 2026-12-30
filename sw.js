/*
 * Service worker for the Ushering Ministry web app:
 *  - keeps the app's own files so it opens without internet,
 *  - shows a notification for every push (Web Push through FCM) from the leader's phone or
 *    the relay (chat messages, a leader changing your answer); tapping it opens that screen.
 */
const CACHE = 'ushering-web-52'; // one higher with every version: then the new files replace the old ones at once
/* web-1.22: the leader app for computers is under this scope too, with its own service worker and cache. */
const LEADER = new URL('leader/', self.registration.scope).href;
/* web-1.39: the download page (one link for every device) and its APK always come from the internet. */
const GET = new URL('get/', self.registration.scope).href;
/* web-1.40: the colours are one file for both apps, and it lies in the leader's folder. */
const COLORS = 'leader/assets/css/colors.css';
const FILES = [
    COLORS,
    './', 'index.html', 'app.css', 'board.css', 'desktop.css', 'home.css', 'app.js', 'home.js', 'board.js', 'reply.js', 'ask.js', 'profile.js', 'serving.js', 'presence.js', 'motion.js', 'confirm.js', 'guide.js', 'guide.css', 'photo-crop.js', 'account.js', 'settings.js', 'profile.css', 'confirm.css', 'config.js', 'theme-first.js', 'manifest.webmanifest',
    'logo-heart.png', 'icon-180.png', 'icon-192.png', 'icon-512.png',
    'vendor/firebase-app-compat.js', 'vendor/firebase-auth-compat.js',
    'vendor/firebase-firestore-compat.js', 'vendor/firebase-messaging-compat.js', 'vendor/firebase-database-compat.js',
    'fonts/bricolage-grotesque.woff2', 'fonts/figtree.woff2',
];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ushering-web-') && k !== CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()));
});

/*
 * Own files: from this phone at once, so the app opens without waiting for the internet (web-1.35; before,
 * every file was asked for first). Each one is also checked in the background for the next time. A new
 * version comes in with a new CACHE name: it is fetched whole, takes over, and app.js opens it.
 */
self.addEventListener('fetch', (event) => {
    const req = event.request;
    const shared = req.url === self.registration.scope + COLORS && !req.referrer.startsWith(LEADER);
    if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin || (req.url.startsWith(LEADER) && !shared) || req.url.startsWith(GET)) return;
    const cache = caches.open(CACHE);
    const kept = cache.then((c) => c.match(req, { ignoreSearch: true }));
    const fresh = fetch(req, { cache: 'no-cache' }).then(async (res) => {
        if (res && res.ok) await (await cache).put(req, res.clone());
        return res;
    });
    event.waitUntil(fresh.catch(() => {}));
    event.respondWith(kept.then((hit) => hit || fresh.catch(async () => (req.mode === 'navigate' && await (await cache).match('./')) || Response.error())));
});

function readPush(event) {
    let payload = {};
    try { payload = event.data ? event.data.json() : {}; } catch (_) {
        try { payload = { data: { body: event.data.text() } }; } catch (__) { payload = {}; }
    }
    const data = Object.assign({}, payload.data || {}, payload.notification || {});
    return {
        title: data.title || 'Ushering Ministry',
        body: data.body || 'You have a new duty. Open the app to see it.',
        tag: data.tag || ('ushering-' + Date.now()),
        hash: hashFor(data.route),
    };
}

/* The app's screen for a notification's route: a chat opens that chat, the rest the duties. */
function hashFor(route) {
    const m = /^usher\/chat\?with=([ml][A-Za-z0-9]{1,40})$/.exec(String(route || ''));
    if (m) return '#chat=' + m[1];
    const p = /^usher\/home\?proxy=([0-9]{1,20})$/.exec(String(route || ''));
    if (p) return '#proxy=' + p[1];
    if (route === 'usher/chats') return '#chats';
    /* web-1.17: an announcement opens the announcements. */
    if (route === 'usher/news') return '#news';
    return '';
}

self.addEventListener('push', (event) => {
    const n = readPush(event);
    event.waitUntil(self.registration.showNotification(n.title, {
        body: n.body,
        tag: n.tag,
        icon: 'icon-192.png',
        badge: 'icon-192.png',
        data: { url: self.registration.scope + n.hash, hash: n.hash },
    }));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification.data || {};
    const url = data.url || self.registration.scope;
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
        for (const c of list) {
            if (c.url.startsWith(self.registration.scope) && !c.url.startsWith(LEADER) && !c.url.startsWith(GET) && 'focus' in c) {
                c.postMessage({ open: data.hash || '' });
                return c.focus();
            }
        }
        return self.clients.openWindow(url);
    }));
});
