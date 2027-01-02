'use strict';
// The settings (desktop/src/store.js) and Defense's log (defense.js) reach the disk whole, newest last, and hold nobody up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const STORE = path.join(__dirname, '..', 'desktop', 'src', 'store.js');
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f) { for (let i = 0; i < 600 && !f(); i++) await nap(10); }
const { readFileSync } = fs;
const plain = { isEncryptionAvailable: () => false };

function box(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-keep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  // keepfile.js waits with timers that do not keep a program running: the app runs anyway, this test has to.
  const awake = setInterval(() => {}, 1000);
  t.after(() => clearInterval(awake));
  return { dir, file: path.join(dir, 'settings.json'), disk: () => JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8')), names: () => fs.readdirSync(dir).sort() };
}
/** store.js as a start of Sentinel has it. */
function start(dir, said = [], told = [], patience) {
  delete require.cache[STORE];
  const store = require(STORE);
  store.init(dir, plain, (l) => said.push(l), (what) => told.push(what), patience);
  return store;
}
/** Another program holds the file: Windows refuses to replace or write it. */
function hold(t, file) {
  const { renameSync, writeFileSync } = fs;
  const no = () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); };
  fs.renameSync = (a, b) => (b === file ? no() : renameSync(a, b));
  fs.writeFileSync = (f, ...x) => (f === file ? no() : writeFileSync(f, ...x));
  const free = () => Object.assign(fs, { renameSync, writeFileSync });
  t.after(free);
  return free;
}

test('a held file holds nobody up; the change is there at the next start, and in the file once it is free', async (t) => {
  const b = box(t); const said = [];
  const store = start(b.dir, said);
  store.set('parentLock', { hash: 'before' });
  const free = hold(t, b.file);
  const began = performance.now();
  store.set('parentLock', { hash: 'secret-hash' });
  store.set('defense', true);
  const took = performance.now() - began;
  assert.ok(took < 150, `the caller waited ${took.toFixed(0)} ms`);
  assert.equal(store.get('parentLock').hash, 'secret-hash');
  // Ended right now: a process of its own reads what is on the disk.
  const copy = path.join(b.dir, 'copy'); fs.mkdirSync(copy);
  for (const n of b.names().filter((x) => x.startsWith('settings'))) { const st = fs.statSync(path.join(b.dir, n)); fs.copyFileSync(path.join(b.dir, n), path.join(copy, n)); fs.utimesSync(path.join(copy, n), st.atime, st.mtime); }
  const r = spawnSync(process.execPath, ['-e', 'const s = require(process.argv[1]); s.init(process.argv[2], {}); console.log(JSON.stringify([s.get("parentLock"), s.get("defense")]))', STORE, copy], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), [{ hash: 'secret-hash' }, true], r.stderr);
  assert.deepEqual(fs.readdirSync(copy), ['settings.json'], 'and it has its name back');
  free();
  await until(() => b.disk().defense);
  assert.deepEqual([b.disk().parentLock.hash, b.names()], ['secret-hash', ['copy', 'settings.json']]);
  assert.equal(said.length, 1, 'said once');
  assert.doesNotMatch(said[0], /secret-hash|parentLock/);
});

test('two quick changes: the later one stays, whichever write ends last', async (t) => {
  const b = box(t);
  const store = start(b.dir);
  const { open } = fs.promises;
  // The write in the background takes its time; a switch is changed in the meantime.
  fs.promises.open = async (...a) => { const h = await open.apply(fs.promises, a); await nap(60); return h; };
  t.after(() => { fs.promises.open = open; });
  store.set('defense', false, { later: true });
  await nap(20);
  store.set('defense', true);
  assert.equal(b.disk().defense, true, 'a switch is on the disk when set() returns');
  await nap(200);
  assert.equal(b.disk().defense, true);
  assert.deepEqual(b.names(), ['settings.json']);
  for (let i = 0; i < 50; i++) store.set('n', i, { later: true });
  await until(() => b.disk().n === 49);
  assert.deepEqual([b.disk().n, b.disk().defense], [49, true]);
});

