'use strict';
// The end-to-end runs' watcher (desktop/src/stallwatch.js): a main process that stands still is told with its stack.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');

test('a main process that stands still: what it was doing is written down, in our code and in a call that does not return', () => {
  const trace = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-stall-')), 'frames.txt');
  const r = spawnSync(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(root, 'desktop/src/stallwatch.js'))}).start(${JSON.stringify(trace)});
    function busyOne() { const end = Date.now() + 900; while (Date.now() < end) { } }
    function slowCall() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900); return 1; }
    function short() { const end = Date.now() + 120; while (Date.now() < end) { } }
    setTimeout(short, 1000); setTimeout(busyOne, 1500); setTimeout(slowCall, 3200);
    setTimeout(() => { require(${JSON.stringify(path.join(root, 'desktop/src/trace.js'))}).trace('a line after a rest'); setTimeout(function afterRest() { busyOne(); }, 20); }, 9500); setTimeout(() => process.exit(0), 11500);`], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const told = fs.readFileSync(`${trace}.stalls.txt`, 'utf8');
  const parts = told.split(/^(?=\S+ still for )/m).slice(1);
  assert.equal(parts.length, 3, told);
  assert.match(parts[0], /\n {4}busyOne /);
  assert.match(parts[1], /\n {4}slowCall /);
  assert.match(parts[2], /\n {4}busyOne [^\n]*\n {4}afterRest /, 'a line of the trace wakes it from its once a second');
  for (const p of parts) assert.match(p, /moving again after \d{3,4} ms/);
});

test('nobody is watched unless an end-to-end run asks for its trace', () => {
  const main = fs.readFileSync(path.join(root, 'desktop/src/main.js'), 'utf8');
  assert.match(main, /if \(process\.env\.SENTINEL_OVERLAY_TRACE\) require\('\.\/stallwatch'\)\.start\(process\.env\.SENTINEL_OVERLAY_TRACE\);/);
  assert.equal(main.match(/stallwatch/g).length, 1);
});
