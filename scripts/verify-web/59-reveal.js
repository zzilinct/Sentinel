'use strict';
/**
 * reveal    The home page's painted portrait (reveal.js): the liquid blob under the pointer paints the teaser's mask over
 *           the face, and the mask carries its holographic touches in the chosen colour. On a computer and a phone, dark
 *           and light, gold and sapphire, and under reduced motion. Proved by reading the pixels over the face: the sweep
 *           of a pointer (a finger, on the phone) changes them, they heal by themselves, the button paints the mask on and
 *           off, the colour used is the page's own, and at rest no frame runs. A control page, loaded without reveal.js,
 *           must fail the same proof, so the proof is seen failing without the effect. Photographs: reveal-<setup>.png.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, until } = require('./_shared');

const SETUPS = [
  { id: 'computer-dark-gold', phone: false, theme: 'dark', accent: 'gold' },
  { id: 'computer-light-sapphire', phone: false, theme: 'light', accent: 'sapphire' },
  { id: 'phone-dark-gold', phone: true, theme: 'dark', accent: 'gold' },
  { id: 'phone-light-sapphire', phone: true, theme: 'light', accent: 'sapphire' },
  { id: 'phone-dark-larger-rose', phone: true, theme: 'dark', accent: 'rose', larger: true }
];
const INTO_VIEW = "document.querySelector('.reveal__plane').scrollIntoView({ block: 'center', behavior: 'instant' }); true";
const S = 'window.SentinelReveal && window.SentinelReveal.state()';
const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

async function checkReveal() {
  if (!fs.existsSync(path.join(STATIC, 'assets', 'js', 'reveal.js'))) throw new Error(`no static build with reveal.js in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  const errors = [];
  browser.on('Runtime.exceptionThrown', (p) => errors.push(`exception: ${p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text}`));
  browser.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error' || p.type === 'assert') errors.push(`console.${p.type}: ${p.args.map((a) => a.value || a.description || '').join(' ')}`); });

  const open = async ({ phone, theme, accent, reduce, block, larger }) => {
    const { targetId, sessionId: s } = await openPage(browser);
    await browser.send('Runtime.enable', {}, s);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] }, s);
    if (phone) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
    } else await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, s);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('sentinel:accent', '${accent}'); ${larger ? "localStorage.setItem('sentinel:type', JSON.stringify({ text: 'larger', density: 'comfortable' }));" : ''} } catch (e) {}` }, s);
    if (block) { await browser.send('Network.enable', {}, s); await browser.send('Network.setBlockedURLs', { urls: ['*reveal.js'] }, s); }
    await goto(browser, s, `${files.base}/index.html`, "document.querySelector('.reveal__plane')");
    return { s, ev: (e) => evalIn(browser, s, e), close: () => browser.send('Target.closeTarget', { targetId }).catch(() => {}) };
  };

  // A pointer's sweep over the face (a finger's drag, on a phone): mostly sideways, so a touch is not taken for a scroll.
  const sweep = async (p, phone) => {
    const f = await p.ev('window.SentinelReveal.face()');
    const at = (i) => { const t = i / 44; return { x: f.x + f.w * 0.6 * Math.sin(t * Math.PI * 6), y: f.y + f.h * 0.34 * Math.sin(t * Math.PI * 2 + 1) }; };
    const send = (type, pt) => phone ? browser.send('Input.dispatchTouchEvent', { type, touchPoints: pt ? [pt] : [] }, p.s) : browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none' }, p.s);
    if (phone) await send('touchStart', at(0));
    for (let i = phone ? 1 : 0; i <= 44; i++) { await send('touchMove', at(i)); await sleep(16); }
    if (phone) await send('touchEnd', null);
  };
  const probe = (p) => p.ev('window.SentinelReveal.probe()');
  const rest = (p) => until(browser, p.s, `(() => { const s = ${S}; return s && s.tease === -1 && !s.running && s.mass === 0 && s.sweep === (s.held ? 1 : 0); })()`, 20000);
  const press = async (p) => { await p.ev("document.querySelector('[data-reveal-toggle]').click(); true"); };

  /** What the effect must do. Returns what is wrong, one line each (none: it works). */
  const exercise = async (p, phone) => {
    const bad = [];
    await p.ev(INTO_VIEW);
    const live = await until(browser, p.s, `(() => { const s = ${S}; return s && s.live && s.drawn > 0; })()`, 30000);
    if (!live) return ['the painting never went live (no SentinelReveal, or nothing drawn)'];
    if (!(await rest(p))) bad.push(`it did not come to rest after its first brush pass: ${JSON.stringify(await p.ev(S))}`);
    const p0 = await probe(p);
    if (!p0 || !p0.some((v) => v > 20)) return bad.concat('the canvas over the painting is blank');
    // At rest no frame runs.
    const f1 = (await p.ev(S)).frames; await sleep(1200); const f2 = (await p.ev(S)).frames;
    if (f2 !== f1) bad.push(`frames ran at rest (${f1} then ${f2})`);
    // The sweep paints the mask over the face, then it heals by itself.
    await p.ev('window.SentinelReveal.cost(true)');
    await sweep(p, phone);
    p.cost = await p.ev('window.SentinelReveal.cost(false)');
    const p1 = await probe(p);
    const d1 = diff(p0, p1);
    if (!(d1 > 4)) bad.push(`the sweep did not change the face (mean change ${d1.toFixed(1)})`);
    if (!(await rest(p))) bad.push('the liquid did not drain, or the loop did not stop');
    const d2 = diff(p0, await probe(p));
    if (!(d2 < 3)) bad.push(`the face did not heal (still ${d2.toFixed(1)} from before)`);
    // The button paints the mask on, and off.
    await press(p);
    if (!(await until(browser, p.s, `(() => { const s = ${S}; return s.held && s.sweep > 0.99 && !s.running; })()`, 8000))) bad.push('the button did not paint the mask on');
    const p3 = await probe(p);
    if (!(diff(p0, p3) > 6)) bad.push('the face did not change with the button pressed');
    if ((await p.ev("document.querySelector('[data-reveal-toggle]').getAttribute('aria-pressed')")) !== 'true') bad.push('the button does not say it is pressed');
    // The holographic touches are really there: the same mask without them differs by a measurable amount, and on a
    // computer the sheen moves when the pointer does (a different place, a different tilt).
    const plain = await p.ev('window.SentinelReveal.probe(true)');
    const ds = diff(p3, plain);
    if (!(ds > 3)) bad.push(`the sheen and scan lines add nothing visible to the mask (mean ${ds.toFixed(1)} from the plain mask)`);
    p.sheen = +ds.toFixed(1);
    if (!phone) {
      const f = await p.ev('window.SentinelReveal.face()');
      const pl = await p.ev("(() => { const r = document.querySelector('.reveal__plane').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })()");
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pl.l + pl.w * 0.08, y: f.y, button: 'none' }, p.s);
      await rest(p); const a1 = await probe(p);
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pl.l + pl.w * 0.92, y: f.y, button: 'none' }, p.s);
      await rest(p); const a2 = await probe(p);
      p.tilt = +diff(a1, a2).toFixed(1);
      if (!(p.tilt > 1.5)) bad.push(`the sheen does not follow the pointer (mean change ${p.tilt})`);
    }
    await shot(browser, p.s, `reveal-${p.id}`);
    await press(p);
    await rest(p);
    if (!(diff(p0, await probe(p)) < 3)) bad.push('the mask did not come off');
    // The holographic touches are drawn in the page's own colour.
    const st = await p.ev(S), want = await p.ev("getComputedStyle(document.documentElement).getPropertyValue('--gold-rgb').trim().split(/\\s+/).map(Number)");
    if (!want.every((v, i) => Math.abs(v - st.colour[i]) <= 1)) bad.push(`the touches are not the page's colour (${st.colour} against ${want})`);
    p.colour = st.colour;
    return bad;
  };

  try {
    const colours = {}, costs = [];
    for (const setup of SETUPS) {
      const p = { ...(await open(setup)), id: setup.id };
      const bad = await exercise(p, setup.phone);
      colours[setup.accent] = p.colour;
      result(`reveal (${setup.id}): the pointer paints the mask over the face, it heals, the button does the same, no frame runs at rest, and the touches take the page's colour`, !bad.length, bad.concat(p.colour ? `colour ${p.colour}, sheen adds ${p.sheen} (mean over the face), pointer moves it ${p.tilt === undefined ? 'n/a' : p.tilt}` : []));
      if (p.cost) costs.push([setup.id, p.cost]);
      await p.close();
    }
    result('reveal: gold and sapphire give different touches', colours.gold && colours.sapphire && diff(colours.gold, colours.sapphire) > 20, colours);

    // What a frame costs while the pointer paints (the loop's own work with the draw call, in ms, and the gap between frames).
    // A software GL on a CI runner is the slow end of a modest PC, so it is shown, with a ceiling only to catch a blow-up.
    result('reveal: the cost of a frame while painting', costs.length > 0 && costs.every(([, c]) => c.n >= 10 && c.p95 < 50), costs.map(([id, c]) => `${id}: ${JSON.stringify(c)}`));

    // Calm motion: no WebGL, no frame, the picture swaps with the button.
    const r = await open({ phone: false, theme: 'dark', accent: 'gold', reduce: true });
    await r.ev(INTO_VIEW);
    await sleep(1500);
    const before = await r.ev("({ src: document.querySelector('.reveal__frame img').getAttribute('src'), canvas: !document.querySelector('.reveal__frame canvas').hidden, state: " + S + " })");
    await press(r); await sleep(300);
    const after = await r.ev("document.querySelector('.reveal__frame img').getAttribute('src')");
    await shot(browser, r.s, 'reveal-reduced');
    const rs = await r.ev(S);
    result('reveal (reduced motion): the painting is still, no frame runs, and the button swaps in the masked picture',
      before.src.endsWith('painting.webp') && !before.canvas && rs.frames === 0 && after.endsWith('painting-masked.webp'), { before: before.src, after, frames: rs.frames });
    await r.close();

    // The proof must fail without the effect: the same page with reveal.js blocked.
    const c = await open({ phone: false, theme: 'dark', accent: 'gold', block: true });
    const cbad = await exercise(c, false);
    result('reveal: the proof fails on a page without the effect (control)', cbad.length > 0, cbad);
    await c.close();

    result('reveal: no console errors', !errors.length, errors);
  } finally {
    await close();
    files.server.close();
  }
}

module.exports = checkReveal;
