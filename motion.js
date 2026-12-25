/*
 * Motion between pages (Android 1.53, members' web 1.45, leader web 1.43; the members' web app has the same file as motion.js).
 *
 * Only the content of the new page moves: it comes in from the right, from the left on Back, or fades in between the tabs
 * and on a computer. The bars and the menu stay where they are. Nothing waits for it: the page can be used at once, and
 * it starts partly visible, so the background never shows alone. "Reduce motion" on the device: no motion.
 *
 *   PageMotion.play('in' | 'back' | 'fade', el)   a new page is on the screen
 *   PageMotion.keep(el)                           that page was drawn again: a motion that still runs goes on in it
 */
(function () {
    'use strict';

    const SLIDE_MS = 250;
    const FADE_MS = 200;
    const SHIFT = 56; /* px */
    const FROM = 0.2; /* how visible the page is at the start */

    const asks = (query) => !!(window.matchMedia && window.matchMedia(query).matches);
    /* Without it a sliding page could make the screen scroll sideways: such an old browser fades. */
    const canSlide = !!(window.CSS && CSS.supports && CSS.supports('overflow-x', 'clip'));

    let now = null; /* the last motion: { how, el, anim } */
    let browserMoved = false;

    /* Safari's swipe back has already moved the page. */
    window.addEventListener('popstate', (event) => { browserMoved = !!event.hasUAVisualTransition; }, true);

    function start(how, el) {
        const slide = how !== 'fade' && canSlide;
        const first = { opacity: FROM };
        const last = { opacity: 1 };
        if (slide) {
            first.transform = `translateX(${how === 'back' ? -SHIFT : SHIFT}px)`;
            last.transform = 'none';
        }
        return el.animate([first, last], { duration: slide ? SLIDE_MS : FADE_MS, easing: slide ? 'cubic-bezier(.2, 0, 0, 1)' : 'ease-out' });
    }

    function stop() {
        if (now) now.anim.cancel();
        now = null;
    }

    function play(how, el) {
        stop();
        const skip = browserMoved;
        browserMoved = false;
        if (skip || !el || !el.animate || document.hidden || asks('(prefers-reduced-motion: reduce)')) return;
        now = { how, el, anim: start(how, el) };
    }

    function keep(el) {
        if (!now || !el || now.el === el) return;
        const { how, anim } = now;
        if (anim.playState === 'finished' || anim.playState === 'idle') { now = null; return; }
        const at = anim.currentTime || 0;
        anim.cancel();
        now = { how, el, anim: start(how, el) };
        now.anim.currentTime = at;
    }

    window.PageMotion = { play, keep, stop, SLIDE_MS, FADE_MS };
}());
