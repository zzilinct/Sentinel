'use strict';
// The overlay's window is made before the first browser comes to the front (desktop/src/overlay.js soon), and only then.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

function overlay() {
  const made = [], did = [];
  class Window {
    constructor(o) {
      made.push(o);
      this.webContents = { on() {}, once() {}, setWindowOpenHandler() {}, send() {} };
      for (const k of ['setIgnoreMouseEvents', 'setMenu', 'on', 'loadFile', 'setBounds']) this[k] = () => {};
      for (const k of ['show', 'showInactive', 'focus', 'moveTop', 'setFocusable', 'setAlwaysOnTop', 'setSkipTaskbar']) this[k] = (v) => { did.push(`${k} ${v === undefined ? '' : v}`.trim()); };
      this.isDestroyed = () => false; this.isVisible = () => false; this.getBounds = () => ({ x: 0, y: 0, width: 10, height: 10 });
    }
  }
  const electron = { BrowserWindow: Window, ipcMain: { on() {} }, screen: { screenToDipRect: (w, r) => r, getDisplayMatching: () => ({ bounds: { width: 5000, height: 5000 } }) } };
  const file = require.resolve('../desktop/src/overlay.js'), load = Module._load;
  delete require.cache[file];
  Module._load = (req, ...rest) => (req === 'electron' ? electron : load(req, ...rest));
  try { return { o: require(file), made, did }; } finally { Module._load = load; delete require.cache[file]; }
}

test('live scanning starts: its window is made ten seconds later, hidden, and the first browser finds it there', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { o, made, did } = overlay();
  o.soon(true); t.mock.timers.tick(9000); o.soon(true);   // the state is told often: the wait does not begin again
  assert.equal(made.length, 0, 'not in the middle of the start');
  t.mock.timers.tick(1000);
  assert.equal(made.length, 1);
  assert.deepEqual([made[0].show, made[0].focusable, made[0].skipTaskbar, made[0].type], [false, false, true, 'toolbar']);
  assert.deepEqual(did, ['setSkipTaskbar true'], 'never shown, raised or given the focus');
  o.setWindow({ x: 0, y: 0, w: 800, h: 600, browser: 'firefox', private: false });
  assert.equal(made.length, 1, 'nothing is made while the marks wait');
  assert.deepEqual(did, ['setSkipTaskbar true', 'showInactive']);
  o.soon(true); t.mock.timers.tick(20000);
  assert.equal(made.length, 1);
});

test('live scanning off, or switched off before it: no window', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { o, made } = overlay();
  o.soon(false); t.mock.timers.tick(60000);
  o.soon(true); t.mock.timers.tick(5000); o.soon(false); t.mock.timers.tick(60000);
  assert.equal(made.length, 0);
  assert.match(fs.readFileSync(path.join(__dirname, '../desktop/src/main.js'), 'utf8'), /onChange: \(s\) => \{ overlay\.soon\(s\.active && store\.get\('liveScanning', false\)\);/);
});