test('a slow disk does not hold up what may wait', async (t) => {
  const b = box(t);
  const store = start(b.dir);
  const { fsyncSync } = fs; const { open } = fs.promises;
  fs.fsyncSync = (fd) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); return fsyncSync(fd); };
  fs.promises.open = async (...a) => { await nap(500); return open.apply(fs.promises, a); };
  t.after(() => { fs.fsyncSync = fsyncSync; fs.promises.open = open; });
  const began = performance.now();
  store.set('weekSpentTold', 1, { later: true });
  assert.ok(performance.now() - began < 200);
  await until(() => fs.existsSync(b.file));
  assert.equal(b.disk().weekSpentTold, 1);
});

test('ended at any moment: never a broken or empty file, and no switch that was set falls back', async (t) => {
  const b = box(t);
  const child = `
    const s = require(process.argv[1]); const fs = require('fs');
    s.init(process.argv[2], {});
    const began = s.get('n', 0);
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), Number(process.argv[3]));
    const step = (i) => { s.set('filler', 'x'.repeat(200000) + i, { later: true }); if (i % 2) { s.set('n', i); fs.writeSync(1, i + ' '); } setImmediate(step, i + 1); };
    step(began + 1);`;
  let n = 0;
  for (let i = 0; i < 12; i++) {
    const r = spawnSync(process.execPath, ['-e', child, STORE, b.dir, String(5 + i * 9)], { encoding: 'utf8' });
    const told = Number(r.stdout.trim().split(' ').pop()) || n;
    const store = start(b.dir);
    assert.ok(store.get('n', 0) >= told, `${store.get('n', 0)} after ${told} (${r.stderr})`);
    assert.deepEqual(b.names(), n || told ? ['settings.json'] : b.names());
    n = store.get('n', 0);
  }
  assert.ok(n > 0);
});

test('what was cut off or is older than the file is not taken, and a file held at the start is waited for', (t) => {
  const b = box(t);
  fs.writeFileSync(b.file, '{"defense":true}');
  const at = Date.now();
  fs.writeFileSync(path.join(b.dir, `settings.json.${at + 5000}.tmp`), '{"defense":fal');
  fs.writeFileSync(path.join(b.dir, `settings.json.${at - 60000}.tmp`), '{"defense":false}');
  const { readFileSync } = fs;
  let held = 2;
  fs.readFileSync = (f, ...x) => { if (f === b.file && held-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return readFileSync(f, ...x); };
  t.after(() => { fs.readFileSync = readFileSync; });
  assert.equal(start(b.dir).get('defense'), true);
  assert.deepEqual(b.names(), ['settings.json']);
});

test('a full disk: a switch says so and keeps its new state, and it is written once there is room', async (t) => {
  const b = box(t); const said = [];
  const store = start(b.dir, said);
  store.set('a', 1);
  const { openSync } = fs; const { open } = fs.promises;
  const no = () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); };
  fs.openSync = (f, how, ...x) => (how === 'w' ? no() : openSync(f, how, ...x));
  fs.promises.open = async () => no();
  const back = () => { fs.openSync = openSync; fs.promises.open = open; };
  t.after(back);
  assert.throws(() => store.set('a', 2), /ENOSPC/);
  assert.deepEqual([store.get('a'), b.disk().a, said.length], [2, 1, 1]);
  await nap(120);
  back();
  await until(() => b.disk().a === 2);
  assert.deepEqual([b.disk().a, said.length, b.names()], [2, 1, ['settings.json']]);
});

