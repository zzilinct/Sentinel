'use strict';
// The plates' dust (web/assets/js/dust.js): the physics, without a browser. The mask breaks off, falls and lies on the
// floor, rises as the new colour, comes home exactly, and a pointer can knock it about on the way.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { make, step, LIFT, CHANGE } = require(path.join(__dirname, '..', 'web', 'assets', 'js', 'dust.js'));

// A tiny seeded random, so a failure is the same failure every time.
const seeded = () => { let x = 42; return () => ((x = (x * 16807) % 2147483647) / 2147483647); };
// A block of 40 by 40 samples, column by column, as the page reads a mask.
const block = (colour) => {
  const o = { n: 0, x: [], y: [], c: [] };
  for (let X = 20; X < 60; X++) for (let Y = 10; Y < 50; Y++) { o.x.push(X); o.y.push(Y); o.c.push(colour); }
  o.n = o.x.length;
  return o;
};
const OLD = 0xff0000ff;
const NEW = 0xff00ffff;
const run = (until, ptr) => {
  const s = make(block(OLD), block(NEW), 100, 100, seeded());
  while (s.T < until && !s.done) step(s, 1 / 60, ptr);
  return s;
};
const mean = (a) => a.reduce((t, v) => t + v, 0) / a.length;

test('the mask is whole at first, then falls to the floor, and turns to the new colour there from the floor up', () => {
  const start = make(block(OLD), block(NEW), 100, 100, seeded());
  assert.ok(mean(start.y) < 40, 'before anything moves the dust is where the mask was');
  assert.ok(run(CHANGE - 0.05).col.every((c) => c === OLD), 'the old colour until the heap starts to turn');
  const s = run(LIFT - 0.05);
  assert.ok(mean(s.y) > 85, `dust lies near the floor (mean y ${mean(s.y).toFixed(1)} of 100)`);
  assert.ok(Math.max(...s.y) <= s.floor + 0.01, 'nothing goes through the floor');
  // The new colour comes while it lies there, from the floor up: before anything is lifted, much of it has turned.
  const mid = run(CHANGE + 0.2);
  const turned = mid.col.filter((c) => c !== OLD).length;
  assert.ok(turned > s.n * 0.2 && turned < s.n, `${turned} of ${s.n} grains have started to turn on the floor`);
  assert.ok(s.col.filter((c) => c !== OLD).length > s.n * 0.9, 'and nearly all have by the time the first is lifted');
  const low = []; const high = [];
  for (let i = 0; i < s.n; i++) (mid.yl[i] > s.floor - 2.5 ? low : high).push(mid.col[i] !== OLD);
  assert.ok(low.filter(Boolean).length / low.length > high.filter(Boolean).length / high.length, 'the lowest grains turn first');
});

test('it rises as the new colour and every piece ends exactly where the new mask has it', () => {
  const s = run(10);
  assert.ok(s.done, 'it comes to rest by itself');
  assert.ok(s.T < 3, `in a few seconds (${s.T.toFixed(2)} s)`);
  assert.ok(s.col.every((c) => c === NEW));
  for (let i = 0; i < s.n; i++) assert.ok(s.x[i] === s.hx[i] && s.y[i] === s.hy[i]);
});

test('a pointer pushes the dust, and it still comes home', () => {
  const still = run(LIFT + 0.2);
  // A pointer sweeping through the pile.
  const s = make(block(OLD), block(NEW), 100, 100, seeded());
  while (s.T < LIFT + 0.2) { step(s, 1 / 60, { on: s.T > 0.7, x: 20 + (s.T - 0.7) * 250, y: 92, vx: 250, vy: 0 }); }
  let moved = 0;
  for (let i = 0; i < s.n; i++) if (Math.abs(s.x[i] - still.x[i]) > 3) moved++;
  assert.ok(moved > s.n * 0.05, `the sweep moved ${moved} of ${s.n} pieces`);
  while (!s.done && s.T < 10) step(s, 1 / 60, null);
  assert.ok(s.done && s.T < 5, 'knocked dust still returns');
});
