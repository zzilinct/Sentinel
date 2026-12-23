'use strict';
/*
 * The masks made of particles (mask3d.src.js, the plates): the physics, as plain functions on typed arrays, so
 * tests/particles.test.js runs it without a browser. Positions are in the model's own space, y up.
 *
 *   sample(pos, nrm, index, n)   n points spread over a triangle mesh's surface, evenly by area, in random order (so the
 *                                first m of them are an even m, which is how the count is turned down on a slow PC)
 *   make(p, q)                   the particles, at home, nothing moving
 *   hit(s, o, d, vel, dt)        a pointer's ray (origin o, unit direction d) knocks away what it passes, with a bright front
 *   release(s)                   a change of colour: everything falls to the floor, turns there and rises as the new mask
 *   step(s, dt)                  one step of dt seconds; false once nothing is moving (then nothing needs to run at all)
 *
 * A particle at home costs nothing: only the ones that were hit (or all of them, during a change of colour) are in the
 * active list, and a settled one leaves it. s.dirty says the buffers changed since the last step.
 */

const SPRING = 100;         // a rising particle's pull to its home, and the drag that stops it overshooting
const DRAG = 17;
const LIFT = 1.0;           // seconds into a change of colour when the first particle rises
const RISE_SPREAD = 0.3;    // the pile lifts bottom first over this long
const CHANGE = 0.65;        // the heap takes the new colour from the floor up: from here, over CHANGE_SPREAD,
const CHANGE_SPREAD = 0.25;
const CHANGE_LEN = 0.3;     // and each grain takes this long to turn (so it is new before it is lifted)
const HEAP = 0.07;          // how high the pile stands at its middle, as a share of the model's height
const FLOOR_BELOW = 0.03;   // the floor lies this far under the model's lowest point, as a share of its height
const PUSH = 24;            // the pointer's push, in model heights per second squared, and how much of its own speed it hands on
const CARRY = 18;
const HOME_K = 9;           // a knocked particle's pull home, softer while it is bright (heat), and its drag
const HOME_C = 4.5;
const SOFT_K = 14;          // as it cools it is held more firmly and dragged more, so it arrives softly and in good time
const SOFT_C = 4.5;
const BEND = 0.6;           // the way home is an arc: a pull sideways round its home, as a share of the pull toward it
const RISE_EASE = 0.4;      // seconds over which a rising grain is taken up: it leaves the floor slowly
const RISE_BEND = 0.4;
const HEAT_LIFE = 1.1;      // seconds for the bright front to go out

function sample(pos, nrm, index, n, rand = Math.random) {
  const tris = index.length / 3;
  const cum = new Float64Array(tris);
  let total = 0;
  for (let t = 0; t < tris; t++) {
    const a = index[t * 3] * 3;
    const b = index[t * 3 + 1] * 3;
    const c = index[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a]; const uy = pos[b + 1] - pos[a + 1]; const uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a]; const vy = pos[c + 1] - pos[a + 1]; const vz = pos[c + 2] - pos[a + 2];
    total += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    cum[t] = total;
  }
  const p = new Float32Array(n * 3);
  const q = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = rand() * total;
    let lo = 0;
    let hi = tris - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
    const a = index[lo * 3] * 3;
    const b = index[lo * 3 + 1] * 3;
    const c = index[lo * 3 + 2] * 3;
    let u = rand();
    let v = rand();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w = 1 - u - v;
    for (let k = 0; k < 3; k++) {
      p[i * 3 + k] = pos[a + k] * w + pos[b + k] * u + pos[c + k] * v;
      q[i * 3 + k] = nrm[a + k] * w + nrm[b + k] * u + nrm[c + k] * v;
    }
    const l = Math.hypot(q[i * 3], q[i * 3 + 1], q[i * 3 + 2]) || 1;
    q[i * 3] /= l; q[i * 3 + 1] /= l; q[i * 3 + 2] /= l;
  }
  return { p, q, area: total };
}

function make(p, q, rand = Math.random) {
  const n = p.length / 3;
  let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity; let z0 = Infinity; let z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, p[i * 3]); x1 = Math.max(x1, p[i * 3]);
    y0 = Math.min(y0, p[i * 3 + 1]); y1 = Math.max(y1, p[i * 3 + 1]);
    z0 = Math.min(z0, p[i * 3 + 2]); z1 = Math.max(z1, p[i * 3 + 2]);
  }
  const H = Math.max(1e-6, y1 - y0);
  const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  return {
    n, m: n, p, q, rand, H, W: Math.max(1e-6, x1 - x0), x0, y0, y1, c, r: Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2,
    floor: y0 - H * FLOOR_BELOW, g: H * 5.5, R: H * 0.11,
    T: 0, sw: false, ended: false, dirty: false, hits: 0,
    off: new Float32Array(n * 3), vel: new Float32Array(n * 3), heat: new Float32Array(n), tone: new Float32Array(n),
    st: new Uint8Array(n), rel: new Float32Array(n), cs: new Float32Array(n), up: new Float32Array(n), yl: new Float32Array(n),
    act: new Int32Array(n), na: 0, on: new Uint8Array(n)
  };
}

