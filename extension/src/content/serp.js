/**
 * Sentinel Companion - search results.
 *
 * Adds up to three masks after each risky result title: scam, virus, malware,
 * each coloured by severity. Safe results are left untouched. With delicate
 * scanning (Pro and up), masks appear from the checklist first and are upgraded when research completes.
 */
(() => {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
  if (window.__sentinelSerp) return;
  window.__sentinelSerp = true;

  const Masks = (globalThis.SentinelMasks || window.SentinelMasks);
  const THREATS = ['scam', 'virus', 'malware'];
  const DEFAULTS = { enabled: true, marksLevel: 'all', scanOverlay: true, motion: 'full' };
  // Motion, from the companion's settings (Full, Calm or Off); the system asking for less motion is Off. The shadow
  // styles below read it from :host([data-motion]).
  const motionOf = (m) => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : m === 'calm' || m === 'off' ? m : 'full');

  let settings = DEFAULTS;
  let live = null;                         // the accent as light, from the look the Windows app gave the companion
  const seen = new WeakSet();
  const byUrl = new Map();                 // url -> [anchor]
  const groups = new WeakMap();            // anchor -> the marks this script put beside it
  let popover = null;

  const ENGINES = [
    // Ads too (#tads, li.b_ad): fake shops and fake support numbers buy them.
    { test: /(^|\.)google\./, titles: '#search h3, #rso h3, #botstuff h3, #tads [role="heading"], #bottomads [role="heading"]' },
    { test: /(^|\.)bing\./, titles: '#b_results li.b_algo h2, #b_results li.b_ad h2, #b_results .b_adTop h2' },
    { test: /duckduckgo\./, titles: '[data-testid="result-title-a"], a.result__a, .result-link' },
    // Yahoo Japan is its own site with its own layout: each result a card (div.sw-Card.Algo) whose title link holds the h3.
    { test: /(^|\.)search\.yahoo\.co\.jp$/, titles: '.sw-Card.Algo .sw-Card__title h3' },
    { test: /search\.yahoo\./, titles: '#web h3' },
    // Brave's results sit in section#mixed-main (no #results any more), each a div.snippet whose link holds a div.title.
    { test: /search\.brave\./, titles: '.snippet[data-type="web"] a .title, #results a .title' },
    { test: /ecosia\./, titles: '[data-test-id="mainline-result-web"] .result-title, .result__title' },
    { test: /startpage\./, titles: '.w-gl__result-title, .result-title' },
    { test: /mojeek\./, titles: '.results-standard li h2' },
    { test: /yandex\./, titles: '.OrganicTitle, .organic__title' }
  ];
  const engine = ENGINES.find((e) => e.test.test(location.hostname)) || { titles: '' };

  const SEARCH_HOSTS = /(^|\.)(google|bing|duckduckgo|yahoo|brave|ecosia|startpage|mojeek|yandex|googleusercontent|gstatic)\.[a-z.]+$/;

  /* ------------------------------------------------------------- urls */

  // The same rules as the desktop app (desktop/src/watch.js unwrapResult, citedAddress, trackerTarget), for a page.
  function fromBase64(s) {
    let t = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    const bin = atob(t);
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }

  // The address Google shows under a result ("https://www.paypal.com › cshelp › contact-us"): its /goto links hide
  // the destination. The last one in the link's text is Google's; a title could imitate one.
  function citedAddress(text) {
    const cite = /(?:^|\s)(https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,63})((?:\s[›>]\s[^\s›>]+)*)/gi;
    let last = null;
    for (let m; (m = cite.exec(String(text || '')));) last = m;
    if (!last) return null;
    const kept = [];
    for (const part of last[2].split(/\s[›>]\s/).map((p) => p.trim()).filter(Boolean)) { if (/\.\.\.|…/.test(part)) break; kept.push(encodeURIComponent(part)); }
    return `${last[1]}/${kept.join('/')}`;
  }

  function unwrap(u, anchor) {
    const host = u.hostname;
    let target = null;
    try {
      if (/(^|\.)bing\.com$/.test(host) && u.pathname === '/ck/a') {
        const v = u.searchParams.get('u') || '';
        if (v.startsWith('a1')) target = fromBase64(v.slice(2));
      } else if (/(^|\.)bing\.com$/.test(host) && /^\/(aclk|aclick)$/.test(u.pathname)) {
        const v = u.searchParams.get('u') || '';
        if (v) target = decodeURIComponent(fromBase64(v));
      } else if (/(^|\.)google\.[a-z.]+$/.test(host) && u.pathname === '/goto') {
        target = citedAddress(anchor ? anchor.innerText || anchor.textContent : '');
      } else if (/(^|\.)google\.[a-z.]+$/.test(host) && u.pathname === '/url') {
        target = u.searchParams.get('q') || u.searchParams.get('url');
      } else if (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/(pagead\/)?aclk$/.test(u.pathname)) {
        target = u.searchParams.get('adurl');
      } else if (/(^|\.)duckduckgo\.com$/.test(host) && u.pathname.startsWith('/l/')) {
        target = u.searchParams.get('uddg');
      } else if (/(^|\.)duckduckgo\.com$/.test(host) && u.pathname === '/y.js') {
        let inner = null;
        try { inner = unwrap(new URL(u.searchParams.get('u3')), null); } catch { /* none */ }
        if (inner) return inner;
        const site = u.searchParams.get('ad_domain');
        if (site && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(site)) target = `https://${site}/`;
      } else if (/(^|\.)search\.yahoo\.com$/.test(host)) {
        const m = /\/RU=([^/]+)\//.exec(u.pathname);
        if (m) target = decodeURIComponent(m[1]);
      }
      if (!target) return null;
      const t = new URL(target);
      return /^https?:$/.test(t.protocol) ? t : null;
    } catch { return null; }
  }

  // Ad-click trackers an ad goes through: the shop's address rides along.
  const TRACKERS = /(^|\.)(clickserve\.dartsearch\.net|ad\.doubleclick\.net|googleadservices\.com|pixel\.everesttech\.net|click\.linksynergy\.com|go\.redirectingat\.com|[a-z0-9-]*\.?genieshopping\.com|ad\.atdmt\.com|clk\.tradedoubler\.com)$/i;
  function trackerTarget(u) {
    if (!TRACKERS.test(u.hostname)) return null;
    const raw = /[?&]ds_dest_url=(https?:\/\/.+)$/i.exec(u.href);
    const candidates = raw ? [raw[1]] : [];
    for (const k of ['adurl', 'url', 'murl', 'u', 'dest', 'destination', 'targeturl', 'redirect', 'r']) { const v = u.searchParams.get(k); if (v) candidates.push(v); }
    for (const c of candidates) {
      try { const t = new URL(/^https?%3a/i.test(c) ? decodeURIComponent(c) : c); if (/^https?:$/.test(t.protocol)) return t; } catch { /* next */ }
    }
    return null;
  }

  function realUrl(href, anchor) {
    let u;
    try { u = new URL(href, location.href); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    if (SEARCH_HOSTS.test(u.hostname) || /\/(url|l)\/?$/.test(u.pathname)) {
      const inner = unwrap(u, anchor);
      if (inner) u = inner;
      else {
        const wrapped = u.searchParams.get('uddg') || u.searchParams.get('q') || u.searchParams.get('url') || u.searchParams.get('u');
        if (wrapped && /^https?:\/\//i.test(wrapped)) { try { u = new URL(wrapped); } catch { /* keep */ } }
      }
    }
    const behind = trackerTarget(u);
    return (behind || u).href;
  }

  function isResult(anchor, url) {
    if (!url) return false;
    let host;
    try { host = new URL(url).hostname; } catch { return false; }
    if (host === location.hostname || SEARCH_HOSTS.test(host)) return false;
    return !anchor.closest('nav, header, footer, [role="navigation"]');
  }

  /* ----------------------------------------------------------- badges */

  function badgeFor(threat, verdict) {
    const info = verdict.threats[threat];
    const el = document.createElement('span');
    el.className = `sentinel-mask sentinel-mask--${info.badge}`;
    el.dataset.threat = threat;
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    // The severity in words as well as in the seal's shape and colour, and why: the same words as the tip.
    el.setAttribute('aria-label', `Sentinel: ${Masks.SEVERITY[info.badge] || 'Caution'}, ${info.label}. ${Masks.reasonLine(verdict.reasons, threat)}`);
    el.innerHTML = Masks.tile(threat, info.badge);
    tips.set(el, [verdict, threat]);
    return el;
  }

  // A mark explains itself in the companion's own tip (hover.js): after a short rest of the pointer, so crossing marks
  // does not flash it, and at once for the keyboard's focus. Leaving, blur and Escape close it; a click opens the card.
  const tips = new WeakMap();   // mark -> [verdict, threat]
  let tipTimer = null;
  const markOf = (node) => (node && node.closest ? node.closest('.sentinel-mask') : null);
  function tipShow(mark, wait) {
    clearTimeout(tipTimer);
    const at = tips.get(mark);
    const tip = window.__sentinelTip;
    if (!at || !tip) return;
    tipTimer = setTimeout(() => { if (mark.isConnected) tip.paint(mark, tip.lineFor(at[0], at[1]), true); }, wait);
  }
  function tipHide() {
    clearTimeout(tipTimer);
    if (window.__sentinelTip) window.__sentinelTip.hide();
  }
  // Delegated, and only once the companion is on: nothing per mark, nothing at rest.
  function listenForTips() {
    document.addEventListener('pointerover', (ev) => { const m = markOf(ev.target); if (m) tipShow(m, 250); });
    document.addEventListener('pointerout', (ev) => { const m = markOf(ev.target); if (m && !m.contains(ev.relatedTarget)) tipHide(); });
    document.addEventListener('focusin', (ev) => { const m = markOf(ev.target); if (m) tipShow(m, 0); });
    document.addEventListener('focusout', (ev) => { if (markOf(ev.target)) tipHide(); });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') tipHide(); });
  }

  // Where a result's marks go: its heading, or on Brave (no heading) the title line inside the link.
  const headingOf = (a) => a.closest('h1, h2, h3') || a.querySelector('h1, h2, h3, .title') || a;

  function attach(anchor, verdict) {
    if (!verdict || !verdict.ok) return;
    const heading = headingOf(anchor);
    const old = heading.querySelector(':scope > .sentinel-masks');
    if (old) old.remove();

    const shown = THREATS.filter((t) => verdict.threats[t] && verdict.threats[t].badge && Masks.shows(settings.marksLevel, verdict.threats[t].badge));
    // Nothing found: a quiet tick, so every result visibly has a verdict, unless the person asked for marks on risky
    // links only (Marks beside links). It is never coloured like a threat, and never stands in for a hidden caution.
    if (!shown.length && !Masks.shows(settings.marksLevel, null)) return;

    const group = document.createElement('span');
    group.className = 'sentinel-masks';
    group.dataset.motion = motionOf(settings.motion);
    group.dataset.researched = verdict.researched ? '1' : '0';
    if (shown.length) {
      for (const t of shown) group.appendChild(badgeFor(t, verdict));
      // The worst of them says its word, once: "Danger" or "Warning" beside the title.
      const worst = ['red', 'orange'].map((b) => shown.findIndex((t) => verdict.threats[t].badge === b)).find((i) => i >= 0);
      if (worst !== undefined) group.children[worst].dataset.word = Masks.SEVERITY[verdict.threats[shown[worst]].badge];
    } else {
      const ok = document.createElement('span');
      ok.className = 'sentinel-mask sentinel-mask--clear';
      ok.setAttribute('role', 'button');
      ok.setAttribute('tabindex', '0');
      const label = verdict.device ? 'checked on this device only, not on a threat list' : verdict.knowledge && verdict.knowledge.trusted ? 'a verified site' : 'no warning signs found';
      ok.setAttribute('aria-label', `Sentinel: ${label}`);
      ok.innerHTML = Masks.tick();
      tips.set(ok, [verdict, null]);
      group.classList.add('sentinel-masks--clear');
      group.appendChild(ok);
    }
    const open = (ev) => { ev.preventDefault(); ev.stopPropagation(); tipHide(); showPopover(group, verdict); };
    group.addEventListener('click', open);
    group.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') open(ev); });
    // Brave cuts its title off after one line, so marks put after a long one would be hidden: they go in front.
    if (heading.matches('.title')) { group.classList.add('sentinel-masks--lead'); heading.prepend(group); } else heading.appendChild(group);
    groups.set(anchor, group);
  }

  /* --------------------------------------------------------- handover */

  // The Windows app draws its marks on a window above the browser, which can only follow a scroll. These are in the page,
  // so while they are here the app's stand back (desktop/src/handover.js): said every few seconds, and only while every
  // result on screen has what it should have. Silence, for any reason, brings the app's marks back.
  const BEAT_MS = 2500;
  let beating = null;                      // the timer; 0 once there turned out to be no Windows app to tell
  /** What is drawn on this page, from this script's own memory of its marks, or null when a result in view lacks its own. */
  function drawn() {
    const marks = { red: 0, orange: 0, yellow: 0 };
    let any = false;
    for (const [url, anchors] of byUrl) {
      const verdict = known.get(url);
      const badge = (verdict && verdict.overall && verdict.overall.badge) || null;
      for (const a of anchors) {
        if (!a.isConnected) continue;
        const box = a.getBoundingClientRect();
        const inView = box.width > 0 && box.bottom > 0 && box.top < innerHeight;
        const group = groups.get(a);
        const there = Boolean(verdict && group && group.isConnected && (!group.checkVisibility || group.checkVisibility({ visibilityProperty: true, opacityProperty: true })));
        if (there) { any = true; if (badge) marks[badge]++; }
        if (!inView) continue;
        // No answer yet, a mark the page took away, or a link the page reused for another result.
        if (!verdict || (!there && Masks.shows(settings.marksLevel, badge)) || realUrl(a.getAttribute('href'), a) !== url) return null;
      }
    }
    return any ? marks : null;
  }
  async function beat() {
    if (!beating || !settings.enabled || document.visibilityState !== 'visible') return;
    const marks = drawn();
    if (!marks) return;
    const res = await send({ type: 'marks-drawn', marks, level: Masks.level('marks', settings.marksLevel) });
    if (res.ok && res.app === false) { clearInterval(beating); beating = 0; }
  }
  /** Marks were just drawn: said once their entrance is over, and from then on again and again. */
  function beatSoon() {
    if (beating === null) beating = setInterval(beat, BEAT_MS);
    setTimeout(beat, 150);
  }

  /* ---------------------------------------------------------- popover */


  /* ---------------------------------------------------------- live overlay */

  // What the site shows is what happens here: while results are being checked a
  // golden line crosses the page once under a faint golden tint, and when the
  // verdicts arrive every result gets its mark. The overlay lives in a closed
  // shadow root so the page's CSS cannot touch it and it cannot touch the page;
  // it never takes a click (pointer-events: none).
  let overlay = null;
  let scanning = 0;
  let shownAt = 0;
  let hideTimer = null;
  let checkedTotal = 0;

  function ensureOverlay() {
    if (overlay) return overlay;
    const host = document.createElement('div');
    host.setAttribute('data-sentinel-overlay', '');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      :host{all:initial;--s-rgb:212 174 99;--s-hi:#ecd499;--s-lite:#fff3cf;--s-acc:#d6b25a}
      .veil{position:fixed;inset:0;pointer-events:none;opacity:0;transition:opacity .45s ease}
      .veil.on{opacity:1}
      .tint{position:absolute;inset:0;background:
        radial-gradient(120% 80% at 50% 0%, rgb(var(--s-rgb) / .10), rgb(var(--s-rgb) / .035) 55%, rgb(var(--s-rgb) / .02)),
        linear-gradient(180deg, rgb(var(--s-rgb) / .05), rgb(var(--s-rgb) / .015))}
      .line{position:absolute;left:0;right:0;top:0;height:2px;
        background:linear-gradient(90deg, transparent, rgb(var(--s-rgb) / 0) 4%, var(--s-hi) 30%, var(--s-lite) 50%, var(--s-hi) 70%, rgb(var(--s-rgb) / 0) 96%, transparent);
        box-shadow:0 0 14px 2px rgb(var(--s-rgb) / .55), 0 0 46px 10px rgb(var(--s-rgb) / .22);
        transform:translateY(-4px);will-change:transform}
      .line::after{content:"";position:absolute;left:0;right:0;bottom:2px;height:120px;
        background:linear-gradient(180deg, transparent, rgb(var(--s-rgb) / .10));}
      /* One pass, slow at both edges and quick through the middle. The pill says the rest. */
      .veil.on .line{animation:sweep 1s cubic-bezier(.65,0,.35,1) both}
      @keyframes sweep{0%{transform:translateY(-4px);opacity:0}8%{opacity:1}92%{opacity:1}100%{transform:translateY(100vh);opacity:0}}
      /* The same pill as the Windows app's corner island (desktop/src/pages/overlay.html): the mask on the right, the
         words beside it, opening out of the mask with the island's spring. Clipped, so the words are never scaled. */
      .chip{position:fixed;right:18px;bottom:18px;display:flex;flex-direction:row-reverse;align-items:center;gap:5px;height:34px;box-sizing:border-box;padding:0 4px 0 13px;
        background:#0c0d10;color:#e9e6df;font:500 12px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
        box-shadow:inset 0 0 0 1px #6f6243;
        opacity:0;clip-path:inset(0 0 0 calc(100% - 34px) round 17px);transition:clip-path .34s cubic-bezier(.3,0,.2,1), opacity .2s ease .14s}
      .chip.on{opacity:1;clip-path:inset(0 round 17px);transition:clip-path .5s linear(0, 0.063, 0.207, 0.382, 0.555, 0.706, 0.828, 0.918, 0.98, 1.018, 1.038, 1.046, 1.045, 1.039, 1.031, 1.023, 1.016, 1.009, 1), opacity .12s ease}
      .chip svg{width:24px;height:24px;color:var(--s-acc);flex:none}
      /* Off: no line, and the pill and tint appear without travel. */
      :host([data-motion=off]) .veil.on .line{animation:none;opacity:0}
      :host([data-motion=off]) :is(.veil,.chip,.chip.on){transition:none}
      :host([data-motion=off]) .chip{clip-path:none}
    </style>
    <div class="veil" part="veil"><div class="tint"></div><div class="line"></div></div>
    <div class="chip" role="status" aria-live="polite">${Masks.svg('logo')}<span class="txt">Sentinel is checking these results</span></div>`;
    // The accent chosen in the Windows app (cached by the popup): gold, as above, until there is one.
    if (live) for (const [k, v] of Object.entries({ '--s-rgb': live.rgb, '--s-hi': live.hi, '--s-lite': live.lite, '--s-acc': live.acc })) if (/^[#0-9a-f ]{4,12}$/.test(String(v))) host.style.setProperty(k, v);
    (document.body || document.documentElement).appendChild(host);
    overlay = { host, veil: root.querySelector('.veil'), chip: root.querySelector('.chip'), txt: root.querySelector('.txt') };
    return overlay;
  }

  function scanStarted(count) {
    const o = ensureOverlay();
    o.host.dataset.motion = motionOf(settings.motion);
    scanning++;
    clearTimeout(hideTimer);
    if (!o.veil.classList.contains('on')) shownAt = Date.now();
    o.chip.classList.remove('done');
    o.txt.textContent = `Sentinel is checking ${count} result${count === 1 ? '' : 's'}`;
    o.veil.classList.add('on');
    o.chip.classList.add('on');
  }

  function scanFinished(checked, flagged, locked, device) {
    if (!overlay) return;
    scanning = Math.max(0, scanning - 1);
    checkedTotal += checked;
    if (scanning) return;
    // Long enough to be seen as a sweep, never so long it is in the way.
    const wait = Math.max(0, 900 - (Date.now() - shownAt));
    hideTimer = setTimeout(() => {
      overlay.veil.classList.remove('on');
      overlay.chip.classList.add('done');
      // Said as it is: nothing checked is not "nothing flagged", and a scanner that was not asked is not a clean bill.
      overlay.txt.textContent = locked
        ? 'Sentinel is paused'
        : !checkedTotal ? 'Sentinel could not check these results'
        : device ? `${checkedTotal} checked on this device only${flagged ? `, ${flagged} flagged` : ''}`
        : flagged ? `${checkedTotal} checked, ${flagged} flagged` : `${checkedTotal} result${checkedTotal === 1 ? '' : 's'} checked, nothing flagged`;
      hideTimer = setTimeout(() => overlay.chip.classList.remove('on'), locked ? 600 : 2600);
    }, wait);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function ensurePopover() {
    if (popover) return popover;
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      :host{all:initial;--s-hi:#ecd499;--s-acc:#d6b25a}
      .card{position:fixed;width:340px;max-width:calc(100vw - 24px);background:#15171b;color:#ecebe7;border:1px solid #2e3239;border-radius:16px;
        box-shadow:0 24px 60px rgba(0,0,0,.45);padding:18px 18px 16px;font:13px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
        opacity:0;transform:translateY(6px) scale(.98);transition:opacity .16s ease,transform .16s ease}
      .card.on{opacity:1;transform:none}
      .brand{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;color:var(--s-acc);font-size:10.5px;letter-spacing:.2em;font-weight:700}
      .x{all:unset;cursor:pointer;color:#80868f;font-size:18px;line-height:1;padding:2px 6px;border-radius:6px}.x:hover{color:#fff;background:#23262c}
      .host{font:600 12px/1.4 ui-monospace,Menlo,Consolas,monospace;color:#9aa0a8;margin-bottom:12px;word-break:break-all}
      .threats{display:grid;gap:8px;margin-bottom:12px}
      .t{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:10px;background:#1c1f24;border:1px solid #272a30}
      .t svg{width:22px;height:22px;flex:none}.t b{font-weight:650;font-size:13px}.t span{margin-left:auto;color:#80868f;font-size:11px}
      ul{list-style:none;margin:0 0 12px;padding:0;display:grid;gap:6px}li{display:flex;gap:8px;color:#c7cad0}li:before{content:"";flex:none;width:5px;height:5px;margin-top:7px;border-radius:50%;background:var(--s-acc)}
      .meta{color:#80868f;font-size:11px;margin-bottom:12px}
      .row{display:flex;gap:8px}button.a{all:unset;cursor:pointer;font-weight:600;font-size:12px;padding:8px 12px;border-radius:9px;background:#23262c;color:#ecebe7}
      button.a:hover{background:#2c3037}button.p{background:var(--s-acc);color:#15171b}button.p:hover{background:var(--s-hi)}
    </style><div class="card" role="dialog" hidden></div>`;
    // The card's brand, bullets and button in the accent too, as the veil above.
    if (live) for (const [k, v] of Object.entries({ '--s-hi': live.hi, '--s-acc': live.acc })) if (/^[#0-9a-f ]{4,12}$/.test(String(v))) host.style.setProperty(k, v);
    document.documentElement.appendChild(host);
    popover = { host, card: root.querySelector('.card') };
    document.addEventListener('click', (ev) => { if (!popover.card.hidden && !ev.composedPath().includes(popover.card)) hide(); }, true);
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') hide(); });
    window.addEventListener('scroll', hide, { passive: true });
    return popover;
  }

  function hide() {
    if (!popover || popover.card.hidden) return;
    popover.card.classList.remove('on');
    setTimeout(() => { popover.card.hidden = true; }, 160);
  }

  function showPopover(anchorEl, v) {
    const { card } = ensurePopover();
    const rows = THREATS.filter((t) => v.threats[t]).map((t) => {
      const th = v.threats[t];
      const color = th.badge ? Masks.COLORS[th.badge] : Masks.COLORS.clear;
      return `<div class="t" style="color:${color}">${Masks.svg(t)}<b>${esc(th.label)}</b><span>${th.score}/100</span></div>`;
    }).join('');
    card.innerHTML = `
      <div class="brand">SENTINEL<button class="x" aria-label="Close">&times;</button></div>
      <div class="host">${esc(v.host)}</div>
      <div class="threats">${rows}</div>
      <ul>${(v.reasons || []).slice(0, 4).map((r) => `<li>${esc(r.text)}</li>`).join('') || '<li>No specific warning signs</li>'}</ul>
      <div class="meta">${v.researched ? 'Researched' : 'Checklist'} &middot; ${v.checklist ? `${v.checklist.failed + v.checklist.warned} of ${v.checklist.total} checks raised concerns` : 'confirmed threat list'}</div>
      <div class="row"><button class="a p" data-act="report">Report</button><button class="a" data-act="trust">Trust this site</button></div>`;
    card.hidden = false;
    const r = anchorEl.getBoundingClientRect();
    card.style.left = `${Math.max(12, Math.min(r.left, innerWidth - 352))}px`;
    card.style.top = `${r.bottom + 330 > innerHeight ? Math.max(12, r.top - 340) : r.bottom + 8}px`;
    requestAnimationFrame(() => card.classList.add('on'));

    card.querySelector('.x').onclick = hide;
    card.querySelector('[data-act="report"]').onclick = async (ev) => {
      ev.target.textContent = 'Reporting...';
      const res = await send({ type: 'report', url: v.url, category: 'phishing' });
      ev.target.textContent = res.ok ? 'Reported' : (res.error || 'Could not report');
    };
    card.querySelector('[data-act="trust"]').onclick = async (ev) => {
      const res = await send({ type: 'override', url: v.url, action: 'allow' });
      if (!res.ok) { ev.target.textContent = res.error || 'Sign in first'; return; }
      known.delete(v.requested || v.url);
      for (const a of byUrl.get(v.requested || v.url) || []) {
        const heading = headingOf(a);
        const group = heading.querySelector(':scope > .sentinel-masks');
        if (group) group.remove();
        heading.classList.remove('sentinel-fit');
      }
      hide();
    };
  }

  /* ------------------------------------------------------- collection */

  function collect() {
    const anchors = new Set();
    if (engine.titles) {
      for (const node of document.querySelectorAll(engine.titles)) {
        const a = node.tagName === 'A' ? node : (node.closest('a[href]') || node.querySelector('a[href]'));
        if (a) anchors.add(a);
      }
    }
    if (!anchors.size) {
      for (const h of document.querySelectorAll('h2 a[href], h3 a[href], a[href] h2, a[href] h3')) {
        anchors.add(h.tagName === 'A' ? h : h.closest('a[href]'));
      }
    }
    const again = [];
    for (const a of anchors) {
      if (!a || seen.has(a)) continue;
      seen.add(a);
      const url = realUrl(a.getAttribute('href'), a);
      if (!isResult(a, url)) continue;
      if (!byUrl.has(url)) byUrl.set(url, []);
      byUrl.get(url).push(a);
      anchorUrl.set(a, url);
      // A result drawn again after its verdict came (Bing redraws its results a moment after loading): the same
      // address is not asked about twice, so the new link gets the verdict it already has.
      if (known.has(url)) again.push([a, known.get(url)]);
      else nearView.observe(a);
    }
    if (again.length) place(again);
  }

  // Only check results that are on screen or about to be: long result pages and
  // infinite scroll don't spend live-scanning time on links nobody looks at.
  const anchorUrl = new WeakMap();
  const requested = new Set();
  const nearView = new IntersectionObserver((entries) => {
    let added = false;
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      nearView.unobserve(e.target);
      const url = anchorUrl.get(e.target);
      if (url && !requested.has(url)) { requested.add(url); queue.push(url); added = true; }
    }
    if (added) {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 60);   // batch results that appear together
    }
  }, { rootMargin: '900px 0px' });
  let flushTimer;

  // Live hours are only spent while this tab is the one being looked at.
  const inUse = () => document.visibilityState === 'visible' && document.hasFocus();

  function send(message) {
    if (!inUse() && message && message.type && message.type.startsWith('live-')) return Promise.resolve({ ok: false, locked: 'inactive' });
    return new Promise((resolve) => {
      try {
        Promise.resolve(ext.runtime.sendMessage(message)).then((res) => resolve(res || { ok: false }), () => resolve({ ok: false, error: 'Sentinel is restarting' }));
      } catch { resolve({ ok: false }); }
    });
  }

  const known = new Map();                 // url -> its latest verdict
  function apply(verdicts) {
    for (const [url, verdict] of Object.entries(verdicts || {})) if (verdict && verdict.ok) known.set(url, verdict);
    const todo = [];
    for (const [url, verdict] of Object.entries(verdicts || {})) {
      for (const a of byUrl.get(url) || []) if (a.isConnected) todo.push([a, verdict]);
    }
    todo.sort((x, y) => x[0].getBoundingClientRect().top - y[0].getBoundingClientRect().top);
    place(todo);
    todo.forEach(([a], i) => {
      const group = headingOf(a).querySelector(':scope > .sentinel-masks');
      if (group) group.style.setProperty('--sentinel-delay', `${Math.min(i, 9) * 32}ms`);
    });
  }

  // Marks never add a line to a title. One that would push a title onto another line (live Bing, run 44430566186: a
  // one-line title; and a two-line one onto a third) makes the title give its last letters to an ellipsis instead
  // (sentinel.css .sentinel-fit). Measured in one read before the marks go in and one after, not once per mark.
  function place(pairs) {
    const before = pairs.map(([a]) => {
      const h = headingOf(a);
      const cs = getComputedStyle(h);
      return [h, h.getBoundingClientRect().height, parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2];
    });
    for (const [a, verdict] of pairs) attach(a, verdict);
    // A title already fitted keeps its fit, with room for the marks it has now. offsetWidth: the width before the
    // marks' entrance scales them.
    const grown = before.filter(([h, was]) => h.classList.contains('sentinel-fit') || h.getBoundingClientRect().height > was + 1)
      .map(([h, was, line]) => { const g = h.querySelector(':scope > .sentinel-masks'); return [h, g ? g.offsetWidth + 8 : 0, was, line]; });
    for (const [h, room, was, line] of grown) {
      h.style.setProperty('--sentinel-fit', `${Math.ceil(room)}px`);
      // More than one line: it keeps the lines it had, the last ending in the ellipsis, the marks standing on that line.
      const lines = Math.round(was / line);
      if (lines > 1 && !h.classList.contains('sentinel-fit')) { h.style.setProperty('--sentinel-lines', String(lines)); h.style.setProperty('--sentinel-line', `${line}px`); h.classList.add('sentinel-fit--lines'); }
      h.classList.add('sentinel-fit');
    }
    beatSoon();
  }

  let queue = [];
  let busy = false;
  const tries = new Map();                 // url -> times asked without an answer
  async function flush() {
    if (busy || !queue.length || !settings.enabled) return;
    busy = true;
    const urls = queue.splice(0, 30);
    // Hidden or unfocused tab: send() refuses, nothing is scanned, no hours are spent, no overlay.
    const show = settings.scanOverlay && inUse();
    if (show) scanStarted(urls.length);
    let flagged = 0;
    let checked = 0;
    let locked = false;
    let device = false;
    let retry = false;
    try {
      const quick = await send({ type: 'live-batch', urls, phase: 'quick' });
      // Not looked at yet (opened in the background): kept for when it is, or a tab opened behind another never got its marks.
      if (quick.locked === 'inactive') { queue = urls.concat(queue); waiting = true; return; }
      if (quick.locked) { queue = []; locked = true; return; }
      apply(quick.verdicts);
      // The worker was stopped or restarting as the message went (the browser puts an MV3 worker to sleep), or the
      // scanner failed: nothing came back for these, and they are never asked again unless asked here. Up to 3 tries.
      const missed = urls.filter((u) => !known.has(u) && (tries.get(u) || 0) < 3);
      for (const u of missed) tries.set(u, (tries.get(u) || 0) + 1);
      if (missed.length) { queue = missed.concat(queue); retry = true; }
      device = Boolean(quick.device);
      for (const v of Object.values(quick.verdicts || {})) { if (v && v.ok) { checked++; if (v.overall && v.overall.badge) flagged++; } }
      // Delicate scanning (Pro and up): follow up with researched verdicts, which may raise or clear masks.
      send({ type: 'live-batch', urls, phase: 'research' }).then((r) => { if (r.ok && !r.locked) apply(r.verdicts); });
    } finally {
      if (show) scanFinished(checked, flagged, locked, device);
      busy = false;
      if (queue.length && !waiting) setTimeout(flush, retry ? 800 : 50);
    }
  }

  // Masks are filled in as soon as the tab is looked at again.
  let waiting = false;
  const looked = () => { if (waiting && inUse()) { waiting = false; setTimeout(flush, 50); } schedule(50); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { looked(); beat(); } });
  window.addEventListener('focus', looked);

  let timer;
  function schedule(delay = 300) {
    clearTimeout(timer);
    timer = setTimeout(collect, delay);
  }

  Promise.all([SentinelStore.get(DEFAULTS), Promise.resolve(ext.storage.local.get('look')).catch(() => ({}))]).then(([stored, cached]) => {
    settings = { ...DEFAULTS, ...(stored || {}) };
    const look = cached && cached.look;
    if (look) { live = look.live || null; Masks.setMetal(look.metal); }
    if (!settings.enabled) return;
    schedule(0);
    listenForTips();
    new MutationObserver(() => schedule()).observe(document.body, { childList: true, subtree: true });
  });
  ext.storage.onChanged.addListener((changes, area) => {
    Object.assign(settings, SentinelStore.changed(changes, area, DEFAULTS));
  });
})();
