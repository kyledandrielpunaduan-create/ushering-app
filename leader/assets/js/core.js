/*
 * Application core: routing, session, page shell, navigation and form handling.
 *
 * Each PHP script of the original system is a route here (members/edit.php
 * becomes "#/members/edit?id=5"). A route receives { query, post } just as the
 * PHP file received $_GET and $_POST, and returns page HTML, a redirect, or an
 * inline result. Forms keep their original field names, so the ported handlers
 * read the same values the PHP code did.
 *
 * Version 1.3 adds the phone shell (top bar, bottom tabs, slide-in menu and a
 * round action button), app-like Back handling, a session that lasts on this
 * phone with an optional screen lock, protection for unsaved work, undo, and a
 * clear warning when the data could not be saved.
 */
(function () {
    'use strict';

    /* ------------------------------------------------------------ helpers */

    const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };

    /** htmlspecialchars() */
    const esc = (value) => String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (c) => ENTITIES[c]);

    /** nl2br(htmlspecialchars()) */
    const nl2br = (value) => esc(value).replace(/\r?\n/g, '<br>\n');

    /** filter_var($v, FILTER_VALIDATE_INT): the integer, or null when invalid. */
    function toInt(value) {
        if (typeof value === 'number') return Number.isInteger(value) ? value : null;
        if (typeof value !== 'string') return null;
        const trimmed = value.trim();
        return /^[+-]?\d+$/.test(trimmed) ? parseInt(trimmed, 10) : null;
    }

    /** trim((string) $v) for a form field that may be missing. */
    const field = (value) => (typeof value === 'string' ? value.trim() : '');

    /** strlen(): byte length, as PHP measured it. */
    const byteLength = (value) => new TextEncoder().encode(value).length;

    const plural = (count, word, pluralWord) => (count === 1 ? word : (pluralWord || word + 's'));

    const pad = (n) => String(n).padStart(2, '0');

    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

    function parseDateTime(value) {
        const text = String(value || '');
        let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
        if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
        m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
        if (m) {
            const d = new Date();
            d.setHours(+m[1], +m[2], +(m[3] || 0), 0);
            return d;
        }
        return null;
    }

    /** PHP date($format, strtotime($value)) for the format letters the app uses. */
    function phpDate(format, value) {
        const d = parseDateTime(value);
        if (!d) return '';
        let out = '';
        for (const ch of format) {
            const hours = d.getHours();
            switch (ch) {
                case 'Y': out += d.getFullYear(); break;
                case 'F': out += MONTHS[d.getMonth()]; break;
                case 'M': out += MONTHS[d.getMonth()].slice(0, 3); break;
                case 'j': out += d.getDate(); break;
                case 'l': out += DAYS[d.getDay()]; break;
                case 'D': out += DAYS[d.getDay()].slice(0, 3); break;
                case 'g': out += (hours % 12) || 12; break;
                case 'h': out += pad((hours % 12) || 12); break;
                case 'i': out += pad(d.getMinutes()); break;
                case 'A': out += hours < 12 ? 'AM' : 'PM'; break;
                default: out += ch;
            }
        }
        return out;
    }

    /** "HH:MM" from a form becomes "HH:MM:00", as MySQL's TIME column stored it. */
    const toSqlTime = (value) => (/^\d{2}:\d{2}$/.test(value) ? value + ':00' : value);

    const nowStamp = () => {
        const d = new Date();
        return `${DB.today()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };

    /** "Thu, Sep 24, 2026, 5:30 PM" for a time in milliseconds. */
    function readableTime(ms) {
        const d = new Date(Number(ms));
        if (!Number.isFinite(d.getTime())) return '';
        const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        const format = ext('formatDate');
        if (format) {
            try {
                const text = format(stamp, 'datetime');
                if (text) return String(text);
            } catch (error) { console.error(error); }
        }
        return phpDate('D, M j, Y, g:i A', stamp);
    }

    /** localStorage that never throws (private mode, blocked or full storage). */
    const storage = {
        works: (() => {
            try {
                localStorage.setItem('ushering-storage-test', '1');
                localStorage.removeItem('ushering-storage-test');
                return true;
            } catch (_) {
                return false;
            }
        })(),
        get(key) {
            try { return localStorage.getItem(key); } catch (_) { return null; }
        },
        set(key, value) {
            try { localStorage.setItem(key, value); return true; } catch (_) { return false; }
        },
        remove(key) {
            try { localStorage.removeItem(key); } catch (_) { /* ignore */ }
        },
        json(key) {
            const raw = storage.get(key);
            if (!raw) return null;
            try { return JSON.parse(raw); } catch (_) { return null; }
        },
    };

    /** A function another script (ui.js, a page) attached to window.App, or null. */
    function ext(name) {
        const fn = window.App && window.App[name];
        return typeof fn === 'function' ? fn : null;
    }

    /** Calls an optional App hook, never letting its failure break the core. */
    function callHook(name, ...args) {
        const fn = ext(name);
        if (!fn) return undefined;
        try {
            const result = fn(...args);
            if (result && typeof result.catch === 'function') result.catch((error) => console.error(error));
            return result;
        } catch (error) {
            console.error(error);
            return undefined;
        }
    }

    /** The Android bridge when it offers this method, else null (desktop browser, older app). */
    function bridgeWith(method) {
        const bridge = window.AndroidBridge;
        return bridge && typeof bridge[method] === 'function' ? bridge : null;
    }

    /* ------------------------------------------------------------ session */

    const SESSION_KEY = 'ushering-session';
    const LOCK_KEY = 'ushering-lock';
    const USERNAME_KEY = 'ushering-last-username';
    const LAST_ROUTE_KEY = 'ushering-last-route';
    const DAY_MS = 24 * 60 * 60 * 1000;
    const SESSION_MS = 30 * DAY_MS;
    let memorySession = null;
    let sessionWrittenAt = 0;

    function readSession() {
        const data = storage.works ? storage.json(SESSION_KEY) : memorySession;
        if (!data || typeof data !== 'object' || data.id === null || data.id === undefined) return null;
        if (typeof data.expires === 'number' && data.expires <= Date.now()) {
            writeSession(null);
            return null;
        }
        return data;
    }

    function writeSession(data) {
        memorySession = data;
        sessionWrittenAt = Date.now();
        if (!storage.works) return;
        if (data) storage.set(SESSION_KEY, JSON.stringify(data));
        else storage.remove(SESSION_KEY);
    }

    function lookupUsername(id) {
        try {
            return (window.DB && DB.value('SELECT username FROM users WHERE id = :id', { id })) || '';
        } catch (_) {
            return '';
        }
    }

    /* Version 1.2 kept the session in sessionStorage; carry it over once. */
    (function adoptOldSession() {
        if (!storage.works || storage.get(SESSION_KEY)) return;
        try {
            const raw = sessionStorage.getItem(SESSION_KEY);
            if (!raw) return;
            sessionStorage.removeItem(SESSION_KEY);
            const old = JSON.parse(raw);
            if (old && old.id !== undefined && old.id !== null) {
                writeSession({ id: old.id, fullName: old.fullName || '', username: old.username || '', expires: Date.now() + SESSION_MS });
            }
        } catch (_) { /* ignore */ }
    })();

    /** Device-unlock support as ui.js (or the bridge) reports it: true, false or null when unknown. */
    function deviceUnlockAvailable() {
        const fn = ext('deviceUnlockAvailable');
        try {
            if (fn) return !!fn();
            const bridge = bridgeWith('deviceUnlockAvailable');
            if (bridge) return !!bridge.deviceUnlockAvailable();
        } catch (error) {
            console.error(error);
            return false;
        }
        return null;
    }

    /*
     * The signed-in leader, kept on this computer for 30 days from the last use
     * (B1): { id, fullName, username, expires } in localStorage.
     */
    const Session = {
        get user() {
            return readSession();
        },
        login(user) {
            if (!user || user.id === undefined || user.id === null) return;
            const before = readSession();
            const username = user.username || lookupUsername(user.id) || (before && before.id === user.id ? before.username : '') || '';
            writeSession({
                id: user.id,
                fullName: user.full_name || user.fullName || (before && before.fullName) || '',
                username,
                expires: Date.now() + SESSION_MS,
            });
            if (username) storage.set(USERNAME_KEY, username);
        },
        /** Signs out; the next sign-in starts from the Dashboard (unless next= says otherwise). */
        logout() {
            writeSession(null);
            storage.remove(LAST_ROUTE_KEY);
        },
        /** Slides the 30-day expiry forward; called whenever the app is used. */
        touch() {
            const current = readSession();
            if (current && Date.now() - sessionWrittenAt > 60 * 1000) {
                writeSession(Object.assign({}, current, { expires: Date.now() + SESSION_MS }));
            }
        },
        /** The username of the last sign-in on this computer, for the sign-in form. */
        lastUsername() {
            return storage.get(USERNAME_KEY) || '';
        },
        /** Optional lock with the phone's own screen lock (B1/A4). */
        lockEnabled() {
            return storage.get(LOCK_KEY) === '1';
        },
        /** Turns the lock on or off; returns the resulting state. It can't be turned on without a phone screen lock. */
        setLockEnabled(on) {
            if (!on) {
                storage.remove(LOCK_KEY);
                return false;
            }
            if (deviceUnlockAvailable() !== true) return false;
            return storage.set(LOCK_KEY, '1');
        },
    };

    /* ------------------------------------------------------- flash/toasts */

    /* $_SESSION['flash_error'] / ['flash_success'], shown as toasts after the next render. */
    const flash = { error: null, success: null, undo: false };

    /** setFlash(kind, message, { undo: true }) offers Undo with the success message. */
    function setFlash(kind, message, opts) {
        flash[kind] = message;
        if (kind === 'success') flash.undo = !!(opts && opts.undo);
    }

    function takeFlash() {
        const taken = { error: flash.error, success: flash.success };
        flash.error = null;
        flash.success = null;
        flash.undo = false;
        return taken;
    }

    /* Messages a page handed to flashHtml() during this render. */
    const toastQueue = [];

    /** Kept for older pages: the messages become toasts, so this returns ''. */
    function flashHtml(error, success) {
        if (error) toastQueue.push({ kind: 'error', message: String(error) });
        if (success) toastQueue.push({ kind: 'success', message: String(success) });
        return '';
    }

    /** App.toast from ui.js, or a plain inline message when it is missing. */
    function notify(message, opts) {
        if (!message) return null;
        const options = opts || {};
        const toast = ext('toast');
        if (toast) {
            try {
                return toast(String(message), options) || null;
            } catch (error) {
                console.error(error);
            }
        }
        fallbackMessage(String(message), options);
        return null;
    }

    function fallbackMessage(message, options) {
        const host = document.querySelector('#main-content') || document.querySelector('#app .login-card') || document.querySelector('#app');
        if (!host) return;
        const error = options.kind === 'error';
        const box = document.createElement('p');
        box.className = (error ? 'error' : 'message') + ' core-message';
        box.setAttribute('role', error ? 'alert' : 'status');
        box.textContent = message + ' ';
        if (options.action && options.action.label) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'link-button';
            button.textContent = options.action.label;
            button.addEventListener('click', () => {
                box.remove();
                options.action.onClick();
            });
            box.appendChild(button);
        }
        const header = host.querySelector(':scope > .page-header');
        if (header) header.after(box);
        else host.insertBefore(box, host.firstChild);
    }

    /** App.confirm from ui.js (the app's own dialog), else the browser's confirm(). */
    function confirmBox(opts) {
        const options = Object.assign({ ok: 'OK' }, opts || {});
        const confirm = ext('confirm');
        if (confirm) {
            try {
                return Promise.resolve(confirm(options)).then(Boolean, (error) => {
                    console.error(error);
                    return false;
                });
            } catch (error) {
                console.error(error);
            }
        }
        const text = options.title && options.title !== 'Ushering Ministry'
            ? options.title + (options.message ? '\n\n' + options.message : '')
            : (options.message || options.title || '');
        return Promise.resolve(window.confirm(text));
    }

    function haptic(kind) {
        const fn = ext('haptic');
        try {
            if (fn) fn(kind);
            else if (bridgeWith('haptic')) window.AndroidBridge.haptic(kind);
        } catch (error) {
            console.error(error);
        }
    }

    function isSheetOpen() {
        const fn = ext('isSheetOpen');
        try { return !!(fn && fn()); } catch (_) { return false; }
    }

    function closeSheet() {
        callHook('closeSheet');
    }

    /* ------------------------------------------------------------- routes */

    const routes = {};

    /** route(path, handler, { public: true }) for pages without sign-in; { post: true } for form-only routes. */
    function route(path, handler, options) {
        routes[path] = { handler, public: !!(options && options.public), postOnly: !!(options && options.post) };
    }

    class Redirect {
        constructor(to) { this.to = to; }
    }

    const redirect = (to) => new Redirect(to);

    /** A POST result that updates parts of the page in place (C3, C4, A2). */
    class Inline {
        constructor(result) { Object.assign(this, result || {}); }
    }

    const inline = (result) => new Inline(result);

    /** href for an in-app page: link('members/view', { id: 5 }) → "#/members/view?id=5" */
    function link(path, query) {
        const params = new URLSearchParams();
        if (query) {
            for (const [key, value] of Object.entries(query)) {
                if (value !== null && value !== undefined) params.append(key, value);
            }
        }
        const qs = params.toString();
        return '#/' + path + (qs ? '?' + qs : '');
    }

    function parseLocation() {
        const hash = location.hash.replace(/^#\/?/, '');
        const [path, qs] = hash.split('?');
        return { path: path || 'index', query: Object.fromEntries(new URLSearchParams(qs || '')) };
    }

    /** { path, query } of the page on screen. */
    const currentRoute = () => parseLocation();
    const currentPath = () => parseLocation().path;

    /** "#/members/index" for 'members/index', '#/members/index' or '/members/index'. */
    function toHash(to) {
        let route = String(to === null || to === undefined ? '' : to).replace(/^#?\/*/, '');
        if (route.endsWith('?')) route = route.slice(0, -1);
        return '#/' + (route || 'index');
    }

    const routeOf = (hash) => String(hash || '').replace(/^#?\/*/, '') || 'index';
    const pathOf = (to) => routeOf(toHash(to)).split('?')[0] || 'index';

    /* The main destinations: Back from any of them goes to the Dashboard (A1). */
    const TOP_LEVEL = ['index', 'members/index', 'events/index', 'event_roles/index', 'availability/index', 'assignments/index',
        'attendance/index', 'schedule/index', 'reports/index', 'backup/index', 'account/index', 'online/index', 'chats/index'];
    const isTopLevel = (path) => TOP_LEVEL.includes(path);

    /* Routes that only take a form post; they are never reopened or used as next=. */
    const ACTION_ROUTE = /\/(update|assign|auto_fill|remove|replace|save|delete|complete|photo|logout)$/;

    function isGetRoute(path) {
        const entry = routes[path];
        return !!entry && !entry.postOnly && !ACTION_ROUTE.test(path);
    }

    /** A valid in-app page to open after signing in, or 'index'. */
    function safeNext(next) {
        if (typeof next !== 'string') return 'index';
        const text = next.trim();
        if (!text || /^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//')) return 'index';
        const route = text.replace(/^#?\/*/, '');
        const path = route.split('?')[0];
        if (!path || path.startsWith('auth/') || !isGetRoute(path)) return 'index';
        return route.endsWith('?') ? route.slice(0, -1) : route;
    }

    /** Where Up goes from a page that did not name its parent. */
    function defaultParent(path) {
        if (path === 'auth/login') return null;
        if (path.startsWith('auth/')) return 'auth/login';
        if (path === 'index') return null;
        if (isTopLevel(path)) return 'index';
        const index = path.split('/')[0] + '/index';
        return routes[index] ? index : 'index';
    }

    /* --------------------------------------------------------- navigation */

    /*
     * This app's own record of the history entries it created, so Back can
     * return to the previous screen, and saves, filters, sign-in and sign-out
     * replace entries instead of piling them up (A1). Each entry is tagged with
     * its index and a generation that changes on sign-in, sign-out and reload.
     */
    const newGeneration = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

    const nav = {
        stack: [],
        pos: -1,
        gen: newGeneration(),
        replacing: false,
        postReturn: '',
        restoring: 0,
        afterPop: null,
        arrival: 'push',
        up: false,
    };

    /*
     * Tags the current entry, keeping what others saved in it (ui.js keeps list
     * filters in state.uiFilters), so Back to a list still finds its filters.
     * A new entry has no state, so nothing stale carries over.
     */
    function tagEntry() {
        try {
            const kept = history.state && typeof history.state === 'object' ? history.state : {};
            history.replaceState(Object.assign({}, kept, { um: 1, gen: nav.gen, idx: nav.pos }), '');
        } catch (_) { /* ignore */ }
    }

    /** Updates the record for the entry the browser is now on. */
    function syncHistory() {
        const hash = toHash(location.hash);
        const state = history.state;
        if (nav.replacing) {
            nav.replacing = false;
            if (nav.pos < 0) nav.pos = 0;
            nav.stack[nav.pos] = hash;
            nav.arrival = 'replace';
        } else if (state && state.um && state.gen === nav.gen && typeof state.idx === 'number') {
            nav.pos = state.idx;
            nav.stack[nav.pos] = hash;
            nav.arrival = 'traverse';
        } else if (state && state.um) {
            /* An entry from before a sign-in, sign-out or reload: nothing before it is known. */
            nav.gen = newGeneration();
            nav.pos = 0;
            nav.stack = [hash];
            nav.arrival = 'traverse';
        } else {
            nav.pos += 1;
            nav.stack.length = nav.pos;
            nav.stack[nav.pos] = hash;
            nav.arrival = 'push';
        }
        tagEntry();
    }

    /** Starts a fresh record (sign-in, sign-out): Back never returns to the other side. */
    function resetHistory() {
        nav.gen = newGeneration();
        nav.pos = 0;
        nav.stack = [toHash(location.hash)];
        tagEntry();
    }

    /** The previous in-app screen, when there is one Back can return to. */
    function previousEntry() {
        if (nav.pos < 1) return null;
        const previous = nav.stack[nav.pos - 1];
        if (!previous) return null;
        if (pathOf(previous).startsWith('auth/') && !currentPath().startsWith('auth/')) return null;
        return previous;
    }

    /**
     * Opens an in-app page. { replace: true } replaces the current history entry
     * (returning to the previous entry instead when it is the same page). While
     * a guarded form has unsaved changes it first asks "Discard changes?";
     * { guard: false } skips that (the caller already asked or released them).
     */
    function navigate(to, options) {
        const opts = options || {};
        if (opts.guard !== false && isDirty()) {
            confirmLeave().then((ok) => { if (ok) navigate(to, Object.assign({}, opts, { guard: false })); });
            return;
        }
        const target = toHash(to);
        if (location.hash === target) {
            renderCurrent();
        } else if (opts.replace) {
            if (nav.pos > 0 && nav.stack[nav.pos - 1] === target) {
                history.back();
                return;
            }
            nav.replacing = true;
            location.replace(target);
        } else {
            location.hash = target;
        }
    }

    /** Back inside the app: the previous screen, else the given parent (replace). */
    async function goBack(fallback) {
        if (!(await confirmLeave())) return;
        closeMobileNav(false);
        if (previousEntry()) {
            history.back();
            return;
        }
        const path = currentPath();
        nav.up = true;
        navigate(fallback || page.parent || defaultParent(path) || 'index', { replace: true });
    }

    /** After a successful POST: back to the page the user came from, else replace the form's entry. */
    function redirectAfterPost(target, sessionChanged) {
        if (sessionChanged) {
            navigate(target, { replace: true });
            return;
        }
        if (location.hash === target) {
            renderCurrent();
            return;
        }
        for (let k = nav.pos - 1; k >= 0; k--) {
            if (nav.stack[k] === target) {
                nav.postReturn = pathOf(target);
                history.go(k - nav.pos);
                return;
            }
        }
        const previous = nav.pos > 0 ? nav.stack[nav.pos - 1] : null;
        if (previous && pathOf(previous) === pathOf(target)) {
            nav.postReturn = pathOf(target);
            nav.afterPop = target;
            history.back();
            return;
        }
        navigate(target, { replace: true });
    }

    /* Scroll positions per history entry, restored when Back returns to it. */
    let pendingScroll = null;
    const scrollMemory = new Map();
    let renderedKey = '';

    function rememberScroll() {
        pendingScroll = { path: currentPath(), x: window.scrollX, y: window.scrollY };
    }

    window.addEventListener('scroll', () => {
        if (!renderedKey) return;
        scrollMemory.set(renderedKey, window.scrollY);
        if (scrollMemory.size > 300) scrollMemory.delete(scrollMemory.keys().next().value);
    }, { passive: true });

    try { history.scrollRestoration = 'manual'; } catch (_) { /* ignore */ }

    /*
     * Back on a list after saving a form (Add member → Members): the search
     * typed there earlier would hide what was just added, so the list comes
     * back unfiltered. Plain Back keeps the search. This runs on popstate too,
     * before the page scripts' own popstate listeners read the saved filter.
     */
    function forgetFiltersAfterPost() {
        if (nav.postReturn && currentPath() === nav.postReturn) callHook('clearSavedFilters');
    }

    window.addEventListener('popstate', forgetFiltersAfterPost);

    function onHashChange() {
        if (nav.restoring > 0) {
            /* Our own step back to a page with unsaved changes: nothing to draw. */
            nav.restoring -= 1;
            const state = history.state;
            if (state && state.um && state.gen === nav.gen && typeof state.idx === 'number') nav.pos = state.idx;
            if (restoreWaiter) restoreWaiter();
            return;
        }
        /* Our own replace already asked; the replaced entry can't be stepped back to. */
        if (isDirty() && !lock.active && !nav.replacing) {
            holdForUnsavedChanges();
            return;
        }
        syncHistory();
        if (nav.postReturn) {
            forgetFiltersAfterPost();
            nav.postReturn = '';
        }
        if (nav.afterPop) {
            const target = nav.afterPop;
            nav.afterPop = null;
            if (toHash(location.hash) !== target) {
                navigate(target, { replace: true });
                return;
            }
        }
        renderCurrent();
    }

    /*
     * The browser moved away (desktop Back button, typed address) while a form
     * has unsaved changes: step back to the form, ask, then continue if allowed.
     */
    let restoreWaiter = null;

    function holdForUnsavedChanges() {
        const state = history.state;
        let delta = -1;
        if (state && state.um && state.gen === nav.gen && typeof state.idx === 'number') delta = nav.pos - state.idx;
        if (delta === 0) return;
        const returned = new Promise((resolve) => {
            restoreWaiter = () => { restoreWaiter = null; resolve(); };
            setTimeout(() => { if (restoreWaiter) { nav.restoring = 0; restoreWaiter(); } }, 800);
        });
        nav.restoring += 1;
        history.go(delta);
        returned.then(() => confirmLeave()).then((ok) => {
            if (ok) history.go(-delta);
        });
    }

    /* ------------------------------------------------------------- render */

    const appRoot = () => document.getElementById('app');

    const blankPage = () => ({ title: '', parent: null, actions: [], primary: null, tab: '', hideTabs: true, shell: false });

    /* What layout() was given for the page on screen, and for the page being built. */
    let page = blankPage();
    let pendingPage = null;

    let busy = false;
    let postOutcome = null;
    let needsPhotoCheck = false;
    let booted = false;
    let bootFailed = false;

    /*
     * 1.53: how the page on the screen comes in (motion-core.js): from the right when it was opened from another one,
     * from the left on Back, and a fade between the main pages (as Android does for tabs) and on a wide screen.
     * A page that is only drawn again does not move. online-home.js calls it too, for the shape of a slow page.
     */
    const USHER_MAIN = ['usher/home', 'usher/schedule', 'usher/answer', 'usher/chats', 'usher/profile'];
    let moved = null; /* the page that came in last */

    function moveIn() {
        if (!window.PageMotion) return;
        const was = moved;
        const path = currentPath();
        const main = document.getElementById('main-content');
        moved = { path, hash: toHash(location.hash), gen: nav.gen, pos: nav.pos };
        /* On a computer (desktop.js) a list can stay beside what was opened: only that part comes in. */
        const pane = was && !isPhone() ? callHook('motionPane', was.path, path) : null;
        if (was && was.hash === moved.hash && was.gen === moved.gen && was.pos === moved.pos) {
            window.PageMotion.keep(pane || main);
            return;
        }
        const up = nav.up;
        nav.up = false;
        const isMain = (p) => isTopLevel(p) || USHER_MAIN.includes(p);
        const sameHistory = was && was.gen === moved.gen;
        let how = 'fade';
        if (!was || (was.path === path && !pane && (isMain(path) || !isPhone() || was.pos === moved.pos))) how = '';
        else if (isPhone() && sameHistory) {
            if (up || moved.pos < was.pos) how = isMain(path) && isMain(was.path) ? 'fade' : 'back';
            else if (moved.pos > was.pos && !isMain(path)) how = 'in';
        }
        if (how) window.PageMotion.play(how, pane || main);
        else window.PageMotion.stop();
    }

    function show(html, info) {
        const { path } = parseLocation();
        closeTransientUi();
        flushDrafts();
        parkSaveBanner();
        page = pendingPage || blankPage();
        pendingPage = null;
        renderedKey = `${nav.gen}:${nav.pos}`;
        appRoot().innerHTML = html;
        afterRender(info);

        let scroll = null;
        if (pendingScroll && pendingScroll.path === path) scroll = pendingScroll;
        else if (nav.arrival === 'traverse' && scrollMemory.has(renderedKey)) scroll = { x: 0, y: scrollMemory.get(renderedKey) };
        pendingScroll = null;
        nav.arrival = 'push';
        if (scroll) window.scrollTo(scroll.x, scroll.y);
        else window.scrollTo(0, 0);

        /* A field with an error was scrolled into view: keeping the old scroll would hide it again. */
        const showedError = focusAfterRender();
        if (scroll && !showedError) {
            const { x, y } = scroll;
            requestAnimationFrame(() => window.scrollTo(x, y));
        }
        flushToasts();
        rememberLastRoute();
        notifyAppReady();
        if (needsPhotoCheck && Session.user && !lock.active) {
            needsPhotoCheck = false;
            callHook('checkPendingPhoto');
        }
        try {
            document.dispatchEvent(new CustomEvent('ushering-render', { detail: { path, inline: false } }));
        } catch (error) {
            console.error(error);
        }
        /* Last: desktop.js has drawn its page by now. */
        moveIn();
    }

    let newestGet = 0;

    async function dispatch(path, query, post, ctx) {
        const entry = routes[path];
        if (!entry) {
            navigate('index', { replace: true });
            return;
        }
        /* 1.4: an usher's phone only shows the usher screens (pages-online.js). */
        const guarded = callHook('routeGuard', path);
        if (typeof guarded === 'string' && guarded && guarded !== path) {
            navigate(guarded, { replace: true, guard: false });
            return;
        }
        const userBefore = Session.user;
        if (!entry.public && !userBefore) {
            /* Signed out (or the session ran out): sign in first, then come back here. */
            pendingScroll = null;
            releaseForms();
            const here = routeOf(toHash(location.hash));
            navigate(pathOf(here) === 'index' || !isGetRoute(pathOf(here)) ? 'auth/login' : 'auth/login?next=' + encodeURIComponent(here), { replace: true, guard: false });
            return;
        }
        if (userBefore) Session.touch();
        if (post) startPost();
        pendingPage = null;
        toastQueue.length = 0;
        setBusy(true);
        if (!post) newestGet += 1;
        const turn = newestGet;
        let result;
        let failure = null;
        try {
            result = await entry.handler({ query, post: post || null });
        } catch (error) {
            console.error(error);
            failure = error;
        }
        /* 1.21: a slow page (it waits for the internet) must not cover the one opened after it. */
        if (!post && turn !== newestGet && !Session.user === !userBefore) {
            setBusy(false);
            return;
        }
        let saved = true;
        if (post) saved = await persistNow();
        setBusy(false);

        const userAfter = Session.user;
        const sessionChanged = !userBefore !== !userAfter;
        if (sessionChanged) {
            resetHistory();
            if (userAfter) needsPhotoCheck = true;
        }
        if (post) finishPost(!failure, saved);

        if (failure) {
            if (post && ctx && ctx.form && ctx.form.isConnected) {
                /* Keep the form and what was typed; say what went wrong in plain words (E7). */
                postOutcome = null;
                takeFlash();
                notify(humanize(failure), { kind: 'error' });
                haptic('reject');
                return;
            }
            result = errorPage(failure);
        }
        if (result instanceof Inline) {
            applyInline(result, ctx, saved);
            return;
        }
        if (result instanceof Redirect) {
            let target = toHash(result.to);
            if (path === 'auth/login' && pathOf(target) === 'index') {
                const next = (query && query.next) || parseLocation().query.next || (post && typeof post.next === 'string' ? post.next : '');
                if (next) target = toHash(safeNext(next));
            }
            if (post) {
                if (ctx && ctx.form) settleForm(ctx.form);
                redirectAfterPost(target, sessionChanged);
            } else {
                navigate(target, { replace: true });
            }
            return;
        }
        show(result === null || result === undefined ? '' : String(result), { post: !!post, ctx: ctx || null });
    }

    function renderCurrent() {
        /* 1.50: without the data open (another window has it, or it could not be read) there is no page to draw. */
        if (!booted) return Promise.resolve();
        if (lock.active) {
            lock.pendingRender = true;
            return Promise.resolve();
        }
        const { path, query } = parseLocation();
        return dispatch(path, query, null);
    }

    /** Plain words for an unexpected error (E7). */
    function humanize(error) {
        if (window.DB && typeof DB.humanizeError === 'function') {
            try {
                const text = DB.humanizeError(error);
                if (text) return String(text);
            } catch (_) { /* fall through */ }
        }
        const message = error && error.message ? String(error.message) : String(error || '');
        return message.replace(/^\s*sqlite(?:3|_[a-z_]+)?(?:\s*error)?\s*[:-]?\s*/i, '').trim() || 'Something unexpected happened.';
    }

    /** The programmer's text behind a plain-words error, for "Technical details" ('' when none). */
    function technicalDetail(error) {
        if (!window.DB || typeof DB.technicalDetail !== 'function') return '';
        try {
            return String(DB.technicalDetail(error) || '');
        } catch (_) {
            return '';
        }
    }

    function errorPage(error) {
        const parent = defaultParent(currentPath()) || 'index';
        const detail = technicalDetail(error);
        return layout('Something went wrong', `
    <div class="page-header"><h1>Something went wrong</h1></div>
    <div class="notice notice-danger error-card" role="alert">
        <p>${esc(humanize(error))}</p>
        ${detail ? `<details class="boot-error-details error-details"><summary>Technical details</summary><p>${esc(detail)}</p></details>` : ''}
        <div class="notice-actions">
            <a class="button" href="#/${esc(parent)}" data-back>${icon('up')}<span>Go back</span></a>
            <a class="button-secondary" href="#/index" data-nav>Go to the Dashboard</a>
        </div>
    </div>`, { parent });
    }

    /** Shows the queued messages after a render; adds Undo and the save haptic after a POST. */
    function flushToasts() {
        const items = toastQueue.splice(0);
        const rest = takeFlash();
        if (rest.error) items.push({ kind: 'error', message: rest.error });
        if (rest.success) items.push({ kind: 'success', message: rest.success });
        const seen = new Set();
        let list = items.filter((item) => {
            const key = item.kind + '\n' + item.message;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        const outcome = postOutcome;
        postOutcome = null;
        if (outcome && !outcome.saved) list = list.filter((item) => item.kind !== 'success');
        const hasError = list.some((item) => item.kind === 'error');
        let undoShown = false;
        for (const item of list) {
            const opts = { kind: item.kind };
            if (item.kind === 'success' && !hasError && !undoShown) {
                const action = undoAction();
                if (action) {
                    opts.action = action;
                    opts.duration = UNDO_MS;
                    undoShown = true;
                }
            }
            if (opts.action) notifyUndo(item.message, opts);
            else notify(item.message, opts);
        }
        if (outcome && outcome.saved && !list.length) {
            const action = undoAction();
            if (action) notifyUndo('Changes saved.', { kind: 'success', action, duration: UNDO_MS });
        }
        if (outcome) haptic(hasError || !outcome.saved ? 'reject' : 'confirm');
    }

    /** POST result that updates parts of the page in place. */
    function applyInline(result, ctx, saved) {
        const ok = result.ok !== false;
        const active = document.activeElement;
        const focusedId = active && active !== document.body ? active.id : '';
        if (result.replace && typeof result.replace === 'object') {
            for (const [selector, html] of Object.entries(result.replace)) {
                let target = null;
                try { target = document.querySelector(selector); } catch (error) { console.error(error); }
                if (!target) continue;
                if (html === null || html === undefined) target.remove();
                else target.outerHTML = String(html);
            }
            scopeTableHeaders();
        }
        if (ctx && ctx.form) {
            if (ok) settleForm(ctx.form);
            if (ctx.submitter && ctx.submitter.isConnected) setSubmitterBusy(ctx.submitter, ctx.form, false);
        }
        postOutcome = null;
        let message = result.message ? String(result.message) : '';
        const opts = { kind: ok ? 'success' : 'error' };
        if (ok && saved) {
            const action = undoAction();
            if (action) {
                opts.action = action;
                opts.duration = UNDO_MS;
                if (!message) message = 'Changes saved.';
            }
        }
        if (message && (!ok || saved)) {
            if (opts.action) notifyUndo(message, opts);
            else notify(message, opts);
        }
        haptic(ok && saved ? 'confirm' : 'reject');
        if (ok && isSheetOpen()) closeSheet();

        let focusTarget = null;
        if (result.focus) {
            try { focusTarget = document.querySelector(result.focus); } catch (error) { console.error(error); }
        }
        if (!focusTarget && !ok) focusTarget = document.querySelector('#app [aria-invalid="true"]');
        if (!focusTarget && focusedId) focusTarget = document.getElementById(focusedId);
        if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus({ preventScroll: true });
        try {
            document.dispatchEvent(new CustomEvent('ushering-render', { detail: { path: currentPath(), inline: true } }));
        } catch (error) {
            console.error(error);
        }
    }

    /* ------------------------------------------------------------ undo */

    /*
     * Undo (E2/E6): a POST handler calls App.undoPoint(label) before changing
     * anything; when it succeeds, its success message offers Undo for 8 seconds,
     * which puts the whole database back. Any later POST discards the snapshot.
     */
    const UNDO_MS = 8000;
    const undo = { pending: null, armed: null, token: 0, toasts: [] };

    function undoPoint(label) {
        try {
            const bytes = typeof DB.snapshot === 'function' ? DB.snapshot() : DB.exportBytes();
            undo.pending = { bytes, label: label ? String(label) : '' };
        } catch (error) {
            console.error(error);
            undo.pending = null;
        }
    }

    function startPost() {
        undo.token += 1;
        undo.pending = null;
        undo.armed = null;
        dropUndoToasts();
    }

    /*
     * A new POST makes every earlier Undo dead: its toast goes, whether it is
     * on screen or still waiting in the queue, so a stale Undo is never offered.
     */
    function dropUndoToasts() {
        const handles = undo.toasts.splice(0);
        for (const handle of handles) {
            try { if (handle && typeof handle.dismiss === 'function') handle.dismiss(); } catch (error) { console.error(error); }
        }
    }

    /** Shows a toast that carries an Undo action and keeps its handle for dropUndoToasts(). */
    function notifyUndo(message, opts) {
        const handle = notify(message, opts);
        if (handle) undo.toasts.push(handle);
        return handle;
    }

    function finishPost(success, saved) {
        if (success && undo.pending) undo.armed = { bytes: undo.pending.bytes, label: undo.pending.label, token: undo.token, offered: false };
        undo.pending = null;
        postOutcome = { saved, success };
    }

    /** The Undo toast action for the latest successful POST, offered once. */
    function undoAction() {
        const armed = undo.armed;
        if (!armed || armed.offered) return null;
        armed.offered = true;
        const token = armed.token;
        setTimeout(() => { if (undo.armed && undo.armed.token === token) undo.armed = null; }, 60 * 1000);
        return { label: 'Undo', onClick: () => runUndo(token) };
    }

    async function runUndo(token) {
        const armed = undo.armed;
        if (!armed || armed.token !== token || busy) {
            notify('That change can no longer be undone.', { kind: 'info' });
            return;
        }
        undo.armed = null;
        setBusy(true);
        try {
            if (typeof DB.restoreSnapshot === 'function') await DB.restoreSnapshot(armed.bytes);
            else await DB.restoreBytes(armed.bytes);
        } catch (error) {
            setBusy(false);
            console.error(error);
            notify('The change could not be undone. ' + humanize(error), { kind: 'error' });
            haptic('reject');
            return;
        }
        const saved = await persistNow();
        setBusy(false);
        discardChanges();
        rememberScroll();
        await renderCurrent();
        if (saved) {
            notify('Undone', { kind: 'success' });
            haptic('confirm');
        }
    }

    /* --------------------------------------------------------------- shell */

    const ICONS = {
        dashboard: '<path d="M3 13h8V3H3v10Zm10 8h8V11h-8v10ZM3 21h8v-6H3v6Zm10-12h8V3h-8v6Z"/>',
        home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
        members: '<path d="M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0Zm-11 9c0-3 3-5 7-5s7 2 7 5"/><path d="M17 7a3 3 0 0 1 0 6m2 2c2 1 3 3 3 5"/>',
        events: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
        roles: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.4l6.1-.9L12 3Z"/>',
        availability: '<path d="M20 6 9 17l-5-5"/>',
        assignments: '<path d="M9 12 11 14 15 10"/><circle cx="12" cy="12" r="9"/>',
        attendance: '<path d="M9 11h6m-6 4h4"/><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v3m6-3v3"/>',
        schedule: '<path d="M4 6h16M4 12h16M4 18h10"/>',
        reports: '<path d="M5 20V10m7 10V4m7 16v-7"/>',
        backup: '<path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
        upload: '<path d="M12 16V4m0 0-4 4m4-4 4 4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
        account: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
        logout: '<path d="M10 17l5-5-5-5m5 5H3"/><path d="M14 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5"/>',
        menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
        chevron: '<path d="m9 18 6-6-6-6"/>',
        up: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
        more: '<circle cx="12" cy="5" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="19" r="1.5" fill="currentColor"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        x: '<path d="M18 6 6 18M6 6l12 12"/>',
        close: '<path d="M18 6 6 18M6 6l12 12"/>',
        lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
        alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 4h.01"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4.2 4.2 0 0 1-.5 8.5H7Z"/>',
        bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
        refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    };

    const icon = (name) => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] || '') + '</svg>';

    /** Lets ui.js and pages add or replace icons: App.addIcons({ name: '<path …/>' }). */
    function addIcons(map) {
        if (map && typeof map === 'object') Object.assign(ICONS, map);
    }

    /** "Dela-cruz,Kyle G." → { first: 'Kyle G.', last: 'Dela-cruz' }; "Kyle Dela-cruz" works too. */
    function nameParts(fullName) {
        const raw = String(fullName || '').trim();
        const comma = raw.indexOf(',');
        if (comma > 0) return { first: raw.slice(comma + 1).trim(), last: raw.slice(0, comma).trim() };
        const words = raw.split(/\s+/).filter(Boolean);
        return { first: words[0] || '', last: words.length > 1 ? words[words.length - 1] : '' };
    }

    function initialsOf(fullName) {
        const { first, last } = nameParts(fullName);
        const letter = (text) => {
            const m = /\p{L}/u.exec(text || '');
            return m ? m[0] : '';
        };
        return (letter(first) + letter(last)).toUpperCase() || 'UM';
    }

    function displayName(fullName) {
        const raw = String(fullName || '').trim();
        if (raw.indexOf(',') <= 0) return raw;
        const { first, last } = nameParts(raw);
        return [first, last].filter(Boolean).join(' ');
    }

    function hrefOf(href) {
        const text = String(href);
        return /^(#|[a-z][a-z0-9+.-]*:)/i.test(text) ? text : '#/' + text.replace(/^\/+/, '');
    }

    /** { print: true, eventId: 5 } → ' data-print data-event-id="5"' */
    function dataAttrs(data) {
        if (!data || typeof data !== 'object') return '';
        return Object.entries(data).map(([key, value]) => {
            const name = 'data-' + String(key).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()).replace(/[^a-z0-9-]/g, '');
            if (value === false || value === null || value === undefined) return '';
            return value === true || value === '' ? ` ${name}` : ` ${name}="${esc(value)}"`;
        }).join('');
    }

    /**
     * One action for the overflow menu, the round action button or the page
     * header: { label, icon, href } is a link, { label, post: { action, fields,
     * confirm, confirmTitle, confirmOk, busyLabel } } a small POST form, and
     * { label, data: { … } } a button for the page's own delegated handler.
     */
    function actionItem(item, className) {
        const classes = [className, item.danger ? 'is-danger' : '', item.className || ''].filter(Boolean).join(' ');
        const inner = (item.icon ? icon(item.icon) : '') + `<span class="action-label">${esc(item.label)}</span>`;
        const attrs = (item.id ? ` id="${esc(item.id)}"` : '') + dataAttrs(item.data);
        if (item.post && item.post.action) {
            const p = item.post;
            const fields = Object.entries(p.fields || {}).map(([name, value]) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`).join('');
            const confirm = p.confirm
                ? ` data-confirm="${esc(p.confirm)}"${p.confirmTitle ? ` data-confirm-title="${esc(p.confirmTitle)}"` : ''}${p.confirmOk ? ` data-confirm-ok="${esc(p.confirmOk)}"` : ''}${item.danger || p.danger ? ' data-confirm-danger' : ''}`
                : '';
            return `<form method="post" class="action-form" data-action="${esc(routeOf(toHash(p.action)))}"${confirm}>${fields}<button type="submit" class="${classes}"${p.busyLabel ? ` data-busy-label="${esc(p.busyLabel)}"` : ''}${attrs}>${inner}</button></form>`;
        }
        if (item.href) return `<a class="${classes}" href="${esc(hrefOf(item.href))}"${attrs}>${inner}</a>`;
        return `<button type="button" class="${classes}"${attrs}>${inner}</button>`;
    }

    const TABS = [
        { key: 'home', label: 'Home', icon: 'home', route: 'index', event: false },
        { key: 'members', label: 'Members', icon: 'members', route: 'members/index', event: false },
        { key: 'availability', label: 'Availability', icon: 'availability', route: 'availability/index', event: true },
        { key: 'assign', label: 'Assign', icon: 'assignments', route: 'assignments/index', event: true },
        { key: 'attendance', label: 'Attendance', icon: 'attendance', route: 'attendance/index', event: true },
    ];

    function defaultTab(path) {
        const module = path.split('/')[0];
        return { index: 'home', members: 'members', availability: 'availability', assignments: 'assign', attendance: 'attendance' }[module] || '';
    }

    /** The event the leader is working on (ui.js), for links that carry it (C1). */
    function currentEventIdSafe() {
        const fn = ext('currentEventId');
        if (!fn) return null;
        try {
            const id = Number(fn());
            return Number.isInteger(id) && id > 0 ? id : null;
        } catch (error) {
            console.error(error);
            return null;
        }
    }

    const PHONE_QUERY = '(max-width: 720px), (max-height: 500px)';
    const phoneMedia = window.matchMedia ? window.matchMedia(PHONE_QUERY) : null;

    function isPhone() {
        const fn = ext('isPhone');
        if (fn) {
            try { return !!fn(); } catch (_) { /* fall through */ }
        }
        return !!(phoneMedia && phoneMedia.matches);
    }

    /**
     * What is inside the menu. Wide screens: every page. Phones (1.28): only
     * the pages that are not in the bottom tabs, with My account on top.
     */
    function sidebarHtml(withTabs) {
        const { path } = parseLocation();
        const module = path.split('/')[0];
        const eventId = currentEventIdSafe();
        const eventQuery = eventId ? { event_id: eventId } : null;
        const pages = {
            dashboard: ['Dashboard', 'dashboard', link('index'), path === 'index'],
            messages: ['Messages', 'message', link('chats/index'), module === 'chats'],
            news: ['Announcements', 'megaphone', link('news/index'), module === 'news'],
            inbox: ['Notifications', 'bell', link('inbox/index'), module === 'inbox'],
            guide: ['Post guide', 'guide', link('guide/index'), module === 'guide'],
            helper: ['AI helper', 'helper', link('ask/index'), module === 'ask'],
            members: ['Members', 'members', link('members/index'), module === 'members'],
            events: ['Events', 'events', link('events/index'), module === 'events'],
            roles: ['Roles', 'roles', link('event_roles/index', eventQuery), module === 'event_roles'],
            availability: ['Availability', 'availability', link('availability/index', eventQuery), module === 'availability'],
            assignments: ['Assignments', 'assignments', link('assignments/index', eventQuery), module === 'assignments'],
            replacements: ['Replacements', 'swap', link('proxies/index'), module === 'proxies'],
            attendance: ['Attendance', 'attendance', link('attendance/index', eventQuery), module === 'attendance'],
            schedule: ['Schedule', 'schedule', link('schedule/index', eventQuery), module === 'schedule'],
            reports: ['Reports', 'reports', link('reports/index'), module === 'reports'],
            account: ['My account', 'account', '#/account/index', module === 'account'],
            backup: ['Backup & restore', 'backup', '#/backup/index', module === 'backup'],
            online: ['Online & notifications', 'cloud', '#/online/index', module === 'online'],
        };
        const navLink = (key) => {
            const [label, iconName, href, active] = pages[key];
            return `<a href="${esc(href)}" class="${active ? 'active' : ''}"${active ? ' aria-current="page"' : ''} data-nav title="${esc(label)}">${icon(iconName)}<span class="nav-label-text">${esc(label)}</span></a>`;
        };
        const navHtml = (groups) => groups.map(([group, keys]) => `<p class="nav-label">${esc(group)}</p>` + keys.map(navLink).join('')).join('');
        const logout = `<a class="logout" href="#/auth/logout" data-nav data-confirm="You will need your password to sign in again." data-confirm-title="Sign out?" data-confirm-ok="Sign out" title="Sign out">${icon('logout')}<span class="nav-label-text">Sign out</span></a>`;
        const close = `<button class="drawer-close" type="button" aria-label="Close menu">${icon('close')}</button>`;
        if (isPhone() && withTabs) {
            const fullName = (Session.user && Session.user.fullName) || 'Leader';
            const active = pages.account[3];
            return `<div class="brand drawer-top"><a class="drawer-account${active ? ' active' : ''}" href="#/account/index"${active ? ' aria-current="page"' : ''} data-nav><span class="profile-dot" aria-hidden="true">${esc(initialsOf(fullName))}</span><span class="brand-text"><strong>${esc(displayName(fullName))}</strong><small>My account</small></span></a>${close}</div>
        <nav class="drawer-nav" aria-label="Pages">${navHtml([
        ['Service', ['replacements', 'schedule', 'events', 'roles']],
        ['Team', ['messages', 'news', 'inbox']],
        ['Reports and help', ['reports', 'guide', 'helper']],
        ['App', ['online', 'backup']],
    ])}${logout}</nav>`;
        }
        return `<div class="brand"><span class="brand-mark brand-logo" aria-hidden="true"><img src="assets/img/logo-heart.png" width="160" height="132" alt=""></span><span class="brand-text"><strong>Ushering Ministry</strong><small>Operations portal</small></span><button class="sidebar-toggle" type="button" aria-label="Collapse navigation" aria-expanded="true" aria-controls="primary-sidebar">${icon('chevron')}</button>${close}</div>
        <nav aria-label="Pages">${navHtml([
        ['Workspace', ['dashboard', 'messages', 'news', 'inbox', 'helper']],
        ['Ministry setup', ['members', 'events', 'roles', 'guide']],
        ['Service operations', ['availability', 'assignments', 'replacements', 'attendance', 'schedule']],
        ['Insights', ['reports']],
    ])}</nav>
        <p class="nav-label nav-account-label">Account</p>
        ${['account', 'backup', 'online'].map(navLink).join('\n        ')}
        ${logout}`;
    }

    /**
     * includes/layout.php: menu, top bar, bottom tabs and main landmark around
     * the page content. The third argument is either the old eyebrow string
     * (ignored now) or { parent, primary, actions, tab, hideTabs }.
     */
    function layout(title, content, opts) {
        const options = opts && typeof opts === 'object' ? opts : {};
        const { path } = parseLocation();
        const module = path.split('/')[0];
        let parent = null;
        if (options.parent) parent = routeOf(toHash(options.parent));
        else if (options.parent !== false && !isTopLevel(path)) parent = defaultParent(path);
        const actions = Array.isArray(options.actions) ? options.actions.filter((a) => a && a.label) : [];
        const primary = options.primary && options.primary.label ? options.primary : null;
        const tab = typeof options.tab === 'string' ? options.tab : defaultTab(path);
        const showTabs = !options.hideTabs;
        pendingPage = { title: String(title), parent, actions, primary, tab, hideTabs: !showTabs, shell: true };

        document.title = `${title} — Ushering Ministry`;
        document.body.className = ['app-page', showTabs ? 'has-tabs' : '', primary ? 'has-fab' : ''].filter(Boolean).join(' ');

        const eventId = currentEventIdSafe();
        const eventQuery = eventId ? { event_id: eventId } : null;
        const user = Session.user;
        const fullName = (user && user.fullName) || 'Leader';
        const lead = parent
            ? `<a class="topbar-icon topbar-up" href="#/${esc(parent)}" data-back aria-label="Back">${icon('up')}</a>`
            : `<button class="topbar-icon mobile-menu-button" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="primary-sidebar">${icon('menu')}</button>`;
        const more = actions.length
            ? `<button class="topbar-icon topbar-more" type="button" aria-label="More actions" aria-haspopup="true" aria-expanded="false" aria-controls="overflow-menu">${icon('more')}</button><div class="overflow-menu" id="overflow-menu" hidden>${actions.map((a) => actionItem(a, 'overflow-item')).join('')}</div>`
            : '';
        const tabs = showTabs
            ? `<nav class="bottom-tabs" aria-label="Main sections">${TABS.map((t) => {
                const active = tab === t.key;
                return `<a class="tab" href="${esc(link(t.route, t.event ? eventQuery : null))}" data-nav${active ? ' aria-current="page"' : ''}><span class="tab-icon">${icon(t.icon)}</span><span class="tab-label">${esc(t.label)}</span></a>`;
            }).join('')}</nav>`
            : '';
        const fab = primary ? actionItem(Object.assign({}, primary, { icon: primary.icon || 'plus' }), 'fab') : '';

        return `
    <a class="skip-link" href="#main-content" data-skip>Skip to main content</a>
    <aside class="app-sidebar" id="primary-sidebar" aria-label="Menu"${isPhone() ? ' inert' : ''}>
        ${sidebarHtml(showTabs)}
    </aside>
    <button class="nav-overlay" type="button" aria-label="Close menu" tabindex="-1"></button>
    <div class="app-shell">
        <header class="app-topbar">
            <div class="topbar-context">${lead}<p class="topbar-title">${esc(title)}</p></div>
            <div class="topbar-meta">${window.App && window.App.OnlineBoard ? window.App.OnlineBoard.bellHtml('topbar-bell') : ''}${more}<span class="leader">${esc(displayName(fullName))}</span><a class="profile-link" href="#/account/index" data-nav aria-label="My account"><span class="profile-dot" aria-hidden="true">${esc(initialsOf(fullName))}</span></a></div>
            <div class="save-banner-slot"></div>
        </header>
        <div class="print-header"><img src="assets/img/logo-heart.png" width="160" height="132" alt=""><span class="print-header-name">Ushering Ministry</span></div>
        <main class="app-content" id="main-content">
${content}
        </main>
        ${fab}
        ${tabs}
    </div>`;
    }

    /** includes/back_link.php. Still works, but phones hide it: the top bar has Up (B7). */
    function backLink(fallback, label) {
        return `<a class="button-secondary back-link" data-back href="#/${esc(fallback)}">${icon('up')}<span>${esc(label || 'Back')}</span></a>`;
    }

    /** includes/event_options.php: recent non-cancelled events, plus the selected one if older. */
    function eventPickerOptions(selectedEventId, limit) {
        const events = DB.all(`
            SELECT id, event_type, event_date, start_time, venue, status
            FROM events
            WHERE status <> 'Cancelled'
            ORDER BY event_date DESC, start_time DESC
            LIMIT :limit
        `, { limit: limit || 100 });
        if (!selectedEventId || events.some((e) => e.id === selectedEventId)) return events;
        const selected = DB.one(`
            SELECT id, event_type, event_date, start_time, venue, status
            FROM events
            WHERE id = :event_id AND status <> 'Cancelled'
            LIMIT 1
        `, { event_id: selectedEventId });
        if (selected) events.push(selected);
        return events;
    }

    /**
     * Per-field errors (E7): const fe = App.fieldErrors({ full_name: 'Enter a name.' });
     * `<input id="full_name"${fe.attrs('full_name')}>${fe.error('full_name')}`.
     * Core focuses the first invalid field after the page renders.
     */
    function fieldErrors(errors) {
        const map = errors && typeof errors === 'object' ? errors : {};
        const id = (name) => 'err-' + String(name).replace(/[^A-Za-z0-9_-]/g, '-');
        return {
            any: Object.values(map).some(Boolean),
            has: (name) => !!map[name],
            attrs: (name) => (map[name] ? ` aria-invalid="true" aria-describedby="${id(name)}"` : ''),
            error: (name) => (map[name] ? `<p class="field-error" id="${id(name)}">${esc(map[name])}</p>` : ''),
        };
    }

    /* --------------------------------------------------- shell behaviour */

    /**
     * Column headers get scope="col", and a table that is not inside a
     * .table-scroll gets one, so a wide table scrolls sideways on its own
     * instead of being cut off or widening the page (A6, older pages).
     */
    function scopeTableHeaders() {
        document.querySelectorAll('table thead th:not([scope])').forEach((th) => th.setAttribute('scope', 'col'));
        document.querySelectorAll('#main-content table').forEach((table) => {
            const parent = table.parentElement;
            if (!parent || table.closest('.table-scroll') || parent.closest('table')) return;
            const wrap = document.createElement('div');
            wrap.className = 'table-scroll';
            parent.insertBefore(wrap, table);
            wrap.appendChild(table);
        });
    }

    function afterRender(info) {
        document.body.style.overflow = '';
        scopeTableHeaders();
        const sidebar = document.querySelector('.app-sidebar');
        if (sidebar) {
            let collapsed = false;
            try { collapsed = localStorage.getItem('ushering-sidebar-collapsed') === 'true'; } catch (_) { /* ignore */ }
            setCollapsed(collapsed, false);
            syncDrawerAccess();
            injectPagePrimary();
            markTitleDuplicate();
        }
        placeSaveBanner();
        fitShell();
        observeShell();
        setupForms(info);
    }

    /** On wide screens the main action is a filled button in the page header (C7). */
    function injectPagePrimary() {
        if (!page.primary) return;
        const main = document.getElementById('main-content');
        if (!main) return;
        const wrap = document.createElement('div');
        wrap.className = 'page-primary';
        wrap.innerHTML = actionItem(Object.assign({}, page.primary, { icon: page.primary.icon || 'plus' }), 'button page-primary-button');
        const header = main.querySelector('.page-header');
        if (header) {
            header.classList.add('has-primary');
            header.appendChild(wrap);
        } else {
            main.insertBefore(wrap, main.firstChild);
        }
    }

    /** A page h1 that only repeats the top bar title is read but not shown on phones (C7, D9). */
    function markTitleDuplicate() {
        const heading = document.querySelector('#main-content h1');
        if (!heading || !page.title) return;
        const norm = (text) => String(text).replace(/\s+/g, ' ').trim().toLowerCase();
        if (norm(heading.textContent) === norm(page.title)) heading.classList.add('title-dup');
    }

    /**
     * After every render focus moves to the page heading, or to the first field
     * with an error, centred with its label (D9, E7). True when it was an error field.
     */
    function focusAfterRender() {
        if (lock.active) return false;
        const invalid = document.querySelector('#app [aria-invalid="true"]');
        if (invalid && typeof invalid.focus === 'function') {
            invalid.focus({ preventScroll: true });
            const box = invalid.closest('.field') || invalid;
            try { box.scrollIntoView({ block: 'center' }); } catch (_) { /* ignore */ }
            return true;
        }
        const heading = document.querySelector('#main-content h1') || document.querySelector('#app h1');
        if (heading) {
            if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
            heading.focus({ preventScroll: true });
        } else if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
            document.activeElement.blur();
        }
        return false;
    }

    function rememberLastRoute() {
        const { path } = parseLocation();
        const entry = routes[path];
        if (!entry || entry.public || !Session.user || !isGetRoute(path)) return;
        storage.set(LAST_ROUTE_KEY, routeOf(toHash(location.hash)));
    }

    function readLastRoute() {
        const saved = storage.get(LAST_ROUTE_KEY);
        if (!saved) return null;
        const route = safeNext(saved);
        return route === 'index' ? null : route;
    }

    function setCollapsed(collapsed, remember) {
        const toggle = document.querySelector('.sidebar-toggle');
        document.body.classList.toggle('sidebar-collapsed', collapsed);
        document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
        if (toggle) {
            toggle.setAttribute('aria-expanded', String(!collapsed));
            toggle.setAttribute('aria-label', collapsed ? 'Expand navigation' : 'Collapse navigation');
        }
        if (remember !== false) {
            try { localStorage.setItem('ushering-sidebar-collapsed', String(collapsed)); } catch (_) { /* ignore */ }
        }
    }

    const drawerOpen = () => document.body.classList.contains('mobile-nav-open');

    /** On phones the closed menu is inert and hidden, so TalkBack skips it (A9). */
    function syncDrawerAccess() {
        const sidebar = document.querySelector('.app-sidebar');
        const shell = document.querySelector('.app-shell');
        const phone = isPhone();
        const open = drawerOpen();
        if (sidebar) {
            if (phone && !open) sidebar.setAttribute('inert', '');
            else sidebar.removeAttribute('inert');
        }
        if (shell) shell.inert = phone && open;
    }

    function openMobileNav() {
        const sidebar = document.querySelector('.app-sidebar');
        if (!sidebar) return;
        closeOverflow(false);
        const toggle = document.querySelector('.mobile-menu-button');
        document.body.classList.add('mobile-nav-open');
        if (toggle) toggle.setAttribute('aria-expanded', 'true');
        document.body.style.overflow = 'hidden';
        syncDrawerAccess();
        const target = sidebar.querySelector('nav a[aria-current="page"]') || sidebar.querySelector('nav a');
        if (target) requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }

    function closeMobileNav(returnFocus) {
        const wasOpen = drawerOpen();
        const toggle = document.querySelector('.mobile-menu-button');
        document.body.classList.remove('mobile-nav-open');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
        document.body.style.overflow = '';
        syncDrawerAccess();
        if (wasOpen && returnFocus && toggle) toggle.focus();
    }

    function overflowOpen() {
        const menu = document.getElementById('overflow-menu');
        return !!menu && !menu.hidden;
    }

    /** ⋮ in the top bar: a sheet on phones, a small menu on wide screens. */
    function openOverflow() {
        const actions = page.actions || [];
        if (!actions.length) return;
        const openSheet = ext('openSheet');
        if (isPhone() && openSheet) {
            try {
                openSheet({ title: 'More actions', id: 'overflow-sheet', html: `<div class="overflow-list">${actions.map((a) => actionItem(a, 'overflow-item')).join('')}</div>` });
                return;
            } catch (error) {
                console.error(error);
            }
        }
        const menu = document.getElementById('overflow-menu');
        const button = document.querySelector('.topbar-more');
        if (!menu) return;
        menu.hidden = false;
        if (button) button.setAttribute('aria-expanded', 'true');
        const first = menu.querySelector('a, button');
        if (first) first.focus({ preventScroll: true });
    }

    function closeOverflow(returnFocus) {
        const menu = document.getElementById('overflow-menu');
        if (!menu || menu.hidden) return;
        menu.hidden = true;
        const button = document.querySelector('.topbar-more');
        if (button) {
            button.setAttribute('aria-expanded', 'false');
            if (returnFocus) button.focus();
        }
    }

    function closeTransientUi() {
        if (window.ConfirmBox) window.ConfirmBox.close();
        closeOverflow(false);
        if (drawerOpen()) closeMobileNav(false);
        if (isSheetOpen()) closeSheet();
    }

    if (phoneMedia) {
        const onChange = () => {
            if (!isPhone() && drawerOpen()) closeMobileNav(false);
            closeOverflow(false);
            /* The phone menu and the wide one list different pages. */
            const sidebar = document.querySelector('.app-sidebar');
            if (sidebar) {
                sidebar.innerHTML = sidebarHtml(!page.hideTabs);
                setCollapsed(document.body.classList.contains('sidebar-collapsed'), false);
            }
            syncDrawerAccess();
            updateShellVars();
        };
        if (typeof phoneMedia.addEventListener === 'function') phoneMedia.addEventListener('change', onChange);
        else if (typeof phoneMedia.addListener === 'function') phoneMedia.addListener(onChange);
    }

    /* --topbar-h and --tabs-h follow the real sizes (the top bar grows with large text, B11). */
    let shellObserver = null;

    function updateShellVars() {
        const bar = document.querySelector('#app .app-topbar');
        const tabs = document.querySelector('#app .bottom-tabs');
        const root = document.documentElement.style;
        root.setProperty('--topbar-h', (bar ? bar.offsetHeight : 0) + 'px');
        root.setProperty('--tabs-h', (tabs ? tabs.offsetHeight : 0) + 'px');
    }

    function observeShell() {
        if (typeof window.ResizeObserver === 'function') {
            if (!shellObserver) {
                shellObserver = new ResizeObserver(() => {
                    updateShellVars();
                    scheduleFitShell();
                });
            }
            shellObserver.disconnect();
            const bar = document.querySelector('#app .app-topbar');
            const tabs = document.querySelector('#app .bottom-tabs');
            const eventBar = document.querySelector('#app .event-bar');
            if (bar) shellObserver.observe(bar);
            if (tabs) shellObserver.observe(tabs);
            if (eventBar) shellObserver.observe(eventBar);
        }
        updateShellVars();
    }

    /*
     * Large text and narrow phones (B11). Runs after every render and, a frame
     * later, whenever the top bar, the tabs or the event bar change size (the
     * system font size changed, the phone turned). Each step first undoes
     * itself and measures again, so running it twice changes nothing.
     */
    let fitFrame = 0;

    function scheduleFitShell() {
        if (fitFrame) return;
        const raf = window.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
        fitFrame = raf(() => {
            fitFrame = 0;
            fitShell();
        });
    }

    function fitShell() {
        try {
            fitTopbar();
            fitTabs();
            fitEventBar();
        } catch (error) {
            console.error(error);
        }
    }

    const overflowsX = (el) => el.scrollWidth > el.clientWidth + 1;

    /*
     * The title wraps at word boundaries (two lines at most). When one word is
     * still wider than the room left, the profile dot gives way (My account
     * stays in the menu), then the title steps down one size.
     */
    function fitTopbar() {
        const bar = document.querySelector('#app .app-topbar');
        const title = bar && bar.querySelector('.topbar-title');
        if (!title) return;
        bar.classList.remove('topbar-tight', 'topbar-tighter');
        if (!titleOverflows(title)) return;
        bar.classList.add('topbar-tight');
        if (titleOverflows(title)) bar.classList.add('topbar-tighter');
    }

    /*
     * The two-line clamp (-webkit-box) hides an overflowing word behind its
     * ellipsis and reports no overflow, so measure the title as a plain block:
     * a word wider than the room, or a third line, means it doesn't fit.
     */
    function titleOverflows(title) {
        title.classList.add('topbar-title-measure');
        let wide = false;
        let tall = false;
        try {
            const lineHeight = parseFloat(getComputedStyle(title).lineHeight) || 0;
            const box = title.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(title);
            const text = range.getBoundingClientRect();
            /* Fractional sizes: the ellipsis already shows when the word is less than 1 px too wide. */
            wide = text.width > box.width + 0.25;
            tall = lineHeight > 0 && box.height > lineHeight * 2 + 2;
        } catch (error) {
            wide = overflowsX(title);
        }
        title.classList.remove('topbar-title-measure');
        return wide || tall;
    }

    /* The five tab labels share one size that fits the narrowest tab, never below 11 px. */
    const TAB_LABEL_MIN_PX = 11;

    function fitTabs() {
        const tabs = document.querySelector('#app .bottom-tabs');
        if (!tabs) return;
        tabs.style.removeProperty('--tab-label-fit');
        if (!tabs.offsetParent && getComputedStyle(tabs).position !== 'fixed') return;
        const labels = Array.from(tabs.querySelectorAll('.tab-label'));
        if (!labels.length || !labels[0].offsetWidth) return;
        /*
         * Measured as if every label were the bold active one, so the size doesn't change from tab to tab.
         * A longer label gets a wider tab, and the widths follow the text size: measure again after a change.
         */
        tabs.classList.add('tabs-measuring');
        const full = parseFloat(getComputedStyle(labels[0]).fontSize) || 14;
        const least = Math.min(1, TAB_LABEL_MIN_PX / full);
        let fit = 1;
        for (let i = 0; i < 4; i++) {
            let ratio = 1;
            for (const label of labels) {
                const natural = label.scrollWidth;
                const room = label.clientWidth;
                if (natural > room && natural > 0) ratio = Math.min(ratio, room / natural);
            }
            if (ratio >= 1 || fit <= least) break;
            fit = Math.max(least, Math.floor(fit * ratio * 0.98 * 1000) / 1000);
            tabs.style.setProperty('--tab-label-fit', String(fit));
        }
        tabs.classList.remove('tabs-measuring');
    }

    /* A sticky event bar that grew past about 96 px (huge text) would cover the page: it scrolls away instead. */
    function fitEventBar() {
        const eventBar = document.querySelector('#app .event-bar');
        if (!eventBar) return;
        eventBar.classList.remove('event-bar-static');
        const limit = Math.max(96, Math.round(window.innerHeight * 0.14));
        if (eventBar.offsetHeight > limit) eventBar.classList.add('event-bar-static');
    }

    /* The bottom tabs hide while the on-screen keyboard is open (html.keyboard-open). */
    const keyboard = { width: 0, base: 0 };

    function isTextEntry(element) {
        if (!element || element === document.body) return false;
        if (element.isContentEditable || element.tagName === 'TEXTAREA') return true;
        if (element.tagName !== 'INPUT') return false;
        return !['checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'image', 'range', 'color', 'hidden'].includes((element.type || 'text').toLowerCase());
    }

    function updateKeyboard() {
        const viewport = window.visualViewport;
        const height = viewport ? viewport.height : window.innerHeight;
        const width = window.innerWidth;
        if (width !== keyboard.width) {
            keyboard.width = width;
            keyboard.base = height;
        }
        if (height > keyboard.base) keyboard.base = height;
        const open = isTextEntry(document.activeElement) && keyboard.base - height > 150;
        if (document.documentElement.classList.contains('keyboard-open') !== open) {
            document.documentElement.classList.toggle('keyboard-open', open);
            updateShellVars();
        }
    }

    if (window.visualViewport) window.visualViewport.addEventListener('resize', updateKeyboard);
    window.addEventListener('resize', updateKeyboard);
    document.addEventListener('focusin', updateKeyboard);
    document.addEventListener('focusout', () => setTimeout(updateKeyboard, 60));
    updateKeyboard();

    /* ------------------------------------------- progress and save banner */

    let busyCount = 0;
    let progressTimer = null;
    let progressEl = null;
    let bannerEl = null;

    /** The thin progress bar and the save banner live outside #app, so renders keep them. */
    function ensureChrome() {
        if (!progressEl) {
            progressEl = document.createElement('div');
            progressEl.className = 'progress-bar';
            progressEl.setAttribute('role', 'progressbar');
            progressEl.setAttribute('aria-label', 'Working');
            progressEl.hidden = true;
            document.body.appendChild(progressEl);
        }
        if (!bannerEl) {
            bannerEl = document.createElement('div');
            bannerEl.className = 'save-banner';
            bannerEl.setAttribute('role', 'alert');
            bannerEl.hidden = true;
            bannerEl.innerHTML = `<span class="save-banner-icon" aria-hidden="true">${icon('alert')}</span><p class="save-banner-text"><strong>Not saved to the phone yet.</strong> <span data-save-reason></span></p><button type="button" class="save-banner-retry" data-save-retry>Retry</button>`;
            document.body.appendChild(bannerEl);
        }
    }

    /** Marks the app busy; the progress bar appears when it takes over 150 ms (E5). */
    function setBusy(on) {
        busyCount = Math.max(0, busyCount + (on ? 1 : -1));
        busy = busyCount > 0;
        if (busy && !progressTimer) {
            progressTimer = setTimeout(() => {
                progressTimer = null;
                if (busy && progressEl) progressEl.hidden = false;
            }, 150);
        }
        if (!busy) {
            clearTimeout(progressTimer);
            progressTimer = null;
            if (progressEl) progressEl.hidden = true;
        }
    }

    function parkSaveBanner() {
        if (bannerEl && bannerEl.parentNode !== document.body) document.body.appendChild(bannerEl);
    }

    function placeSaveBanner() {
        if (!bannerEl) return;
        const slot = document.querySelector('#app .save-banner-slot');
        if (slot) {
            slot.appendChild(bannerEl);
            bannerEl.classList.remove('is-floating');
        } else {
            parkSaveBanner();
            bannerEl.classList.add('is-floating');
        }
    }

    function showSaveBanner(reason) {
        ensureChrome();
        bannerEl.querySelector('[data-save-reason]').textContent = reason || 'The data could not be saved to this computer.';
        bannerEl.hidden = false;
        placeSaveBanner();
        updateShellVars();
    }

    function hideSaveBanner() {
        if (!bannerEl || bannerEl.hidden) return;
        bannerEl.hidden = true;
        updateShellVars();
    }

    let saveFailedSignal = false;
    let saveFailedMessage = '';

    function onSaveFailed(event) {
        saveFailedSignal = true;
        const detail = event && event.detail;
        saveFailedMessage = (window.DB && DB.lastSaveError) || (detail && detail.message) || '';
        showSaveBanner(saveFailedMessage);
    }

    function onSaved() {
        hideSaveBanner();
        scheduleReminderSync();
    }

    /* db.js reports every save, including the ones pages start themselves (on window or document). */
    for (const target of [window, document]) {
        target.addEventListener('ushering-save-failed', (event) => {
            if (event.currentTarget === window && event.target === document) return;
            onSaveFailed(event);
        });
        target.addEventListener('ushering-saved', (event) => {
            if (event.currentTarget === window && event.target === document) return;
            onSaved();
        });
    }

    /**
     * Saves the database to the phone. Resolves true when it was saved; on a
     * failure the red banner with Retry stays until a save succeeds (A7).
     */
    async function persistNow() {
        saveFailedSignal = false;
        let result;
        try {
            result = await DB.persist();
        } catch (error) {
            console.error(error);
            result = false;
            saveFailedMessage = error && error.message ? error.message : '';
        }
        const ok = result !== false && !saveFailedSignal;
        if (ok) {
            hideSaveBanner();
            scheduleReminderSync();
            /* 1.4: online sync publishes the change (pages-online.js). */
            callHook('afterSave');
        } else {
            showSaveBanner((window.DB && DB.lastSaveError) || saveFailedMessage);
        }
        return ok;
    }

    async function retrySave(button) {
        if (button.disabled) return;
        button.disabled = true;
        button.textContent = 'Retrying…';
        const ok = await persistNow();
        button.disabled = false;
        button.textContent = 'Retry';
        if (ok) {
            notify('Saved to the phone.', { kind: 'success' });
            haptic('confirm');
        } else {
            haptic('reject');
        }
    }

    /* Reminders (B10) are rescheduled after every successful save and on start. */
    let reminderTimer = null;

    function scheduleReminderSync() {
        if (reminderTimer) return;
        reminderTimer = setTimeout(() => {
            reminderTimer = null;
            callHook('syncReminders');
        }, 0);
    }

    let appReadySent = false;

    /** The first screen is drawn: Android can take the splash screen away. */
    function notifyAppReady() {
        if (appReadySent) return;
        appReadySent = true;
        try {
            const bridge = bridgeWith('appReady');
            if (bridge) bridge.appReady();
        } catch (error) {
            console.error(error);
        }
    }

    /* ---------------------------------------------------------- forms */

    /** Builds a PHP-style $_POST array: "rows[0][name]", "member_ids[]" become nested values. */
    function formToObject(form, submitter) {
        const out = {};
        const entries = Array.from(new FormData(form).entries());
        if (submitter && submitter.name) entries.push([submitter.name, submitter.value]);
        for (const [name, value] of entries) {
            const m = /^([^[\]]+)((?:\[[^\]]*\])*)$/.exec(name);
            if (!m) {
                out[name] = value;
                continue;
            }
            const keys = [m[1]].concat(Array.from(m[2].matchAll(/\[([^\]]*)\]/g), (x) => x[1]));
            let cur = out;
            keys.forEach((key, index) => {
                let k = key;
                if (k === '') k = Array.isArray(cur) ? cur.length : Object.keys(cur).length;
                if (index === keys.length - 1) {
                    cur[k] = value;
                } else {
                    if (cur[k] === null || typeof cur[k] !== 'object') cur[k] = keys[index + 1] === '' ? [] : {};
                    cur = cur[k];
                }
            });
        }
        return out;
    }

    const formHandlers = [];

    /** Registers a handler for forms matching a selector that need custom behaviour (e.g. inline saves). */
    function onForm(selector, handler) {
        formHandlers.push({ selector, handler });
    }

    /* "Saving…" on the tapped button, for <button> and <input type=submit> alike (E5). */
    const idleLabels = new WeakMap();

    function setSubmitterBusy(element, form, on) {
        if (on) {
            if (form) form.setAttribute('aria-busy', 'true');
            if (!element) return;
            const label = element.dataset.busyLabel || (form && form.dataset.busyLabel) || 'Saving…';
            element.disabled = true;
            if (element.tagName === 'INPUT') {
                idleLabels.set(element, element.value);
                element.value = label;
            } else {
                idleLabels.set(element, element.innerHTML);
                const text = element.querySelector('.action-label, .button-label');
                if (text) text.textContent = label;
                else element.textContent = label;
            }
            return;
        }
        if (form) form.removeAttribute('aria-busy');
        if (!element) return;
        element.disabled = false;
        if (idleLabels.has(element)) {
            if (element.tagName === 'INPUT') element.value = idleLabels.get(element);
            else element.innerHTML = idleLabels.get(element);
            idleLabels.delete(element);
        }
    }

    document.addEventListener('submit', async (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement)) return;
        event.preventDefault();
        if (busy || form.hasAttribute('data-submitting')) return;
        const submitter = event.submitter || null;

        if (form.dataset.confirm) {
            form.setAttribute('data-submitting', '');
            let ok = false;
            try {
                ok = await confirmBox({
                    message: form.dataset.confirm,
                    title: form.dataset.confirmTitle,
                    ok: form.dataset.confirmOk || 'OK',
                    cancel: form.dataset.confirmCancel || undefined,
                    danger: form.hasAttribute('data-confirm-danger'),
                });
            } finally {
                form.removeAttribute('data-submitting');
            }
            if (!ok) return;
        }

        const custom = formHandlers.find((h) => form.matches(h.selector));
        if (custom) {
            custom.handler(form, submitter);
            return;
        }

        const action = (form.dataset.action || currentPath()).replace(/^#?\/*/, '');
        const [path, qs] = action.split('?');
        const method = (form.getAttribute('method') || 'get').toLowerCase();

        if (method === 'get') {
            const params = new URLSearchParams(qs || '');
            for (const [key, value] of new FormData(form).entries()) {
                if (typeof value === 'string') params.set(key, value);
            }
            const query = params.toString();
            const target = (path || 'index') + (query ? '?' + query : '');
            if (!(await confirmLeave())) return;
            rememberScroll();
            /* Filters and pickers on the same page replace its entry instead of adding one. */
            navigate(target, { replace: (path || 'index') === currentPath() });
            return;
        }

        rememberScroll();
        const post = formToObject(form, submitter);
        const busyElement = submitter || form.querySelector('button[type="submit"], input[type="submit"]');
        setSubmitterBusy(busyElement, form, true);
        form.setAttribute('data-submitting', '');
        try {
            await dispatch(path || currentPath(), Object.fromEntries(new URLSearchParams(qs || '')), post, {
                form,
                submitter: busyElement,
                guarded: form.hasAttribute('data-guard'),
                draftKey: form.dataset.draft || '',
                action: form.dataset.action || '',
            });
        } finally {
            form.removeAttribute('data-submitting');
            if (busyElement && busyElement.isConnected) setSubmitterBusy(busyElement, form, false);
            else form.removeAttribute('aria-busy');
        }
    });

    /* <select onchange="this.form.submit()"> */
    document.addEventListener('change', (event) => {
        const target = event.target;
        if (target instanceof HTMLElement && target.hasAttribute('data-autosubmit') && target.form) {
            target.form.requestSubmit();
        }
    });

    /* ------------------------------------------- unsaved changes (B2) */

    /*
     * Forms with data-guard become dirty on input; leaving the page then asks
     * "Discard changes?". Forms with data-draft="key" also keep their values in
     * localStorage while typing and offer them again on the next visit.
     */
    const DRAFT_PREFIX = 'ushering-draft:';
    const DRAFT_MAX_AGE = 14 * DAY_MS;
    const draftTimers = new Map();
    let guardPrompt = null;

    function isDirty() {
        return !!document.querySelector('form[data-guard][data-dirty]');
    }

    function markEdited(event) {
        const element = event.target;
        if (!(element instanceof Element) || !('form' in element)) return;
        const form = element.form;
        if (!form || element.hasAttribute('data-guard-ignore') || element.hasAttribute('data-autosubmit')) return;
        if (!form.hasAttribute('data-guard') && !form.dataset.draft) return;
        form.setAttribute('data-dirty', '');
        if (form.dataset.draft) scheduleDraftSave(form);
    }

    document.addEventListener('input', markEdited);
    document.addEventListener('change', markEdited);

    /** Resolves true when it is fine to leave the page (nothing unsaved, or the leader chose Discard). */
    function confirmLeave() {
        if (!isDirty()) return Promise.resolve(true);
        if (guardPrompt) return guardPrompt;
        guardPrompt = confirmBox({
            title: 'Discard changes?',
            message: 'Your changes on this page are not saved yet.',
            ok: 'Discard',
            cancel: 'Keep editing',
            danger: true,
        }).then((ok) => {
            if (ok) discardChanges();
            return ok;
        }).finally(() => {
            guardPrompt = null;
        });
        return guardPrompt;
    }

    function discardChanges() {
        document.querySelectorAll('form[data-dirty]').forEach((form) => {
            form.removeAttribute('data-dirty');
            if (form.dataset.draft) {
                clearTimeout(draftTimers.get(form));
                draftTimers.delete(form);
                removeDraft(form.dataset.draft);
            }
        });
    }

    /**
     * Leaving without asking (signing out from the lock screen, a session that
     * ran out): forms stop counting as unsaved, but their drafts stay saved so
     * the typed values come back after signing in again.
     */
    function releaseForms() {
        flushDrafts();
        document.querySelectorAll('form[data-dirty]').forEach((form) => form.removeAttribute('data-dirty'));
    }

    /** A successful save: the form is no longer dirty and its draft is gone. */
    function settleForm(form) {
        form.removeAttribute('data-dirty');
        if (form.dataset.draft) {
            clearTimeout(draftTimers.get(form));
            draftTimers.delete(form);
            removeDraft(form.dataset.draft);
        }
    }

    function skipDraftField(element) {
        if (element.hasAttribute('data-draft-ignore') || element.hasAttribute('data-autosubmit')) return true;
        if (['BUTTON', 'FIELDSET', 'OUTPUT', 'OBJECT'].includes(element.tagName)) return true;
        return ['password', 'file', 'hidden', 'submit', 'button', 'reset', 'image'].includes((element.type || '').toLowerCase());
    }

    function draftGroups(form) {
        const groups = {};
        for (const element of Array.from(form.elements)) {
            if (!element.name || skipDraftField(element)) continue;
            (groups[element.name] = groups[element.name] || []).push(element);
        }
        return groups;
    }

    function readDraftFields(form) {
        const fields = [];
        for (const [name, elements] of Object.entries(draftGroups(form))) {
            elements.forEach((element, i) => {
                if (element.type === 'checkbox' || element.type === 'radio') fields.push({ n: name, i, c: element.checked });
                else if (element.tagName === 'SELECT' && element.multiple) fields.push({ n: name, i, m: Array.from(element.selectedOptions, (o) => o.value) });
                else fields.push({ n: name, i, v: element.value });
            });
        }
        return fields;
    }

    function applyDraftFields(form, fields) {
        const groups = draftGroups(form);
        const touched = [];
        for (const f of fields) {
            const element = groups[f.n] && groups[f.n][f.i];
            if (!element) continue;
            let changed = false;
            if ('c' in f) {
                if (element.checked !== !!f.c) { element.checked = !!f.c; changed = true; }
            } else if ('m' in f) {
                for (const option of Array.from(element.options)) {
                    const want = f.m.includes(option.value);
                    if (option.selected !== want) { option.selected = want; changed = true; }
                }
            } else if (typeof f.v === 'string' && element.value !== f.v) {
                if (element.tagName === 'SELECT' && !Array.from(element.options).some((o) => o.value === f.v)) continue;
                element.value = f.v;
                changed = true;
            }
            if (changed) touched.push(element);
        }
        touched.forEach((element) => {
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
        });
        return touched.length > 0;
    }

    function loadDraft(key) {
        const draft = storage.json(DRAFT_PREFIX + key);
        if (!draft || !Array.isArray(draft.fields)) return null;
        if (typeof draft.at !== 'number' || Date.now() - draft.at > DRAFT_MAX_AGE) {
            removeDraft(key);
            return null;
        }
        return draft;
    }

    function saveDraft(form) {
        const key = form.dataset.draft;
        if (!key || !form.isConnected || !form.hasAttribute('data-dirty')) return;
        storage.set(DRAFT_PREFIX + key, JSON.stringify({ at: Date.now(), route: routeOf(toHash(location.hash)), fields: readDraftFields(form) }));
    }

    function removeDraft(key) {
        storage.remove(DRAFT_PREFIX + key);
    }

    function scheduleDraftSave(form) {
        clearTimeout(draftTimers.get(form));
        draftTimers.set(form, setTimeout(() => {
            draftTimers.delete(form);
            saveDraft(form);
        }, 400));
    }

    function flushDrafts() {
        for (const [form, timer] of draftTimers) {
            clearTimeout(timer);
            saveDraft(form);
        }
        draftTimers.clear();
    }

    function findFormAgain(ctx) {
        try {
            if (ctx.draftKey) return document.querySelector(`#app form[data-draft="${CSS.escape(ctx.draftKey)}"]`);
            if (ctx.action) return document.querySelector(`#app form[data-action="${CSS.escape(ctx.action)}"]`);
        } catch (error) {
            console.error(error);
        }
        return null;
    }

    /** After a render: keep a form dirty when a failed save brought it back; offer saved drafts. */
    function setupForms(info) {
        let again = null;
        if (info && info.post && info.ctx) {
            again = findFormAgain(info.ctx);
            if (again) {
                /* The save did not go through and the typed values are back on screen. */
                if (info.ctx.guarded || info.ctx.draftKey) again.setAttribute('data-dirty', '');
                if (info.ctx.draftKey) saveDraft(again);
            } else if (info.ctx.form) {
                settleForm(info.ctx.form);
            }
        }
        document.querySelectorAll('#app form[data-draft]').forEach((form) => {
            if (form === again) return;
            const key = form.dataset.draft;
            const draft = loadDraft(key);
            if (!draft) return;
            if (!applyDraftFields(form, draft.fields)) {
                removeDraft(key);
                form.removeAttribute('data-dirty');
                return;
            }
            form.setAttribute('data-dirty', '');
            notify('Restored your unsaved changes', {
                kind: 'info',
                action: {
                    label: 'Discard',
                    onClick: () => {
                        removeDraft(key);
                        if (form.isConnected) {
                            form.reset();
                            form.removeAttribute('data-dirty');
                            clearTimeout(draftTimers.get(form));
                            draftTimers.delete(form);
                        }
                    },
                },
            });
        });
    }

    window.addEventListener('beforeunload', (event) => {
        flushDrafts();
        if (!isDirty() || bridgeWith('loadDatabase')) return;
        event.preventDefault();
        event.returnValue = '';
    });

    /* ------------------------------------------------------- clicks */

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || event.defaultPrevented) return;

        if (target.closest('.mobile-menu-button')) {
            if (drawerOpen()) closeMobileNav(true);
            else openMobileNav();
            return;
        }
        if (target.closest('.nav-overlay, .drawer-close')) {
            closeMobileNav(true);
            return;
        }
        if (target.closest('.sidebar-toggle')) {
            setCollapsed(!document.body.classList.contains('sidebar-collapsed'));
            return;
        }
        if (target.closest('.topbar-more')) {
            if (overflowOpen()) closeOverflow(true);
            else openOverflow();
            return;
        }
        const retry = target.closest('[data-save-retry]');
        if (retry) {
            retrySave(retry);
            return;
        }
        if (target.closest('[data-lock-unlock]')) {
            unlockNow(false);
            return;
        }
        if (target.closest('[data-lock-password]')) {
            lockToPassword();
            return;
        }
        if (target.closest('[data-boot-copy]')) {
            bootUseDailyCopy();
            return;
        }
        if (target.closest('[data-boot-retry]')) {
            location.reload();
            return;
        }

        if (overflowOpen()) {
            /* Close the small menu after a choice, or on a tap elsewhere. */
            if (target.closest('.overflow-item')) setTimeout(() => closeOverflow(false), 0);
            else if (!target.closest('#overflow-menu')) closeOverflow(false);
        } else if (target.closest('.overflow-list .overflow-item') && isSheetOpen() && !target.closest('form')) {
            setTimeout(() => { if (isSheetOpen()) closeSheet(); }, 0);
        }

        const cancel = target.closest('button[data-cancel]');
        if (cancel) {
            event.preventDefault();
            goBack(cancel.dataset.href || null);
            return;
        }

        const anchor = target.closest('a[href]');
        if (!anchor) return;

        if (anchor.hasAttribute('data-skip')) {
            event.preventDefault();
            const main = document.getElementById('main-content');
            if (main) { main.setAttribute('tabindex', '-1'); main.focus(); }
            return;
        }

        const href = anchor.getAttribute('href') || '';
        if (!href.startsWith('#/')) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || anchor.target || anchor.hasAttribute('download')) return;
        event.preventDefault();
        followLink(anchor, href);
    });

    /** Every in-app link: unsaved-changes check, Back/Cancel, and the replace rules for the menu and tabs (A1). */
    async function followLink(anchor, href) {
        if (anchor.hasAttribute('data-back') || anchor.hasAttribute('data-cancel')) {
            goBack(href);
            return;
        }
        if (anchor.dataset.confirm) {
            const ok = await confirmBox({
                message: anchor.dataset.confirm,
                title: anchor.dataset.confirmTitle,
                ok: anchor.dataset.confirmOk || 'OK',
                danger: anchor.hasAttribute('data-confirm-danger'),
            });
            if (!ok) return;
        }
        const target = toHash(href);
        const isNav = anchor.hasAttribute('data-nav') || !!anchor.closest('.app-sidebar, .bottom-tabs');
        if (location.hash === target) {
            closeMobileNav(false);
            if (isNav) window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
        }
        if (!(await confirmLeave())) return;
        const path = currentPath();
        /* Switching the event from the event bar's sheet (ui.js) replaces the page too. */
        const replace = anchor.hasAttribute('data-replace') || anchor.hasAttribute('data-event-pick') || (isNav && isTopLevel(path) && path !== 'index');
        closeMobileNav(false);
        navigate(target, { replace });
    }

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        if (overflowOpen()) {
            closeOverflow(true);
            return;
        }
        if (drawerOpen()) closeMobileNav(true);
    });

    document.addEventListener('change', (event) => {
        const input = event.target;
        if (input instanceof HTMLInputElement && input.hasAttribute('data-boot-file')) bootRestoreFile(input);
    });

    /* ------------------------------------------------------- Back (A1) */

    /**
     * Called by Android (synchronously) when the Back button or gesture is used.
     * Returns "handled", "exit" (leave the app, keeping it in memory) or "none"
     * (let Android decide).
     */
    function handleBack() {
        if (!booted) return bootFailed ? 'exit' : 'none';
        if (lock.active) return 'exit';
        try {
            /* 1.57: a question is on top of everything; Back answers "no". */
            if (window.ConfirmBox && window.ConfirmBox.close()) return 'handled';
            /* 1.10: the photo crop editor sits above everything, sheets included. */
            if (typeof App.photoCropBack === 'function' && App.photoCropBack()) return 'handled';
            if (isSheetOpen()) {
                closeSheet();
                return 'handled';
            }
            if (overflowOpen()) {
                closeOverflow(true);
                return 'handled';
            }
            if (drawerOpen()) {
                closeMobileNav(true);
                return 'handled';
            }
            if (guardPrompt) return 'handled';
            if (isDirty()) {
                confirmLeave().then((ok) => { if (ok) backFromPage(); });
                return 'handled';
            }
            return backFromPage();
        } catch (error) {
            console.error(error);
            return 'none';
        }
    }

    function backFromPage() {
        const path = currentPath();
        if (path === 'auth/login' || path === 'index' || path === 'usher/home') return 'exit';
        if (isTopLevel(path)) {
            navigate('index', { replace: true });
            return 'handled';
        }
        if (previousEntry()) {
            history.back();
            return 'handled';
        }
        nav.up = true;
        navigate(page.parent || defaultParent(path) || 'index', { replace: true });
        return 'handled';
    }

    /** Deep links and notification taps (B10): registered pages only, otherwise the Dashboard. */
    let pendingOpenRoute = null;

    function openRoute(target) {
        const route = String(target || '').replace(/^ushering:\/\/open\/?/i, '').replace(/^#?\/*/, '');
        const path = route.split('?')[0];
        const safe = path && isGetRoute(path) && !path.startsWith('auth/') ? route : 'index';
        if (!booted || bootFailed) {
            pendingOpenRoute = safe;
            return;
        }
        navigate(withTodaysEvent(safe), { guard: true });
    }

    /* Event pages that take ?event_id= (a shortcut or link without one means tonight's event). */
    const EVENT_PAGES = ['availability/index', 'assignments/index', 'attendance/index', 'schedule/index', 'event_roles/index'];

    /**
     * A shortcut ("Take attendance", "Tonight's schedule") or deep link opens an
     * event page without an event_id: on a service day that means today's
     * event, not the one the leader last looked at (B10). Other days keep the
     * remembered event.
     */
    function withTodaysEvent(route) {
        const text = String(route || '');
        const [path, qs] = text.split('?');
        if (!EVENT_PAGES.includes(path)) return text;
        const params = new URLSearchParams(qs || '');
        if (toInt(params.get('event_id'))) return text;
        const fn = ext('todayEventId');
        let id = null;
        if (fn) {
            try { id = toInt(fn()); } catch (error) { console.error(error); }
        }
        if (!id) return text;
        params.set('event_id', String(id));
        return path + '?' + params.toString();
    }

    /* --------------------------------------------------- lock (B1/A4) */

    const LOCK_AFTER_MS = 5 * 60 * 1000;
    const lock = { active: false, pendingRender: false, hiddenAt: 0, prompting: false, el: null };

    const lockApplies = () => Session.lockEnabled() && !!Session.user;

    function unlockSupported() {
        return !!ext('deviceUnlock') && deviceUnlockAvailable() !== false;
    }

    function setLockMessage(text) {
        const box = lock.el && lock.el.querySelector('.lock-message');
        if (box) box.textContent = text || '';
    }

    function showLock() {
        if (lock.active) return;
        ensureChrome();
        closeTransientUi();
        flushDrafts();
        lock.active = true;
        lock.prompting = false;
        const user = Session.user;
        const canUnlock = unlockSupported();
        const el = document.createElement('div');
        el.className = 'lock-screen';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-labelledby', 'lock-title');
        el.innerHTML = `
        <div class="lock-card">
            <img class="lock-logo" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <h1 id="lock-title" tabindex="-1">Ushering Ministry is locked</h1>
            ${user && user.fullName ? `<p class="lock-user">Signed in as ${esc(displayName(user.fullName))}</p>` : ''}
            <p class="lock-message" role="status" aria-live="polite">${canUnlock ? '' : 'This computer has no screen lock to unlock with. Sign in with your password instead.'}</p>
            <div class="lock-actions">
                ${canUnlock ? `<button type="button" class="button button-block lock-unlock" data-lock-unlock>${icon('lock')}<span>Unlock</span></button>` : ''}
                <button type="button" class="button-secondary button-block lock-password" data-lock-password>Sign in with password</button>
            </div>
        </div>`;
        document.body.appendChild(el);
        lock.el = el;
        document.documentElement.classList.add('is-locked');
        const root = appRoot();
        if (root) root.inert = true;
        const heading = el.querySelector('h1');
        if (heading) heading.focus({ preventScroll: true });
        notifyAppReady();
        if (canUnlock && deviceUnlockAvailable() === true) {
            setTimeout(() => { if (lock.active && !lock.prompting) unlockNow(true); }, 350);
        }
    }

    async function unlockNow(automatic) {
        if (!lock.active || lock.prompting) return;
        const unlock = ext('deviceUnlock');
        if (!unlock) {
            setLockMessage('Unlocking with the phone is not available. Sign in with your password instead.');
            return;
        }
        lock.prompting = true;
        setLockMessage('');
        let result = null;
        try {
            result = await unlock({ title: 'Unlock Ushering Ministry', subtitle: 'Use your phone’s screen lock' });
        } catch (error) {
            console.error(error);
        }
        lock.prompting = false;
        if (!lock.active) return;
        if (result && result.ok) {
            hideLock();
            return;
        }
        const detail = result && result.detail ? String(result.detail) : '';
        if (detail === 'unavailable') setLockMessage('This computer has no screen lock to unlock with. Sign in with your password instead.');
        else if (/cancel/i.test(detail)) setLockMessage(automatic ? '' : 'Unlock was cancelled.');
        else setLockMessage('That did not work. Try again, or sign in with your password.');
        if (!automatic) haptic('reject');
    }

    function removeLockScreen() {
        lock.active = false;
        if (lock.el) lock.el.remove();
        lock.el = null;
        document.documentElement.classList.remove('is-locked');
        const root = appRoot();
        if (root) root.inert = false;
    }

    function hideLock() {
        removeLockScreen();
        Session.touch();
        haptic('confirm');
        if (lock.pendingRender || !document.querySelector('#app main, #app .login-card')) {
            lock.pendingRender = false;
            renderCurrent();
        } else {
            focusAfterRender();
        }
    }

    /** "Sign in with password": signs out and returns to this page after signing in. */
    function lockToPassword() {
        const here = routeOf(toHash(location.hash));
        releaseForms();
        Session.logout();
        removeLockScreen();
        lock.pendingRender = false;
        resetHistory();
        const path = pathOf(here);
        const target = path !== 'index' && isGetRoute(path) && !path.startsWith('auth/') ? 'auth/login?next=' + encodeURIComponent(here) : 'auth/login';
        navigate(target, { replace: true, guard: false });
    }

    /** The app went to the background (also called by Android from onPause, when it does). */
    function appPaused() {
        if (!lock.hiddenAt) lock.hiddenAt = Date.now();
        flushDrafts();
    }

    /** The app is back in front: lock after more than 5 minutes away, and keep the session alive. */
    function appResumed() {
        const hiddenAt = lock.hiddenAt;
        lock.hiddenAt = 0;
        updateKeyboard();
        if (!booted || bootFailed || lock.active) return;
        if (!Session.user) {
            const entry = routes[currentPath()];
            if (entry && !entry.public) renderCurrent();
            return;
        }
        if (hiddenAt && Date.now() - hiddenAt > LOCK_AFTER_MS && lockApplies()) showLock();
        else Session.touch();
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') appPaused();
        else appResumed();
    });
    window.addEventListener('pagehide', flushDrafts);

    /* -------------------------------------------------------------- boot */

    async function boot() {
        ensureChrome();
        try {
            await DB.init();
        } catch (error) {
            console.error(error);
            await showBootError(error);
            return;
        }
        startApp();
    }

    function startApp() {
        if (booted) return;
        booted = true;
        bootFailed = false;
        window.addEventListener('hashchange', onHashChange);
        document.dispatchEvent(new CustomEvent('ushering-open'));
        const hash = location.hash;
        if (pendingOpenRoute) {
            history.replaceState(null, '', toHash(withTodaysEvent(pendingOpenRoute)));
            pendingOpenRoute = null;
        } else if (!hash || hash === '#' || hash === '#/') {
            /* A cold start reopens the last page (B1); replaceState fires no hashchange, so it is drawn once. */
            history.replaceState(null, '', toHash(readLastRoute() || 'index'));
        } else {
            /* Launched from a shortcut or deep link (the page address carries the route). */
            const launched = withTodaysEvent(routeOf(hash));
            if (launched !== routeOf(hash)) history.replaceState(null, '', toHash(launched));
        }
        syncHistory();
        scheduleReminderSync();
        if (Session.user) needsPhotoCheck = true;
        if (lockApplies()) {
            lock.pendingRender = true;
            showLock();
            return;
        }
        renderCurrent();
    }

    let bootCopyWhen = '';

    async function showBootError(error) {
        bootFailed = true;
        const unreadable = !!error && error.code === 'load-failed';
        const canOpen = !!(window.DB && typeof DB.openBytes === 'function');
        let copy = null;
        if (unreadable && canOpen && typeof DB.copyInfo === 'function') {
            try {
                const info = await DB.copyInfo('daily');
                if (info && info.exists) copy = info;
            } catch (copyError) {
                console.error(copyError);
            }
        }
        bootCopyWhen = copy ? readableTime(copy.modified) : '';
        document.title = 'Ushering Ministry';
        document.body.className = 'boot-error-page';
        const details = esc(error && error.message ? error.message : String(error));
        appRoot().innerHTML = unreadable ? `
    <div class="boot-error">
        <div class="boot-error-card">
            <img class="boot-error-logo" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <h1 tabindex="-1">Your data could not be opened</h1>
            <p>The data file on this computer could not be read. Nothing has been changed or replaced.</p>
            <div class="boot-error-actions">
                ${copy ? `<button type="button" class="button button-block" data-boot-copy>${icon('clock')}<span>Use the automatic copy from ${esc(bootCopyWhen || 'earlier')}</span></button>` : ''}
                ${canOpen ? `<label class="button-secondary button-block boot-file">${icon('upload')}<span>Restore a backup file</span><input type="file" data-boot-file></label>` : ''}
                <button type="button" class="button-secondary button-block" data-boot-retry>${icon('refresh')}<span>Try again</span></button>
            </div>
            <p class="boot-error-status" role="status" aria-live="polite"></p>
            <details class="boot-error-details"><summary>Technical details</summary><p>${details}</p></details>
        </div>
    </div>` : `
    <div class="boot-error">
        <div class="boot-error-card">
            <img class="boot-error-logo" src="assets/img/logo-heart.png" width="160" height="132" alt="">
            <h1 tabindex="-1">The app could not start</h1>
            <p>Something went wrong while opening Ushering Ministry. Your data has not been changed.</p>
            <div class="boot-error-actions">
                <button type="button" class="button button-block" data-boot-retry>${icon('refresh')}<span>Try again</span></button>
            </div>
            <details class="boot-error-details"><summary>Technical details</summary><p>${details}</p></details>
        </div>
    </div>`;
        const heading = appRoot().querySelector('h1');
        if (heading) heading.focus({ preventScroll: true });
        notifyAppReady();
    }

    function setBootStatus(text, isError) {
        const box = document.querySelector('.boot-error-status');
        if (!box) return;
        box.textContent = text || '';
        box.classList.toggle('is-error', !!isError);
    }

    function setBootBusy(on) {
        document.querySelectorAll('.boot-error-actions button, .boot-error-actions input').forEach((control) => { control.disabled = on; });
        document.querySelectorAll('.boot-file').forEach((label) => label.classList.toggle('is-disabled', on));
    }

    async function bootUseDailyCopy() {
        if (busy) return;
        const ok = await confirmBox({
            title: 'Use the automatic copy?',
            message: `Your data will be as it was on ${bootCopyWhen || 'the day of the copy'}. Changes made after that are not in this copy.`,
            ok: 'Use this copy',
        });
        if (!ok) return;
        setBootBusy(true);
        setBootStatus('Opening the automatic copy…');
        try {
            const bytes = await DB.loadCopy('daily');
            if (!bytes || !bytes.length) throw new Error('The automatic copy could not be read.');
            await DB.openBytes(bytes);
        } catch (error) {
            console.error(error);
            setBootBusy(false);
            setBootStatus(humanize(error) || 'The automatic copy could not be opened.', true);
            haptic('reject');
            return;
        }
        await finishRecovery('Your data was restored from the automatic copy.');
    }

    async function bootRestoreFile(input) {
        const file = input.files && input.files[0];
        input.value = '';
        if (!file || busy) return;
        setBootBusy(true);
        setBootStatus('Opening the backup file…');
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            await DB.openBytes(bytes);
        } catch (error) {
            console.error(error);
            setBootBusy(false);
            setBootStatus(humanize(error) || 'That file could not be opened.', true);
            haptic('reject');
            return;
        }
        await finishRecovery('Your data was restored from the backup file.');
    }

    async function finishRecovery(message) {
        await persistNow();
        setFlash('success', message);
        haptic('confirm');
        startApp();
    }

    window.App = {
        esc,
        nl2br,
        toInt,
        field,
        byteLength,
        plural,
        phpDate,
        toSqlTime,
        nowStamp,
        Session,
        setFlash,
        takeFlash,
        flashHtml,
        route,
        redirect,
        inline,
        link,
        navigate,
        goBack,
        layout,
        backLink,
        eventPickerOptions,
        onForm,
        icon,
        addIcons,
        displayName,
        fieldErrors,
        undoPoint,
        persist: persistNow,
        confirmLeave,
        isDirty,
        isTopLevel,
        moveIn,
        safeNext,
        currentRoute,
        handleBack,
        openRoute,
        appPaused,
        appResumed,
        boot,
        /* True once the data is open. The online part waits for the 'ushering-open' event. */
        isOpen: () => booted,
        rerender: renderCurrent,
        /* 1.14.1: the same page again with newer data, without jumping to the top. */
        refresh: () => { rememberScroll(); return renderCurrent(); },
        /* 1.5: the other leader's changes arrived, so an Undo would also undo theirs. */
        cancelUndo: () => {
            undo.token += 1;
            undo.pending = null;
            undo.armed = null;
            dropUndoToasts();
        },
    };
})();
