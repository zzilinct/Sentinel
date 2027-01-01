/* Runs before first paint: opt in to reveal animations only when JS is available. */
document.documentElement.classList.add('js');

/*
 * The look (look.js, which loads after the page), drawn before the first paint from what this device keeps: light or
 * dark, and for an accent other than gold the colours look.js worked out when it was chosen. Nothing to compute here,
 * so it costs nothing on a slow computer; gold and Auto need nothing at all.
 */
(function () {
  try {
    var r = document.documentElement, m = localStorage.getItem('sentinel:theme'), a = localStorage.getItem('sentinel:accent');
    if (m === 'light' || m === 'dark') r.setAttribute('data-theme', m);
    if (!a) return;
    var v = JSON.parse(localStorage.getItem('sentinel:look-vars') || '{}');
    var s = m === 'light' || m === 'dark' ? m : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    if (!/^[a-z]+$/.test(a)) return;
    r.setAttribute('data-accent', a);
    // v is look.js's WEB_V: a set kept by an older Sentinel lacks the newer names, and drawn as it is it paints a page half
    // in the old look. It is left undrawn (gold, never a mixture; the name above is all the scripts need); look-site.js
    // works the new set out once the page is in.
    if (v.accent !== a || v.v !== 3 || !v[s]) return;
    for (var k in v[s]) if (/^--[a-z0-9-]+$/.test(k)) r.style.setProperty(k, v[s][k]);
  } catch (e) { /* storage blocked: gold, as the system has it */ }
})();

/* The confirm-email reminder, put away on this device (app.js, BAR_AWAY): not drawn, not even for a moment. */
(function () { try { if (localStorage.getItem('sentinel:confirm-away')) document.documentElement.dataset.confirm = 'away'; } catch (e) { /* storage blocked: it shows */ } })();

/*
 * The Windows app, signed out: until someone has signed in on this computer (app.js keeps that), the sign-in page opens
 * on "Start scanning", which needs no account (login.html, data-step="start"). ?signin=1 asks for the form, ?start=1
 * for the first step; an address that carries something for the form shows the form.
 */
(function () {
  if (!window.sentinelDesktop || !window.sentinelDesktop.liveStart || location.pathname !== '/login') return;
  var q = new URLSearchParams(location.search), known = false;
  try { known = Boolean(localStorage.getItem('sentinel:signed-in')); } catch (e) { /* storage blocked: the first step */ }
  var form = known || ['signin', 'created', 'plan', 'error', 'mfa', 'email'].some(function (k) { return q.has(k); });
  if (q.has('start') || !form) document.documentElement.dataset.start = '';
})();

