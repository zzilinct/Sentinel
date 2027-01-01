/**
 * The companion's warning over an open page, shared by the notes in the corner (guard.js, typed.js), the password
 * alarm (pwalarm.js) and the pasted-command guard (clipguard.js). Its inside is a closed shadow root, which the page
 * cannot restyle or press, it takes the keyboard while it is up (focus moves in, Tab stays inside), and it ignores
 * clicks a script made. It stands in the browser's top layer, above everything the page draws.
 *
 * The page shares its document with the warning, so it can still take the warning's box away or open something over it.
 * That cannot be prevented, only answered: the warning looks at itself four times a second and puts itself back, a few
 * times, and then says so (gone), for the worker to close the page. What a page does inside a closed shadow root of its
 * own, or in the page's own world (where clipguard.js runs), can still get past that; the toolbar button it cannot reach.
 *
 * Loaded into the companion's own world for the first ones and into the page's world for the last (clipguard.js
 * must wrap the page's clipboard calls), so it keeps what it needs from the page's world before any page script runs.
 *
 *   SentinelAlarm.show({ accent, icon, title, chip, verdict, lead, steps, ordered, buttons, extra, link, foot,
 *                        small, escape }) -> { $, close }
 *     buttons  [{ text, kind: 'go' | 'quiet' | '', cls, on(ev, ctl) }], the first 'go' one gets the focus
 *     icon     the name of one of masks.js's own signs ('scam')
 *     extra    { cls, words: [text or { b: text }], buttons: [{ text, cls }] }: a box after the buttons, hidden at first
 *              (the password alarm's "are you sure"); its words are escaped like all others
 *     link     { href, text }: opened in a new tab, the recovery guide
 *     small    a notice in the corner instead of a full-screen block; it does not take the focus
 *     mask     the 3D mask's address: the block page's own layout (mask, one title, one sentence, one action), one
 *              dark treatment that reads over any site
 *     fold     { summary, buttons, link }: folded under a "why", as on the block page
 *     escape   what the Escape key does; without it, Escape does nothing
 *     gone     called when the page kept taking the warning away
 */
