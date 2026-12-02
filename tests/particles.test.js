'use strict';
// The masks' particles (scripts/mask3d/particles.js): what is worked out once on the CPU. A mask is sampled from its
// surface (each grain with its normal and texture place), and a change of colour gives every grain its moments to fall,
// turn and rise. (The grains' motion runs on the graphics card; scripts/verify-web/64-points-push.js proves it.)
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { sample, bounds, schedule, LIFT, CHANGE, SWITCH_LEN } = require(path.join(__dirname, '..', 'scripts', 'mask3d', 'particles.js'));

// A tiny seeded random, so a failure is the same failure every time.
const seeded = () => { let x = 42; return () => ((x = (x * 16807) % 2147483647) / 2147483647); };
// A box 2 wide, 3 tall and 1 deep, with its face normals and a texture place per corner (24 vertices, 12 triangles).
const box = () => {
  const pos = []; const nrm = []; const uv = []; const index = [];
  const faces = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
  for (const n of faces) {
    const a = n.findIndex((v) => v !== 0);
    const u = (a + 1) % 3; const v = (a + 2) % 3;
    const half = [1, 1.5, 0.5];
    const base = pos.length / 3;
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 0, 0];
      p[a] = n[a] * half[a]; p[u] = su * half[u]; p[v] = sv * half[v];
      pos.push(...p); nrm.push(...n); uv.push((su + 1) / 2, (sv + 1) / 2);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), uv: Float32Array.from(uv), index: Uint16Array.from(index) };
};
const mean = (a) => a.reduce((t, v) => t + v, 0) / a.length;

test('the samples lie on the surface, evenly by area, the first m are an even m, and each has a texture place', () => {
  const b = box();
  const { p, q, uv, area } = sample(b.pos, b.nrm, b.uv, b.index, 12000, seeded());
  const n = p.length / 3;
  assert.ok(Math.abs(area - 22) < 1e-6, `the box's area is 22 (${area})`);
  let onSurface = 0; let top = 0; let front = 0; let unit = 0; let inside = 0;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
    if (Math.abs(Math.abs(x) - 1) < 1e-4 || Math.abs(Math.abs(y) - 1.5) < 1e-4 || Math.abs(Math.abs(z) - 0.5) < 1e-4) onSurface++;
    if (y > 1.4999) top++;
    if (z > 0.4999) front++;
    if (Math.abs(Math.hypot(q[i * 3], q[i * 3 + 1], q[i * 3 + 2]) - 1) < 1e-5) unit++;
    if (uv[i * 2] >= 0 && uv[i * 2] <= 1 && uv[i * 2 + 1] >= 0 && uv[i * 2 + 1] <= 1) inside++;
  }
  assert.strictEqual(onSurface, n);
  assert.strictEqual(unit, n, 'every normal is a unit vector');
  assert.strictEqual(inside, n, 'every texture place is on the texture');
  assert.ok(Math.abs(top / n - 2 / 22) < 0.02 && Math.abs(front / n - 6 / 22) < 0.02, `top ${top}, front ${front}`);
  let frontOfFirstTenth = 0;
  for (let i = 0; i < n / 10; i++) if (p[i * 3 + 2] > 0.4999) frontOfFirstTenth++;
  assert.ok(Math.abs(frontOfFirstTenth / (n / 10) - 6 / 22) < 0.04, 'the first tenth is as even as the whole');
});

test('the bounds are the box', () => {
  const b = box();
  const { p } = sample(b.pos, b.nrm, b.uv, b.index, 6000, seeded());
  const k = bounds(p);
  assert.ok(Math.abs(k.H - 3) < 0.01 && Math.abs(k.W - 2) < 0.01, `H ${k.H}, W ${k.W}`);
  assert.ok(k.floor < k.y0, 'the floor lies under the lowest point');
});

test('a change of colour: the top falls first, the pile lies on the floor highest in the middle, the lowest turn first, each starts to turn before it rises, and all of it is over in time', () => {
  const b = box();
  const { p } = sample(b.pos, b.nrm, b.uv, b.index, 8000, seeded());
  const k = bounds(p);
  const s = schedule(p, k, seeded());
  const n = p.length / 3;
  const top = []; const low = [];
  const mid = []; const side = [];
  let turnsFirst = 0; let inTime = 0;
  for (let i = 0; i < n; i++) {
    (p[i * 3 + 1] > 1 ? top : p[i * 3 + 1] < -1 ? low : []).push(s[i * 4]);
    (Math.abs(p[i * 3]) < 0.3 ? mid : Math.abs(p[i * 3]) > 0.8 ? side : []).push(s[i * 4 + 1]);
    if (s[i * 4 + 2] < s[i * 4 + 3]) turnsFirst++;
    if (s[i * 4 + 3] < SWITCH_LEN - 1 && s[i * 4 ] < LIFT) inTime++;
    assert.ok(s[i * 4 + 1] >= k.floor - 1e-6 && s[i * 4 + 1] < k.floor + k.H * 0.1, 'it lies on the floor');
  }
  assert.ok(mean(top) < mean(low), 'the top lets go first');
  assert.ok(mean(mid) > mean(side), 'the pile is highest in the middle');
  assert.strictEqual(turnsFirst, n, 'every grain starts to turn on the floor, before it rises');
  assert.strictEqual(inTime, n, 'every grain falls before the lift and rises with time to come home');
  assert.ok(Math.min(...Array.from({ length: n }, (_, i) => s[i * 4 + 2])) >= CHANGE, 'nothing turns before the heap has landed');
});
