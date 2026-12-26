/*
 * One look for every "Are you sure?" (Android 1.57, members' web 1.51, leader web 1.49; the members' web app has the
 * same file as confirm.js, and confirm.css beside it).
 *
 * A <dialog> above everything, also above an open sheet: what is behind it can't be tapped, and Esc, Back, a tap
 * beside it and the first button all mean "no". A question about removing something is red and starts on "no", so a
 * quick Enter never removes anything.
 *
 *   ConfirmBox.ask({ title, message, ok, cancel, danger }) → Promise<boolean>
 *   ConfirmBox.tell({ title, message, ok })                → Promise, one button
 *   ConfirmBox.close()                                     answers "no"; true when a question was open
 *
 * ConfirmBox.works is false in a browser without <dialog>: the caller then uses the browser's own question.
 */
(function () {
    'use strict';

    const works = typeof window.HTMLDialogElement === 'function' && typeof HTMLDialogElement.prototype.showModal === 'function';
    const MARKS = {
        ask: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2.9-1.2 1.7"/><path d="M12 16.6v.1"/>',
        danger: '<path d="M10.3 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9.5v4"/><path d="M12 16.8v.1"/>',
        tell: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.8v.1"/>',
    };

    let open = null; /* { done } */
    let count = 0;

    function show(o, kind) {
        close();
        return new Promise((resolve) => {
            const id = `cf-${++count}`;
            const at = location.href;
            const box = document.createElement('dialog');
            box.className = `cf-dialog${kind === 'danger' ? ' is-danger' : ''}`;
            box.setAttribute('role', 'alertdialog');
            box.setAttribute('aria-labelledby', id + '-title');
            box.innerHTML = `<div class="cf-body">
                <span class="cf-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${MARKS[kind]}</svg></span>
                <h2 class="cf-title" id="${id}-title"></h2><p class="cf-text" id="${id}-text"></p>
                <div class="cf-buttons">${kind === 'tell' ? '' : '<button type="button" class="cf-button cf-no" data-cf="no"></button>'}<button type="button" class="cf-button cf-ok" data-cf="ok"></button></div></div>`;
            /* As text: a name in the question can never become part of the page. */
            box.querySelector('.cf-title').textContent = o.title || o.message;
            const text = box.querySelector('.cf-text');
            if (o.title && o.message) {
                text.textContent = o.message;
                box.setAttribute('aria-describedby', text.id);
            } else {
                text.remove();
            }
            const ok = box.querySelector('.cf-ok');
            const no = box.querySelector('.cf-no');
            ok.textContent = o.ok || 'OK';
            if (no) no.textContent = o.cancel || 'Cancel';

            let answered = false;
            const done = (answer) => {
                if (answered) return;
                answered = true;
                open = null;
                window.removeEventListener('hashchange', moved);
                document.documentElement.classList.remove('cf-open');
                box.close(); /* puts the focus back on the button that asked */
                box.remove();
                resolve(answer);
            };
            /* Another page came under it (Back in a browser, a tapped notification): the question is about the old one. */
            const moved = () => { if (location.href !== at) done(false); };
            window.addEventListener('hashchange', moved);

            /* Nothing done here reaches the page behind: its shortcuts, and what closes a menu on a click beside it. */
            box.addEventListener('click', (event) => {
                event.stopPropagation();
                const button = event.target.closest('[data-cf]');
                if (button) done(button.dataset.cf === 'ok');
                else if (event.target === box) done(false);
            });
            box.addEventListener('keydown', (event) => {
                event.stopPropagation();
                if (event.key !== 'Escape') return;
                event.preventDefault();
                done(false);
            });
            box.addEventListener('cancel', (event) => {
                event.preventDefault();
                done(false);
            });

            document.body.appendChild(box);
            document.documentElement.classList.add('cf-open');
            open = { done };
            box.showModal();
            (kind === 'danger' ? no : ok).focus({ preventScroll: true });
            box.scrollTop = 0; /* a long question starts at its title */
        });
    }

    function close() {
        if (!open) return false;
        open.done(false);
        return true;
    }

    window.ConfirmBox = {
        works,
        ask: (o) => show(o, o.danger ? 'danger' : 'ask'),
        tell: (o) => show(o, 'tell'),
        close,
        isOpen: () => !!open,
    };
}());
