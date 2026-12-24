/*
 * Keeps the leader app's own files, so it opens on this computer without internet.
 * Network first, so an update shows at once. Only touches its own cache, never the usher app's.
 */
const CACHE = 'ushering-leader-1.21-899946d3';
const FILES = [
    "./",
    "assets/css/app.css",
    "assets/css/board.css",
    "assets/css/pages-account.css",
    "assets/css/pages-events.css",
    "assets/css/pages-members.css",
    "assets/css/pages-online.css",
    "assets/css/pages-operations.css",
    "assets/css/pages-usher.css",
    "assets/css/redesign.css",
    "assets/css/shell.css",
    "assets/css/theme.css",
    "assets/css/ui.css",
    "assets/fonts/BricolageGrotesque-OFL.txt",
    "assets/fonts/Figtree-OFL.txt",
    "assets/fonts/bricolage-grotesque.woff2",
    "assets/fonts/figtree.woff2",
    "assets/img/logo-heart.png",
    "assets/img/logo.png",
    "assets/js/ask-core.js",
    "assets/js/board-core.js",
    "assets/js/core.js",
    "assets/js/db.js",
    "assets/js/leader-signin.js",
    "assets/js/online-ask.js",
    "assets/js/online-avail.js",
    "assets/js/online-board.js",
    "assets/js/online-chat.js",
    "assets/js/online-config.js",
    "assets/js/online-home.js",
    "assets/js/online-proxy.js",
    "assets/js/online-reply.js",
    "assets/js/pages-account.js",
    "assets/js/pages-events.js",
    "assets/js/pages-members.js",
    "assets/js/pages-online.js",
    "assets/js/pages-operations.js",
    "assets/js/pages-reports.js",
    "assets/js/photo-crop.js",
    "assets/js/photos.js",
    "assets/js/reply-core.js",
    "assets/js/rotation-import.js",
    "assets/js/suggest.js",
    "assets/js/ui.js",
    "assets/js/usher-lang.js",
    "desktop.css",
    "desktop.js",
    "index.html",
    "vendor/bcrypt.min.js",
    "vendor/firebase-app-compat.js",
    "vendor/firebase-auth-compat.js",
    "vendor/firebase-firestore-compat.js",
    "vendor/sql-wasm-binary.js",
    "vendor/sql-wasm.js"
];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ushering-leader-') && k !== CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
    event.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
        if (res && res.ok) {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
        }
        return res;
    }).catch(() => caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true })
        .then((hit) => hit || (req.mode === 'navigate' ? c.match('./') : Response.error())))));
});
