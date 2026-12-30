/* The theme, before the first paint. A file of its own since the page allows no scripts inside it (1.59). */
/*
 * What was picked is kept on this device. When its storage is full: the copies that load again by themselves make room;
 * when even that is not enough, the choice lasts as long as this tab (session) or this page (picked).
 */
window.themeChoice = (function () {
    var KEY = 'ushering-theme', picked = null;
    var COPIES = ['usher-web-faces', 'usher-web-home', 'ushering-member-faces', 'ushering-online-home'];
    function read(where) { try { return window[where].getItem(KEY); } catch (_) { return null; } }
    function write(where, value) { try { window[where].setItem(KEY, value); return true; } catch (_) { return false; } }
    function forgetTab() { picked = null; try { sessionStorage.removeItem(KEY); } catch (_) { /* private mode */ } }
    return {
        get: function () { var v = picked || read('sessionStorage') || read('localStorage'); return v === 'light' || v === 'dark' ? v : 'system'; },
        set: function (value) {
            forgetTab();
            if (write('localStorage', value)) return;
            COPIES.forEach(function (k) { try { localStorage.removeItem(k); } catch (_) { /* private mode */ } });
            if (write('localStorage', value)) return;
            picked = value;
            write('sessionStorage', value);
        },
        forgetTab: forgetTab
    };
})();
/** "only light": Chrome's automatic dark mode must not turn a picked Light dark again. Old browsers keep plain "light". */
window.paintScheme = function (dark) {
    var style = document.documentElement.style;
    style.colorScheme = dark ? 'dark' : 'light';
    if (!dark) style.colorScheme = 'only light';
};
/* Apply the saved theme and sidebar state before the first paint. */
(function () {
    var root = document.documentElement;
    try {
        if (localStorage.getItem('ushering-sidebar-collapsed') === 'true') root.classList.add('sidebar-collapsed');
    } catch (_) {}
    var pref = window.themeChoice.get();
    var dark = pref === 'dark';
    if (pref === 'system') {
        try {
            if (window.AndroidBridge && typeof window.AndroidBridge.isNightMode === 'function') dark = !!window.AndroidBridge.isNightMode();
            else dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
        } catch (_) {}
    }
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    window.paintScheme(dark);
    /* The title bar of the window: --color-surface of colors.css, which is not loaded yet. */
    document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#1c191a' : '#ffffff');
})();