(() => {
  'use strict';
  if (globalThis.SentinelAlarm) return;
  const attach = Element.prototype.attachShadow;
  // Motion, from the companion's settings (Full, Calm or Off); the system asking for less motion is Off. The styles read
  // it from :host([data-motion]). Read when the first warning on a page is drawn, never before: this runs in every frame.
  let motion = null;
  const motionOf = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : motion === 'calm' || motion === 'off' ? motion : 'full');
  function readMotion(host) {
    host.dataset.motion = motionOf();
    if (motion) return;
    motion = 'full';
    try {
      const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
      // lib/store.js, loaded before this by the manifest (absent in the page's own world: Full).
      const S = globalThis.SentinelStore, want = { motion: 'full' };
      S.get(want).then((s) => { motion = (s && s.motion) || 'full'; host.dataset.motion = motionOf(); }, () => {});
      // Changed on the settings page while this page is open: the next warning follows it.
      ext.storage.onChanged.addListener((changes, area) => { const got = S.changed(changes, area, want); if (got) motion = got.motion || 'full'; });
    } catch { /* a page without the companion's storage: Full */ }
  }
  const make = Document.prototype.createElement;
  const LOOK_MS = 250, PUT_BACK = 5;   // how often the warning looks at itself, and how many times it puts itself back
  const every = globalThis.setInterval, stop = globalThis.clearInterval;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** "Take me back to safety": the page before this one, or a blank page. */
  function leave() {
    if (history.length > 1) history.back(); else location.replace('about:blank');
  }

  function css(accent, small) {
    // The chosen colour's action, focus ring and links (tone), or gold's own when none was chosen.
    const t = tone || { acc: '#d6b25a', hi: '#e2c47f', foot: '#c9a64e' };
    const goGrad = tone ? `${t.hi} 0%,${t.acc} 34%,${t.acc} 62%,${t.hi} 100%` : '#efd79c 0%,#d6b066 34%,#b88e3d 62%,#e2c47f 100%';
    const goGlow = tone ? `rgb(${t.rgb} / .8)` : 'rgba(212,174,99,.8)';
    return `
      :host{all:initial}
      /* A flex row with an auto margin centres the panel, and a panel taller than the window scrolls from its top
         instead of being cut at both ends (a phone-width or short window). */
      .wrap{position:fixed;inset:0;display:flex;margin:0;border:0;width:auto;height:auto;max-width:none;max-height:none;padding:24px;overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;
        background:rgba(9,10,12,.96);font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#ecebe7;animation:f .25s ease}
      .wrap.small{inset:auto 18px 18px auto;display:block;padding:0;background:none;max-width:calc(100vw - 36px);max-height:calc(100vh - 36px)}
      .wrap::backdrop{display:none}
      @keyframes f{from{opacity:0}to{opacity:1}}
      .panel{width:min(560px,100%);margin:auto;box-sizing:border-box;background:#131519;border:1px solid #2a2d33;border-radius:22px;padding:36px 36px 28px;box-shadow:0 40px 100px rgba(0,0,0,.6);animation:r .35s cubic-bezier(.2,.8,.2,1)}
      .small .panel{width:380px;max-width:100%;background:#0c0d10;border:1px solid ${accent}6b;border-radius:18px;padding:18px 18px 14px;box-shadow:0 20px 50px rgba(0,0,0,.5);
        animation:isl .62s linear(0, 0.063, 0.207, 0.382, 0.555, 0.706, 0.828, 0.918, 0.98, 1.018, 1.038, 1.046, 1.045, 1.039, 1.031, 1.023, 1.016, 1.009, 1) backwards}
      @keyframes r{from{transform:translateY(14px) scale(.98);opacity:0}to{transform:none;opacity:1}}
      /* A corner note opens the way the companion's corner pill and the Windows app's island do, out of a 34 px mask. */
      @keyframes isl{from{clip-path:inset(calc(100% - 34px) 0 0 calc(100% - 34px) round 17px)}to{clip-path:inset(0 round 18px)}}
      :host([data-motion=off]) :is(.wrap,.panel,.small .panel){animation:f .25s ease}
      .ring{width:64px;height:64px;border-radius:18px;display:grid;place-items:center;background:${accent}1f;box-shadow:inset 0 0 0 1px ${accent}66;color:${accent};margin-bottom:20px}
      .ring svg{width:38px;height:38px}
      h1{font-size:26px;line-height:1.2;letter-spacing:-.02em;margin:0 0 10px;font-weight:700}
      .small h1{font-size:16px;margin:0 0 8px}
      .chip{display:inline-block;font:600 13px ui-monospace,Menlo,Consolas,monospace;color:#b3b8bf;background:#1b1e23;border:1px solid #2a2d33;padding:6px 10px;border-radius:9px;margin-bottom:18px;word-break:break-all}
      .small .chip{font-size:12px;padding:4px 8px;margin-bottom:10px}
      .verdict{color:${accent};font-weight:650;margin:0 0 12px}
      p{margin:0 0 14px;color:#c7cad0}
      .small p{font-size:13.5px;margin:0 0 12px}
      .small ol,.small ul{font-size:13.5px;margin-bottom:14px}
      ol,ul{margin:0 0 24px;padding-left:20px;display:grid;gap:8px;color:#c7cad0}
      ul{padding:0;list-style:none}
      ul li{display:flex;gap:10px}ul li:before{content:"";flex:none;width:6px;height:6px;margin-top:9px;border-radius:50%;background:${accent}}
      .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
      button{all:unset;cursor:pointer;overflow-wrap:anywhere;font-weight:650;font-size:14px;padding:12px 18px;border-radius:12px;background:#1f2227;color:#ecebe7}
      .small button{font-size:13px;padding:8px 12px;border-radius:10px}
      button:hover{background:#272a30}
      button:focus-visible,a:focus-visible{outline:2px solid ${t.acc};outline-offset:2px}
      .go{background:${t.acc};color:#131519}.go:hover{background:${t.hi}}
      .quiet{background:none;color:#80868f;text-decoration:underline;padding:12px 6px}.quiet:hover{background:none;color:#c7cad0}
      .small .quiet{padding:8px 4px}
      .sure{margin:16px 0 0;padding:14px 16px;border-radius:12px;background:#1b1e23;color:#c7cad0}
      .sure[hidden]{display:none}
      .help{margin:18px 0 0;font-size:13.5px}
      .help a{color:${t.acc};text-decoration:underline}
      .foot{margin-top:24px;padding-top:16px;border-top:1px solid #23262b;display:flex;justify-content:space-between;gap:12px;color:#6e747c;font-size:12px}
      .small .foot{margin-top:12px;padding-top:10px}
      .foot b{color:${t.foot || t.acc};letter-spacing:.22em;font-size:11px}
      /* The block page's language over a page that stays: its mask lit in the colour of what was found, a serif title,
         one sentence, one gold action, the rest folded. One dark treatment, which reads over a light site or a dark one. */
      .brand.wrap{background:rgba(8,9,11,.9)}
      .brand .panel{width:min(760px,100%);display:grid;grid-template-columns:minmax(0,190px) minmax(0,1fr);gap:8px 40px;align-items:center;
        padding:40px 44px;background:#0b0c0f;border:1px solid rgba(255,255,255,.08);border-radius:26px;box-shadow:0 50px 120px rgba(0,0,0,.7)}
      .brand .mask{grid-row:1 / span 2;display:grid;place-items:center;background:radial-gradient(closest-side,${accent}38,transparent)}
      .brand .mask img{display:block;width:100%;height:auto;filter:drop-shadow(0 22px 26px rgba(0,0,0,.55));animation:settle .72s linear(0, 0.063, 0.207, 0.382, 0.555, 0.706, 0.828, 0.918, 0.98, 1.018, 1.038, 1.046, 1.045, 1.039, 1.031, 1.023, 1.016, 1.009, 1) backwards}
      @keyframes settle{from{transform:translateY(12px) scale(.94)}}
      .brand h1{font:400 34px/1.12 Newsreader,"Iowan Old Style","Palatino Linotype",Georgia,serif;letter-spacing:-.01em;margin:0 0 12px;color:#efece5}
      .brand .chip{background:none;border:0;padding:0;margin:0 0 14px;color:#b9b6ae;font-weight:500}
      .brand #d p{font-size:17px;line-height:1.5;color:#efece5;margin:0}
      .brand ul{margin:10px 0 0;color:#b9b6ae}.brand ul li:before{display:none}.brand ul li{display:block}
      .brand .row{margin-top:26px}
      .brand .go{background:linear-gradient(180deg,${goGrad}) 0 0/100% 240%;color:#16130b;padding:14px 24px;border-radius:13px;
        box-shadow:inset 0 1px 0 rgba(255,255,255,.45),0 12px 26px -14px ${goGlow};transition:background-position .5s ease}
      .brand .go:hover{background-position:0 100%}
      .brand .more{margin-top:20px;color:#b9b6ae;font-size:14px}
      .brand .more summary{cursor:pointer;width:fit-content;padding:6px 0;border-radius:4px}.brand .more summary:hover{color:#efece5}
      .brand .more summary:focus-visible{outline:2px solid ${t.acc};outline-offset:2px}
      .brand .more .row{margin-top:10px;gap:8px 22px}
      .brand .more .help{margin:10px 0 0}
      .brand .foot{display:none}
      :host([data-motion=off]) .brand .mask img{animation:none}
      @media (max-width:640px){
        .brand .panel{display:block;padding:26px 22px 22px}
        .brand .mask{justify-items:start;width:84px;margin-bottom:16px;background:radial-gradient(closest-side at 40px 50%,${accent}38,transparent)}
        .brand h1{font-size:28px}
        .brand .row .go{flex:1 1 100%;text-align:center}
      }
      @media (max-width:480px){
        .wrap{padding:12px}
        .panel{padding:24px 20px 20px;border-radius:18px}
        .ring{width:52px;height:52px;border-radius:15px;margin-bottom:14px}.ring svg{width:30px;height:30px}
        h1{font-size:22px}
        .foot{flex-wrap:wrap;margin-top:18px}
      }`;
  }

  let shown = null;
  // 'calm' (a note, not a warning) is the accent the Windows app chose, as the popup keeps it (popup.js); gold until
  // there is one, and in the page's own world, which cannot read the companion's storage.
  let calm = '#d6b25a';
  // The same colour for the action, the focus ring and the links (css()): null keeps gold's own.
  let tone = null;
  // The page's own world (the pasted-command guard, clipguard.js) cannot read the companion's storage. As its warning is
  // drawn, its copy of this file asks for the colour with an event on the warning's own box; the companion's copy
  // answers by writing it on that box alone, and the page's copy reads it and takes it off again at once. Nothing is
  // kept on the page: a page learns the colour only by asking for it itself, and only while the person is pressing or
  // typing on it (the moment a copied command is caught), never from <html> on every page. Only a colour crosses,
  // checked as one, so a page can change nothing but the alarm's own colour.
  const ASK = 'sentinel:tone';
  const TONE = '--sentinel-tone';
  const Ask = globalThis.CustomEvent, dispatch = EventTarget.prototype.dispatchEvent;
  const style = CSSStyleDeclaration.prototype, getProp = style.getPropertyValue, setProp = style.setProperty, dropProp = style.removeProperty;
  const toneOf = (v) => { const m = /^(#[0-9a-f]{6}) (#[0-9a-f]{6}) (\d{1,3} \d{1,3} \d{1,3})$/.exec(String(v || '').trim()); return m ? { acc: m[1], hi: m[2], rgb: m[3] } : null; };
  let own = false;
  let guard = false;
  try {
    const store = (globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome || {}).storage;
    own = Boolean(store);
    if (store) Promise.all([Promise.resolve(store.local.get('look')), globalThis.SentinelStore ? globalThis.SentinelStore.get({ commandGuard: true }).catch(() => ({})) : {}]).then(([r, set]) => {
      const l = (r && r.look && r.look.live) || {};
      const hex = (v) => /^#[0-9a-f]{6}$/.test(v || '');
      guard = Boolean(set && set.commandGuard !== false);
      if (!hex(l.acc)) return;
      calm = l.acc;
      if (l.acc !== '#d6b25a' && hex(l.hi) && /^\d{1,3} \d{1,3} \d{1,3}$/.test(l.rgb || '')) tone = { acc: l.acc, hi: l.hi, rgb: l.rgb };
    }, () => {});
    // The answer: on the asking box only, only with the guard on, only while the person is acting on the page.
    if (store) globalThis.addEventListener(ASK, (ev) => {
      const box = ev.target;
      const acting = !globalThis.navigator || !navigator.userActivation || navigator.userActivation.isActive;
      if (!tone || !guard || !acting || !box || !box.style || box === document.documentElement || box === document.body) return;
      setProp.call(box.style, TONE, `${tone.acc} ${tone.hi} ${tone.rgb}`);
    }, true);
  } catch { /* gold */ }
  /** In the page's world: the colour, asked for on the warning's box as it is drawn, then taken off it again. */
  function pageTone(host) {
    if (own || tone) return;
    const at = document.documentElement || document;
    at.appendChild(host);
    dispatch.call(host, new Ask(ASK, { bubbles: true }));
    const t = toneOf(getProp.call(host.style, TONE));
    dropProp.call(host.style, TONE);
    if (t) { tone = t; calm = t.acc; }
  }

  function show(o) {
    if (shown) shown.close();
    const before = document.activeElement;
    const host = make.call(document, 'div');
    host.style.cssText = `all:initial!important;position:fixed!important;${o.small ? '' : 'inset:0!important;'}z-index:2147483647!important;`;
    readMotion(host);
    pageTone(host);
    const styled = host.getAttribute('style');
    const accent = o.accent === 'calm' ? calm : o.accent || '#e5484d';
    const root = attach.call(host, { mode: 'closed' });
    const list = (o.steps || []).map((s) => `<li>${esc(s)}</li>`).join('');
    // The folded buttons are numbered after the open ones: one list, one click handler.
    const fold = o.fold || null;
    const buttons = [...(o.buttons || []), ...((fold && fold.buttons) || [])];
    const button = (b, i) => `<button type="button" data-i="${i}" class="${esc(b.kind || '')} ${esc(b.cls || '')}">${esc(b.text)}</button>`;
    const open = o.buttons || [];
    const signs = o.icon && globalThis.SentinelMasks;
    const more = o.extra && `<div class="${esc(o.extra.cls)}" hidden>
          <p>${o.extra.words.map((w) => (w.b === undefined ? esc(w) : `<b>${esc(w.b)}</b>`)).join('')}</p>
          <div class="row">${o.extra.buttons.map((b) => `<button type="button" class="${esc(b.cls)}">${esc(b.text)}</button>`).join('')}</div>
        </div>`;
    // A modal dialog and a popover, the two ways into the top layer. Inside the closed root, where the page cannot close them.
    const [tag, top] = o.small ? ['div', ':popover-open'] : ['dialog', ':modal'];
    const role = o.small ? 'popover="manual" role="alert"' : 'role="alertdialog" aria-modal="true" aria-labelledby="t" aria-describedby="d"';
    root.innerHTML = `<style>${css(accent, o.small)}</style>
      <${tag} class="wrap${o.small ? ' small' : ''}${o.mask ? ' brand' : ''}" ${role}>
        <div class="panel">
          ${o.mask ? `<div class="mask"><img src="${esc(o.mask)}" alt=""></div>` : signs ? `<div class="ring">${signs.svg(o.icon)}</div>` : ''}
          <div class="words">
          <h1 id="t">${esc(o.title)}</h1>
          ${o.chip ? `<div class="chip">${esc(o.chip)}</div>` : ''}
          ${o.verdict ? `<p class="verdict">Sentinel: ${esc(o.verdict)}</p>` : ''}
          <div id="d">${o.lead ? `<p>${esc(o.lead)}</p>` : ''}${list ? (o.ordered ? `<ol>${list}</ol>` : `<ul>${list}</ul>`) : ''}</div>
          <div class="row">${open.map(button).join('')}</div>
          ${more || ''}
          ${o.link ? `<p class="help"><a href="${esc(o.link.href)}" target="_blank" rel="noopener noreferrer">${esc(o.link.text)}</a></p>` : ''}
          ${fold ? `<details class="more"><summary>${esc(fold.summary)}</summary>${fold.link ? `<p class="help"><a href="${esc(fold.link.href)}" target="_blank" rel="noopener noreferrer">${esc(fold.link.text)}</a></p>` : ''}<div class="row">${(fold.buttons || []).map((b, i) => button(b, open.length + i)).join('')}</div></details>` : ''}
          <div class="foot"><span><b>SENTINEL</b></span>${o.foot ? `<span>${esc(o.foot)}</span>` : ''}</div>
          </div>
        </div>
      </${tag}>`;
    const $ = (sel) => root.querySelector(sel);
    const ctl = {
      $,
      close() {
        if (looking) stop(looking);
        host.remove();
        if (shown === ctl) shown = null;
        if (!o.small && before && before.focus && before.isConnected) try { before.focus(); } catch { /* gone */ }
      }
    };
    // Only the person's own presses count: a page script cannot reach into a closed shadow root, and an untrusted
    // event is ignored all the same.
    root.addEventListener('click', (ev) => {
      if (!ev.isTrusted) return;
      const b = ev.target.closest && ev.target.closest('button[data-i]');
      const spec = b && buttons[Number(b.dataset.i)];
      if (spec && spec.on) spec.on(ev, ctl);
    });
    root.addEventListener('keydown', (ev) => {
      if (!ev.isTrusted) return;
      if (ev.key === 'Escape' && (o.escape || !o.small)) { ev.preventDefault(); if (o.escape) o.escape(ctl); return; }
      if (ev.key !== 'Tab' || o.small) return;
      // Tab and Shift+Tab go round the warning's own controls, never back to the page behind it.
      const all = [...root.querySelectorAll('button, a[href], summary')].filter((el) => !el.closest('[hidden]') && !(el.closest('details:not([open])') && el.tagName !== 'SUMMARY'));
      if (!all.length) return;
      const at = all.indexOf(root.activeElement);
      const next = ev.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : (at === all.length - 1 ? 0 : at + 1);
      ev.preventDefault();
      all[next].focus();
    });
    const wrap = $('.wrap');
    const inTop = () => [...document.querySelectorAll(':popover-open, :modal')];
    let under = [];   // what the page had in the top layer when the warning last went above it
    function put() {
      const had = root.activeElement;
      if (styled !== null && host.getAttribute('style') !== styled) host.setAttribute('style', styled);
      const at = document.documentElement || document;
      if (host.parentNode !== at) at.appendChild(host);
      try {
        if (wrap.matches(top)) { if (o.small) wrap.hidePopover(); else wrap.close(); }
        // Taken out of the page while open, a dialog keeps its "open" and cannot be shown again with it.
        if (!o.small) wrap.removeAttribute('open');
        if (o.small) wrap.showPopover(); else wrap.showModal();
        under = inTop();
      } catch { /* drawn over the page by its z-index alone */ }
      if (o.small) return;
      const first = had || $('button.go') || $('button');
      if (first) first.focus();
    }
    const whole = () => host.parentNode === document.documentElement && host.getAttribute('style') === styled && wrap.matches(top)
      && inTop().every((el) => under.includes(el))
      // A dialog of the page's that cannot be listed (in a closed root) makes the warning unpressable: the middle of the window is then not it.
      && (o.small || !innerWidth || !innerHeight || document.elementFromPoint(innerWidth / 2, innerHeight / 2) === host);
    let times = 0, looking = null;
    shown = ctl;
    put();
    if (wrap) {
      // The browser's own Escape, pressed with the focus nowhere.
      wrap.addEventListener('close', () => { if (shown === ctl && !wrap.open) put(); });
      looking = every(() => {
        if (document.hidden || whole()) return;
        if (++times <= PUT_BACK) { put(); return; }
        stop(looking);
        if (o.gone) o.gone();
      }, LOOK_MS);
    }
    return ctl;
  }

  globalThis.SentinelAlarm = Object.freeze({ show, leave, esc });
})();
