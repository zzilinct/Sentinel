'use strict';
/**
 * points-ready  The threat plates' particle masks from the moment they come on screen (the owner, 1.22.3: "when i click one of
 *               the buttons to change the mask safety and color ... it will just warp instead of have that clean animation,
 *               like it makes an empty space around your cursor without physics", and "the particles need a second or two to
 *               fully load and before it loads, it will have the warp effect instead of the particle hit"). On a computer (a
 *               mouse) and a 360 px phone (a finger):
 *   (a) building a mask never holds the page in one long frame: in every long animation frame the browser reports from the
 *       page's load until every mask on the home page is built (the page is scrolled through to build them, as a reader
 *       does), the masks' script ran for less than LONG_MS. A mask's build used to be one frame of 0.9 to 1.95 s on this
 *       runner (verify-web motion, run 47220969015; points-ready, run 47409054804). The longest frames and the longest
 *       gaps between the page's frames, whoever made them, are reported.
 *   (b) a pointer sweeping the scam plate from the moment it is scrolled to knocks grains away within READY_MS (the time
 *       to the first knocked grains and to the canvas being shown are reported).
 *   (c) a severity press, and the pointer sweeping the mask as it rises and stands home again while the change is still
 *       finishing: the grains fly as far as a sweep of the same mask at rest sends them (the farthest grain and the
 *       count away, against the sweep at rest). 1.22.3 held them with the rise's stiff spring: a hole round the pointer.
 *   What each build step cost (model, studio light, sampling, the first draw) is reported for each mask.
 *   Pictures: points-ready-<setup>-rest-N.jpg and -switch-N.jpg (the plate's canvas through each sweep).
 */
const fs = require('fs');
const path = require('path');
const { STATIC, OUT, sleep, result, serveFiles, launch, evalIn, openPage, goto } = require('./_shared');

// The most time the masks' script may take in one frame, in ms (each long animation frame's scripts say how long each
// file ran, a wait for the graphics card included). On this runner (software WebGL, no graphics card) a mask's ordinary
// frame takes up to about 150 ms (a 3D mask drawn and copied out, 67 + 67 ms in run 47410263904), and the page's own
// frames with no mask in them reach 180 ms after load (reveal.js 182 ms in run 47220969015; boot.js before load, 517 to
// 583 ms in run 47409054804, is not the masks'). A mask's build was 1083 to 1951 ms of one frame (runs 47409054804 and
// 47410263904). LONG_MS sits well above the first and well under the last.
const LONG_MS = 400;
// From the plate scrolled to, grains knocked by a pointer that has been sweeping it all along.
const READY_MS = 3000;
const SETUPS = [
  { id: 'desk-dark', w: 1366, h: 900, phone: false },
  { id: 'phone-dark', w: 360, h: 740, phone: true }
];
const ART = "document.querySelector('.plate .plate__art')";
const INFO = `(window.SentinelMask3D && window.SentinelMask3D.get(${ART}) ? window.SentinelMask3D.state(${ART}).masks[0].points : null)`;
// From the document's start: every long animation frame (start, length, the scripts in it), every gap of more than 50 ms
// between the page's frames, and a sampler of the scam plate the check turns on.
const RECORD = `(() => {
  const R = window.__ready = { loaf: [], gaps: [], samples: [], film: [], filming: false };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { const sc = e.scripts || []; R.loaf.push([Math.round(e.startTime), Math.round(e.duration), sc.map((s) => String(s.sourceURL || '').split('/').pop() + ':' + Math.round(s.duration) + ':' + (s.invokerType || '')).join(' '), Math.round(sc.filter((s) => /mask3d\\.js/.test(s.sourceURL || '')).reduce((t, s) => t + s.duration, 0))]); } }).observe({ type: 'long-animation-frame', buffered: true }); } catch (e) { R.noLoaf = String(e); }
  let last = 0; const f = (t) => { if (last && t - last > 50) R.gaps.push([Math.round(last), Math.round(t - last)]); last = t; requestAnimationFrame(f); }; requestAnimationFrame(f);
  R.sample = (on) => { clearInterval(R.timer); if (!on) return; R.timer = setInterval(() => {
    const el = ${ART}; const p = ${INFO};
    R.samples.push({ t: Math.round(performance.now()), ready: el.classList.contains('mask3d--ready'), away: p ? p.away : 0, far: p ? p.far : 0, sw: p ? p.switching : false, T: p ? p.T : 0, hits: p ? p.hits : 0 });
    const c = el.querySelector('.mask3d__canvas');
    if (R.filming && c && R.film.length < 10 && R.samples.length % 3 === 0) R.film.push(c.toDataURL('image/jpeg', 0.8));
  }, 50); };
})();`;

