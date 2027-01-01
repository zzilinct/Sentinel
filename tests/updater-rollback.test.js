'use strict';
// A bad update is returned from (desktop/src/updater.js). Electron, the installer and electron-updater are stood in for;
// the real thing is proved end to end by scripts/update-e2e.ps1 (workflow "Automatic update end to end").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const Module = require('module');

// Real file reads (the hash) take a few turns of the event loop.
// By the clock, not by a number of rounds: a slow disk needs more of them.
async function until(f) { const end = Date.now() + 10000; while (!f() && Date.now() < end) await new Promise((r) => setImmediate(r)); }

function setup(version, refuse = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-rb-'));
  fs.mkdirSync(path.join(dir, 'sentinel-desktop-updater'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sentinel-desktop-updater', 'installer.exe'), 'installer of 1.0.0');
  const data = {};
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { if (v === undefined) delete data[k]; else data[k] = v; } };
  const ran = [];
  const au = Object.assign(new EventEmitter(), { downloads: 0, downloadUpdate() { this.downloads++; return Promise.resolve(); } });
  const app = Object.assign(new EventEmitter(), { getPath: () => dir, getVersion: () => version, isPackaged: true, quit() { ran.push('quit'); } });
  const load = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app };
    if (req === 'electron-updater') return { autoUpdater: au };
    if (req === 'child_process') return { spawn: (file, args) => { ran.push([file, args]); if (refuse === 'throws') throw new Error('refused'); return { pid: refuse ? undefined : 4, on(n, f) { if (refuse) process.nextTick(f, new Error('refused')); }, unref() {} }; } };
    return load.call(this, req, ...rest);
  };
  const env = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  delete require.cache[require.resolve('../desktop/src/updater')];
  const updater = require('../desktop/src/updater');
  const done = () => {
    Module._load = load;
    if (env === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = env;
    delete require.cache[require.resolve('../desktop/src/updater')];
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  };
  return { updater, store, data, ran, au, app, dir, done };
}

test('a bad update: the good installer is kept, the second bad start returns to it once, and the bad version is skipped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // 1.0.0 is installing 1.0.1: its own installer is set aside first.
  const a = setup('1.0.0');
  const lines = [];
  try {
    a.updater.init({ store: a.store, log: (l) => lines.push(l) });
    await a.updater._test.keepLastGood('1.0.1');
    const g = a.data.updateGuard;
    assert.equal(g.good, '1.0.0');
    assert.equal(g.bad, '1.0.1');
    assert.equal(fs.readFileSync(g.file, 'utf8'), 'installer of 1.0.0');
  } finally { a.done(); }

  // 1.0.1 starts after a run that did not quit: bad start 1, nothing yet. A second one: back to 1.0.0.
  const b = setup('1.0.1');
  try {
    const file = path.join(b.updater._test.lastGoodDir(), 'Sentinel-Setup-1.0.0.exe');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'installer of 1.0.0');
    const sha512 = require('crypto').createHash('sha512').update('installer of 1.0.0').digest('base64');
    b.data.updateGuard = { good: '1.0.0', bad: '1.0.1', file, sha512, fails: 0 };
    let fullscreen = true;
    b.updater.init({ store: b.store, log: (l) => lines.push(l), unclean: true, busy: async () => fullscreen, healthy: () => true });
    assert.equal(b.data.updateGuard.fails, 1);
    assert.equal(b.updater.rollingBack(), false);
    b.updater.unhealthy('the scanner did not start');
    assert.equal(b.updater.rollingBack(), true);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(b.ran, [], 'not while something is full screen');
    fullscreen = false;
    t.mock.timers.tick(60 * 1000);
    await until(() => b.ran.length);
    const [ranFile, args] = b.ran[0];
    assert.equal(ranFile, file);
    assert.ok(args.includes('--force-run') && args.includes('/S'));
    assert.equal(b.data.skipVersion, '1.0.1');
    assert.equal(b.data.rolledBack.to, '1.0.0');
    assert.equal(b.data.updateGuard.returning, 1, 'kept until the next start shows the return took');
    assert.equal(b.data.updateAttempt.rollback, true);
    assert.ok(fs.existsSync(path.join(b.dir, 'start-hidden')), 'it comes back in the tray');
  } finally { b.done(); }

  // The returned-to version tells the person once, and does not download the skipped version.
  const c = setup('1.0.0');
  try {
    c.data.skipVersion = '1.0.1';
    c.data.rolledBack = { from: '1.0.1', to: '1.0.0', at: 1 };
    const told = [];
    c.updater.init({ store: c.store, log: () => {}, onRolledBack: (r) => told.push(r.from) });
    assert.deepEqual(told, ['1.0.1']);
    c.au.emit('update-available', { version: '1.0.1' });
    assert.equal(c.au.downloads, 0, 'the skipped version is not downloaded');
    assert.equal(c.updater.status().status, 'current');
    c.au.emit('update-available', { version: '1.0.2' });
    assert.equal(c.au.downloads, 1, 'a newer version is');
  } finally { c.done(); }
});