/* The hour's word for the Overview's greeting (app.html, home-top), so the server's first view greets correctly before app.js runs. */
(function () { var h = new Date().getHours(); document.documentElement.dataset.part = h < 5 ? 'late' : h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'; })();

/*
 * A first visit's Overview waits on the first-run choices (their script and stylesheet), which app.js asks for once it
 * has run: asked for here, beside app.js, so they are on the way when it wants them. Nothing after the first visit, in
 * the Windows app (it opens Settings' files instead), or on any other page. The key is app.js's FIRST_KEY.
 */
(function () {
  try {
    if (location.pathname.replace(/\/$/, '') !== '/app' || window.sentinelDesktop || localStorage.getItem('sentinel:first-choices')) return;
    [['script', '/assets/js/app/first.js'], ['style', '/assets/css/settings.css']].forEach(function (f) {
      var l = document.createElement('link');
      l.rel = 'preload'; l.as = f[0]; l.href = f[1];
      document.head.appendChild(l);
    });
  } catch (e) { /* storage blocked: app.js asks for them itself */ }
})();

/*
 * The browser's own bar (a phone's address bar, an installed app's title) in the page's ground: the look's Light or
 * Dark and its colour, not only what the system prefers (head.html's two metas, for a page without script). Read
 * once the stylesheets are in, and again only when the look is drawn anew.
 */
(function () {
  var r = document.documentElement, queued = 0;
  if (!window.MutationObserver || !window.requestAnimationFrame) return;
  var paint = function () {
    queued = 0;
    var bg = getComputedStyle(r).getPropertyValue('--bg').trim(), metas = document.querySelectorAll('meta[name="theme-color"]');
    if (bg) for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', bg);
  };
  var soon = function () { if (!queued) queued = requestAnimationFrame(paint); };
  new MutationObserver(soon).observe(r, { attributes: true, attributeFilter: ['style', 'data-theme', 'data-accent'] });
  if (window.matchMedia) { var mq = matchMedia('(prefers-color-scheme: light)'); if (mq.addEventListener) mq.addEventListener('change', soon); }
  soon();
})();

/*
 * The Windows app's title bar (main.js turns Windows' white one off for its window): a strip in the page's own ground
 * with the Sentinel mark and the page's name, which the window is dragged by; Windows' three buttons sit over its right
 * end (sentinel.css .frame). The name follows the page's title; nothing runs otherwise.
 */
(function () {
  var d = window.sentinelDesktop;
  if (!d || !d.framed) return;
  var r = document.documentElement;
  r.classList.add('framed');
  document.addEventListener('DOMContentLoaded', function () {
    var bar = document.createElement('div');
    bar.className = 'frame';
    bar.setAttribute('aria-hidden', 'true');
    // The mark as the site draws it (masks.js), or as the page's own logo has it on the few pages without masks.js.
    // The sign-in pages load no masks.js (it is the site's weight, not theirs), so in the window it is fetched here: a
    // title bar with no mark in it is what a new person saw first.
    bar.innerHTML = '<span class="frame__mark"></span><b>Sentinel</b><span class="frame__page"></span>';
    var slot = bar.firstChild;
    var mark = function () {
      var M = window.SentinelMasks, logo = document.querySelector('.logo__mark svg');
      slot.innerHTML = M && M.svg ? M.svg('logo') : logo ? logo.outerHTML : '';
    };
    if (window.SentinelMasks) mark();
    else {
      var js = document.createElement('script');
      js.src = '/assets/js/masks.js';
      js.onload = mark;
      document.head.appendChild(js);
    }
    var page = bar.lastChild;
    var name = function () { var t = document.title.replace(/\s*[-|·–]\s*Sentinel\s*$/, '').trim(); page.textContent = t && t !== 'Sentinel' ? t : ''; };
    name();
    document.body.prepend(bar);
    var title = document.querySelector('title');
    if (title) new MutationObserver(name).observe(title, { childList: true, characterData: true, subtree: true });
  });
})();

/*
 * Motion: Full, Calm or Off, chosen once for this device, and the scan effect (the faint digits of delicate scanning),
 * on or off. Set here before the first paint as <html data-motion> and <html data-scan-effect>, which every stylesheet
 * and script reads: nothing asks the system on its own. When the computer asks for less motion it is Off, whatever was
 * chosen. Calm keeps what answers you (a panel opening, a verdict arriving) and stops what moves by itself.
 *
 *   SentinelMotionLevel.get()             'full' | 'calm' | 'off', what is in effect
 *   SentinelMotionLevel.set(level)        remember a choice ('full' | 'calm' | 'off')
 *   SentinelMotionLevel.scanEffect()      true when the digits may show
 *   SentinelMotionLevel.setScanEffect(on)
 *   SentinelMotionLevel.system()          true when the computer asks for less motion (Off, locked)
 *   SentinelMotionLevel.control(opts)     the settings for it, ready to put on a page; { labelledBy: id } names the
 *                                         choices by a heading already on the page instead of their own
 *   SentinelMotionLevel.glide(seg, from)  under Full, the lit choice in a row springs from where it was (a rect)
 * A change fires `sentinel:motion` on document. The Windows app is told too, for its live scanning overlay.
 */
(function () {
  var LEVELS = ['full', 'calm', 'off'];
  var root = document.documentElement;
  var sys = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)');
  var read = function (key) { try { return localStorage.getItem(key); } catch (e) { return null; } };
  var write = function (key, v) { try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch (e) { /* this page only */ } };
  var system = function () { return Boolean(sys && sys.matches); };
  var chosen = function () { var v = read('sentinel:motion'); return LEVELS.indexOf(v) > 0 ? v : 'full'; };
  var get = function () { return system() ? 'off' : chosen(); };
  var scanEffect = function () { return read('sentinel:scan-effect') !== 'off'; };
  var tellApp = function () {
    var d = window.sentinelDesktop;
    if (d && d.setMotion) d.setMotion({ motion: chosen(), scanEffect: scanEffect() }).catch(function () { /* the app keeps its last */ });
  };
  function apply() {
    var level = get(), effect = scanEffect() ? 'on' : 'off';
    var first = !root.dataset.motion;
    if (root.dataset.motion !== level || root.dataset.scanEffect !== effect) {
      root.dataset.motion = level;
      root.dataset.scanEffect = effect;
      if (!first) document.dispatchEvent(new CustomEvent('sentinel:motion', { detail: level }));
      // Turned Off while the page is open: everything already moving lands where it ends, at once: what scripts set
      // moving (a panel's spring) and a transition under way (a 3D mask's 900 ms fade in), which keeps its
      // own timing whatever the stylesheet says next. The stylesheet's Off rules end the CSS animations themselves.
      if (!first && level === 'off' && document.getAnimations) {
        document.getAnimations().forEach(function (a) {
          if (window.CSSAnimation && a instanceof CSSAnimation) return;
          try { a.finish(); } catch (e) { a.cancel(); }
        });
      }
    }
    // Once per page and on every change: the Windows app keeps it for windows that are not web pages.
    tellApp();
  }

  var NOTES = {
    full: 'Masks follow your pointer, panels ease open and the website\'s backgrounds drift.',
    calm: 'Panels still open and answers still fade in. Nothing drifts, turns or loops by itself.',
    off: 'Nothing moves. Pages and answers appear at once.',
    locked: 'Your computer asks for less motion, so Sentinel follows.'
  };
  var uid = 0;
  function control(opts) {
    var named = opts && opts.labelledBy;
    var id = named || 'motion-' + (++uid);
    var box = document.createElement('div');
    box.className = 'motion-set';
    // The row is #motion (the first-run step and links point at it); a second copy on the same page goes without.
    // Under a heading that already says Animation, the choices take their name from it and draw none of their own.
    box.innerHTML = '<div class="setting"' + (document.getElementById('motion') ? '' : ' id="motion"') + '><div>' + (named ? '' : '<b id="' + id + '">Animation</b>') + '<span data-motion-note id="' + id + '-note"></span></div>'
      + '<div class="seg motion-set__seg" role="radiogroup" aria-labelledby="' + id + '" aria-describedby="' + id + '-note">'
      + LEVELS.map(function (l) { return '<label class="seg__btn"><input class="sr-only" type="radio" name="' + id + '" value="' + l + '">' + l[0].toUpperCase() + l.slice(1) + '</label>'; }).join('')
      + '</div></div>'
      + '<label class="setting"><div><b>Scan effect</b><span data-scan-note></span></div><input class="switch" type="checkbox" data-scan-effect-switch></label>';
    var radios = box.querySelectorAll('input[type=radio]');
    var sw = box.querySelector('[data-scan-effect-switch]');
    var seen = false;
    function show() {
      // Taken off the page (its view was drawn again): it stops listening.
      if (!box.isConnected && seen) { document.removeEventListener('sentinel:motion', show); return; }
      seen = seen || box.isConnected;
      var level = get(), locked = system();
      var was = box.querySelector('.seg__btn.is-on'), from = was && was.getBoundingClientRect();
      radios.forEach(function (r) {
        r.checked = r.value === level;
        r.disabled = locked;
        r.parentNode.classList.toggle('is-on', r.checked);
      });
      glide(box.querySelector('.seg'), from);
      box.querySelector('[data-motion-note]').textContent = locked ? NOTES.locked : NOTES[level];
      sw.checked = scanEffect() && level !== 'off';
      sw.disabled = level === 'off';
      box.querySelector('[data-scan-note]').textContent = level === 'off'
        ? 'Motion is off, so delicate scanning shows only the scan line and the marks.'
        : 'Faint digits in your colour settle over the results while delicate scanning checks them.' + (level === 'calm' ? ' Calm shows fewer, turning slower.' : '');
    }
    radios.forEach(function (r) { r.addEventListener('change', function () { if (r.checked) set(r.value); }); });
    sw.addEventListener('change', function () { setScanEffect(sw.checked); });
    document.addEventListener('sentinel:motion', show);
    show();
    return box;
  }
  // A row of choices (.seg): under Full, the gold of the one just chosen springs over from where the last one was (a
  // rect), on the curve a Settings row folds on. Only its ::before moves: the words stay put and nothing is laid out.
  function glide(seg, from) {
    var on = seg && seg.querySelector('.seg__btn.is-on');
    if (!on || !from || !on.animate || get() !== 'full') return;
    var to = on.getBoundingClientRect();
    if (!to.width || Math.abs(from.left - to.left) < 1) return;
    var spring = getComputedStyle(root).getPropertyValue('--set-spring').trim() || 'cubic-bezier(.16, 1, .3, 1)';
    on.animate([{ transform: 'translateX(' + (from.left - to.left) + 'px) scaleX(' + from.width / to.width + ')' }, { transform: 'none' }],
      { duration: 550, easing: spring, pseudoElement: '::before' });
  }
  function set(level) {
    if (LEVELS.indexOf(level) < 0) return;
    write('sentinel:motion', level === 'full' ? null : level);
    apply();
  }
  function setScanEffect(on) {
    write('sentinel:scan-effect', on ? null : 'off');
    apply();
  }

  apply();
  // The system setting changed, or another tab chose: this page follows at once.
  if (sys && sys.addEventListener) sys.addEventListener('change', apply);
  addEventListener('storage', function (ev) { if (ev.key === 'sentinel:motion' || ev.key === 'sentinel:scan-effect') apply(); });
  window.SentinelMotionLevel = { get: get, set: set, scanEffect: scanEffect, setScanEffect: setScanEffect, system: system, control: control, glide: glide };
})();

/*
 * A new look opening over the page: the theme buttons and coins (look-site.js, look-app.js: look-vt) and the home page's
 * colours (accent.js: vt-pick, vt-gold), each drawn by its class in the stylesheets. Not there in a browser without view
 * transitions: the caller then simply draws. Returns the browser's ViewTransition. A change started while another opens
 * finishes that one at once, and only the last clears up.
 *
 * While the page is in a view transition the browser gives every press to <html>, whatever lies under the pointer and
 * whatever the pictures' pointer-events, so a press in that time was lost. So a press finishes the change at once, and its
 * click is handed to what was pressed. A page arriving by a link is left out of its own transition instead (sentinel.css,
 * html.vt-arrive) and takes every press itself, unless it comes back scrolled far down: Chrome 159 then does not draw what is
 * fixed, the bar and the stars, on a page left out (at 3000 px it did, at 6000 px not: run 51218851332).
 */
(function () {
  if (!document.startViewTransition) return;
  var root = document.documentElement, now = null, down = null;
  window.SentinelOpen = function (kind, draw) {
    root.classList.remove('look-vt', 'vt-pick', 'vt-gold');
    root.classList.add(kind);
    var vt = now = document.startViewTransition(draw);
    var over = function () { if (now === vt) { now = null; root.classList.remove(kind); } };
    vt.finished.then(over, over);
    return vt;
  };
  addEventListener('pagereveal', function (ev) {
    var vt = ev.viewTransition;
    if (!vt || root.dataset.motion === 'off') return;
    if (scrollY > 2000) now = vt; else root.classList.add('vt-arrive');
    var over = function () { root.classList.remove('vt-arrive'); if (now === vt) now = null; };
    vt.finished.then(over, over);
  });
  var under = function (e) { return document.elementFromPoint(e.clientX, e.clientY); };
  addEventListener('pointerdown', function (e) {
    down = null;
    if (!now || e.target !== root || e.button) return;
    now.skipTransition();
    down = under(e);
  }, true);
  addEventListener('click', function (e) {
    var on = down;
    down = null;
    if (!e.isTrusted || e.target !== root || !(on || now)) return;
    if (now) now.skipTransition();
    // As the browser does it: the click belongs to the nearest element that holds both where it went down and where it came up.
    var up = under(e);
    for (on = on || up; on && !on.contains(up);) on = on.parentElement;
    if (!on || on === root) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    var field = on.closest('a[href], button, input, select, textarea, [tabindex]');
    if (field) field.focus({ preventScroll: true });
    on.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey }));
  }, true);
})();

