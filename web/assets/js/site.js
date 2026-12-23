/* Sentinel marketing pages: navigation, reveals, live figures, plan finder. */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const Masks = window.SentinelMasks;
  // Off (boot.js data-motion): no smooth scroll, no page wipe. still() is asked at the moment, so a
  // change of Motion holds at once; reduced is how the page was when it loaded (its entrances are decided once).
  const still = () => document.documentElement.dataset.motion === 'off';
  const reduced = still();

  // Browsers without IntersectionObserver still get everything, revealed at once.
  const Observer = window.IntersectionObserver || class {
    constructor(callback) { this.callback = callback; }
    observe(target) { setTimeout(() => this.callback([{ target, isIntersecting: true }], this), 0); }
    unobserve() {}
    disconnect() {}
  };

  window.Site = { $, $$, get reduced() { return still(); }, Observer };

  // What is held back until it scrolls in, and arrives once with one quiet rise (sentinel.css).
  const HELD = '[data-reveal], [data-split], [data-pipeline]';
  // Shown: its entrance plays (CSS).
  function reveal(el) {
    el.classList.add('is-in');
  }
  Site.reveal = reveal;
  // Every scroll the page makes goes through here: through Lenis when it is smoothing the wheel (motion.js), so its
  // idea of where the page is never drifts from where the page is; natively otherwise. Lands exactly unless smooth.
  Site.scrollTo = (top, smooth) => {
    if (window.SentinelScroll) window.SentinelScroll.to(top, smooth);
    else scrollTo({ top, behavior: smooth && !still() ? 'smooth' : 'instant' });
  };

  /* ------------------------------------------------------------- glyphs */

  $$('[data-glyph]').forEach((el) => { if (Masks && !el.firstElementChild) el.innerHTML = Masks.svg(el.dataset.glyph); });
  // Only an empty slot gets the icon: the mask field's buttons carry data-kind too, and this used to wipe their
  // words, leaving buttons a screen reader could not name (scripts/verify-web/30-perf-a11y.js).
  $$('[data-kind]').forEach((el) => { if (Masks && !el.firstElementChild && !el.textContent.trim()) el.innerHTML = Masks.kindIcon(el.dataset.kind); });

  /* ---------------------------------------------------------------- nav */

  const nav = $('[data-nav]');
  if (nav) {
    const toggle = $('[data-nav-toggle]');
    toggle && toggle.addEventListener('click', () => {
      const open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', String(open));
    });
    $$('.nav__links a', nav).forEach((a) => a.addEventListener('click', () => {
      nav.classList.remove('is-open');
      toggle && toggle.setAttribute('aria-expanded', 'false');
    }));
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && nav.classList.contains('is-open')) {
        nav.classList.remove('is-open');
        if (toggle) { toggle.setAttribute('aria-expanded', 'false'); toggle.focus(); }
      }
    });
    document.addEventListener('click', (ev) => {
      if (!nav.contains(ev.target) && nav.classList.contains('is-open')) {
        nav.classList.remove('is-open');
        toggle && toggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  /* ------------------------------------------------------- tabs: the glider */

  // A pill glides to the tab under the pointer and settles on the active one.
  const links = $('.nav__links');
  const glider = links && document.createElement('span');
  function glide(to) {
    if (!glider) return;
    const a = to || $('.nav__links a.is-active');
    if (!a || !a.offsetWidth) { glider.classList.remove('is-on'); return; }
    glider.style.width = `${a.offsetWidth}px`;
    glider.style.transform = `translateX(${a.offsetLeft}px)`;
    glider.classList.add('is-on');
  }
  if (glider) {
    glider.className = 'nav__glider';
    glider.setAttribute('aria-hidden', 'true');
    links.prepend(glider);
    nav.classList.add('has-glider');
    $$('a', links).forEach((a) => {
      a.addEventListener('pointerenter', () => glide(a));
      a.addEventListener('focus', () => glide(a));
    });
    links.addEventListener('pointerleave', () => glide());
    addEventListener('resize', () => glide());
    if (document.fonts) document.fonts.ready.then(() => glide());
  }

  /* --------------------------------------------- tabs: the page transition */

  // Clicking a tab sweeps three panels in the masks' colours over the page, names the chapter, moves the page
  // underneath and sweeps on. Every path ends with the panels gone: a timer clears them whatever happens, and with
  // reduced motion (or any error) the link simply does what a link does.
  let wipe = null;
  let wipeTimer = 0;
  let pending = 0;
  const clearWipe = () => { if (wipe) wipe.className = 'wipe'; };
  function cover(label, then) {
    if (!wipe) {
      wipe = document.createElement('div');
      wipe.className = 'wipe';
      wipe.setAttribute('aria-hidden', 'true');
      wipe.innerHTML = `<i></i><i></i><i></i><div class="wipe__label">${Masks ? Masks.svg('logo') : ''}<b></b></div>`;
      document.body.appendChild(wipe);
      void wipe.offsetWidth;
    }
    $('b', wipe).textContent = label;
    clearTimeout(wipeTimer);
    wipe.className = 'wipe is-cover';
    wipeTimer = setTimeout(clearWipe, 2600);
    // A second click replaces the first, so the page never jumps twice.
    clearTimeout(pending);
    pending = setTimeout(then, 640);
  }
  const uncover = () => {
    if (!wipe) return;
    wipe.className = 'wipe is-cover is-leave';
    setTimeout(() => { if (wipe.classList.contains('is-leave')) clearWipe(); }, 900);
  };
  // Coming back with the back button restores the page as it was left: never covered.
  addEventListener('pageshow', clearWipe);

  // "/", "/index.html" and a static copy's "/sentinel/" are all the home page.
  const pageOf = (p) => p.replace(/\/index\.html$/, '/').replace(/\/$/, '');
  const samePage = (url) => url.origin === location.origin && pageOf(url.pathname) === pageOf(location.pathname);
  Site.samePage = samePage;
  const labelOf = (a, target) => (target && target.dataset.chapter) || a.dataset.label || a.textContent.trim();

  function jump(target, hash) {
    // Everything in the chapter is shown at once, so the page never lands on held-back content.
    [target, ...$$(HELD, target)].forEach(reveal);
    const top = target.getBoundingClientRect().top + scrollY - (nav ? nav.offsetHeight : 0) - 8;
    Site.scrollTo(Math.max(0, top));
    if (history.pushState) history.pushState(null, '', hash); else location.hash = hash;
    // Keyboard focus follows, as a native jump to a fragment would move it.
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }

  function onTab(ev) {
    const a = ev.currentTarget;
    if (still() || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    if (a.target && a.target !== '_self') return;
    if (a.getAttribute('aria-disabled') === 'true' || !a.getAttribute('href') || a.getAttribute('href') === '#') return;
    let url;
    try { url = new URL(a.href, location.href); } catch { return; }
    if (url.origin !== location.origin) return;
    if (glider && links.contains(a)) glide(a);
    if (samePage(url) && url.hash) {
      const target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
      if (!target) return;
      ev.preventDefault();
      cover(labelOf(a, target), () => {
        try { jump(target, url.hash); } finally { requestAnimationFrame(uncover); }
      });
    } else if (!samePage(url)) {
      ev.preventDefault();
      cover(labelOf(a), () => { location.href = url.href; });
    }
  }
  $$('.nav__links a').forEach((a) => a.addEventListener('click', onTab));

  // Back-to-top button, shown once the reader is well down the page.
  const toTop = document.createElement('button');
  toTop.className = 'to-top';
  toTop.type = 'button';
  toTop.setAttribute('aria-label', 'Back to top');
  toTop.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5m0 0-6 6m6-6 6 6"/></svg>';
  toTop.addEventListener('click', () => Site.scrollTo(0, true));
  document.body.appendChild(toTop);

  // How far down the page the reader is.
  const progress = document.createElement('div');
  progress.className = 'progress';
  progress.setAttribute('aria-hidden', 'true');
  document.body.appendChild(progress);

  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      if (nav) nav.classList.toggle('is-scrolled', scrollY > 12);
      toTop.classList.toggle('is-on', scrollY > innerHeight * 1.5);
      const room = document.documentElement.scrollHeight - innerHeight;
      progress.style.setProperty('--p', room > 0 ? Math.min(1, scrollY / room).toFixed(4) : 0);
      ticking = false;
    });
  };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Highlight the nav link for the section being read (home page only).
  const spyLinks = $$('[data-spy]');
  const spyTargets = spyLinks.map((a) => document.getElementById(a.dataset.spy)).filter(Boolean);
  if (spyTargets.length) {
    const spy = new Observer((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        spyLinks.forEach((a) => a.classList.toggle('is-active', a.dataset.spy === e.target.id));
        glide();
      }
    }, { rootMargin: '-45% 0px -50% 0px' });
    spyTargets.forEach((t) => spy.observe(t));
  } else if (location.pathname === '/pricing') {
    spyLinks.forEach((a) => a.classList.toggle('is-active', a.dataset.spy === 'pricing'));
  }
  glide();

  $$('[data-year]').forEach((el) => { el.textContent = new Date().getFullYear(); });

  // Signed-in visitors get a direct way back into the app. A static export has
  // no API to ask, so the signed-out header stands.
  if (!window.SENTINEL_STATIC) fetch('/api/v1/auth/me?optional=1', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((me) => {
      const slot = $('[data-auth-actions]');
      if (me && me.user && slot) slot.innerHTML = '<a class="btn btn--gold btn--sm" href="/app">Open Sentinel</a>';
    })
    .catch(() => {});

  /* ------------------------------------------------- stacked chapters */

  // A chosen chapter slides up over the one before, which holds still (CSS sticky) once its foot reaches the bottom
  // of the screen. Here only: its height for that, and a mark that says when it is fully covered, so it can rest.
  if (!reduced && 'ResizeObserver' in window && 'IntersectionObserver' in window) {
    for (const s of $$('[data-stack]')) {
      const [under, over] = s.children;
      if (!under || !over) continue;
      new ResizeObserver(() => s.style.setProperty('--h', `${under.offsetHeight}px`)).observe(under);
      const mark = document.createElement('i');
      mark.className = 'stack__mark';
      mark.setAttribute('aria-hidden', 'true');
      over.prepend(mark);
      new IntersectionObserver(([e]) => s.classList.toggle('is-over', !e.isIntersecting && e.boundingClientRect.top < 0)).observe(mark);
      s.classList.add('is-stacked');
    }
  }

  /* ------------------------------------------------------------ reveals */

  const io = new Observer((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      reveal(e.target);
      io.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0 });
  // Under the opening (intro.js) the page is covered: what is on screen reveals as the curtain lifts, not unseen.
  const observeAll = () => $$(HELD).forEach((el) => io.observe(el));
  if (document.documentElement.classList.contains('intro')) document.addEventListener('sentinel:intro-done', observeAll, { once: true });
  else observeAll();
  // boot.js stops its fail-open timer once this is set.
  window.Site.ready = true;

  /* ------------------------------------------------------- live figures */

  // The figures in the markup are true; live ones replace them when the server (or the static demo) has them.
  const counters = $$('[data-count]');
  Site.live = !counters.length ? Promise.resolve() : (window.SENTINEL_STATIC
    ? Promise.resolve(window.SENTINEL_DEMO && window.SENTINEL_DEMO.stats)
    : fetch('/api/v1/threat-stats').then((r) => (r.ok ? r.json() : null)).catch(() => null)
  ).then((stats) => {
    for (const el of counters) {
      let n = Number(el.dataset.count);
      if (stats && el.dataset.live === 'threats' && stats.trackedThreats > 1000) n = stats.trackedThreats;
      if (stats && el.dataset.live === 'checks' && stats.checks) n = stats.checks;
      if (stats && el.dataset.live === 'kinds' && stats.kinds) n = stats.kinds;
      el.dataset.count = n;
      el.textContent = n.toLocaleString();
    }
  });

  /* -------------------------------------------------------- plan finder */

  const finder = $('[data-finder]');
  if (finder) {
    const ledger = finder.closest('[data-pricing]');
    const plans = JSON.parse(finder.dataset.plans);
    const hours = $('[data-f-hours]', finder);
    // It starts on the plan a person can have today, and the slider where the browser kept it after back or reload.
    const state = { live: false, hours: Number(hours.value), email: false };
    const hoursOut = $('[data-f-hours-out]', finder);
    const hoursRow = $('[data-f-hours-row]', finder);
    const answer = $('[data-f-answer]', finder);

    const radio = (attr, key, parse) => {
      const buttons = $$(`[${attr}]`, finder);
      const choose = (b) => {
        buttons.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        state[key] = parse(b.getAttribute(attr));
        update();
      };
      buttons.forEach((b, i) => {
        b.addEventListener('click', () => choose(b));
        b.addEventListener('keydown', (ev) => {
          if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
          ev.preventDefault();
          const next = buttons[(i + (ev.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
          next.focus();
          choose(next);
        });
      });
    };
    radio('data-f-live', 'live', (v) => v === 'yes');
    radio('data-f-email', 'email', (v) => v === 'yes');
    hours.addEventListener('input', () => { state.hours = Number(hours.value); update(); });

    function update() {
      hoursOut.textContent = `${state.hours} h`;
      hours.style.setProperty('--p', `${(state.hours / Number(hours.max || 100)) * 100}%`);
      hours.disabled = !state.live;
      hoursRow.classList.toggle('is-muted', !state.live);

      // The cheapest plan that covers it (the server lists them in order of price; null is no weekly limit).
      const covers = (p) => (!state.email || p.email) && (!state.live || p.fast === null || p.fast >= state.hours * 60);
      const pick = plans.find(covers) || plans[plans.length - 1];
      const free = plans[0];
      answer.innerHTML = pick === free || pick.sale
        ? `<b>${pick.name}</b> covers that: ${pick.says}`
        : `<b>${pick.name}</b> would cover that, but it is not on sale yet. ${free.name} still gives you ${free.says}`;
      // The lens over the table springs to this plan (.ledger__lens); the column's words light with it.
      ledger.dataset.pick = pick.id;
      ledger.style.setProperty('--pick', plans.indexOf(pick));
    }
    update();
  }

  /* ------------------------------------------------------- chapter rail */

  // One mark per chapter down the left edge on wide screens; each one is a tab like those in the header.
  const chapters = $$('[data-chapter]').filter((s) => s.id);
  if (chapters.length > 2) {
    const rail = document.createElement('ul');
    rail.className = 'rail';
    rail.setAttribute('aria-label', 'Chapters');
    rail.innerHTML = chapters.map((s) => `<li><a href="#${s.id}" data-label="${s.dataset.chapter}"><span>${s.dataset.chapter}</span></a></li>`).join('');
    document.body.appendChild(rail);
    const marks = $$('a', rail);
    marks.forEach((a) => a.addEventListener('click', onTab));
    const railSpy = new Observer((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const i = chapters.indexOf(e.target);
        marks.forEach((m, k) => m.classList.toggle('is-active', k === i));
      }
    }, { rootMargin: '-45% 0px -50% 0px' });
    chapters.forEach((c) => railSpy.observe(c));
  }

})();
