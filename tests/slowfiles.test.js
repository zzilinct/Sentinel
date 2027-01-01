'use strict';
// Slow file work in the app's main process (desktop/src): while it waits, warnings, marks and windows stand still. Moving
// a file between drives is stood in for by two folders here and a rename that answers as Windows does across drives.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const downloads = require('../desktop/src/downloads');
const defense = require('../desktop/src/defense');

const DOWNLOADS = path.join(__dirname, '..', 'desktop', 'src', 'downloads.js');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Two folders that count as two drives until the test ends. */
function drives(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-slow-'));
  const [a, b] = ['a', 'b'].map((n) => { const d = path.join(dir, n); fs.mkdirSync(d); return d; });
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (path.dirname(from) !== path.dirname(to)) throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    return rename(from, to);
  };
  t.after(() => { fs.renameSync = rename; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  return { dir, a, b };
}
function big(file, mb) {
  const block = crypto.randomBytes(8 * 1024 * 1024);
  const fd = fs.openSync(file, 'w');
  for (let i = 0; i < mb; i += 8) fs.writeSync(fd, block);
  fs.closeSync(fd);
}
/** The longest time nothing else could run while `work` was going on. */
async function pause(work) {
  let worst = 0; let last = performance.now(); const began = last;
  const look = () => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; };
  const timer = setInterval(look, 2);
  await new Promise((r) => setTimeout(r, 20));
  try { await work(); } finally { look(); clearInterval(timer); }
  return { worst, total: performance.now() - began };
}
/** Replace one of Node's own file functions until the test ends. */
function swap(t, owner, name, make) {
  const was = owner[name];
  owner[name] = make(was.bind(owner));
  t.after(() => { owner[name] = was; });
}
function use(box) {
  const threats = [];
  defense._test.configure({ dataDir: path.join(box.dir, 'data'), quarantineDir: box.b, downloads: path.join(box.dir, 'none'), enabled: () => true, api: async () => ({ known: false }), onThreat: (x) => threats.push(x) });
  return threats;
}

test('a large file goes to quarantine on another drive and back, and the main process stays free', async (t) => {
  const box = drives(t);
  use(box);
  const file = path.join(box.a, 'large.exe');
  big(file, 512);
  const was = sha(file);
  let item;
  const away = await pause(async () => { item = await defense.stopAndQuarantine({ path: file, sha256: was, label: 'Test', gentle: true }); });
  assert.ok(item.quarantined && !fs.existsSync(file));
  const back = await pause(() => defense.restore(item.entryId));
  t.diagnostic(`512 MB: away ${away.total.toFixed(0)} ms, longest pause ${away.worst.toFixed(0)} ms; back ${back.total.toFixed(0)} ms, longest pause ${back.worst.toFixed(0)} ms`);
  assert.equal(sha(file), was);
  assert.deepEqual(fs.readdirSync(box.b), []);
  for (const [name, x] of Object.entries({ away, back })) assert.ok(x.worst < Math.max(100, x.total / 3), `${name}: stood still for ${x.worst.toFixed(0)} of ${x.total.toFixed(0)} ms`);
});

