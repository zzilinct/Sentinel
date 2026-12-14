'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { enough, say } = require('../scripts/verify-web/live-floor');

test('half or more of the live sites answering is enough; fewer, or none to count, is not', () => {
  assert.equal(enough(16, 16), true);
  assert.equal(enough(8, 16), true);
  assert.equal(enough(7, 16), false);
  assert.equal(enough(0, 16), false);
  assert.equal(enough(0, 0), false);
  assert.match(say(7, 16), /^too few live sites answered \(7 of 16\)/);
  assert.match(say(10, 16), /10 of 16 answered/);
});
