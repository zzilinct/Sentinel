'use strict';
// The release's workflows: every browser check runs, in parts of about the same length, and the eight workflows a release
// starts at once do not ask for more jobs than the account runs (20).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const { shards, TWICE } = require('../scripts/verify-web/_shards');
const TIMES = require('../scripts/verify-web/times.json');
const workflow = (name) => fs.readFileSync(path.join(root, '.github', 'workflows', `${name}.yml`), 'utf8').replace(/\r\n/g, '\n');
const names = fs.readdirSync(path.join(root, 'scripts', 'verify-web')).filter((f) => /^\d+-[\w-]+\.js$/.test(f)).map((f) => f.replace(/^\d+-|\.js$/g, ''));

/** The jobs of a workflow, by name, each with its text. */
const jobs = (name) => Object.fromEntries(workflow(name).split(/\njobs:\n/)[1].split(/\n(?=  [\w-]+:\n)/)
  .map((text) => [(/^ {2}([\w-]+):\n/.exec(text) || [])[1], text]).filter(([n]) => n));
/** How many machines a job asks for: the last list of its matrix is the one of a full run. */
const machines = (text) => { const m = /\n {6}matrix:\n {8}\w+: .*'(\[[^']*\])'\) \}\}/.exec(text); return m ? JSON.parse(m[1]).length : 1; };

const PARTS = machines(jobs('verify-web').browser);

test('every browser check is in exactly one part, and the one that ran twice still does', () => {
  const ran = shards(names, PARTS).flatMap((s) => s.names);
  assert.deepEqual(ran.sort(), [...names, ...TWICE].sort());
  assert.match(jobs('verify-web').browser, new RegExp(`--shard "\\$env:PART/${PARTS}"`));
  const added = shards([...names, 'a-new-check'], PARTS).flatMap((s) => s.names);
  assert.ok(added.includes('a-new-check'), 'a check without a time still runs');
});

test('no part takes more than 30 minutes by the measured times, and they are even', () => {
  const minutes = shards(names, PARTS).map((s) => s.seconds / 60);
  assert.ok(Math.max(...minutes) <= 30, minutes.map((m) => m.toFixed(1)).join(', '));
  assert.ok(Math.max(...minutes) - Math.min(...minutes) <= 3, minutes.map((m) => m.toFixed(1)).join(', '));
  assert.deepEqual(Object.keys(TIMES).filter((n) => !names.includes(n)), [], 'times of checks that are gone');
});

// Jobs that do not run on a release: asked for by name only, or another task of the same workflow.
const NOT_THEN = { 'desktop-e2e': ['quit-build', 'quit-loop'], evaluate: ['freeze', 'large', 'msi'], 'fp-sample': ['sample'] };
const RELEASE = ['verify-web', 'test', 'desktop-e2e', 'live-e2e', 'checkup-e2e', 'update-e2e', 'evaluate', 'fp-sample'];

test('a release starts at most 20 jobs at once', () => {
  const starting = RELEASE.map((w) => Object.entries(jobs(w)).filter(([n, t]) => !(NOT_THEN[w] || []).includes(n) && !/\n {4}needs:/.test(t)).reduce((sum, [, t]) => sum + machines(t), 0));
  assert.ok(starting.reduce((a, b) => a + b) <= 20, RELEASE.map((w, i) => `${w} ${starting[i]}`).join(', '));
});

test('a job that only waits for its turn runs whatever the one before it said', () => {
  for (const w of ['test', 'desktop-e2e']) for (const [n, t] of Object.entries(jobs(w))) {
    if (!/\n {4}needs:/.test(t) || (NOT_THEN[w] || []).includes(n)) continue;
    assert.match(t, /\n {4}if: \$\{\{ !cancelled\(\)/, `${w}: ${n}`);
  }
});
