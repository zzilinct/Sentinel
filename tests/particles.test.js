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
  for (let i = 0; i < 12; i++) { hit(s, FRONT[0], FRONT[1], [0, 0, 0], 1 / 60); step(s, 1 / 60); }
  let front = 0; let behind = 0; let bright = 0; let moved = 0;
  for (let i = 0; i < s.n; i++) {
    const d = Math.abs(s.off[i * 3]) + Math.abs(s.off[i * 3 + 1]) + Math.abs(s.off[i * 3 + 2]);
    if (d > 0.05) { moved++; if (s.q[i * 3 + 2] > 0.5) front++; if (s.q[i * 3 + 2] < -0.5) behind++; }
    if (s.heat[i] > 0.3) bright++;
  }
  assert.ok(moved > 40 && front === moved && behind === 0, `${moved} knocked, ${front} of them on the front, ${behind} behind`);
  assert.ok(bright > 20, `${bright} are bright`);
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

// The owner (1.23): grains "come back on curved paths with a soft arrival, not straight lines".
test('knocked grains come home on an arc, and arrive slowly', () => {
  const { s } = mask();
  const paths = new Map();
  for (let f = 0; f < 600; f++) {
    if (f < 24) hit(s, [-0.8 + 1.6 * f / 24, 0, 5], FRONT[1], [4, 0, 0], 1 / 60);
    const live = step(s, 1 / 60);
    for (let i = 0; i < s.n; i++) {
      const v = [s.off[i * 3], s.off[i * 3 + 1], s.off[i * 3 + 2]];
      if (paths.has(i)) paths.get(i).push(v); else if (Math.hypot(...v) > 0.5) paths.set(i, [v]);
    }
    if (!live && f > 30) break;
  }
  const bends = []; const soft = [];
  for (const path of paths.values()) {
    const far = path.map((v) => Math.hypot(...v));
    const k = far.indexOf(Math.max(...far));
    const u = path[k].map((v) => v / far[k]);
    const back = path.slice(k);
    bends.push(Math.max(...back.map((v) => { const a = v[0] * u[0] + v[1] * u[1] + v[2] * u[2]; return Math.hypot(v[0] - a * u[0], v[1] - a * u[1], v[2] - a * u[2]); })) / far[k]);
    const pace = back.slice(1).map((v, i) => Math.hypot(v[0] - back[i][0], v[1] - back[i][1], v[2] - back[i][2]));
    const near = back.findIndex((v) => Math.hypot(...v) < far[k] * 0.05);
    soft.push(pace[Math.min(near, pace.length - 1)] / Math.max(...pace));
  }
  assert.ok(paths.size > 40, `${paths.size} flew`);
  assert.ok(mean(bends) > 0.25, `the way home bows ${mean(bends).toFixed(3)} of its length from a straight line (1.22: 0.21)`);
  assert.ok(mean(soft) < 0.35, `it arrives at ${mean(soft).toFixed(2)} of its quickest`);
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

// The owner (1.22.3): after a press "it will just warp ... it makes an empty space around your cursor without physics". The
// grains that had risen were held by the rise's stiff spring, so a pointer only pushed a hole in them. A grain struck once
// it is rising or home again flies as far as one struck at rest, and the change still ends with every grain home.
test('struck as it rises or once it is home mid change, a grain flies as it does at rest, and the change still ends', () => {
  const sweep = (s) => {
    let far = 0;
    for (let f = 0; f < 90; f++) {
      if (f < 24) hit(s, [-0.8 + 1.6 * f / 24, 0, 5], FRONT[1], [4, 0, 0], 1 / 60);
      step(s, 1 / 60);
      for (let i = 0; i < s.n; i++) far = Math.max(far, Math.hypot(s.off[i * 3], s.off[i * 3 + 1], s.off[i * 3 + 2]));
    }
    return far;
  };
  const rest = mask().s;
  const atRest = sweep(rest);
  for (const at of [1.25, 1.9]) {
    const { s } = mask();
    release(s);
    while (s.T < at) step(s, 1 / 60);
    assert.ok(s.sw, `still changing at ${at} s`);
    const far = sweep(s);
    assert.ok(far > atRest * 0.8, `struck at ${at} s into the change a grain flies ${far.toFixed(2)}, at rest ${atRest.toFixed(2)}`);
    let T = 0;
    while (s.sw && T < 10) { step(s, 1 / 60); T += 1 / 60; }
    assert.ok(s.ended && T < 5, `the change still ends (${T.toFixed(2)} s later)`);
    assert.ok(s.off.every((v) => v === 0), 'and every grain is home');
  }
});

test('after a change of colour the back of the mask is out of reach again', () => {
  const { s } = mask();
  release(s);
  settle(s, 900);
  assert.ok(s.ended);
  for (let i = 0; i < 12; i++) { hit(s, FRONT[0], FRONT[1], [0, 0, 0], 1 / 60); step(s, 1 / 60); }
  let behind = 0;
  for (let i = 0; i < s.n; i++) if (s.q[i * 3 + 2] < -0.5 && Math.abs(s.off[i * 3]) + Math.abs(s.off[i * 3 + 1]) + Math.abs(s.off[i * 3 + 2]) > 0.05) behind++;
  assert.strictEqual(behind, 0, `${behind} grains on the back were knocked through the mask`);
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