const wake = (s, i) => { if (!s.on[i]) { s.on[i] = 1; s.act[s.na++] = i; } };

/** The pointer's ray in model space: o the origin, d the unit direction, vel its own velocity (model units a second). Returns how many it knocked. */
function hit(s, o, d, vel, dt, R = s.R) {
  const { p, q, off, vel: v, heat } = s;
  if (!s.sw) {
    // A ray that misses the whole mask's sphere touches nothing.
    const wx = s.c[0] - o[0]; const wy = s.c[1] - o[1]; const wz = s.c[2] - o[2];
    const t = wx * d[0] + wy * d[1] + wz * d[2];
    if (wx * wx + wy * wy + wz * wz - t * t > (s.r + R) * (s.r + R)) return 0;
  }
  const R2 = R * R;
  const A = PUSH * s.H;
  let moved = 0;
  for (let i = 0; i < s.m; i++) {
    const i3 = i * 3;
    // What faces away from the pointer is behind the mask: it cannot be reached (a fallen grain can, from any side).
    // (A grain back home after a change of colour is part of the mask again.)
    if (!(s.st[i] === 1 && s.T < s.up[i]) && q[i3] * d[0] + q[i3 + 1] * d[1] + q[i3 + 2] * d[2] > 0.2) continue;
    const x = p[i3] + off[i3] - o[0];
    const y = p[i3 + 1] + off[i3 + 1] - o[1];
    const z = p[i3 + 2] + off[i3 + 2] - o[2];
    const t = x * d[0] + y * d[1] + z * d[2];
    const px = x - d[0] * t; const py = y - d[1] * t; const pz = z - d[2] * t;
    const r2 = px * px + py * py + pz * pz;
    if (r2 >= R2) continue;
    const r = Math.sqrt(r2) || 1e-6;
    const f = (1 - r / R) ** 2;
    const k = f * dt;
    // Away from the ray, a little with it (into the mask) and a little up, and some of the pointer's own speed.
    v[i3] += (px / r * A + d[0] * A * 0.35 + vel[0] * CARRY) * k;
    v[i3 + 1] += (py / r * A + d[1] * A * 0.35 + A * 0.3 + vel[1] * CARRY) * k;
    v[i3 + 2] += (pz / r * A + d[2] * A * 0.35 + vel[2] * CARRY) * k;
    heat[i] = Math.max(heat[i], Math.min(1, f * 4));
    // Mid change of colour, a grain that is rising or already home leaves the change and flies as any knocked grain does
    // (st 3). Held by the rise's stiff spring it only shuffled aside, an empty space round the pointer with no spray (1.22.3).
    if (s.sw && (s.st[i] === 2 || (s.st[i] === 1 && s.T >= s.up[i]))) s.st[i] = 3;
    wake(s, i);
    moved++;
  }
  if (moved) s.hits++;
  return moved;
}

/** A change of colour: every particle takes part, in a sweep from the top left corner. */
function release(s) {
  const { rand } = s;
  for (let i = 0; i < s.m; i++) {
    const m = (s.p[i * 3] - (s.x0 + s.W / 2)) / (s.W * 0.9);
    const h = Math.max(0, 1 - m * m) * rand();
    s.rel[i] = ((s.y1 - s.p[i * 3 + 1]) / s.H * 0.7 + (s.p[i * 3] - s.x0) / s.W * 0.3) * 0.35 + rand() * 0.08;
    s.yl[i] = s.floor + s.H * HEAP * h;
    s.cs[i] = CHANGE + h * CHANGE_SPREAD + rand() * 0.05;
    s.up[i] = LIFT + (s.p[i * 3 + 1] - s.y0) / s.H * RISE_SPREAD + rand() * 0.1;
    s.st[i] = 0;
    s.tone[i] = 0;
    s.act[i] = i;
    s.on[i] = 1;
  }
  s.na = s.m;
  s.T = 0;
  s.sw = true;
  s.ended = false;
}

