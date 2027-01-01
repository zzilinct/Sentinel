'use strict';
/**
 * flip  The home page's colour section (index.html [data-flip]): a real 3D mask (mask3d.js, data-fall) falls down the
 *       pinned screen as the page scrolls and turns on several axes, yellow, then orange, then red, changing colour half
 *       way round at each change, with the words of that colour beside it. Each reading is opened as a person scrolls to
 *       it (a computer and a 360 px phone, light and dark, gold and two other accents, with and without motion), and
 *       what is read is the 3D canvas itself, its pixels and the pose it reports, not the page's own numbers: the mask is
 *       really drawn, whole (nothing touches the canvas edge), at a size worth seeing, in three different colours, lower
 *       on the screen at each reading and on the far side from the words, and the words match the colour. Through a
 *       change its silhouette really changes (face-on, then edge-on) while it tips and rolls too. With motion reduced it
 *       stays still and faces front at every reading and only its colour changes. Then, on the first setup, the masks
 *       rest: nothing is drawn while it is settled or off screen, and the cost of a drawn frame is reported.
 *       Each setup is measured again with the scroll no longer driving the mask, and again with its canvas gone, and
 *       both runs must fail: the check sees what a missing effect looks like. Like the reel's MANA can, it is also
 *       filmed through the whole section: its middle travels down a large share of the screen, its pose tumbles on all
 *       three axes, and at the end red settles whole on the screen (never cut off by the bottom, the top or a side: the
 *       owner flagged a red mask cut off by the bottom edge as wrong). At each reading the section's
 *       background tone and its set of pictures are that reading's, and the mask reads as polished metal (a wide range
 *       of brightness inside it, deep reflections to white highlights), not flat paint. The mask never sits under the
 *       floating nav and never comes within 24 px of it or of the bottom edge (both sizes, light and dark), on a computer
 *       its fall starts not far under the nav and ends not far above the bottom, on a phone the
 *       settled red has room (few pictures behind or over it), and every picture is drawn by hand (a wobbling filter,
 *       like the reel's hand-drawn pictures, not clean clip-art). Pictures:
 *       flip-<setup>-<level>.png and the film, flip-<setup>-fall-<nn>.png.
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
  { id: 'phone-dark-gold-still', size: PHONE, scheme: 'dark', accent: 'gold', motion: 'reduce' },
  // The other theme of each size with motion, so the room at both ends of the fall is measured in light and dark.
  { id: 'desk-light-sapphire', size: DESKTOP, scheme: 'light', accent: 'sapphire', motion: 'no-preference' },
  { id: 'phone-dark-gold', size: PHONE, scheme: 'dark', accent: 'gold', motion: 'no-preference' }
];
// Scroll position through the section and the colour it should read.
const STOPS = [{ p: 0.04, level: 0, status: 'yellow' }, { p: 0.5, level: 1, status: 'orange' }, { p: 0.96, level: 2, status: 'red' }];
// Through the first change: face-on, edge-on (a quarter of the way round), back to us (half way: the colour changes),
// edge-on again, face-on.
const TURN = [0.22, 0.2833, 0.3333, 0.3833, 0.45];
const FALL = [0.02, 0.1, 0.18, 0.26, 0.34, 0.42, 0.5, 0.58, 0.66, 0.74, 0.82, 0.9, 0.98];

const STAGE = "document.querySelector('[data-flip] .flip__stage')";

// Run in every page before its own scripts: what the page fetched and when each answer and body arrived, and what
// happened to its WebGL contexts, so a mask that is not ready says where its build stopped.
const WATCH = `(() => {
  const d = window.__m3 = { fetches: [], gl: [], lost: [], errors: [] };
  const now = () => Math.round(performance.now());
  const f = window.fetch;
  window.fetch = function (u) {
    const e = { url: String((u && u.url) || u).replace(location.origin, ''), t: now() };
    d.fetches.push(e);
    return f.apply(this, arguments).then((r) => { e.status = r.status; e.head = now(); r.clone().arrayBuffer().then(() => { e.body = now(); }, (x) => { e.bodyErr = String(x); }); return r; }, (x) => { e.err = String(x); throw x; });
  };
  const g = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type) {
    if (/webgl/.test(type) && !this.__m3) {
      this.__m3 = true;
      const c = { type, t: now() };
      d.gl.push(c);
      this.addEventListener('webglcontextcreationerror', (e) => { c.error = e.statusMessage || 'creation error'; });
      this.addEventListener('webglcontextlost', () => { d.lost.push(now()); });
      this.addEventListener('webglcontextrestored', () => { d.lost.push('restored ' + now()); });
      const ctx = g.apply(this, arguments);
      c.ok = Boolean(ctx);
      return ctx;
    }
    return g.apply(this, arguments);
  };
  addEventListener('error', (e) => d.errors.push(String(e.message)));
  addEventListener('unhandledrejection', (e) => d.errors.push('rejection ' + String(e.reason && (e.reason.stack || e.reason))));
})()`;
/** Runs in the page: where the colours mask's build is, for a mask not ready in time. */
const STUCK = `(async () => {
  const st = ${STAGE};
  const s = window.SentinelMask3D.state(st);
  const t0 = s.ticks;
  await new Promise((r) => setTimeout(r, 1000));
  const img = st.querySelector('img.is-on');
  return {
    now: Math.round(performance.now()), visibility: document.visibilityState, ticksIn1s: window.SentinelMask3D.state(st).ticks - t0,
    parallel: s.parallel, builds: s.builds, masksDrawing: window.SentinelMask3D.state().masks.map((m) => m.kind + ' ' + m.draws),
    stageMask: s.masks.length, canvas: Boolean(st.querySelector('canvas')),
    still: img ? { src: img.getAttribute('src').split('/').pop(), loaded: img.complete && img.naturalWidth > 0, opacity: getComputedStyle(img).opacity } : null,
    resources: performance.getEntriesByType('resource').filter((e) => /\\.(glb|hdr|js)$/.test(e.name)).map((e) => e.name.split('/').pop() + ' ' + Math.round(e.startTime) + '-' + Math.round(e.responseEnd)),
    watch: window.__m3 || null
  };
})()`;

