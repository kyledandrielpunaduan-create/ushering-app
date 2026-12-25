/*
 * Member profile pictures.
 *
 * Photos are shrunk on the phone to a small JPEG and kept in the database
 * (table member_photos), so they are included in backups. A photo can come
 * from the camera or from the gallery; the form keeps the prepared picture in
 * a hidden field until it is saved.
 *
 * Version 1.3: the member profile changes its photo from a sheet (Take photo,
 * Choose from gallery, Remove photo), and a camera photo that arrives after
 * Android restarted the app is offered again ("Photo from the camera is
 * ready", A10).
 *
 * Version 1.10: every new photo opens the crop and zoom editor first
 * (photo-crop.js), which asks "Save this photo?" before it is used.
 */
(function () {
    'use strict';

    const { esc } = window.App;

    const MAX_SIDE = 480;
    const QUALITY = 0.8;
    const MAX_BYTES = 2 * 1024 * 1024;
    const DATA_PREFIX = 'data:image/jpeg;base64,';
    /* The member whose photo is being taken, kept while the camera or gallery is open (A10). */
    const PENDING_KEY = 'ushering-pending-photo-member';

    /* member id -> { stamp, url } so lists don't rebuild every picture on each page. */
    const cache = new Map();

    /** "Juan Santos Perez" → "JP"; "Dela-cruz, Kyle G." → "KP". */
    function initials(name) {
        const text = String(name || '').trim();
        if (!text) return '?';
        let words;
        if (text.includes(',')) {
            const comma = text.indexOf(',');
            words = [text.slice(comma + 1).trim().split(/\s+/)[0], text.slice(0, comma).trim().split(/\s+/)[0]];
        } else {
            /* Middle initials ("A.") don't count. */
            const parts = text.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w) && !/^\p{L}\.$/u.test(w));
            words = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
        }
        return words.filter(Boolean).map((w) => w.charAt(0)).join('').toUpperCase() || '?';
    }

    function storageGet(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }

    function storageSet(key, value) {
        try {
            if (value === null || value === undefined || value === '') localStorage.removeItem(key);
            else localStorage.setItem(key, String(value));
        } catch (_) { /* private mode: nothing to remember */ }
    }

    /** The picture to show: the member's own choice first (1.53, online-profile.js), then the leaders' photo; null = initials. */
    function photoUrl(memberId, stamp) {
        const chosen = App.Profiles ? App.Profiles.chosen(memberId) : null;
        return chosen !== null ? chosen || null : leaderPhotoUrl(memberId, stamp);
    }

    /** Object URL of the photo the leaders set, or null when there is none. */
    function leaderPhotoUrl(memberId, stamp) {
        const updatedAt = stamp !== undefined ? stamp : DB.value('SELECT updated_at FROM member_photos WHERE member_id = :id', { id: memberId });
        const cached = cache.get(memberId);
        if (!updatedAt) {
            if (cached) { URL.revokeObjectURL(cached.url); cache.delete(memberId); }
            return null;
        }
        if (cached && cached.stamp === updatedAt) return cached.url;
        const row = DB.one('SELECT mime_type, data FROM member_photos WHERE member_id = :id', { id: memberId });
        if (!row) return null;
        if (cached) URL.revokeObjectURL(cached.url);
        const url = URL.createObjectURL(new Blob([row.data], { type: row.mime_type }));
        cache.set(memberId, { stamp: updatedAt, url });
        return url;
    }

    /** Photo stamps for many members in one query: Map(member_id -> updated_at). */
    function photoStamps() {
        return new Map(DB.all('SELECT member_id, updated_at FROM member_photos').map((r) => [r.member_id, r.updated_at]));
    }

    /** A round picture of the member, or their initials when there is no photo. */
    function avatar(memberId, name, size, stamps) {
        const stamp = stamps ? (stamps.get(memberId) || null) : undefined;
        const url = photoUrl(memberId, stamp);
        const cls = 'avatar' + (size ? ' avatar-' + size : '');
        const mark = App.Profiles ? App.Profiles.mark(memberId, initials(name)) : '';
        return url
            ? `<img class="${cls}"${mark} src="${url}" alt="">`
            : `<span class="${cls} avatar-initials"${mark} aria-hidden="true">${esc(initials(name))}</span>`;
    }

    /** A picture outline for "Choose from gallery" (the shared set has no picture icon). */
    const GALLERY_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>';

    /** Initials in a circle; a person outline while there is no name yet (Add member). */
    function initialsAvatar(name, size) {
        const letters = initials(name);
        const inner = letters === '?' ? App.icon('user') : esc(letters);
        return `<span class="avatar avatar-${size || 'large'} avatar-initials" aria-hidden="true">${inner}</span>`;
    }

    /**
     * Picture picker for a member form. Fields posted: photo_data (a JPEG data
     * URL of a new picture) and photo_remove ("1" to delete the current one).
     * With autosave, the form is submitted as soon as a picture is ready.
     * options: { pending, removing, autosave, readyMessage }
     */
    function photoField(memberId, name, options) {
        const opts = options || {};
        const chosen = memberId && App.Profiles ? App.Profiles.chosen(memberId) : null;
        if (chosen !== null) return photoSheetHtml(memberId, name);
        const pending = typeof opts.pending === 'string' && opts.pending.startsWith(DATA_PREFIX) ? opts.pending : '';
        const removing = !pending && opts.removing === '1';
        const hasPhoto = !removing && (pending !== '' || !!(memberId && photoUrl(memberId)));
        const autosave = !!opts.autosave;
        let preview;
        if (pending) preview = `<img class="avatar avatar-large" src="${pending}" alt="">`;
        else if (memberId && !removing) preview = avatar(memberId, name, 'large');
        else preview = initialsAvatar(name, 'large');
        let status = autosave ? '' : 'Optional. The photo is saved with the member.';
        if (pending) status = opts.readyMessage || 'New photo ready. It is saved when you save the member.';
        if (removing) status = 'The photo is removed when you save the member.';
        return `
    <div class="photo-field" data-photo-field data-member-id="${esc(memberId || 'new')}" data-member-name="${esc(name || '')}"${autosave ? ' data-photo-autosave' : ''}>
        <div class="photo-preview" data-photo-preview>${preview}</div>
        <div class="photo-controls">
            <div class="photo-buttons">
                <label class="button-secondary photo-button">${App.icon('camera')}<span>Take photo</span><input type="file" accept="image/*" capture="environment" data-photo-input></label>
                <label class="button-secondary photo-button"><span>Choose from gallery</span><input type="file" accept="image/*" data-photo-input></label>
                <button type="button" class="button-ghost button-danger photo-remove" data-photo-remove${hasPhoto ? '' : ' hidden'}>Remove photo</button>
            </div>
            <p class="form-help" data-photo-status role="status">${esc(status)}</p>
        </div>
        <input type="hidden" name="photo_data" value="${esc(pending)}">
        <input type="hidden" name="photo_remove" value="${removing ? '1' : ''}">
    </div>`;
    }

    /**
     * Sheet for the member profile: tap the photo, then Take photo, Choose
     * from gallery or Remove photo. The choice saves at once (members/photo).
     */
    function photoSheetHtml(memberId, name) {
        const chosen = App.Profiles ? App.Profiles.chosen(memberId) : null;
        if (chosen !== null) {
            /* 1.53: the member's own choice; only they can change it. */
            return `<div class="photo-field photo-sheet-field"><div class="photo-preview">${avatar(memberId, name, 'large')}</div>
                <p class="form-help">${esc(chosen ? `${name} chose this picture in their own app. Only they can change it.` : `${name} chose to have no picture. Only they can change that, in their own app.`)}</p></div>`;
        }
        const hasPhoto = !!photoUrl(memberId);
        return `
    <form method="post" data-action="members/photo" class="photo-sheet-form">
        <input type="hidden" name="id" value="${esc(memberId)}">
        <div class="photo-field photo-sheet-field" data-photo-field data-photo-autosave data-member-id="${esc(memberId)}" data-member-name="${esc(name || '')}">
            <div class="photo-preview" data-photo-preview>${avatar(memberId, name, 'large')}</div>
            <p class="form-help photo-sheet-status" data-photo-status role="status"></p>
            <div class="overflow-list photo-sheet-actions">
                <label class="overflow-item photo-sheet-item">${App.icon('camera')}<span class="action-label">Take photo</span><input type="file" accept="image/*" capture="environment" data-photo-input></label>
                <label class="overflow-item photo-sheet-item">${GALLERY_ICON}<span class="action-label">Choose from gallery</span><input type="file" accept="image/*" data-photo-input></label>
                <button type="button" class="overflow-item is-danger photo-sheet-item" data-photo-remove${hasPhoto ? '' : ' hidden'}>${App.icon('trash')}<span class="action-label">Remove photo</span></button>
            </div>
            <input type="hidden" name="photo_data" value="">
            <input type="hidden" name="photo_remove" value="">
        </div>
    </form>`;
    }

    /** Opens the photo sheet for a member (App.openSheet from ui.js). */
    function openPhotoSheet(memberId) {
        const id = App.toInt(String(memberId));
        const member = id ? DB.one('SELECT id, full_name FROM members WHERE id = :id', { id }) : null;
        if (!member || typeof App.openSheet !== 'function') return null;
        return App.openSheet({ title: 'Profile photo', id: 'photo-sheet', className: 'photo-sheet', html: photoSheetHtml(member.id, member.full_name) });
    }

    function loadImage(blob) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(blob);
            const img = new Image();
            img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
            img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a picture this phone can open. Choose a JPEG or PNG photo.')); };
            img.src = url;
        });
    }

    /** Shrinks a picture to at most MAX_SIDE pixels and re-encodes it as JPEG. */
    async function prepare(file) {
        const img = await loadImage(file);
        const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const width = Math.max(1, Math.round(img.naturalWidth * scale));
        const height = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', QUALITY);
    }

    function setBusy(field, busy, message) {
        const form = field.closest('form');
        if (form) form.querySelectorAll('button[type="submit"], input[type="submit"]').forEach((b) => { b.disabled = busy; });
        field.querySelector('[data-photo-status]').textContent = message;
    }

    /* Remember whose photo is being taken, in case Android restarts the app meanwhile (A10). */
    document.addEventListener('click', (event) => {
        const input = event.target instanceof HTMLInputElement && event.target.hasAttribute('data-photo-input') ? event.target : null;
        if (!input) return;
        const field = input.closest('[data-photo-field]');
        storageSet(PENDING_KEY, (field && field.getAttribute('data-member-id')) || 'new');
    });

    document.addEventListener('change', async (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || !input.hasAttribute('data-photo-input')) return;
        const field = input.closest('[data-photo-field]');
        const file = input.files && input.files[0];
        input.value = '';
        /* The picture came back the normal way: nothing to recover later. */
        storageSet(PENDING_KEY, null);
        if (!field || !file) return;

        const autosaveField = field.hasAttribute('data-photo-autosave');
        const statusBefore = field.querySelector('[data-photo-status]').innerHTML;
        setBusy(field, true, 'Preparing photo…');
        try {
            /* 1.10: crop and zoom first, then "Save this photo?" (App.cropPhoto, photo-crop.js). */
            const dataUrl = typeof App.cropPhoto === 'function'
                ? await App.cropPhoto(file, { name: field.getAttribute('data-member-name') || '', ask: autosaveField ? 'save' : 'use' })
                : await prepare(file);
            if (!dataUrl || !field.isConnected) {
                setBusy(field, false, '');
                field.querySelector('[data-photo-status]').innerHTML = statusBefore;
                return;
            }
            field.querySelector('input[name="photo_data"]').value = dataUrl;
            field.querySelector('input[name="photo_remove"]').value = '';
            field.querySelector('[data-photo-preview]').innerHTML = `<img class="avatar avatar-large" src="${dataUrl}" alt="">`;
            field.querySelector('[data-photo-remove]').hidden = false;
            const autosave = field.hasAttribute('data-photo-autosave');
            setBusy(field, false, autosave ? 'Saving photo…' : 'New photo ready. It is saved when you save the member.');
            const form = field.closest('form');
            if (form) {
                /* A changed photo counts as an unsaved change on a guarded form. */
                if (!autosave && form.hasAttribute('data-guard')) form.setAttribute('data-dirty', '');
                if (autosave) form.requestSubmit();
            }
        } catch (error) {
            setBusy(field, false, '');
            field.querySelector('[data-photo-status]').innerHTML = `<span class="photo-error">${esc(error.message)}</span>`;
        }
    });

    document.addEventListener('click', async (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-photo-remove]') : null;
        if (!button) return;
        const field = button.closest('[data-photo-field]');
        if (!field) return;
        const autosave = field.hasAttribute('data-photo-autosave');
        if (autosave) {
            const name = field.getAttribute('data-member-name') || '';
            const ok = await App.confirm({
                title: 'Remove photo?',
                message: name ? `The photo of ${name} is removed. You can undo right after.` : 'The photo is removed. You can undo right after.',
                ok: 'Remove photo',
                danger: true,
            });
            if (!ok || !field.isConnected) return;
        }
        field.querySelector('input[name="photo_data"]').value = '';
        field.querySelector('input[name="photo_remove"]').value = '1';
        const name = field.getAttribute('data-member-name') || '';
        field.querySelector('[data-photo-preview]').innerHTML = initialsAvatar(name, 'large');
        button.hidden = true;
        if (autosave) {
            field.querySelector('[data-photo-status]').textContent = 'Removing photo…';
            field.closest('form').requestSubmit();
        } else {
            field.querySelector('[data-photo-status]').textContent = 'The photo is removed when you save the member.';
            const form = field.closest('form');
            if (form && form.hasAttribute('data-guard')) form.setAttribute('data-dirty', '');
        }
    });

    /* Tapping the profile photo opens the photo sheet. */
    document.addEventListener('click', (event) => {
        const trigger = event.target instanceof Element ? event.target.closest('[data-photo-sheet]') : null;
        if (!trigger) return;
        event.preventDefault();
        openPhotoSheet(trigger.getAttribute('data-photo-sheet'));
    });

    /**
     * Applies the photo fields of a posted member form. Returns 'saved',
     * 'removed' or null when nothing changed. Throws on an unusable picture.
     */
    function savePhotoFromPost(memberId, post) {
        const data = typeof post.photo_data === 'string' ? post.photo_data : '';
        if (data !== '') {
            if (!data.startsWith(DATA_PREFIX)) throw new Error('The photo could not be read. Please choose it again.');
            const bytes = DB.base64ToBytes(data.slice(DATA_PREFIX.length));
            if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.length > MAX_BYTES) {
                throw new Error('The photo could not be read. Please choose it again.');
            }
            DB.run(`
                INSERT INTO member_photos (member_id, mime_type, data, updated_at)
                VALUES (:id, 'image/jpeg', :data, strftime('%Y-%m-%d %H:%M:%f', 'now', 'localtime'))
                ON CONFLICT (member_id) DO UPDATE SET mime_type = excluded.mime_type, data = excluded.data, updated_at = excluded.updated_at
            `, { id: memberId, data: bytes });
            return 'saved';
        }
        if (post.photo_remove === '1') {
            return DB.run('DELETE FROM member_photos WHERE member_id = :id', { id: memberId }).changes ? 'removed' : null;
        }
        return null;
    }

    /* ------------------------------------------- photo after a restart (A10) */

    /* A recovered camera photo, held until it is saved or discarded: { key: member id | 'new', dataUrl }. */
    let held = null;

    /** The held photo (data URL) for a member id or 'new', without taking it. */
    function heldPhoto(key) {
        return held && String(held.key) === String(key) ? held.dataUrl : '';
    }

    /** The held photo for a member id or 'new', taken (it is no longer held). */
    function takeHeldPhoto(key) {
        const dataUrl = heldPhoto(key);
        if (dataUrl) held = null;
        return dataUrl;
    }

    function discardHeldPhoto() {
        held = null;
    }

    function base64ToBlob(base64, mime) {
        return new Blob([DB.base64ToBytes(String(base64))], { type: mime || 'image/jpeg' });
    }

    /**
     * Core calls this after sign-in and on start (and native when a camera or
     * gallery photo arrived after Android restarted the app). When the bridge
     * holds such a photo, the member's photo screen opens with it, ready to
     * save: "Photo from the camera is ready".
     */
    async function checkPendingPhoto() {
        const bridge = window.AndroidBridge;
        if (!bridge || typeof bridge.takePendingPhoto !== 'function') return false;
        let raw = '';
        try { raw = String(bridge.takePendingPhoto() || ''); } catch (error) { console.error(error); return false; }
        if (!raw) return false;
        let photo = null;
        try { photo = JSON.parse(raw); } catch (_) { photo = null; }
        if (!photo || !photo.base64) return false;

        const key = storageGet(PENDING_KEY) || 'new';
        storageSet(PENDING_KEY, null);
        /* 1.53: a member was taking their own picture: "My profile" goes on with it. */
        if (App.Online && App.Online.usherMode()) return key === 'me' && App.Profiles ? App.Profiles.takePending(base64ToBlob(photo.base64, photo.mime)) : false;
        let dataUrl;
        try {
            const blob = base64ToBlob(photo.base64, photo.mime);
            /* Crop and zoom here too; the page that opens next asks before saving. */
            dataUrl = typeof App.cropPhoto === 'function' ? await App.cropPhoto(blob, { ask: 'none' }) : await prepare(blob);
            if (!dataUrl) return false;
        } catch (error) {
            console.error(error);
            if (typeof App.toast === 'function') App.toast('The photo from the camera could not be opened. Please take it again.', { kind: 'error' });
            return false;
        }

        const memberId = key === 'new' ? null : App.toInt(key);
        const member = memberId ? DB.one('SELECT id FROM members WHERE id = :id', { id: memberId }) : null;
        const route = App.currentRoute ? App.currentRoute() : { path: '', query: {} };
        if (!member) {
            held = { key: 'new', dataUrl };
            /* Already on Add member (its typed values came back from the draft): show the photo there. */
            const field = route.path === 'members/create' ? document.querySelector('#app [data-photo-field][data-member-id="new"]') : null;
            if (field) {
                held = null;
                field.querySelector('input[name="photo_data"]').value = dataUrl;
                field.querySelector('input[name="photo_remove"]').value = '';
                field.querySelector('[data-photo-preview]').innerHTML = `<img class="avatar avatar-large" src="${dataUrl}" alt="">`;
                field.querySelector('[data-photo-remove]').hidden = false;
                field.querySelector('[data-photo-status]').textContent = 'Photo from the camera is ready. It is saved when you add the member.';
                const form = field.closest('form');
                if (form && form.hasAttribute('data-guard')) form.setAttribute('data-dirty', '');
                return true;
            }
            App.navigate('members/create');
            return true;
        }
        held = { key: member.id, dataUrl };
        App.navigate('members/photo?id=' + member.id);
        return true;
    }

    /* "Discard" on the recovered-photo screen. */
    document.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-photo-discard]') : null;
        if (!button) return;
        event.preventDefault();
        held = null;
        App.goBack(button.getAttribute('data-href') || 'members/index');
    });

    Object.assign(window.App, {
        avatar,
        photoField,
        photoStamps,
        photoUrl,
        leaderPhotoUrl,
        savePhotoFromPost,
        initials,
        openPhotoSheet,
        checkPendingPhoto,
        heldPhoto,
        takeHeldPhoto,
        discardHeldPhoto,
    });
})();
