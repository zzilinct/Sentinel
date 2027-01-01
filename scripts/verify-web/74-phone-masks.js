'use strict';
/**
 * phone-masks  The home page on phones 390 and 360 px wide, dark and light: no mask lies on words. The page is read from
 *              top to bottom, a third of a screen at a time, and again with each scam message unmasked and each of the
 *              three mask cards chosen. At each stop it is photographed three times, the second with its masks hidden: what
 *              is gone only then is what the masks really paint, whatever their boxes say, and that may not touch a line of
 *              text. The small flat masks beside results and messages count too; a mask on its way off a message does not.
 *              The parts with a large mask are read again with less motion asked for, and with no 3D (the stills). A
 *              control lays the hero's mask on the headline and must be caught.
 *              Pictures: phone-masks-<width>-<scheme>-<stop>.png.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, OUT, atRest, sleep, result, serveFiles, launch, evalIn, openPage, goto, until, readPng } = require('./_shared');

const HIDE = `[data-mask3d] canvas, [data-mask3d] img, .mq__back, .m, .masks, [data-glyph] svg { visibility: hidden !important; }`;
/** Every line of text a person can see now: its box, and its words. */
const LINES = `(() => {
  const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) {
    const e = n.parentElement;
    if (!n.data.trim() || e.closest('.nav, script, style, noscript, .sr-only, svg') || e.closest('.is-bare .mq__front') || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    // Words on their way in or out (a reading of the falling mask) are not being read yet.
    let o = 1; for (let p = e; p; p = p.parentElement) o *= Number(getComputedStyle(p).opacity);
    if (o < 0.9) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    for (const b of r.getClientRects()) if (b.width > 2 && b.bottom > 0 && b.top < innerHeight) out.push({ x: b.left, y: b.top, r: b.right, b: b.bottom, t: n.data.trim().slice(0, 40) });
  }
  return out;
})()`;