// Deleted on the main thread, hundreds of megabytes held up warnings and marks on a slow disk.
test('old installers are out of the way at once and deleted in the background, also what an earlier run left', async () => {
  const a = setup('1.0.1');
  const rm = fs.rmSync;
  try {
    const pending = path.join(a.dir, 'sentinel-desktop-updater', 'pending');
    const old = a.updater._test.oldDir();
    for (const d of [pending, a.updater._test.lastGoodDir(), path.join(old, '1-1')]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'Sentinel-Setup-1.0.1.exe'), 'x'); }
    fs.rmSync = () => { throw new Error('deleted on the main thread'); };
    a.data.updateAttempt = { version: '1.0.1', at: 1 };
    const lines = [];
    a.updater.init({ store: a.store, log: (l) => lines.push(l) });
    assert.deepEqual([fs.existsSync(pending), fs.existsSync(a.updater._test.lastGoodDir())], [false, false]);
    assert.deepEqual(lines, ['updater: updated to 1.0.1', 'updater: removed the downloaded installer (the update is installed)']);
    // A download that begins right now is not touched by what is still being deleted.
    fs.mkdirSync(pending); fs.writeFileSync(path.join(pending, 'Sentinel-Setup-1.0.2.exe'), 'new');
    await until(() => !fs.readdirSync(old).length);
    assert.deepEqual(fs.readdirSync(old), []);
    assert.deepEqual(fs.readdirSync(pending), ['Sentinel-Setup-1.0.2.exe']);
    assert.ok(fs.existsSync(path.join(a.dir, 'sentinel-desktop-updater', 'installer.exe')), 'the base of the next download stays');
  } finally { fs.rmSync = rm; a.done(); }
});

