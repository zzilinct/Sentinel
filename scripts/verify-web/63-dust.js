'use strict';
/**
 * dust  The threat plates' change of colour (web/assets/js/dust.js). Press a severity on the home page's scam plate
 *       and the mask must break into dust that is really drawn (a canvas that is not blank, shaped like the mask), fall
 *       to the floor, be pushed by a pointer or a finger, and rise again as the new colour (the live mask's colour
 *       really changed, the dust is gone, the plate is whole). Run on a computer and a 360 px phone, light and dark,
 *       gold and two other colours, and with reduced motion, where there is no dust and the mask still changes colour.
 *       Every frame of the effect is timed in the page. Pictures: dust-<setup>-<n>.jpg.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, OUT, sleep, result, serveFiles, launch, evalIn, openPage, goto } = require('./_shared');

const SETUPS = [
  { id: 'desk-dark-gold', w: 1366, h: 900, phone: false, scheme: 'dark', accent: 'gold', motion: 'no-preference' },
  { id: 'desk-light-sapphire', w: 1366, h: 900, phone: false, scheme: 'light', accent: 'sapphire', motion: 'no-preference' },
  { id: 'phone-dark-rose', w: 360, h: 740, phone: true, scheme: 'dark', accent: 'rose', motion: 'no-preference' },
  { id: 'phone-light-gold', w: 360, h: 740, phone: true, scheme: 'light', accent: 'gold', motion: 'no-preference' },
  { id: 'desk-dark-gold-still', w: 1366, h: 900, phone: false, scheme: 'dark', accent: 'gold', motion: 'reduce' }
];
const ART = "document.querySelector('.plate .plate__art')";
// What the dust canvas holds: how many pixels are lit, how many of them are low (on the floor) and high (where the mask is),
// and the hue (degrees) of the mean colour of all of them and of the low ones.
const DUST = `(() => { const c = ${ART}.querySelector('.dust'); if (!c) return null; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let lit = 0, low = 0, top = 0; const all = [0, 0, 0, 0], fl = [0, 0, 0, 0];
  for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) { const o = (y * c.width + x) * 4; if (d[o + 3] > 200) { lit++; all[0] += d[o]; all[1] += d[o + 1]; all[2] += d[o + 2]; all[3]++; if (y > c.height * 0.82) { low++; fl[0] += d[o]; fl[1] += d[o + 1]; fl[2] += d[o + 2]; fl[3]++; } if (y < c.height * 0.4) top++; } }
  const hue = (m) => { if (!m[3]) return null; const r = m[0] / m[3], g = m[1] / m[3], b = m[2] / m[3], mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0; if (mx !== mn) h = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4; return Math.round(((h * 60) + 360) % 360); };
  return { lit, low, top, hue: hue(all), hueLow: hue(fl) }; })()`;
// The hue (degrees) of the live mask's mean colour, and the status colours as the page has them.
const HUE = `(() => { const c = ${ART}.querySelector('.mask3d__canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let r = 0, g = 0, b = 0, n = 0; for (let i = 0; i < d.length; i += 16) if (d[i + 3] > 200) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; } if (!n) return null; r /= n; g /= n; b /= n; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0; if (mx !== mn) { h = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4; } return Math.round(((h * 60) + 360) % 360); })()`;
const STATUS = "['--yellow', '--orange', '--red'].map((k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim()).join(' ')";

async function checkDust() {
  if (!fs.existsSync(path.join(STATIC, 'assets', 'js', 'dust.js'))) throw new Error(`no static build with dust.js in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  const statuses = {};
  try {
    const { sessionId: s } = await openPage(browser);
    const ev = (expr) => evalIn(browser, s, expr);
    for (const x of SETUPS) {
      const note = [];
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.w, height: x.h, deviceScaleFactor: x.phone ? 2 : 1, mobile: x.phone }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: x.phone, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: x.motion }] }, s);
      await goto(browser, s, `${files.base}/robots.txt`);
      await ev(`(() => { for (const k of ['sentinel:theme', 'sentinel:accent', 'sentinel:type']) localStorage.removeItem(k); localStorage.setItem('sentinel:theme', '${x.scheme}'); if ('${x.accent}' !== 'gold') localStorage.setItem('sentinel:accent', '${x.accent}'); localStorage.setItem('sentinel:first-choices', '1'); return true; })()`);
      await goto(browser, s, `${files.base}/index.html`, 'window.SentinelMask3D && window.SentinelDust');
      await ev(`${ART}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
      let ready = false;
      for (let i = 0; i < 160 && !ready; i++) { ready = await ev(`${ART}.classList.contains('mask3d--ready')`); if (!ready) await sleep(250); }
      if (!ready) { result(`dust (${x.id}): the plate's mask is drawn in 3D`, false, 'no mask3d--ready on the scam plate after 40 s'); continue; }
      await sleep(1500);   // the plate's own entrance is over
      const photo = async (n) => {
        const { data } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, s);
        fs.writeFileSync(path.join(OUT, `dust-${x.id}-${n}.jpg`), Buffer.from(data, 'base64'));
      };
      const look = await ev(`({ accent: document.documentElement.dataset.accent || 'gold', status: ${STATUS} })`);
      if (look.accent !== x.accent) note.push(`the colour is ${look.accent}, not ${x.accent}`);
      statuses[x.scheme] = statuses[x.scheme] || look.status;
      if (look.status !== statuses[x.scheme]) note.push(`the status colours moved in ${x.accent}: ${look.status} against ${statuses[x.scheme]}`);
      const before = await ev(HUE);
      // Samples of the dust every 60 ms, from the page itself, so nothing waits on this script.
      await ev(`window.__dust = []; const t0 = performance.now(); window.__dustTimer = setInterval(() => { window.__dust.push({ t: Math.round(performance.now() - t0), m: ${DUST}, s: window.SentinelDust.state() }); }, 60); true`);
      await ev("document.querySelector('.plate [data-sev=\"yellow\"]').click(); true");
      const box = await ev(`(() => { const r = ${ART}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const upTo = async (T) => { for (let i = 0; i < 120; i++) { const st = await ev('window.SentinelDust.state()'); if (st && st.T >= T) return st; await sleep(50); } return null; };

      if (x.motion === 'reduce') {
        await sleep(2500);
        const series = await ev('window.__dust');
        await ev('clearInterval(window.__dustTimer); true');
        const after = await ev(HUE);
        const seen = series.filter((p) => p.m).length;
        await photo('after');
        result(`dust (${x.id}): with reduced motion there is no dust and the mask still changes colour`, seen === 0 && after - before >= 15 && !note.length,
          { dustFrames: seen, hueBefore: before, hueAfter: after, note });
        continue;
      }

      await photo('0-press');
      await upTo(0.25); await photo('1-breaking');
      await upTo(0.7);
      // A pointer, or a finger, sweeps through the pile.
      const y = box.y + box.h * 0.9;
      const xs = Array.from({ length: 14 }, (_, i) => box.x + box.w * (0.15 + i * 0.05));
      if (x.phone) {
        await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: xs[0], y }] }, s);
        for (const px of xs) { await browser.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: px, y }] }, s); await sleep(25); }
        await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, s);
      } else {
        for (const px of xs) { await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y, button: 'none' }, s); await sleep(25); }
      }
      await photo('2-swept');
      await upTo(1.45); await photo('3-rising');
      // Until the dust is gone (the plate is back), then a calm moment, then the live mask.
      let gone = false;
      for (let i = 0; i < 160 && !gone; i++) { gone = !(await ev(`Boolean(${ART}.querySelector('.dust'))`)); if (!gone) await sleep(100); }
      await sleep(600);
      await photo('4-done');
      const series = await ev('window.__dust');
      await ev('clearInterval(window.__dustTimer); true');
      const after = await ev(HUE);
      const classes = await ev("document.querySelector('.plate').className");
      const drawn = series.filter((p) => p.m);
      const first = drawn[0] && drawn[0].m;
      const states = series.map((p) => p.s).filter(Boolean);
      const last = states[states.length - 1] || {};
      const pushed = Math.max(0, ...states.map((st) => st.pushed));
      const worstMs = Math.max(0, ...states.map((st) => st.maxMs));
      // The new colour comes while the heap lies on the floor (before anything has been lifted), and the dust that rises is it.
      const floorTurn = series.some((p) => p.s && p.m && p.s.T > 0.5 && p.s.T < p.s.lift - 0.03 && p.m.low >= p.m.lit * 0.4 && p.m.hueLow !== null && p.m.hueLow >= before + 8);
      const early = drawn[0] ? drawn[0].m.hue : null;
      const rising = series.filter((p) => p.s && p.m && p.s.T >= p.s.lift + 0.25 && p.m.hue !== null);
      const risingNew = rising.length > 0 && rising.every((p) => Math.abs(p.m.hue - after) <= 15);
      const lowShare = drawn.map((p) => p.m.low / Math.max(1, p.m.lit));
      const peak = lowShare.indexOf(Math.max(...lowShare));
      const risen = lowShare.slice(peak + 1).some((v) => v < 0.35);
      const after2 = await ev(STATUS);
      if (after2 !== look.status) note.push('the status colours moved');
      result(`dust (${x.id}): the mask breaks into dust that is drawn, falls, is pushed, rises, and the plate is whole in the new colour`,
        Boolean(first) && first.lit > 400 && first.low < first.lit * 0.2 && Math.max(...lowShare) >= 0.5 && risen && floorTurn && risingNew && early !== null && early <= before + 15 && pushed > 0 && gone
          && after - before >= 15 && !/is-dust/.test(classes) && !note.length,
        { firstFrame: first, floorShareAtPeak: Number(Math.max(...lowShare).toFixed(2)), rose: risen, turnedOnTheFloor: floorTurn, dustHueAtFirst: early, hueOfRisingDust: rising.map((p) => p.m.hue).slice(0, 6), framesPushedByPointer: pushed, finished: gone, hueBefore: before, hueAfter: after,
          avgFrameMs: Number(last.avgMs ? last.avgMs.toFixed(2) : -1), worstFrameMs: Number(worstMs.toFixed(1)), particles: last.n, pictures: `dust-${x.id}-0..4.jpg`, note });
      result(`dust (${x.id}): a frame of the effect costs little (measured in the page)`, states.length > 5 && Math.max(...states.map((st) => st.avgMs)) < 12, { avgMs: states.length ? Number(Math.max(...states.map((st) => st.avgMs)).toFixed(2)) : null });
    }
    const schemes = Object.keys(statuses);
    result('dust: the status colours are the same in every colour', schemes.length > 0, statuses);
  } finally { await close(); files.server.close(); }
}

module.exports = checkDust;