/*
 * The opening (intro.js) plays once per visit, only with Full motion, never in a test browser, and never for a
 * page that is only being printed or prerendered. The class goes on now, before the first paint, so the page does
 * not flash before the cover; whatever happens to intro.js, it comes off by itself after 10 s (intro.js itself never runs
 * past 8 s, the longest a slow page is allowed to keep its sketch).
 */
(function () {
  try {
    // ?intro=1 plays it regardless (the review screenshots photograph it that way).
    var forced = /[?&]intro=1\b/.test(location.search);
    // Crawlers and speed tests see the page itself: the opening is for people.
    if (!forced && (sessionStorage.getItem('sentinel:intro') || navigator.webdriver || /HeadlessChrome|bot|crawl|spider|slurp|Lighthouse|PageSpeed/i.test(navigator.userAgent))) return;
    // Calm and Off skip it: it is the largest thing on the site that moves by itself.
    if (document.documentElement.dataset.motion !== 'full') return;
    if (!forced && (document.visibilityState === 'hidden' || document.prerendering)) return;
    document.documentElement.classList.add('intro');
    // Fail open: if intro.js never ran, the page still uncovers and whatever waits for the opening still starts.
    setTimeout(function () {
      var r = document.documentElement;
      if (!r.classList.contains('intro')) return;
      r.classList.remove('intro');
      document.dispatchEvent(new Event('sentinel:intro-done'));
    }, 10000);
  } catch (e) { /* storage blocked: no opening */ }
})();

