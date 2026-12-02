'use strict';
/*
 * The masks made of particles (mask3d.src.js, the plates): what is worked out once, on the CPU, as plain functions on
 * typed arrays, so tests/particles.test.js runs it without a browser. The grains' motion itself (a pointer's burst, the
 * spray, the return home, the fall to the floor on a change of colour) runs on the graphics card, in mask3d.src.js's
 * particle shaders. Positions are in the model's own space, y up.
 *
 *   sample(pos, nrm, uv, index, n)   n points spread over a triangle mesh's surface, evenly by area, in random order (so
 *                                    the first m of them are an even m), each with its normal and texture place
 *   bounds(p)                        the points' box: height H, width W, lowest y0, highest y1, middle c, radius r
 *   schedule(p, b)                   for a change of colour, each grain's moment to fall, where it lies on the floor,
 *                                    when it turns to the new colour and when it rises: four numbers a grain
 */

const LIFT = 1.0;           // seconds into a change of colour when the first particle rises
const RISE_SPREAD = 0.3;    // the pile lifts bottom first over this long
const CHANGE = 0.65;        // the heap takes the new colour from the floor up: from here, over CHANGE_SPREAD,
const CHANGE_SPREAD = 0.25;
const CHANGE_LEN = 0.3;     // and each grain takes this long to turn (so it is new before it is lifted)
const HEAP = 0.07;          // how high the pile stands at its middle, as a share of the model's height
const FLOOR_BELOW = 0.03;   // the floor lies this far under the model's lowest point, as a share of its height
const SWITCH_LEN = 2.6;     // by then every grain is home again

function sample(pos, nrm, uv, index, n, rand = Math.random) {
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
  const st = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const r = rand() * total;
    let lo = 0;
    let hi = tris - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
    const A = index[lo * 3]; const B = index[lo * 3 + 1]; const C = index[lo * 3 + 2];
    let u = rand();
    let v = rand();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w = 1 - u - v;
    for (let k = 0; k < 3; k++) {
      p[i * 3 + k] = pos[A * 3 + k] * w + pos[B * 3 + k] * u + pos[C * 3 + k] * v;
      q[i * 3 + k] = nrm[A * 3 + k] * w + nrm[B * 3 + k] * u + nrm[C * 3 + k] * v;
    }
    if (uv) for (let k = 0; k < 2; k++) st[i * 2 + k] = uv[A * 2 + k] * w + uv[B * 2 + k] * u + uv[C * 2 + k] * v;
    const l = Math.hypot(q[i * 3], q[i * 3 + 1], q[i * 3 + 2]) || 1;
    q[i * 3] /= l; q[i * 3 + 1] /= l; q[i * 3 + 2] /= l;
  }
  return { p, q, uv: st, area: total };
}

function bounds(p) {
  const n = p.length / 3;
  let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity; let z0 = Infinity; let z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, p[i * 3]); x1 = Math.max(x1, p[i * 3]);
    y0 = Math.min(y0, p[i * 3 + 1]); y1 = Math.max(y1, p[i * 3 + 1]);
    z0 = Math.min(z0, p[i * 3 + 2]); z1 = Math.max(z1, p[i * 3 + 2]);
  }
  const H = Math.max(1e-6, y1 - y0);
  return { H, W: Math.max(1e-6, x1 - x0), x0, y0, y1, c: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], r: Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2, floor: y0 - H * FLOOR_BELOW };
}

/** For each grain: [when it starts to fall, the height it lies at on the floor, when it turns colour, when it rises]. */
function schedule(p, b, rand = Math.random) {
  const n = p.length / 3;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const m = (p[i * 3] - (b.x0 + b.W / 2)) / (b.W * 0.9);
    const h = Math.max(0, 1 - m * m) * rand();
    // A sweep from the top left corner; the pile highest in the middle; the lowest turn first; the bottom lifts first.
    out[i * 4] = ((b.y1 - p[i * 3 + 1]) / b.H * 0.7 + (p[i * 3] - b.x0) / b.W * 0.3) * 0.35 + rand() * 0.08;
    out[i * 4 + 1] = b.floor + b.H * HEAP * h;
    out[i * 4 + 2] = CHANGE + h * CHANGE_SPREAD + rand() * 0.05;
    out[i * 4 + 3] = LIFT + (p[i * 3 + 1] - b.y0) / b.H * RISE_SPREAD + rand() * 0.1;
  }
  return out;
}

module.exports = { sample, bounds, schedule, LIFT, CHANGE, CHANGE_SPREAD, CHANGE_LEN, RISE_SPREAD, SWITCH_LEN };
