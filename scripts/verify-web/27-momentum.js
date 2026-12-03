'use strict';
/**
 * momentum  The home page's mask field (momentum.js), on a computer and a phone, dark and light, in two colours:
 *           the tunnel rushes at the arrival and the canvas is not blank; twelve masks (eight on a phone) rest apart,
 *           whole in the stage, silver and black ones with eyes lit in their rating's colour (read from the pixels);
 *           pointing at one shows its rating and why; a click on empty space pushes the mask beside it and it keeps
 *           moving; clicking a mask opens the check: a text box typed, pictures juggled, one caught, the box erased, the
 *           rest fallen, then its findings, defanged link and verdict built in the places the page lays out; a click
 *           finishes it; Escape closes it; the keyboard does the same from the list; nothing is drawn off screen, in a
 *           hidden tab or while the check is open; under reduced motion it is one still arrangement whose check shows
 *           its findings at once. Also a negative control (a page whose canvas drawing is switched off must read as
 *           blank), the status colours in both accents, and the main-thread cost at rest and while pushed.
 *           Photographs the motion as it runs: momentum-<setup>-<moment>.png.
 */
const fs = require('fs');
const path = require('path');
const { ROOT, STATIC, sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, pressKey, until } = require('./_shared');

const M = require(path.join(ROOT, 'web', 'assets', 'js', 'momentum.js'));
// A headless browser reports no mouse; this says there is one, as a desktop browser would.
const MOUSE = `(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /hover: hover|pointer: fine/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q); })();`;
const STATE = 'window.SentinelMomentum.state()';
// From the click on a mask, every 30 ms: where the juggled pictures, the cursors, the ask box and the field's masks are, in the stage's own
// coordinates (a rectangle's left, top, size and how opaque it is).
const CORNER_START = `(() => { const S = window.SentinelMomentum; const host = document.querySelector('[data-momentum]'); window.__corner = []; clearInterval(window.__cornerT);
  window.__cornerT = setInterval(() => { const r = host.getBoundingClientRect();
    const rel = (e) => { const q = e.getBoundingClientRect(); return { l: q.left - r.left, t: q.top - r.top, w: q.width, h: q.height, o: Number(getComputedStyle(e).opacity) * (getComputedStyle(e).visibility === 'hidden' ? 0 : 1) }; };
    const ask = host.querySelector('.mb__ask');
    window.__corner.push({ at: Math.round(performance.now()), pics: [...host.querySelectorAll('.mb__pic')].filter((e) => !e.hidden).map(rel), cur: [...host.querySelectorAll('.mb__cur')].map(rel), ask: ask ? rel(ask) : null, masks: S.state().masks.map((m) => [m.x, m.y]), stage: [r.width, r.height] }); }, 30); return true; })()`;
const CORNER_STOP = 'clearInterval(window.__cornerT), window.__corner';
const INTO_VIEW ="document.querySelector('[data-momentum]').scrollIntoView({ block: 'center', behavior: 'instant' }); true";
const GOLD_LINE = '212 174 99';
// What the canvas holds: the share of its pixels drawn on, and how many distinct colours (coarse) they make.
const PROBE = `(() => { const c = document.querySelector('.momentum__canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; const s = new Set();
  for (let i = 0; i < d.length; i += 16) if (d[i + 3] > 24) { n++; s.add((d[i] >> 5) + ',' + (d[i + 1] >> 5) + ',' + (d[i + 2] >> 5)); } return { lit: n / (d.length / 16), colours: s.size, w: c.width, h: c.height }; })()`;
const DIAG_START = `(() => { const t0 = performance.now(); const at = () => Math.round(performance.now() - t0); const D = window.__diag = { ev: [], loaf: [], tl: [], rafs: {} };
  for (const k of ['scroll', 'resize']) addEventListener(k, () => D.ev.push([at(), k, Math.round(scrollY)]), true);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) D.ev.push([at(), 'shift', +e.value.toFixed(4)]); }).observe({ type: 'layout-shift' }); } catch (e) {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) D.loaf.push([Math.round(e.startTime - t0), Math.round(e.duration), (e.scripts || []).map((s) => String(s.sourceURL || '').split('/').pop() + ':' + Math.round(s.duration)).join(',')]); }).observe({ type: 'long-animation-frame' }); } catch (e) {}
  // Whose animation callbacks run: counted by the script that asked for each.
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => { const m = /([\\w.-]+\\.js)/.exec(String(new Error().stack).split('\\n').slice(2).join(' ')); const k = m ? m[1] : 'other'; return raf((t) => { D.rafs[k] = (D.rafs[k] || 0) + 1; return cb(t); }); };
  const S = window.SentinelMomentum; D.iv = setInterval(() => { const s = S.state(); D.tl.push([at(), s.ticks, s.frames, +s.kick.toFixed(2), Math.round(s.energy)]); }, 250); return true; })()`;