/*
 * A sign-in form can be pressed the moment it shows. Until its script has bound it (ui.js formReady) a press is held
 * here and the button says so, so a slow connection never posts the form plainly to an error page. A script that
 * never came (the page has finished loading and the form is still not live) is said in words.
 */
(function () {
  const held = () => document.querySelector('.auth form[data-held]');
  const release = (form) => {
    const b = form.querySelector('button[type=submit]');
    if (form.dataset.held !== undefined) b.textContent = form.dataset.held;
    delete form.dataset.held;
    b.classList.remove('is-busy');
    b.removeAttribute('aria-busy');
  };
  const giveUp = () => {
    const form = held();
    if (!form || form.dataset.live) return;
    release(form);
    document.querySelector('[data-note]').innerHTML = '<div class="banner banner--error" role="alert"><div>This page did not finish loading. Reload it and try again.</div></div>';
  };
  window.SentinelReleaseForm = release;
  document.addEventListener('submit', (ev) => {
    const form = ev.target;
    if (!form.matches('.auth form[data-form]') || form.dataset.live) return;
    ev.preventDefault();
    const b = form.querySelector('button[type=submit]');
    if (form.dataset.held === undefined) form.dataset.held = b.textContent;
    b.textContent = 'One moment';
    b.classList.add('is-busy');
    b.setAttribute('aria-busy', 'true');
    if (document.readyState === 'complete') giveUp();
  }, true);
  window.addEventListener('load', giveUp);
})();

