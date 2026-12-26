/*
 * On-device database for the Ushering Ministry app.
 *
 * Replaces the MySQL server of the PHP version with SQLite (sql.js, compiled
 * to WebAssembly) running inside the app. The whole database is a single file:
 * on Android it is stored in the app's private storage through the native
 * bridge, and in a desktop browser (used for testing) it is kept in IndexedDB.
 *
 * The schema mirrors the MySQL tables one for one, including foreign keys,
 * cascades, unique keys and enum values, so the queries ported from PHP keep
 * their meaning. A few things exist only in the app: member photos, the
 * account and member phone numbers, pending account reset codes and the
 * app_meta keys that track saves and backups.
 *
 * Safety rules: the starter data is loaded only when no data file exists at
 * all. A file that exists but cannot be read is never replaced; init() throws
 * an error with code 'load-failed' and saving stays blocked until the data is
 * recovered with openBytes(). An automatic copy ("daily") of the previous file
 * is kept at most every 20 hours.
 */
(function () {
    'use strict';

    const SCHEMA_VERSION = 5;

    const SCHEMA = `
        CREATE TABLE IF NOT EXISTS app_meta (
            key   TEXT PRIMARY KEY,
            value TEXT
        );

        CREATE TABLE IF NOT EXISTS users (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
            password_hash TEXT NOT NULL,
            full_name     TEXT NOT NULL,
            role          TEXT NOT NULL DEFAULT 'leader' CHECK (role IN ('leader')),
            is_active     INTEGER NOT NULL DEFAULT 1,
            created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            phone         TEXT
        );

        CREATE TABLE IF NOT EXISTS members (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            member_code TEXT UNIQUE COLLATE NOCASE,
            full_name   TEXT NOT NULL COLLATE NOCASE,
            gender      TEXT NOT NULL CHECK (gender IN ('Male', 'Female')),
            status      TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
            notes       TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            phone       TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_members_status ON members (status);
        CREATE INDEX IF NOT EXISTS idx_members_gender ON members (gender);
        CREATE INDEX IF NOT EXISTS idx_members_name ON members (full_name);

        CREATE TABLE IF NOT EXISTS roles (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            role_name   TEXT NOT NULL COLLATE NOCASE UNIQUE,
            category    TEXT NOT NULL CHECK (category IN ('Ushering Post', 'Prayer', 'Other')),
            description TEXT,
            is_active   INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_roles_category ON roles (category);

        CREATE TABLE IF NOT EXISTS events (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL CHECK (event_type IN ('Thursday Fellowship', 'Tuesday Prayer', 'Other')),
            event_date TEXT NOT NULL,
            start_time TEXT NOT NULL,
            end_time   TEXT,
            venue      TEXT NOT NULL,
            status     TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Approved', 'Completed', 'Cancelled')),
            notes      TEXT,
            created_by INTEGER REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            UNIQUE (event_date, event_type)
        );
        CREATE INDEX IF NOT EXISTS idx_events_status ON events (status);
        CREATE INDEX IF NOT EXISTS idx_events_date_time ON events (event_date, start_time);

        CREATE TABLE IF NOT EXISTS event_roles (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id       INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE ON UPDATE CASCADE,
            role_id        INTEGER NOT NULL REFERENCES roles (id) ON DELETE RESTRICT ON UPDATE CASCADE,
            required_count INTEGER NOT NULL DEFAULT 1,
            pair_group     TEXT,
            display_order  INTEGER NOT NULL DEFAULT 1,
            UNIQUE (event_id, role_id)
        );
        CREATE INDEX IF NOT EXISTS fk_event_roles_role ON event_roles (role_id);

        CREATE TABLE IF NOT EXISTS assignments (
            id                     INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id               INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE ON UPDATE CASCADE,
            event_role_id          INTEGER NOT NULL REFERENCES event_roles (id) ON DELETE CASCADE ON UPDATE CASCADE,
            member_id              INTEGER NOT NULL REFERENCES members (id) ON DELETE RESTRICT ON UPDATE CASCADE,
            assignment_type        TEXT NOT NULL DEFAULT 'Regular' CHECK (assignment_type IN ('Regular', 'Replacement', 'Manual')),
            status                 TEXT NOT NULL DEFAULT 'Assigned' CHECK (status IN ('Assigned', 'Served', 'Did Not Serve', 'Replaced', 'Cancelled')),
            replaces_assignment_id INTEGER REFERENCES assignments (id) ON DELETE SET NULL ON UPDATE CASCADE,
            assigned_at            TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at             TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_assignments_event ON assignments (event_id);
        CREATE INDEX IF NOT EXISTS idx_assignments_member ON assignments (member_id);
        CREATE INDEX IF NOT EXISTS idx_assignments_role ON assignments (event_role_id);
        CREATE INDEX IF NOT EXISTS idx_assignments_member_event ON assignments (member_id, event_id);
        CREATE INDEX IF NOT EXISTS fk_assignments_replaces ON assignments (replaces_assignment_id);

        CREATE TABLE IF NOT EXISTS attendance (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id     INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE ON UPDATE CASCADE,
            member_id    INTEGER NOT NULL REFERENCES members (id) ON DELETE RESTRICT ON UPDATE CASCADE,
            status       TEXT NOT NULL CHECK (status IN ('Present', 'Late', 'Absent', 'Excused')),
            arrival_time TEXT,
            notes        TEXT,
            recorded_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            UNIQUE (event_id, member_id)
        );
        CREATE INDEX IF NOT EXISTS idx_attendance_event_status ON attendance (event_id, status);
        CREATE INDEX IF NOT EXISTS idx_attendance_member ON attendance (member_id);

        CREATE TABLE IF NOT EXISTS availability (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id     INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE ON UPDATE CASCADE,
            member_id    INTEGER NOT NULL REFERENCES members (id) ON DELETE RESTRICT ON UPDATE CASCADE,
            status       TEXT NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'Unavailable')),
            reason       TEXT,
            submitted_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at   TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            UNIQUE (event_id, member_id)
        );
        CREATE INDEX IF NOT EXISTS idx_availability_status ON availability (event_id, status);
        CREATE INDEX IF NOT EXISTS fk_availability_member ON availability (member_id);

        CREATE TABLE IF NOT EXISTS service_records (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id      INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE ON UPDATE CASCADE,
            member_id     INTEGER NOT NULL REFERENCES members (id) ON DELETE RESTRICT ON UPDATE CASCADE,
            service_type  TEXT NOT NULL CHECK (service_type IN ('Regular Ushering', 'Replacement', 'Opening Prayer', 'Setup Volunteer', 'Chair Carrying', 'Chair Arrangement', 'Cleaning', 'Other')),
            assignment_id INTEGER REFERENCES assignments (id) ON DELETE SET NULL ON UPDATE CASCADE,
            notes         TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_service_event ON service_records (event_id);
        CREATE INDEX IF NOT EXISTS idx_service_member ON service_records (member_id);
        CREATE INDEX IF NOT EXISTS idx_service_type ON service_records (service_type);
        CREATE INDEX IF NOT EXISTS fk_service_assignment ON service_records (assignment_id);

        CREATE TABLE IF NOT EXISTS member_photos (
            member_id  INTEGER PRIMARY KEY REFERENCES members (id) ON DELETE CASCADE ON UPDATE CASCADE,
            mime_type  TEXT NOT NULL,
            data       BLOB NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS account_resets (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE ON UPDATE CASCADE,
            code_hash  TEXT NOT NULL,
            sent_to    TEXT NOT NULL,
            attempts   INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_account_resets_user ON account_resets (user_id);
    `;

    /* MySQL's "ON UPDATE CURRENT_TIMESTAMP" columns. */
    const UPDATED_AT_TABLES = ['users', 'members', 'events', 'assignments', 'availability'];

    /* Insert order that satisfies the foreign keys; deletes run in reverse. */
    const DATA_TABLES = ['users', 'members', 'roles', 'events', 'event_roles', 'assignments', 'availability', 'attendance', 'service_records'];

    /*
     * Columns of the legacy MySQL dump (the PHP system). This is a whitelist
     * for importMysqlDump(), not the app's schema: app-only columns such as
     * users.phone and members.phone are deliberately absent.
     */
    const TABLE_COLUMNS = {
        users: ['id', 'username', 'password_hash', 'full_name', 'role', 'is_active', 'created_at', 'updated_at'],
        members: ['id', 'member_code', 'full_name', 'gender', 'status', 'notes', 'created_at', 'updated_at'],
        roles: ['id', 'role_name', 'category', 'description', 'is_active'],
        events: ['id', 'event_type', 'event_date', 'start_time', 'end_time', 'venue', 'status', 'notes', 'created_by', 'created_at', 'updated_at'],
        event_roles: ['id', 'event_id', 'role_id', 'required_count', 'pair_group', 'display_order'],
        assignments: ['id', 'event_id', 'event_role_id', 'member_id', 'assignment_type', 'status', 'replaces_assignment_id', 'assigned_at', 'updated_at'],
        availability: ['id', 'event_id', 'member_id', 'status', 'reason', 'submitted_at', 'updated_at'],
        attendance: ['id', 'event_id', 'member_id', 'status', 'arrival_time', 'notes', 'recorded_at'],
        service_records: ['id', 'event_id', 'member_id', 'service_type', 'assignment_id', 'notes', 'created_at'],
    };

    /* Named copies: "daily" (automatic) and "before-restore". */
    const COPY_NAME = /^[a-z0-9-]{1,40}$/;
    const DAILY_COPY = 'daily';
    const DAILY_COPY_MS = 20 * 60 * 60 * 1000;

    const SAVE_FAILED = 'The data could not be saved to this computer.';
    const SAVE_BLOCKED = 'Your data could not be opened, so nothing was saved. Recover it first.';
    const NOT_A_BACKUP = 'That file is not an Ushering Ministry backup.';

    let SQL = null;
    let db = null;

    /* State shared through the DB object (A7, A11). */
    let loadFailed = false;
    let lastSaveError = null;

    /*
     * Change tracking (E1). sql.js closes and reopens the connection on every
     * export, so total_changes() counts the changes made since the last
     * export. `changeBaseline` discounts writes that are not the user's
     * (schema setup, backup bookkeeping); `pendingChanges` remembers changes
     * an export made outside persist() (downloads, undo snapshots) would hide.
     */
    let changeBaseline = 0;
    let pendingChanges = false;

    /* ---------------------------------------------------------------- utils */

    const pad = (n) => String(n).padStart(2, '0');

    function today() {
        const d = new Date();
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    /** Local date and time as MySQL wrote it: "YYYY-MM-DD HH:MM:SS". */
    function nowStamp() {
        const d = new Date();
        return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    /** Milliseconds for a "YYYY-MM-DD[ HH:MM[:SS]]" local time, or null. */
    function stampToMs(stamp) {
        const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(stamp || ''));
        if (!m) return null;
        const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
        return isNaN(d.getTime()) ? null : d.getTime();
    }

    /** Accepts a Uint8Array, an ArrayBuffer or a plain array of bytes. */
    function toBytes(value) {
        if (value instanceof Uint8Array) return value;
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        if (Array.isArray(value)) return Uint8Array.from(value);
        return null;
    }

    /** True when the bytes start with the SQLite file header. */
    function looksLikeSqlite(bytes) {
        const header = 'SQLite format 3\u0000';
        if (!bytes || bytes.length < 100) return false;
        for (let i = 0; i < header.length; i++) {
            if (bytes[i] !== header.charCodeAt(i)) return false;
        }
        return true;
    }

    function emit(name, detail) {
        try {
            window.dispatchEvent(new CustomEvent(name, { detail }));
        } catch (error) {
            console.error(error);
        }
    }

    function bytesToBase64(bytes) {
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    }

    function base64ToBytes(base64) {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function normalizeParams(params) {
        if (!params) return {};
        const out = {};
        for (const [key, value] of Object.entries(params)) {
            const name = key.startsWith(':') ? key : ':' + key;
            if (value === undefined) out[name] = null;
            else if (typeof value === 'boolean') out[name] = value ? 1 : 0;
            else out[name] = value;
        }
        return out;
    }

    /* ---------------------------------------------------------- persistence */

    const hasBridge = () => typeof window.AndroidBridge !== 'undefined' && window.AndroidBridge !== null;

    /** True when the Android bridge exists and has this method (older app shells may not). */
    const bridgeHas = (name) => hasBridge() && typeof window.AndroidBridge[name] === 'function';

    let idbHandle = null;

    const idb = {
        open() {
            if (idbHandle) return idbHandle;
            idbHandle = new Promise((resolve, reject) => {
                const request = indexedDB.open('ushering-ministry', 1);
                request.onupgradeneeded = () => request.result.createObjectStore('files');
                request.onsuccess = () => {
                    const handle = request.result;
                    /* Let another tab (or a test) upgrade or delete the store. */
                    handle.onversionchange = () => { handle.close(); idbHandle = null; };
                    handle.onclose = () => { idbHandle = null; };
                    resolve(handle);
                };
                request.onerror = () => reject(request.error);
                request.onblocked = () => reject(new Error('The browser storage is busy in another tab.'));
            });
            idbHandle.catch(() => { idbHandle = null; });
            return idbHandle;
        },
        async get(key) {
            const handle = await idb.open();
            return new Promise((resolve, reject) => {
                const request = handle.transaction('files', 'readonly').objectStore('files').get(key);
                request.onsuccess = () => resolve(request.result || null);
                request.onerror = () => reject(request.error);
            });
        },
        async put(key, value) {
            const handle = await idb.open();
            return new Promise((resolve, reject) => {
                const tx = handle.transaction('files', 'readwrite');
                tx.objectStore('files').put(value, key);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => reject(tx.error);
                /* A full disk ends it here, without an error event: the save must fail, not wait forever. */
                tx.onabort = () => reject(tx.error || new Error('The browser storage is full.'));
            });
        },
    };

    /**
     * Reads the saved data file. Resolves {state: 'missing'} when there is
     * truly no file, {state: 'present', bytes} when it was read, and
     * {state: 'present', error} when a file exists (or might exist) but could
     * not be read. Only 'missing' may be treated as a first run (A11).
     */
    async function readSavedFile() {
        if (hasBridge()) {
            let state = null;
            if (bridgeHas('databaseState')) {
                try {
                    state = String(window.AndroidBridge.databaseState() || '');
                } catch (error) {
                    state = 'unknown';
                }
            }
            let base64 = '';
            try {
                base64 = window.AndroidBridge.loadDatabase() || '';
            } catch (error) {
                return { state: 'present', error };
            }
            if (base64) {
                try {
                    return { state: 'present', bytes: base64ToBytes(base64) };
                } catch (_) {
                    return { state: 'present', error: new Error('the saved file is damaged') };
                }
            }
            /* Older app shells answer "" for both a missing file and a read error. */
            if (state === null || state === 'missing') return { state: 'missing' };
            return { state: 'present', error: new Error('the data file exists but could not be read') };
        }
        let stored;
        try {
            stored = await idb.get('database');
        } catch (error) {
            return { state: 'present', error };
        }
        if (stored === null || stored === undefined) return { state: 'missing' };
        const bytes = toBytes(stored);
        if (!bytes) return { state: 'present', error: new Error('the saved data has an unknown format') };
        if (!bytes.length) return { state: 'missing' };
        return { state: 'present', bytes };
    }

    /** The bytes of the file as saved right now (before it is replaced), or null. */
    async function readCurrentFile() {
        try {
            if (hasBridge()) {
                const base64 = window.AndroidBridge.loadDatabase();
                return base64 ? base64ToBytes(base64) : null;
            }
            return toBytes(await idb.get('database'));
        } catch (_) {
            return null;
        }
    }

    /* ---------------------------------------------------------- named copies */

    const validCopyName = (name) => typeof name === 'string' && COPY_NAME.test(name);

    /** Copies are kept by the app shell on Android; in a browser (or an older shell) in IndexedDB. */
    const nativeCopies = () => bridgeHas('copyInfo') && bridgeHas('loadCopy') && bridgeHas('saveCopy');

    /** {exists, modified (ms), size (bytes)} for a named copy. Never rejects. */
    async function copyInfo(name) {
        const none = { exists: false, modified: null, size: 0 };
        if (!validCopyName(name)) return none;
        try {
            if (nativeCopies()) {
                const raw = window.AndroidBridge.copyInfo(name);
                const info = typeof raw === 'string' ? (raw ? JSON.parse(raw) : {}) : (raw || {});
                if (!info.exists) return none;
                return { exists: true, modified: Number(info.modified) || null, size: Number(info.size) || 0 };
            }
            const stored = await idb.get('copy:' + name);
            const bytes = stored ? toBytes(stored.bytes) : null;
            if (!bytes || !bytes.length) return none;
            return { exists: true, modified: Number(stored.modified) || null, size: bytes.length };
        } catch (error) {
            console.error(error);
            return none;
        }
    }

    /** The bytes of a named copy, or null. Never rejects. */
    async function loadCopy(name) {
        if (!validCopyName(name)) return null;
        try {
            if (nativeCopies()) {
                const base64 = window.AndroidBridge.loadCopy(name);
                return base64 ? base64ToBytes(base64) : null;
            }
            const stored = await idb.get('copy:' + name);
            const bytes = stored ? toBytes(stored.bytes) : null;
            return bytes && bytes.length ? bytes : null;
        } catch (error) {
            console.error(error);
            return null;
        }
    }

    async function writeCopy(name, bytes) {
        if (nativeCopies()) return !!window.AndroidBridge.saveCopy(name, bytesToBase64(bytes));
        await idb.put('copy:' + name, { bytes, modified: Date.now() });
        return true;
    }

    /**
     * Saves a named copy, by default of the current database. Resolves true
     * when it was written. Never rejects. "daily" is kept by the app itself.
     */
    async function saveCopy(name, bytes) {
        if (!validCopyName(name)) return false;
        try {
            const data = bytes === undefined || bytes === null ? exportDb() : toBytes(bytes);
            if (!data || !data.length) return false;
            const ok = await writeCopy(name, data);
            if (ok && name === DAILY_COPY) dailyCopyAt = Date.now();
            return ok;
        } catch (error) {
            console.error(error);
            return false;
        }
    }

    /*
     * The automatic copy when the app shell doesn't keep one (browser, older
     * shells): before the file is replaced, if the copy is missing or older
     * than 20 hours, the current file becomes the copy. A file that could not
     * be opened at start-up is never copied over a good copy.
     */
    let dailyCopyAt;
    let skipDailyCopy = false;

    async function keepDailyCopy() {
        if (nativeCopies()) return;
        if (skipDailyCopy) {
            skipDailyCopy = false;
            return;
        }
        try {
            if (dailyCopyAt === undefined) {
                const info = await copyInfo(DAILY_COPY);
                dailyCopyAt = info.exists ? info.modified || 0 : null;
            }
            const now = Date.now();
            const fresh = dailyCopyAt && now - dailyCopyAt < DAILY_COPY_MS && dailyCopyAt <= now + 60 * 60 * 1000;
            if (fresh) return;
            const current = await readCurrentFile();
            if (!looksLikeSqlite(current)) return;
            await idb.put('copy:' + DAILY_COPY, { bytes: current, modified: now });
            dailyCopyAt = now;
        } catch (error) {
            /* The copy is a safety net; a failure must never block the save itself. */
            console.error(error);
        }
    }

    /* ------------------------------------------------------------ saving */

    function storageMessage(error) {
        const name = error && error.name ? String(error.name) : '';
        if (name === 'QuotaExceededError' || /quota|full|space/i.test(String(error && error.message))) {
            return 'There is not enough free storage space to save the data.';
        }
        return SAVE_FAILED;
    }

    async function writeDatabase(bytes) {
        await keepDailyCopy();
        if (hasBridge()) {
            let ok = false;
            let thrown = null;
            try {
                ok = window.AndroidBridge.saveDatabase(bytesToBase64(bytes));
            } catch (error) {
                thrown = error;
            }
            if (ok) return;
            let reason = '';
            if (bridgeHas('lastSaveError')) {
                try {
                    reason = String(window.AndroidBridge.lastSaveError() || '');
                } catch (_) { /* use the default */ }
            }
            const failure = new Error(reason || SAVE_FAILED);
            failure.cause = thrown;
            failure.userMessage = reason || SAVE_FAILED;
            throw failure;
        }
        try {
            await idb.put('database', bytes);
        } catch (error) {
            const failure = new Error(storageMessage(error));
            failure.cause = error;
            failure.userMessage = storageMessage(error);
            throw failure;
        }
    }

    /** Counts the changes since the last save and records them in app_meta (E1). */
    function recordChanges() {
        if (!hasPendingChanges()) return;
        const count = parseInt(getMeta('changes_since_backup'), 10) || 0;
        setMeta('changes_since_backup', String(count + 1));
        setMeta('last_change_at', nowStamp());
    }

    let saveChain = Promise.resolve();

    /**
     * Writes the current database to permanent storage (A7). Resolves true
     * when it was saved and false when it was not; it never rejects. Saves
     * are queued so they never overlap. Fires "ushering-saved" or
     * "ushering-save-failed" {detail: {message}} on window.
     */
    function persist() {
        if (loadFailed || !db) {
            lastSaveError = SAVE_BLOCKED;
            emit('ushering-save-failed', { message: SAVE_BLOCKED });
            return Promise.resolve(false);
        }
        let bytes;
        try {
            try {
                recordChanges();
            } catch (error) {
                /* Bookkeeping must never stop the data itself being saved. */
                console.error(error);
            }
            bytes = exportDb();
            pendingChanges = false;
        } catch (error) {
            console.error(error);
            lastSaveError = SAVE_FAILED;
            emit('ushering-save-failed', { message: SAVE_FAILED });
            return Promise.resolve(false);
        }
        const job = saveChain.then(() => writeDatabase(bytes)).then(() => {
            lastSaveError = null;
            emit('ushering-saved', {});
            return true;
        }, (error) => {
            /* Handled: the page shows "Not saved to the phone yet" with Retry. */
            console.warn(error);
            const message = (error && error.userMessage) || SAVE_FAILED;
            lastSaveError = message;
            emit('ushering-save-failed', { message });
            return false;
        });
        saveChain = job;
        return job;
    }

    /* ------------------------------------------------------------- queries */

    /** Connection setup; export() resets it, so it runs again after every export and swap. */
    function configureConnection(handle) {
        handle.exec('PRAGMA foreign_keys = ON;');
        handle.create_function('CURDATE', () => today());
    }

    function totalChanges() {
        if (!db) return 0;
        const result = db.exec('SELECT total_changes()')[0];
        return result ? Number(result.values[0][0]) || 0 : 0;
    }

    function hasPendingChanges() {
        return pendingChanges || totalChanges() > changeBaseline;
    }

    /** Starts counting from now: what happened so far is not the user's change. */
    function resetChangeTracking() {
        pendingChanges = false;
        changeBaseline = totalChanges();
    }

    /** db.export() that keeps the connection set up and the change count right. */
    function exportDb() {
        if (totalChanges() > changeBaseline) pendingChanges = true;
        const bytes = db.export();
        /* export() closes and reopens the connection: statements, PRAGMAs, functions and total_changes() reset. */
        configureConnection(db);
        changeBaseline = 0;
        return bytes;
    }

    function getMeta(key, handle) {
        const target = handle || db;
        const result = target.exec('SELECT value FROM app_meta WHERE key = ?', [key])[0];
        return result && result.values.length ? result.values[0][0] : null;
    }

    function setMeta(key, val, handle) {
        const target = handle || db;
        if (val === null || val === undefined) target.run('DELETE FROM app_meta WHERE key = ?', [key]);
        else target.run('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)', [key, String(val)]);
    }

    function all(sql, params) {
        const stmt = db.prepare(sql);
        try {
            stmt.bind(normalizeParams(params));
            const rows = [];
            while (stmt.step()) rows.push(stmt.getAsObject());
            return rows;
        } finally {
            stmt.free();
        }
    }

    function one(sql, params) {
        return all(sql, params)[0] || null;
    }

    function value(sql, params) {
        const row = one(sql, params);
        return row ? Object.values(row)[0] : null;
    }

    function run(sql, params) {
        const keyed = withRowId(sql, params);
        if (keyed) {
            sql = keyed.sql;
            params = keyed.params;
        }
        const stmt = db.prepare(sql);
        try {
            stmt.run(normalizeParams(params));
        } finally {
            stmt.free();
        }
        if (keyed && keyed.select) lastRowId += db.getRowsModified() + 1;
        return {
            lastInsertId: value('SELECT last_insert_rowid() AS id'),
            changes: db.getRowsModified(),
        };
    }

    let depth = 0;

    /** Runs fn inside a transaction; any thrown error rolls every change back. */
    function transaction(fn) {
        if (depth > 0) return fn();
        db.exec('BEGIN');
        depth++;
        try {
            const result = fn();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
            throw error;
        } finally {
            depth--;
        }
    }

    /* -------------------------------------------------------------- schema */

    const columnsOf = (handle, table) => {
        const info = handle.exec(`PRAGMA table_info(${table})`)[0];
        return info ? info.values.map((r) => r[1]) : [];
    };

    /**
     * Brings a database saved by an older version of the app up to date.
     * Changes are additive only, so a newer file still opens in this version.
     *   2: users.phone
     *   3: members.phone; app_meta changes_since_backup (last_backup_at is
     *      absent until the first backup)
     *   5: availability.set_by ('member' = answered in the usher app,
     *      'leader' = a leader set it for that member, NULL = older/bulk)
     */
    function migrate(handle) {
        if (!columnsOf(handle, 'users').includes('phone')) handle.exec('ALTER TABLE users ADD COLUMN phone TEXT');
        if (!columnsOf(handle, 'members').includes('phone')) handle.exec('ALTER TABLE members ADD COLUMN phone TEXT');
        if (!columnsOf(handle, 'availability').includes('set_by')) handle.exec('ALTER TABLE availability ADD COLUMN set_by TEXT');
        handle.run("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('changes_since_backup', '0')");
        const stored = parseInt(getMeta('schema_version', handle), 10) || 0;
        if (stored < SCHEMA_VERSION) {
            handle.run("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', ?)", [String(SCHEMA_VERSION)]);
        }
    }

    function createSchema(handle) {
        handle.exec(SCHEMA);
        migrate(handle);
        createSyncSchema(handle);
        for (const table of UPDATED_AT_TABLES) {
            handle.exec(`
                CREATE TRIGGER IF NOT EXISTS trg_${table}_updated_at
                AFTER UPDATE ON ${table}
                FOR EACH ROW WHEN NEW.updated_at IS OLD.updated_at
                BEGIN
                    UPDATE ${table} SET updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
                END;
            `);
        }
    }

    /* ------------------------------------------------------ online sync (1.5) */

    /*
     * Two leaders share one schedule through Firestore. Every synced table has
     * triggers that note a changed row in sync_outbox; the sync code (sync.js)
     * pushes rows whose seq is above sent, and applies the other leader's rows
     * with sync_flags.applying = 1 so they are not echoed back. New rows get a
     * time-based id (see newRowId) so two phones never hand out the same id.
     */
    const SYNC_TABLES = {
        roles: 'id',
        members: 'id',
        member_photos: 'member_id',
        events: 'id',
        event_roles: 'id',
        assignments: 'id',
        availability: 'id',
        attendance: 'id',
        service_records: 'id',
    };
    const SYNC_ORDER = Object.keys(SYNC_TABLES);
    /* Other UNIQUE keys: when two phones made "the same" row, the lower id wins everywhere. */
    const SYNC_UNIQUE = {
        roles: [['role_name']],
        members: [['member_code']],
        events: [['event_date', 'event_type']],
        event_roles: [['event_id', 'role_id']],
        availability: [['event_id', 'member_id']],
        attendance: [['event_id', 'member_id']],
        /* 1.53: no UNIQUE key in the table, but two leaders who did this offline meant the same thing. */
        assignments: [['event_id', 'event_role_id', 'member_id']],
        service_records: [['assignment_id', 'member_id', 'service_type']],
    };
    /* 1.53: what points at a row, so that it moves to the row that stays. */
    const SYNC_CHILDREN = {
        roles: [['event_roles', 'role_id']],
        events: [['event_roles', 'event_id'], ['assignments', 'event_id'], ['availability', 'event_id'], ['attendance', 'event_id'], ['service_records', 'event_id']],
        event_roles: [['assignments', 'event_role_id']],
        assignments: [['service_records', 'assignment_id'], ['assignments', 'replaces_assignment_id']],
    };
    /* 1.53: fields that only make sense together are kept or replaced together. */
    const SYNC_GROUPS = {
        events: [['start_time', 'end_time']],
        availability: [['status', 'reason', 'set_by']],
        attendance: [['status', 'arrival_time']],
        member_photos: [['mime_type', 'data', 'updated_at']],
    };
    /* Set by the app itself: the later one is taken, and nobody is told about it. */
    const SYNC_STAMPS = ['created_at', 'updated_at', 'assigned_at', 'submitted_at', 'recorded_at', 'created_by'];
    const SYNC_NOTE_DAYS = 30;
    const isStamp = (table, col) => table !== 'member_photos' && SYNC_STAMPS.includes(col);

    function createSyncSchema(handle) {
        handle.exec(`
            CREATE TABLE IF NOT EXISTS sync_outbox (
                tbl    TEXT NOT NULL,
                row_id INTEGER NOT NULL,
                seq    INTEGER NOT NULL,
                sent   INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (tbl, row_id)
            );
            CREATE INDEX IF NOT EXISTS idx_sync_outbox_pending ON sync_outbox (seq, sent);
            CREATE TABLE IF NOT EXISTS sync_flags (
                k        INTEGER PRIMARY KEY CHECK (k = 1),
                applying INTEGER NOT NULL DEFAULT 0,
                seq      INTEGER NOT NULL DEFAULT 0
            );
            INSERT OR IGNORE INTO sync_flags (k, applying, seq) VALUES (1, 0, 0);
            /* 1.53, only on this computer: which field was changed when, and what it was. col '*' = the whole row is meant
               (new, restored or undone). sent = 1: the others have it. */
            CREATE TABLE IF NOT EXISTS sync_edits (
                tbl    TEXT NOT NULL,
                row_id INTEGER NOT NULL,
                col    TEXT NOT NULL,
                was,
                at     INTEGER NOT NULL,
                sent   INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (tbl, row_id, col)
            );
            /* 1.53: edits of two leaders to the same field: what was kept and what was replaced. */
            CREATE TABLE IF NOT EXISTS sync_notes (
                id   INTEGER PRIMARY KEY,
                at   INTEGER NOT NULL,
                body TEXT NOT NULL
            );
            UPDATE sync_flags SET applying = 0 WHERE k = 1;
        `);
        handle.run('DELETE FROM sync_edits WHERE sent = 1 AND at < ?', [Date.now() - 60 * 86400000]);
        handle.run('DELETE FROM sync_notes WHERE at < ?', [Date.now() - SYNC_NOTE_DAYS * 86400000]);
        const now = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
        const put = `ON CONFLICT (tbl, row_id, col) DO UPDATE SET was = CASE WHEN sent = 1 THEN excluded.was ELSE was END, at = excluded.at, sent = 0`;
        for (const [table, key] of Object.entries(SYNC_TABLES)) {
            const cols = columnsOf(handle, table).filter((c) => c !== key && !isStamp(table, c));
            const mine = '(SELECT applying FROM sync_flags WHERE k = 1) = 0';
            handle.exec(`
                DROP TRIGGER IF EXISTS trg_edits_${table}_ins;
                CREATE TRIGGER trg_edits_${table}_ins AFTER INSERT ON ${table} FOR EACH ROW WHEN ${mine}
                BEGIN
                    INSERT INTO sync_edits (tbl, row_id, col, was, at) VALUES ('${table}', NEW.${key}, '*', NULL, ${now}) ${put};
                END;
                DROP TRIGGER IF EXISTS trg_edits_${table}_del;
                CREATE TRIGGER trg_edits_${table}_del AFTER DELETE ON ${table} FOR EACH ROW WHEN ${mine}
                BEGIN
                    INSERT INTO sync_edits (tbl, row_id, col, was, at) VALUES ('${table}', OLD.${key}, '*', NULL, ${now}) ${put};
                END;
                DROP TRIGGER IF EXISTS trg_edits_${table}_upd;
                CREATE TRIGGER trg_edits_${table}_upd AFTER UPDATE ON ${table} FOR EACH ROW WHEN ${mine}
                BEGIN
                    ${cols.map((c) => `INSERT INTO sync_edits (tbl, row_id, col, was, at) SELECT '${table}', NEW.${key}, '${c}', ${table === 'member_photos' ? 'NULL' : 'OLD.' + c}, ${now} WHERE NEW.${c} IS NOT OLD.${c} ${put};`).join('\n                    ')}
                END;
            `);
        }
        for (const [table, key] of Object.entries(SYNC_TABLES)) {
            for (const [suffix, when, ref] of [['ins', 'INSERT', 'NEW'], ['upd', 'UPDATE', 'NEW'], ['del', 'DELETE', 'OLD']]) {
                handle.exec(`
                    CREATE TRIGGER IF NOT EXISTS trg_sync_${table}_${suffix}
                    AFTER ${when} ON ${table}
                    FOR EACH ROW WHEN (SELECT applying FROM sync_flags WHERE k = 1) = 0
                    BEGIN
                        UPDATE sync_flags SET seq = seq + 1 WHERE k = 1;
                        INSERT INTO sync_outbox (tbl, row_id, seq, sent)
                        VALUES ('${table}', ${ref}.${key}, (SELECT seq FROM sync_flags WHERE k = 1), 0)
                        ON CONFLICT (tbl, row_id) DO UPDATE SET seq = excluded.seq;
                    END;
                `);
            }
        }
    }

    let lastRowId = 0;
    /** A new row id: microseconds since 1970 (about 1.8e15, below 2^53), never repeated on this computer. */
    function newRowId() {
        const id = Date.now() * 1000 + Math.floor(Math.random() * 1000);
        lastRowId = Math.max(id, lastRowId + 1);
        return lastRowId;
    }

    const INSERT_PATTERN = /^(\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(\w+)\s*\()([^)]*)(\)\s*)(VALUES\s*\(|SELECT\s+)/i;

    /** Gives an INSERT into a synced table an explicit, phone-unique id. */
    function withRowId(sql, params) {
        const match = INSERT_PATTERN.exec(sql);
        if (!match) return null;
        const table = match[2].toLowerCase();
        if (SYNC_TABLES[table] !== 'id') return null;
        const columns = match[3].split(',').map((c) => c.trim().toLowerCase());
        if (columns.includes('id')) return null;
        const rest = sql.slice(match[0].length);
        if (/^\s*VALUES/i.test(match[5]) && /\)\s*,\s*\(/.test(rest)) return null; /* several rows: leave to SQLite */
        const select = /^SELECT/i.test(match[5]);
        /* INSERT ... SELECT can add many rows: number them, and keep later ids above them. */
        const idExpr = select ? '(:__row_id + ROW_NUMBER() OVER ()), ' : ':__row_id, ';
        const rewritten = match[1] + 'id, ' + match[3] + match[4] + match[5] + idExpr + rest;
        return { sql: rewritten, params: Object.assign({}, params || {}, { __row_id: newRowId() }), select };
    }

    const syncKeyOf = (table) => SYNC_TABLES[table];

    function syncCounter(handle) {
        const r = (handle || db).exec('SELECT seq FROM sync_flags WHERE k = 1')[0];
        return r ? Number(r.values[0][0]) || 0 : 0;
    }

    /**
     * Rows changed on this computer and not sent yet: [{ tbl, id, seq, data|null, edits }].
     * edits (1.53) = { field: { was, at } }, or null when the whole row is meant.
     */
    function syncTake(limit) {
        const rows = all(`SELECT tbl, row_id, seq FROM sync_outbox WHERE seq > sent ORDER BY seq LIMIT :n`, { n: limit || 400 });
        return rows.map((r) => {
            const key = syncKeyOf(r.tbl);
            const data = key ? one(`SELECT * FROM ${r.tbl} WHERE ${key} = :id`, { id: r.row_id }) : null;
            const fields = all('SELECT col, was, at FROM sync_edits WHERE tbl = :t AND row_id = :id AND sent = 0', { t: r.tbl, id: r.row_id });
            const whole = !fields.length || fields.some((f) => f.col === '*');
            return {
                tbl: r.tbl, id: r.row_id, seq: r.seq, data,
                at: fields.reduce((n, f) => Math.max(n, Number(f.at)), 0) || Date.now(),
                edits: whole ? null : Object.fromEntries(fields.map((f) => [f.col, { was: f.was, at: Number(f.at) }])),
            };
        });
    }

    const sameValue = (a, b) => {
        const x = a === undefined ? null : a;
        const y = b === undefined ? null : b;
        if (x instanceof Uint8Array && y instanceof Uint8Array) return x.length === y.length && x.every((v, i) => v === y[i]);
        return x === y;
    };

    /**
     * 1.53: this computer's edited row put together with the shared one, field by field. A field only one side changed
     * keeps that change; a field both changed keeps the later edit.
     *   mine   = an item of syncTake with edits
     *   theirs = { data, times: { field: ms, '*': ms }|null, at: ms }; the row as it is shared now
     *   shift  = how far the server's clock is ahead of this computer's
     * → { data, times, won: [field], lost: [{ cols, kept, replaced, mine }] }
     */
    function syncMerge(mine, theirs, shift) {
        const key = syncKeyOf(mine.tbl);
        const data = {};
        const times = Object.assign({}, theirs.times || { '*': theirs.at });
        const lost = [];
        const won = [];
        const groups = SYNC_GROUPS[mine.tbl] || [];
        const done = new Set([key]);
        for (const col of Object.keys(mine.data)) {
            if (done.has(col)) continue;
            const cols = groups.find((g) => g.includes(col)) || [col];
            cols.forEach((c) => done.add(c));
            const has = (c) => Object.prototype.hasOwnProperty.call(theirs.data, c);
            if (cols.every((c) => isStamp(mine.tbl, c))) {
                const a = mine.data[col];
                const b = theirs.data[col];
                data[col] = col === 'created_by' ? (has(col) ? b : a) : (String(b || '') > String(a || '') ? b : a);
                continue;
            }
            const edited = cols.filter((c) => mine.edits[c]);
            const take = (from) => cols.forEach((c) => { data[c] = from === theirs.data && !has(c) ? mine.data[c] : from[c]; });
            if (!edited.length) {
                take(theirs.data);
                continue;
            }
            const at = Math.max(...edited.map((c) => mine.edits[c].at)) + shift;
            /* A photo is compared by time only: the old one is not kept twice. */
            const changed = cols.filter((c) => has(c) && (mine.tbl === 'member_photos' || !sameValue(theirs.data[c], mine.edits[c] ? mine.edits[c].was : mine.data[c])));
            const theirAt = Math.max(0, ...changed.map((c) => times[c] || times['*'] || theirs.at));
            const wins = !changed.length || at >= theirAt;
            const differs = cols.some((c) => has(c) && !sameValue(theirs.data[c], mine.data[c]));
            if (wins) cols.forEach((c) => { times[c] = Math.round(at); won.push(c); });
            if (changed.length && differs && mine.tbl !== 'member_photos') {
                const [kept, other] = wins ? [mine.data, theirs.data] : [theirs.data, mine.data];
                lost.push({ cols, kept: cols.map((c) => kept[c]), replaced: cols.map((c) => other[c]), mine: wins });
            }
            take(wins ? mine.data : theirs.data);
        }
        data[key] = mine.id;
        return { data, times, won, lost };
    }

    /**
     * 1.53: what syncMerge made is the shared row now: [{ tbl, id, seq, at, data|null, changed, won }]. Puts it here too and
     * marks it as sent. A row that was changed again meanwhile stays waiting; the next round compares with what is shared now.
     * → how many are settled
     */
    function syncSettle(list) {
        let settled = 0;
        transaction(() => {
            setApplying(true);
            try {
                for (const r of list) {
                    if (Number(value('SELECT seq FROM sync_outbox WHERE tbl = :t AND row_id = :id', { t: r.tbl, id: r.id })) !== Number(r.seq)) {
                        for (const c of (r.data && r.won) || []) db.run('UPDATE sync_edits SET was = ? WHERE tbl = ? AND row_id = ? AND col = ? AND sent = 0', [r.data[c], r.tbl, r.id, c]);
                        continue;
                    }
                    db.exec('SAVEPOINT sync_row');
                    try {
                        if (r.changed) applyRow({ tbl: r.tbl, id: r.id, data: r.data, at: Date.now() });
                        markSent(r);
                        db.exec('RELEASE sync_row');
                        settled += 1;
                    } catch (error) {
                        /* Its service or post is not here yet: it stays waiting, and comes right with the next round. */
                        db.exec('ROLLBACK TO sync_row');
                        db.exec('RELEASE sync_row');
                        console.warn('sync: not settled', r.tbl, r.id, error && error.message);
                    }
                }
            } finally {
                setApplying(false);
            }
        });
        pendingChanges = true;
        return settled;
    }

    function markSent(r) {
        db.run('UPDATE sync_outbox SET sent = seq WHERE tbl = ? AND row_id = ? AND seq = ?', [r.tbl, r.id, r.seq]);
        if (db.getRowsModified()) db.run('UPDATE sync_edits SET sent = 1 WHERE tbl = ? AND row_id = ?', [r.tbl, r.id]);
    }

    /** 1.53: what the row is called on the screen: "Thursday Fellowship, 2026-12-31", "Reyes, Ana". */
    function syncTitle(table, row) {
        if (!row) return '';
        const event = (id) => { const e = id && one('SELECT event_type, event_date FROM events WHERE id = :id', { id }); return e ? `${e.event_type}, ${e.event_date}` : ''; };
        const member = (id) => (id && value('SELECT full_name FROM members WHERE id = :id', { id })) || '';
        const role = (id) => (id && value('SELECT role_name FROM roles WHERE id = :id', { id })) || '';
        const parts = {
            events: () => [`${row.event_type}, ${row.event_date}`],
            members: () => [row.full_name],
            member_photos: () => [member(row.member_id)],
            roles: () => [row.role_name],
            event_roles: () => [role(row.role_id), event(row.event_id)],
        }[table];
        return (parts ? parts() : [member(row.member_id), event(row.event_id)]).filter(Boolean).join(' · ');
    }

    /** Keeps notes about replaced edits: [{ id, at, ...}]. The same note twice is kept once. */
    function syncNote(list) {
        for (const n of list) {
            if (!n || !n.id || !(n.at > Date.now() - SYNC_NOTE_DAYS * 86400000)) continue;
            db.run('INSERT OR IGNORE INTO sync_notes (id, at, body) VALUES (?, ?, ?)', [n.id, n.at, JSON.stringify(n)]);
            pendingChanges = true;
        }
    }
    const syncNotes = () => all('SELECT body FROM sync_notes ORDER BY at DESC LIMIT 100').map((r) => JSON.parse(r.body));

    /** Marks rows as sent, unless they changed again meanwhile. */
    function syncDone(list) {
        transaction(() => {
            for (const r of list) {
                markSent(r);
            }
        });
        pendingChanges = true;
    }

    const syncPendingCount = () => Number(value('SELECT COUNT(*) FROM sync_outbox WHERE seq > sent')) || 0;

    const syncIsPending = (table, id) => !!value('SELECT 1 FROM sync_outbox WHERE tbl = :table AND row_id = :id AND seq > sent', { table, id });
    const syncRow = (table, id) => (SYNC_TABLES[table] ? one(`SELECT * FROM ${table} WHERE ${syncKeyOf(table)} = :id`, { id }) : null);

    /**
     * Queues rows to be sent; with no list, every row of every synced table.
     * was (1.53, undo) = Map 'table:id' → the row before the undo: only the fields that went back are meant.
     */
    function syncEnqueue(keys, was) {
        transaction(() => {
            const bump = () => {
                db.run('UPDATE sync_flags SET seq = seq + 1 WHERE k = 1');
                return syncCounter();
            };
            const whole = 'ON CONFLICT (tbl, row_id, col) DO UPDATE SET at = excluded.at, sent = 0';
            const put = (tbl, id, seq) => {
                db.run(`INSERT INTO sync_outbox (tbl, row_id, seq, sent) VALUES (?, ?, ?, 0)
                    ON CONFLICT (tbl, row_id) DO UPDATE SET seq = excluded.seq`, [tbl, id, seq]);
                const old = was && was.get(tbl + ':' + id);
                const now = old && syncRow(tbl, id);
                if (now) {
                    for (const c of Object.keys(now).filter((x) => !isStamp(tbl, x) && !sameValue(now[x], old[x]))) {
                        db.run(`INSERT INTO sync_edits (tbl, row_id, col, was, at) VALUES (?, ?, ?, ?, ?)
                            ON CONFLICT (tbl, row_id, col) DO UPDATE SET was = CASE WHEN sent = 1 THEN excluded.was ELSE was END, at = excluded.at, sent = 0`, [tbl, id, c, old[c], Date.now()]);
                    }
                    return;
                }
                db.run(`INSERT INTO sync_edits (tbl, row_id, col, at) VALUES (?, ?, '*', ?) ${whole}`, [tbl, id, Date.now()]);
            };
            if (keys) {
                for (const k of keys) if (SYNC_TABLES[k.tbl]) put(k.tbl, k.id, bump());
            } else {
                const seq = bump();
                for (const [table, key] of Object.entries(SYNC_TABLES)) {
                    db.run(`INSERT INTO sync_outbox (tbl, row_id, seq, sent) SELECT '${table}', ${key}, ${seq}, 0 FROM ${table} WHERE true
                        ON CONFLICT (tbl, row_id) DO UPDATE SET seq = excluded.seq`);
                    db.run(`INSERT INTO sync_edits (tbl, row_id, col, at) SELECT '${table}', ${key}, '*', ${Date.now()} FROM ${table} WHERE true ${whole}`);
                }
            }
        });
        pendingChanges = true;
    }

    function setApplying(on) {
        db.run('UPDATE sync_flags SET applying = ? WHERE k = 1', [on ? 1 : 0]);
    }

    const tableColumns = {};
    function columnsCached(table) {
        if (!tableColumns[table]) tableColumns[table] = columnsOf(db, table);
        return tableColumns[table];
    }

    /* 1.53: two leaders made the same thing with different values: told to them after syncApply(). */
    let clashes = [];

    /** Runs work as this computer's own change, in the middle of applying the others': it is sent to them. */
    function asOwnChange(work) {
        setApplying(false);
        try { work(); } finally { setApplying(true); }
    }

    /**
     * Settles a clash with a local row on another UNIQUE key. Returns false to skip the incoming row, or a function
     * to run once the incoming row is in (1.53). at = when the incoming row was last edited.
     */
    function resolveUnique(table, key, incoming, at) {
        const after = [];
        const active = table === 'assignments' ? " AND status IN ('Assigned', 'Served')" : '';
        if (active && !['Assigned', 'Served'].includes(incoming.status)) return true;
        for (const cols of SYNC_UNIQUE[table] || []) {
            if (cols.some((c) => incoming[c] === null || incoming[c] === undefined)) continue;
            const where = cols.map((c, i) => `${c} = :u${i}`).join(' AND ');
            const params = { me: incoming[key] };
            cols.forEach((c, i) => { params['u' + i] = incoming[c]; });
            const local = one(`SELECT ${key} AS k FROM ${table} WHERE ${where} AND ${key} <> :me${active}`, params);
            if (!local) continue;
            const incomingWins = Number(incoming[key]) < Number(local.k);
            if (table === 'members') {
                /* Never delete a member over a code: the higher id gives up its code. */
                if (incomingWins) db.run('UPDATE members SET member_code = NULL WHERE id = ?', [local.k]);
                else incoming.member_code = null;
                continue;
            }
            if (!incomingWins) return false;
            /*
             * The local twin goes, and the others are told. 1.53: what hangs off it moves to the row that stays, and
             * when the twin was edited here later than that row, its values are the ones kept.
             */
            const twin = one(`SELECT * FROM ${table} WHERE ${key} = :id`, { id: local.k });
            const twinAt = Number(value('SELECT MAX(at) FROM sync_edits WHERE tbl = :t AND row_id = :id', { t: table, id: local.k })) || 0;
            const unique = SYNC_UNIQUE[table][0];
            /* Out of the way of the UNIQUE key until its children have moved. */
            const aside = { events: "event_date = 'moving-' || id", roles: "role_name = 'moving-' || id", event_roles: 'event_id = -id' }[table];
            const children = (SYNC_CHILDREN[table] || []).map(([t, c]) => [t, c, all(`SELECT ${SYNC_TABLES[t]} AS id FROM ${t} WHERE ${c} = :id`, { id: local.k }).map((r) => r.id)]).filter((x) => x[2].length);
            if (children.length && aside) {
                db.exec('PRAGMA defer_foreign_keys = ON');
                db.run(`UPDATE ${table} SET ${aside} WHERE ${key} = ?`, [local.k]);
            }
            const drop = () => {
                asOwnChange(() => db.run(`DELETE FROM ${table} WHERE ${key} = ?`, [local.k]));
            };
            if (!children.length) drop();
            after.push(() => {
                if (children.length) {
                    asOwnChange(() => {
                        for (const [t, c, ids] of children) for (const id of ids) db.run(`UPDATE OR IGNORE ${t} SET ${c} = ? WHERE ${SYNC_TABLES[t]} = ?`, [incoming[key], id]);
                    });
                    drop();
                }
                const cols = Object.keys(twin).filter((c) => c !== key && !unique.includes(c) && !isStamp(table, c) && !sameValue(twin[c], incoming[c]));
                if (!cols.length) return;
                const later = twinAt > at;
                const [kept, other] = later ? [twin, incoming] : [incoming, twin];
                clashes.push({ tbl: table, id: incoming[key], data: Object.assign({}, incoming), cols, kept: cols.map((c) => kept[c]), replaced: cols.map((c) => other[c]), mine: later });
                if (!later) return;
                asOwnChange(() => db.run(`UPDATE ${table} SET ${cols.map((c) => c + ' = ?').join(', ')} WHERE ${key} = ?`, cols.map((c) => twin[c]).concat(incoming[key])));
                db.run('UPDATE sync_edits SET at = ? WHERE tbl = ? AND row_id = ? AND sent = 0', [twinAt, table, incoming[key]]);
            });
        }
        return after.length ? () => after.forEach((f) => f()) : true;
    }

    function applyRow(change) {
        const table = change.tbl;
        const key = syncKeyOf(table);
        if (!change.data) {
            db.run(`DELETE FROM ${table} WHERE ${key} = ?`, [change.id]);
            return;
        }
        const columns = columnsCached(table);
        const incoming = {};
        for (const c of columns) {
            if (Object.prototype.hasOwnProperty.call(change.data, c)) incoming[c] = change.data[c];
        }
        incoming[key] = change.id;
        if (table === 'events' && incoming.created_by !== null && incoming.created_by !== undefined) {
            /* Leaders' log-ins stay on each phone. */
            if (!value('SELECT 1 FROM users WHERE id = :id', { id: incoming.created_by })) incoming.created_by = null;
        }
        const then = resolveUnique(table, key, incoming, Number(change.at) || 0);
        if (!then) throw Object.assign(new Error('duplicate'), { skip: true });
        const cols = Object.keys(incoming);
        const params = {};
        cols.forEach((c, i) => { params['v' + i] = incoming[c]; });
        const updates = cols.filter((c) => c !== key).map((c) => `${c} = excluded.${c}`).join(', ');
        db.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => ':v' + i).join(', ')})
                ON CONFLICT (${key}) DO ${updates ? 'UPDATE SET ' + updates : 'NOTHING'}`, normalizeParams(params));
        if (typeof then === 'function') then();
    }

    /**
     * Applies rows from the other leader: [{ tbl, id, data|null }]. Rows this
     * phone changed and has not sent yet are skipped: the next sending puts both together (syncMerge).
     * → { applied, skipped, lost }; lost (1.53) = [{ tbl, id, data, cols, kept, replaced, mine }]
     */
    function syncApply(changes) {
        const out = { applied: 0, skipped: 0, lost: [] };
        clashes = [];
        if (!changes || !changes.length) return out;
        const pending = new Set(all('SELECT tbl, row_id FROM sync_outbox WHERE seq > sent').map((r) => r.tbl + ':' + r.row_id));
        const rank = (t) => SYNC_ORDER.indexOf(t);
        const upserts = changes.filter((c) => c.data && SYNC_TABLES[c.tbl])
            .sort((a, b) => rank(a.tbl) - rank(b.tbl) || Number(a.id) - Number(b.id));
        const deletes = changes.filter((c) => !c.data && SYNC_TABLES[c.tbl])
            .sort((a, b) => rank(b.tbl) - rank(a.tbl) || Number(b.id) - Number(a.id));
        transaction(() => {
            setApplying(true);
            try {
                const put = (change, last) => {
                    if (pending.has(change.tbl + ':' + change.id)) {
                        out.skipped += 1;
                        return true;
                    }
                    const told = clashes.length;
                    db.exec('SAVEPOINT sync_row');
                    try {
                        applyRow(change);
                        /* Known row, nothing to send (a restored backup can then delete it everywhere). */
                        db.run(`INSERT INTO sync_outbox (tbl, row_id, seq, sent) VALUES (?, ?, 0, 0)
                            ON CONFLICT (tbl, row_id) DO NOTHING`, [change.tbl, change.id]);
                        db.exec('RELEASE sync_row');
                        out.applied += 1;
                        return true;
                    } catch (error) {
                        db.exec('ROLLBACK TO sync_row');
                        db.exec('RELEASE sync_row');
                        clashes.length = told;
                        if (!last) return false;
                        if (!error.skip) console.warn('sync: skipped', change.tbl, change.id, error && error.message);
                        out.skipped += 1;
                        return true;
                    }
                };
                /* 1.53: deletions first, so that a post given up and given again is not taken for a double. One that
                   something still hangs on to is tried again after the changed rows. */
                const again = deletes.filter((c) => !put(c, false));
                for (const change of upserts.concat(again)) put(change, true);
            } finally {
                setApplying(false);
            }
        });
        if (out.applied) pendingChanges = true;
        out.lost = clashes;
        clashes = [];
        return out;
    }

    /** Empties the synced tables (a second leader's phone, before it takes the shared schedule). */
    function syncClearLocal() {
        transaction(() => {
            setApplying(true);
            try {
                for (const table of SYNC_ORDER.slice().reverse()) db.run(`DELETE FROM ${table}`);
                db.run('DELETE FROM sync_outbox');
                db.run('DELETE FROM sync_edits');
            } finally {
                setApplying(false);
            }
        });
        pendingChanges = true;
    }

    /*
     * 1.46: does this computer have anything of its own? A new phone starts with the starting data; as long as
     * nothing in it was changed, the shared schedule may replace it without asking. The mark is only set on
     * the first start, so a phone that was in use before 1.46 is never taken for a new one.
     */
    const STARTING_KEY = 'ushering-starting-copy';
    function contentMark() {
        let h = 5381;
        for (const table of SYNC_ORDER) {
            const text = table + JSON.stringify(all(`SELECT * FROM ${table} ORDER BY rowid`), (k, v) => (v instanceof Uint8Array ? v.length : v));
            for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) | 0;
        }
        return String(h);
    }
    function markStartingCopy() {
        try { window.localStorage.setItem(STARTING_KEY, contentMark()); } catch (_) { /* then it is asked, as before */ }
    }
    function clearStartingMark() {
        try { window.localStorage.removeItem(STARTING_KEY); } catch (_) { /* ignore */ }
    }
    /** True without any member or service. */
    const isEmptyCopy = () => !Number(value('SELECT (SELECT COUNT(*) FROM members) + (SELECT COUNT(*) FROM events)'));
    /** True when nothing here is the user's own: no data at all, or the untouched starting data. */
    function isStartingCopy() {
        if (isEmptyCopy()) return true;
        let mark = null;
        try { mark = window.localStorage.getItem(STARTING_KEY); } catch (_) { /* ignore */ }
        if (!mark) return false;
        if (mark === contentMark()) return true;
        clearStartingMark(); /* changed once: it stays the user's own */
        return false;
    }

    /** sync_outbox before a whole-database swap: [{ tbl, row_id, seq }]. */
    function outboxBeforeSwap() {
        try {
            return db ? all('SELECT tbl, row_id AS id, seq FROM sync_outbox') : [];
        } catch (_) {
            return [];
        }
    }

    /* ------------------------------------------------- MySQL dump importer */

    /**
     * Reads the INSERT statements of a phpMyAdmin / mysqldump export.
     * Returns { table: { columns: [...], rows: [[...], ...] } } for known tables.
     */
    function parseMysqlDump(text) {
        const result = {};
        const insertPattern = /INSERT\s+(?:IGNORE\s+)?INTO\s+`?(\w+)`?\s*(?:\(([^)]*)\))?\s*VALUES\s*/gi;
        let match;

        while ((match = insertPattern.exec(text)) !== null) {
            const table = match[1].toLowerCase();
            const columns = match[2]
                ? match[2].split(',').map((c) => c.trim().replace(/`/g, ''))
                : (TABLE_COLUMNS[table] || []);
            let i = insertPattern.lastIndex;
            const rows = [];

            const skipSpace = () => { while (i < text.length && /\s/.test(text[i])) i++; };

            const readValue = () => {
                skipSpace();
                if (text[i] === "'" || text[i] === '"') {
                    const quote = text[i++];
                    let out = '';
                    while (i < text.length) {
                        const ch = text[i];
                        if (ch === '\\') {
                            const next = text[i + 1];
                            const map = { 0: '\0', n: '\n', r: '\r', t: '\t', b: '\b', Z: '\x1a' };
                            out += Object.prototype.hasOwnProperty.call(map, next) ? map[next] : next;
                            i += 2;
                        } else if (ch === quote && text[i + 1] === quote) {
                            out += quote;
                            i += 2;
                        } else if (ch === quote) {
                            i++;
                            return out;
                        } else {
                            out += ch;
                            i++;
                        }
                    }
                    throw new Error('Unterminated string in the SQL file.');
                }
                const start = i;
                while (i < text.length && !/[,)\s]/.test(text[i])) i++;
                const token = text.slice(start, i);
                if (/^NULL$/i.test(token)) return null;
                if (/^-?\d+(\.\d+)?$/.test(token)) return Number(token);
                if (/^(TRUE|FALSE)$/i.test(token)) return /^TRUE$/i.test(token) ? 1 : 0;
                throw new Error(`Unexpected value "${token}" in the SQL file.`);
            };

            for (;;) {
                skipSpace();
                if (text[i] !== '(') throw new Error(`Could not read the data for table ${table}.`);
                i++;
                const row = [];
                for (;;) {
                    row.push(readValue());
                    skipSpace();
                    if (text[i] === ',') { i++; continue; }
                    if (text[i] === ')') { i++; break; }
                    throw new Error(`Could not read a row of table ${table}.`);
                }
                rows.push(row);
                skipSpace();
                if (text[i] === ',') { i++; continue; }
                if (text[i] === ';') { i++; break; }
                throw new Error(`Could not find the end of the data for table ${table}.`);
            }
            insertPattern.lastIndex = i;

            if (!TABLE_COLUMNS[table]) continue;
            if (!result[table]) result[table] = { columns, rows: [] };
            if (result[table].columns.join() !== columns.join()) {
                throw new Error(`Table ${table} uses different column lists in the same file.`);
            }
            result[table].rows.push(...rows);
        }
        return result;
    }

    /**
     * Replaces all ministry data with the contents of a MySQL dump. Login users
     * are kept when the dump has none. The PHP system has no phone numbers or
     * photos, so a user's phone number is carried over by username, a member's
     * phone number by member code, and a photo stays with its member when the
     * same member (id and code) is imported again.
     * Runs in one transaction: on any error nothing changes.
     */
    function importMysqlDump(text) {
        const parsed = parseMysqlDump(text);
        const found = Object.keys(parsed);
        if (!found.length) {
            throw new Error('No ushering ministry data was found in that file. Export the database from phpMyAdmin as SQL and try again.');
        }
        for (const [table, data] of Object.entries(parsed)) {
            const unknown = data.columns.filter((c) => !TABLE_COLUMNS[table].includes(c));
            if (unknown.length) throw new Error(`Table ${table} has unexpected columns: ${unknown.join(', ')}.`);
        }

        const phones = parsed.users ? all("SELECT username, phone FROM users WHERE phone IS NOT NULL AND phone <> ''") : [];
        const memberPhones = all("SELECT member_code, phone FROM members WHERE phone IS NOT NULL AND phone <> '' AND member_code IS NOT NULL AND member_code <> ''");
        const photos = all('SELECT p.member_id, m.member_code FROM member_photos p INNER JOIN members m ON m.id = p.member_id');

        db.exec('PRAGMA foreign_keys = OFF;');
        try {
            transaction(() => {
                db.run('DELETE FROM account_resets');
                for (const table of [...DATA_TABLES].reverse()) {
                    if (table === 'users' && !parsed.users) continue;
                    db.run(`DELETE FROM ${table}`);
                }
                db.run(`DELETE FROM sqlite_sequence WHERE name IN (${DATA_TABLES.filter((t) => t !== 'users' || parsed.users).map((t) => `'${t}'`).join(',')})`);
                for (const table of DATA_TABLES) {
                    const data = parsed[table];
                    if (!data) continue;
                    const placeholders = data.columns.map(() => '?').join(', ');
                    const stmt = db.prepare(`INSERT INTO ${table} (${data.columns.join(', ')}) VALUES (${placeholders})`);
                    try {
                        for (const row of data.rows) stmt.run(row);
                    } finally {
                        stmt.free();
                    }
                }
                for (const { username, phone } of phones) {
                    db.run('UPDATE users SET phone = ? WHERE username = ?', [phone, username]);
                }
                /* member_code is COLLATE NOCASE, so "ush-0001" finds "USH-0001". */
                for (const { member_code: code, phone } of memberPhones) {
                    db.run("UPDATE members SET phone = ? WHERE member_code = ? AND (phone IS NULL OR phone = '')", [phone, code]);
                }
                for (const { member_id: memberId, member_code: code } of photos) {
                    const member = one('SELECT member_code FROM members WHERE id = :id', { id: memberId });
                    if (!member || String(member.member_code || '').toUpperCase() !== String(code || '').toUpperCase()) {
                        db.run('DELETE FROM member_photos WHERE member_id = ?', [memberId]);
                    }
                }
                db.run('DELETE FROM member_photos WHERE member_id NOT IN (SELECT id FROM members)');
                const problems = all('PRAGMA foreign_key_check');
                if (problems.length) {
                    throw new Error(`The file has ${problems.length} record(s) that point to missing data (first problem in table ${problems[0].table}).`);
                }
            });
        } finally {
            db.exec('PRAGMA foreign_keys = ON;');
        }

        const counts = {};
        for (const table of DATA_TABLES) counts[table] = parsed[table] ? parsed[table].rows.length : 0;
        return counts;
    }

    /* ------------------------------------------------------- backup/restore */

    /** The whole database as a file (a backup). */
    function exportBytes() {
        return exportDb();
    }

    /**
     * Opens bytes as a database and checks that it is an Ushering Ministry
     * data file: readable, with every data table, and passing SQLite's
     * integrity check (the quicker check at start-up). Returns the open
     * handle or throws.
     */
    function openChecked(bytes, quick) {
        const data = toBytes(bytes);
        if (!data || !data.length) throw new Error('the file is empty');
        if (!looksLikeSqlite(data)) throw new Error('the file is not a database');
        let handle = null;
        try {
            handle = new SQL.Database(data);
            const tables = handle.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0];
            const names = tables ? tables.values.map((r) => r[0]) : [];
            const missing = DATA_TABLES.filter((t) => !names.includes(t));
            if (missing.length) throw new Error(`missing tables: ${missing.join(', ')}`);
            const check = handle.exec(quick ? 'PRAGMA quick_check' : 'PRAGMA integrity_check')[0];
            if (!check || check.values[0][0] !== 'ok') throw new Error('integrity check failed');
            return handle;
        } catch (error) {
            if (handle) handle.close();
            throw error;
        }
    }

    /** Makes `handle` the open database (schema brought up to date, connection set up). */
    function swapIn(handle) {
        createSchema(handle);
        configureConnection(handle);
        if (db && db !== handle) {
            try { db.close(); } catch (_) { /* already closed */ }
        }
        db = handle;
        resetChangeTracking();
    }

    /** Replaces the database with a backup file made by exportBytes(). The caller persists. */
    function restoreBytes(bytes) {
        let candidate;
        try {
            candidate = openChecked(bytes);
        } catch (_) {
            throw new Error(NOT_A_BACKUP);
        }
        const before = outboxBeforeSwap();
        try {
            swapIn(candidate);
        } catch (error) {
            if (db !== candidate) candidate.close();
            throw error;
        }
        /* A restored backup is what the leader wants: send all of it, and delete what it lacks. */
        try {
            syncEnqueue(null);
            syncEnqueue(before);
        } catch (error) {
            console.warn('sync: could not queue the restored data', error);
        }
    }

    /**
     * Like restoreBytes(), for recovering at start-up after the saved file
     * could not be opened (A11): loads the database engine if needed and
     * clears loadFailed so saving works again. The caller persists.
     */
    async function openBytes(bytes) {
        await loadEngine();
        const recovering = loadFailed;
        restoreBytes(bytes);
        if (recovering) {
            loadFailed = false;
            /* The file still on the phone is the unreadable one: don't make it the automatic copy. */
            skipDailyCopy = true;
        }
    }

    /** The whole database, for undo (E2/E6). */
    function snapshot() {
        return exportDb();
    }

    /**
     * Puts back a snapshot() without checking it (whole-database undo). The
     * backup bookkeeping is kept when a backup was made after the snapshot.
     */
    function restoreSnapshot(bytes) {
        const data = toBytes(bytes);
        if (!data || !data.length) throw new Error('There is nothing to undo.');
        let backupAt = null;
        try { backupAt = db ? getMeta('last_backup_at') : null; } catch (_) { /* no meta */ }
        const before = outboxBeforeSwap();
        const handle = new SQL.Database(data);
        const was = new Map();
        try {
            const from = handle.exec('SELECT seq FROM sync_flags WHERE k = 1')[0];
            for (const r of before.filter((x) => from && Number(x.seq) > Number(from.values[0][0]))) was.set(r.tbl + ':' + r.id, syncRow(r.tbl, r.id));
        } catch (error) {
            console.warn('sync: the undone fields are sent as whole rows', error);
        }
        try {
            swapIn(handle);
        } catch (error) {
            if (db !== handle) handle.close();
            throw error;
        }
        /* Rows the undone action touched (noted after the snapshot) go out again with their old values. */
        try {
            const since = syncCounter();
            const touched = before.filter((r) => Number(r.seq) > since);
            if (touched.length) syncEnqueue(touched, was);
        } catch (error) {
            console.warn('sync: could not queue the undone rows', error);
        }
        try {
            const restoredAt = getMeta('last_backup_at');
            if (backupAt && (!restoredAt || backupAt > restoredAt)) {
                setMeta('last_backup_at', backupAt);
                setMeta('changes_since_backup', '1');
            }
        } catch (error) {
            console.error(error);
        }
        resetChangeTracking();
    }

    /**
     * What a backup file holds, without touching the open database (E3):
     * {ok, counts: {members, events, assignments, attendance, availability},
     *  users: [username], lastChange: 'YYYY-MM-DD HH:MM:SS'|null,
     *  lastBackupAt, error}.
     */
    function inspectBackup(bytes) {
        const result = {
            ok: false,
            counts: { members: 0, events: 0, assignments: 0, attendance: 0, availability: 0 },
            users: [],
            lastChange: null,
            lastBackupAt: null,
            error: null,
        };
        if (!SQL) {
            result.error = 'The app is still starting. Try again in a moment.';
            return result;
        }
        let handle = null;
        try {
            handle = openChecked(bytes);
        } catch (_) {
            result.error = NOT_A_BACKUP;
            return result;
        }
        try {
            const count = (table) => Number(handle.exec(`SELECT COUNT(*) FROM ${table}`)[0].values[0][0]) || 0;
            for (const table of Object.keys(result.counts)) result.counts[table] = count(table);
            const users = handle.exec('SELECT username FROM users ORDER BY id')[0];
            result.users = users ? users.values.map((r) => String(r[0])) : [];

            const tables = (handle.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0] || { values: [] }).values.map((r) => r[0]);
            const parts = [];
            for (const table of tables) {
                if (table.startsWith('sqlite_') || table === 'app_meta') continue;
                for (const column of columnsOf(handle, table)) {
                    if (column === 'updated_at' || column === 'recorded_at' || column === 'created_at') {
                        parts.push(`SELECT MAX(${column}) AS v FROM ${table} WHERE ${column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'`);
                    }
                }
            }
            if (tables.includes('app_meta')) {
                parts.push("SELECT value AS v FROM app_meta WHERE key = 'last_change_at'");
                result.lastBackupAt = getMeta('last_backup_at', handle);
            }
            if (parts.length) {
                const newest = handle.exec(`SELECT MAX(v) FROM (${parts.join(' UNION ALL ')})`)[0];
                const stamp = newest ? newest.values[0][0] : null;
                if (stamp) {
                    const text = String(stamp).replace('T', ' ');
                    result.lastChange = text.length >= 19 ? text.slice(0, 19) : (text.slice(0, 10) + ' 00:00:00');
                }
            }
            result.ok = true;
        } catch (error) {
            console.error(error);
            result.error = humanizeError(error);
        } finally {
            handle.close();
        }
        return result;
    }

    /** Records a backup made just now (E1). The caller persists. */
    function markBackup() {
        setMeta('last_backup_at', nowStamp());
        setMeta('changes_since_backup', '0');
        /* Everything so far is in the backup; this bookkeeping is not a change. */
        resetChangeTracking();
    }

    /** {lastBackupAt: 'YYYY-MM-DD HH:MM:SS'|null, daysSince: number|null, changesSince: number} */
    function backupStatus() {
        const lastBackupAt = getMeta('last_backup_at') || null;
        let changesSince = parseInt(getMeta('changes_since_backup'), 10) || 0;
        if (hasPendingChanges()) changesSince += 1;
        let daysSince = null;
        const ms = stampToMs(lastBackupAt);
        if (ms !== null) {
            const then = new Date(ms);
            const now = new Date();
            const dayThen = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
            const dayNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
            daysSince = Math.max(0, Math.round((dayNow - dayThen) / 86400000));
        }
        return { lastBackupAt, daysSince, changesSince };
    }

    /* ------------------------------------------------------- plain errors */

    const UNIQUE_MESSAGES = {
        'members.member_code': 'Another member already uses that member code.',
        'users.username': 'Another account already uses that username.',
        'roles.role_name': 'A post with that name already exists.',
        'events.event_date': 'An event of this type already exists on that date.',
        'events.event_type': 'An event of this type already exists on that date.',
        'event_roles.event_id': 'That post is already part of this event.',
        'event_roles.role_id': 'That post is already part of this event.',
        'attendance.event_id': 'Attendance for this member is already recorded for this event.',
        'attendance.member_id': 'Attendance for this member is already recorded for this event.',
        'availability.event_id': "This member's availability is already recorded for this event.",
        'availability.member_id': "This member's availability is already recorded for this event.",
    };

    /* The error text without a leading "SQLITE_ERROR:" / "SQLite error:" prefix. */
    function errorText(error) {
        let message = '';
        if (typeof error === 'string') message = error;
        else if (error && typeof error.message === 'string') message = error.message;
        else if (error !== null && error !== undefined) message = String(error);
        /* SQLITE_ERROR first: otherwise "Sqlite" would match its start and leave "_ERROR". */
        return message.replace(/^\s*(?:(?:SQLITE_[A-Z_]+|Sqlite3?(?:\s*Error)?)\b\s*[:-]?\s*)+/i, '').trim();
    }

    /* Messages from the database engine or the browser that only make sense to a programmer. */
    const TECHNICAL_SQL = /no such (?:column|table|function|index)|syntax error|near ".*":|unrecognized token|incomplete input|ambiguous column|has no column named|no column named|values for \d+ columns|wrong number of arguments|datatype mismatch|bad parameter|misuse|out of memory|not an error|SQLITE_/i;
    const TECHNICAL_JS = ['TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError', 'EvalError'];

    function isTechnical(error, message) {
        if (error && typeof error === 'object' && TECHNICAL_JS.includes(error.name)) return true;
        return TECHNICAL_SQL.test(message);
    }

    /**
     * The technical text behind an error that humanizeError() put in plain
     * words (for a "Technical details" line), or '' when the message was
     * already meant for people.
     */
    function technicalDetail(error) {
        const message = errorText(error);
        if (!message || !isTechnical(error, message)) return '';
        return message;
    }

    /** Plain words for an SQLite error (E7). */
    function humanizeError(error) {
        const message = errorText(error);
        if (!message) return 'Something unexpected happened.';

        const unique = /UNIQUE constraint failed:\s*([\w.]+(?:\s*,\s*[\w.]+)*)/i.exec(message);
        if (unique) {
            const columns = unique[1].split(',').map((c) => c.trim().toLowerCase());
            for (const column of columns) {
                if (UNIQUE_MESSAGES[column]) return UNIQUE_MESSAGES[column];
            }
            return 'That is already used by another record.';
        }
        if (/FOREIGN KEY constraint failed/i.test(message)) return 'This record is still used elsewhere.';
        if (/(NOT NULL|CHECK) constraint failed/i.test(message)) return 'Some required information is missing or not allowed.';
        if (/database or disk is full|SQLITE_FULL/i.test(message)) return 'There is not enough free storage space to save the data.';
        if (/database disk image is malformed|file is not a database/i.test(message)) return 'The data file is damaged and could not be read.';
        if (/database is locked|SQLITE_BUSY/i.test(message)) return 'The data is busy. Please try again.';
        /* "no such column: m.foo", "TypeError: …": say it in plain words (E7); the detail stays available. */
        if (isTechnical(error, message)) return 'The app ran into an unexpected problem. Please try again.';
        return message;
    }

    /* ---------------------------------------------------------------- init */

    let enginePromise = null;

    /** Loads sql.js once. */
    function loadEngine() {
        if (SQL) return Promise.resolve(SQL);
        if (!enginePromise) {
            enginePromise = window.initSqlJs({ wasmBinary: base64ToBytes(window.SQL_WASM_BASE64) }).then((engine) => {
                SQL = engine;
                return engine;
            }, (error) => {
                enginePromise = null;
                throw error;
            });
        }
        return enginePromise;
    }

    /**
     * Opens the saved database; on the very first run (no file at all) loads
     * the starter data and saves it. Resolves {firstRun}. When a file exists
     * but cannot be opened it throws an Error with code 'load-failed', sets
     * DB.loadFailed and leaves the file untouched (A11).
     */
    async function init() {
        await loadEngine();
        const saved = await readSavedFile();
        let firstRun = false;
        let handle = null;

        if (saved.state === 'missing') {
            handle = new SQL.Database();
            createSchema(handle);
            firstRun = true;
        } else {
            try {
                if (saved.error) throw saved.error;
                handle = openChecked(saved.bytes, true);
                createSchema(handle);
            } catch (cause) {
                if (handle) {
                    try { handle.close(); } catch (_) { /* ignore */ }
                }
                console.error(cause);
                loadFailed = true;
                const detail = cause && cause.message ? String(cause.message) : String(cause || 'unknown error');
                const error = new Error(`The data saved on this computer could not be opened (${detail}).`);
                error.code = 'load-failed';
                error.cause = cause;
                throw error;
            }
        }

        configureConnection(handle);
        if (db && db !== handle) {
            try { db.close(); } catch (_) { /* already closed */ }
        }
        db = handle;
        loadFailed = false;

        if (firstRun) {
            if (typeof window.SEED_SQL === 'string' && window.SEED_SQL.length) {
                importMysqlDump(window.SEED_SQL);
            }
            /* The starter data is not a change of the user's. */
            resetChangeTracking();
            await persist();
            markStartingCopy();
        }
        resetChangeTracking();
        return { firstRun };
    }

    const api = {
        init,
        all,
        one,
        value,
        run,
        transaction,
        persist,
        today,
        nowStamp,
        exportBytes,
        restoreBytes,
        openBytes,
        snapshot,
        restoreSnapshot,
        inspectBackup,
        markBackup,
        backupStatus,
        copyInfo,
        loadCopy,
        saveCopy,
        humanizeError,
        technicalDetail,
        importMysqlDump,
        parseMysqlDump,
        bytesToBase64,
        base64ToBytes,
        hasBridge,
        SCHEMA_VERSION,
        sync: {
            tables: SYNC_TABLES,
            take: syncTake,
            done: syncDone,
            merge: syncMerge,
            settle: syncSettle,
            title: syncTitle,
            note: syncNote,
            notes: syncNotes,
            apply: syncApply,
            enqueue: (keys) => syncEnqueue(keys),
            pendingCount: syncPendingCount,
            isPending: syncIsPending,
            clearLocal: syncClearLocal,
            isEmptyCopy,
            isStartingCopy,
            clearStartingMark,
            newRowId,
        },
    };

    /* Live state: DB.lastSaveError (string|null) and DB.loadFailed (boolean). */
    Object.defineProperty(api, 'lastSaveError', {
        enumerable: true,
        get: () => lastSaveError,
        set: (v) => { lastSaveError = v === null || v === undefined || v === '' ? null : String(v); },
    });
    Object.defineProperty(api, 'loadFailed', {
        enumerable: true,
        get: () => loadFailed,
        set: (v) => { loadFailed = !!v; },
    });

    window.DB = api;
})();