test('ended in the middle of a copy: the original is whole, nothing has the final name, and the next try works', async (t) => {
  const box = drives(t);
  for (const [from, to] of [[path.join(box.a, 'x.exe'), path.join(box.b, '1-x.exe.quarantined')], [path.join(box.b, '2-y.exe.quarantined'), path.join(box.a, 'y.exe')]]) {
    big(from, 128);
    const was = sha(from);
    // A process of its own, ended as Task Manager ends one the moment the copy is there but not yet all written.
    const r = spawnSync(process.execPath, ['-e', `
      const fs = require('fs'), path = require('path');
      const [, from, to, mod] = process.argv;
      const rename = fs.renameSync;
      fs.renameSync = (a, b) => { if (path.dirname(a) !== path.dirname(b)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); return rename(a, b); };
      require(mod).moveFile(from, to).then(() => { console.log('arrived'); });
      const look = () => { if (fs.readdirSync(path.dirname(to)).some((n) => n.endsWith('.partial'))) process.kill(process.pid, 'SIGKILL'); else setImmediate(look); };
      look();`, from, to, DOWNLOADS], { encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(r.stdout, /arrived/, r.stderr);
    assert.equal(sha(from), was, 'the original is whole');
    assert.equal(fs.existsSync(to), false, 'no half copy under the final name');
    const left = fs.readdirSync(path.dirname(to)).filter((n) => n.endsWith('.partial'));
    assert.equal(left.length, 1, 'the unfinished copy has a name nothing opens');
    await downloads.moveFile(from, to);
    assert.equal(sha(to), was);
    assert.deepEqual([fs.existsSync(from), fs.existsSync(path.join(path.dirname(to), left[0]))], [false, false]);
  }
  // What a cut-off copy left in the quarantine folder goes at the next start; nothing else does.
  for (const n of ['sentinel-0123456789abcdef.partial', '3-z.exe.quarantined', 'z.partial']) fs.writeFileSync(path.join(box.b, n), 'x');
  await downloads.clearUnfinished(box.b);
  assert.deepEqual(fs.readdirSync(box.b).sort(), ['1-x.exe.quarantined', '3-z.exe.quarantined', 'z.partial']);
});

test('a copy that fails, an original in use, and a file changed meanwhile: the original stays and no copy is left', async (t) => {
  const box = drives(t);
  const from = path.join(box.a, 'x.exe'); const to = path.join(box.b, 'x.quarantined');
  fs.writeFileSync(from, 'the original');
  const stays = async (why, text = 'the original') => {
    await assert.rejects(downloads.moveFile(from, to), why);
    assert.equal(fs.readFileSync(from, 'utf8'), text);
    assert.deepEqual(fs.readdirSync(box.b), []);
  };
  const fail = (code) => Object.assign(new Error(code), { code });
  let copy; let unlink;
  swap(t, fs.promises, 'copyFile', (was) => (a, b) => (copy ? copy(a, b, was) : was(a, b)));
  swap(t, fs.promises, 'unlink', (was) => (f) => (unlink && f === from ? unlink(f) : was(f)));
  copy = async (a, b) => { fs.writeFileSync(b, 'the o'); throw fail('ENOSPC'); };
  await stays(/ENOSPC/);
  copy = null; unlink = async () => { throw fail('EBUSY'); };
  await stays(/EBUSY/);
  unlink = null; copy = async (a, b, was) => { await was(a, b); fs.writeFileSync(from, 'saved meanwhile'); };
  await stays(/changed/, 'saved meanwhile');
  // Someone else removed the original after it was copied: the copy is the only one left, so it stays.
  copy = null; unlink = async (f) => { fs.unlinkSync(f); throw fail('ENOENT'); };
  await downloads.moveFile(from, to);
  assert.equal(fs.readFileSync(to, 'utf8'), 'saved meanwhile');
});

test('put back twice at once, and over a file saved meanwhile: one copy comes back and nothing is overwritten', async (t) => {
  const box = drives(t);
  use(box);
  const file = path.join(box.a, 'tool.exe');
  const put = async (text) => { fs.writeFileSync(file, text); return defense.stopAndQuarantine({ path: file, label: 'Test', gentle: true }); };
  const one = await put('first');
  const twice = await Promise.allSettled([defense.restore(one.entryId), defense.restore(one.entryId)]);
  assert.deepEqual(twice.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.match(twice[1].reason.message, /Nothing to restore/);
  assert.deepEqual(fs.readdirSync(box.a), ['tool.exe']);

  const two = await put('second');
  let once = true;
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => { await was(a, b); if (once) { once = false; fs.writeFileSync(file, 'a new download'); } });
  const r = await defense.restore(two.entryId);
  assert.equal(fs.readFileSync(file, 'utf8'), 'a new download');
  assert.equal(path.basename(r.path), 'tool (restored).exe');
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'second');
  assert.deepEqual(fs.readdirSync(box.b), []);
});

test('quitting waits for a file that is still being copied', async (t) => {
  const box = drives(t);
  const from = path.join(box.a, 'x.exe');
  fs.writeFileSync(from, 'x');
  assert.equal(downloads.moving(), null);
  const going = downloads.moveFile(from, path.join(box.b, 'x.quarantined'));
  await downloads.moving();
  assert.equal(fs.existsSync(from), false);
  await going;
  assert.equal(downloads.moving(), null);
  const main = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'main.js'), 'utf8');
  assert.match(main, /app\.on\('will-quit', \(event\) => \{\s+const moving = downloads\.moving\(\);\s+if \(!moving\) return;\s+event\.preventDefault\(\);\s+moving\.then\(\(\) => setImmediate\(\(\) => app\.quit\(\)\)\);/);
});

test('a day\'s downloads are looked up in a folder of thousands while the main process stays free', async (t) => {
  const { changedBetween } = require('../desktop/src/arrival');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-slow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const day = Date.UTC(2026, 11, 1) / 1000;
  const put = (name, at) => { fs.writeFileSync(path.join(dir, name), 'x'); fs.utimesSync(path.join(dir, name), at, at); };
  for (let i = 0; i < 3000; i++) put(`${String(i).padStart(4, '0')}.txt`, day + 90000);
  put('a.exe', day); put('b.zip', day + 86399); put('before.exe', day - 1); put('after.exe', day + 86400);
  fs.mkdirSync(path.join(dir, 'folder')); fs.utimesSync(path.join(dir, 'folder'), day, day);
  let found;
  const look = await pause(async () => { found = await changedBetween(dir, day * 1000, (day + 86400) * 1000); });
  t.diagnostic(`3,000 files: ${look.total.toFixed(0)} ms, longest pause ${look.worst.toFixed(0)} ms`);
  assert.deepEqual(found.map((f) => path.basename(f)), ['a.exe', 'b.zip']);
  assert.ok(look.worst < 100, `stood still for ${look.worst.toFixed(0)} ms`);
  assert.equal((await changedBetween(dir, 0, Infinity, 5)).length, 5, 'no more than asked for');
  assert.deepEqual(await changedBetween(path.join(dir, 'none'), 0, Infinity), []);
  // The one who asks (main.js) lists nothing itself.
  const main = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'main.js'), 'utf8');
  const from = main.indexOf('async function checkDownloadsFrom');
  const body = main.slice(from, main.indexOf('\n}', from));
  assert.match(body, /await arrival\.changedBetween\(/);
  assert.doesNotMatch(body, /Sync\(/);
});

/** The file in folder a, a stand-in for the program running from it (its file then cannot be deleted), and who ends it. */
function program(t, box, { guard = true } = {}) {
  const file = path.join(box.a, 'tool.exe');
  fs.writeFileSync(file, 'MZ harmless');
  const p = { file, running: null, ends: [], tries: 0, started: 0, start() { p.running = 100 + ++p.started; } };
  const threats = [];
  defense._test.configure({ dataDir: path.join(box.dir, 'data'), quarantineDir: box.b, downloads: path.join(box.dir, 'none'), enabled: () => true, api: async () => ({ known: false }), onThreat: (x) => threats.push(x),
    endRunning: async (i) => {
      if (!guard) return null;
      p.ends.push(i.pid || 0);
      const was = p.running; p.running = null;
      return { found: was ? 1 : 0, ended: was ? [{ pid: was, name: 'tool.exe' }] : [], failed: [], left: [], ageMs: 1, ranMs: 1 };
    } });
  p.threats = threats;
  swap(t, fs.promises, 'unlink', (was) => async (f) => { if (f === file) { p.tries++; if (p.running) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); } return was(f); });
  return p;
}