test('quitting writes everything', (t) => {
  const b = box(t);
  for (const [i, way] of ['process.emit("exit"); process.kill(process.pid, "SIGKILL")', 'process.exit(0)'].entries()) {
    const r = spawnSync(process.execPath, ['-e', `const s = require(process.argv[1]); s.init(process.argv[2], {}); s.set('last', ${i}, { later: true }); ${way}`, STORE, b.dir], { encoding: 'utf8' });
    assert.equal(b.disk().last, i, r.stderr);
    assert.deepEqual(b.names(), ['settings.json']);
  }
});

test('Defense: a line about a file it looked at waits for nothing; what was quarantined is on the disk at once, and survives a held file', async (t) => {
  const b = box(t);
  const defense = require('../desktop/src/defense');
  const file = path.join(b.dir, 'data', 'defense.json');
  const configure = () => defense._test.configure({ dataDir: path.join(b.dir, 'data'), quarantineDir: path.join(b.dir, 'q'), downloads: b.dir, enabled: () => true, api: async () => ({ known: false }), onThreat: () => {} });
  const disk = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } };
  configure(); defense._test.loadLedger();
  const { writeFileSync } = fs;
  let whole = 0;
  fs.writeFileSync = (f, ...x) => { if (f === file) whole++; return writeFileSync(f, ...x); };
  t.after(() => { fs.writeFileSync = writeFileSync; });
  for (let i = 0; i < 20; i++) defense.note({ kind: 'clean', path: `C:\\x\\${i}.exe`, name: `${i}.exe` });
  assert.equal(disk().length, 0, 'nobody waited for the disk');
  await until(() => disk().length === 20);
  assert.equal(disk().length, 20);
  assert.equal(whole, 0, 'never written in place, where an end in the middle would leave half of it');
  fs.writeFileSync = writeFileSync;
  const free = hold(t, file);
  const bad = path.join(b.dir, 'bad.exe'); fs.writeFileSync(bad, 'MZ harmless');
  const item = await defense.stopAndQuarantine({ path: bad, label: 'Test', gentle: true });
  assert.ok(item.quarantined);
  free();
  // Ended here: what the next start reads can put it back.
  configure(); defense._test.loadLedger();
  await defense.restore(item.entryId);
  assert.ok(fs.existsSync(bad));
  assert.ok(disk().some((e) => e.restored), 'put back: on the disk when it is done');
  configure();
});