// Seen on CI (run 50686032593, first attempt): the bad version was still running while the old installer ran, the
// installer started the bad version again, and that start logged "updated to" the bad version and never went back.
test('a return that did not take is tried again at the next start, a few times at most', async () => {
  const b = setup('1.0.1');
  const lines = [];
  try {
    const file = path.join(b.updater._test.lastGoodDir(), 'Sentinel-Setup-1.0.0.exe');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'installer of 1.0.0');
    const sha512 = require('crypto').createHash('sha512').update('installer of 1.0.0').digest('base64');
    b.data.updateGuard = { good: '1.0.0', bad: '1.0.1', file, sha512, fails: 2, returning: 1 };
    b.data.rolledBack = { from: '1.0.1', to: '1.0.0', at: 1 };
    b.data.updateAttempt = { version: '1.0.0', at: 1, rollback: true };
    b.updater.init({ store: b.store, log: (l) => lines.push(l), unclean: true, busy: async () => false });
    assert.equal(b.updater.rollingBack(), true, 'the bad build stays up to go back');
    await until(() => b.ran.length);
    assert.equal(b.ran[0][0], file);
    assert.equal(b.data.updateGuard.returning, 2);
    assert.ok(!lines.some((l) => /updated to 1\.0\.1/.test(l)), 'a return that did not take is not an update');
    assert.ok(lines.some((l) => /return to 1\.0\.0 did not take/.test(l)));
  } finally { b.done(); }

  const c = setup('1.0.1');
  try {
    c.data.updateGuard = { good: '1.0.0', bad: '1.0.1', file: 'x', sha512: '', fails: 2, returning: 3 };
    c.updater.init({ store: c.store, log: () => {}, unclean: true, busy: async () => false });
    assert.equal(c.updater.rollingBack(), false);
    assert.equal(c.data.updateGuard, undefined, 'given up after three tries');
    assert.deepEqual(c.ran, []);
  } finally { c.done(); }

  // The return took: the guard and the kept installer go.
  const d = setup('1.0.0');
  try {
    const dir = d.updater._test.lastGoodDir();
    fs.mkdirSync(dir, { recursive: true });
    d.data.updateGuard = { good: '1.0.0', bad: '1.0.1', file: path.join(dir, 'x.exe'), sha512: '', fails: 2, returning: 1 };
    d.updater.init({ store: d.store, log: () => {} });
    assert.equal(d.data.updateGuard, undefined);
    assert.equal(fs.existsSync(dir), false);
  } finally { d.done(); }
});

test('a version that has been healthy, or an update that did not take, drops the way back', () => {
  const a = setup('1.0.0');
  try {
    const dir = a.updater._test.lastGoodDir();
    fs.mkdirSync(dir, { recursive: true });
    a.data.updateGuard = { good: '1.0.0', bad: '1.0.1', file: path.join(dir, 'x.exe'), sha512: '', fails: 0 };
    a.updater.init({ store: a.store, log: () => {} });   // still 1.0.0: the update did not take
    assert.equal(a.data.updateGuard, undefined);
    assert.equal(fs.existsSync(dir), false);
  } finally { a.done(); }
});

test('the kept installer of a way back that was used is removed at the next start', () => {
  const a = setup('1.0.0');
  try {
    const dir = a.updater._test.lastGoodDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Sentinel-Setup-1.0.0.exe'), 'x');
    a.updater.init({ store: a.store, log: () => {} });   // no updateGuard: the rollback already cleared it
    assert.equal(fs.existsSync(dir), false);
  } finally { a.done(); }
});

test('a kept installer that was swapped is never run: the bad version is skipped and the person is told', async () => {
  const b = setup('1.0.1');
  try {
    const file = path.join(b.updater._test.lastGoodDir(), 'Sentinel-Setup-1.0.0.exe');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'installer of 1.0.0');
    const sha512 = require('crypto').createHash('sha512').update('installer of 1.0.0').digest('base64');
    const st = fs.statSync(file);
    b.data.updateGuard = { good: '1.0.0', bad: '1.0.1', file, sha512, size: st.size, mtimeMs: st.mtimeMs, fails: 1 };
    // Swapped after it was kept, the same length and the same time of change: size and time alone would not see it.
    fs.writeFileSync(file, 'installer of 9.9.9');
    fs.utimesSync(file, st.atimeMs / 1000, st.mtimeMs / 1000);
    const told = [];
    b.updater.init({ store: b.store, log: () => {}, unclean: true, busy: async () => false, onRolledBack: (r) => told.push(r) });
    await until(() => told.length);
    assert.deepEqual(b.ran, [], 'the swapped file was not run');
    assert.equal(b.data.skipVersion, '1.0.1');
    assert.equal(told.length, 1);
    assert.equal(told[0].refused, true);
    assert.equal(b.updater.rollingBack(), false);
  } finally { b.done(); }
});