test('a second request during a move is acted on', async (t) => {
  const box = drives(t);
  const p = program(t, box);
  let second = null;
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => { await was(a, b); if (!second) { p.start(); second = defense.stopAndQuarantine({ path: p.file, label: 'Test', pid: p.running, start: '1' }); await new Promise((r) => setTimeout(r, 20)); } });
  const first = defense.stopAndQuarantine({ path: p.file, label: 'Test' });
  assert.deepEqual(defense.responding(p.file), { gentle: false });
  const one = await first;
  assert.equal(await second, one, 'one response');
  assert.equal(p.running, null);
  assert.equal(p.tries, 1, 'the first try went through');
  assert.ok(one.quarantined && !fs.existsSync(p.file));
  assert.deepEqual(one.actions.map((a) => a.did), ['ended process', 'quarantined']);
  assert.equal(p.threats.length, 1, 'one message');
  assert.equal(defense.responding(p.file), null);
});

test('a start between two tries of a move does not stop it', async (t) => {
  const box = drives(t);
  const p = program(t, box);
  // It starts again during each of the first two copies and nobody says so.
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => { await was(a, b); if (p.started < 2) p.start(); });
  const r = await defense.stopAndQuarantine({ path: p.file, label: 'Test' });
  assert.ok(r.quarantined && !fs.existsSync(p.file), JSON.stringify(r.actions));
  assert.equal(p.running, null);
  assert.deepEqual(r.actions.map((a) => a.did), ['ended process', 'ended process', 'quarantined']);
  assert.deepEqual(r.stopped.ended.map((x) => x.pid), [101, 102]);
});

