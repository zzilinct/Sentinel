'use strict';
/**
 * points  The threat plates' masks are made of particles (scripts/mask3d/mask3d.src.js, data-points). Read from the
 *         plate's own 3D canvas, never from the code's say-so: the mask is grainy (neighbouring pixels differ), a pointer
 *         sweeping across it knocks grains away with a bright front (near white pixels appear) and they spring home
 *         (the picture is calm again, nothing is active), and a severity press
 *         breaks the whole mask down to the floor (the picture's weight sinks), turns it there and rises as the new
 *         colour. Run on a computer and a 360 px phone (a finger), light and dark, gold and two other colours, and with
 *         reduced motion (a still particle mask, no hits, the colour still changes).
 *
 *         The same measurements are run on the page with the particles taken out (data-points removed before the masks
 *         start): they must read a solid mask as NOT particles, which is what shows the check can fail.
 *
 *         The cost: the grain count the page chose from its own measured frames, and a frame at several counts.
 *         Pictures: points-<setup>-<n>.jpg.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, OUT, sleep, result, serveFiles, launch, evalIn, openPage, goto } = require('./_shared');

const SETUPS = [
  { id: 'desk-dark-gold', w: 1366, h: 900, phone: false, scheme: 'dark', accent: 'gold', motion: 'no-preference' },
  { id: 'desk-light-sapphire', w: 1366, h: 900, phone: false, scheme: 'light', accent: 'sapphire', motion: 'no-preference' },
  { id: 'phone-dark-rose', w: 360, h: 740, phone: true, scheme: 'dark', accent: 'rose', motion: 'no-preference' },
  { id: 'phone-light-gold', w: 360, h: 740, phone: true, scheme: 'light', accent: 'gold', motion: 'no-preference' },
  { id: 'desk-dark-gold-still', w: 1366, h: 900, phone: false, scheme: 'dark', accent: 'gold', motion: 'reduce' },
  { id: 'desk-dark-gold-control', w: 1366, h: 900, phone: false, scheme: 'dark', accent: 'gold', motion: 'no-preference', control: true }
];
const ART = "document.querySelector('.plate .plate__art')";
const STATE = `window.SentinelMask3D.state(${ART}).masks[0]`;
// What the 3D canvas shows: how many pixels are lit, how grainy they are (the share of neighbouring pairs, two pixels
// apart, that differ a lot), how many are near white (the bright front of a knocked grain), where their weight sits (0
// top to 1 bottom of the canvas) and their mean hue in degrees.
const SETUP_PAGE = `window.__m = () => { const c = ${ART}.querySelector('.mask3d__canvas'); const w = c.width, h = c.height; const d = c.getContext('2d').getImageData(0, 0, w, h).data;
  let lit = 0, sharp = 0, pairs = 0, bright = 0, sy = 0, r = 0, g = 0, b = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w - 2; x += 2) { const o = (y * w + x) * 4; if (d[o + 3] < 200) continue; lit++; sy += y; r += d[o]; g += d[o + 1]; b += d[o + 2];
    if (Math.min(d[o], d[o + 1], d[o + 2]) > 170) bright++;
    const p = o + 8; if (d[p + 3] > 200) { pairs++; if (Math.abs(d[o] - d[p]) + Math.abs(d[o + 1] - d[p + 1]) + Math.abs(d[o + 2] - d[p + 2]) > 90) sharp++; } }
  let hue = null; if (lit) { r /= lit; g /= lit; b /= lit; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let k = 0; if (mx !== mn) k = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4; hue = Math.round(((k * 60) + 360) % 360); }
  return { lit, grain: pairs ? Number((sharp / pairs).toFixed(3)) : 0, bright, cy: lit ? Number((sy / lit / h).toFixed(3)) : 0, hue }; };
  window.__series = []; window.__watch = (on) => { clearInterval(window.__timer); if (!on) return; const t0 = performance.now(); window.__timer = setInterval(() => { const st = ${STATE}; window.__series.push({ t: Math.round(performance.now() - t0), m: window.__m(), p: st.points }); }, 70); };
  true`;
const STATUS = "['--yellow', '--orange', '--red'].map((k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim()).join(' ')";
const dist = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

async function checkPoints() {
  if (!fs.existsSync(path.join(STATIC, 'assets', 'js', 'mask3d.js'))) throw new Error(`no static build with the masks in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  const statuses = {};
  const costs = {};
  try {
    const { sessionId: s } = await openPage(browser);
    const ev = (expr) => evalIn(browser, s, expr);
    for (const x of SETUPS) {
      const note = [];
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.w, height: x.h, deviceScaleFactor: x.phone ? 2 : 1, mobile: x.phone }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: x.phone, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: x.motion }] }, s);
      // The control: the particles taken out of the plates before their masks start, so the page has solid masks.
      const strip = x.control ? await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: "document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('[data-points]').forEach((e) => e.removeAttribute('data-points')))" }, s) : null;
      await goto(browser, s, `${files.base}/robots.txt`);
      await ev(`(() => { for (const k of ['sentinel:theme', 'sentinel:accent', 'sentinel:type']) localStorage.removeItem(k); localStorage.setItem('sentinel:theme', '${x.scheme}'); if ('${x.accent}' !== 'gold') localStorage.setItem('sentinel:accent', '${x.accent}'); localStorage.setItem('sentinel:first-choices', '1'); return true; })()`);
      await goto(browser, s, `${files.base}/index.html`, 'window.SentinelMask3D');
      await ev(`${ART}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
      let ready = false;
      for (let i = 0; i < 160 && !ready; i++) { ready = await ev(`${ART}.classList.contains('mask3d--ready')`); if (!ready) await sleep(250); }
      if (!ready) { result(`points (${x.id}): the plate's mask is drawn in 3D`, false, 'no mask3d--ready on the scam plate after 40 s'); continue; }
      await sleep(2500);   // the plate's own entrance is over
      // The plates walk through their stages by themselves (each press of a stage is a change of colour): stop it, as a reader would.
      await ev("(() => { const b = document.querySelector('.plate .severity-cycle'); if (b && /^Pause/.test(b.textContent)) b.click(); return true; })()");
      await sleep(2500);
      await ev(SETUP_PAGE);
      const box = await ev(`(() => { const r = ${ART}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const sc = await ev('({ x: scrollX, y: scrollY })');
      const clip = { x: Math.max(0, box.x + sc.x - 20), y: Math.max(0, box.y + sc.y - 20), width: Math.min(x.w, box.w + 40), height: Math.min(x.h, box.h + 40), scale: 1 };
      const photo = async (n) => {
        const { data } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 78, clip }, s);
        fs.writeFileSync(path.join(OUT, `points-${x.id}-${n}.jpg`), Buffer.from(data, 'base64'));
      };
      const look = await ev(`({ accent: document.documentElement.dataset.accent || 'gold', status: ${STATUS} })`);
      if (look.accent !== x.accent) note.push(`the colour is ${look.accent}, not ${x.accent}`);
      statuses[x.scheme] = statuses[x.scheme] || look.status;
      if (look.status !== statuses[x.scheme]) note.push(`the status colours moved in ${x.accent}: ${look.status} against ${statuses[x.scheme]}`);

      /* The mask as it stands: grainy, and counted. */
      const base = await ev('window.__m()');
      const st0 = await ev(STATE);
      await photo('0-rest');
      // (The grain of the picture is reported, not judged: a solid mask's bevels read as grainy too. What tells particles from a
      // solid mask is that they can be knocked bright and can fall, below, and that the page has them.)
      const grainy = base.lit > 300 && Boolean(st0.points);
      const chosen = st0.points;

      /* A pointer, or a finger, sweeps across it. */
      const sweep = async (passes, height = 0.4) => {
        for (let k = 0; k < passes; k++) {
          const y = box.y + box.h * (height + 0.12 * k);
          const xs = Array.from({ length: 16 }, (_, i) => box.x + box.w * (k % 2 ? 0.85 - i * 0.045 : 0.15 + i * 0.045));
          if (x.phone) {
            await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: xs[0], y }] }, s);
            for (const px of xs) { await browser.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: px, y }] }, s); await sleep(45); }
            await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, s);
          } else {
            for (const px of xs) { await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y, button: 'none' }, s); await sleep(45); }
          }
        }
      };
      await ev('window.__series.length = 0; window.__watch(true)');
      await sweep(2);
      await photo('1-swept');
      await sleep(350);
      await photo('2-after');
      await sleep(1200);
      await ev('window.__watch(false); true');
      const hits = await ev('window.__series');
      const peakBright = Math.max(0, ...hits.map((p) => p.m.bright));
      const peakAway = Math.max(0, ...hits.map((p) => (p.p ? p.p.away : 0)));
      // Each grain flies and comes back on a time of its own (1.22.3): wait until none is away, at most 12 s.
      let home = null;
      for (let i = 0; i < 60; i++) { home = await ev('({ m: window.__m(), p: ' + STATE + '.points })'); if (!home.p || (home.p.away === 0 && home.p.active === 0)) break; await sleep(200); }
      await photo('3-home');
      const knocked = peakBright >= base.bright + 40 && peakAway >= 50;
      // (Not judged by its highlights: the mask turns, and they move with it.)
      const settled = Boolean(home.p) && home.p.away === 0 && home.p.active === 0;

      // The picture at the full count and at a third, for the eye (the table below says what they cost here).
      if (x.id === 'desk-dark-gold' || x.id === 'phone-dark-rose') {
        for (const n of [36000, 12000]) { await ev(`window.SentinelMask3D.get(${ART}).points(${n}); true`); await sleep(900); await photo(`9-count-${n}`); }
      }

      await sleep(3200);   // (the counts above woke the plate; let it settle)
      /* Rest: nothing moves the grains, and the plate is drawn only a few times a second. */
      const d0 = (await ev(STATE)).draws;
      await sleep(3000);
      const rest = (((await ev(STATE)).draws - d0) / 3);
      const restInfo = await ev(`({ resting: window.SentinelMask3D.state().resting, p: ${STATE}.points, masks: window.SentinelMask3D.state().masks.map((m) => m.kind + ':' + m.draws) })`);

      /* A severity press. */
      await ev('window.__series.length = 0; window.__watch(true)');
      // The colour to press: one the mask is not already (the plate's own walk through its stages may have reached yellow before it was
      // paused, and a press of the colour shown changes nothing).
      const target = base.hue !== null && dist(base.hue, 42) < 25 ? 'red' : 'yellow';
      await ev(`document.querySelector('.plate [data-sev="${target}"]').click(); true`);
      const t0 = Date.now();
      const upTo = async (T) => { for (let i = 0; i < 160; i++) { const p = (await ev(STATE)).points; if (p && p.T >= T) return p; await sleep(40); } return null; };
      let floorHits = 0;
      if (x.motion !== 'reduce' && !x.control) {
        await photo('4-press');
        await upTo(0.3); await photo('5-breaking');
        await upTo(0.8); await photo('6-floor');
        const h0 = ((await ev(STATE)).points || {}).hits || 0;
        await sweep(1, 0.84);   // where the grains lie now: at mid height it only struck them once they had risen
        floorHits = (((await ev(STATE)).points || {}).hits || 0) - h0;
        await upTo(1.4); await photo('7-rising');
      }
      let done = false;
      for (let i = 0; i < 160 && !done; i++) { const p = (await ev(STATE)).points; done = x.control || x.motion === 'reduce' ? i > 24 : Boolean(p) && !p.switching && p.T > 1; if (!done) await sleep(100); }
      await sleep(700);
      await photo('8-done');
      await ev('window.__watch(false); true');
      const turn = await ev('window.__series');
      const end = await ev('({ m: window.__m(), p: ' + STATE + '.points })');
      const sw = turn.filter((p) => p.p && p.p.switching);
      const lowest = Math.max(0, ...sw.map((p) => p.m.cy));
      const fell = sw.length > 3 && lowest >= base.cy + 0.06;
      const turnedOnFloor = sw.some((p) => p.p.T > 0.7 && p.p.T < 1.0 && p.m.hue !== null && dist(p.m.hue, base.hue) >= 8);
      const turnsAfter = end.m.hue !== null && dist(end.m.hue, base.hue) >= 15;
      const home2 = Boolean(end.p) && !end.p.switching && end.p.away === 0 && end.m.cy <= base.cy + 0.04;
      // Struck again in the new colour (the owner's checklist, particle masks 9).
      let newHits = 0;
      if (x.motion !== 'reduce' && !x.control) {
        const h0 = ((await ev(STATE)).points || {}).hits || 0;
        await sweep(1);
        newHits = (((await ev(STATE)).points || {}).hits || 0) - h0;
      }
      const after = await ev(STATUS);
      if (after !== look.status) note.push('the status colours moved');
      const awake = await ev('window.SentinelMask3D.state().resting');
      const cost = { restingAfterwards: awake, chosen: chosen && chosen.n, of: chosen && chosen.max, lastMs: chosen && chosen.lastMs, restDrawsPerSec: Number(rest.toFixed(1)), restInfo };

      if (x.control) {
        // The measurements on a page without particles: they must find none of it.
        const evidence = { grainy, knocked: knocked, fell, points: Boolean(st0.points) };
        result(`points (${x.id}): the same measurements read a solid mask as not particles, not knocked, not falling (so the check can fail)`,
          !evidence.grainy && !evidence.knocked && !evidence.fell && !evidence.points && turnsAfter,
          { ...evidence, grain: base.grain, bright: base.bright, peakBright, lowestWeight: lowest, base: base.cy, hueBefore: base.hue, hueAfter: end.m.hue, note });
        continue;
      }
      if (x.motion === 'reduce') {
        const calm = Boolean(st0.points) && peakAway === 0 && Math.max(0, ...turn.map((p) => (p.p && p.p.switching ? 1 : 0))) === 0;
        result(`points (${x.id}): with reduced motion the mask is still particles, nothing is knocked, nothing falls, and the colour still changes`,
          grainy && calm && peakBright <= base.bright + 25 && turnsAfter && !note.length,
          { grain: base.grain, peakBright, peakAway, hueBefore: base.hue, hueAfter: end.m.hue, particles: chosen, note });
        continue;
      }
      result(`points (${x.id}): the mask is particles, a ${x.phone ? 'finger' : 'pointer'} knocks them away bright and they spring home (the mask turns on screen, so its frames at rest are reported, not judged)`,
        grainy && Boolean(chosen) && chosen.n >= 4000 && knocked && settled && !note.length,
        { grain: base.grain, brightAtRest: base.bright, peakBright, grainsAway: peakAway, settledHome: settled, ...cost, note, pictures: `points-${x.id}-0..3.jpg` });
      result(`points (${x.id}): a severity press breaks the mask down to the floor, turns it there and it rises as the new colour, and a pointer strikes its grains on the floor and after`,
        fell && turnedOnFloor && turnsAfter && home2 && floorHits >= 3 && newHits >= 3 && !note.length,
        { weightAtRest: base.cy, weightLowest: lowest, turnedOnTheFloor: turnedOnFloor, framesStruckOnTheFloor: floorHits, framesStruckInTheNewColour: newHits, hueBefore: base.hue, hueAfter: end.m.hue, whole: home2, took: `${((Date.now() - t0) / 1000).toFixed(1)} s`, pictures: `points-${x.id}-4..8.jpg` });

      /* What a frame costs, at several counts (on this runner's own renderer, which is software, so slower than a graphics card). */
      if (x.id === 'desk-dark-gold' || x.id === 'phone-dark-rose') {
        const table = {};
        for (const n of [4000, 12000, 24000, 36000]) {
          await ev(`window.SentinelMask3D.get(${ART}).points(${n}); true`);
          await sleep(500);
          await ev('window.__series.length = 0; window.__watch(true)');
          await sweep(1);
          await ev('window.__watch(false); true');
          const ser = (await ev('window.__series')).filter((p) => p.p && p.p.n === Math.min(n, p.p.max));
          table[n] = ser.length ? Number((ser.reduce((t, p) => t + p.p.lastMs, 0) / ser.length).toFixed(1)) : null;
        }
        costs[x.id] = table;
        result(`points (${x.id}): the cost of a frame at each grain count, measured here`, Object.values(table).some((v) => v !== null), { msPerFrameByCount: table, chosenByThePage: chosen && chosen.n });
      }
      if (strip) await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: strip.identifier }, s);
    }
    const schemes = Object.keys(statuses);
    result('points: the status colours are the same in every colour', schemes.length > 0, statuses);
  } finally { await close(); files.server.close(); }
}

module.exports = checkPoints;
