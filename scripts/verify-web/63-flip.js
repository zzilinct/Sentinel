'use strict';
/**
 * flip  The home page's colour section (index.html [data-flip]): the mask stands on a plate that turns over as the page
 *       scrolls, yellow on the front, orange on the back, red on the front again, and the words change with it. Each
 *       reading is opened as a person scrolls to it (a computer and a 360 px phone, light and dark, gold and two other
 *       colours, with and without motion): the plate faces the way that colour needs (read from its drawn transform,
 *       not from the script's own number), edge-on at the change, the right picture is the one showing, loaded and
 *       inside the window, and the right words are on. With motion reduced the plate does not turn and the pictures
 *       take turns. Each setup is then measured again with the plate's turn taken away, and that run must fail: the
 *       check sees what a missing effect looks like. Pictures: flip-<setup>-<level>.png.
 */
const { sleep, result, serveFiles, launch, evalIn, openPage, goto, shot } = require('./_shared');
const fs = require('fs');
const path = require('path');
const { STATIC } = require('./_shared');

const DESKTOP = { width: 1366, height: 900, mobile: false, dsf: 1 };
const PHONE = { width: 360, height: 740, mobile: true, dsf: 2 };
const SETUPS = [
  { id: 'desk-dark-gold', size: DESKTOP, scheme: 'dark', accent: 'gold', motion: 'no-preference' },
  { id: 'phone-light-sapphire', size: PHONE, scheme: 'light', accent: 'sapphire', motion: 'no-preference' },
  { id: 'desk-light-rose-still', size: DESKTOP, scheme: 'light', accent: 'rose', motion: 'reduce' },
  { id: 'phone-dark-gold-still', size: PHONE, scheme: 'dark', accent: 'gold', motion: 'reduce' }
];
// Scroll position through the section, the colour it should read, the side of the plate that faces us.
const STOPS = [{ p: 0.04, level: 0, status: 'yellow', facing: 1 }, { p: 0.5, level: 1, status: 'orange', facing: -1 }, { p: 0.96, level: 2, status: 'red', facing: 1 }];

/** Runs in the page: goes to a stop, waits for the plate to settle, and says what it sees. */
const LOOK = `(async (p, still) => {
  const f = document.querySelector('[data-flip]');
  const plate = f.querySelector('.flip__plate');
  const top = scrollY + f.getBoundingClientRect().top;
  scrollTo({ top: top + p * (f.offsetHeight - innerHeight), behavior: 'instant' });
  const nz = () => { const m = new DOMMatrix(getComputedStyle(plate).transform); const a = m.transformPoint(new DOMPoint(0, 0, 0)); const b = m.transformPoint(new DOMPoint(0, 0, 1)); return b.z - a.z; };
  let prev = 9, still3 = 0;
  for (let i = 0; i < 80 && still3 < 4; i++) { await new Promise((r) => setTimeout(r, 100)); const v = nz(); still3 = Math.abs(v - prev) < 0.0005 ? still3 + 1 : 0; prev = v; }
  const on = f.querySelector('.flip__item.is-on');
  const faces = [...f.querySelectorAll('.flip__face')].map((e) => ({ op: Number(getComputedStyle(e).opacity) }));
  const op = (e) => { let o = 1; for (let n = e; n && n.nodeType === 1; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; };
  // The picture a person sees: the one on the side facing us (or, with motion reduced, the face that is opaque), not faded out.
  const calm = f.classList.contains('is-calm');
  const side = calm ? '.flip__face' : nz() > 0 ? '.flip__face--a' : '.flip__face--b';
  const imgs = [...f.querySelectorAll(side + ' img')].filter((i) => op(i) > 0.9);
  const img = imgs[0];
  for (let i = 0; i < 50 && img && !img.complete; i++) await new Promise((r) => setTimeout(r, 100));
  const r = img && img.getBoundingClientRect();
  return {
    nz: Number(nz().toFixed(3)), calm: f.classList.contains('is-calm'), on: f.dataset.on, status: on && on.dataset.status, words: on && on.querySelector('.flip__say').textContent,
    seen: imgs.length, src: img ? img.getAttribute('src').replace(/.*\\//, '') : '', loaded: Boolean(img && img.complete && img.naturalWidth > 0),
    inside: Boolean(r && r.width > 40 && r.height > 40 && r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1),
    // How wide the plate's body shows (all its slices together) and how wide one face is: a solid piece keeps width edge-on.
    body: (() => { const r = [...f.querySelectorAll('.flip__slice')].map((e) => e.getBoundingClientRect()); return r.length ? Number((Math.max(...r.map((q) => q.right)) - Math.min(...r.map((q) => q.left))).toFixed(1)) : 0; })(),
    stage: Number(f.querySelector('.flip__stage').getBoundingClientRect().width.toFixed(1)),
    inline: plate.style.transform, faces
  };
})`;