test('a request with proof joins a move that began with a doubt, and the file goes even if that one left it', async (t) => {
  const box = drives(t);
  const p = program(t, box);
  let second = null;
  // Started and in use when the gentle one tries to remove it; the proof comes right after.
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => { await was(a, b); if (!second) p.start(); });
  swap(t, fs.promises, 'unlink', (was) => async (f) => { try { return await was(f); } catch (err) { if (!second && f === p.file) second = defense.stopAndQuarantine({ path: p.file, label: 'Test', pid: p.running, start: '1' }); throw err; } });
  const first = await defense.stopAndQuarantine({ path: p.file, label: 'Test', badge: 'orange', gentle: true });
  assert.ok(!first.quarantined, 'a doubt ends nothing');
  const two = await second;
  assert.ok(two.quarantined && !fs.existsSync(p.file), JSON.stringify(two.actions));
  assert.equal(p.running, null);
});

test('a second press while a download is being moved, by the first or by Defense, is told where it went', async (t) => {
  const box = drives(t);
  use(box);
  downloads._test.configure({ quarantineDir: box.b });
  const put = (id) => { const file = path.join(box.a, `${id}.exe`); fs.writeFileSync(file, id); downloads._test.list({ id, path: file, badge: 'red', sha256: sha(file) }); return file; };
  let during = null;
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => { await was(a, b); const f = during; during = null; if (f) { f(); await new Promise((r) => setTimeout(r, 30)); } });
  const one = put('one'); let second;
  during = () => { second = downloads.quarantine('one'); };
  const first = await downloads.quarantine('one');
  assert.deepEqual(await second, { ...first, already: true }, 'the same answer, and not counted twice');
  assert.ok(first.ok && !fs.existsSync(one) && fs.existsSync(first.movedTo));
  // Defense is at work on it: pressed during its move, and once more after it.
  const two = put('two'); let press;
  during = () => { press = downloads.quarantine('two'); };
  const item = await defense.stopAndQuarantine({ path: two, label: 'Test', gentle: true });
  assert.deepEqual(await press, { ok: true, movedTo: item.quarantined, already: true });
  assert.deepEqual(await downloads.quarantine('two'), { ok: true, movedTo: item.quarantined, already: true });
  // Put back: it is there again, and a press moves it.
  await defense.restore(item.entryId);
  const again = await downloads.quarantine('two');
  assert.ok(!again.already && !fs.existsSync(two) && fs.existsSync(again.movedTo));
  // Gone for another reason is still said.
  fs.unlinkSync(put('three'));
  await assert.rejects(downloads.quarantine('three'), /changed or gone/);
});

/** Defense started as the app starts it, with its folders inside the box and this as its log. */
function startWith(t, box, ledger) {
  const data = path.join(box.dir, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'defense.json'), JSON.stringify(ledger));
  const env = { APPDATA: process.env.APPDATA, ProgramData: process.env.ProgramData };
  for (const k of Object.keys(env)) process.env[k] = path.join(box.dir, 'none');
  const threats = [];
  t.after(() => { defense.stop(); Object.assign(process.env, env); });
  defense.init({ dataDir: data, quarantineDir: box.b, downloads: path.join(box.dir, 'none'), desktop: path.join(box.dir, 'none'), enabled: () => true, api: async () => ({ known: false }), onThreat: (x) => threats.push(x),
    endRunning: async () => ({ found: 0, ended: [], failed: [], left: [], ageMs: 0, ranMs: 0 }) });
  return threats;
}
const started = { skip: process.platform !== 'win32' };
async function until(f) { for (let i = 0; i < 1000 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); }

