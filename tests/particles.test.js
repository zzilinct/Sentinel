'use strict';
// The masks' particles (scripts/mask3d/particles.js): the physics, without a browser. A mask is sampled from its surface,
// sits still at home (and costs nothing there), is knocked about by a pointer's ray and comes home, and falls to the
// floor, turns and rises on a change of colour.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { sample, make, hit, release, step, LIFT, CHANGE } = require(path.join(__dirname, '..', 'scripts', 'mask3d', 'particles.js'));

// A tiny seeded random, so a failure is the same failure every time.
const seeded = () => { let x = 42; return () => ((x = (x * 16807) % 2147483647) / 2147483647); };
// A box 2 wide, 3 tall and 1 deep, with its face normals (24 vertices, 12 triangles).
const box = () => {
  const pos = []; const nrm = []; const index = [];
  const faces = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
  for (const n of faces) {
    const a = n.findIndex((v) => v !== 0);
    const u = (a + 1) % 3; const v = (a + 2) % 3;
    const half = [1, 1.5, 0.5];
    const base = pos.length / 3;
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 0, 0];
      p[a] = n[a] * half[a]; p[u] = su * half[u]; p[v] = sv * half[v];
      pos.push(...p); nrm.push(...n);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), index: Uint16Array.from(index) };
};
const mask = (n = 6000) => {
  const b = box();
  const r = seeded();
  const { p, q, area } = sample(b.pos, b.nrm, b.index, n, r);
  return { s: make(p, q, seeded()), area };
};
const FRONT = [[0, 0, 5], [0, 0, -1]];   // a ray from in front of the box, looking at it
const mean = (a) => a.reduce((t, v) => t + v, 0) / a.length;
const settle = (s, max = 600) => { for (let i = 0; i < max && step(s, 1 / 60); i++); };

test('the samples lie on the surface, evenly by area, and the first m of them are an even m', () => {
  const { s, area } = mask(12000);
  assert.ok(Math.abs(area - 22) < 1e-6, `the box's area is 22 (${area})`);
  let onSurface = 0; let top = 0; let front = 0;
  for (let i = 0; i < s.n; i++) {
    const [x, y, z] = [s.p[i * 3], s.p[i * 3 + 1], s.p[i * 3 + 2]];
    if (Math.abs(Math.abs(x) - 1) < 1e-4 || Math.abs(Math.abs(y) - 1.5) < 1e-4 || Math.abs(Math.abs(z) - 0.5) < 1e-4) onSurface++;
    if (y > 1.4999) top++;
    if (z > 0.4999) front++;
  }
  assert.strictEqual(onSurface, s.n);
  // the top is 2 of 22 square units, the front 6: a share each, to a few percent
  assert.ok(Math.abs(top / s.n - 2 / 22) < 0.02 && Math.abs(front / s.n - 6 / 22) < 0.02, `top ${top}, front ${front}`);
  let frontOfFirstTenth = 0;
  for (let i = 0; i < s.n / 10; i++) if (s.p[i * 3 + 2] > 0.4999) frontOfFirstTenth++;
  assert.ok(Math.abs(frontOfFirstTenth / (s.n / 10) - 6 / 22) < 0.04, 'the first tenth is as even as the whole');
});

test('at rest nothing is active and nothing runs', () => {
  const { s } = mask();
  assert.strictEqual(s.na, 0);
  assert.strictEqual(step(s, 1 / 60), false);
  assert.ok(s.off.every((v) => v === 0) && s.heat.every((v) => v === 0));
});

test('a pointer knocks away what faces it, with a bright front, and leaves what is behind alone', () => {
  const { s } = mask();
  // (a pointer moving at half a height a second: a still one barely warms the grains)
  for (let i = 0; i < 12; i++) { hit(s, FRONT[0], FRONT[1], [1.5, 0, 0], 1 / 60); step(s, 1 / 60); }
  let front = 0; let behind = 0; let bright = 0; let moved = 0;
  for (let i = 0; i < s.n; i++) {
    const d = Math.abs(s.off[i * 3]) + Math.abs(s.off[i * 3 + 1]) + Math.abs(s.off[i * 3 + 2]);
    if (d > 0.05) { moved++; if (s.q[i * 3 + 2] > 0.5) front++; if (s.q[i * 3 + 2] < -0.5) behind++; }
    if (s.heat[i] > 0.3) bright++;
  }
  assert.ok(moved > 20 && front === moved && behind === 0, `${moved} knocked, ${front} of them on the front, ${behind} behind`);
  assert.ok(bright > 10, `${bright} are bright`);
  assert.ok(s.na > 0 && s.na < s.n * 0.2, 'only the knocked ones are active');
});

test('a ray that misses the mask touches nothing', () => {
  const { s } = mask();
  assert.strictEqual(hit(s, [8, 0, 5], [0, 0, -1], [0, 0, 0], 1 / 60), 0);
  assert.strictEqual(s.na, 0);
});

test('a knocked grain drifts, then comes home exactly, and the mask is at rest again', () => {
  const { s } = mask();
  for (let i = 0; i < 20; i++) { hit(s, FRONT[0], FRONT[1], [3, 0, 0], 1 / 60); step(s, 1 / 60); }
  assert.ok(s.na > 0);
  settle(s);
  assert.strictEqual(s.na, 0, 'every one settled');
  assert.ok(s.off.every((v) => v === 0) && s.heat.every((v) => v === 0), 'each is exactly where it started');
});