/** These files cannot be read, as often as `times` says. */
function unreadable(t, files, times = Infinity) {
  const { readFileSync } = fs;
  let left = times;
  fs.readFileSync = (f, ...x) => { if (files.includes(f) && left-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return readFileSync(f, ...x); };
  const free = () => { fs.readFileSync = readFileSync; };
  t.after(free);
  return free;
}
const beside = (b, at, value, name = `settings.json.${at}.tmp`) => { const f = path.join(b.dir, name); fs.writeFileSync(f, value); fs.utimesSync(f, new Date(at), new Date(at)); return f; };

test('the newest state is held for a moment at the start: waited for, never thrown away for the older one', (t) => {
  const b = box(t);
  const at = Date.now();
  beside(b, at - 5000, '{"parentLock":"old","exposureAlerts":true}', 'settings.json');
  unreadable(t, [beside(b, at, '{"parentLock":"new","exposureAlerts":false}')], 2);
  const store = start(b.dir);
  assert.deepEqual([store.get('parentLock'), store.get('exposureAlerts'), b.disk().parentLock, b.names()], ['new', false, 'new', ['settings.json']]);
});

test('settings held for longer than the app waits: nothing is changed and nothing is carried over', async (t) => {
  const b = box(t); const said = []; const told = [];
  const was = { parentLock: { hash: 'pin' }, defense: true, openAtLogin: false, scanMenu: false, mySites: false, 'secret:serverSecret': 'real', 'secret:token': 'mine', pairedUserId: 7 };
  fs.writeFileSync(b.file, JSON.stringify(was));
  const free = unreadable(t, [b.file]);
  const began = Date.now();
  const store = start(b.dir, said, told, 900);
  assert.ok(Date.now() - began < 800, 'the start is not held up');
  let waited = false; let since = null;
  store.ready().then(() => { waited = true; });
  store.whenRead(() => { since = [store.get('openAtLogin', true), store.get('scanMenu', true)]; });
  await nap(50);
  assert.deepEqual([store.known(), waited, told], [false, false, []]);
  await until(() => waited);
  assert.deepEqual([store.known(), told, since], [false, ['held'], null], 'the app goes on and says so');
  // What main.js once did at every start with the defaults it found, a switch, a PIN and a made-up account.
  for (const k of ['openAtLogin', 'scanMenu']) store.set(k, store.get(k, true));
  store.set('defense', false); store.set('parentLock', { hash: 'a new one' }); store.set('weekRecapFor', 1, { later: true });
  store.set('secret:serverSecret', 'made up'); store.set('secret:deviceToken', 'made up');
  assert.equal(store.get('secret:serverSecret'), 'made up');
  await nap(50);
  assert.deepEqual([b.disk(), b.names()], [was, ['settings.json']], 'not touched');
  free();
  await until(() => store.known());
  assert.deepEqual([since, told], [[false, false], ['held', 'late']]);
  assert.deepEqual([store.get('defense'), store.get('weekRecapFor', null), store.get('parentLock')], [true, null, { hash: 'pin' }]);
  assert.deepEqual([store.get('secret:serverSecret'), store.get('secret:token', null), store.get('pairedUserId', null)], ['made up', null, null], 'the scanner runs with the made-up account by now');
  store.set('pairedUserId', null); store.set('look', 'light');
  assert.deepEqual(b.disk(), { ...was, look: 'light' });
  assert.deepEqual([start(b.dir).get('secret:token'), said.length], ['mine', 2]);
});

test('read while the app still waits: as if it had never been held', async (t) => {
  const b = box(t); const told = [];
  fs.writeFileSync(b.file, '{"secret:token":"mine"}');
  const free = unreadable(t, [b.file]);
  const store = start(b.dir, [], told);
  free();
  await until(() => store.known());
  assert.deepEqual([store.get('secret:token'), told], ['mine', []]);
});

test('a newer state that can never be read: the file has to do, the other stays, and the person is told', async (t) => {
  const b = box(t); const told = [];
  const at = Date.now();
  beside(b, at - 5000, '{"defense":true}', 'settings.json');
  const never = path.join(b.dir, `settings.json.${at}.tmp`);
  fs.mkdirSync(never);
  const store = start(b.dir, [], told, 800);
  assert.equal(store.known(), false, 'waited for first');
  await until(() => store.known());
  assert.deepEqual([store.get('defense'), told, fs.existsSync(never)], [true, ['missed'], true]);
  store.set('defense', false);
  assert.deepEqual([b.disk(), start(b.dir, [], told).get('defense'), told.length], [{ defense: false }, false, 1], 'older than the file by then: not asked for again');
});

test('a timer that ends early: the last look is made again at once, and nobody is told that the file is held', async (t) => {
  const b = box(t); const told = []; const at = Date.now();
  beside(b, at - 5000, '{"defense":true}', 'settings.json');
  fs.mkdirSync(path.join(b.dir, `settings.json.${at}.tmp`));
  // The first time the clock is read after the patience is over, it is still a moment before that.
  const real = Date.now; const from = real(); let early = false;
  t.after(() => { Date.now = real; });
  Date.now = () => { const n = real(); if (early || n < from + 1500) return n; early = true; return from + 1490; };
  const store = start(b.dir, [], told, 1500);
  await until(() => store.known());
  assert.deepEqual([early, store.get('defense'), told], [true, true, ['missed']]);
  assert.ok(real() - from < 4000, 'not five seconds later');
});

test('what is told fails: whoever waits for the settings still goes on', async (t) => {
  const b = box(t); const said = [];
  fs.writeFileSync(b.file, '{"defense":true}');
  const free = unreadable(t, [b.file]);
  delete require.cache[STORE];
  const store = require(STORE);
  store.init(b.dir, plain, (l) => said.push(l), (what) => { throw new Error(`no window for ${what}`); }, 700);
  let waited = false; let read = false;
  store.ready().then(() => { waited = true; });
  store.whenRead(() => { throw new Error('one of them'); });
  store.whenRead(() => { read = true; });
  await until(() => waited);
  assert.equal(waited, true);
  free();
  await until(() => read);
  assert.deepEqual([read, store.get('defense'), said.filter((l) => /no window for (held|late)|one of them/.test(l)).length], [true, true, 3]);
});

const main = () => fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
/** A piece of main.js, from one text up to another, run with what it needs. */
function piece(from, to, needs, gives) {
  const src = main(); const a = src.indexOf(from); const b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, from);
  return new Function(...Object.keys(needs), `${src.slice(a, b)}\nreturn { ${gives} };`)(...Object.values(needs));
}

