'use strict';
// The app's log lines (desktop/src/logs.js, boot.js) never make the app wait for the disk, and none is lost on a normal way out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SRC = path.join(__dirname, '..', 'desktop', 'src');
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f) { for (let i = 0; i < 1000 && !f(); i++) await nap(5); }
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0, -1) : []);

/** boot.js as it runs in the app, with Electron and main.js stood in for; what main.js takes from it, and the folder. */
function app(t) {
  const Module = require('module');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-logs-'));
  const [boot, logs] = ['boot.js', 'logs.js'].map((f) => path.join(SRC, f));
  const events = ['uncaughtException', 'unhandledRejection', 'exit'];
  const before = events.map((e) => process.listeners(e));
  const load = Module._load;
  const cwd = process.cwd();
  Module._load = function (name, ...rest) {
    if (name === 'electron') return { app: { getPath: () => dir, whenReady: () => new Promise(() => {}) }, dialog: {} };
    return name === './main' ? {} : load.call(this, name, ...rest);
  };
  for (const f of [boot, logs]) delete require.cache[f];
  let said;
  try { said = require(boot); } finally { Module._load = load; process.chdir(cwd); }
  const crash = process.listeners('uncaughtException').find((l) => !before[0].includes(l));
  t.after(() => {
    events.forEach((e, i) => { for (const l of process.listeners(e)) if (!before[i].includes(l)) process.removeListener(e, l); });
    for (const f of [boot, logs]) delete require.cache[f];
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { ...said, crash, ...require.cache[logs]?.exports, app: path.join(dir, 'logs', 'app.log'), watch: path.join(dir, 'logs', 'watch.log') };
}
/** The disk answers `ms` late, however it is asked to add to a file. */
function slow(t, ms) {
  const { appendFileSync } = fs; const { open } = fs.promises;
  fs.appendFileSync = (...a) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); return appendFileSync(...a); };
  fs.promises.open = async (...a) => { await nap(ms); return open.apply(fs.promises, a); };
  const back = () => { fs.appendFileSync = appendFileSync; fs.promises.open = open; };
  t.after(back);
  return back;
}

test('a disk that takes two seconds holds nobody up; the lines arrive in order with the time they were said', async (t) => {
  const a = app(t);
  slow(t, 2000);
  const began = Date.now();
  a.appLog('one');
  const took = Date.now() - began;
  assert.ok(took < 200, `the caller waited ${took} ms`);
  await nap(300);
  a.appLog('two'); a.appLog('three');
  await until(() => lines(a.app).length >= 3);
  const got = lines(a.app).map((l) => /^\[(.+?)\] (.+)$/.exec(l).slice(1));
  assert.deepEqual(got.map((g) => g[1]), ['one', 'two', 'three']);
  assert.ok(Date.parse(got[0][0]) - began < 200 && Date.parse(got[2][0]) - began < 1500, 'stamped when said, not when written');
});

test('both files keep their order, app.log rolls over and watch.log is emptied as before', async (t) => {
  const a = app(t);
  for (let i = 0; i < 300; i++) { a.appLog(`a${i}`); a.appendLog('watch.log', `w${i}`, 1e6); if (i % 50 === 0) await nap(2); }
  await until(() => lines(a.app).length >= 300 && lines(a.watch).length >= 300);
  assert.deepEqual(lines(a.app).map((l) => l.split(' ')[1]), Array.from({ length: 300 }, (_, i) => `a${i}`));
  assert.deepEqual(lines(a.watch), Array.from({ length: 300 }, (_, i) => `w${i}`));
  a.appendLog('watch.log', 'over', 100);
  await until(() => !lines(a.watch).length);
  a.appendLog('watch.log', 'after', 100);
  await until(() => lines(a.watch).length);
  assert.deepEqual(lines(a.watch), ['after']);
  fs.appendFileSync(a.app, 'x'.repeat(1024 * 1024));
  a.appLog('a new file');
  await until(() => lines(a.app).length === 1);
  assert.match(lines(a.app)[0], /a new file$/);
  assert.ok(fs.statSync(a.app.replace('app.log', 'app.previous.log')).size > 1024 * 1024);
});

