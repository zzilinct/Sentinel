/**
 * Sentinel Companion - hover a link, anywhere.
 *
 * Rest the pointer on a link for about half a second and a small mask appears
 * beside it with what Sentinel knows about where it leads, before you click.
 * The address is read from the link itself, through the redirect wrappers
 * sites put around links (Google's /url?q=, Facebook's l.php, Outlook's safe
 * links). Its words go along (not from a private window) so a link that shows
 * one site and opens another is caught. The worker answers from its cache and Sentinel's threat list first,
 * and asks the fast check only when live scanning is available, as it does for
 * search results. Nothing is added to the page: the mask is drawn in a closed
 * shadow root and never takes a click.
 */
(() => {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
  if (window.__sentinelHover) return;
  window.__sentinelHover = true;

  const Masks = (globalThis.SentinelMasks || window.SentinelMasks);
  const DWELL_MS = 500;
  const RANK = { yellow: 1, orange: 2, red: 3 };
  const THREATS = ['scam', 'virus', 'malware'];
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v6c0 4.4 3 8 7 9 4-1 7-4.6 7-9V6Z"/><path d="m9 12 2.2 2.2L15 10.5"/></svg>';

  /* ------------------------------------------------------------- urls */

  // Where a link really leads: the address inside a site's redirect wrapper, or the link itself.
  function realUrl(href, base) {
    let u;
    try { u = new URL(href, base); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname;
    let inner = null;
    if (/(^|\.)google\.[a-z.]+$/.test(host) && u.pathname === '/url') inner = u.searchParams.get('q') || u.searchParams.get('url');
    else if (/(^|\.)facebook\.com$/.test(host) && u.pathname === '/l.php') inner = u.searchParams.get('u');
    else if (/(^|\.)safelinks\.protection\.outlook\.com$/.test(host)) inner = u.searchParams.get('url');
    else if (/(^|\.)duckduckgo\.com$/.test(host) && u.pathname.startsWith('/l/')) inner = u.searchParams.get('uddg');
    if (inner) {
      try { const t = new URL(inner); if (/^https?:$/.test(t.protocol)) return t.href; } catch { /* keep the wrapper */ }
    }
    return u.href;
  }

  /* -------------------------------------------------------------- tip */

  let tip = null;
  function ensureTip() {
    if (tip) return tip;
    const host = document.createElement('div');
    host.setAttribute('data-sentinel-hover', '');
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      :host{all:initial}
      .tip{position:fixed;display:flex;align-items:flex-start;gap:9px;max-width:300px;padding:8px 12px 9px 9px;border-radius:10px;pointer-events:none;
        background:#0c0d10;color:#ecebe7;font:500 12.5px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
        box-shadow:0 10px 30px rgba(0,0,0,.35), inset 0 0 0 1px color-mix(in srgb, var(--c) 55%, transparent);
        opacity:0;transform:translateY(4px) scale(.96);transition:opacity .16s ease, transform .2s cubic-bezier(.2,1.4,.4,1)}
      .tip.on{opacity:1;transform:none}
      .tip svg{width:18px;height:18px;flex:none;margin-top:1px;color:var(--c)}
      .tip div{display:grid;gap:2px;min-width:0}
      .tip b{font-weight:650;color:var(--c)}
      .tip p{margin:0;color:#d6d3cb;overflow-wrap:anywhere}
      .tip span{color:#9aa0a8;font-size:11.5px;overflow-wrap:anywhere}
      @media (prefers-color-scheme: light){
        .tip{background:#fbf8f1;color:#1d1c19;box-shadow:0 10px 30px rgba(40,30,10,.16), inset 0 0 0 1px color-mix(in srgb, var(--c) 70%, #0000)}
        .tip b{color:color-mix(in srgb, var(--c) 45%, #1d1c19)}.tip p{color:#36332d}.tip span{color:#6b665c}
        .tip[data-status=yellow] b{color:#645e53}
        .tip[data-status=yellow] path{stroke:#645e53;stroke-width:2px;stroke-linejoin:round;paint-order:stroke;vector-effect:non-scaling-stroke}}
      :host([data-motion=off]) .tip{transition:none;transform:none}
    </style><div class="tip" role="status" aria-live="polite"></div>`;
    document.documentElement.appendChild(host);
    tip = { host, el: root.querySelector('.tip') };
    return tip;
  }

  // Faded out, then emptied, so nothing of it is left in the page's text.
  function hide() {
    if (!tip) return;
    const { el } = tip;
    el.classList.remove('on');
    clearTimeout(tip.clear);
    tip.clear = setTimeout(() => { if (!el.classList.contains('on')) { el.textContent = ''; delete el.dataset.verdict; } }, 200);
  }

  function show(anchor, verdict) {
    if (!anchor.isConnected || anchor !== current) return;
    const shown = THREATS.filter((t) => verdict.threats[t] && verdict.threats[t].badge && Masks.shows(settings.marksLevel, verdict.threats[t].badge));
    if (!shown.length && !Masks.shows(settings.marksLevel, null)) return;
    const worst = shown.sort((a, b) => RANK[verdict.threats[b].badge] - RANK[verdict.threats[a].badge])[0];
    paint(anchor, lineFor(verdict, worst));
  }

  // What the tip says for one threat of a verdict: the severity in words (never colour alone) with the label, and for
  // a flagged site why, in the plain sentence the Windows app's overlay shows too (masks.js reasonLine). A link with
  // nothing found gets no reason, only that, and where it leads.
  function lineFor(verdict, threat) {
    const t = threat && verdict.threats && verdict.threats[threat];
    const host = verdict.host || '';
    if (!t || !t.badge) {
      // A note ("Nothing conclusive") has something to say, so it never reads as nothing found.
      if (verdict.overall && verdict.overall.level === 'caution' && (verdict.reasons || []).length) return { key: 'clear', color: Masks.COLORS.clear, icon: CHECK, head: verdict.overall.label, reason: Masks.reasonLine(verdict.reasons, threat), host };
      return { key: 'clear', color: Masks.COLORS.clear, icon: CHECK, head: verdict.device ? 'Checked on this device only' : verdict.knowledge && verdict.knowledge.trusted ? 'A verified site' : 'No warning signs found', reason: '', host };
    }
    return { key: `${threat}:${t.badge}`, status: t.badge, color: Masks.COLORS[t.badge], icon: Masks.svg(threat), head: `${Masks.SEVERITY[t.badge] || 'Caution'}: ${t.label}`, reason: Masks.reasonLine(verdict.reasons, threat), host };
  }

  // Text goes in with textContent: a host name and a reason can carry a page's own words.
  // Quiet for a mark whose own name already carries these words, so a screen reader does not hear them twice.
  function paint(anchor, line, quiet) {
    const { el } = ensureTip();
    clearTimeout(tip.clear);
    el.setAttribute('aria-live', quiet ? 'off' : 'polite');
    el.style.setProperty('--c', line.color);
    el.dataset.verdict = line.key;
    // Named, as the app names it (sentinel.css data-status): on light pages caution's words are its ink, not yellow,
    // and its mask is the yellow edged in that ink (look.js CAUTION_INK).
    if (line.status) el.dataset.status = line.status; else delete el.dataset.status;
    el.innerHTML = `${line.icon}<div><b></b>${line.reason ? '<p></p>' : ''}<span></span></div>`;
    el.querySelector('b').textContent = line.head;
    if (line.reason) el.querySelector('p').textContent = line.reason;
    el.querySelector('span').textContent = line.host;
    el.setAttribute('aria-label', `Sentinel: ${[line.head, line.reason].filter(Boolean).join('. ')}`);
    // Beside the end of the link's last line; above it when there is no room to the right or below.
    const rects = anchor.getClientRects();
    const r = rects.length ? rects[rects.length - 1] : anchor.getBoundingClientRect();
    el.style.left = '0px';
    el.style.top = '0px';
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = r.right + 8 + w <= innerWidth ? r.right + 8 : Math.max(8, Math.min(r.left, innerWidth - w - 8));
    const top = r.right + 8 + w <= innerWidth ? r.top + (r.height - h) / 2 : (r.bottom + 6 + h <= innerHeight ? r.bottom + 6 : r.top - h - 6);
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.max(4, top))}px`;
    tip.host.dataset.motion = motionOf(settings.motion);
    requestAnimationFrame(() => el.classList.add('on'));
  }
  // The search results' marks (serp.js) explain themselves in this same tip.
  window.__sentinelTip = { lineFor, paint, hide };

  /* ------------------------------------------------------------ hover */

  const DEFAULTS = { enabled: true, marksLevel: 'all', motion: 'full' };
  // Motion, from the companion's settings (Full, Calm or Off); the system asking for less motion is Off. The shadow
  // styles below read it from :host([data-motion]).
  const motionOf = (m) => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : m === 'calm' || m === 'off' ? m : 'full');
  let settings = DEFAULTS;
  const verdicts = new Map();     // url -> verdict, for this page
  let current = null;
  let timer = null;

  const inUse = () => document.visibilityState === 'visible' && document.hasFocus();

  function send(message) {
    return new Promise((resolve) => {
      try {
        Promise.resolve(ext.runtime.sendMessage(message)).then((res) => resolve(res || { ok: false }), () => resolve({ ok: false }));
      } catch { resolve({ ok: false }); }
    });
  }

  async function look(anchor) {
    // Search results already wear their marks (serp.js).
    if (window.__sentinelSerp || !inUse()) return;
    const url = realUrl(anchor.getAttribute('href'), location.href);
    if (!url) return;
    // A link within the site you are on: the page itself was checked when it opened.
    if (new URL(url).hostname === location.hostname) return;
    // What the link shows (its words, as a person reads them): a link that shows one site and opens another is
    // flagged by the scanner. Only words that could name a site go: an address, or a few words.
    const shown = String(anchor.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const text = /\w\.\w/.test(shown) || (shown && shown.split(' ').length <= 5) ? shown : '';
    const key = `${url}\n${text}`;
    let verdict = verdicts.get(key);
    if (!verdict) {
      const res = await send({ type: 'hover-check', url, text });
      verdict = res && res.ok && res.verdict && res.verdict.ok ? res.verdict : null;
      if (!verdict) return;
      if (verdicts.size > 500) verdicts.clear();
      verdicts.set(key, verdict);
    }
    show(anchor, verdict);
  }

  function onOver(ev) {
    const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (a === current) return;
    clearTimeout(timer);
    hide();
    current = a;
    if (a) timer = setTimeout(() => look(a), DWELL_MS);
  }
  function onOut(ev) {
    if (!current || (ev.relatedTarget && current.contains(ev.relatedTarget))) return;
    clearTimeout(timer);
    hide();
    current = null;
  }
  function reset() { clearTimeout(timer); hide(); current = null; }
  const onKey = (ev) => { if (ev.key === 'Escape') reset(); };

  let on = false;
  function toggle(want) {
    if (want === on) return;
    on = want;
    const method = want ? 'addEventListener' : 'removeEventListener';
    document[method]('pointerover', onOver, true);
    document[method]('pointerout', onOut, true);
    document[method]('keydown', onKey, true);
    window[method]('scroll', reset, { capture: true, passive: true });
    if (!want) reset();
  }

  // Nothing at all is listened to on a page while the companion is off.
  SentinelStore.get(DEFAULTS).then((stored) => {
    settings = { ...DEFAULTS, ...(stored || {}) };
    toggle(Boolean(settings.enabled));
  });
  ext.storage.onChanged.addListener((changes, area) => {
    const got = SentinelStore.changed(changes, area, DEFAULTS);
    if (!got) return;
    Object.assign(settings, got);
    if ('enabled' in got) toggle(Boolean(settings.enabled));
  });
})();
