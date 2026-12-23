/*
 * 1.19: the AI helper's screen, shared by the Android app (assets/js/ask-core.js) and the web app
 * (web/ask.js). Copy the file when it changes.
 *
 * It answers questions about the schedule and the app through the relay (POST /ask, Cloudflare
 * Workers AI). It only answers: it can't change anything. The questions and answers stay on this
 * phone, in memory, until the app is closed.
 *
 * AskCore.create({ T, esc, leader(), lang(), relayUrl(), idToken(), sendLabel() })
 */
(function (root) {
    'use strict';

    const MAX = 400;
    const READY_KEY = 'ushering-ai-ready';
    const HOUR = 3600 * 1000;

    function create(o) {
        const { T, esc } = o;
        const list = []; /* { role: 'user' | 'assistant' | 'error', text } */
        let left = null;
        let waiting = false;

        const chips = () => (o.leader() ? [
            'Who has not answered for the next service?',
            'Which posts are still open?',
            'How do I invite a member?',
        ] : [
            T('When is my next duty?', 'Kailan ang susunod kong duty?'),
            T('Who serves with me?', 'Sino ang mga kasama ko?'),
            T('How do I find a replacement?', 'Paano humanap ng kapalit?'),
        ]);

        function logHtml() {
            const rows = list.map((m) => (m.role === 'error'
                ? `<li class="ask-error" role="alert">${esc(m.text)}</li>`
                : `<li class="chat-msg${m.role === 'user' ? ' is-mine' : ''}"><p class="chat-text">${esc(m.text)}</p></li>`)).join('');
            const empty = `<li class="chat-empty">${T('Ask about your duties, the schedule, or how to use the app.', 'Magtanong tungkol sa duty mo, sa schedule, o kung paano gamitin ang app.')}</li>
                <li class="ask-chips">${chips().map((c) => `<button type="button" class="button-secondary" data-ask-chip>${esc(c)}</button>`).join('')}</li>`;
            return (rows || empty) + (waiting ? `<li class="chat-msg is-pending"><p class="chat-text">${T('Thinking…', 'Nag-iisip…')}</p></li>` : '');
        }
        const leftText = () => (left === null ? '' : T(`${left} question${left === 1 ? '' : 's'} left today.`, `${left} tanong pa ngayong araw.`));

        let owner = '';
        /** who: the signed-in person; someone else on this phone starts with an empty page. */
        function html(who) {
            if (owner !== who) { clear(); owner = who; }
            return `
            <p class="ask-note">${T('This is an AI and it can be wrong. Check important things in the Schedule. It only answers and can’t change anything.', 'AI ito at puwedeng magkamali. I-check sa Schedule ang mahalaga. Sagot lang ang kaya nito, wala itong mababago.')} <span id="ask-left">${leftText()}</span></p>
            <div class="chat-screen ask-screen">
                <ul class="chat-log" id="chat-log" data-ask-log aria-live="polite" aria-label="${T('Questions and answers', 'Mga tanong at sagot')}">${logHtml()}</ul>
                <form class="chat-form" data-ask-form>
                    <label class="sr-only" for="chat-text">${T('Your question', 'Tanong mo')}</label>
                    <textarea id="chat-text" name="text" rows="1" maxlength="${MAX}" placeholder="${T('Type your question', 'I-type ang tanong mo')}" enterkeyhint="send" autocomplete="off"></textarea>
                    <button type="submit" class="button chat-send" aria-label="${T('Ask', 'Itanong')}"${waiting ? ' disabled' : ''}>${o.sendLabel()}</button>
                </form>
            </div>`;
        }

        function draw() {
            const log = document.querySelector('[data-ask-log]');
            if (!log) return;
            log.innerHTML = logHtml();
            /* A long answer is read from its start. */
            const last = log.lastElementChild;
            if (last && last.offsetHeight > log.clientHeight) last.scrollIntoView({ block: 'start' });
            else log.scrollTop = log.scrollHeight;
            const n = document.getElementById('ask-left');
            if (n) n.textContent = leftText();
            const b = document.querySelector('[data-ask-form] .chat-send');
            if (b) b.disabled = waiting;
        }

        function problem(code) {
            if (code === 'my-limit') return T('You used all your questions for today. You can ask again after 8:00 AM.', 'Naubos mo na ang mga tanong mo ngayong araw. Puwede ka ulit magtanong pagkalipas ng 8:00 AM.');
            if (code === 'ai-limit') return T('The free AI is used up for today. It is back at 8:00 AM. The rest of the app still works.', 'Ubos na ang libreng AI ngayong araw. Babalik ito nang 8:00 AM. Gumagana pa rin ang ibang bahagi ng app.');
            if (code === 'too-many') return T('Too many questions at once. Wait a minute and try again.', 'Masyadong sunod-sunod ang tanong. Maghintay ng isang minuto at subukan ulit.');
            if (code === 'ai-off' || code === 'no-relay' || code === 'not-found') return T('The AI helper is not turned on yet.', 'Hindi pa naka-on ang AI helper.');
            if (code === 'ai-busy') return T('The AI is busy. Try again in a moment.', 'Busy ang AI. Subukan ulit maya-maya.');
            if (code === 'not-signed-in' || code === 'sign-in-expired' || code === 'not-allowed') return T('Sign in to the online account first.', 'Kailangan munang naka-join ang phone na ito sa schedule.');
            return T('No answer came. Check the internet and try again.', 'Walang dumating na sagot. Tingnan ang internet at subukan ulit.');
        }

        async function call(question, history) {
            const url = await o.relayUrl();
            if (!url) return { ok: false, error: 'no-relay' };
            const token = await o.idToken();
            if (!token) return { ok: false, error: 'not-signed-in' };
            const stop = new AbortController();
            const timer = setTimeout(() => stop.abort(), 45000);
            try {
                const res = await fetch(url + '/ask', {
                    method: 'POST',
                    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ q: question, history, lang: o.lang() }),
                    signal: stop.signal,
                });
                const body = await res.json().catch(() => ({}));
                return Object.assign({}, body, { ok: res.ok && !!body.answer });
            } finally {
                clearTimeout(timer);
            }
        }

        async function send(text) {
            const question = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX);
            if (!question || waiting) return;
            const history = list.filter((m) => m.role !== 'error').slice(-4).map((m) => ({ role: m.role, text: m.text }));
            list.push({ role: 'user', text: question });
            const box = document.querySelector('[data-ask-form] textarea');
            if (box) { box.value = ''; box.style.height = ''; }
            waiting = true;
            draw();
            let r;
            try { r = await call(question, history); } catch (error) { console.warn('ask', error); r = { ok: false, error: 'offline' }; }
            waiting = false;
            if (r.ok) {
                list.push({ role: 'assistant', text: String(r.answer) });
                if (Number.isFinite(r.left)) left = r.left;
            } else {
                /* The question goes back in the box, so it can be sent again without typing. */
                list.pop();
                list.push({ role: 'error', text: problem(r.error) });
                if (r.error === 'my-limit') left = 0;
                const again = document.querySelector('[data-ask-form] textarea');
                if (again && !again.value) again.value = question;
            }
            draw();
        }

        /**
         * True when the relay has the AI turned on. Asked again after a day (yes) or 10 minutes (no).
         * The home screen waits for this, so after 2 seconds it goes on with what was known before.
         */
        function ready() {
            let saved = null;
            try { saved = JSON.parse(localStorage.getItem(READY_KEY) || 'null'); } catch (_) { /* ask the relay */ }
            if (saved && Date.now() - saved.at < (saved.on ? 24 * HOUR : HOUR / 6)) return Promise.resolve(saved.on);
            const old = !!(saved && saved.on);
            return Promise.race([askRelay(old), new Promise((resolve) => { setTimeout(() => resolve(old), 2000); })]);
        }
        async function askRelay(old) {
            const stop = new AbortController();
            const timer = setTimeout(() => stop.abort(), 10000);
            try {
                const url = await o.relayUrl();
                if (!url) return false;
                const res = await fetch(url + '/health', { signal: stop.signal });
                const body = await res.json();
                const on = !!(body && body.ai);
                try { localStorage.setItem(READY_KEY, JSON.stringify({ on, at: Date.now() })); } catch (_) { /* full */ }
                return on;
            } catch (_) {
                return old; /* offline: as it was */
            } finally {
                clearTimeout(timer);
            }
        }

        function clear() { list.length = 0; left = null; }

        document.addEventListener('click', (event) => {
            const chip = event.target instanceof Element && event.target.closest('[data-ask-chip]');
            if (chip) send(chip.textContent);
        });

        return { html, send, ready, clear, MAX };
    }

    root.AskCore = { create };
}(typeof window !== 'undefined' ? window : globalThis));