test('a file that cannot be opened for a moment loses no line; one that stays shut has its lines counted', async (t) => {
  const a = app(t);
  const { open } = fs.promises;
  let no = 1;
  fs.promises.open = async (...x) => { if (no-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return open.apply(fs.promises, x); };
  t.after(() => { fs.promises.open = open; });
  a.appendLog('watch.log', 'one'); a.appendLog('watch.log', 'two');
  await nap(50);
  a.appendLog('watch.log', 'three');
  await until(() => lines(a.watch).length >= 3);
  assert.deepEqual(lines(a.watch), ['one', 'two', 'three']);
  no = 2;
  a.appendLog('watch.log', 'four'); a.appendLog('watch.log', 'five');
  await until(() => no <= 0);
  await nap(50);
  assert.equal(lines(a.watch).length, 3, 'nobody asks a shut file again and again');
  a.appendLog('watch.log', 'six');
  await until(() => lines(a.watch).length >= 5);
  assert.equal(lines(a.watch)[3], 'six');
  assert.match(lines(a.watch)[4], /# 2 lines were left out here/);
});

test('a disk that hangs: memory stays limited, and one line says how many were left out', async (t) => {
  const a = app(t);
  const back = slow(t, 400);
  const piece = 'x'.repeat(a.MOST / 8);
  for (let i = 0; i < 20; i++) a.appendLog('watch.log', `${i} ${piece}`);
  await nap(100);
  back();
  await until(() => lines(a.watch).length >= 8);
  a.appendLog('watch.log', 'later');
  await until(() => lines(a.watch).at(-1) === 'later');
  const got = lines(a.watch).map((l) => l.replace(/ x+$/, ''));
  assert.deepEqual(got.slice(0, 7), ['0', '1', '2', '3', '4', '5', '6']);
  assert.match(got[7], /^\[.+\] # 13 lines were left out here: the disk did not answer$/);
  assert.deepEqual(got.slice(8), ['later']);
});

for (const ms of [1, 60]) test(`a crash is in the file at once, after what was said before it, also when the queue is full (${ms} ms)`, async (t) => {
  const a = app(t);
  a.appLog('before');
  await nap(ms);   // on its way to the disk, or there
  a.appLog('just before');
  a.appLog('x'.repeat(a.MOST - 100)); a.appLog('no room for this');
  a.crash(new Error('on purpose'));
  // On a quick disk all of it together is over the size at which a new file is begun: then it stands in the previous one.
  const both = () => [...lines(a.app.replace('app.log', 'app.previous.log')), ...lines(a.app)];
  const got = both().filter((l) => !/^\s+at /.test(l)).map((l) => l.slice(0, 90).replace(/^\[.+?\] /, ''));
  assert.deepEqual([got[0], got[1], got.at(-1)], ['before', 'just before', 'uncaught exception: Error: on purpose']);
  assert.match(got.at(-2), /^# 1 line was left out/);
  await nap(100);
  assert.equal(both().filter((l) => /before$/.test(l)).length, 2, 'and nothing twice');
});

test('lines said just before the app quits are written, wherever the writing stood', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-logs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const wait of [0, 1, 2, 3, 5, 8]) for (const turns of [0, 1, 3, 6]) {
    const file = path.join(dir, `${wait}-${turns}.log`);
    const r = spawnSync(process.execPath, ['-e', `
      const logs = require(${JSON.stringify(path.join(SRC, 'logs.js'))}); logs.start();
      const say = (x) => logs.say(${JSON.stringify(file)}, x);
      (async () => { say('a'); say('b'); ${wait ? `await new Promise((r) => setTimeout(r, ${wait}));` : ''} for (let i = 0; i < ${turns}; i++) await new Promise(setImmediate); say('c'); process.exit(0); })();`], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(file), ['a', 'b', 'c'], `${wait} ms and ${turns} turns`);
  }
  // Electron says 'exit' on app.quit() and app.exit() alike; the log file hears it.
  assert.match(fs.readFileSync(path.join(SRC, 'logs.js'), 'utf8'), /process\.on\('exit', \(\) => \{ flush\(\)/);
});