test('while the settings are held every change is refused, with or without a PIN, and quitting is not', async () => {
  const BUSY = require(STORE).BUSY;
  let known = false;
  const store = { BUSY, known: () => known, late: () => false, get: (k, d) => d, set: () => {} };
  const asked = {}; const done = [];
  const { handle } = piece('function handle(', 'function registerBridge', { ipcMain: { handle: (c, f) => { asked[c] = f; } }, store, trusted: () => true }, 'handle');
  const channels = [...main().matchAll(/^  handle\('(sentinel:[a-z-]+)'/gm)].map((m) => m[1]);
  assert.ok(channels.length > 50);
  for (const c of channels) handle(c, () => done.push(c));
  for (const c of channels) await asked[c]({}).catch((err) => assert.equal(err.message, BUSY));
  assert.deepEqual(done.filter((c) => /:(set-|lock|clear-|my-sites-|install|live-stop|auto|chat|text|forget|marks|warnings|motion|type|scan-with|defense-restore|command-put|wallet|ransom-forget)/.test(c)), []);
  for (const c of ['quit', 'live-start', 'info', 'quarantine', 'open-logs']) assert.ok(done.includes(`sentinel:${c}`), c);
  known = true; done.length = 0;
  for (const c of channels) await asked[c]({});
  assert.equal(done.length, channels.length);
  // What does not come from a page (the tray, the island, a card) asks the parent lock.
  known = false;
  const lock = require('../desktop/src/parentlock').create(store);
  assert.throws(() => lock.guard('live checks off', true), { message: BUSY });
  lock.guard('live checks on', false);
  known = true;
  lock.guard('live checks off', true);
  // The tray offers nothing that changes a setting.
  known = false;
  let menu = null; let quit = 0;
  const { refreshTray } = piece('function refreshTray() {', '\n/**', { tray: { setContextMenu: (m) => { menu = m; } }, store, Menu: { buildFromTemplate: (m) => m }, downloads: { status: () => ({}) }, watch: { status: () => ({}) }, updater: { status: () => ({}) }, showTrayGlance: () => {}, showWindow: () => {}, shell: {}, server: {}, app: { quit: () => quit++ }, quitting: false }, 'refreshTray');
  refreshTray();
  assert.deepEqual(menu.map((m) => m.label || '-'), ['Open Sentinel', BUSY, 'Open log folder', '-', 'Quit Sentinel']);
  menu.at(-1).click();
  assert.equal(quit, 1);
});

test('what Sentinel does by itself with the settings at a start waits until they were read', () => {
  const src = main();
  let known = false; const later = []; const done = [];
  const store = { known: () => known, whenRead: (f) => (known ? f() : later.push(f)), get: (k, d) => (known ? false : d) };
  const line = (name) => { const at = src.indexOf(`  step('${name}'`); return src.slice(at, src.indexOf('\n', at)); };
  new Function('step', 'store', 'app', 'setOpenAtLogin', 'setScanMenu', [line('login item'), line('right-click menu')].join('\n'))((n, f) => f(), store, { isPackaged: true }, (v) => done.push(['login', v]), (v) => done.push(['menu', v]));
  assert.deepEqual(done, []);
  const { mySitesOn } = piece('const mySitesOn', '\n', { store }, 'mySitesOn');
  assert.equal(mySitesOn(), false);
  assert.equal(src.split("store.get('mySites', true)").length, 2, 'asked in one place');
  assert.match(src, /step\('updater', \(\) => store\.whenRead\(\(\) => updater\.init\(/);
  assert.match(src, /store\.whenRead\(\(\) => checkHeartbeat\(\)/);
  known = true; later.forEach((f) => f());
  assert.deepEqual(done, [['login', false], ['menu', false]]);
});

test('opened again while the start still waits for the settings: one window and one start of the scanner, afterwards', () => {
  const src = main();
  const ears = {}; const did = [];
  const a = src.indexOf("  app.on('second-instance'"); const b = src.indexOf("const APP_ID", a);
  const after = src.slice(src.indexOf('\n  started = true;'), src.indexOf("  step('tray'"));
  const go = new Function('app', 'askedToScan', 'showWindow', 'boot', 'step', `let ORIGIN = null; let booting = false; {\n${src.slice(a, b)}\nreturn () => { booting = true;\n${after}\n}; `)(
    { on: (e, f) => { ears[e] = f; } }, (argv) => argv[1], (r) => did.push(['window', r]), () => did.push(['boot']), (n, f) => f());
  ears['second-instance']({}, ['x', '/app/scan']);
  assert.deepEqual(did, []);
  go();
  assert.deepEqual(did, [['window', '/app/scan']]);
  ears['second-instance']({}, ['x', '/app']);
  assert.deepEqual(did.slice(1), [['window', '/app']]);
});

test('ended while the settings are still held: the file is as it was', (t) => {
  const b = box(t);
  fs.writeFileSync(b.file, '{"defense":false}');
  const r = spawnSync(process.execPath, ['-e', `const fs = require('fs'); const read = fs.readFileSync;
    fs.readFileSync = (f, ...x) => { if (f === process.argv[3]) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return read(f, ...x); };
    const s = require(process.argv[1]); s.init(process.argv[2], {}); s.set('x', 1); process.exit(0);`, STORE, b.dir, b.file], { encoding: 'utf8' });
  assert.deepEqual([r.stderr, b.disk(), b.names()], ['', { defense: false }, ['settings.json']]);
});

test('damaged settings are put aside before anything is written, and told once', (t) => {
  const b = box(t); const told = [];
  const broken = ['\0'.repeat(300), '{"defense":fal', '[1]'];
  for (const body of broken) { fs.writeFileSync(b.file, body); start(b.dir, [], told).set('x', body.length); start(b.dir, [], told); }
  const at = (n) => fs.readFileSync(path.join(b.dir, n), 'utf8');
  assert.deepEqual(b.names(), ['settings.damaged.2.json', 'settings.damaged.json', 'settings.json']);
  assert.deepEqual([at('settings.damaged.json'), at('settings.damaged.2.json'), b.disk()], [broken[0], broken[2], { x: 3 }]);
  assert.deepEqual(told, ['damaged', 'damaged', 'damaged'], 'once for each');
  // With a whole state beside it nothing is lost, and nothing is told.
  fs.writeFileSync(b.file, '{"x":'); beside(b, Date.now() - 1000, '{"x":4}');
  assert.deepEqual([start(b.dir, [], told).get('x'), told.length, b.disk()], [4, 3, { x: 4 }]);
});

test('held to the end: also written in place, where an older version reads it', (t) => {
  const b = box(t);
  const store = start(b.dir);
  store.set('rolledBack', null);
  const { renameSync } = fs;
  fs.renameSync = (x, y) => { if (y === b.file) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return renameSync(x, y); };
  t.after(() => { fs.renameSync = renameSync; });
  store.set('rolledBack', '1.25.3');
  assert.equal(b.disk().rolledBack, null);
  process.listeners('exit').at(-1)();   // quitting
  assert.equal(b.disk().rolledBack, '1.25.3');
  assert.equal(b.names().length, 2, 'the whole one stays beside it');
  fs.renameSync = renameSync;
  assert.deepEqual([start(b.dir).get('rolledBack'), b.names()], ['1.25.3', ['settings.json']]);
});

test('what an older version left beside the file is cleared, and taken only when it is newer and whole', (t) => {
  const b = box(t);
  const at = Date.now();
  for (const [age, body, want] of [[-5000, '{"n":"left"}', 'file'], [5000, '{"n":"le', 'file'], [5000, '{"n":"left"}', 'left']]) {
    beside(b, at, '{"n":"file"}', 'settings.json');
    beside(b, at + age, body, 'settings.json.tmp');
    assert.equal(start(b.dir).get('n'), want);
    assert.deepEqual([b.disk().n, b.names()], [want, ['settings.json']]);
  }
});

test('Defense: started again in the same run nothing waiting is lost, and a line with something to put back is on the disk at once', async (t) => {
  const b = box(t);
  const defense = require('../desktop/src/defense');
  const data = path.join(b.dir, 'data');
  const o = { dataDir: data, quarantineDir: path.join(b.dir, 'q'), downloads: b.dir, enabled: () => false, api: async () => ({ known: false }), onThreat: () => {} };
  const disk = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'defense.json'), 'utf8')); } catch { return []; } };
  defense._test.configure(o);
  t.after(() => defense._test.configure(o));
  defense.init(o);
  defense.note({ kind: 'noted', path: 'C:\\x\\a.exe', name: 'a.exe' });
  defense.init(o);
  assert.deepEqual(defense.ledger().map((e) => e.name), ['a.exe']);
  defense.note({ kind: 'suspect', path: 'C:\\x\\b.exe', name: 'b.exe', quarantined: 'C:\\q\\b' });
  assert.equal(disk().length, 2);
  defense.note({ kind: 'suspect', path: 'C:\\x\\c.exe', name: 'c.exe', actions: [{ did: 'removed Run entry', undo: { hive: 'HKCU' } }] });
  assert.equal(disk().length, 3);
  // Held at the start: what was found meanwhile goes on top of what is there.
  const file = path.join(data, 'defense.json');
  const free = unreadable(t, [file]);
  defense._test.configure(o); defense.init(o);
  defense.note({ kind: 'threat', path: 'C:\\x\\d.exe', name: 'd.exe', actions: [] });
  free();
  await until(() => defense.ledger().length === 4);
  assert.deepEqual(defense.ledger().map((e) => e.name), ['d.exe', 'c.exe', 'b.exe', 'a.exe']);
  assert.equal(disk().length, 4);
  // Damaged: put aside, and told.
  let lost = 0;
  defense._test.configure(o);
  fs.writeFileSync(file, '[{"id":');
  defense.init({ ...o, onLogLost: () => lost++ });
  assert.deepEqual([lost, defense.ledger().length, fs.existsSync(path.join(data, 'defense.damaged.json'))], [1, 0, true]);
});

