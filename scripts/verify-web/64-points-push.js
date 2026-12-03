'use strict';
/**
 * points-push  The threat plates' masks are grains of the model, as live 1.22.2 had them (the owner: "i love how it turned
 *              out"), with more of them, nothing underneath, the reveal's holographic touches, a slow turn, and the 1.22.2
 *              hit (the owner's checklist, .arena/owner-checklist-1.22.3.md, "Particle masks" 1 to 13). Read from the
 *              plate's own 3D canvas, on a computer (a mouse), a 360 px phone (a finger), a light page, with reduced
 *              motion, and on a control page whose plates are solid models (data-points taken out):
 *   (a) once ready the still pictures are invisible and the canvas is grains of light and shade (a lit bead in each
 *       grain, which the solid control does not have), more of them than 1.22.2 chose on this runner, and nothing
 *       under them: the model's surface is not drawn and the page shows between the grains (pinholes), where 1.22.2's
 *       dark core filled every gap.
 *   (b) a sweep knocks grains off as separate specks (pieces broken off the body), none of them a sheet, near white
 *       ones among them.
 *   (c) it spins while on screen: its turn changes and it keeps being drawn with the pointer away.
 *   (d) after the pointer leaves and the grains are home, it is still grains and a second sweep knocks them again.
 *   (e) off screen nothing runs: the plate is not drawn and does not turn.
 *   (f) the reveal's holographic touches: dark scan lines one row in three, and a glint band lying where the
 *       pointer's tilt puts it (brighter there than half a period away), at two places of the pointer.
 *   With reduced motion: the grains, drawn once, still, and a sweep moves nothing.
 *   Pictures: points-push-<setup>-film-NN.jpg (the canvas every 100 ms through a fast swipe), -spin-N.jpg, -0-rest.jpg,
 *   -holo-N.jpg.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, OUT, sleep, result, serveFiles, launch, evalIn, openPage, goto } = require('./_shared');

const SETUPS = [
  { id: 'desk-dark', w: 1366, h: 900, phone: false, scheme: 'dark', motion: 'no-preference' },
  { id: 'desk-light', w: 1366, h: 900, phone: false, scheme: 'light', motion: 'no-preference' },
  { id: 'phone-dark', w: 360, h: 740, phone: true, scheme: 'dark', motion: 'no-preference' },
  { id: 'desk-still', w: 1366, h: 900, phone: false, scheme: 'dark', motion: 'reduce' },
  { id: 'desk-solid', w: 1366, h: 900, phone: false, scheme: 'dark', motion: 'no-preference', control: true }
];
const ART = "document.querySelector('.plate .plate__art')";
const STATE = `window.SentinelMask3D.state(${ART})`;
// What the canvas shows.
//   pinholes: unlit pixels inside the lit body (four of their eight neighbours lit), as a share of the lit ones: the page
//             seen through the mask between grains (an eye's opening is not counted: its middle has no lit neighbours)
//   spread:   the luminance of the lit pixels, 90th less 10th percentile (0 to 255): light and shade
//   peaks:    lit pixels brighter by 6 or more than all eight neighbours, as a share of the lit ones: each lit bead of a
//             grain makes one, a smooth surface (even with fine detail and reflections) seldom does
//   bright:   near white pixels
//   thrown:   lit pixels in pieces (8-connected) apart from the body, more than at rest; the turn of the mask moves its
//             body but does not break pieces off it, so the spin is not counted (1.22.3). The body is every piece of at
//             least a twentieth of the largest: a swipe can cut the mask in two for a moment, and its halves are not specks.
//   bodies:   how many pieces make the body
//   reach:    how far the loose pixels get beyond the box round the body (90th percentile), as a share of the canvas
//   specks:   the pieces apart from the body, more than at rest, and the largest one's share of the thrown pixels
const SETUP_PAGE = `(() => {
  const cv = () => ${ART}.querySelector('.mask3d__canvas');
  window.__px = () => { const c = cv(); return c.getContext('2d').getImageData(0, 0, c.width, c.height); };
  window.__m = (pieces) => { const im = window.__px(); const w = im.width, h = im.height, d = im.data;
    const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] >= 128;
    const L = (o) => 0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2];
    let lit = 0, pin = 0, bright = 0, peaks = 0; const hist = new Uint32Array(256); const out = pieces ? new Uint8Array(w * h) : null;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4;
      if (d[o + 3] < 128) { let n = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if ((i || j) && on(x + i, y + j)) n++; if (n >= 4) pin++; continue; }
      lit++; const l = L(o); hist[Math.min(255, Math.round(l))]++; if (out) out[y * w + x] = 1;
      if (Math.min(d[o], d[o + 1], d[o + 2]) > 170) bright++;
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1) { let top = true; for (let j = -1; j <= 1 && top; j++) for (let i = -1; i <= 1; i++) { if (!i && !j) continue; const q = ((y + j) * w + x + i) * 4; if (d[q + 3] >= 128 && L(q) > l - 6) { top = false; break; } } if (top) peaks++; } }
    const pct = (q) => { let t = 0; for (let i = 0; i < 256; i++) { t += hist[i]; if (t >= lit * q) return i; } return 255; };
    const sizes = [], label = out ? new Int32Array(w * h) : null;
    if (out) { const st = []; for (let s = 0; s < w * h; s++) { if (!out[s]) continue; let size = 0; out[s] = 0; st.push(s); const id = sizes.length + 1;
      while (st.length) { const k = st.pop(); size++; label[k] = id; const x = k % w, y = (k - x) / w; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const X = x + i, Y = y + j; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const q = Y * w + X; if (out[q]) { out[q] = 0; st.push(q); } } }
      sizes.push({ id, size }); } }
    sizes.sort((p, q) => q.size - p.size);
    const bodies = sizes.length ? sizes.filter((v) => v.size >= sizes[0].size / 20).length : 0;
    const loose = sizes.slice(bodies).map((v) => v.size), base = window.__base || { thrown: 0, specks: 0 };
    const looseLit = loose.reduce((t, v) => t + v, 0);
    const thrown = Math.max(0, looseLit - base.thrown), specks = Math.max(0, loose.length - base.specks);
    // reach: how far the loose pixels get beyond the body's own box (its 90th percentile, as a share of the canvas width)
    let reach = 0;
    if (out && looseLit) { const body = new Set(sizes.slice(0, bodies).map((v) => v.id)); let x0 = w, x1 = 0, y0 = h, y1 = 0;
      for (let k = 0; k < w * h; k++) if (body.has(label[k])) { const x = k % w, y = (k - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const far = []; for (let k = 0; k < w * h; k++) if (label[k] && !body.has(label[k])) { const x = k % w, y = (k - x) / w; far.push(Math.hypot(Math.max(0, x0 - x, x - x1), Math.max(0, y0 - y, y - y1))); }
      far.sort((p, q) => p - q); reach = Number((far[Math.floor(far.length * 0.9)] / w).toFixed(3)); }
    return { lit, pinholes: lit ? Number((pin / lit).toFixed(3)) : 1, spread: lit ? pct(0.9) - pct(0.1) : 0, peaks: lit ? Number((peaks / lit).toFixed(4)) : 0, bright, thrown,
      specks, bodies, reach, largestShare: looseLit ? Number(((loose[0] || 0) / looseLit).toFixed(3)) : 0 }; };
  // The baseline: the loose pieces at rest (a lone grain at the rim), taken from what follows.
  window.__setBase = () => { window.__base = null; const m = window.__m(true); window.__base = { thrown: m.thrown, specks: m.specks }; return true; };
  // The holographic touches, as reveal.js draws them: scan lines (the darkest of the three rows of a period against the
  // brightest, over lit pixels) and the glint band (lit pixels where the band lies for tilt t, against those half a
  // period away; and the same with t put half a period off, which a band that is really there fails).
  window.__holo = (t) => { const im = window.__px(); const w = im.width, h = im.height, d = im.data;
    const row = [0, 0, 0], rowN = [0, 0, 0], at = [0, 0, 0, 0], away = [0, 0, 0, 0];   // sums and counts: [t, n, t off, n]
    const b = (ph) => Math.abs(((ph / 6.2832) % 1 + 1) % 1 - 0.5) * 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; if (d[o + 3] < 128) continue;
      const l = 0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2];
      const r = (h - 1 - y) % 3; row[r] += l; rowN[r]++;
      const ph = (0.82 * (x + 0.5) / w + 0.57 * (y + 0.5) / h) / 0.019 + t[0] * 1.9 + t[1] * 1.2;
      [ph, ph + Math.PI].forEach((q, k) => { const v = b(q); if (v < 0.2) { at[k * 2] += l; at[k * 2 + 1]++; } else if (v > 0.6) { away[k * 2] += l; away[k * 2 + 1]++; } }); }
    const mean = row.map((v, i) => (rowN[i] ? v / rowN[i] : 0));
    const ratio = (k) => (at[k + 1] && away[k + 1] && away[k] ? Number(((at[k] / at[k + 1]) / (away[k] / away[k + 1])).toFixed(3)) : 0);
    return { scan: Math.max(...mean) ? Number((Math.min(...mean) / Math.max(...mean)).toFixed(3)) : 1, band: ratio(0), off: ratio(2) }; };
  window.__hidden = () => { const a = ${ART}; const c = cv(); return { imgs: [...a.querySelectorAll('img')].map((i) => getComputedStyle(i).opacity), canvas: getComputedStyle(c).opacity }; };
  window.__series = []; window.__watch = (on) => { clearInterval(window.__timer); if (!on) return; const t0 = performance.now();
    window.__timer = setInterval(() => window.__series.push({ t: Math.round(performance.now() - t0), m: window.__m(true) }), 90); };
  window.__film = []; window.__filming = (on) => { clearInterval(window.__ft); if (!on) return; window.__ft = setInterval(() => window.__film.push(cv().toDataURL('image/jpeg', 0.85)), 100); };
  window.__frames = () => { const st = ${STATE}; const m = st.masks[0]; return { ticks: window.SentinelMask3D.state().ticks, mine: m && m.draws, pose: m && m.pose, p: m && m.points, onScreen: m && m.onScreen }; };
  return true; })()`;
const grains = (m) => m.lit > 2000 && m.spread >= 40 && m.peaks >= 0.02;
// Nothing underneath: the model's surface is not drawn, and the page shows between the grains (1.22.2's core filled
// every gap: a solid model reads 0.004 here).
const bare = (m, p) => Boolean(p) && p.under === false && m.pinholes >= 0.01;
// The counts live 1.22.2 chose on this runner (run 46974495834): 4393 on a computer, 4154 on a light page, 4000 on a phone.
const COUNT_122 = 4393;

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
      const strip = x.control ? await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: "document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('[data-points]').forEach((e) => e.removeAttribute('data-points')))" }, s) : null;
      await goto(browser, s, `${files.base}/robots.txt`);
      await ev(`(() => { for (const k of ['sentinel:theme', 'sentinel:accent', 'sentinel:type']) localStorage.removeItem(k); localStorage.setItem('sentinel:theme', '${x.scheme}'); localStorage.setItem('sentinel:first-choices', '1'); return true; })()`);
      await goto(browser, s, `${files.base}/index.html`, 'window.SentinelMask3D');
      await ev(`${ART}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
      let ready = false;
      for (let i = 0; i < 160 && !ready; i++) { ready = await ev(`${ART}.classList.contains('mask3d--ready')`); if (!ready) await sleep(250); }
      if (!ready) { result(`points-push (${x.id}): the plate's mask is drawn in 3D`, false, 'no mask3d--ready on the scam plate after 40 s'); if (strip) await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: strip.identifier }, s); continue; }
      await sleep(2500);
      // The plates walk through their stages by themselves (a timed change of colour): stop every one, as a reader would.
      await ev("(() => { document.querySelectorAll('.severity-cycle').forEach((b) => { if (/^Pause/.test(b.textContent)) b.click(); }); return true; })()");
      await ev(`window.SentinelMask3D.get(${ART}).tint('red'); true`);
      await ev(SETUP_PAGE);
      const box = await ev(`(() => { const r = ${ART}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const sc = await ev('({ x: scrollX, y: scrollY })');
      const clip = { x: Math.max(0, box.x + sc.x - 20), y: Math.max(0, box.y + sc.y - 20), width: Math.min(x.w, box.w + 40), height: Math.min(x.h, box.h + 40), scale: 1 };
      const photo = async (n) => {
        const { data } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 82, clip }, s);
        fs.writeFileSync(path.join(OUT, `points-push-${x.id}-${n}.jpg`), Buffer.from(data, 'base64'));
      };
      const away = async () => { if (!x.phone) await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4, button: 'none' }, s); };
      // A sweep along one line across the mask: `steps` moves, `gap` ms apart (a slow pass, or a fast swipe).
      const sweep = async (steps, gap, at = 0.45) => {
        const y = box.y + box.h * at;
        const xs = Array.from({ length: steps }, (_, i) => box.x + box.w * (0.15 + (0.7 * i) / (steps - 1)));
        if (x.phone) {
          await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: xs[0], y }] }, s);
          for (const px of xs) { await browser.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: px, y }] }, s); await sleep(gap); }
          await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, s);
        } else {
          for (const px of xs) { await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y, button: 'none' }, s); await sleep(gap); }
        }
      };
      // Until no grain is away from home (at most 12 s).
      const home = async () => { for (let i = 0; i < 60; i++) { const f = await ev('window.__frames()'); if (!f.p || (f.p.active === 0 && f.p.away === 0)) return true; await sleep(200); } return false; };
      const run = async (steps, gap, at) => {
        await ev('window.__setBase(); window.__series.length = 0; window.__watch(true); true');
        await sweep(steps, gap, at);
        await sleep(800);
        await ev('window.__watch(false); true');
        const ser = await ev('window.__series');
        const top = ser.reduce((a, p) => (p.m.thrown > a.m.thrown ? p : a), ser[0] || { m: { thrown: 0, specks: 0, largestShare: 0 } });
        return { thrown: top.m.thrown, specks: top.m.specks, largestShare: top.m.largestShare, bodies: top.m.bodies, reach: Math.max(0, ...ser.map((p) => p.m.reach)), bright: Math.max(0, ...ser.map((p) => p.m.bright)) };
      };

      /* (a) ready and at rest: the pictures gone, a lit solid of grains. */
      await away();
      await home();
      const hidden0 = await ev('window.__hidden()');
      const rest0 = await ev('window.__m(false)');
      const p0 = (await ev('window.__frames()')).p;
      await photo('0-rest');
      const picturesGone = hidden0.imgs.every((o) => Number(o) === 0) && Number(hidden0.canvas) === 1;

      if (x.control) {
        result(`points-push (${x.id}): the same measurements read a solid model as not grains and not bare (so (a) can fail)`, !grains(rest0) && !bare(rest0, p0), { rest: rest0 });
        if (strip) await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: strip.identifier }, s);
        continue;
      }
      if (x.motion === 'reduce') {
        const f0 = await ev('window.__frames()');
        const r = await run(16, 30);
        await away();
        await sleep(1500);
        const f1 = await ev('window.__frames()');
        result(`points-push (${x.id}): with reduced motion the mask is lit grains with nothing under them, drawn once, still, and a sweep moves nothing`,
          picturesGone && grains(rest0) && bare(rest0, p0) && r.thrown < 50 && f1.mine === f0.mine, { hidden: hidden0, rest: rest0, sweep: r, drawsBefore: f0.mine, drawsAfter: f1.mine });
        continue;
      }

      /* (c) it spins on screen with the pointer away. */
      const s0 = await ev('window.__frames()');
      for (let k = 0; k < 4; k++) { await photo(`spin-${k}`); await sleep(900); }
      const s1 = await ev('window.__frames()');
      const turned = s0.pose && s1.pose ? Math.abs(s1.pose.ry - s0.pose.ry) : 0;
      const spins = turned > 0.2 && s1.mine - s0.mine > 30;

      /* (b) a slow pass, then a fast swipe filmed. */
      const slow = await run(24, 45);
      await away();
      await home();
      await ev('window.__film.length = 0; window.__filming(true); true');
      const fast = await run(7, 16);
      await sleep(1800);
      await ev('window.__filming(false); true');
      const film = await ev('window.__film');
      film.forEach((u, i) => fs.writeFileSync(path.join(OUT, `points-push-${x.id}-film-${String(i).padStart(2, '0')}.jpg`), Buffer.from(u.split(',')[1], 'base64')));
      const bursts = fast.thrown > 100 && fast.specks >= 30 && fast.largestShare < 0.35 && fast.bodies <= 3 && fast.bright > 20;

      /* (d) home again: still grains, and a second sweep bursts it. */
      await away();
      const settled = await home();
      const rest1 = await ev('window.__m(false)');
      const hidden1 = await ev('window.__hidden()');
      const again = await run(7, 16, 0.6);
      await photo('2-again');
      const still = settled && grains(rest1) && bare(rest1, p0) && hidden1.imgs.every((o) => Number(o) === 0) && again.thrown > 100 && again.specks >= 30;

      /* (f) the holographic touches, with the pointer at two places on the page away from the mask. */
      const holo = [];
      if (!x.phone) {
        for (const [k, px, py] of [[0, 4, 4], [1, x.w - 4, x.h - 4]]) {
          await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' }, s);
          await sleep(1200);
          const f = await ev('window.__frames()');
          const t = f.p && f.p.tilt ? f.p.tilt : [0, 0];
          holo.push({ at: [px, py], tilt: t.map((v) => Number(v.toFixed(3))), ...(await ev(`window.__holo(${JSON.stringify(t)})`)) });
          await photo(`holo-${k}`);
        }
      } else {
        const f = await ev('window.__frames()');
        const t = f.p && f.p.tilt ? f.p.tilt : [0, 0];
        holo.push({ tilt: t, ...(await ev(`window.__holo(${JSON.stringify(t)})`)) });
        await photo('holo-0');
      }
      const holographic = holo.every((o) => o.scan <= 0.95 && o.band >= 1.08 && o.band > o.off * 1.08)
        && (x.phone || Math.abs(holo[1].tilt[0] - holo[0].tilt[0]) > 0.3);
      await away();

      /* (e) off screen nothing runs. */
      await ev(`window.scrollTo({ top: ${ART}.getBoundingClientRect().top + scrollY + innerHeight * 3, behavior: 'instant' }); true`);
      await sleep(1200);
      const o0 = await ev('window.__frames()');
      await sleep(4000);
      const o1 = await ev('window.__frames()');
      const offQuiet = !o1.onScreen && o1.mine === o0.mine && (!o0.pose || o1.pose.ry === o0.pose.ry);

      const chosen = (await ev('window.__frames()')).p;
      result(`points-push (${x.id}): (a) once ready the pictures are gone, the mask is lit grains, more than 1.22.2 chose here, and nothing is under them`,
        picturesGone && grains(rest0) && bare(rest0, p0) && Boolean(chosen) && chosen.n > COUNT_122,
        { hidden: hidden0, rest: rest0, under: p0 && p0.under, grains: chosen && { n: chosen.n, max: chosen.max, lastMs: chosen.lastMs }, grains122: COUNT_122 });
      result(`points-push (${x.id}): (b) a ${x.phone ? 'finger' : 'pointer'} sweep knocks grains off as separate specks, near white among them, and none of it as a sheet`, bursts,
        { slow, fast, film: `points-push-${x.id}-film-00..${String(film.length - 1).padStart(2, '0')}.jpg` });
      result(`points-push (${x.id}): (c) it spins while on screen, with the pointer away`, spins, { turnedRad: Number(turned.toFixed(3)), draws: s1.mine - s0.mine, pictures: `points-push-${x.id}-spin-0..3.jpg` });
      result(`points-push (${x.id}): (d) after the pointer leaves and the grains are home it is still grains, and a second sweep knocks them again`, still, { settled, rest: rest1, hidden: hidden1, again });
      result(`points-push (${x.id}): (f) the reveal's holographic touches: scan lines one row in three, and a glint band where the pointer's tilt puts it${x.phone ? '' : ', at two places of the pointer'}`, holographic,
        { holo, pictures: `points-push-${x.id}-holo-*.jpg` });
      result(`points-push (${x.id}): (e) off screen it is not drawn and does not turn`, offQuiet, { onScreen: o1.onScreen, draws: o1.mine - o0.mine, ry: [o0.pose && o0.pose.ry, o1.pose && o1.pose.ry] });
    }
  } finally { await close(); files.server.close(); }
}

module.exports = checkPointsPush;
