'use strict';
// The end-to-end run that makes the main process stand still (live-e2e.yml, mode hold).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { check } = require('../scripts/hold-check.js');
const root = path.join(__dirname, '..');

const scroll = (arm, gap) => {
  const lines = [`# hold firefox ${arm} 1`];
  let t = 1000;
  while (t < 2000) { lines.push(`W 1 ${t} -120`); t += 62; }
  for (; t < 4000; t += gap) lines.push(`W 1 ${t} -120`);
  for (; t < 5000; t += 62) lines.push(`W 1 ${t} -120`);
  return [...lines, '# held 2000 4000'].join('\n');
};

test('turns of the wheel that wait for the main process fail it; the old hook must show that they can', () => {
  assert.deepEqual(check(`${scroll('asis', 62)}\n${scroll('hook', 361)}`).map((r) => [r.arm, r.in, r.ok]), [['asis', 62, true], ['hook', 361, true]]);
  assert.deepEqual(check(`${scroll('asis', 361)}\n${scroll('hook', 62)}`).map((r) => r.ok), [false, false]);
  assert.equal(check('# hold firefox asis 1\nW 1 5 -120\nW 1 70 -120')[0].ok, false, 'no standstill, no proof');
});

test('the test switch is put in on the runner alone: no source of the app and no release build has it', () => {
  for (const f of fs.readdirSync(path.join(root, 'desktop', 'src'))) {
    if (f.endsWith('.js')) assert.doesNotMatch(fs.readFileSync(path.join(root, 'desktop', 'src', f), 'utf8'), /holdMain|hold-main|TEST BUILD/, f);
  }
  for (const f of fs.readdirSync(path.join(root, '.github', 'workflows'))) {
    const text = fs.readFileSync(path.join(root, '.github', 'workflows', f), 'utf8');
    if (f === 'live-e2e.yml') assert.match(text, /if: \$\{\{ github\.event\.inputs\.mode == 'hold' \}\}\r?\n\s+run: node scripts\/hold-main\.js/);
    else assert.doesNotMatch(text, /hold-main/, f);
  }
});