test('the settings came late: signing out lasts, signing in and the watchers ask for a restart', async (t) => {
  const b = box(t);
  fs.writeFileSync(b.file, JSON.stringify({ 'secret:token': 'mine', pairedUserId: 7, 'secret:serverSecret': 'real', liveScanning: true }));
  const free = unreadable(t, [b.file]);
  const store = start(b.dir, [], [], 600);
  // until(), not the promise alone: Sentinel's timers do not keep a process going that has nothing else to do.
  let waited = false;
  store.ready().then(() => { waited = true; });
  await until(() => waited);
  free();
  await until(() => store.known());
  const asked = {}; const guarded = []; const nothing = { restart: () => {}, status: () => ({}) };
  const needs = { handle: (c, f) => { asked[c] = f; }, store, lock: { guard: (what, weakens) => guarded.push(weakens) }, downloads: nothing, watch: nothing, refreshTray: () => {} };
  piece("  handle('sentinel:set-token'", "\n  handle('sentinel:set-download-protection'", needs, '');
  assert.throws(() => asked['sentinel:set-token']('t'.repeat(30), `usr_${'a'.repeat(24)}`), /Please restart Sentinel first/);
  assert.equal(b.disk()['secret:token'], 'mine');
  asked['sentinel:clear-token']();
  assert.equal(guarded.at(-1), true, 'the PIN is asked for, though the account in use is another');
  assert.deepEqual(b.disk(), { pairedUserId: null, 'secret:serverSecret': 'real', liveScanning: true });
  assert.equal(start(b.dir).get('secret:token', null), null);

  const { trayGlance } = piece('function trayGlance(', '\nlet trayShown', { store, app: { getVersion: () => '1' } }, 'trayGlance');
  const off = { supported: true, active: false };
  assert.match(trayGlance(off, {}).tip, /restart Sentinel to start live scanning/);
  assert.match(trayGlance({ ...off, active: true }, {}).tip, /live scanning on/);
  let menu = null; const did = [];
  const app = { relaunch: () => did.push('relaunch'), quit: () => did.push('quit'), getVersion: () => '1' };
  const tray = () => piece('function restartApp() {', '\n/**', {
    tray: { setContextMenu: (m) => { menu = m; } }, store: { known: () => true, late: () => late, get: (k, d) => d }, Menu: { buildFromTemplate: (m) => m },
    downloads: nothing, watch: nothing, updater: nothing, chatwatch: { reader: () => '' }, browserState: { installed: [] }, snipOn: () => false, updateItem: () => ({}), lock: null,
    showTrayGlance: () => {}, app, quitting: false }, 'refreshTray').refreshTray();
  let late = true; tray();
  menu.find((m) => m.label === 'Restart Sentinel').click();
  assert.deepEqual(did, ['relaunch', 'quit']);
  late = false; tray();
  assert.equal(menu.some((m) => m.label === 'Restart Sentinel'), false);
  assert.match(main(), /notify\('Please restart Sentinel', [^\n]+, restartApp\);/);
});

