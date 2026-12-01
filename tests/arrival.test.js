'use strict';
// Arrival protection reaches what is unpacked and where the browser really saves (desktop/src/arrival.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('../desktop/scripts/sync-shared.js');   // desktop/shared is not in git: arrival reads checkup.js, which needs it
const arrival = require('../desktop/src/arrival');

const { nestedAccepted, savedBy, usable, reset, settle } = arrival._test;
settle(300);   // a folder is looked at 0.3 s after it went quiet here, not 3 s

test('inside a subfolder only programs are passed on, not deep, not hidden, and not thousands a minute', () => {
  reset();
  assert.equal(nestedAccepted('tools\\setup.exe'), true);
  assert.equal(nestedAccepted('tools/bin/run.bat'), true);
  for (const n of ["run.bat", "run.cmd", "run.ps1", "run.vbs", "run.js", "run.jse", "run.wsf", "run.hta", "setup.msi", "x.scr", "link.lnk", "lib.dll", "x.reg"]) assert.equal(nestedAccepted("tools/" + n), true, n);
  assert.equal(nestedAccepted('tools\\readme.txt'), false);
  assert.equal(nestedAccepted('.cache\\x.exe'), false);
  assert.equal(nestedAccepted('proj\\node_modules\\x\\y.exe'), false);
  assert.equal(nestedAccepted('a\\b\\c\\d\\e\\f.exe'), false, 'four folders deep at most');
  assert.equal(nestedAccepted('a\\b\\c\\d\\f.exe'), true);
  reset();
  for (let i = 0; i < 60; i++) assert.equal(nestedAccepted(`big\\p${i}.exe`), true);
  assert.equal(nestedAccepted('big\\p60.exe'), false, 'the minute is used up');
  assert.equal(nestedAccepted('big\\p3.exe'), true, 'a file still being written is the same file');
  assert.equal(nestedAccepted('big\\p61.exe', Date.now() + 61 * 1000), true, 'and the next minute starts again');
  reset();
  for (let i = 0; i < 20; i++) assert.equal(nestedAccepted(`proj\\l${i}.dll`), true);
  assert.equal(nestedAccepted('proj\\l20.dll'), false, 'libraries and scripts have a smaller allowance');
  assert.equal(nestedAccepted('proj\\setup.exe'), true, 'and cannot use up the programs\' allowance');
});

test('the save folder is read from the browser\'s own settings, and only a custom one', () => {
  assert.equal(savedBy('chromium', '', JSON.stringify({ download: { default_directory: 'D:\\Saves' } })), 'D:\\Saves');
  assert.equal(savedBy('chromium', '', '{ not json'), null);
  const prefs = (list) => `user_pref("browser.download.dir", "E:\\\\Got");\nuser_pref("browser.download.folderList", ${list});`;
  assert.equal(savedBy('gecko', '', prefs(2)), 'E:\\Got');
  assert.equal(savedBy('gecko', '', prefs(1)), null, 'folderList 1 is the Downloads folder, whatever dir says');
  assert.equal(usable('C:\\', []), false);
  assert.equal(usable(os.homedir(), []), false);
  assert.equal(usable('C:\\Users\\x\\Documents', []), false);
  assert.equal(usable('C:\\Users\\x\\OneDrive - Work\\Saves', []), false);
  assert.equal(usable('D:\\Saves', ['d:\\saves\\']), false, 'Downloads and Desktop are watched already');
  assert.equal(usable('D:\\Saves', []), true);
});

