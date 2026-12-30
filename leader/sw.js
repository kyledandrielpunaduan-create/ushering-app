/*
 * Keeps the leader app's own files, so it opens on this computer without internet.
 * From this computer at once (1.22), so it opens without waiting for the internet; each file is also checked in the
 * background. A new version has a new cache name: it is fetched whole and desktop.js opens it. Only touches its own cache, never the usher app's.
 */
const CACHE = 'ushering-leader-1.51-9f789a44';
const FILES = [
    "./",
    "assets/css/app.css",
    "assets/css/board.css",
    "assets/css/colors.css",
    "assets/css/confirm.css",
    "assets/css/guide.css",
    "assets/css/pages-account.css",
    "assets/css/pages-events.css",
    "assets/css/pages-members.css",
    "assets/css/pages-online.css",
    "assets/css/pages-operations.css",
    "assets/css/pages-usher.css",
    "assets/css/profile.css",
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
    "assets/js/account-core.js",
    "assets/js/ask-core.js",
    "assets/js/board-core.js",
    "assets/js/boot.js",
    "assets/js/confirm-core.js",
    "assets/js/core.js",
    "assets/js/db.js",
    "assets/js/guide-core.js",
    "assets/js/leader-signin.js",
    "assets/js/motion-core.js",
    "assets/js/one-password.js",
    "assets/js/online-account.js",
    "assets/js/online-ask.js",
    "assets/js/online-avail.js",
    "assets/js/online-board.js",
    "assets/js/online-chat.js",
    "assets/js/online-config.js",
    "assets/js/online-guide.js",
    "assets/js/online-home.js",
    "assets/js/online-profile.js",
    "assets/js/online-proxy.js",
    "assets/js/online-reply.js",
    "assets/js/online-settings.js",
    "assets/js/pages-account.js",
    "assets/js/pages-events.js",
    "assets/js/pages-members.js",
    "assets/js/pages-online.js",
    "assets/js/pages-operations.js",
    "assets/js/pages-reports.js",
    "assets/js/photo-crop.js",
    "assets/js/photos.js",
    "assets/js/presence-core.js",
    "assets/js/profile-core.js",
    "assets/js/reply-core.js",
    "assets/js/rotation-import.js",
    "assets/js/serving-core.js",
    "assets/js/serving.js",
    "assets/js/settings-core.js",
    "assets/js/suggest.js",
    "assets/js/theme-first.js",
    "assets/js/ui.js",
    "assets/js/usher-lang.js",
    "desktop.css",
    "desktop.js",
    "index.html",
    "vendor/bcrypt.min.js",
    "vendor/firebase-app-compat.js",
    "vendor/firebase-auth-compat.js",
    "vendor/firebase-database-compat.js",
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
    const cache = caches.open(CACHE);
    const kept = cache.then((c) => c.match(req, { ignoreSearch: true }));
    const fresh = fetch(req, { cache: 'no-cache' }).then(async (res) => {
        if (res && res.ok) await (await cache).put(req, res.clone());
        return res;
    });
    event.waitUntil(fresh.catch(() => {}));
    event.respondWith(kept.then((hit) => hit || fresh.catch(async () => (req.mode === 'navigate' && await (await cache).match('./')) || Response.error())));
});