const judge = (stop, m, still) => {
  const bad = [];
  if (m.status !== stop.status) bad.push(`words are ${m.status}, wanted ${stop.status}`);
  if (m.seen !== 1) bad.push(`${m.seen} pictures show, wanted 1`);
  if (!m.src.includes(`scam-${stop.status}`)) bad.push(`picture is ${m.src}, wanted scam-${stop.status}`);
  if (!m.loaded) bad.push('picture not loaded');
  if (!m.inside) bad.push('picture is not inside the window');
  if (still) { if (!m.calm || m.inline) bad.push('with motion reduced the plate must not turn'); }
  else if (m.calm || m.nz * stop.facing < 0.85) bad.push(`plate faces ${m.nz} (wanted ${stop.facing > 0 ? 'front' : 'back'})`);
  return bad;
};

async function checkFlip() {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const ev = (expr) => evalIn(browser, s, expr);
    for (const x of SETUPS) {
      const z = x.size;
      const still = x.motion === 'reduce';
      await browser.send('Emulation.setDeviceMetricsOverride', { width: z.width, height: z.height, deviceScaleFactor: z.dsf, mobile: z.mobile }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: z.mobile, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: x.motion }] }, s);
      await goto(browser, s, `${files.base}/robots.txt`);
      await ev(`(() => { localStorage.setItem('sentinel:theme', '${x.scheme}'); ${x.accent === 'gold' ? "localStorage.removeItem('sentinel:accent')" : `localStorage.setItem('sentinel:accent', '${x.accent}')`}; return true; })()`);
      await goto(browser, s, `${files.base}/index.html`, "window.SentinelMask3D && document.querySelector('[data-flip] .flip__plate')");
      await ev(`document.querySelector('[data-flip]').scrollIntoView({ behavior: 'instant' }); true`);
      await sleep(600);
      const got = [];
      for (const stop of STOPS) {
        const m = await ev(`(${LOOK})(${stop.p}, ${still})`);
        if (stop.level === 1 && !still) {
          // Edge-on at the change: half way between the first and second colour.
          const mid = await ev(`(${LOOK})(0.3333, false)`);
          got.push({ at: 'change', ok: Math.abs(mid.nz) < 0.25 && mid.body >= mid.stage * 0.05, nz: mid.nz, body: mid.body });
          await ev(`(${LOOK})(0.5, false)`);
        }
        await shot(browser, s, `flip-${x.id}-${stop.level}`);
        if (stop.level === 0 && !still && x.id !== 'phone-dark-gold-still') {
          // The turn itself: five frames through the first change, 130 ms apart, as the plate catches up with the scroll.
          for (const [i, p] of [0.28, 0.31, 0.3333, 0.355, 0.39].entries()) {
            await ev(`(() => { const f = document.querySelector('[data-flip]'); scrollTo({ top: scrollY + f.getBoundingClientRect().top + ${p} * (f.offsetHeight - innerHeight), behavior: 'instant' }); return true; })()`);
            await sleep(130);
            await shot(browser, s, `flip-${x.id}-turn-${i}`);
          }
        }
        got.push({ at: stop.status, bad: judge(stop, m, still), m: { nz: m.nz, on: m.on, src: m.src } });
      }
      const bad = got.filter((g) => (g.bad && g.bad.length) || g.ok === false);
      result(`flip: ${x.id}: the plate turns to each colour and shows its own words and picture${still ? ' (still: no turn, the pictures take turns)' : ''}`, bad.length === 0, bad.length ? bad : got.map((g) => `${g.at}: ${g.m ? `faces ${g.m.nz}, ${g.m.src}` : `edge-on ${g.nz}, body ${g.body} px`}`));

      // The control: the same measurement with the plate's turn taken away must be caught.
      await ev(`(() => { const st = document.createElement('style'); st.id = 'flip-control'; st.textContent = '${still ? '.flip__face--b { opacity: 0 !important; }' : '.flip__plate { transform: none !important; }'}'; document.head.append(st); return true; })()`);
      const control = [];
      for (const stop of STOPS) control.push(judge(stop, await ev(`(${LOOK})(${stop.p}, ${still})`), still));
      const caught = control.some((b) => b.length);
      result(`flip: ${x.id}: with the ${still ? "second picture's turn" : "plate's turn"} taken away the check fails (it can see the effect missing)`, caught, control.map((b) => b.join('; ') || 'nothing wrong'));
      await ev(`document.getElementById('flip-control').remove(); true`);
      if (!still) {
        // And with the body's slices taken away (the plate still turning), edge-on it must be seen to have no body.
        await ev(`(() => { const st = document.createElement('style'); st.id = 'flip-control'; st.textContent = '.flip__slice { display: none !important; }'; document.head.append(st); return true; })()`);
        const mid = await ev(`(${LOOK})(0.3333, false)`);
        result(`flip: ${x.id}: with the body taken away the check fails (a flat sheet is caught edge-on)`, !(mid.body >= mid.stage * 0.05), `edge-on body ${mid.body} px of ${mid.stage}`);
        await ev(`document.getElementById('flip-control').remove(); true`);
      }
    }
  } finally { await close(); files.server.close(); }
}

module.exports = checkFlip;
