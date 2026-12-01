'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Field } = require('../web/assets/js/reveal.js');

const extent = (f, axis) => {
  let lo = Infinity, hi = -Infinity;
  for (let j = 0; j < f.h; j++) for (let i = 0; i < f.w; i++) if (f.v[j * f.w + i] > 0.4) { const c = axis === 'x' ? i : j; lo = Math.min(lo, c); hi = Math.max(hi, c); }
  return hi - lo;
};

test('1.22.1 reveal: a stamp puts liquid where the pointer is and nowhere else', () => {
  const f = new Field(112, 138, 0.9);
  f.stamp(0.5, 0.3, 0.07, 0, 0, 1);
  assert.ok(f.v[Math.floor(0.3 * 138) * 112 + 56] > 0.5, 'liquid at the pointer');
  assert.equal(f.v[(138 - 2) * 112 + 2], 0, 'none in the far corner');
});

test('1.22.1 reveal: a fast pointer smears the liquid along its way', () => {
  const f = new Field(112, 138, 0.9);
  f.stamp(0.5, 0.5, 0.07, 0.06, 0, 1);
  assert.ok(extent(f, 'x') > extent(f, 'y') * 1.15, 'longer along the way than across it');
});

test('1.22.1 reveal: a drag leaves an unbroken trail between two points', () => {
  const f = new Field(112, 138, 0.9);
  f.drag(0.2, 0.5, 0.8, 0.5, 0.06, 1);
  const row = Math.floor(0.5 * 138);
  for (let i = Math.floor(0.26 * 112); i < Math.floor(0.78 * 112); i++) assert.ok(f.v[row * 112 + i] > 0.3, `gap at ${i}`);
});

test('1.22.1 reveal: the liquid drains by itself, so the loop can stop', () => {
  const f = new Field(112, 138, 0.9);
  f.drag(0.2, 0.2, 0.8, 0.6, 0.07, 1);
  assert.ok(f.mass() > 50);
  const half = f.drain(0.9);
  assert.ok(half < f.w * f.h && half > 0, 'still some after one time constant');
  for (let t = 0; t < 12; t++) f.drain(0.5);
  assert.equal(f.mass(), 0, 'nothing left after six seconds');
});

test('1.22.1 reveal: no timer, and a loop that stops when nothing moves', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web/assets/js/reveal.js'), 'utf8');
  assert.doesNotMatch(src, /setInterval|setTimeout/);
  assert.match(src, /if \(!settled\(\)\) raf = requestAnimationFrame\(tick\)/);
  assert.match(src, /function running\(\) \{ return seen && !document\.hidden && !reduced && loaded; \}/);
});