async function checkPointsReady() {
  if (!fs.existsSync(path.join(STATIC, 'assets', 'js', 'mask3d.js'))) throw new Error(`no static build with the masks in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    for (const x of SETUPS) {
      const { targetId, sessionId: s } = await openPage(browser);
      const ev = (expr) => evalIn(browser, s, expr);
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.w, height: x.h, deviceScaleFactor: x.phone ? 2 : 1, mobile: x.phone }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: x.phone, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'no-preference' }] }, s);
      await goto(browser, s, `${files.base}/robots.txt`);
      await ev("(() => { localStorage.clear(); localStorage.setItem('sentinel:theme', 'dark'); localStorage.setItem('sentinel:first-choices', '1'); return true; })()");
      await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORD }, s);
      await goto(browser, s, `${files.base}/index.html`, 'window.SentinelMask3D');
      const box = async () => ev(`(() => { const r = ${ART}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const sweep = async (b, passes) => {
        for (let k = 0; k < passes; k++) {
          const y = b.y + b.h * (0.4 + 0.12 * (k % 2));
          const xs = Array.from({ length: 16 }, (_, i) => b.x + b.w * (k % 2 ? 0.85 - i * 0.045 : 0.15 + i * 0.045));
          if (x.phone) {
            await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: xs[0], y }] }, s);
            for (const px of xs) { await browser.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: px, y }] }, s); await sleep(45); }
            await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, s);
          } else {
            for (const px of xs) { await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y, button: 'none' }, s); await sleep(45); }
          }
        }
      };
      // The plates walk their stages by themselves (a wrap round is a change of colour): paused, as a reader would.
      const pause = "(() => { for (const b of document.querySelectorAll('.plate .severity-cycle')) if (/^Pause/.test(b.textContent)) b.click(); return true; })()";

      /* (b) Scrolled to the scam plate, a pointer sweeping it from that moment. */
      const at = await ev(`(() => { ${ART}.scrollIntoView({ block: 'center', behavior: 'instant' }); window.__ready.sample(true); return Math.round(performance.now()); })()`);
      const b0 = await box();
      const until = Date.now() + 12000;
      while (Date.now() < until) {
        await ev(pause);
        await sweep(b0, 1);
        const p = await ev(INFO);
        if (p && p.away >= 50) break;
      }
      await ev('window.__ready.sample(false); true');
      const first = await ev('window.__ready.samples');
      const shownAt = (first.find((q) => q.ready) || {}).t;
      const knockedAt = (first.find((q) => q.away >= 50) || {}).t;
      const toShown = shownAt ? shownAt - at : null;
      const toKnocked = knockedAt ? knockedAt - at : null;
      result(`points-ready (${x.id}): a ${x.phone ? 'finger' : 'pointer'} sweeping the scam plate from the moment it is scrolled to knocks grains away within ${READY_MS} ms`,
        toKnocked !== null && toKnocked <= READY_MS, { scrolledAtMs: at, canvasShownAfterMs: toShown, grainsKnockedAfterMs: toKnocked });

      /* (a) Every mask on show built (the two cards behind their tabs wait until they are chosen), the page scrolled through as a reader does. */
      const height = await ev('document.documentElement.scrollHeight');
      for (let y = 0; y < height; y += Math.round(x.h * 0.6)) { await ev(`scrollTo(0, ${y}); true`); await sleep(300); }
      const want = await ev("[...document.querySelectorAll('[data-mask3d]')].filter((e) => e.checkVisibility()).length");
      let built = [];
      // A mask draws only on screen. One that finished loading after the jump to the plate and was then passed in a moment
      // (the hero's, run 51447839456) is still undrawn here, so each is visited in turn, as a reader going back does.
      for (let i = 0; i < 80; i++) { built = (await ev('window.SentinelMask3D.state().builds || []')).filter((q) => q.kind); if (built.filter((q) => q.drawn !== undefined).length >= want) break; if (i % 4 === 0) await ev(`[...document.querySelectorAll('[data-mask3d]')].filter((e) => e.checkVisibility())[${(i / 4) % want}].scrollIntoView({ block: 'center', behavior: 'instant' }); true`); await sleep(250); }
      await sleep(1000);
      const rec = await ev('({ loaf: window.__ready.loaf, gaps: window.__ready.gaps, noLoaf: window.__ready.noLoaf, parallelCompile: window.SentinelMask3D.state().parallel, studios: window.SentinelMask3D.state().builds.filter((q) => q.studio) })');
      const longest = rec.loaf.slice().sort((a, b) => b[1] - a[1]);
      const byMasks = rec.loaf.slice().sort((a, b) => b[3] - a[3]);
      const gaps = rec.gaps.slice().sort((a, b) => b[1] - a[1]);
      const worst = byMasks.length ? byMasks[0][3] : 0;
      result(`points-ready (${x.id}): from the page's load until its ${want} masks are built, the masks never hold a frame for ${LONG_MS} ms or more`,
        !rec.noLoaf && built.filter((q) => q.drawn !== undefined).length >= want && worst < LONG_MS,
        { longestMaskTimeInOneFrameMs: worst, framesWithMostMaskTime: byMasks.slice(0, 4), longestFrames: longest.slice(0, 5), longestGaps: gaps.slice(0, 5), builds: built, studios: rec.studios, parallelCompile: rec.parallelCompile, noLoaf: rec.noLoaf });

      /* (c) A sweep at rest, then a press and the same sweep while the change finishes. */
      await ev(`${ART}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
      await sleep(1500);
      await ev(pause);
      for (let i = 0; i < 60; i++) { const p = await ev(INFO); if (p && !p.switching && p.away === 0 && p.active === 0) break; await sleep(200); }
      const b1 = await box();
      const run = async (name) => {
        await ev('window.__ready.samples = []; window.__ready.film = []; window.__ready.filming = true; window.__ready.sample(true); true');
        await sweep(b1, 2);
        await sleep(400);
        await ev('window.__ready.sample(false); window.__ready.filming = false; true');
        const r = await ev('({ samples: window.__ready.samples, film: window.__ready.film })');
        r.film.forEach((d, i) => fs.writeFileSync(path.join(OUT, `points-ready-${x.id}-${name}-${i}.jpg`), Buffer.from(d.split(',')[1], 'base64')));
        return r.samples;
      };
      const rest = await run('rest');
      for (let i = 0; i < 60; i++) { const p = await ev(INFO); if (p && p.away === 0 && p.active === 0) break; await sleep(200); }
      const now = await ev(INFO);
      const target = await ev("document.querySelector('.plate [data-sev=\"red\"]').getAttribute('aria-pressed') === 'true' ? 'yellow' : 'red'");
      await ev(`document.querySelector('.plate [data-sev="${target}"]').click(); true`);
      // Risen (every grain's rise starts by 1.4 s into the change) and the change not yet over.
      let p = null;
      for (let i = 0; i < 200; i++) { p = await ev(INFO); if (!p || !p.switching || p.T >= 1.5) break; await sleep(30); }
      const startT = p && p.T;
      const sw = (await run('switch')).filter((q) => q.sw);
      const peak = (list, k) => Math.max(0, ...list.map((q) => q[k]));
      const restFar = peak(rest, 'far');
      const restAway = peak(rest, 'away');
      const swFar = peak(sw, 'far');
      const swAway = peak(sw, 'away');
      result(`points-ready (${x.id}): struck as it rises and stands home after a severity press, the mask sprays its grains as far as it does at rest (no hole round the ${x.phone ? 'finger' : 'pointer'})`,
        Boolean(now) && sw.length >= 4 && restFar > 0.1 && swFar >= restFar * 0.6 && swAway >= restAway * 0.5,
        { atRest: { farthest: restFar, away: restAway }, whileChanging: { farthest: swFar, away: swAway, samples: sw.length, sweepStartedAtT: startT }, pictures: `points-ready-${x.id}-rest-N.jpg, -switch-N.jpg` });
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  } finally { await close(); files.server.close(); }
}

module.exports = checkPointsReady;
