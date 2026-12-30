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
/*
 * web-1.40: the theme of this device, before the first paint: what was picked ('ushering-theme', the same choice as in
 * the leader app on this computer), else what the device uses. app.js calls it again after a new choice.
 */
window.applyTheme = function () {
    var pref = window.themeChoice.get(), root = document.documentElement;
    var dark = pref === 'dark' || (pref !== 'light' && !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches));
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    window.paintScheme(dark);
    /* The title bar of the window: --frame of colors.css, which is not loaded yet. */
    document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#2b2528' : '#262224');
};
applyTheme();
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme); } catch (_) { /* an old browser: at the next opening */ }
addEventListener('storage', function (e) { if (e.key === 'ushering-theme') { window.themeChoice.forgetTab(); applyTheme(); } });