test('a response that was cut off is finished at the next start, on the same line', started, async (t) => {
  const box = drives(t);
  const at = (n, text) => { const f = path.join(box.a, n); fs.writeFileSync(f, text); return f; };
  const line = (id, file, more) => ({ id, at: Date.now() - 60000, kind: 'threat', path: file, name: path.basename(file), badge: 'red', label: 'Test', how: 'arrived', sha256: sha(file), actions: [{ did: 'detected', detail: 'responding' }], ...more });
  const whole = at('whole.exe', 'MZ harmless');
  const asked = at('asked.exe', 'MZ asked');
  const other = at('other.exe', 'MZ before');
  const mine = at('mine.exe', 'MZ mine');
  const done = at('done.exe', 'MZ done');
  // A doubt, and a decision of two months ago: looked at again, and found harmless.
  const doubt = at('doubt.exe', 'MZ doubt'), old = at('old.exe', 'MZ old');
  const lines = [line('1', whole), line('2', asked, { actions: [{ did: 'asked', detail: 'You decide' }] }), line('3', other), line('4', mine), line('7', doubt, { gentle: true }), line('8', old, { at: Date.now() - 60 * 864e5 }), line('5', done, { actions: [{ did: 'could not quarantine', detail: 'In use' }] }),
    { id: '6', at: 1, kind: 'restored', restored: 1, sha256: sha(mine), path: mine, name: 'mine.exe' }];
  fs.writeFileSync(other, 'another file by now');
  const threats = startWith(t, box, lines);
  const of = (id) => defense.ledger().find((e) => e.id === id);
  await until(() => ['7', '8'].every((id) => of(id).actions[0].did === 'left in place') && of('4').actions[0].did === 'left in place' && of('1').quarantined && of('2').quarantined);
  for (const [id, file] of [['1', whole], ['2', asked]]) {
    assert.ok(!fs.existsSync(file) && fs.existsSync(of(id).quarantined), file);
    assert.deepEqual(of(id).actions.map((a) => a.did), ['quarantined']);
  }
  assert.equal(threats.length, 2, 'the person is told now');
  assert.deepEqual([other, mine, done, doubt, old].map((f) => fs.existsSync(f)), [true, true, true, true, true]);
  assert.deepEqual([of('3').actions[0].did, of('5').actions[0].did], ['left in place', 'could not quarantine']);
});

test('a Put back that was cut off leaves nothing in the person\'s folder after the next start, and nothing else is touched', started, async (t) => {
  const box = drives(t);
  const line = (id, name, more) => ({ id, at: 1, kind: 'threat', path: path.join(box.a, name), name, label: 'Test', quarantined: path.join(box.b, `${id}-${name}.quarantined`), actions: [{ did: 'quarantined' }], ...more });
  const part = (name) => path.join(box.a, `sentinel-${crypto.createHash('sha256').update(path.join(box.a, name)).digest('hex').slice(0, 16)}.partial`);
  fs.writeFileSync(path.join(box.a, 'two.exe'), 'saved there since');
  const ours = [part('one.exe'), part('two (restored).exe')];
  const theirs = [part('back.exe'), path.join(box.a, 'sentinel-0123456789abcdef.partial'), path.join(box.a, 'film.partial'), path.join(box.a, 'two.exe')];
  for (const f of [...ours, ...theirs.slice(0, 3), path.join(box.b, '1-one.exe.quarantined')]) fs.writeFileSync(f, 'x');
  startWith(t, box, [line('1', 'one.exe'), line('2', 'two.exe'), line('3', 'back.exe', { restored: 1 })]);
  await defense.restore('1');   // waits for the clearing
  assert.deepEqual(ours.map((f) => fs.existsSync(f)), [false, false]);
  assert.deepEqual(theirs.map((f) => fs.existsSync(f)), [true, true, true, true]);
  assert.ok(fs.existsSync(path.join(box.a, 'one.exe')));
});

test('a file that came to the same place during a response is not taken for the one that was judged', async (t) => {
  const box = drives(t);
  const p = program(t, box);
  // The first try finds the file in use; then an update takes its place, and it is started.
  let updated = false;
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => {
    await was(a, b);
    if (updated) return;
    updated = true;
    assert.deepEqual(defense.responding(p.file), { gentle: false }, 'still the same one');
    fs.writeFileSync(p.file, 'MZ another program, put there by its updater');
    p.start();
    p.ends.length = 0;
    assert.equal(defense.responding(p.file), null, 'this one is looked at as any other');
  });
  const r = await defense.stopAndQuarantine({ path: p.file, label: 'Test' });
  assert.deepEqual([r.quarantined, p.ends, p.running], [undefined, [], 101], 'it was never ended');
  assert.equal(fs.readFileSync(p.file, 'utf8'), 'MZ another program, put there by its updater');
  // Something against the new one, while the old one's response is going on, is about the new one.
  updated = false;
  const second = [];
  fs.writeFileSync(p.file, 'MZ one'); p.running = null;
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => { await was(a, b); if (!second.length) second.push(defense.stopAndQuarantine({ path: p.file, label: 'Test', pid: p.running, start: '1' })); });
  await defense.stopAndQuarantine({ path: p.file, label: 'Test' });
  const two = await second[0];
  assert.ok(two.quarantined && !fs.existsSync(p.file));
  assert.match(fs.readFileSync(two.quarantined, 'utf8'), /another program/);
});

