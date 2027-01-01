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
const plain = { isEncryptionAvailable: () => false };

function box(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-keep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return { dir, file: path.join(dir, 'settings.json'), disk: () => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), names: () => fs.readdirSync(dir).sort() };
}
/** store.js as a start of Sentinel has it. */
function start(dir, said = []) {
  delete require.cache[STORE];
  const store = require(STORE);
  store.init(dir, plain, (l) => said.push(l));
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
