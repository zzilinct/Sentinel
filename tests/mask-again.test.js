'use strict';
// The live masks ask for their model and studio again when a request fails or never answers (scripts/mask3d/again.js),
// so one dropped request cannot leave a mask on its still picture for good.

const test = require('node:test');
const assert = require('node:assert/strict');
const { again, TRIES } = require('../scripts/mask3d/again.js');

const never = () => new Promise(() => {});

test('a failed request is asked again and the answer used', async () => {
  let n = 0;
  const v = await again(() => (++n === 1 ? Promise.reject(new Error('dropped')) : Promise.resolve('model')), 1000, 1);
  assert.equal(v, 'model');
  assert.equal(n, 2);
});

test('a request that never answers is asked again alongside it', async () => {
  let n = 0;
  const v = await again(() => (++n === 1 ? never() : Promise.resolve('model')), 5, 1);
  assert.equal(v, 'model');
  assert.equal(n, 2);
});

test('after every try fails it gives up, so the still picture stays', async () => {
  let n = 0;
  await assert.rejects(again(() => { n++; return Promise.reject(new Error('gone')); }, 1000, 1), /gone/);
  assert.equal(n, TRIES);
});

test('an answer on the first try asks once', async () => {
  let n = 0;
  assert.equal(await again(() => { n++; return Promise.resolve(1); }, 5, 1), 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(n, 1);
});
