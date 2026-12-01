/*
 * The night behind the site, and what happens in it.
 *
 *   Stars        a field of distant stars behind every page in the dark theme (a still canvas: drawn once, and
 *                again only when the window changes size or the colour changes).
 *   3D masks     mask3d.js (three.js and the Blender models, about 160 KB compressed) is fetched only on a page that
 *                has a mask, and for a mask the app adds later.   window.SentinelLoadMask3D()
 *
 * The threat plates' change of colour is in mask3d.js (their masks are particles). The stars stay still, as they always are, in reduced motion too.
 */
(() => {
  'use strict';

  const root = document.documentElement;
  const script = document.currentScript;
  const here = script ? new URL('.', script.src).href : '/assets/js/';

  /* ------------------------------------------------------- 3D masks, on demand */

  let loading = null;
  function loadMask3D() {
    if (window.SentinelMask3D) { window.SentinelMask3D.scan(); return Promise.resolve(window.SentinelMask3D); }
    if (!loading) {
      loading = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = `${here}mask3d.js`;
        s.onload = () => resolve(window.SentinelMask3D || null);
        s.onerror = () => resolve(null);
        document.head.appendChild(s);
      });
    }
    return loading.then((m) => { if (m) m.scan(); return m; });
  }
  window.SentinelLoadMask3D = loadMask3D;
  const whenReady = (fn) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn) : fn());
  // Only once the page has loaded and the browser is idle: a script added before then holds up the page's own load
  // (and the opening sketch, which waits for it). The pictures stand in until the models are ready.
  const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 200));
  whenReady(() => {
    if (!document.querySelector('[data-mask3d]')) return;
    if (document.readyState === 'complete') idle(loadMask3D);
    else addEventListener('load', () => idle(loadMask3D), { once: true });
  });

  /* ------------------------------------------------------------------- stars */

  const dark = () => root.dataset.theme === 'dark' || (!root.dataset.theme && !matchMedia('(prefers-color-scheme: light)').matches);
  let sky = null;
  let stars = [];

  function makeSky() {
    sky = document.createElement('canvas');
    sky.className = 'cosmos';
    sky.setAttribute('aria-hidden', 'true');
    document.body.prepend(sky);
    addEventListener('resize', () => { seed(); paint(); }, { passive: true });
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', paint);
    // A colour chosen (look.js sets data-accent with its colours) tints the sky: drawn again once, never per frame.
    new MutationObserver(paint).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    seed();
    paint();
  }
  function seed() {
    const W = innerWidth;
    const H = innerHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    sky.width = W * dpr;
    sky.height = H * dpr;
    sky.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    // A seeded scatter, so the sky is the same on every page and every visit.
    let x = 1234567;
    const rand = () => ((x = (x * 16807) % 2147483647) / 2147483647);
    stars = Array.from({ length: Math.round((W * H) / 5200) }, () => {
      const b = rand();
      return { x: rand() * W, y: rand() * H, r: b > 0.985 ? 1.7 : b > 0.9 ? 1.2 : 0.75, a: 0.35 + rand() * 0.6, warm: rand() };
    });
  }
  function paint() {
    if (!sky) return;
    const ctx = sky.getContext('2d');
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    if (!dark()) return;
    // The colour's three star tints (sentinel.css --star-1..3: gold's warm, cream and blue; look.js for the others).
    const cs = getComputedStyle(root);
    const tint = [1, 2, 3].map((n) => cs.getPropertyValue(`--star-${n}`).trim() || ['#ffe2b0', '#f4efe6', '#cfdcff'][n - 1]);
    for (const s of stars) {
      const p = s;
      ctx.globalAlpha = s.a;
      ctx.fillStyle = s.warm > 0.7 ? tint[0] : s.warm > 0.2 ? tint[1] : tint[2];
      ctx.beginPath();
      ctx.arc(p.x, p.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  whenReady(() => { if (document.querySelector('link[href*="lux.css"]') || document.body.classList.contains('app')) makeSky(); });
})();