/*
 * Simple view: fewer pages, fewer words, the answer first in bigger type (app.css, html[data-simple]). Chosen in
 * Settings, remembered on this device and set here before the page is painted, like the theme. With storage blocked
 * it holds for this page only, and the page reads the attribute, so it never says one thing and shows another.
 */
(function () {
  const KEY = 'sentinel:simple';
  const root = document.documentElement;
  const apply = (on) => { if (on) root.dataset.simple = ''; else delete root.dataset.simple; };
  try { apply(localStorage.getItem(KEY) === '1'); } catch { /* full view */ }
  window.SentinelSimple = {
    get: () => root.dataset.simple !== undefined,
    // The Windows app's own warning cards follow it too: told with the text size (SentinelType, below).
    set: (on) => { try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* this page only */ } apply(on); if (window.SentinelType) window.SentinelType.set({}); }
  };
})();

/*
 * Text size (Standard, Large, Larger) and spacing (Comfortable, Compact), chosen in Settings and kept on this device
 * as one record. Set here before the first paint as <html data-text> and <html data-density>, which fonts.css and
 * sentinel.css read, so a page never draws at one size and jumps to another. The Windows app is told too, for its
 * own windows (the live scanning card, the warnings). Standard and Comfortable store nothing.
 */
(function () {
  const KEY = 'sentinel:type';
  const TEXT = ['standard', 'large', 'larger'];
  const DENSITY = ['comfortable', 'compact'];
  const root = document.documentElement;
  const read = () => {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(KEY)); } catch { /* storage blocked or bad: the defaults */ }
    return { text: v && TEXT.includes(v.text) ? v.text : 'standard', density: v && DENSITY.includes(v.density) ? v.density : 'comfortable' };
  };
  const apply = (t) => {
    if (t.text === 'standard') delete root.dataset.text; else root.dataset.text = t.text;
    if (t.density === 'comfortable') delete root.dataset.density; else root.dataset.density = t.density;
  };
  const tellApp = (t) => { const d = window.sentinelDesktop; if (d && d.setType) d.setType({ ...t, simple: Boolean(window.SentinelSimple && window.SentinelSimple.get()) }).catch(() => { /* the app keeps its last */ }); };
  const set = (change) => {
    const t = { ...read(), ...change };
    if (!TEXT.includes(t.text) || !DENSITY.includes(t.density)) return read();
    try { if (t.text === 'standard' && t.density === 'comfortable') localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* this page only */ }
    apply(t);
    tellApp(t);
    return t;
  };
  const now = read();
  apply(now);
  tellApp(now);
  addEventListener('storage', (ev) => { if (ev.key === KEY) apply(read()); });
  window.SentinelType = { get: read, set };
})();
if (!('IntersectionObserver' in window)) document.documentElement.classList.add('no-io');