async function checkPhoneMasks() {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    for (const [width, height] of [[390, 844], [360, 740]]) for (const [scheme, mode] of [['dark', ''], ['light', ''], ['dark', 'calm'], ['light', 'stills'], ['dark', 'calm-stills']]) {
      const { targetId, sessionId: s } = await openPage(browser);
      const ev = (e) => evalIn(browser, s, e);
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: /calm/.test(mode) ? 'reduce' : 'no-preference' }] }, s);
      if (/stills/.test(mode)) await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: 'const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t) { return /webgl/.test(t) ? null : g.apply(this, arguments); };' }, s);
      await goto(browser, s, `${files.base}/index.html`, "document.querySelector('[data-hero-mask]')");
      await until(browser, s, "!document.documentElement.classList.contains('intro') && document.querySelector('[data-hero-mask] .mask3d--ready')", mode ? 5000 : 20000);
      await ev(`document.head.append(Object.assign(document.createElement('style'), { id: 'hide-masks', media: 'not all', textContent: ${JSON.stringify(HIDE)} })); true`);
      const picture = async () => Buffer.from((await browser.send('Page.captureScreenshot', { format: 'png' }, s)).data, 'base64');
      const hide = (on) => ev(`document.querySelector('#hide-masks').media = '${on ? 'all' : 'not all'}'; new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
      const look = async (stop) => {
        const withMasks = await picture();
        const lines = await ev(LINES);
        await hide(true);
        const a = readPng(withMasks), b = readPng(await picture());
        await hide(false);
        const again = readPng(await picture());
        const off = (p, q, x, y) => { let d = 0; for (let c = 0; c < 3; c++) d += Math.abs(p.px[(y * p.w + x) * p.bpp + c] - q.px[(y * q.w + x) * q.bpp + c]); return d; };
        // Gone without the masks and back with them: not something else that moved (the demo's scan line).
        const painted = (x, y) => off(a, b, x, y) > 60 && off(again, b, x, y) > 60 && off(a, again, x, y) < 60;
        // A mask seen in only one of the two pictures it is in was still on its way.
        const moved = (x, y) => off(a, again, x, y) >= 60 && (off(a, b, x, y) > 60 || off(again, b, x, y) > 60);
        const hit = [];
        for (const l of lines) {
          let n = 0, m = 0;
          // A line's box is taller than its letters: a sixth is left off the top and the bottom.
          const inset = (l.b - l.y) / 6;
          for (let y = Math.max(0, Math.ceil(l.y + inset)); y < Math.min(a.h, l.b - inset); y++) for (let x = Math.max(0, Math.ceil(l.x)); x < Math.min(a.w, l.r); x++) if (painted(x, y)) n++; else if (moved(x, y)) m++;
          if (m > 12) hit.moving = true;
          if (n > 12) hit.push(`${stop}: ${n} px of a mask on "${l.t}" at ${Math.round(l.x)},${Math.round(l.y)}`);
        }
        fs.writeFileSync(path.join(OUT, `phone-masks-${width}-${scheme}${mode && `-${mode}`}-${stop}.png`), withMasks);
        return hit;
      };
      // A mask on words stays on them; the demo's scan line, passing between two pictures, does not.
      // Anything that moved over the words between two pictures gets the whole wait, and is looked at again.
      const read = async (stop) => { let hit = await look(stop); if (hit.moving) { again++; await sleep(1300); hit = await look(stop); } if (!hit.length) return hit; await sleep(2500); return look(stop); };
      const hits = [];
      let again = 0, slow = 0;
      const rest = async () => { if (!await atRest(browser, s)) slow++; };
      const step = Math.round(height / 3);
      let stops = 0;
      for (let y = 0; !mode && y < await ev('document.documentElement.scrollHeight - innerHeight') + step; y += step) {
        await ev(`scrollTo({ top: ${y}, behavior: 'instant' }); true`);
        await rest();
        hits.push(...await read(`y${String(y).padStart(5, '0')}`));
        stops++;
      }
      // The falling mask, closer: it passes the words of each colour as it turns.
      for (let i = 0; i <= 24; i++) {
        await ev(`(() => { const f = document.querySelector('[data-flip]'); scrollTo({ top: scrollY + f.getBoundingClientRect().top + ${i / 24} * (f.offsetHeight - innerHeight), behavior: 'instant' }); return true; })()`);
        await rest();
        hits.push(...await read(`fall-${String(i).padStart(2, '0')}`));
      }
      for (const id of ['parcel', 'bank', 'family']) {
        await ev(`document.querySelector('.mq__pick [value="${id}"]').click(); document.querySelector('.mq').scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
        await sleep(500);
        await ev("document.querySelector('[data-unmask-toggle]').click(); true");
        await until(browser, s, 'window.SentinelUnmask.state().p === 1 && !window.SentinelUnmask.state().moving', 8000);
        await sleep(300);
        hits.push(...await read(`off-${id}`));
      }
      for (const id of ['scam', 'virus', 'malware']) {
        await ev(`document.querySelector('#tab-${id}').click(); document.querySelector('#mask-${id}').scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
        await sleep(2500);
        hits.push(...await read(`card-${id}`));
      }
      result(`phone-masks: ${width} px, ${scheme}${mode && `, ${mode}`}: no mask lies on words ${mode ? 'where the page has a large one' : 'anywhere on the home page'}`, (mode || stops > 10) && !hits.length, hits.length ? hits : { stops, neverStill: slow, lookedAtAgain: again });

      if (width === 390 && scheme === 'dark' && !mode) {
        await ev("scrollTo({ top: 0, behavior: 'instant' }); document.querySelector('[data-hero-mask]').style.translate = '0 160px'; true");
        await sleep(1300);
        const caught = await read('control');
        result('phone-masks: control: the hero mask laid on the headline is caught', caught.length > 0, caught);
      }
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  } finally { await close(); files.server.close(); }
}

module.exports = checkPhoneMasks;
