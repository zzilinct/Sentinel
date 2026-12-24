'use strict';
// The masks are dark inside (scripts/mask3d/lining.js): in every opening of every model there is a dark sheet, buried in the
// wall around it, and the still pictures shown before the 3D masks have the same dark in the same openings.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { walls, openings, all, NONE, STEP } = require('../scripts/mask3d/lining.js');
const drawn = require('../scripts/mask3d/lining.json');

test('the sheets drawn are the ones the models give', () => {
  assert.deepEqual(drawn, all(), 'run node scripts/mask3d/lining.js, then node scripts/mask3d/build.js');
});

for (const [name, eyesAndMouth] of [['scam', 4], ['virus', 4], ['malware', 3]]) {
  test(`${name}: every opening is covered, and no edge of a sheet shows`, () => {
    const w = walls(name);
    const holes = openings(w);
    assert.equal(holes.length, eyesAndMouth);
    const { p, i } = drawn[name];
    // The corners that lie over the wall are inside it: under its front and before its back, with room to spare.
    for (let k = 0; k < p.length; k += 3) {
      const at = Math.round((p[k + 1] / 1000 - w.y0) / STEP) * w.W + Math.round((p[k] / 1000 - w.x0) / STEP);
      if (w.f[at] === NONE) continue;
      const z = p[k + 2] / 1000;
      assert.ok(z < w.f[at] - 0.02 && z > w.b[at] + 0.02, `corner ${k / 3}: ${z} in ${w.b[at].toFixed(3)} to ${w.f[at].toFixed(3)}`);
    }
    // Every point of every opening is under a triangle.
    const under = (x, y) => {
      for (let t = 0; t < i.length; t += 6) {
        const [a, , c] = [i[t], i[t + 1], i[t + 2]].map((n) => [p[3 * n] / 1000, p[3 * n + 1] / 1000]);
        if (x >= a[0] - 1e-3 && x <= c[0] + 1e-3 && y >= a[1] - 1e-3 && y <= c[1] + 1e-3) return true;
      }
      return false;
    };
    for (const hole of holes) for (const k of hole) assert.ok(under(w.x0 + (k % w.W) * STEP, w.y0 + Math.floor(k / w.W) * STEP));
  });
}

test('the built masks carry the sheets', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'web', 'assets', 'js', 'mask3d.js'), 'utf8');
  for (const n of Object.keys(drawn)) assert.ok(js.includes(drawn[n].p.slice(0, 30).join(',')), `${n}: run node scripts/mask3d/build.js`);
});