const DIAG_END = `(() => { const D = window.__diag; clearInterval(D.iv); let rest = null; for (let i = D.tl.length - 1; i > 0 && D.tl[i][1] === D.tl[i - 1][1]; i--) rest = D.tl[i][0]; return { lastTickMs: rest === null ? D.tl.length ? D.tl[D.tl.length - 1][0] : null : rest, ev: D.ev.slice(0, 12), loaf: D.loaf.sort((a, b) => b[1] - a[1]).slice(0, 5), rafs: D.rafs, mask3d: document.querySelectorAll('[data-mask3d].mask3d--ready').length }; })()`;
const pixel = (x, y) => `(() => { const c = document.querySelector('.momentum__canvas'); const k = c.width / ${'document.querySelector("[data-momentum]").getBoundingClientRect().width'}; return Array.from(c.getContext('2d').getImageData(Math.round(${x} * k), Math.round(${y} * k), 1, 1).data); })()`;
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

async function checkMomentum() {
  if (!fs.existsSync(path.join(STATIC, 'assets', 'js', 'momentum.js'))) throw new Error(`no static build with the mask field in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  const errors = [];
  browser.on('Runtime.exceptionThrown', (p) => errors.push(`exception: ${p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text}`));
  browser.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error' || p.type === 'assert') errors.push(`console.${p.type}: ${p.args.map((a) => a.value || a.description || '').join(' ')}`); });
  const fetched = (re) => files.log.filter((u) => re.test(u));

  const open = async ({ phone, theme, accent, reduce, before }) => {
    const { targetId, sessionId: s } = await openPage(browser);
    await browser.send('Runtime.enable', {}, s);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] }, s);
    if (phone) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
    } else {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, s);
      await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: MOUSE }, s);
    }
    const setup = `try { localStorage.setItem('sentinel:theme', '${theme}'); ${accent && accent !== 'gold' ? `localStorage.setItem('sentinel:accent', '${accent}');` : "localStorage.removeItem('sentinel:accent');"} } catch (e) {}`;
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: setup + (before || '') }, s);
    await goto(browser, s, `${files.base}/index.html`, 'window.SentinelMomentum');
    const ev = (expr) => evalIn(browser, s, expr);
    return { s, phone, ev, st: () => ev(STATE), close: () => browser.send('Target.closeTarget', { targetId }).catch(() => {}) };
  };
  const mouse = (s, type, x, y) => browser.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, s);
  const tap = async (p, x, y) => {
    if (p.phone) { await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }, p.s); await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, p.s); } else { await mouse(p.s, 'mousePressed', x, y); await mouse(p.s, 'mouseReleased', x, y); }
  };
  const settle = async (p, n) => {
    await p.ev(INTO_VIEW);
    for (let i = 0; i < 80; i++) { const st = await p.st(); if (st.arrived && st.loaded >= 12 && st.pics >= 12) break; await sleep(250); }
    void n;
  };
  const at = (st, m) => [st.stage.left + m.x, st.stage.top + m.y];
  // Catch a juggled picture as a person does: one nothing lies over at its middle, the pointer let settle on it first (it slows
  // under a pointer), and again if it moved away (a phone has no hover, so a tap is aimed at where it is now). Returns the one aimed at.
  const catchLog = [];
  let holdSeen = null;   // what the picture under the pointer did before the click: its rate and how far it moved in 120 ms
  const catchPic = async (p, notId) => {
    let aimed = null;
    catchLog.length = 0; holdSeen = null;
    for (let i = 0; i < 8; i++) {
      const st = await p.st();
      if (!st.check || st.check.phase !== 'juggle') return aimed;
      const hit = await p.ev(`(() => { return ${JSON.stringify(st.check.pics)}.map((q) => { const e = document.elementFromPoint(${st.stage.left} + q.x, ${st.stage.top} + q.y); const b = e && e.closest('.mb__pic'); return b ? b.querySelector('img').src.split('/').pop().replace('.webp', '') : (e ? '~' + e.tagName + '.' + e.className : null); }); })()`);
      // Whatever lies on top at a picture's middle is what a click there catches.
      const ok = st.check.pics.map((q, j) => ({ ...q, id: hit[j] })).filter((q) => q.id && !/^~/.test(q.id) && q.x > 30 && q.x < st.stage.width - 30 && q.y > 120 && q.y < st.stage.height - 40);
      const q = ok.find((k) => k.id !== notId) || ok[0];
      catchLog.push({ try: i, pics: st.check.pics.map((k) => [k.id, Math.round(k.x), Math.round(k.y)]), hit, top: Math.round(st.stage.top) });
      if (!q) { await sleep(200); continue; }
      aimed = q.id;
      if (!p.phone) { await mouse(p.s, 'mouseMoved', st.stage.left + q.x, st.stage.top + q.y); await sleep(450); const again = await p.st(); const q2 = again.check.pics.find((k) => k.hot); if (!q2) continue; let still = q2; for (let w = 0; w < 20 && still.rate >= 0.05; w++) { await sleep(60); still = (await p.st()).check.pics.find((k) => k.id === q2.id) || still; } await sleep(120); const held = await p.st(); const q3 = held.check.pics.find((k) => k.id === q2.id && k.hot); if (!q3) continue; holdSeen = { id: q3.id, rate: q3.rate, movedPx: Math.hypot(q3.x - still.x, q3.y - still.y) }; aimed = q3.id; await tap(p, ...at(held, q3)); } else await tap(p, ...at(st, q));
      await sleep(350);
    }
    return aimed;
  };

  try {
    /* The pictures wait until the chapter is near. */
    const early = await open({ theme: 'dark' });
    await sleep(1500);
    const before = fetched(/assets\/img\/galaxy\//).length;
    result('momentum: its pictures are not fetched until the chapter is near', before === 0, { fetched: before });
    await early.close();

    /* A page whose canvas drawing is switched off must read as blank: the detector below is the proof the others are not vacuous. */
    const blank = await open({ theme: 'dark', before: "for (const k of ['drawImage', 'fill', 'stroke', 'fillRect', 'strokeRect']) CanvasRenderingContext2D.prototype[k] = function () {};" });
    await settle(blank);
    await sleep(2500);
    const bp = await blank.ev(PROBE);
    const bs = await blank.st();
    result('momentum (negative control): with the canvas drawing switched off the stage reads as blank, and the checks below would fail', bp.lit < 0.001 && bs.drawn > 0, { lit: bp.lit, drawn: bs.drawn });
    await blank.close();

    const SETUPS = [
      { id: 'desktop-dark-gold', phone: false, theme: 'dark', accent: 'gold', full: true },
      { id: 'desktop-light-sapphire', phone: false, theme: 'light', accent: 'sapphire' },
      { id: 'phone-dark-gold', phone: true, theme: 'dark', accent: 'gold', full: true },
      { id: 'phone-light-rose', phone: true, theme: 'light', accent: 'rose' }
    ];
    const lines = {};
    for (const x of SETUPS) {
      const name = `momentum-${x.id}`;
      const label = x.id.replace(/-/g, ' ');
      const p = await open(x);
      await p.ev(INTO_VIEW);

      /* The arrival: the tunnel rushes and the canvas is drawn on from the first moments. */
      for (let i = 0; i < 40; i++) { if ((await p.st()).arrived) break; await sleep(100); }
      await sleep(550);
      const a1 = await p.st();
      const ap = await p.ev(PROBE);
      await shot(browser, p.s, `${name}-arrival`);
      // How far the tunnel has travelled, against what the clock says it should have (its speed summed over the time since the arrival):
      // a count of frames is the machine's speed, not the field's.
      result(`momentum (${label}): the tunnel rushes at the arrival and the stage is drawn on`, a1.arrived && a1.speed > 0.8 && a1.owed > 0.5 && a1.travelled >= 0.9 * a1.owed && a1.frames >= 1 && ap.lit > 0.015 && ap.colours >= 3,
        { speed: +a1.speed.toFixed(2), travelled: +a1.travelled.toFixed(2), owed: +a1.owed.toFixed(2), frames: a1.frames, lit: +ap.lit.toFixed(3), colours: ap.colours });

      await settle(p);
      await sleep(4600);
      const b = await p.st();
      const bp2 = await p.ev(PROBE);
      await shot(browser, p.s, `${name}-field`);
      const W = b.stage.width, H = b.stage.height;
      const want = x.phone ? 8 : 12;
      const whole = b.masks.filter((m) => m.sc > 0.99 && m.ready && m.x - m.ex >= -1 && m.x + m.ex <= W + 1 && m.y - m.ey >= -1 && m.y + m.ey <= H + 1);
      let closest = Infinity;
      for (const m of b.masks) for (const o of b.masks) if (m.i < o.i) closest = Math.min(closest, Math.hypot(m.x - o.x, m.y - o.y) / (m.r + o.r));
      const finishes = new Set(b.masks.map((m) => m.finish));
      const kinds = new Set(b.masks.map((m) => m.kind));
      result(`momentum (${label}): ${want} masks float whole inside the stage, apart, in all three kinds, coloured, silver and black${x.phone ? ', the phone profile' : ''}`,
        b.n === want && whole.length === want && closest > 0.78 && kinds.size === 3 && finishes.size === 3 && b.mobile === x.phone && bp2.lit > 0.05,
        { n: b.n, whole: whole.length, closest: +closest.toFixed(2), kinds: [...kinds], finishes: [...finishes], mobile: b.mobile, lit: +bp2.lit.toFixed(3), stage: [W, H] });

      /* Eyes lit in the rating's colour, read from the canvas where the eye is. */
      const lit = b.masks.filter((m) => m.finish !== 'colour');
      const eyeReads = [];
      for (const m of lit) {
        const e = await p.ev(`(() => { const m = window.SentinelMomentum.eye(${m.i}); return m; })()`);
        if (!e) continue;
        const px = await p.ev(pixel(e.x, e.y));
        const want_ = hex(b.status[m.tint]);
        const d = Math.hypot(px[0] - want_[0], px[1] - want_[1], px[2] - want_[2]);
        eyeReads.push({ id: m.id, finish: m.finish, tint: m.tint, px: px.slice(0, 3), want: want_, dist: Math.round(d) });
      }
      result(`momentum (${label}): the eyes of silver and black masks glow their rating's colour (status colours, whatever the accent)`, eyeReads.length >= 2 && eyeReads.every((r) => r.dist < 110), eyeReads);
      lines[x.id] = b.line;

      /* The colour of the tunnel follows the accent; the status colours never move. */
      const colour = await p.ev(`({ accent: document.documentElement.dataset.accent || 'gold', gold: getComputedStyle(document.documentElement).getPropertyValue('--gold-rgb').trim(), words: getComputedStyle(document.documentElement).getPropertyValue('--words-rgb').trim(), rail: getComputedStyle(document.querySelector('.rail')).visibility })`);
      const expected = x.theme === 'dark' ? colour.gold : colour.words;
      result(`momentum (${label}): the tunnel takes the ${x.accent} accent from the page; the status colours are the same`,
        colour.accent === x.accent && b.line === expected && JSON.stringify(b.status) === JSON.stringify({ yellow: '#f5c542', orange: '#f08a24', red: '#e5484d' }) && (x.accent === 'gold' ? true : b.line !== GOLD_LINE || x.theme === 'light'),
        { accent: colour.accent, line: b.line, expected, status: b.status });
      if (!x.phone) result(`momentum (${label}): the chapter rail steps aside while the field is on screen`, colour.rail === 'hidden', colour);

      if (!x.phone) {
        /* Pointing at a mask shows its rating and why. */
        const m = b.masks.filter((k) => k.finish === 'colour')[1];
        await mouse(p.s, 'mouseMoved', ...at(b, m));
        const h = await until(browser, p.s, `(() => { const s = ${STATE}; return s.held === ${m.i} && s.tag ? s : null; })()`, 4000);
        await shot(browser, p.s, `${name}-hover`);
        const wantTag = M.RATING[m.tint];
        result(`momentum (${label}): pointing at a mask shows its rating and why`, Boolean(h) && h.tag.includes(wantTag) && h.tag.includes({ scam: 'Scam', virus: 'Virus', malware: 'Malware' }[m.kind]), { mask: m.id, tag: h && h.tag, want: wantTag });
        await mouse(p.s, 'mouseMoved', 6, 6);
        await sleep(300);
      }

      /* Momentum: a click on empty space beside a mask pushes it, and it keeps moving after the click. */
      {
        const s0 = await p.st();
        const free = s0.masks.map((m) => {
          for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
            const px = m.x + dx * m.r * 1.35, py = m.y + dy * m.r * 1.35;
            // Room for it to travel the other way, clear of the walls and of other masks.
            const tx = m.x - dx * m.r * 2.4, ty = m.y - dy * m.r * 2.4;
            if (px < 20 || py < 20 || px > s0.stage.width - 20 || py > s0.stage.height - 20) continue;
            if (tx < m.r * 1.3 || ty < m.r * 1.3 || tx > s0.stage.width - m.r * 1.3 || ty > s0.stage.height - m.r * 1.3) continue;
            if (s0.masks.every((o) => Math.hypot(o.x - px, o.y - py) > o.r * 1.05 && (o === m || Math.hypot(o.x - tx, o.y - ty) > o.r + m.r * 0.4))) return { m, px, py, dx, dy };
          }
          return null;
        }).filter(Boolean)[0];
        if (!free) result(`momentum (${label}): a click beside a mask pushes it`, false, 'no empty place beside a mask');
        else {
          const x0 = free.m.x, y0 = free.m.y;
          await tap(p, s0.stage.left + free.px, s0.stage.top + free.py);
          await sleep(160);
          const s1 = await p.st();
          await sleep(220);
          const s2 = await p.st();
          const m1 = s1.masks[free.m.i], m2 = s2.masks[free.m.i];
          const moved1 = Math.hypot(m1.x - x0, m1.y - y0), moved2 = Math.hypot(m2.x - x0, m2.y - y0);
          const away = (m2.x - x0) * -free.dx + (m2.y - y0) * -free.dy;
          const sp = Math.hypot(m2.vx, m2.vy);
          await shot(browser, p.s, `${name}-push`);
          result(`momentum (${label}): a click beside a mask pushes it away, and it keeps moving after the click`, moved1 > 12 && moved2 > moved1 + 6 && away > 12 && sp > 25 && !(s2.check && s2.check.open),
            { id: free.m.id, moved: [Math.round(moved1), Math.round(moved2)], awayPx: Math.round(away), speed: Math.round(sp), checkOpen: s2.check && s2.check.open });
          await sleep(2600);
        }
      }

      if (x.full) {
        /* The check, from the click on a coloured mask to the findings built. */
        const s0 = await p.st();
        const target = s0.masks.find((m) => m.id === 'signin');
        await p.ev(CORNER_START);
        await tap(p, ...at(s0, target));
        const o = await until(browser, p.s, `(() => { const s = ${STATE}; return s.check && s.check.open && s.check.phase === 'juggle' && s.check.pics.length >= 3 ? s : null; })()`, 8000);
        await sleep(900);
        const j1 = await p.st();
        await sleep(350);
        const j2 = await p.st();
        await shot(browser, p.s, `${name}-juggle`);
        const chip = await p.ev("document.querySelector('.mb__chip').textContent");
        const moving = j1.check && j2.check && j1.check.pics.some((q, i) => j2.check.pics[i] && Math.hypot(q.x - j2.check.pics[i].x, q.y - j2.check.pics[i].y) > 8);
        const inStage = j2.check && j2.check.pics.every((q) => q.x > -q.w && q.x < j2.stage.width + q.w && q.y > -q.h && q.y < j2.stage.height + q.h);
        result(`momentum (${label}): clicking a mask opens the check: a text box typed, pictures juggled by cursors, the verdict named`,
          Boolean(o) && j2.check.ask === M.ASK && j2.check.pics.length >= 3 && moving && inStage && j2.check.cursors >= 2 && chip.includes(M.RATING.red) && chip.includes('Look-alike domain'),
          { phase: j2.check && j2.check.phase, ask: j2.check && j2.check.ask, pics: j2.check && j2.check.pics.length, moving, inStage, cursors: j2.check && j2.check.cursors, chip });
        /* Nothing groups up in the stage's top left corner: at no moment from the click are the pictures, the cursors or the ask box seen with their
           top left corner pinned there (what a box with no place yet looks like), and the masks of the field stay spread across the stage. */
        const cs = await p.ev(CORNER_STOP);
        const pinned = (q) => q.o > 0.05 && q.l < 40 && q.t < 40;
        const worst = { pics: 0, cur: 0, ask: 0, masksNear: 0, spread: 1e9 };
        let firstPinned = null, lastPinned = null;
        for (const smp of cs) {
          const np = smp.pics.filter(pinned).length;
          worst.pics = Math.max(worst.pics, np);
          worst.cur = Math.max(worst.cur, smp.cur.filter(pinned).length);
          worst.ask = Math.max(worst.ask, smp.ask && pinned(smp.ask) ? 1 : 0);
          worst.masksNear = Math.max(worst.masksNear, smp.masks.filter(([mx, my]) => mx < 40 && my < 40).length);
          const xs = smp.masks.map((m) => m[0]);
          worst.spread = Math.min(worst.spread, (Math.max(...xs) - Math.min(...xs)) / smp.stage[0]);
          if (np) { firstPinned = firstPinned === null ? smp.at - cs[0].at : firstPinned; lastPinned = smp.at - cs[0].at; }
        }
        result(`momentum (${label}): after a click on a mask nothing groups up in the stage's corner: the pictures, cursors and ask box are never pinned there, and the masks stay spread`,
          cs.length >= 20 && worst.pics === 0 && worst.cur === 0 && worst.ask === 0 && worst.masksNear === 0 && worst.spread > 0.4,
          { samples: cs.length, spanMs: cs.length ? cs[cs.length - 1].at - cs[0].at : 0, picturesPinnedAtMost: worst.pics, firstPinnedMs: firstPinned, lastPinnedMs: lastPinned, cursors: worst.cur, askBox: worst.ask, masksInCorner: worst.masksNear, narrowestSpreadOfStage: +worst.spread.toFixed(2) });
        const fr1 = j2.frames;
        await sleep(1500);
        const fr2 = (await p.st()).frames;
        result(`momentum (${label}): the field behind the check is not drawn while it is open`, fr2 === fr1, { before: fr1, after: fr2 });

        // Catch one: not the mask's own, so the findings are for the one caught.
        const caught = await catchPic(p, 'signin');
        const pic = { id: caught };
        if (!x.phone) result(`momentum (${label}): a juggled picture under the pointer holds (its rate near zero, almost no movement) and the click catches that one`, Boolean(holdSeen) && holdSeen.rate < 0.1 && holdSeen.movedPx < 4 && holdSeen.id === caught, { holdSeen, caught });
        await sleep(0);
        const c1 = await p.st();
        await sleep(1300);
        const c2 = await p.st();
        await shot(browser, p.s, `${name}-caught`);
        result(`momentum (${label}): clicking a picture catches it, the text box is erased and the rest fall away`,
          Boolean(caught) && c1.check.phase !== 'juggle' && c1.check.falling >= 1 && c2.check.pics.length === 1 && c2.check.pics[0].id === pic.id && c2.check.ask.length < M.ASK.length * 0.35,
          { phase: [c1.check.phase, c2.check.phase], falling: c1.check.falling, left: c2.check.pics.map((q) => q.id), caught: pic.id, ask: c2.check.ask });

        // The findings are built: partway, then all of them.
        await sleep(1700);
        const mid = await p.st();
        await shot(browser, p.s, `${name}-building`);
        const done = await until(browser, p.s, `(() => { const s = ${STATE}; return s.check && s.check.phase === 'done' ? s : null; })()`, 14000);
        await sleep(400);
        const d = await p.st();
        await shot(browser, p.s, `${name}-done`);
        const f = M.FOUND[pic.id];
        const rowsOk = f && d.check.rows.length === f.flags.length && d.check.rows.every((r, i) => r === f.flags[i][5]);
        const linkOk = f && d.check.link === f.link[1].join('');
        const sh = d.check.shot, pn = d.check.panel;
        const inside = (r) => r.x >= -1 && r.y >= -1 && r.x + r.w <= d.stage.width + 1 && r.y + r.h <= d.stage.height + 1;
        const apart = sh.x + sh.w <= pn.x + 1 || sh.y + sh.h <= pn.y + 1;
        result(`momentum (${label}): the findings are built for the picture caught: its frames, a reason for each, the defanged link and the verdict`,
          Boolean(done) && mid.check.phase === 'building' && rowsOk && linkOk && d.check.flags === f.flags.length && d.check.verdict.includes(M.RATING[d.masks.find((m) => m.id === pic.id).tint]) && d.check.busy === 'false' && d.check.cursors === 0,
          { mid: [mid.check.phase, mid.check.flags, mid.check.rows.map((r) => r.length)], rows: d.check.rows, link: d.check.link, flags: d.check.flags, verdict: d.check.verdict.slice(0, 60), busy: d.check.busy, cursors: d.check.cursors });
        result(`momentum (${label}): the picture and its findings are whole inside the stage and do not overlap`, inside(sh) && inside(pn) && apart && (x.phone ? pn.y >= sh.y + sh.h : pn.x >= sh.x + sh.w) && pn.h >= 150,
          { shot: [sh.x, sh.y, sh.w, sh.h].map(Math.round), panel: [pn.x, pn.y, pn.w, pn.h].map(Math.round), stage: [d.stage.width, d.stage.height] });
        const noScroll = await p.ev('document.documentElement.scrollWidth <= window.innerWidth + 1');
        result(`momentum (${label}): the page does not scroll sideways`, noScroll, {});

        // Close it: the field wakes again.
        await p.ev("document.querySelector('.mb__close').click(); true");
        await sleep(900);
        const k1 = await p.st();
        await sleep(800);
        const k2 = await p.st();
        result(`momentum (${label}): closing the check wakes the field again`, !k1.check.open && k2.frames > k1.frames + 5 && k2.running, { open: k1.check.open, frames: [k1.frames, k2.frames] });

        // A click anywhere in the check finishes it at once.
        const t0 = await p.st();
        const second = t0.masks.find((m) => m.id === 'extension' || m.id === 'doubleext');
        await tap(p, ...at(t0, second));
        await until(browser, p.s, `(() => { const s = ${STATE}; return s.check && s.check.phase === 'juggle' && s.check.pics.length >= 3 ? s : null; })()`, 8000);
        await sleep(600);
        const j3 = await p.st();
        await catchPic(p);
        await sleep(1300);
        await tap(p, j3.stage.left + j3.stage.width / 2, j3.stage.top + j3.stage.height - 30);
        await sleep(500);
        const fin = await p.st();
        result(`momentum (${label}): a click during the build finishes it at once`, fin.check.phase === 'done' && fin.check.rows.every((r) => r.length > 20) && fin.check.link.length > 5, { phase: fin.check.phase, rows: fin.check.rows.map((r) => r.length), link: fin.check.link, tries: catchLog.slice(0, 3) });
        await pressKey(browser, p.s, 'Escape');
        await sleep(700);
        const esc = await p.st();
        result(`momentum (${label}): Escape closes the check`, !esc.check.open, { open: esc.check.open });
      }

      if (x.full && !x.phone) {
        /* The keyboard: the list's buttons are the masks. */
        const info = await p.ev("(() => { const l = [...document.querySelectorAll('.momentum__list button')].filter((b) => !b.parentNode.hidden); const b = l[2]; b.focus(); return { tag: b.dataset.tag, n: l.length, label: b.textContent, kind: b.dataset.kind, tint: b.dataset.tint }; })()");
        await sleep(500);
        const f1 = await p.st();
        await pressKey(browser, p.s, 'Enter');
        const kk = await until(browser, p.s, `(() => { const s = ${STATE}; return s.check && s.check.open ? s : null; })()`, 6000);
        await shot(browser, p.s, `${name}-keyboard`);
        await pressKey(browser, p.s, 'Escape');
        await sleep(700);
        const back = await p.ev("document.activeElement && document.activeElement.closest('.momentum__list') ? document.activeElement.dataset.tag : ''");
        result(`momentum (${label}): tabbing to a mask in the list holds it with its verdict, Enter opens its check, Escape closes it and the focus returns`,
          info.n === 12 && f1.held === 2 && f1.tag.includes(info.tag) && Boolean(kk) && back === info.tag, { list: info.n, held: f1.held, tag: f1.tag, want: info.tag, opened: Boolean(kk), focusBack: back });
        await p.ev('document.activeElement.blur(); true');
      }

      /* It rests off screen and in a hidden tab. */
      await p.ev("scrollTo({ top: 0, behavior: 'instant' }); true");
      await sleep(900);
      const o1 = await p.st();
      await sleep(1200);
      const o2 = await p.st();
      await p.ev(INTO_VIEW);
      await sleep(900);
      const back = await p.st();
      await p.ev("Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); true");
      await sleep(500);
      const v1 = await p.st();
      await sleep(1200);
      const v2 = await p.st();
      await p.ev("delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); true");
      result(`momentum (${label}): it draws nothing off screen or in a hidden tab, and wakes when back`,
        !o2.running && o2.frames === o1.frames && back.frames > o2.frames && !v2.running && v2.frames === v1.frames, { offscreen: [o1.frames, o2.frames, o2.running], back: back.frames, hidden: [v1.frames, v2.frames, v2.running] });

      /* What it costs: with nothing touching it the loop stops (no frames, no callbacks), it wakes on a touch of the page with a small push, and the pointer pushes cost a frame budget. */
      if (x.full) {
        // From the moment it is scrolled to: every scroll, resize and layout shift the page makes, the long frames with the
        // scripts that made them, and the field's own count every 250 ms, so a miss says what woke it and when it rested.
        await p.ev(DIAG_START);
        await p.ev(INTO_VIEW);
        if (!x.phone) await mouse(p.s, 'mouseMoved', 3, 3);
        await sleep(7000);
        await browser.send('Performance.enable', {}, p.s);
        const task = async () => { const { metrics } = await browser.send('Performance.getMetrics', {}, p.s); return metrics.find((m) => m.name === 'TaskDuration').value; };
        const q0 = await p.st(); const t1 = await task(); const w1 = Date.now(); await sleep(5000); const idle = ((await task()) - t1) / ((Date.now() - w1) / 1000);
        const q1 = await p.st();
        const rp = await p.ev(PROBE);
        result(`momentum (${label}): [report] what the page did from the scroll to the end of the rest window (ms from the scroll)`, true, await p.ev(DIAG_END));
        await shot(browser, p.s, `${name}-idle`);
        result(`momentum (${label}): left alone the field rests: no frames and no animation callbacks for 5 s, and the stage stays drawn`,
          q1.ticks === q0.ticks && q1.frames === q0.frames && q1.ticks > 0 && rp.lit > 0.05, { ticks: [q0.ticks, q1.ticks], frames: [q0.frames, q1.frames], busy: [q0.why, q1.why], kick: [+q0.kick.toFixed(3), +q1.kick.toFixed(3)], lit: +rp.lit.toFixed(3), restShareOfOneCore: +idle.toFixed(3) });
        if (!x.phone) await mouse(p.s, 'mouseMoved', q1.stage.left + 40, q1.stage.top + q1.stage.height - 40); else await p.ev('scrollBy(0, 4); true');
        await sleep(700);
        const wk = await p.st();
        await shot(browser, p.s, `${name}-woken`);
        const shift = Math.max(...wk.masks.map((m, i) => Math.hypot(m.x - q1.masks[i].x, m.y - q1.masks[i].y)));
        result(`momentum (${label}): a pointer over the stage or a scroll wakes it with a small push, so it never looks frozen`, wk.ticks > q1.ticks + 5 && shift > 0.5 && shift < 60, { ticks: [q1.ticks, wk.ticks], movedPx: +shift.toFixed(1) });
        const f1 = wk.frames;
        const t2 = await task(); const w2 = Date.now();
        if (!x.phone) { const st = await p.st(); for (let i = 0; i < 60; i++) { await mouse(p.s, 'mouseMoved', st.stage.left + 150 + (i % 30) * 36, st.stage.top + 250 + Math.sin(i / 4) * 160); await sleep(50); } } else await sleep(3000);
        const busy = ((await task()) - t2) / ((Date.now() - w2) / 1000);
        const q2 = await p.st();
        result(`momentum (${label}): main-thread cost while the pointer pushes (a loose gate; the numbers are the report)`, busy < 0.9,
          { pushedShareOfOneCore: +busy.toFixed(3), framesWhilePushed: q2.frames - f1, pushedMsPerFrame: +((q2.work - wk.work) / Math.max(1, q2.frames - f1)).toFixed(2) });
      }
      await p.close();
    }

    /* A slow machine: its frames come five a second (the page's animation callbacks are delayed, whatever the runner's speed), as on a
       phone drawing a heavy page. The tunnel still travels as far as the clock says, and a field a scroll has pushed still rests in
       about the time a push lasts (3.5 s, then 3 s untouched), not in a time that grows as frames get slower. */
    {
      const slow = await open({ phone: true, theme: 'dark', accent: 'gold', before: "window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 200); window.cancelAnimationFrame = (i) => clearTimeout(i);" });
      await slow.ev(INTO_VIEW);
      for (let i = 0; i < 40; i++) { if ((await slow.st()).arrived) break; await sleep(100); }
      await sleep(1100);
      const s1 = await slow.st();
      result('momentum (slow machine, five frames a second): the tunnel travels as far as the clock says', s1.arrived && s1.owed > 0.5 && s1.travelled >= 0.9 * s1.owed,
        { travelled: +s1.travelled.toFixed(2), owed: +s1.owed.toFixed(2), frames: s1.frames });
      await sleep(6000);
      await slow.ev("scrollTo({ top: 0, behavior: 'instant' }); true");
      await sleep(400);
      await slow.ev(INTO_VIEW);
      await sleep(8200);
      const r0 = await slow.st();
      await sleep(2500);
      const r1 = await slow.st();
      result('momentum (slow machine, five frames a second): after a scroll the field still rests within the time a push lasts', r1.ticks === r0.ticks && r0.ticks > 0 && r1.frames === r0.frames,
        { ticks: [r0.ticks, r1.ticks], frames: [r0.frames, r1.frames], busy: [r0.why, r1.why], kick: [+r0.kick.toFixed(3), +r1.kick.toFixed(3)] });
      await slow.close();
    }

    /* Reduced motion: one still arrangement, still answering the pointer, and a check that shows its findings at once. */
    for (const phone of [false, true]) {
      const r = await open({ theme: 'dark', accent: 'gold', reduce: true, phone });
      await settle(r);
      await sleep(1400);
      const r1 = await r.st();
      await sleep(1500);
      const r2 = await r.st();
      const rp = await r.ev(PROBE);
      await shot(browser, r.s, `momentum-reduced-${phone ? 'phone' : 'desktop'}`);
      const same = r1.masks.every((m, i) => Math.abs(m.x - r2.masks[i].x) < 0.01 && Math.abs(m.y - r2.masks[i].y) < 0.01);
      const m = r2.masks.find((k) => k.finish === 'colour');
      let tag = '';
      if (!phone) { await mouse(r.s, 'mouseMoved', ...at(r2, m)); await sleep(500); tag = (await r.st()).tag; }
      result(`momentum (reduced motion, ${phone ? 'phone' : 'computer'}): a still arrangement (no frames run, nothing moves, the stage is drawn)${phone ? '' : ' that still shows a verdict under the pointer'}`,
        r2.reduced && r2.frames === 0 && r2.drawn > 0 && same && r2.masks.every((k) => k.sc === 1) && rp.lit > 0.04 && (phone || Boolean(tag)), { frames: r2.frames, drawn: r2.drawn, still: same, lit: +rp.lit.toFixed(3), tag });
      await tap(r, ...at(r2, m));
      await sleep(700);
      const c = await r.st();
      const f = M.FOUND[m.id];
      await shot(browser, r.s, `momentum-reduced-${phone ? 'phone' : 'desktop'}-check`);
      result(`momentum (reduced motion, ${phone ? 'phone' : 'computer'}): the check shows its findings at once, with no cursors and nothing juggled`,
        c.check.open && c.check.phase === 'done' && c.check.pics.length === 0 && c.check.cursors === 0 && c.check.rows.every((row, i) => row === f.flags[i][5]) && c.check.link === f.link[1].join('') && c.frames === 0,
        { phase: c.check.phase, pics: c.check.pics.length, cursors: c.check.cursors, rows: c.check.rows.length, link: c.check.link, frames: c.frames });
      await r.close();
    }

    result('momentum: no console errors', !errors.length, errors.concat(`pictures fetched: ${fetched(/assets\/img\/(galaxy|masks)\//).length}`));
  } finally {
    await close();
    files.server.close();
  }
}

module.exports = checkMomentum;
