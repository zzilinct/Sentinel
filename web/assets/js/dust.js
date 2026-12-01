/*
 * The threat plates' change of colour: the mask breaks into dust, the dust falls to the floor and rises again as the
 * new mask, and the pointer (or a finger) can knock it about on the way.
 *
 *   window.SentinelDust.play(card, severity)
 *
 * What is drawn is the mask's own picture: the live 3D canvas is read once into particles of a few pixels each, so at
 * the first frame the dust is the mask, and at the last frame it is the new one (read after the model took its new
 * colour). No physics library, and no frame runs unless a plate is playing: one canvas, one typed-array buffer, one
 * requestAnimationFrame loop that ends with the effect. Reduced motion, a mask not on screen and a mask without 3D just
 * change colour (the 3D mask crossfades; the pictures behind it already do).
 *
 * The physics (make, step) is plain functions on typed arrays and is run by tests/dust.test.js without a browser.
 */
(() => {
  'use strict';

  const FLOOR = 0.95;      // the floor, as a share of the plate's height
  const HEAP = 0.07;       // how high the pile stands at its middle, as a share of the height
  const SPRING = 70;       // the pull of the new mask on a rising particle, and the drag that stops it overshooting
  const DRAG = 15;
  const LIFT = 1.0;        // seconds of simulated time before the first particle rises
  const RISE_SPREAD = 0.3; // the pile lifts bottom first over this long
  const CHANGE = 0.65;     // the heap takes the new colour from the floor up: it starts here, spreads over CHANGE_SPREAD,
  const CHANGE_SPREAD = 0.25;   // and each grain takes CHANGE_LEN to turn (so it is new before it is lifted)
  const CHANGE_LEN = 0.3;

  /** a, b: { n, x, y, c } sampled column by column, so the i-th of one is near the i-th of the other. */
  function make(a, b, W, H, rand = Math.random) {
    const n = a.n;
    let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
    for (let i = 0; i < n; i++) { x0 = Math.min(x0, a.x[i]); x1 = Math.max(x1, a.x[i]); y0 = Math.min(y0, a.y[i]); y1 = Math.max(y1, a.y[i]); }
    const bw = Math.max(1, x1 - x0);
    const bh = Math.max(1, y1 - y0);
    const s = {
      n, W, H, T: 0, floor: H * FLOOR, done: false,
      x: Float32Array.from(a.x), y: Float32Array.from(a.y), vx: new Float32Array(n), vy: new Float32Array(n),
      hx: new Float32Array(n), hy: new Float32Array(n), yl: new Float32Array(n), rel: new Float32Array(n), up: new Float32Array(n),
      col: Uint32Array.from(a.c), c0: Uint32Array.from(a.c), c1: new Uint32Array(n), cs: new Float32Array(n), g: new Uint8Array(n)
    };
    let hy0 = Infinity; let hy1 = -Infinity;
    for (let i = 0; i < b.n; i++) { hy0 = Math.min(hy0, b.y[i]); hy1 = Math.max(hy1, b.y[i]); }
    const hh = Math.max(1, hy1 - hy0);
    for (let i = 0; i < n; i++) {
      const j = Math.min(b.n - 1, Math.floor((i * b.n) / n));
      s.hx[i] = b.x[j]; s.hy[i] = b.y[j]; s.c1[i] = b.c[j];
      // A front sweeps the mask from its top left corner: each particle lets go as it reaches it.
      s.rel[i] = ((a.y[i] - y0) / bh * 0.7 + (a.x[i] - x0) / bw * 0.3) * 0.35 + rand() * 0.08;
      s.vx[i] = (rand() - 0.5) * 70;
      s.vy[i] = -rand() * 60;
      const m = (a.x[i] - (x0 + x1) / 2) / (bw * 0.9);
      const h = Math.max(0, 1 - m * m) * rand();
      s.yl[i] = s.floor - H * HEAP * h;
      // The lowest grains turn first.
      s.cs[i] = CHANGE + h * CHANGE_SPREAD + rand() * 0.05;
      // The pile lifts from the bottom of the new mask upward.
      s.up[i] = LIFT + (1 - (b.y[j] - hy0) / hh) * RISE_SPREAD + rand() * 0.1;
    }
    return s;
  }

  // A colour (packed, opaque) a share u of the way from a to b.
function mix(a, b, u) {
  const ch = (sh) => Math.round(((a >>> sh) & 255) * (1 - u) + ((b >>> sh) & 255) * u);
  return ((255 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
}

/** One step of dt seconds. ptr: { on, x, y, vx, vy } in plate pixels. Sets s.done when every particle is home. */
  function step(s, dt, ptr) {
    const { n, x, y, vx, vy, hx, hy, yl, rel, up, col, c0, c1, cs, g: grain } = s;
    const g = s.H * 5.5;
    const R = s.W * 0.13;
    const R2 = R * R;
    s.T += dt;
    let away = 0;
    for (let i = 0; i < n; i++) {
      if (s.T < rel[i]) { away++; continue; }
      let ax = 0;
      let ay = 0;
      const rising = s.T >= up[i];
      grain[i] = 1;
      const turned = (s.T - cs[i]) / CHANGE_LEN;
      col[i] = turned >= 1 ? c1[i] : turned > 0 ? mix(c0[i], c1[i], turned) : c0[i];
      if (rising) {
        ax = SPRING * (hx[i] - x[i]) - DRAG * vx[i];
        ay = SPRING * (hy[i] - y[i]) - DRAG * vy[i];
      } else ay = g;
      if (ptr && ptr.on) {
        const dx = x[i] - ptr.x;
        const dy = y[i] - ptr.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < R2) {
          // Away from the pointer and a little up (so a pile can be lifted), carrying some of the pointer's own speed.
          const d = Math.sqrt(d2) || 0.001;
          const f = (1 - d / R) ** 2;
          vx[i] += (dx / d * 2600 * f + ptr.vx * 14 * f) * dt;
          vy[i] += ((dy / d - 0.35) * 2600 * f + ptr.vy * 14 * f) * dt;
        }
      }
      vx[i] += ax * dt;
      vy[i] += ay * dt;
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
      if (!rising && y[i] >= yl[i]) {
        // On the floor: a small bounce, then it lies there.
        y[i] = yl[i];
        vy[i] = vy[i] > 90 ? -vy[i] * 0.22 : 0;
        vx[i] *= 1 - Math.min(1, 6 * dt);
      }
      if (x[i] < 0) { x[i] = 0; vx[i] = 0; } else if (x[i] > s.W) { x[i] = s.W; vx[i] = 0; }
      if (rising) {
        if (Math.abs(hx[i] - x[i]) + Math.abs(hy[i] - y[i]) < 0.6 && Math.abs(vx[i]) + Math.abs(vy[i]) < 8) { x[i] = hx[i]; y[i] = hy[i]; vx[i] = vy[i] = 0; grain[i] = 0; } else away++;
      } else away++;
    }
    s.done = away === 0;
    return s.done;
  }

  if (typeof window === 'undefined') { module.exports = { make, step, LIFT, RISE_SPREAD, CHANGE_SPREAD, CHANGE }; return; }

  /* ------------------------------------------------------------------------------ in the page */

  const reduced = () => document.documentElement.dataset.motion === 'off';
  const busy = new WeakSet();
  let live = null;   // the dust that is falling now, for the site's checks (state)

  // The mask's picture as particles: one per `stride` pixels where it is solid, column by column, in its own colours
  // (a little lighter or darker each, a few bright, so the dust glitters rather than lies flat).
  function sample(art, W, H, stride) {
    const live = art.querySelector('.mask3d__canvas');
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    const ar = art.getBoundingClientRect();
    const r = live.getBoundingClientRect();
    const k = W / Math.max(1, ar.width);
    cx.drawImage(live, (r.left - ar.left) * k, (r.top - ar.top) * k, r.width * k, r.height * k);
    const px = cx.getImageData(0, 0, W, H).data;
    const out = { n: 0, x: [], y: [], c: [] };
    for (let X = 0; X < W; X += stride) {
      for (let Y = 0; Y < H; Y += stride) {
        const o = (Y * W + X) * 4;
        if (px[o + 3] < 110) continue;
        const v = Math.random() < 0.04 ? 1.35 : 0.88 + Math.random() * 0.24;
        out.x.push(X); out.y.push(Y);
        out.c.push(((255 << 24) | (Math.min(255, px[o + 2] * v) << 16) | (Math.min(255, px[o + 1] * v) << 8) | Math.min(255, px[o] * v)) >>> 0);
      }
    }
    out.n = out.x.length;
    return out;
  }

  const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function play(card, sev) {
    const art = card.querySelector('.plate__art');
    const m3 = window.SentinelMask3D && art && window.SentinelMask3D.get(art);
    if (!m3) return;
    const here = window.SentinelMask3D.state(art).masks[0];
    if (reduced() || !here || !here.onScreen || !art.querySelector('.mask3d__canvas')) { m3.blend(sev, 500); return; }
    if (busy.has(card)) { card.dataset.queued = sev; return; }
    busy.add(card);

    const W = art.offsetWidth;
    const H = art.offsetHeight;
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    const stride = W > 480 ? 3 : 2;
    const sz = Math.ceil(stride * dpr);
    const was = sample(art, W, H, stride);
    const cv = document.createElement('canvas');
    cv.className = 'dust';
    cv.setAttribute('aria-hidden', 'true');
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(cv.width, cv.height);
    const buf = new Uint32Array(img.data.buffer);
    // A piece still in the mask, or home again in the new one, is a solid block (so the mask is whole); a loose grain is
    // one device pixel with a soft, round halo of half-strength pixels round it (never over a pixel already lit).
    const cw = cv.width;
    const draw = (x, y, c, n, grain) => {
      buf.fill(0);
      for (let i = 0; i < n; i++) {
        const X = (x[i] * dpr) | 0;
        const Y = (y[i] * dpr) | 0;
        if (grain && grain[i]) {
          if (X < 1 || Y < 1 || X >= cw - 1 || Y >= cv.height - 1) continue;
          const o = Y * cw + X;
          const soft = ((c[i] & 0x00ffffff) | 0x70000000) >>> 0;
          if (!buf[o - 1]) buf[o - 1] = soft;
          if (!buf[o + 1]) buf[o + 1] = soft;
          if (!buf[o - cw]) buf[o - cw] = soft;
          if (!buf[o + cw]) buf[o + cw] = soft;
          buf[o] = c[i];
          continue;
        }
        if (X < 0 || Y < 0 || X + sz > cw || Y + sz > cv.height) continue;
        for (let r = 0; r < sz; r++) buf.fill(c[i], (Y + r) * cw + X, (Y + r) * cw + X + sz);
      }
      ctx.putImageData(img, 0, 0);
    };
    // The first frame of the dust is the mask itself, laid over the live mask, which fades away under it.
    draw(was.x, was.y, was.c, was.n);
    art.appendChild(cv);
    card.classList.add('is-dust');

    const ptr = { on: false, x: 0, y: 0, vx: 0, vy: 0, at: 0 };
    const move = (e) => {
      const r = art.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * W;
      const y = ((e.clientY - r.top) / r.height) * H;
      const t = performance.now();
      const dt = Math.max(8, t - ptr.at) / 1000;
      // Smoothed, so one coarse event does not throw the pile.
      if (ptr.on) { ptr.vx = ptr.vx * 0.6 + ((x - ptr.x) / dt) * 0.4; ptr.vy = ptr.vy * 0.6 + ((y - ptr.y) / dt) * 0.4; } else { ptr.vx = 0; ptr.vy = 0; }
      ptr.x = x; ptr.y = y; ptr.at = t; ptr.on = true;
    };
    const off = () => { ptr.on = false; };
    const hear = [['pointermove', move], ['pointerdown', move], ['pointerleave', off], ['pointerup', off], ['pointercancel', off]];
    for (const [ev, fn] of hear) art.addEventListener(ev, fn);

    // The model takes its new colour (the dust hides it) and is read once it has been drawn.
    m3.tint(sev);
    await frames();
    const now = sample(art, W, H, stride);
    if (now.n > 20 && was.n > 20) {
      const s = make(was, now, W, H);
      live = { s, pushed: 0, frames: 0, ms: 0, max: 0 };
      await new Promise((resolve) => {
        let last = 0;
        const tick = (t) => {
          const dt = last ? Math.min(1 / 30, (t - last) / 1000) : 1 / 60;
          last = t;
          // A pointer that has stopped moving stops pushing: dust is knocked, not held away.
          if (ptr.on && performance.now() - ptr.at > 120) ptr.on = false;
          const t0 = performance.now();
          if (ptr.on) live.pushed++;
          step(s, dt, ptr);
          draw(s.x, s.y, s.col, s.n, s.g);
          const took = performance.now() - t0;
          live.frames++; live.ms += took; live.max = Math.max(live.max, took);
          if (s.done || s.T > 6) resolve(); else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }

    live = null;
    // The live mask comes back (new colour) as the dust fades out over it.
    for (const [ev, fn] of hear) art.removeEventListener(ev, fn);
    card.classList.replace('is-dust', 'is-dust-out');
    cv.style.opacity = '0';
    await wait(320);
    cv.remove();
    card.classList.remove('is-dust-out');
    busy.delete(card);
    // A choice made while the dust was busy: it plays now.
    const q = card.dataset.queued;
    delete card.dataset.queued;
    if (q && q !== sev) play(card, q);
  }
  // For scripts/verify-web/63-dust.js: how far the dust has got, how many frames the pointer pushed it, and what a frame cost.
  window.SentinelDust = { play, state: () => (live ? { T: live.s.T, lift: LIFT, n: live.s.n, pushed: live.pushed, frames: live.frames, avgMs: live.ms / Math.max(1, live.frames), maxMs: live.max } : null) };
})();