/** Runs in the page: goes to p, waits for the mask to catch up and stop changing, and says what it draws. */
const LOOK = `(async (p) => {
  const f = document.querySelector('[data-flip]');
  const st = ${STAGE};
  scrollTo({ top: scrollY + f.getBoundingClientRect().top + p * (f.offsetHeight - innerHeight), behavior: 'instant' });
  const read = () => {
    const c = st.querySelector('canvas');
    const pose = window.SentinelMask3D.state(st).masks[0] && window.SentinelMask3D.state(st).masks[0].pose;
    if (!c || !pose) return { drawn: false, pose, ready: st.classList.contains('mask3d--ready') };
    const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
    let n = 0, sn = 0, hr = 0, hg = 0, hb = 0, sx = 0, sy = 0, r = 0, g = 0, b = 0, x0 = W, x1 = -1, y0 = H, y1 = -1, edge = 0, bottom = 0, cells = 0;
    const lums = [];
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
      cells++;
      const i = (y * W + x) * 4;
      if (d[i + 3] < 128) continue;
      const hi = Math.max(d[i], d[i + 1], d[i + 2]), lo = Math.min(d[i], d[i + 1], d[i + 2]);
      if (hi > 60 && (hi - lo) / hi > 0.35) { sn++; hr += d[i]; hg += d[i + 1]; hb += d[i + 2]; }
      n++; sx += x; sy += y; r += d[i]; g += d[i + 1]; b += d[i + 2];
      if (d[i + 3] > 250) lums.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      // The bottom edge counted apart, so a mask cut off there is named as such.
      if (y > H - 4) bottom++; else if (x < 3 || y < 3 || x > W - 4) edge++;
    }
    // The silhouette: which cells of a 16 x 16 grid over the mask's own box are filled.
    let grid = '';
    if (n) for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) grid += d[((Math.floor(y0 + (j + 0.5) * (y1 - y0) / 16) * W) + Math.floor(x0 + (i + 0.5) * (x1 - x0) / 16)) * 4 + 3] > 128 ? '1' : '0';
    // Its top and bottom on the page (CSS px), against the floating nav and the screen's bottom.
    const cr = c.getBoundingClientRect();
    return {
      grid, drawn: n > 0, bottom,
      topPx: n ? cr.top + (y0 / H) * cr.height : null, botPx: n ? cr.top + ((y1 + 2) / H) * cr.height : null,
      // The metal: the brightness of its solid pixels, darkest twentieth, middle and brightest fiftieth (0 to 255).
      // Polished metal reflects dark room and bright lights, so the range is wide; matte paint is much the same all over.
      lum: (() => { if (lums.length < 50) return null; lums.sort((u, v) => u - v); const q = (k) => lums[Math.floor(k * (lums.length - 1))]; return { p5: q(0.05), p50: q(0.5), p98: q(0.98) }; })(),
      ready: st.classList.contains('mask3d--ready'), pose, area: n / cells, edge,
      cx: n ? sx / n / W : 0, cy: n ? sy / n / H : 0, w: n ? (x1 - x0) / W : 0, h: n ? (y1 - y0) / H : 0,
      rgb: n ? [r / n, g / n, b / n] : [0, 0, 0],
      // The hue (degrees, red 0, yellow 60) of the average of its clearly coloured pixels: the colour as seen.
      hue: (() => { if (!sn) return null; const R = hr / sn, G = hg / sn, B = hb / sn, mx = Math.max(R, G, B), mn = Math.min(R, G, B); const h = mx === R ? ((G - B) / (mx - mn)) * 60 : mx === G ? (2 + (B - R) / (mx - mn)) * 60 : (4 + (R - G) / (mx - mn)) * 60; return h > 180 ? h - 360 : h; })()
    };
  };
  const key = (m) => m.drawn ? [m.cx, m.cy, m.w, m.h, ...m.rgb.map((v) => v / 255)].map((v) => v.toFixed(3)).join() : 'none';
  let prev = '', same = 0, m = read();
  for (let i = 0; i < 100 && same < 4; i++) {
    await new Promise((res) => setTimeout(res, 120));
    m = read();
    const k = key(m) + (m.pose ? Math.abs(m.pose.p - m.pose.to) < 0.001 : '');
    same = k === prev ? same + 1 : 0;
    prev = k;
  }
  const on = f.querySelector('.flip__item.is-on');
  // The page around the mask: the section's background, and which set of decorations shows (opacity over 0.9).
  const stick = f.querySelector('.flip__stick');
  await new Promise((res) => setTimeout(res, 700));   // their crossfade (home.css) is over by then
  const sets = [...f.querySelectorAll('.flip__set')].filter((e) => Number(getComputedStyle(e).opacity) > 0.9).map((e) => e.dataset.level);
  // The pictures of the set shown: how many, how many the screen's edge crops (the reel's page runs its pictures off the
  // edges), and any whose drawing reaches the words or the nav. And their paints, as drawn: the main tone and the deep
  // tone against the outline (1.22.5's light orange and red were brown under a dark brown outline: mud).
  const box = (e) => e.getBoundingClientRect();
  const meet = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  const wr = on ? [...on.children].map(box).reduce((a, r) => ({ left: Math.min(a.left, r.left), top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom) })) : null;
  const nav = document.querySelector('.nav');
  const nr = nav ? box(nav) : null;
  const rgbOf = (c) => { const v = (String(c).match(/[\\d.]+/g) || []).map(Number); return /color\\(srgb/.test(c) ? v.slice(0, 3).map((x) => x * 255) : v.slice(0, 3); };
  const lumOf = (c) => { const [r, g, b] = rgbOf(c).map((x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const x = lumOf(a), y = lumOf(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const art = { n: 0, cut: 0, words: [], nav: [], tones: [], rough: 0 };
  // Drawn by hand: a picture's filter wobbles its lines (an feDisplacementMap of a few px, fed by an feTurbulence).
  const rough = (s) => {
    const id = (getComputedStyle(s).filter.match(/url\\("?#([^")]+)/) || [])[1];
    const fl = id && document.getElementById(id);
    const dm = fl && fl.querySelector('feDisplacementMap');
    return !!(dm && fl.querySelector('feTurbulence') && Number(dm.getAttribute('scale')) >= 2);
  };
  for (const set of f.querySelectorAll('.flip__set')) {
    if (Number(getComputedStyle(set).opacity) <= 0.5) continue;
    for (const s of set.querySelectorAll('svg')) {
      const u = s.querySelector('use');
      let r = u ? box(u) : box(s);
      if (!(r.width > 0)) r = box(s);
      if (!(r.width > 0)) continue;   // a layer not shown (calm hides the front one)
      art.n++;
      if (rough(s)) art.rough++;
      const name = u ? u.getAttribute('href').slice(1) : '?';
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) art.cut++;
      if (wr && meet(r, wr)) art.words.push(name);
      if (nr && meet(r, nr)) art.nav.push(name);
    }
    if (!art.tones.some((t) => t.level === set.dataset.level)) {
      const probe = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      probe.innerHTML = '<rect class="qa"/><rect class="qb"/>';
      set.appendChild(probe);
      const qa = getComputedStyle(probe.children[0]), qb = getComputedStyle(probe.children[1]);
      art.tones.push({ level: set.dataset.level, main: ratio(qa.fill, qa.stroke), deep: ratio(qb.fill, qa.stroke), fill: qa.fill, line: qa.stroke });
      probe.remove();
    }
  }
  // Room around the mask: of the points the mask covers, the share with a picture drawn there too (behind or in front),
  // hit-tested on the pictures' painted shapes (their layers take the pointer only for this).
  let covered = null, over = 0;
  const cv = st.querySelector('canvas');
  if (cv && m.drawn) {
    const decos = [...f.querySelectorAll('.flip__deco')];
    decos.forEach((e) => { e.style.pointerEvents = 'auto'; });
    cv.style.pointerEvents = 'auto';
    const W = cv.width, H = cv.height, d = cv.getContext('2d').getImageData(0, 0, W, H).data, cr = cv.getBoundingClientRect();
    const step = Math.max(4, Math.round(W / 180));
    let all = 0, hit = 0;
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) {
      if (d[(y * W + x) * 4 + 3] < 128) continue;
      all++;
      const at = document.elementsFromPoint(cr.left + (x / W) * cr.width, cr.top + (y / H) * cr.height);
      const k = at.findIndex((e) => { const s = e.closest('.flip__set'); return s && s !== e && e.tagName.toLowerCase() !== 'svg' && Number(getComputedStyle(s).opacity) > 0.5; });
      if (k >= 0) hit++;
      if (k >= 0 && k < at.indexOf(cv)) over++;   // above the mask's canvas: it lies over the mask
    }
    decos.forEach((e) => { e.style.pointerEvents = ''; });
    cv.style.pointerEvents = '';
    covered = all ? hit / all : null;
  }
  return Object.assign(m, { art, covered, over, navBottom: nr ? nr.bottom : 0, vh: innerHeight, bg: getComputedStyle(stick).backgroundColor, sets: [...new Set(sets)].join(), status: on && on.dataset.status, words: on && on.querySelector('.flip__say').textContent, calm: f.classList.contains('is-calm'), vw: innerWidth });
})`;

