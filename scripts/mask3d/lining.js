'use strict';
/**
 * The dark inside of the masks: writes scripts/mask3d/lining.json, which mask3d.src.js draws and build.js bundles.
 *
 *   node scripts/mask3d/lining.js      (again only if a model in web/assets/models changes; the models are only read)
 *
 * The masks are open shells: through the eyes and the mouth one saw the page, which on the light theme is paper. For each
 * opening this makes one small dark sheet, half way through the thickness of the wall around it and following its curve.
 * Its edge is buried in the wall, so it shows in the opening and nowhere else, from the front, the side and the back.
 * It is worked out here and not in the browser, which gets a few hundred triangles and no work to do.
 * tests/mask-lining.test.js checks that the file is this script's, that every opening is covered, and that no edge shows.
 */
const fs = require('fs');
const path = require('path');

const MODELS = path.join(__dirname, '..', '..', 'web', 'assets', 'models');
const FILE = path.join(__dirname, 'lining.json');
const STEP = 0.01;    // the grid the model is read on, in its own units (a mask is 2 high)
const CELL = 4;       // a cell of the sheet, in steps
const NONE = -9;

/** The model's front and back walls seen from straight ahead: f and b, the nearest and farthest depth over each grid point. */
function walls(name) {
  const buf = fs.readFileSync(path.join(MODELS, `${name}.glb`));
  const len = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + len));
  const bin = buf.subarray(20 + len + 8);
  const node = json.nodes.find((n) => n.mesh === 0);
  const prim = json.meshes[0].primitives[0];
  const at = (id) => { const a = json.accessors[id]; const v = json.bufferViews[a.bufferView]; return { a, from: (v.byteOffset || 0) + (a.byteOffset || 0), stride: v.byteStride }; };
  const pos = at(prim.attributes.POSITION);
  const P = [];
  for (let i = 0; i < pos.a.count; i++) P.push([0, 1, 2].map((k) => Math.max(-1, bin.readInt16LE(pos.from + i * (pos.stride || 6) + 2 * k) / 32767) * node.scale[k] + node.translation[k]));
  const idx = at(prim.indices);
  const big = idx.a.componentType === 5125;
  const I = Array.from({ length: idx.a.count }, (_, i) => (big ? bin.readUInt32LE(idx.from + 4 * i) : bin.readUInt16LE(idx.from + 2 * i)));

  const x0 = Math.min(...P.map((p) => p[0])) - 5 * STEP;
  const y0 = Math.min(...P.map((p) => p[1])) - 5 * STEP;
  const W = Math.ceil((Math.max(...P.map((p) => p[0])) - x0) / STEP) + 5;
  const H = Math.ceil((Math.max(...P.map((p) => p[1])) - y0) / STEP) + 5;
  const f = new Float32Array(W * H).fill(NONE);
  const b = new Float32Array(W * H).fill(-NONE);
  for (let t = 0; t < I.length; t += 3) {
    const [p, q, r] = [P[I[t]], P[I[t + 1]], P[I[t + 2]]];
    const area = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1]);
    if (Math.abs(area) < 1e-12) continue;
    const lo = (k, o) => Math.floor((Math.min(p[k], q[k], r[k]) - o) / STEP);
    const hi = (k, o) => Math.ceil((Math.max(p[k], q[k], r[k]) - o) / STEP);
    for (let j = lo(1, y0); j <= hi(1, y0); j++) for (let i = lo(0, x0); i <= hi(0, x0); i++) {
      const x = x0 + i * STEP - p[0];
      const y = y0 + j * STEP - p[1];
      const u = (x * (r[1] - p[1]) - (r[0] - p[0]) * y) / area;
      const v = ((q[0] - p[0]) * y - x * (q[1] - p[1])) / area;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const z = p[2] + u * (q[2] - p[2]) + v * (r[2] - p[2]);
      const k = j * W + i;
      if (z > f[k]) f[k] = z;
      if (z < b[k]) b[k] = z;
    }
  }
  return { f, b, W, H, x0, y0 };
}

/** The openings: every gap the mask closes in on all sides, as lists of grid points. */
function openings({ f, W, H }) {
  const seen = new Uint8Array(W * H);
  const out = [];
  for (let s = 0; s < W * H; s++) {
    if (seen[s] || f[s] !== NONE) continue;
    const hole = [s];
    seen[s] = 1;
    let outside = false;
    for (let n = 0; n < hole.length; n++) {
      const i = hole[n] % W;
      const j = (hole[n] - i) / W;
      if (!i || !j || i === W - 1 || j === H - 1) { outside = true; continue; }
      for (const k of [hole[n] - 1, hole[n] + 1, hole[n] - W, hole[n] + W]) if (!seen[k] && f[k] === NONE) { seen[k] = 1; hole.push(k); }
    }
    if (!outside) out.push(hole);
  }
  return out;
}

/** One mask's sheets: p, the corners (x, y, z, in thousandths), and i, the triangles. */
function lining(name) {
  const w = walls(name);
  const { f, b, W, x0, y0 } = w;
  const p = [];
  const tri = [];
  for (const hole of openings(w)) {
    // Half way through the wall where there is wall; across the opening, as a skin stretched from edge to edge.
    const z = new Map();
    const rim = [];
    const open = new Set(hole);
    for (const k of hole) for (const n of [k - 1, k + 1, k - W, k + W]) if (!open.has(n)) { z.set(n, (f[n] + b[n]) / 2); rim.push(z.get(n)); }
    const mean = rim.reduce((a, c) => a + c, 0) / rim.length;
    for (const k of hole) z.set(k, mean);
    for (let n = 0; n < 1500; n++) for (const k of hole) z.set(k, (z.get(k - 1) + z.get(k + 1) + z.get(k - W) + z.get(k + W)) / 4);
    const depth = (k) => (open.has(k) ? z.get(k) : (f[k] + b[k]) / 2);
    // Every cell the opening touches.
    const cells = new Set(hole.map((k) => { const i = k % W; return `${Math.floor(i / CELL)},${Math.floor((k - i) / W / CELL)}`; }));
    const corner = new Map();
    const at = (ci, cj) => {
      const key = `${ci},${cj}`;
      if (!corner.has(key)) {
        corner.set(key, p.length / 3);
        const k = cj * CELL * W + ci * CELL;
        p.push(...[x0 + ci * CELL * STEP, y0 + cj * CELL * STEP, depth(k)].map((v) => Math.round(v * 1000)));
      }
      return corner.get(key);
    };
    for (const c of cells) {
      const [i, j] = c.split(',').map(Number);
      const [q, r, s, t] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      tri.push(q, r, s, q, s, t);
    }
  }
  return { p, i: tri };
}

const NAMES = ['scam', 'virus', 'malware'];
const all = () => Object.fromEntries(NAMES.map((n) => [n, lining(n)]));

if (require.main === module) {
  const made = all();
  fs.writeFileSync(FILE, `${JSON.stringify(made)}\n`);
  for (const n of NAMES) console.log(`  ${n}: ${made[n].i.length / 3} triangles`);
}

module.exports = { walls, openings, all, NONE, STEP, CELL };