test('Restart Sentinel with an update waiting: the installer restarts it, and the old version is not started beside it', async () => {
  const run = async (status, answer) => {
    const did = [];
    const { restartApp } = piece('function restartApp() {', '\n\nfunction refreshTray', {
      app: { relaunch: () => did.push('relaunch'), quit: () => did.push('quit') }, quitting: false,
      updater: { status: () => ({ status }), install: async (o = {}) => { did.push(o.relaunch === false || !o.once ? 'another install' : 'install and restart'); return answer; } } }, 'restartApp');
    restartApp();
    await new Promise((r) => setImmediate(r));
    return did;
  };
  assert.deepEqual(await run('ready', { ok: true }), ['install and restart']);
  assert.deepEqual(await run('ready', { ok: false, busy: true }), ['install and restart'], 'an installer that runs already is not joined by the old version');
  assert.deepEqual(await run('ready', { ok: false, error: 'changed' }), ['install and restart', 'relaunch', 'quit'], 'nothing to install after all: a plain restart');
  assert.deepEqual(await run('downloading'), ['relaunch', 'quit']);
  assert.match(fs.readFileSync(path.join(__dirname, '../desktop/src/updater.js'), 'utf8'), /return \{ ok: false, busy: installing, error: 'No update is ready' \};/);
});