function step(s, dt) {
  const { p, off, vel, heat, tone, st, rel, cs, up, yl, act, on, H } = s;
  const sw = s.sw;
  if (sw) s.T += dt;
  const T = s.T;
  const was = s.na;
  let w = 0;
  for (let a = 0; a < s.na; a++) {
    const i = act[a];
    const i3 = i * 3;
    if (i >= s.m) { off[i3] = off[i3 + 1] = off[i3 + 2] = vel[i3] = vel[i3 + 1] = vel[i3 + 2] = heat[i] = 0; on[i] = 0; continue; }
    let rising = false;
    // A grain knocked out of a change of colour (st 3): it moves as a knocked grain, below.
    const free = !sw || st[i] === 3;
    if (sw) {
      if (T < rel[i]) { act[w++] = i; continue; }
      if (!st[i]) {
        st[i] = 1;
        vel[i3] += (s.rand() - 0.5) * 0.14 * H;
        vel[i3 + 1] += s.rand() * 0.12 * H;
        vel[i3 + 2] += (s.rand() - 0.5) * 0.14 * H;
      }
      rising = !free && T >= up[i];
      const u = (T - cs[i]) / CHANGE_LEN;
      tone[i] = u >= 1 ? 1 : u > 0 ? u * u * (3 - 2 * u) : 0;
      // Loose grains glint while they fall and the bright front goes out as they rise.
      if (!rising && !free) heat[i] = Math.max(heat[i], 0.6);
    }
    let ax; let ay; let az; let c;
    let bend = 0;
    if (rising) {
      // Taken up slowly, quick in the middle, slowed by the drag as it arrives; each half of the mask bows out to its side.
      const u = Math.min(1, (T - up[i]) / RISE_EASE);
      const k = SPRING * u * u * (3 - 2 * u);
      ax = -k * off[i3]; ay = -k * off[i3 + 1]; az = -k * off[i3 + 2]; c = DRAG;
      bend = k * RISE_BEND * (p[i3] < s.c[0] ? -1 : 1);
    } else if (!free) { ax = 0; ay = -s.g; az = 0; c = 0; }
    else {
      // A knocked grain: weakly held while it is bright, so it drifts and falls a little, then comes home. The spray itself
      // flies as it is struck; only the way home bends, more the cooler it is, on round the way it is already going.
      const h = heat[i];
      const k = HOME_K * (1 - 0.85 * h) + SOFT_K * (1 - h) * (1 - h);
      ax = -k * off[i3]; ay = -k * off[i3 + 1] - s.g * 0.5 * h; az = -k * off[i3 + 2]; c = HOME_C + SOFT_C * (1 - h);
      bend = k * BEND * (1 - h) * (off[i3] * vel[i3 + 1] < off[i3 + 1] * vel[i3] ? -1 : 1);
    }
    if (bend) {
      // Its own amount for each grain (the golden ratio's even spread), so they fan out rather than follow one track.
      bend *= 0.5 + 0.5 * ((i * 0.618034) % 1);
      ax -= bend * off[i3 + 1]; ay += bend * off[i3];
    }
    vel[i3] += (ax - c * vel[i3]) * dt; vel[i3 + 1] += (ay - c * vel[i3 + 1]) * dt; vel[i3 + 2] += (az - c * vel[i3 + 2]) * dt;
    off[i3] += vel[i3] * dt; off[i3 + 1] += vel[i3 + 1] * dt; off[i3 + 2] += vel[i3 + 2] * dt;
    if (heat[i] > 0 && (free || rising)) heat[i] = Math.max(0, heat[i] - dt / HEAT_LIFE);
    if (!free && !rising) {
      // On the floor: a small bounce, then it lies there.
      if (p[i3 + 1] + off[i3 + 1] <= yl[i]) {
        off[i3 + 1] = yl[i] - p[i3 + 1];
        vel[i3 + 1] = vel[i3 + 1] < -0.18 * H ? -vel[i3 + 1] * 0.22 : 0;
        const damp = 1 - Math.min(1, 6 * dt);
        vel[i3] *= damp; vel[i3 + 2] *= damp;
      }
    } else if (p[i3 + 1] + off[i3 + 1] < s.floor) { off[i3 + 1] = s.floor - p[i3 + 1]; vel[i3 + 1] = 0; }
    if ((free || rising) && heat[i] === 0
      && Math.abs(off[i3]) + Math.abs(off[i3 + 1]) + Math.abs(off[i3 + 2]) < 0.0012 * H
      && Math.abs(vel[i3]) + Math.abs(vel[i3 + 1]) + Math.abs(vel[i3 + 2]) < 0.016 * H) {
      off[i3] = off[i3 + 1] = off[i3 + 2] = vel[i3] = vel[i3 + 1] = vel[i3 + 2] = 0;
      // (During a change of colour a settled grain stays "done" (2), so a pointer touching it cannot send it round again.)
      on[i] = 0; st[i] = sw ? 2 : 0;
      continue;
    }
    act[w++] = i;
  }
  s.na = w;
  s.dirty = was > 0;
  if (sw && w === 0) { s.sw = false; s.ended = true; tone.fill(0); }
  return w > 0;
}

module.exports = { sample, make, hit, release, step, LIFT, CHANGE, CHANGE_SPREAD, RISE_SPREAD };