// A pointer crossing the front of the box from left to right in `secs` seconds, at 60 frames a second; then the grains
// run on. Returns the most grains away at once and how far the 200 farthest got, on average (in heights).
const pass = (secs) => {
  const { s } = mask(12000);
  const frames = Math.max(2, Math.round(secs * 60));
  const speed = 3 / secs;
  let most = 0; let far = 0;
  for (let f = 0; f < frames + 120; f++) {
    if (f < frames) hit(s, [-1.5 + (3 * f) / frames, 0, 5], FRONT[1], [speed, 0, 0], 1 / 60);
    step(s, 1 / 60);
    const d = Array.from({ length: s.n }, (_, i) => Math.hypot(s.off[i * 3], s.off[i * 3 + 1], s.off[i * 3 + 2]) / s.H);
    most = Math.max(most, d.filter((v) => v > 0.03).length);
    far = Math.max(far, mean(d.sort((a, b) => b - a).slice(0, 200)));
  }
  return { most, far, s };
};

test('a fast swipe throws more grains, and farther, than a slow pass over the same path', () => {
  const slow = pass(2);
  const fast = pass(0.15);
  assert.ok(slow.most > 40, `a slow pass moves some (${slow.most})`);
  assert.ok(fast.most > slow.most && fast.far > slow.far * 1.3, `fast ${fast.most} away, ${fast.far.toFixed(2)} H; slow ${slow.most}, ${slow.far.toFixed(2)} H`);
  assert.ok(fast.far < 2, `but nothing is thrown out of sight (${fast.far.toFixed(2)} H)`);
  settle(fast.s);
  assert.strictEqual(fast.s.na, 0, 'and all of it comes home');
});

test('a knocked grain swings a little past home before it settles (a spring, not a lerp)', () => {
  const { s } = mask(12000);
  for (let i = 0; i < 6; i++) { hit(s, FRONT[0], FRONT[1], [0, 0, 0], 1 / 60); step(s, 1 / 60); }
  // Follow the grain that went farthest: its offset changes sign along some axis on the way back.
  let best = 0; let bi = 0;
  for (let i = 0; i < s.n; i++) { const d = Math.hypot(s.off[i * 3], s.off[i * 3 + 1], s.off[i * 3 + 2]); if (d > best) { best = d; bi = i; } }
  const start = [0, 1, 2].map((k) => s.off[bi * 3 + k]);
  const ax = [0, 1, 2].reduce((a, k) => (Math.abs(start[k]) > Math.abs(start[a]) ? k : a), 0);
  let crossed = false;
  for (let f = 0; f < 600 && s.on[bi]; f++) { step(s, 1 / 60); if (Math.sign(s.off[bi * 3 + ax]) === -Math.sign(start[ax]) && Math.abs(s.off[bi * 3 + ax]) > 0.002 * s.H) crossed = true; }
  assert.ok(crossed, 'it crossed home and came back');
  settle(s);
  assert.strictEqual(s.na, 0);
});

test('a change of colour: it falls to the floor, turns there from the floor up, rises, and ends exactly home', () => {
  const { s } = mask();
  release(s);
  const y0 = mean(Array.from({ length: s.n }, (_, i) => s.p[i * 3 + 1]));
  while (s.T < LIFT - 0.05) step(s, 1 / 60);
  const y = Array.from({ length: s.n }, (_, i) => s.p[i * 3 + 1] + s.off[i * 3 + 1]);
  assert.ok(mean(y) < y0 - 1, `it lies near the floor (mean y ${mean(y).toFixed(2)} from ${y0.toFixed(2)})`);
  assert.ok(Math.min(...y) >= s.floor - 1e-4, 'nothing goes through the floor');
  const turned = s.tone.filter((v) => v > 0.5).length;
  assert.ok(turned > s.n * 0.5, `most of it has turned by the time the first is lifted (${turned} of ${s.n})`);
  let T = s.T;
  const early = make(s.p, s.q, seeded());
  release(early);
  while (early.T < CHANGE + 0.05) step(early, 1 / 60);
  const low = []; const high = [];
  for (let i = 0; i < early.n; i++) (early.yl[i] < early.floor + early.H * 0.02 ? low : high).push(early.tone[i] > 0);
  assert.ok(low.filter(Boolean).length / low.length > high.filter(Boolean).length / high.length, 'the lowest grains turn first');
  while (s.sw && T < 10) { step(s, 1 / 60); T += 1 / 60; }
  assert.ok(s.ended && !s.sw && T < 4, `it comes to rest by itself (${T.toFixed(2)} s)`);
  assert.ok(s.off.every((v) => v === 0) && s.tone.every((v) => v === 0), 'home, and the colour is the new one (tone resets)');
});

test('a pointer can knock a fallen heap about mid change, and nothing goes round twice', () => {
  const { s } = mask(4000);
  release(s);
  while (s.T < 0.8) step(s, 1 / 60);
  let moved = 0;
  for (let i = 0; i < 20; i++) moved += hit(s, [0, -1.5, 5], FRONT[1], [0, 0, 0], 1 / 60);
  assert.ok(moved > 0, 'the heap is on the floor, and the pointer reaches it');
  let T = 0;
  while (s.sw && T < 10) { step(s, 1 / 60); T += 1 / 60; }
  assert.ok(s.ended && T < 5, 'it still finishes');
  assert.ok(s.off.every((v) => v === 0), 'and every grain is home');
});