test('asked to quarantine a startup program while another guard is at it: what starts it goes too, on one line', started, async (t) => {
  const box = drives(t);
  const file = path.join(box.a, 'tool.exe');
  fs.writeFileSync(file, 'MZ harmless');
  let runKeys = 0;
  // Only looked up: no such value is there, and the second look says so.
  const entry = `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    Sentinel-test-not-there    REG_SZ    "${file}"`;
  defense._test.configure({ dataDir: path.join(box.dir, 'data'), quarantineDir: box.b, downloads: path.join(box.dir, 'none'), desktop: path.join(box.dir, 'none'), enabled: () => true, api: async () => ({ known: false }), onThreat: () => {},
    endRunning: async () => ({ found: 0, ended: [], failed: [], left: [], ageMs: 0, ranMs: 0 }), readRunKeys: async () => [runKeys++ ? 'HKEY_CURRENT_USER' : entry] });
  const id = defense.note({ kind: 'suspect', path: file, name: 'tool.exe', badge: 'orange', label: 'Test', sha256: sha(file), actions: [] });
  let asked = null;
  swap(t, fs.promises, 'copyFile', (was) => async (a, b) => { await was(a, b); if (!asked) { asked = defense.act(id); await new Promise((r) => setTimeout(r, 50)); } });
  const other = await defense.stopAndQuarantine({ path: file, label: 'Test', how: 'what it did' });
  assert.deepEqual(await asked, { ok: true, quarantined: true });
  const line = defense.ledger().find((e) => e.id === id);
  assert.deepEqual([line.kind, line.quarantined, line.actions[0].did], ['threat', other.quarantined, 'quarantined at your request']);
  assert.equal(line.actions.find((a) => a.undo).undo.name, 'Sentinel-test-not-there');
  assert.equal(defense.ledger().filter((e) => e.quarantined).length, 1, 'put back from one line');
});

test('two lines about one file, both pressed at once: one of them knows where it is and what to put back', started, async (t) => {
  const box = drives(t);
  const file = path.join(box.a, 'tool.exe');
  fs.writeFileSync(file, 'MZ harmless');
  let looked = 0;
  const entry = `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    Sentinel-test-not-there    REG_SZ    "${file}"`;
  defense._test.configure({ dataDir: path.join(box.dir, 'data'), quarantineDir: box.b, downloads: path.join(box.dir, 'none'), desktop: path.join(box.dir, 'none'), enabled: () => true, api: async () => ({ known: false }), onThreat: () => {},
    endRunning: async () => ({ found: 0, ended: [], failed: [], left: [], ageMs: 0, ranMs: 0 }), readRunKeys: async () => [looked++ ? 'HKEY_CURRENT_USER' : entry] });
  const ids = ['HKCU Run\\Tool', 'Task Tool'].map((where) => defense.note({ kind: 'suspect', path: file, name: 'tool.exe', badge: 'orange', label: 'Test', how: `startup entry ${where}`, sha256: sha(file), actions: [] }));
  assert.deepEqual(await Promise.all(ids.map((id) => defense.act(id))), [{ ok: true, quarantined: true }, { ok: true, quarantined: true }]);
  const lines = ids.map((id) => defense.ledger().find((e) => e.id === id));
  assert.deepEqual(lines.map((e) => e.kind), ['threat', 'threat']);
  const back = lines.filter((e) => e.quarantined);
  assert.equal(back.length, 1);
  assert.ok(fs.existsSync(back[0].quarantined) && !fs.existsSync(file));
  assert.deepEqual(lines.map((e) => e.actions.filter((a) => a.undo).length), lines.map((e) => (e === back[0] ? 1 : 0)), 'all of it on that one line');
});
