'use strict';
// The end-to-end runs' trace (desktop/src/trace.js) must not hold up the process it watches.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', f), 'utf8');

test('a thousand lines of the trace: the file is opened once, nothing waits for the disk, and the order is kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-trace-'));
  const file = path.join(dir, 'frames.txt');
  process.env.SENTINEL_OVERLAY_TRACE = file;
  const was = {}; let waited = 0, opened = 0;
  for (const k of ['appendFileSync', 'writeFileSync', 'openSync', 'writeSync']) { was[k] = fs[k]; fs[k] = (...a) => { waited++; return was[k](...a); }; }
  const realOpen = fs.open; fs.open = (...a) => { if (a[0] === file) opened++; return realOpen(...a); };
  const want = Array.from({ length: 1000 }, (_, i) => `W ${i}`);
  try {
    const { trace, dump } = require('../desktop/src/trace.js');
    want.forEach(trace);
    dump({ nobody: 'asked' });
    for (let i = 0; i < 200 && !(fs.existsSync(file) && fs.statSync(file).size >= want.join('\n').length + 1); i++) await new Promise((r) => setTimeout(r, 10));
  } finally { Object.assign(fs, was, { open: realOpen }); delete process.env.SENTINEL_OVERLAY_TRACE; }
  assert.deepEqual([waited, opened], [0, 1]);
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n'), want);
});

test('the overlay and the reader write their trace through it alone', () => {
  for (const f of ['overlay.js', 'watch.js']) assert.doesNotMatch(src(f), /appendFile/, f);
});