// The colour as seen: yellow, orange and red must be told apart by hue, with a clear gap each (lit metal is never the
// paint's own colour, so what is measured is the picture).
const GAP = [{ from: 0, to: 1, deg: 10 }, { from: 1, to: 2, deg: 15 }];
// Polished metal (see judge): brightest 2% minus darkest 5% at least this, and the darkest 5% at most this (0 to 255).
const METAL = { range: 150, dark: 70 };
// The fall across the film: the mask's middle moves down at least this share of the screen's height (a phone's words
// take its top, so its mask falls through the rest), and its pose turns through at least this much on each axis.
// 1.22.5 moved 0.49 and 0.28 (a thin margin over 0.45 and 0.25); its red ended lying back, its face 54 to 66 degrees
// from us and its drawn area under two thirds of the upright yellow's on a computer. 1.22.6 moved 0.52, its red rolled
// onto its side. 1.22.7: on a computer the mask no longer starts under the nav, and red ends upright and nearly
// front-on (END), so it stands taller at the end: the fall left on 1366 x 900 is about 0.43 (pose.js fallPose), and
// ROOM below holds it to the whole screen between the nav and the bottom edge, so it cannot shrink quietly. 1.22.8 gives
// it clear room at both ends (ROOM.min), which costs fall: about 0.39 on a computer (the mask a little smaller, 0.47 of
// the screen's height, gives some back) and 0.34 on a phone.
const TRAVEL = { desk: 0.37, phone: 0.32 };
const TUMBLE = { ry: 4, rx: 1.2, rz: 0.6 };
// 1.22.7 rolled red onto its side (the face angle cannot see a turn about the view axis): it also ends at most END.roll
// degrees from upright as seen, the angle of its own up axis on the screen.
const END = { face: 35, area: 0.85, roll: 20 };
// (1.23: the pivot turns Y, then X, then Z last, so rz is the roll as seen.)
const roll = (q) => (q ? (q.rz * 180) / Math.PI : 180);
// The owner (1.23): not "a perfect line ... more of a curved line", "faster in the middle, slower at the edges". Of the way
// from one stop to the next (the mask's own places, frame by frame): it bows below the straight line by at least this
// share of its length, on that side (but for a little as it rounds a stop), and its quickest step is at least this many times its slowest.
const CURVE = { bow: 0.06, pace: 3 };
const LEGS = [[1 / 6, 1 / 2], [1 / 2, 5 / 6]];
// The pictures of each reading (index.html .flip__set): at least this many shown, this many cropped by the screen's
// edge, and the main and the deep tone at least this contrast against their outline.
const ART = { n: 14, cut: 2, main: 3.5, deep: 1.5 };
// A phone's settled red: at most this share of the mask with a picture drawn behind or over it (1.22.6 sat it on a wall).
const CLEAR = 0.15;
// On a computer, at every stop and where red settles (film frames), next to none: a red brick wall behind the red mask hid its
// left edge (1.23, light).
const CLEAR_DESK = { most: 0.06, frames: [2, 6, 10, 12] };
// The fall uses the screen without touching its ends: on a computer it starts at least ROOM.min px under the nav and at
// most ROOM.max (1.22.6 started 39 px under it, 1.22.7 4 px, which read as touching it), and red ends at least ROOM.min px
// above the bottom edge and at most ROOM.max (1.22.7 left 10 px). On a phone the words take the top, so the start is
// held only to ROOM.min; its red ends inside the same band. The travel the room leaves on 1366 x 900 with an upright red
// and a mask at least 45% of the screen tall is about 0.39 (pose.js; 0.43 in 1.22.7 with 4 and 10 px of room).
const ROOM = { min: 24, max: 48 };
const differ =(a, b) => { let d = 0, u = 0; for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) d++; if (a[i] === '1' || b[i] === '1') u++; } return d / Math.max(1, u); };

