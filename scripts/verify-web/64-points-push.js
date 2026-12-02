'use strict';
/**
 * points-push  The owner's bug (1.22.2): the threat plates' masks looked like a still picture that warped under the
 *              pointer and then became a solid 3D model. Read from the plate's own 3D canvas, on a computer (a mouse)
 *              and a 360 px phone (a finger):
 *   (a) once the mask is ready its still pictures are invisible and the canvas shows particles: inside the mask's
 *       outline the page shows between the grains (holes), and most lit pixels border an unlit one (edges). A solid
 *       surface has neither.
 *   (b) a sweep across it knocks grains away (pixels light where the mask was not, near white ones appear), and a fast
 *       swipe throws more than a slow pass along the same line.
 *   (c) after the pointer leaves and every grain is home, the canvas still shows particles and the masks run no frame
 *       for 5 s (the page's mask clock does not tick, no mask is drawn).
 *   (d) a second sweep reacts again.
 *   (e) the hit reads as sparkling sand: of the pixels the swipe makes glow, under 40% are near white.
 *   With reduced motion: particles, drawn once, and a sweep moves nothing.
 *   Pictures: points-push-<setup>-film-NN.jpg, the canvas every 100 ms through a sweep, and points-push-<setup>-*.jpg.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, OUT, sleep, result, serveFiles, launch, evalIn, openPage, goto } = require('./_shared');

const SETUPS = [
  { id: 'desk-dark', w: 1366, h: 900, phone: false, scheme: 'dark', motion: 'no-preference' },
  { id: 'desk-light', w: 1366, h: 900, phone: false, scheme: 'light', motion: 'no-preference' },
  { id: 'phone-dark', w: 360, h: 740, phone: true, scheme: 'dark', motion: 'no-preference' },
  { id: 'desk-still', w: 1366, h: 900, phone: false, scheme: 'dark', motion: 'reduce' }
];
const ART = "document.querySelector('.plate .plate__art')";
const STATE = `window.SentinelMask3D.state(${ART})`;
// What the canvas shows. holes: the share of pixels inside the outline (each row, from its first lit pixel to its last)
// that are unlit; edges: the share of lit pixels with an unlit neighbour; bright: near white pixels; thrown: lit pixels
// clear of the mask as it stood at the baseline (window.__setBase).
const SETUP_PAGE = `(() => {
  const cv = () => ${ART}.querySelector('.mask3d__canvas');
  window.__px = () => { const c = cv(); return c.getContext('2d').getImageData(0, 0, c.width, c.height); };
  window.__m = () => { const im = window.__px(); const w = im.width, h = im.height, d = im.data; const base = window.__base;
    let lit = 0, edge = 0, span = 0, holes = 0, bright = 0, hot = 0, thrown = 0;
    const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] >= 128;
    for (let y = 0; y < h; y++) { let first = -1, last = -1;
      for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; if (d[o + 3] < 128) continue; if (first < 0) first = x; last = x; lit++;
        if (Math.min(d[o], d[o + 1], d[o + 2]) > 170) bright++;
        if (d[o + 1] > 110) hot++;
        if (base && !base[y * w + x]) thrown++;
        if (!on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1)) edge++; }
      if (first >= 0) for (let x = first; x <= last; x++) { span++; if (d[(y * w + x) * 4 + 3] < 128) holes++; } }
    return { lit, holes: span ? Number((holes / span).toFixed(3)) : 0, edges: lit ? Number((edge / lit).toFixed(3)) : 0, bright, hot, thrown }; };
  // The baseline: where the mask stands, widened by about 2% of the canvas, so the mask's own slow float is not counted as
  // grains thrown; only grains knocked clear of it are.
  window.__setBase = () => { const im = window.__px(); const w = im.width, h = im.height, d = im.data; const r = Math.max(4, Math.round(w * 0.02));
    const a = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) a[i] = d[i * 4 + 3] >= 128 ? 1 : 0;
    const b = new Uint8Array(w * h); for (let y = 0; y < h; y++) { let last = -1e9; for (let x = 0; x < w; x++) { if (a[y * w + x]) last = x; if (x - last <= r) b[y * w + x] = 1; } last = 1e9; for (let x = w - 1; x >= 0; x--) { if (a[y * w + x]) last = x; if (last - x <= r) b[y * w + x] = 1; } }
    const c = new Uint8Array(w * h); for (let x = 0; x < w; x++) { let last = -1e9; for (let y = 0; y < h; y++) { if (b[y * w + x]) last = y; if (y - last <= r) c[y * w + x] = 1; } last = 1e9; for (let y = h - 1; y >= 0; y--) { if (b[y * w + x]) last = y; if (last - y <= r) c[y * w + x] = 1; } }
    window.__base = c; return true; };
  window.__hidden = () => { const a = ${ART}; const c = cv(); return { imgs: [...a.querySelectorAll('img')].map((i) => getComputedStyle(i).opacity), canvas: getComputedStyle(c).opacity }; };
  window.__series = []; window.__watch = (on) => { clearInterval(window.__timer); if (!on) return; const t0 = performance.now();
    window.__timer = setInterval(() => { const st = ${STATE}; window.__series.push({ t: Math.round(performance.now() - t0), m: window.__m(), p: st.masks[0] && st.masks[0].points }); }, 60); };
  window.__film = []; window.__filming = (on) => { clearInterval(window.__ft); if (!on) return; window.__ft = setInterval(() => window.__film.push(cv().toDataURL('image/jpeg', 0.85)), 100); };
  window.__frames = () => { const st = ${STATE}; const all = window.SentinelMask3D.state(); return { ticks: all.ticks, draws: all.masks.reduce((t, m) => t + m.draws, 0), mine: st.masks[0] && st.masks[0].draws, p: st.masks[0] && st.masks[0].points }; };
  return true; })()`;
const particles = (m) => m.lit > 2000 && m.holes >= 0.2 && m.edges >= 0.2;

async function checkPointsPush() {
  if (!fs.existsSync(path.join(STATIC, 'assets', 'js', 'mask3d.js'))) throw new Error(`no static build with the masks in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const ev = (expr) => evalIn(browser, s, expr);
    for (const x of SETUPS) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.w, height: x.h, deviceScaleFactor: x.phone ? 2 : 1, mobile: x.phone }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: x.phone, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: x.motion }] }, s);
      await goto(browser, s, `${files.base}/robots.txt`);
      await ev(`(() => { for (const k of ['sentinel:theme', 'sentinel:accent', 'sentinel:type']) localStorage.removeItem(k); localStorage.setItem('sentinel:theme', '${x.scheme}'); localStorage.setItem('sentinel:first-choices', '1'); return true; })()`);
      await goto(browser, s, `${files.base}/index.html`, 'window.SentinelMask3D');
      await ev(`${ART}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
      let ready = false;
      for (let i = 0; i < 160 && !ready; i++) { ready = await ev(`${ART}.classList.contains('mask3d--ready')`); if (!ready) await sleep(250); }
      if (!ready) { result(`points-push (${x.id}): the plate's mask is drawn in 3D`, false, 'no mask3d--ready on the scam plate after 40 s'); continue; }
      await sleep(2500);
      // The plates walk through their stages by themselves (a timed change of colour): stop every one, as a reader would.
      await ev("(() => { document.querySelectorAll('.severity-cycle').forEach((b) => { if (/^Pause/.test(b.textContent)) b.click(); }); return true; })()");
      // The scam plate in red, whatever stage its walk had reached: red metal does not glow by itself, so what glows is the hit.
      await ev(`window.SentinelMask3D.get(${ART}).tint('red'); true`);
      await sleep(400);
      await ev(SETUP_PAGE);
      const box = await ev(`(() => { const r = ${ART}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const sc = await ev('({ x: scrollX, y: scrollY })');
      const clip = { x: Math.max(0, box.x + sc.x - 20), y: Math.max(0, box.y + sc.y - 20), width: Math.min(x.w, box.w + 40), height: Math.min(x.h, box.h + 40), scale: 1 };
      const photo = async (n) => {
        const { data } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80, clip }, s);
        fs.writeFileSync(path.join(OUT, `points-push-${x.id}-${n}.jpg`), Buffer.from(data, 'base64'));
      };
      const away = async () => {
        if (!x.phone) await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4, button: 'none' }, s);
      };
      // A sweep along one line across the mask: `steps` moves, `gap` ms apart (a slow pass, or a fast swipe).
      const sweep = async (steps, gap, at = 0.45) => {
        const y = box.y + box.h * at;
        const xs = Array.from({ length: steps }, (_, i) => box.x + box.w * (0.12 + (0.76 * i) / (steps - 1)));
        if (x.phone) {
          await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: xs[0], y }] }, s);
          for (const px of xs) { await browser.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: px, y }] }, s); await sleep(gap); }
          await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, s);
        } else {
          for (const px of xs) { await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y, button: 'none' }, s); await sleep(gap); }
        }
      };
      // Until no grain is away from home (at most 12 s); true if they all came home.
      const home = async () => { for (let i = 0; i < 120; i++) { const f = await ev('window.__frames()'); if (f.p && f.p.active === 0 && f.p.away === 0) return true; await sleep(100); } return false; };
      const run = async (steps, gap, at) => {
        await ev('window.__setBase(); window.__series.length = 0; window.__watch(true); true');
        await sweep(steps, gap, at);
        await sleep(700);
        await ev('window.__watch(false); true');
        const ser = await ev('window.__series');
        // The moment the sweep lit the most: how many pixels glow (warmed past the metal) and what share of them is near white.
        const top = ser.reduce((a, p) => (p.m.hot > a.m.hot ? p : a), ser[0] || { m: { hot: 0, bright: 0 } });
        return { thrown: Math.max(0, ...ser.map((p) => p.m.thrown)), bright: Math.max(0, ...ser.map((p) => p.m.bright)), away: Math.max(0, ...ser.map((p) => (p.p ? p.p.away : 0))),
          hot: top.m.hot, whiteShare: top.m.hot ? Number((top.m.bright / top.m.hot).toFixed(3)) : 0 };
      };

      /* (a) ready: the pictures gone, particles on the canvas. */
      await away();
      await home();
      const hidden0 = await ev('window.__hidden()');
      const rest0 = await ev('window.__m()');
      await photo('0-rest');
      const picturesGone = hidden0.imgs.every((o) => Number(o) === 0) && Number(hidden0.canvas) === 1;

      if (x.motion === 'reduce') {
        const f0 = await ev('window.__frames()');
        const r = await run(16, 30);
        await away();
        await sleep(1500);
        const f1 = await ev('window.__frames()');
        result(`points-push (${x.id}): with reduced motion the mask is still particles, drawn once, and a sweep moves nothing`,
          picturesGone && particles(rest0) && r.thrown < 50 && r.away === 0 && f1.mine === f0.mine,
          { hidden: hidden0, rest: rest0, sweep: r, drawsBefore: f0.mine, drawsAfter: f1.mine });
        continue;
      }

      /* (b) a slow pass, then a fast swipe along the same line, each from rest. */
      const slow = await run(24, 45);
      await away();
      await home();
      await ev('window.__film.length = 0; window.__filming(true); true');
      const fast = await run(7, 16);
      await sleep(1600);
      await ev('window.__filming(false); true');
      const film = await ev('window.__film');
      film.forEach((u, i) => fs.writeFileSync(path.join(OUT, `points-push-${x.id}-film-${String(i).padStart(2, '0')}.jpg`), Buffer.from(u.split(',')[1], 'base64')));
      const knocked = slow.thrown > 300 && fast.thrown > 300 && Math.max(slow.bright, fast.bright) > rest0.bright + 40;
      const fastMore = fast.thrown > slow.thrown * 1.2;

      /* (c) the pointer leaves, the grains settle: still particles, the pictures still gone, and no frame for 5 s. */
      await away();
      const settled = await home();
      await sleep(800);
      const f0 = await ev('window.__frames()');
      await sleep(5000);
      const f1 = await ev('window.__frames()');
      const rest1 = await ev('window.__m()');
      const hidden1 = await ev('window.__hidden()');
      await photo('1-settled');
      const quiet = f1.draws === f0.draws && (f0.ticks === undefined || f1.ticks === f0.ticks);
      const stillParticles = particles(rest1) && hidden1.imgs.every((o) => Number(o) === 0) && Number(hidden1.canvas) === 1;

      /* (d) a second sweep, on a new line, reacts again. */
      const again = await run(7, 16, 0.6);
      const f2 = await ev('window.__frames()');
      await photo('2-again');
      const reacts = again.thrown > 300 && f2.draws > f1.draws;

      const detail = { hidden: hidden0, rest: rest0, slow, fast, settled, framesIn5s: { draws: f1.draws - f0.draws, ticks: f0.ticks === undefined ? 'not reported' : f1.ticks - f0.ticks }, afterRest: rest1, again, grains: f2.p && { n: f2.p.n, max: f2.p.max, lastMs: f2.p.lastMs }, film: `points-push-${x.id}-film-00..${String(film.length - 1).padStart(2, '0')}.jpg` };
      result(`points-push (${x.id}): (a) once ready the pictures are gone and the canvas shows particles, not a solid surface`, picturesGone && particles(rest0), detail);
      result(`points-push (${x.id}): (b) a ${x.phone ? 'finger' : 'pointer'} sweep knocks grains away bright, and a fast swipe throws more than a slow pass`, knocked && fastMore, { slow, fast, bright0: rest0.bright });
      // (e) Sparkling sand, not a white ribbon: the swipe lights plenty of grains, but most of them warm to a brighter tint and
      // only some flash near white.
      result(`points-push (${x.id}): (e) a swipe lights the grains as sparkling sand (under 40% of the glowing pixels near white), not a white ribbon`,
        fast.hot > rest0.hot + 1500 && fast.whiteShare < 0.4, { glowing: fast.hot, glowingAtRest: rest0.hot, nearWhiteShare: fast.whiteShare, slowNearWhiteShare: slow.whiteShare });
      result(`points-push (${x.id}): (c) after the pointer leaves and the grains settle, still particles and no frame runs for 5 s`, settled && stillParticles && quiet, { settled, framesIn5s: detail.framesIn5s, afterRest: rest1, hidden: hidden1 });
      result(`points-push (${x.id}): (d) a second sweep reacts again`, reacts, { again, drawsBefore: f1.draws, drawsAfter: f2.draws });
    }
  } finally { await close(); files.server.close(); }
}

module.exports = checkPointsPush;