test('Windows refuses the installer: a restart asked for starts this version again, and quitting does not try the installer once more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const refuse of ['throws', 'tells later']) for (const once of [true, false]) {
    const a = setup('1.0.0', refuse);
    try {
      a.updater.init({ store: a.store, log: () => {} });
      const file = path.join(a.dir, 'new.exe');
      fs.writeFileSync(file, 'installer of 1.0.1');
      a.au.emit('update-downloaded', { version: '1.0.1', downloadedFile: file, sha512: require('crypto').createHash('sha512').update('installer of 1.0.1').digest('base64') });
      await until(() => a.updater.status().status === 'ready');
      const r = await a.updater.install({ once });
      assert.deepEqual([r.ok, Boolean(r.busy)], [false, false], refuse);
      assert.equal(a.data.updateAttempt, undefined, 'not noted as an install under way');
      let held = false;
      a.app.emit('before-quit', { preventDefault: () => { held = true; } });
      assert.equal(held, !once, once ? 'the quit goes straight through' : 'an ordinary quit later still installs it');
      await until(() => once || a.ran.at(-1) === 'quit');
      assert.equal(a.ran.filter((x) => Array.isArray(x)).length, once ? 1 : 2);
    } finally { a.done(); }
  }
});

test('"Restart now" that Windows refuses says so and which version stays, everywhere it can be pressed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const ready = async (a) => {
    a.updater.init({ store: a.store, log: () => {} });
    const file = path.join(a.dir, 'new.exe');
    fs.writeFileSync(file, 'installer of 1.0.1');
    a.au.emit('update-downloaded', { version: '1.0.1', downloadedFile: file, sha512: require('crypto').createHash('sha512').update('installer of 1.0.1').digest('base64') });
    await until(() => a.updater.status().status === 'ready');
    return file;
  };
  for (const refuse of ['throws', 'tells later']) {
    const a = setup('1.0.0', refuse);
    try {
      await ready(a);
      await assert.rejects(a.updater.installNow(), { message: 'Windows did not start the installer. You still have version 1.0.0.' });
    } finally { a.done(); }
  }
  // Changed after it was checked: Windows was never asked, so that is what it says.
  const b = setup('1.0.0');
  try {
    fs.appendFileSync(await ready(b), 'x');
    await assert.rejects(b.updater.installNow(), /changed after it was checked\. It will be downloaded again\.$/);
  } finally { b.done(); }
  const c = setup('1.0.0');
  try { await ready(c); assert.equal((await c.updater.installNow()).ok, true); } finally { c.done(); }

  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const main = src('desktop/src/main.js');
  assert.match(main, /handle\('sentinel:install-update', \(\) => updater\.installNow\(\)\)/);
  assert.match(main, /label: `Restart to update to [^\n]*click: updateNow \}/);
  assert.match(main, /Click to update now\.', updateNow\)/);
  assert.match(main, /function updateNow\(\) \{\s+updater\.installNow\(\)\.catch\(\(err\) => notify\('Sentinel was not updated', err\.message\)\)/);
  const app = src('web/assets/js/app.js'), settings = src('web/assets/js/app/settings.js');
  assert.match(app, /try \{ await desktop\.installUpdate\(\); \} catch \(err\) \{ toast\(desktopError\(err\), 'error'\); \}/);
  assert.equal((app + settings).match(/desktop\.installUpdate\(/g).length, 1, 'both pages press the one that answers');
  // The page shows the sentence itself and does not take it for a technical fault.
  const body = /function desktopError\(err\) \{[\s\S]*?\n  \}/.exec(app.replace(/\r\n/g, '\n'))[0];
  const shown = new Function(`${body}; return desktopError;`)();
  assert.equal(shown(new Error("Error invoking remote method 'sentinel:install-update': Error: Windows did not start the installer. You still have version 1.25.4.")), 'Windows did not start the installer. You still have version 1.25.4.');
});