/** What is wrong with a reading's pictures: too few, none run off the edge, any on the words or the nav, muddy paint. */
const art = (m, status) => {
  const a = m.art, bad = [];
  if (!a) return [`${status}: the pictures were not measured`];
  if (a.n < ART.n) bad.push(`${status}: only ${a.n} pictures shown, wanted ${ART.n} or more`);
  if (a.cut < ART.cut) bad.push(`${status}: ${a.cut} pictures run off the screen's edge, wanted ${ART.cut} or more`);
  if (a.words.length) bad.push(`${status}: pictures reach the words: ${a.words.join(', ')}`);
  if (a.nav.length) bad.push(`${status}: pictures reach the nav: ${a.nav.join(', ')}`);
  if (a.rough < a.n) bad.push(`${status}: ${a.n - a.rough} of ${a.n} pictures are clean clip-art, not drawn by hand (no wobbling filter)`);
  for (const t of a.tones) if (t.main < ART.main || t.deep < ART.deep) bad.push(`${status}: the pictures' paint is muddy: main tone ${t.main.toFixed(2)} and deep tone ${t.deep.toFixed(2)} against the outline (${t.fill} under ${t.line}), wanted ${ART.main} and ${ART.deep}`);
  return bad;
};

/** What is wrong with the measurements at the three stops (an empty list: nothing). */
const judge = (ms, still) => {
  const bad = [];
  ms.forEach((m, i) => {
    const s = STOPS[i];
    if (m.status !== s.status) bad.push(`${s.status}: the words are ${m.status}`);
    if (!m.drawn) { bad.push(`${s.status}: nothing is drawn in the 3D canvas (ready: ${m.ready})`); return; }
    if (m.pose.level !== s.level) bad.push(`${s.status}: the mask reports reading ${m.pose.level}`);
    if (m.area < 0.01) bad.push(`${s.status}: the mask fills only ${(m.area * 100).toFixed(2)}% of the screen`);
    if (m.edge > 0) bad.push(`${s.status}: the mask touches the canvas's top or side (${m.edge} pixels)`);
    if (m.bottom > 0) bad.push(`${s.status}: the mask is cut off by the canvas's bottom edge (${m.bottom} pixels)`);
    if (m.over) bad.push(`${s.status}: a picture lies over the mask (${m.over} of the points looked at)`);
    if (m.topPx < m.navBottom) bad.push(`${s.status}: the mask's top is ${(m.navBottom - m.topPx).toFixed(0)} px under the floating nav`);
    // A phone's red settles low in the middle: the pictures leave it room, so the mask reads against the ground.
    if (!still && m.vw <= 760 && i === 2 && !(m.covered <= CLEAR)) bad.push(`${s.status}: ${(m.covered * 100).toFixed(0)}% of the mask has a picture drawn behind or over it, wanted ${CLEAR * 100}% or less`);
    if (i === 2 && !(Math.abs(roll(m.pose)) <= END.roll)) bad.push(`${s.status}: the mask is rolled ${roll(m.pose).toFixed(0)} degrees from upright, wanted ${END.roll} or less`);
    // The page changes with the level, like the reel's background and illustrations: this level's set of decorations.
    if (m.sets !== String(i)) bad.push(`${s.status}: the decorations shown are set "${m.sets}", wanted "${i}"`);
    bad.push(...art(m, s.status));
    // Polished metal in every colour, never flat pastel: deep reflections and bright highlights inside the mask.
    if (!m.lum) bad.push(`${s.status}: too few solid pixels to read the metal`);
    else if (m.lum.p98 - m.lum.p5 < METAL.range || m.lum.p5 > METAL.dark) bad.push(`${s.status}: the mask reads as flat paint, not polished metal: brightness ${m.lum.p5.toFixed(0)} / ${m.lum.p50.toFixed(0)} / ${m.lum.p98.toFixed(0)} (darkest 5%, middle, brightest 2%), wanted a range of ${METAL.range} with the darkest 5% under ${METAL.dark}`);
  });
  const rgb = (c) => (String(c).match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  for (let i = 0; i < 2; i++) for (let j = i + 1; j < 3; j++) {
    const a = rgb(ms[i].bg), c = rgb(ms[j].bg);
    if (a.length < 3 || c.length < 3 || Math.abs(a[0] - c[0]) + Math.abs(a[1] - c[1]) + Math.abs(a[2] - c[2]) < 24) bad.push(`the section's background does not change between ${STOPS[i].status} and ${STOPS[j].status}: ${ms[i].bg}, ${ms[j].bg}`);
  }
  if (bad.length) return bad;
  for (const g of GAP) if (ms[g.from].hue === null || ms[g.to].hue === null || ms[g.from].hue - ms[g.to].hue < g.deg) bad.push(`${STOPS[g.from].status} and ${STOPS[g.to].status} are not clearly different colours: hue ${ms.map((m) => m.hue === null ? 'none' : m.hue.toFixed(1))}, wanted a gap of ${g.deg} degrees`);
  // Its size where it stands upright: at the end of its fall it lies back, so it is shorter there (but whole, above).
  for (const m of still ? ms : ms.slice(0, 2)) if (m.h < (m.vw > 760 ? 0.45 : 0.18)) bad.push(`the mask is only ${(m.h * 100).toFixed(0)}% of the screen's height`);
  if (still) {
    for (const m of ms) if (Math.abs(m.pose.ry) > 0.001 || Math.abs(m.pose.rx) > 0.001) bad.push('with motion reduced the mask must stay facing front');
    if (Math.abs(ms[0].cy - ms[2].cy) > 0.01) bad.push('with motion reduced the mask must stay where it is');
  } else {
    if (!(ms[1].cy > ms[0].cy + 0.02 && ms[2].cy > ms[1].cy + 0.02)) bad.push(`it does not fall: height ${ms.map((m) => m.cy.toFixed(3))}`);
    // On a computer it swings to the side the words are not on: left, right, left.
    if (ms[0].vw > 760 && !(ms[0].cx < 0.45 && ms[1].cx > 0.55 && ms[2].cx < 0.45)) bad.push(`it is not on the far side from the words: ${ms.map((m) => m.cx.toFixed(2))}`);
  }
  return bad;
};

async function checkFlip() {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    await browser.send('Performance.enable', {}, s);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH }, s);
    // What the browser itself said (WebGL warnings, a lost context, a failed load), kept per page for a mask not ready.
    let said = [];
    browser.on('Log.entryAdded', (p) => said.push(`${p.entry.level} ${p.entry.source}: ${p.entry.text}`.slice(0, 300)));
    browser.on('Runtime.consoleAPICalled', (p) => { if (p.type !== 'log' && p.type !== 'debug') said.push(`console.${p.type}: ${p.args.map((a) => a.value || a.description || '').join(' ')}`.slice(0, 300)); });
    await browser.send('Log.enable', {}, s);
    await browser.send('Runtime.enable', {}, s);
    const ev = (expr) => evalIn(browser, s, expr);
    const stops = async () => { const out = []; for (const stop of STOPS) out.push(await ev(`(${LOOK})(${stop.p})`)); return out; };
    for (const x of SETUPS) {
      const z = x.size;
      const still = x.motion === 'reduce';
      await browser.send('Emulation.setDeviceMetricsOverride', { width: z.width, height: z.height, deviceScaleFactor: z.dsf, mobile: z.mobile }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: z.mobile, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: x.motion }] }, s);
      await goto(browser, s, `${files.base}/robots.txt`);
      await ev(`(() => { localStorage.setItem('sentinel:theme', '${x.scheme}'); ${x.accent === 'gold' ? "localStorage.removeItem('sentinel:accent')" : `localStorage.setItem('sentinel:accent', '${x.accent}')`}; return true; })()`);
      said = [];
      const served = files.log.length;
      await goto(browser, s, `${files.base}/index.html`, `window.SentinelMask3D && ${STAGE}`);
      // Every stylesheet really applied. Run 49397369207 measured a page whose sentinel.css had not arrived from the
      // local server (no status colours, no nav, the mask's canvas stretched without its size), and failed the metal
      // on a picture no person sees. A stylesheet missing is the harness's fetch, not the page: the page is opened again
      // (at most twice), and it is said so in the result.
      const unstyled = `[...document.querySelectorAll('link[rel=stylesheet]')].filter((l) => { try { return !(l.sheet && l.sheet.cssRules.length); } catch { return true; } }).map((l) => l.getAttribute('href'))`;
      const reopened = [];
      for (let k = 0; k < 2; k++) {
        const missing = await ev(unstyled);
        if (!missing.length) break;
        reopened.push(missing.join(' '));
        await goto(browser, s, `${files.base}/index.html`, `window.SentinelMask3D && ${STAGE}`);
      }
      const still2 = await ev(unstyled);
      if (still2.length) { result(`flip: ${x.id}: the page's stylesheets load`, false, `not applied after opening the page three times: ${still2.join(' ')}`); continue; }
      if (reopened.length) result(`flip: ${x.id}: the page's stylesheets load (opened again: ${reopened.join('; ')} had not)`, true);
      // Ready: the model loaded and its shaders built, in about 3 s on a runner. Run 50667808449 (round 1 of 3,
      // phone-light-sapphire) was not ready in 40 s; the page is not opened again for it (1.22.8 did): a mask that is
      // not ready is the page's fault (mask3d.js now asks again for a model that failed or did not answer, again.js).
      // Not ready, the result says where the build stopped, what the page fetched and the server served, what the
      // browser said, and keeps a picture of what a person sees there.
      await ev(`document.querySelector('[data-flip]').scrollIntoView({ behavior: 'instant' }); true`);
      let ready = false;
      for (let i = 0; i < 160 && !ready; i++) { ready = await ev(`${STAGE}.classList.contains('mask3d--ready')`); if (!ready) await sleep(250); }
      if (!ready) {
        const at = await ev(STUCK).catch((e) => ({ error: String(e) }));
        await shot(browser, s, `flip-${x.id}-not-ready`);
        result(`flip: ${x.id}: the colours mask is drawn in 3D`, false, ['no mask3d--ready on the colours stage after 40 s', `page: ${JSON.stringify(at)}`, `served: ${files.log.slice(served).join(' ')}`, `browser said: ${said.join(' | ') || 'nothing'}`]);
        continue;
      }
      // How long each mask's build took (ms by step), for the record: how far from the 40 s a ready mask was.
      console.log(`      ${x.id} builds: ${JSON.stringify(await ev('window.SentinelMask3D.state().builds'))}`);
      await sleep(600);

      const got = await stops();
      for (const [i, stop] of STOPS.entries()) { await ev(`(${LOOK})(${stop.p})`); await shot(browser, s, `flip-${x.id}-${i}`); }
      const bad = judge(got, still);
      result(`flip: ${x.id}: the 3D mask falls and turns to each colour, polished metal, with its own words, background and a dense set of clear pictures${still ? ' (still: it stays facing front, only its colour changes)' : ''}`, bad.length === 0,
        bad.length ? bad : got.map((m, i) => `${STOPS[i].status}: x ${m.cx.toFixed(2)} y ${m.cy.toFixed(2)}, ${(m.area * 100).toFixed(1)}% of the screen, ${(m.h * 100).toFixed(0)}% tall, hue ${m.hue === null ? 'none' : m.hue.toFixed(1)}, brightness ${m.lum ? `${m.lum.p5.toFixed(0)}/${m.lum.p50.toFixed(0)}/${m.lum.p98.toFixed(0)}` : 'none'}, background ${m.bg}, ${m.art.n} pictures (${m.art.cut} cropped by the edge), paint ${m.art.tones.map((t) => `${t.main.toFixed(2)}/${t.deep.toFixed(2)}`).join(' ')}, ${m.art.rough} drawn by hand, top ${m.topPx.toFixed(0)} px (nav ends ${m.navBottom.toFixed(0)}), ${m.covered === null ? 'no' : (m.covered * 100).toFixed(0)}% of the mask with a picture on it`));

      if (!still) {
        // The turn itself: silhouette and pose through the first change, on more than one axis.
        const seq = [];
        for (const [i, p] of TURN.entries()) { const m = await ev(`(${LOOK})(${p})`); seq.push(m); await shot(browser, s, `flip-${x.id}-turn-${i}`); }
        const shapes = seq.map((m) => differ(seq[0].grid, m.grid));
        const range = (k) => Math.max(...seq.map((m) => m.pose[k])) - Math.min(...seq.map((m) => m.pose[k]));
        const colours = seq.map((m) => m.pose.level);
        const tbad = [];
        if (Math.max(shapes[1], shapes[2], shapes[3]) < 0.15) tbad.push(`its silhouette barely changes through the turn: ${shapes.map((v) => v.toFixed(2))}`);
        if (range('ry') < 4 || range('rx') < 0.3 || range('rz') < 0.15) tbad.push(`it does not turn on three axes: ry ${range('ry').toFixed(2)}, rx ${range('rx').toFixed(2)}, rz ${range('rz').toFixed(2)}`);
        if (!(colours[0] === 0 && colours[1] === 0 && colours[3] === 1 && colours[4] === 1)) tbad.push(`its colour does not change half way round: ${colours}`);
        if (seq.some((m) => m.edge > 0 || m.bottom > 0)) tbad.push('it touches the canvas edge while turning');
        result(`flip: ${x.id}: through a change it turns face-on, edge-on, back to us and round, on three axes, and changes colour half way`, tbad.length === 0, tbad.length ? tbad : `silhouette change from face-on ${shapes.map((v) => v.toFixed(2))}`);

        // The fall, filmed: a frame at each step of the scroll, measured as it is seen. Like the reel's can it travels
        // down the screen with the scroll and tumbles on every axis; it is never cut off by any edge, and red ends the
        // section settled whole on the screen.
        const film = [];
        for (const [i, p] of FALL.entries()) { film.push(await ev(`(${LOOK})(${p})`)); await shot(browser, s, `flip-${x.id}-fall-${String(i).padStart(2, '0')}`); }
        const fbad = [];
        const desk = film[0].vw > 760;
        const ys = film.map((m) => (m.drawn ? m.cy : NaN));
        const travel = ys[ys.length - 1] - ys[0];
        const want = desk ? TRAVEL.desk : TRAVEL.phone;
        if (!(travel >= want)) fbad.push(`its middle moves ${(travel * 100).toFixed(0)}% of the screen's height down, wanted ${want * 100}%: ${ys.map((v) => v.toFixed(2))}`);
        for (let i = 1; i < ys.length; i++) if (!(ys[i] > ys[i - 1] - 0.03)) fbad.push(`it rises between film frames ${i - 1} and ${i}: ${ys[i - 1].toFixed(2)} to ${ys[i].toFixed(2)}`);
        const spread = (k) => Math.max(...film.map((m) => (m.pose ? m.pose[k] : 0))) - Math.min(...film.map((m) => (m.pose ? m.pose[k] : 0)));
        for (const k of Object.keys(TUMBLE)) if (spread(k) < TUMBLE[k]) fbad.push(`it does not tumble enough on ${k}: ${spread(k).toFixed(2)} rad over the fall, wanted ${TUMBLE[k]}`);
        film.forEach((m, i) => { if (m.edge > 0) fbad.push(`film frame ${i}: it is cut off at the top or a side (${m.edge} pixels)`); });
        film.forEach((m, i) => { if (m.bottom > 0) fbad.push(`film frame ${i}: it is cut off by the bottom edge (${m.bottom} pixels)`); });
        film.forEach((m, i) => { if (m.drawn && m.topPx < m.navBottom) fbad.push(`film frame ${i}: its top is ${(m.navBottom - m.topPx).toFixed(0)} px under the floating nav`); });
        if (desk) for (const i of CLEAR_DESK.frames) if (!(film[i].covered <= CLEAR_DESK.most)) fbad.push(`film frame ${i}: ${(film[i].covered * 100).toFixed(1)}% of the mask has a picture drawn behind or over it, wanted ${CLEAR_DESK.most * 100}% or less`);
        const gapTop = film[0].drawn ? film[0].topPx - film[0].navBottom : NaN;
        const gapEnd = film[film.length - 1].drawn ? film[film.length - 1].vh - film[film.length - 1].botPx : NaN;
        // The tightest room over the film, not only its first and last frame: the mask is never closer to the nav or the
        // bottom edge than ROOM.min anywhere in its fall.
        const nearTop = Math.min(...film.filter((m) => m.drawn).map((m) => m.topPx - m.navBottom));
        const nearEnd = Math.min(...film.filter((m) => m.drawn).map((m) => m.vh - m.botPx));
        if (!(nearTop >= ROOM.min)) fbad.push(`it comes within ${nearTop.toFixed(0)} px of the nav, wanted ${ROOM.min} px or more of clear room`);
        if (!(nearEnd >= ROOM.min)) fbad.push(`it comes within ${nearEnd.toFixed(0)} px of the bottom edge, wanted ${ROOM.min} px or more of clear room`);
        if (desk && !(gapTop <= ROOM.max)) fbad.push(`the fall does not use the screen: it starts ${gapTop.toFixed(0)} px under the nav, wanted ${ROOM.max} px or less`);
        if (!(gapEnd <= ROOM.max)) fbad.push(`the fall does not use the screen: red ends ${gapEnd.toFixed(0)} px above the bottom, wanted ${ROOM.max} px or less`);
        const last = film[film.length - 1];
        if (!(last.drawn && last.pose.level === 2)) fbad.push(`at the end it is not the red mask on screen (drawn ${last.drawn}, reading ${last.pose && last.pose.level})`);
        // Red ends nearly front-on: its face's angle from us (the face's normal ends at
        // cos rx cos ry toward the camera), and, as seen, its drawn area against the upright yellow's at the start.
        const face = last.pose ? (Math.acos(Math.max(-1, Math.min(1, Math.cos(last.pose.rx) * Math.cos(last.pose.ry)))) * 180) / Math.PI : 180;
        const areaEnd = film[0].area ? last.area / film[0].area : 0;
        if (!(face <= END.face)) fbad.push(`at the end red lies back, its face ${face.toFixed(0)} degrees from us, wanted ${END.face} or less`);
        if (!(Math.abs(roll(last.pose)) <= END.roll)) fbad.push(`at the end red is rolled ${roll(last.pose).toFixed(0)} degrees from upright, wanted ${END.roll} or less`);
        if (!(areaEnd >= END.area)) fbad.push(`at the end red is foreshortened: ${(areaEnd * 100).toFixed(0)}% of the area yellow is drawn at, wanted ${END.area * 100}% or more`);
        film.forEach((m, i) => { if (m.over) fbad.push(`film frame ${i}: a picture lies over the mask (${m.over} of the points looked at)`); });
        // Through the whole fall no picture reaches the words or the nav (the layers drift as the page scrolls).
        film.forEach((m, i) => { if (m.art && (m.art.words.length || m.art.nav.length)) fbad.push(`film frame ${i}: pictures reach ${m.art.words.length ? `the words (${m.art.words.join(', ')})` : ''}${m.art.words.length && m.art.nav.length ? ' and ' : ''}${m.art.nav.length ? `the nav (${m.art.nav.join(', ')})` : ''}`); });
        result(`flip: ${x.id}: filmed, the mask travels down the screen with the scroll and tumbles on three axes, and red settles whole and nearly front-on at the end, the pictures clear of the words and the nav`, fbad.length === 0,
          fbad.length ? fbad : `pictures on the mask at the stops ${CLEAR_DESK.frames.map((i) => `${(film[i].covered * 100).toFixed(1)}%`).join(' ')}, middle ${ys.map((v) => v.toFixed(2))} (travel ${travel.toFixed(3)}), top ${gapTop.toFixed(0)} px under the nav at the start, red ${gapEnd.toFixed(0)} px above the bottom at the end, turns ry ${spread('ry').toFixed(2)} rx ${spread('rx').toFixed(2)} rz ${spread('rz').toFixed(2)}, red ends ${face.toFixed(0)} degrees from front-on, rolled ${roll(last.pose).toFixed(0)}, at ${(areaEnd * 100).toFixed(0)}% of yellow's area`);
      }

      if (!still) {
        // The path: a curve, uneven in speed. The mask's places at nine steps of the scroll from stop to stop, in pixels.
        const cbad = [];
        const said3 = [];
        for (const [k, [from, to]] of LEGS.entries()) {
          const pts = [];
          for (let i = 0; i <= 8; i++) {
            const m = await ev(`(${LOOK})(${from + ((to - from) * i) / 8})`);
            pts.push([(m.pose.x * z.width) / 2, (-m.pose.y * z.height) / 2]);
            await shot(browser, s, `flip-${x.id}-path-${k * 9 + i < 10 ? '0' : ''}${k * 9 + i}`);
          }
          const [a, b] = [pts[0], pts[8]];
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const side = Math.sign(b[0] - a[0]);
          const off = pts.map((v) => (side * ((b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0]))) / len / len);
          const steps = pts.slice(1).map((v, i) => Math.hypot(v[0] - pts[i][0], v[1] - pts[i][1]));
          const pace = Math.max(...steps) / Math.max(0.5, Math.min(...steps));
          const top = steps.indexOf(Math.max(...steps));
          if (!(Math.max(...off) >= CURVE.bow)) cbad.push(`crossing ${k + 1}: its path bows ${(Math.max(...off) * 100).toFixed(1)}% of its length from a straight line, wanted ${CURVE.bow * 100}%`);
          if (Math.min(...off) < -0.05) cbad.push(`crossing ${k + 1}: its path is on both sides of the straight line (${(Math.min(...off) * 100).toFixed(1)}%)`);
          if (!(pace >= CURVE.pace)) cbad.push(`crossing ${k + 1}: its quickest step is ${pace.toFixed(1)} times its slowest, wanted ${CURVE.pace}: ${steps.map((v) => v.toFixed(0))} px`);
          if (top < 1 || top > 6) cbad.push(`crossing ${k + 1}: it is quickest at an end (step ${top}), wanted in the middle: ${steps.map((v) => v.toFixed(0))} px`);
          said3.push(`crossing ${k + 1}: bows ${(Math.max(...off) * 100).toFixed(1)}%, steps ${steps.map((v) => v.toFixed(0)).join(' ')} px`);
        }
        // One step of a wheel (120 px): the mask is taken up from rest and never overshoots, so the step does not show. A plain
        // chase (1.22) is at its quickest in its first frame.
        await ev(`(${LOOK})(0.3)`);
        const track = await ev(`(async () => {
          const st = ${STAGE};
          const pose = () => window.SentinelMask3D.state(st).masks[0].pose;
          const out = [[performance.now(), pose().p]];
          scrollBy({ top: 120, behavior: 'instant' });
          const t0 = performance.now();
          while (performance.now() - t0 < 4000) { await new Promise((r) => requestAnimationFrame(r)); const q = pose(); out.push([performance.now(), q.p]); if (out.length > 8 && q.p === q.to) break; }
          return { out, to: pose().to };
        })()`);
        const moves = track.out.slice(1).map((v, i) => v[1] - track.out[i][1]).filter((v) => v !== 0);
        const first = moves[0] / Math.max(...moves);
        const most = Math.max(...track.out.map((v) => v[1]));
        if (!(moves.length > 3 && first < 0.75)) cbad.push(`a step of the wheel shows: the first of ${moves.length} moves is ${first.toFixed(2)} of the largest, wanted under 0.75`);
        if (most > track.to + 0.002) cbad.push(`it overshoots the scroll: ${most.toFixed(4)} past ${track.to.toFixed(4)}`);
        result(`flip: ${x.id}: from stop to stop it follows a curve, quick in the middle and slow at the ends, and a step of the wheel does not show`, cbad.length === 0,
          cbad.length ? cbad : [...said3, `a wheel's step: ${moves.length} moves, the first ${first.toFixed(2)} of the largest`]);
      }

      if (x.id === SETUPS[0].id) {
        // Rest: settled, or off screen, nothing is drawn; while it is catching up, what a frame costs.
        const draws = () => ev(`window.SentinelMask3D.state(${STAGE}).masks[0].draws`);
        const busy = async () => (await browser.send('Performance.getMetrics', {}, s)).metrics.find((m) => m.name === 'TaskDuration').value;
        await ev(`(${LOOK})(0.5)`);
        await sleep(3500);
        const d0 = await draws();
        await sleep(2000);
        const rested = (await draws()) - d0;
        const b0 = await busy();
        const e0 = await draws();
        await ev(`(async () => { const f = document.querySelector('[data-flip]'); const t = scrollY + f.getBoundingClientRect().top; for (let i = 0; i <= 60; i++) { scrollTo({ top: t + (0.2 + 0.0067 * i) * (f.offsetHeight - innerHeight), behavior: 'instant' }); await new Promise((r) => setTimeout(r, 16)); } return true; })()`);
        await sleep(1500);
        const moved = (await draws()) - e0;
        const cost = (await busy()) - b0;
        await ev("scrollTo({ top: 0, behavior: 'instant' }); true");
        await sleep(1500);
        const o0 = await draws();
        await sleep(2000);
        const off = (await draws()) - o0;
        result('flip: settled, or off screen, the falling mask is not drawn; catching up with the scroll it is', rested === 0 && off === 0 && moved > 3,
          `settled ${rested} draws in 2 s, off screen ${off} in 2 s, scrolling ${moved} draws and ${cost.toFixed(3)} s of main thread over about 3 s (${moved ? ((cost / moved) * 1000).toFixed(1) : 0} ms per draw, software WebGL)`);
      }

      // The controls: the same measurement with the scroll no longer driving the mask, and with its canvas gone.
      await ev(`(${LOOK})(0.04)`);
      await ev(`(() => { window.SentinelMask3D.get(${STAGE}).fall = () => {}; return true; })()`);
      const noDrive = judge(await stops(), still);
      result(`flip: ${x.id}: with the scroll no longer driving the mask the check fails (it can see the effect missing)`, noDrive.length > 0, noDrive.length ? noDrive : 'nothing wrong');
      await ev(`(() => { ${STAGE}.querySelector('canvas').remove(); return true; })()`);
      const noMask = judge(await stops(), still);
      result(`flip: ${x.id}: with the 3D canvas gone the check fails`, noMask.length > 0, noMask.length ? noMask : 'nothing wrong');
    }
  } finally { await close(); files.server.close(); }
}

module.exports = checkFlip;
