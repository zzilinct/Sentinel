/*
 * Scroll motion for the public pages, with GSAP, ScrollTrigger and Lenis (vendor/, loaded deferred before this file).
 *
 *   Lenis       smooths the wheel on a computer (a fine pointer). Touch keeps the phone's own scroll, and reduced
 *               motion keeps the browser's. It ticks only while it glides, then lets GSAP's clock sleep.
 *   The hero    its mask sinks a little as the next chapter slides over it, and that is all the scroll moves here.
 *
 * Decoration only: site.js shows everything this file would, if it never runs.
 */
(() => {
  'use strict';

  const G = window.gsap;
  const ST = window.ScrollTrigger;
  const Site = window.Site;
  if (!G || !ST || !Site) return;
  G.registerPlugin(ST);

  const { $ } = Site;
  const root = document.documentElement;
  const reduced = document.documentElement.dataset.motion === 'off';
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  // Off when the page loaded: nothing here runs until Motion is turned up; then it all starts, as a page would.
  // Turned to Off while the page is open: every tween lands where it ends, the scroll triggers and Lenis are let go,
  // and the page is as Off would have drawn it. Turned up again: the smooth wheel and everything that follows the
  // scroll come back without a reload, and what already played, or was landed by Off, does not play again.
  let built = false;
  let on = false;
  let smooth = () => {};        // Lenis, made again each time Motion comes up
  const followers = [];         // what follows the scroll, set up again likewise
  const follow = (fn) => { followers.push(fn); fn(); };
  const up = () => {
    on = true;
    if (!built) { built = true; start(); return; }
    smooth();
    followers.forEach((fn) => fn());
  };
  const down = () => {
    on = false;
    for (const t of ST.getAll()) { if (t.animation) t.animation.progress(1); t.kill(); }
    for (const tw of G.globalTimeline.getChildren(true, true, true)) tw.progress(1);
    if (window.SentinelScroll && window.SentinelScroll.lenis) { window.SentinelScroll.lenis.stop(); window.SentinelScroll.lenis.destroy(); delete window.SentinelScroll; }
  };
  document.addEventListener('sentinel:motion', () => {
    const off = root.dataset.motion === 'off';
    if (off && on) down();
    else if (!off && !on) up();
  });
  window.SentinelMotion = true;
  if (!reduced) up();

  function start() {

  /* ------------------------------------------------------------- Lenis */

  if (fine && window.Lenis) {
    // Made here, and again when Motion comes back up after Off (which destroys it). The listeners below stay.
    let lenis = null;
    G.ticker.lagSmoothing(0);
    // GSAP's clock drives Lenis only while it glides. Lenis keeps time on its own clock, which skips the rests, so
    // the first frame after one is a frame long, not the whole rest (which would land the glide at once).
    let ticking = false;
    let clock = 0;
    let prev = 0;
    const tick = (time) => {
      const ms = time * 1000;
      clock += prev ? ms - prev : 1000 / 60;
      prev = ms;
      lenis.raf(clock);
      if (!lenis.animate.isRunning) { G.ticker.remove(tick); ticking = false; prev = 0; }
    };
    const wake = () => { if (!ticking && lenis.animate.isRunning) { ticking = true; G.ticker.add(tick); } };
    smooth = () => {
      lenis = new window.Lenis({ lerp: 0.1, smoothWheel: true, syncTouch: false, anchors: false });
      lenis.on('scroll', ST.update);
      // After each Lenis's own wheel listener (added just above), which starts the glide: added again behind a new one.
      removeEventListener('wheel', wake);
      addEventListener('wheel', wake, { passive: true });
      window.SentinelScroll = {
        lenis,
        // Where the page jumps (a tab's chapter, under its wipe), it lands exactly, at once; a smooth one glides there.
        to(top, glide) {
          // From where the page really is: a native scroll earlier in this frame has not reached Lenis yet.
          lenis.reset();
          lenis.scrollTo(top, { immediate: !glide, force: true });
          wake();
        },
        get ticking() { return ticking; }
      };
    };
    smooth();
    // Links to a place on this page glide there too (the tabs and rail have their own wipe, in site.js, and say so
    // by preventing the default first). Keyboard focus follows, as a native jump would move it.
    document.addEventListener('click', (ev) => {
      if (!window.SentinelScroll || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const a = ev.target.closest && ev.target.closest('a[href*="#"]');
      if (!a || (a.target && a.target !== '_self')) return;
      let url;
      try { url = new URL(a.href, location.href); } catch { return; }
      if (!url.hash || !Site.samePage(url)) return;
      const target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
      if (!target) return;
      ev.preventDefault();
      // Its place measured now, honouring its scroll margin as a native jump would.
      const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
      window.SentinelScroll.to(Math.max(0, target.getBoundingClientRect().top + scrollY - margin), true);
      if (history.pushState) history.pushState(null, '', url.hash);
      if (!target.matches('a, button, input, select, textarea, [tabindex]')) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    });
  }

  // Scrubs follow the scroll directly (scrub: true): Lenis already smooths the wheel and a finger's scroll is its
  // own, so nothing ticks after the scroll stops.
  // Layout that moves without a resize (fonts, results, the game) moves the triggers' places with it; small changes
  // move nothing that shows, and a refresh measures the whole page, so only a real change asks for one.
  if ('ResizeObserver' in window) {
    let h = document.body.scrollHeight;
    let t = 0;
    new ResizeObserver(() => {
      const nh = document.body.scrollHeight;
      if (Math.abs(nh - h) < 40) return;
      h = nh;
      clearTimeout(t);
      t = setTimeout(() => ST.refresh(), 500);
    }).observe(document.body);
  }

  /* ---------------------------------------------------------- parallax */

  // The hero holds still (CSS sticky) while the next chapter slides over it, so its stack, which does not, sets the
  // range. The mask sinks as it is covered: slow to leave, quickest half way, slow to settle.
  const hero = $('.hero');
  const mask = $('[data-hero-mask] .m3');
  const stack = hero && hero.closest('[data-stack]');
  if (mask && stack) {
    follow(() => G.fromTo(mask, { y: 0 }, { y: () => innerHeight * (innerWidth > 860 ? 0.12 : 0.03), ease: 'sine.inOut',
      scrollTrigger: { trigger: stack, start: 'top top', end: () => `+=${hero.offsetHeight}`, scrub: true, invalidateOnRefresh: true } }));
  }
  }
})();
