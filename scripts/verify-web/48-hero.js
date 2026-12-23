'use strict';
/**
 * hero        The home page's first screen, on real screens and phones, dark and light, with the preview notice showing
 *             (its fullest). What a stranger needs is on it without a scroll: the name, the headline and the button. The
 *             mask has its place to itself: a real pointer is taken across the words and the mask, and nothing the
 *             page draws may lie over it, before or after. And the mask's drift is a pendulum's: on an arc, quickest
 *             half way and all but still at each end. Photographed, with the drift as a strip of frames.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, sleep, result, serveFiles, launch, evalIn, openPage, goto, shot } = require('./_shared');

const DESKS = [[1568, 744], [1366, 768], [1280, 720], [1920, 1080], [1024, 768]];
const PHONES = [[320, 568], [360, 640], [390, 844], [430, 932], [768, 1024]];

const MEASURE = `(() => {
  const box = (e) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
  const words = (sel) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(sel)); return box(r); };
  // Everything can be found under a point for a moment, even what lets the pointer through (a canvas laid over the mask did).
  const st = document.createElement('style'); st.textContent = '* { pointer-events: auto !important; }'; document.head.append(st);
  const shown = [...document.querySelectorAll('.hero .hero__cta .btn')].filter((b) => b.checkVisibility());
  const mask = document.querySelector('[data-hero-mask]'), m = box(mask), over = new Set();
  for (let i = 1; i <= 7; i++) for (let k = 1; k <= 7; k++) {
    const x = m.left + (m.right - m.left) * i / 8, y = m.top + (m.bottom - m.top) * k / 8;
    if (y >= innerHeight) continue;
    const top = document.elementFromPoint(x, y);
    if (top && !mask.contains(top)) over.add(top.tagName.toLowerCase() + '.' + (top.className.baseVal ?? top.className));
  }
  st.remove();
  return { W: innerWidth, H: innerHeight, banner: Boolean(document.querySelector('.prelaunch')), sideways: document.documentElement.scrollWidth - innerWidth, over: [...over],
    name: words('[data-hero-word]'), h1: words('.hero h1'), main: shown[0].getAttribute('href'), cta: box(shown[0]), second: box(shown[1]), fine: box(document.querySelector('.hero__fine')), mask: m };
})()`;

function problems(m, phone) {
  const out = [];
  const inside = (b) => b.left >= 0 && b.right <= m.W && b.top >= 0 && b.bottom <= m.H;
  if (!m.banner) out.push('no preview notice: the first screen was not measured at its fullest');
  if (m.sideways > 0) out.push(`scrolls sideways by ${m.sideways}`);
  if (m.over.length) out.push(`over the mask: ${m.over.join(', ')}`);
  // A phone cannot run the Windows app, so its main button is the check.
  if (!(m.W <= 860 ? /^#try$/ : /^\/?download(\.html)?$/).test(m.main)) out.push(`the main button goes to ${m.main}`);
  if (m.name.left < 8 || m.name.right > m.W - 8) out.push('the name is not whole on the screen');
  // 320x568 is the one size where the button does not have to fit; every other must hold it.
  if (m.W >= 360) for (const what of phone ? ['h1', 'cta'] : ['h1', 'cta', 'second', 'fine']) if (!inside(m[what])) out.push(`${what} is not on the first screen: ${Math.round(m[what].top)} to ${Math.round(m[what].bottom)} of ${m.H}`);
  if (phone ? m.mask.top < m.name.bottom - 0.4 * (m.name.bottom - m.name.top) : m.mask.left < m.name.right - 12) out.push('the mask runs into the name');
  return out;
}

// The drift read at even moments of one swing: where the drawn mask's middle is, with everything else held.
const SWING = 9;
const DRIFT = `(() => {
  const el = document.querySelector('.hero .arc-drift > .mask3d__canvas');
  const all = el.getAnimations().filter((a) => /^arc-/.test(a.animationName));
  all.forEach((a) => a.pause());
  const long = Math.max(...all.map((a) => a.effect.getComputedTiming().duration));
  // One whole swing on, as a time before the start holds nothing.
  window.__swing = (t) => { all.forEach((a) => { a.currentTime = t + 2 * long + a.effect.getTiming().delay; }); const r = el.getBoundingClientRect(); return [(r.left + r.right) / 2, (r.top + r.bottom) / 2]; };
  return { long, at: Array.from({ length: ${SWING} }, (_, i) => window.__swing(long * i / ${SWING - 1})), full: all.length };
})()`;

async function checkHero() {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    const open = async (width, height, mobile, scheme, motion) => {
      const { targetId, sessionId: s } = await openPage(browser);
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile }, s);
      if (mobile) await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }] }, s);
      await goto(browser, s, `${files.base}/index.html`, "document.querySelector('[data-hero-mask]')");
      // The model is up and the opening is over, or the page has had 20 s to get there.
      for (let i = 0; i < 100 && !(await evalIn(browser, s, "!document.documentElement.classList.contains('intro') && Boolean(document.querySelector('[data-hero-mask] .mask3d--ready'))")); i++) await sleep(200);
      await sleep(1400);
      return { s, done: () => browser.send('Target.closeTarget', { targetId }) };
    };
    for (const [list, phone] of [[DESKS, false], [PHONES, true]]) for (const [width, height] of list) for (const scheme of ['dark', 'light']) {
      const { s, done } = await open(width, height, phone, scheme, 'no-preference');
      const bad = problems(await evalIn(browser, s, MEASURE), phone);
      if (!phone) {
        // Over the words, across the mask, and to rest on it.
        for (let i = 0; i <= 40; i++) { await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: width * (0.1 + 0.68 * i / 40), y: height * (0.35 + 0.3 * Math.sin(i / 6)) }, s); await sleep(20); }
        const after = problems(await evalIn(browser, s, MEASURE), phone);
        bad.push(...after.filter((p) => !bad.includes(p)).map((p) => `after the pointer: ${p}`));
        if (width === 1568) await shot(browser, s, `hero-pointer-${scheme}`);
      }
      result(`hero: ${width}x${height}, ${scheme}: the name, the headline and the button are on the first screen, and nothing lies over the mask`, !bad.length, bad);
      await shot(browser, s, `hero-${width}x${height}-${scheme}`);
      await done();
    }

    /* The drift. */
    const { s, done } = await open(1366, 768, false, 'dark', 'no-preference');
    const d = await evalIn(browser, s, DRIFT);
    const step = d.at.slice(1).map((p, i) => Math.hypot(p[0] - d.at[i][0], p[1] - d.at[i][1]));
    const middle = Math.max(step[3], step[4]), ends = Math.max(step[0], step[SWING - 2]);
    // How far the path bows off the straight line between its two ends.
    const [a, b] = [d.at[0], d.at[SWING - 1]];
    const bow = Math.max(...d.at.map((p) => Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / Math.hypot(b[0] - a[0], b[1] - a[1])));
    result('hero: the mask drifts on an arc, quickest half way and slow at each end', d.full === 2 && middle > ends * 2 && bow > 4, { steps: step.map((x) => x.toFixed(1)), bow: bow.toFixed(1), path: d.at.map((p) => p.map(Math.round).join(',')) });
    for (let i = 0; i < SWING; i += 2) { await evalIn(browser, s, `window.__swing(${d.long * i / (SWING - 1)}); true`); await sleep(150); await shot(browser, s, `hero-drift-${i / 2 + 1}`); }
    await done();
    const still = await open(1366, 768, false, 'dark', 'reduce');
    const moving = await evalIn(browser, still.s, "document.querySelector('.hero').getAnimations({ subtree: true }).filter((x) => x.playState === 'running').length");
    result('hero: with less motion asked for, nothing on the first screen moves', moving === 0, { moving });
    await still.done();
  } finally { await close(); files.server.close(); }
}

module.exports = checkHero;