test('saveFolders finds a configured Chromium folder and leaves Downloads out', async () => {
  // Beside the tests, not in Temp: a folder in Temp is one saveFolders rightly refuses.
  const root = fs.mkdtempSync(path.join(__dirname, '..', 'arrival-test-'));
  try {
    const saves = path.join(root, 'SavedHere');
    const def = path.join(root, 'Downloads');
    fs.mkdirSync(saves); fs.mkdirSync(def);
    const profile = path.join(root, 'local', 'Google', 'Chrome', 'User Data', 'Default');
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, 'Preferences'), JSON.stringify({ download: { default_directory: saves } }));
    const edge = path.join(root, 'local', 'Microsoft', 'Edge', 'User Data', 'Default');
    fs.mkdirSync(edge, { recursive: true });
    fs.writeFileSync(path.join(edge, 'Preferences'), JSON.stringify({ download: { default_directory: def } }));
    const got = await arrival.saveFolders({ exclude: [def], local: path.join(root, 'local'), roaming: path.join(root, 'roaming') });
    assert.deepEqual(got.map((d) => d.toLowerCase()), [saves.toLowerCase()]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('one watch serves both modules: a program unpacked into a subfolder is heard, a text file there is not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-arr-'));
  const heard = [[], []];
  const stop = [arrival.watch(dir, true, (f) => heard[0].push(path.relative(dir, f))), arrival.watch(dir, true, (f) => heard[1].push(path.relative(dir, f)))];
  try {
    reset();
    await new Promise((r) => setTimeout(r, 1000));   // the worker is starting: it watches a moment after the call
    fs.mkdirSync(path.join(dir, 'unpacked'));
    fs.writeFileSync(path.join(dir, 'unpacked', 'notes.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'unpacked', 'tool.exe'), 'x');
    fs.writeFileSync(path.join(dir, 'top.txt'), 'x');
    const until = Date.now() + 5000;
    while (Date.now() < until && !(heard[0].includes(path.join('unpacked', 'tool.exe')) && heard[0].includes('top.txt') && heard[1].length)) await new Promise((r) => setTimeout(r, 50));
    for (const h of heard) {
      assert.ok(h.includes(path.join('unpacked', 'tool.exe')), `the unpacked program was heard: ${h}`);
      assert.ok(h.includes('top.txt'), 'a top-level file is passed on as before');
      assert.ok(!h.includes(path.join('unpacked', 'notes.txt')), 'a text file inside a subfolder is not');
    }
  } finally {
    stop.forEach((s) => s());
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the watching is done in a worker, not on the main thread, and a folder that is not there says so by its error callback', async () => {
  // Every change Windows reports in a watched folder wakes the thread that listens: on the main thread a burst of 3000
  // small files cost it 1.3 to 1.5 s of processor time (desktop-e2e arrival-big-tree-quiet). With fs.watch unusable
  // here, only a worker can still hear.
  const realWatch = fs.watch;
  fs.watch = () => { throw new Error('the main thread must not watch folders'); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-arr-'));
  const heard = [];
  let missing = null;
  const stop = [arrival.watch(dir, true, (f) => heard.push(path.relative(dir, f))), arrival.watch(path.join(dir, 'not-there'), true, () => {}, () => { missing = true; })];
  try {
    reset();
    await new Promise((r) => setTimeout(r, 1000));   // the worker is starting: it watches a moment after the call
    fs.mkdirSync(path.join(dir, 'unpacked'));
    fs.writeFileSync(path.join(dir, 'unpacked', 'tool.exe'), 'x');
    const until = Date.now() + 8000;
    while (Date.now() < until && !(missing && heard.includes(path.join('unpacked', 'tool.exe')))) await new Promise((r) => setTimeout(r, 50));
    assert.ok(heard.includes(path.join('unpacked', 'tool.exe')), `heard from the worker: ${heard}`);
    assert.equal(missing, true, 'a folder that is not there is reported, not thrown');
  } finally {
    stop.forEach((s) => s());
    fs.watch = realWatch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('thousands of small files in a subfolder reach nobody, and the program among them is found', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-arr-'));
  const heard = [];
  const stop = arrival.watch(dir, true, (f) => heard.push(path.relative(dir, f)));
  try {
    reset();
    await new Promise((r) => setTimeout(r, 1000));
    for (let d = 0; d < 5; d++) {
      fs.mkdirSync(path.join(dir, 'tree', `d${d}`), { recursive: true });
      for (let f = 0; f < 100; f++) fs.writeFileSync(path.join(dir, 'tree', `d${d}`, `f${f}.txt`), 'x');
    }
    fs.writeFileSync(path.join(dir, 'tree', 'd3', 'setup.exe'), 'x');
    const until = Date.now() + 8000;
    while (Date.now() < until && !heard.includes(path.join('tree', 'd3', 'setup.exe'))) await new Promise((r) => setTimeout(r, 50));
    assert.ok(heard.includes(path.join('tree', 'd3', 'setup.exe')), `the program in the tree was found: ${heard.slice(0, 5)}`);
    assert.ok(!heard.some((h) => h.endsWith('.txt')), 'no text file was passed on');
    assert.ok(heard.length < 20, `the main thread heard ${heard.length} things, not one per file`);
  } finally {
    stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