/*
 * Fail open: if a script errors or never arrives, show everything rather than a blank page. .no-io is the "reveal
 * all" switch; site.js sets Site.ready once its observers are running, after which errors leave the reveals alone.
 */
(function () {
  const revealAll = () => document.documentElement.classList.add('no-io');
  const ready = () => window.Site && window.Site.ready;
  addEventListener('error', (ev) => {
    // Runtime errors target window; failed loads target the element. Only a script can stop the reveals: a missing
    // image or stylesheet (a font import under a subpath) leaves them working.
    const tag = ev.target && ev.target.tagName;
    if ((!tag || tag === 'SCRIPT') && !ready()) revealAll();
  }, true);
  setTimeout(() => { if (!ready()) revealAll(); }, 3000);
})();

/*
 * On a phone the keyboard shrinks the visible part of the page: the field being typed in is brought back into view
 * above it, so people can see what they type.
 */
(function () {
  const vv = window.visualViewport;
  if (!vv) return;
  const typing = (el) => el && el.matches && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, [contenteditable]');
  vv.addEventListener('resize', () => {
    const el = document.activeElement;
    if (!typing(el)) return;
    const r = el.getBoundingClientRect();
    if (r.bottom > vv.height - 12 || r.top < 0) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
})();

/*
 * The back button never loses what someone typed. Text in a form marked data-draft is kept for this tab only
 * (session storage, gone when the tab closes) and put back when the page is shown again. Passwords, codes, boxes and
 * anything marked data-no-draft are never kept.
 */
(function () {
  // Checkboxes are left alone: a consent box is only ever ticked by the person, never put back for them.
  const skip = (el) => !el.name || el.type === 'password' || el.type === 'checkbox' || el.type === 'radio' || el.type === 'hidden' || el.type === 'file' || el.autocomplete === 'one-time-code' || el.closest('[data-no-draft]');
  const key = (form) => `sentinel:draft:${location.pathname}:${form.dataset.draft || form.id || 'form'}`;
  const sent = new Set();   // sent moments ago: not put back into a page opened meanwhile
  const forms = () => document.querySelectorAll('form[data-draft]');
  function restore() {
    for (const form of forms()) {
      let saved = null;
      try { saved = JSON.parse(sessionStorage.getItem(key(form)) || 'null'); } catch { saved = null; }
      if (!saved || sent.has(key(form))) continue;
      for (const el of form.elements) {
        if (skip(el) || !(el.name in saved)) continue;
        // Only a field still as the page drew it takes the draft back: never one the person has typed in since. A
        // field the app filled from the account (a name) counts as untouched, so an unsent edit to it comes back.
        if (el.type === 'checkbox') el.checked = Boolean(saved[el.name]);
        else if (el.value === el.defaultValue) el.value = saved[el.name];
      }
    }
  }
  document.addEventListener('input', (ev) => {
    const form = ev.target.closest && ev.target.closest('form[data-draft]');
    if (!form) return;
    sent.delete(key(form));
    const out = {};
    for (const el of form.elements) if (!skip(el)) out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    try { sessionStorage.setItem(key(form), JSON.stringify(out)); } catch { /* private window */ }
  });
  // A form that was sent has nothing left to keep.
  document.addEventListener('submit', (ev) => {
    const form = ev.target.closest && ev.target.closest('form[data-draft]');
    if (!form) return;
    // Named now: by the time it is let go the person may be on another page, whose address is not this form's.
    const k = key(form);
    sent.add(k);
    setTimeout(() => {
      if (!sent.delete(k) || form.querySelector('[aria-invalid="true"], .is-invalid')) return;
      try { sessionStorage.removeItem(k); } catch { /* ignore */ }
    }, 1500);
  });
  document.addEventListener('DOMContentLoaded', restore);
  addEventListener('pageshow', (ev) => { if (ev.persisted) restore(); });
  // The web app draws its forms after the page has loaded, and calls this once each view is on screen.
  window.sentinelDrafts = { restore };
})();

// Installable web app. Service workers need HTTPS (or localhost in development).
const secureContext = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
// A static export ships no service worker, and may live under a subpath.
if ('serviceWorker' in navigator && secureContext && !window.SENTINEL_STATIC) {
  addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
