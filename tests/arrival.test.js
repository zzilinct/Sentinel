'use strict';
// Arrival protection reaches what is unpacked and where the browser really saves (desktop/src/arrival.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('../desktop/scripts/sync-shared.js');   // desktop/shared is not in git: arrival reads checkup.js, which needs it
const arrival = require('../desktop/src/arrival');

const { nestedAccepted, savedBy, usable, reset } = arrival._test;

test('inside a subfolder only programs are passed on, not deep, not hidden, and not thousands a minute', () => {
  reset();
  assert.equal(nestedAccepted('tools\\setup.exe'), true);
  assert.equal(nestedAccepted('tools/bin/run.bat'), true);
  for (const n of ["run.bat", "run.cmd", "run.ps1", "run.vbs", "run.js", "run.jse", "run.wsf", "run.hta", "setup.msi", "x.scr", "link.lnk", "link.url", "lib.dll", "x.reg"]) assert.equal(nestedAccepted("tools/" + n), true, n);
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

test('saveFolders finds a configured Chromium folder and leaves Downloads out', async (t) => {
  // The checkout itself may live inside Documents or Temp. Keep the profile on disk, but
  // give its two folders independent Windows paths outside the deliberately excluded trees.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-test-'));
  try {
    const saves = 'D:\\SentinelFixture\\SavedHere';
    const def = 'D:\\SentinelFixture\\Downloads';
    const stat = fs.promises.stat;
    t.mock.method(fs.promises, 'stat', (dir, ...args) => stat(dir === saves || dir === def ? root : dir, ...args));
    assert.equal(usable('C:\\Users\\x\\Documents\\SavedHere', []), false);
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

test('a burst of thousands of writes narrows the watch, and the program that arrived in it is still heard once it is quiet', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-arr-'));
  const heard = [];
  const old = { ...arrival._test.tune };
  Object.assign(arrival._test.tune, { burst: 60, burstMs: 5000, quietMs: 1500, tickMs: 100 });
  const stop = arrival.watch(dir, true, (f) => heard.push(path.relative(dir, f)));
  try {
    reset();
    fs.mkdirSync(path.join(dir, 'tree', 'deep'), { recursive: true });
    for (let i = 0; i < 300; i++) { fs.writeFileSync(path.join(dir, 'tree', `f${i}.txt`), 'x'); if (i % 10 === 9) await new Promise((r) => setTimeout(r, 2)); }   // paced: a sync flood overflows Windows' small event buffer
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(arrival._test.narrowed(dir), true, 'the burst narrowed the watch to the folder itself');
    const burstEnded = heard.length;
    fs.writeFileSync(path.join(dir, 'tree', 'deep', 'run.bat'), 'x');   // arrives while only the folder is watched
    for (let i = 0; i < 300; i++) { fs.writeFileSync(path.join(dir, 'tree', `g${i}.txt`), 'x'); if (i % 10 === 9) await new Promise((r) => setTimeout(r, 2)); }
    const until = Date.now() + 8000;
    while (Date.now() < until && !heard.includes(path.join('tree', 'deep', 'run.bat'))) await new Promise((r) => setTimeout(r, 50));
    assert.ok(heard.includes(path.join('tree', 'deep', 'run.bat')), `the program was heard after the quiet: ${heard.length} heard, ${burstEnded} before it`);
    assert.ok(!heard.some((h) => h.endsWith('.txt') && /[\/]/.test(h)), 'no text file inside a subfolder was passed on');
    // And the subfolders are watched again: a program written now is heard at once.
    fs.writeFileSync(path.join(dir, 'tree', 'deep', 'again.exe'), 'x');
    const until2 = Date.now() + 5000;
    while (Date.now() < until2 && !heard.includes(path.join('tree', 'deep', 'again.exe'))) await new Promise((r) => setTimeout(r, 50));
    assert.ok(heard.includes(path.join('tree', 'deep', 'again.exe')), 'the subfolders are watched again');
  } finally {
    stop();
    Object.assign(arrival._test.tune, old);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
