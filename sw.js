/*
 * Service worker for the Ushering Ministry web app:
 *  - keeps the app's own files so it opens without internet,
 *  - shows a notification for every push from the leader's phone (Web Push through FCM).
 */
const CACHE = 'ushering-web-1';
const FILES = [
    './', 'index.html', 'app.css', 'app.js', 'config.js', 'manifest.webmanifest',
    'logo-heart.png', 'icon-180.png', 'icon-192.png', 'icon-512.png',
    'vendor/firebase-app-compat.js', 'vendor/firebase-auth-compat.js',
    'vendor/firebase-firestore-compat.js', 'vendor/firebase-messaging-compat.js',
];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()));
});

/* Own files: network first (so updates show), cache when offline. Everything else: untouched. */
self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
    event.respondWith(fetch(req).then((res) => {
        if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./'))));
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
    };
}

self.addEventListener('push', (event) => {
    const n = readPush(event);
    event.waitUntil(self.registration.showNotification(n.title, {
        body: n.body,
        tag: n.tag,
        icon: 'icon-192.png',
        badge: 'icon-192.png',
        data: { url: self.registration.scope },
    }));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
        for (const c of list) {
            if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
        }
        return self.clients.openWindow(url);
    }));
});
