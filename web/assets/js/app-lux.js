/*
 * What the app wears on top of its pages (see app-lux.css): the rule beneath each page's title, the onyx mask on the
 * Overview, and toasts shown as one dark island. It only adds: app.js draws every page exactly as before.
 *
 * Changing page is instant. People do it all day, by mouse and by keyboard, so nothing wipes, slides, counts up or waits
 * to enter, and nothing drifts by itself. What moves answers a press: the island opening, a verdict arriving.
 */
(() => {
  'use strict';

  const view = document.getElementById('view');
  if (!view) return;
  // Off (boot.js data-motion), asked each time: the Motion setting can change while the app is open.
  const reduced = () => document.documentElement.dataset.motion === 'off';
  document.documentElement.classList.add('lux-app');

  /* ------------------------------------------------- page headings */

  const RULE = '<svg class="lux-rule" viewBox="0 0 260 26" aria-hidden="true" focusable="false"><path pathLength="1" d="M130 13H0M130 13h130"/><path class="lux-rule__c" pathLength="1" d="M130 3l10 10-10 10-10-10z"/><path pathLength="1" d="M120 13c-6-9-16-9-20 0 4 9 14 9 20 0M140 13c6-9 16-9 20 0-4 9-14 9-20 0"/></svg>';

  // Before the page is painted: the observer runs as soon as app.js has drawn, so the rule is there from the first frame.
  function dress() {
    const current = document.querySelector('.side__link[aria-current="page"]');
    // A page with no tab of its own (what was shared, on its way to a check) is 'other', not the overview.
    view.dataset.tab = (current && current.dataset.route) || (location.pathname.replace(/\/$/, '') === '/app' ? 'home' : 'other');
    for (const h1 of view.querySelectorAll('.page-title h1:not([data-lux])')) {
      h1.dataset.lux = '1';
      h1.insertAdjacentHTML('afterend', RULE);
    }
    if (view.dataset.tab === 'home') addMask();
  }

  /* --------------------------------------------- the overview's mask */

  // A phone hides the mask (app-lux.css, max-width 720px), so there it is never added: its picture, three.js and the
  // model are about 540 KB the phone would fetch and build for nothing. A window widened past it gains the mask then.
  const narrow = matchMedia('(max-width: 720px)');
  narrow.addEventListener('change', () => { if (!narrow.matches && view.dataset.tab === 'home') addMask(); });

  function addMask() {
    const head = view.querySelector('.page-title');
    if (narrow.matches || !head || head.querySelector('.lux-mask')) return;
    // In 3D when it can be (cosmos.js fetches the models): it turns to watch the pointer as it comes near. The models
    // wait until the browser is idle, as cosmos.js waits for a page's own masks, so the page is drawn first.
    head.insertAdjacentHTML('beforeend', '<div class="lux-mask" aria-hidden="true"><span class="m3" data-mask3d="onyx" data-pose="lay" data-look="380"><img src="/assets/img/masks/onyx.webp" width="788" height="896" alt=""></span></div>');
    // The server's first view holds the mask's room empty (app.html, home-top); the mask takes its place, the same size.
    const room = head.querySelector('.lux-mask-room');
    if (room) room.remove();
    const load = () => window.SentinelLoadMask3D && window.SentinelLoadMask3D();
    if (window.requestIdleCallback) requestIdleCallback(load, { timeout: 1500 }); else setTimeout(load, 200);
  }

  /* ------------------------------------------------------ the island */

  // ui.js still makes its toasts, and their box stays the live region a screen reader hears. On screen they are one
  // dark island at the top: a pill that springs open into a card holding the message, morphs straight into the next
  // message when one follows, and folds back into the pill and leaves when the last is gone.
  const PILL_W = 120;
  const PILL_H = 34;
  let island = null;
  let shown = null;
  let closing = 0;

  function islandFor(host) {
    if (island) return;
    island = document.createElement('div');
    island.className = 'lux-island';
    island.setAttribute('aria-hidden', 'true');
    document.body.appendChild(island);
    host.classList.add('lux-island-host');
    const sync = () => {
      const all = host.querySelectorAll(':scope > .toast');
      const t = all[all.length - 1] || null;
      if (t === shown) return;
      shown = t;
      if (t) islandShow(t); else islandClose();
    };
    new MutationObserver(sync).observe(host, { childList: true });
    sync();
  }

  function size(w, h) { island.style.width = `${w}px`; island.style.height = `${h}px`; }

  function islandShow(t) {
    clearTimeout(closing);
    const kind = (t.className.match(/toast--(\w+)/) || [])[1] || 'info';
    const msg = document.createElement('div');
    msg.className = `lux-island__msg is-${kind}`;
    msg.innerHTML = '<i></i><span></span>';
    msg.lastChild.textContent = t.textContent;
    for (const m of island.querySelectorAll('.lux-island__msg')) { m.classList.add('is-out'); setTimeout(() => m.remove(), 260); }
    island.appendChild(msg);
    // The message is placed on its own, so it is measured at the size it wants, whatever the island is now.
    const w = Math.ceil(msg.offsetWidth);
    const h = Math.ceil(msg.offsetHeight);
    if (!island.classList.contains('is-open')) {
      size(PILL_W, PILL_H);
      island.getBoundingClientRect();
      island.classList.add('is-open');
      // The pill lands first, then opens into the card.
      if (!reduced()) { closing = setTimeout(() => size(w, h), 110); return; }
    }
    size(w, h);
  }

  function islandClose() {
    clearTimeout(closing);
    for (const m of island.querySelectorAll('.lux-island__msg')) { m.classList.add('is-out'); setTimeout(() => m.remove(), 260); }
    if (reduced()) { island.classList.remove('is-open'); return; }
    size(PILL_W, PILL_H);
    closing = setTimeout(() => island.classList.remove('is-open'), 300);
  }

  const hostNow = document.querySelector('body > .toasts');
  if (hostNow) islandFor(hostNow);
  else {
    const watch = new MutationObserver(() => {
      const host = document.querySelector('body > .toasts');
      if (!host) return;
      watch.disconnect();
      islandFor(host);
    });
    watch.observe(document.body, { childList: true });
  }

  // Last, once every constant above exists.
  new MutationObserver(dress).observe(view, { childList: true, subtree: true });
  if (view.querySelector('.view')) dress();
})();
