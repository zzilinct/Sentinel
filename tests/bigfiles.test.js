'use strict';
// Files over 25 MB, read between their ends too (server/lib/scan/filescan.js, `whole`). Every file here is made up: zeros
// with a header and a few inert words in them. Nothing is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
require('../desktop/scripts/sync-shared');
const downloads = require('../desktop/src/downloads');
const windows = require('../desktop/src/windows-scan');
const { scanFile, scanPath, MAX_FILE_BYTES, END_BYTES } = require('../server/lib/scan/filescan');

const MB = 1024 * 1024;
const MIDDLE = 15 * MB;
const STORES = ['\\Default\\Login Data', 'wallet.dat', '\\Telegram Desktop\\tdata'].join(' | ');
const OLE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const list = { lookupHash: () => null };

/** A made-up file of `mb` MB: its first bytes, and words at places in it. */
function made(t, name, head, words = [], mb = 30) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-bigfiles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const file = path.join(dir, name);
  const fd = fs.openSync(file, 'w');
  fs.ftruncateSync(fd, mb * MB);
  fs.writeSync(fd, Buffer.from(head), 0, head.length, 0);
  for (const [at, word] of words) { const b = Buffer.from(word); fs.writeSync(fd, b, 0, b.length, at); }
  fs.closeSync(fd);
  return file;
}
const points = (report) => Object.fromEntries(report.checks.map((c) => [c.id, [c.status, c.points]]));
const whole = (file, more) => scanPath(file, path.basename(file), { ...list, whole: true, ...more });

test('a large file read between its ends gets the answer it would get as a small one', (t) => {
  const cases = [
    ['setup.exe', 'MZ inert', [[MIDDLE, STORES]], 'F07', 'fail'],
    ['form.pdf', '%PDF-1.7', [[MIDDLE, '<</S /Launch /F(x)>>']], 'F10', 'fail'],
    ['paper.pdf', '%PDF-1.7', [[MIDDLE, '<</S /JavaScript /JS (x)>>']], 'F10', 'warn'],
    ['order.doc', OLE, [[MIDDLE, '_VBA_PROJECT'], [MIDDLE + 6 * MB, 'Document_Open']], 'F09', 'fail'],
    ['holiday.mp4', '\0\0\0 ftypmp42', [], 'F02', 'pass']
  ];
  for (const [name, head, words, id, status] of cases) {
    const file = made(t, name, head, words);
    const report = whole(file);
    assert.equal(report.part, undefined, `${name}: every byte was read`);
    assert.equal(points(report)[id][0], status, name);
    const small = points(scanFile(fs.readFileSync(file), name, list));
    assert.deepEqual(points(report), small, name);
  }
});

test('a word across the edge of two pieces is found, wherever the edge is', (t) => {
  for (const at of [END_BYTES - 6, END_BYTES - 4096 + 4 * MB - 6, END_BYTES - 4096 + 4 * MB - 4096 - 6, 30 * MB - END_BYTES - 6]) {
    const file = made(t, 'setup.exe', 'MZ inert', [[at, STORES]]);
    assert.equal(points(whole(file)).F07[0], 'fail', `at ${at}`);
  }
});

test('signs that only count together make no mark from the middle of a large program: browsers hold them', (t) => {
  const calls = 'VirtualAllocEx WriteProcessMemory CreateRemoteThread';
  const f07 = (at, words) => points(whole(made(t, 'browser.exe', 'MZ inert', [[at, words]]))).F07;
  assert.deepEqual(f07(64, calls), ['warn', 22], 'at the start, as before');
  assert.deepEqual(f07(MIDDLE, calls), ['pass', 0]);
  // A browser that takes over another one's passwords: two stores, and those calls for its own walls.
  const two = `${calls} \\Default\\Login Data wallet.dat`;
  assert.deepEqual(f07(64, two), ['fail', 70], 'at the start, as before');
  assert.deepEqual(f07(MIDDLE, two), ['pass', 0]);
  // Chrome and Edge: the calls for shortcuts, the word keystroke, and the names of keys.
  const keys = 'GetAsyncKeyState keystroke [Enter]';
  assert.deepEqual(f07(64, keys), ['fail', 40], 'at the start, as before');
  assert.deepEqual(f07(MIDDLE, keys), ['pass', 0]);
  const pdf = made(t, 'form.pdf', '%PDF-1.7 /OpenAction', [[MIDDLE, '/S /JavaScript']]);
  assert.equal(downloads.summarize(whole(pdf), null).badge, null);
});

test('a large installer package is known as one when it is read whole, and a VBA project in its middle still speaks', (t) => {
  // Its directory in the middle, as the header says: the kind of file, and the names of its parts.
  const sector = MIDDLE / 512 - 1;
  const head = Buffer.alloc(512);
  OLE.copy(head);
  head.writeUInt16LE(9, 30);
  head.writeUInt32LE(sector, 48);
  const kind = (code) => [MIDDLE + 80, Buffer.from(code, 'hex')];
  const installer = kind('84100c0000000000c000000000000046');
  const packed = [[MIDDLE + 6 * MB, 'macros/ ShellExecuteW'], [20000, 'vBa\0']];
  const f09 = (...words) => { const r = whole(made(t, 'setup.msi', head, words)); assert.equal(r.part, undefined); return points(r).F09; };
  assert.deepEqual(f09(installer, ...packed), ['pass', 0]);
  assert.deepEqual(f09(kind('0609020000000000c000000000000046'), ...packed), ['fail', 36], 'an Office file called .msi');
  assert.deepEqual(f09(installer, [MIDDLE + 128, Buffer.from('_VBA_PROJECT', 'utf16le')], [MIDDLE + 6 * MB, 'Document_Open']), ['fail', 55]);
});

test('what was not read is still called that', (t) => {
  const file = made(t, 'setup.exe', 'MZ inert', [[MIDDLE, STORES]]);
  assert.equal(whole(file, { middleMs: -1 }).part, true, 'no time left');
  assert.equal(scanPath(file, 'setup.exe', list).part, true, 'not asked to');
  assert.equal(whole(made(t, 'photos.zip', 'PK\x03\x04')).part, true, 'an archive');
  assert.equal(whole(made(t, 'tool.cmd', 'rem notes')).part, true, 'a script');
});

test('a large file that is deleted meanwhile is not read on', (t) => {
  const file = made(t, 'setup.exe', 'MZ inert', [], 60);
  const stat = fs.statSync;
  let asked = 0;
  t.after(() => { fs.statSync = stat; });
  fs.statSync = (f, ...rest) => { if (f === file && ++asked === 2) fs.rmSync(file); return stat(f, ...rest); };
  assert.equal(whole(file).part, true);
  assert.equal(asked, 2);
});

test('a sign found in the middle before the time was up, or before the file could not be read on, still counts', (t) => {
  const file = made(t, 'setup.exe', 'MZ inert', [[9 * MB, STORES]], 60);
  const now = Date.now;
  let asked = 0;
  t.after(() => { Date.now = now; });
  Date.now = () => now() + (++asked > 3 ? 21000 : 0);   // the start, then once a piece
  const late = whole(file);
  Date.now = now;
  assert.deepEqual([points(late).F07[0], late.part], ['fail', true]);
  const read = fs.readSync;
  t.after(() => { fs.readSync = read; });
  fs.readSync = (fd, to, from, length, at) => { if (at > 20 * MB && at < 40 * MB) throw new Error('EIO'); return read(fd, to, from, length, at); };
  const torn = whole(file);
  fs.readSync = read;
  assert.deepEqual([points(torn).F07[0], torn.part], ['fail', true]);
});

test('two words of one sign far apart on a line are found as before, in a small file and at the ends of a large one', (t) => {
  const words = `\\Cookies ${'x'.repeat(1500)} chrome | wallet.dat | \\Default\\Login Data`;
  const small = scanFile(Buffer.from(`MZ inert ${words}`), 'setup.exe', list);
  assert.deepEqual(points(small).F07, ['fail', 70]);
  const file = made(t, 'setup.exe', 'MZ inert', [[1000, words]]);
  assert.deepEqual(points(whole(file)).F07, ['fail', 70]);
  assert.deepEqual(points(scanPath(file, 'setup.exe', list)).F07, ['fail', 70]);
});

test('a large file of a kind the checks do not know stays read in part; a film, a picture or a text does not', (t) => {
  const part = (name, head) => whole(made(t, name, head)).part === true;
  for (const ext of ['vhd', 'vhdx', 'dmg', 'wim', 'tar.zst', 'lzh', 'img', 'msg', 'xml', 'dat']) assert.ok(part(`backup.${ext}`, '\x01\x02unknown'), ext);
  // A disk image can begin with anything, also with what a film, a text or a program begins with.
  for (const head of ['\0\0\0 ftypmp42', 'RIFF1234AVI ', 'x'.repeat(4096), 'MZ inert', '%PDF-1.7']) assert.ok(part('disk.vhd', head), head.slice(0, 12));
  assert.ok(part('film.mp4', '\x01\x02unknown'), 'a film by its name alone');
  assert.ok(part('notes', 'x'.repeat(4096)), 'a text without an ending');
  for (const [name, head] of [['film.mp4', '\0\0\0 ftypmp42'], ['film.mkv', Buffer.from('1a45dfa3', 'hex')], ['song.mp3', 'ID3\x04'], ['photo.jpg', Buffer.from('ffd8ffe0', 'hex')], ['numbers.csv', 'a,b\n'.repeat(1024)]]) assert.ok(!part(name, head), name);
});

test('should the whole read fail, the answer from the two ends stands', async (t) => {
  const file = made(t, 'setup.exe', 'MZ inert', [[1000, STORES]]);
  const { Worker } = require('node:worker_threads');
  const emit = Worker.prototype.emit;
  t.after(() => { Worker.prototype.emit = emit; });
  let first = true;
  Worker.prototype.emit = function (name, m, ...rest) { if (name === 'message' && first) { first = false; return emit.call(this, name, { error: 'out of reach' }, ...rest); } return emit.call(this, name, m, ...rest); };
  const report = await downloads.analyze(file, 'setup.exe', null, true);
  assert.ok(report.part && points(report).F07[0] === 'fail');
});

test('a small file whose check fails is not checked a second time', async (t) => {
  const file = made(t, 'small.exe', 'MZ inert');
  fs.truncateSync(file, 1000);
  const { Worker } = require('node:worker_threads');
  const emit = Worker.prototype.emit;
  t.after(() => { Worker.prototype.emit = emit; });
  let runs = 0;
  Worker.prototype.emit = function (name, m, ...rest) { if (name === 'message') { runs++; return emit.call(this, name, { error: 'out of reach' }, ...rest); } return emit.call(this, name, m, ...rest); };
  await assert.rejects(downloads.analyze(file, 'small.exe', null, true));
  assert.equal(runs, 1);
});

test('the list of downloads says when Windows was not asked', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'assets', 'js', 'app', 'settings.js'), 'utf8').replace(/\r\n/g, '\n');
  const row = new Function('esc', 'ICON', 'bytes', 'ago', `${/  function downloadRow\(d\) \{\n[^]*?\n  \}\n/.exec(source)[0]}; return downloadRow;`)(String, { file: '' }, String, String);
  const clean = { id: '1', name: 'Setup.exe', size: 1, read: 1, badge: null, looked: 'all', label: 'No threats found' };
  const large = downloads.summarize({ checks: [], evidence: {}, size: 40 * MB }, null, { system: 'large' });
  assert.match(row({ ...clean, ...large }), /No threats found\. Windows' own virus check is only asked about files up to 25 MB/);
  assert.doesNotMatch(row({ ...clean, reason: 'small print' }), /small print/);
});

test('memory stays flat however large the file is', (t) => {
  const file = made(t, 'setup.exe', 'MZ inert', [[MIDDLE, STORES]], 800);
  const r = spawnSync(process.execPath, ['-e', `
    const { scanPath } = require(process.argv[1]);
    const r = scanPath(process.argv[2], 'setup.exe', { lookupHash: () => null, whole: true });
    console.log(JSON.stringify([Boolean(r.part), process.resourceUsage().maxRSS / 1024]));`, path.join(__dirname, '..', 'server', 'lib', 'scan', 'filescan.js'), file], { encoding: 'utf8' });
  const [part, mb] = JSON.parse(r.stdout);
  t.diagnostic(`800 MB read, at most ${Math.round(mb)} MB of memory`);
  assert.equal(part, false);
  assert.ok(mb < 400, `${mb} MB`);
});

test('a new large download is read whole on the worker, and the answer says that Windows was not asked', async (t) => {
  const items = [];
  const told = [];
  t.after(() => downloads._test.configure(null));
  downloads._test.configure({ api: async () => ({ known: false }), onChecked: (i) => items.push(i), onThreat: (i) => told.push(i), log: () => {}, systemScan: async () => 'large' });
  const scan = (file) => downloads._test.scan(file, fs.statSync(file));
  await scan(made(t, 'Setup.exe', 'MZ inert'));
  assert.deepEqual([items[0].label, items[0].looked, items[0].read], ['No threats found', 'all', 1]);
  assert.match(items[0].reason, /Windows' own virus check is only asked about files up to 25 MB/);
  await scan(made(t, 'Other.exe', 'MZ inert', [[MIDDLE, STORES]]));
  assert.ok(items[1].badge && told.length === 1, 'what is in the middle is found');
  await scan(made(t, 'Photos.zip', 'PK\x03\x04'));
  assert.deepEqual([items[2].label, items[2].read], ['Partly checked', END_BYTES * 2 / (30 * MB)]);
  // Defense looks at every running program when the app starts: it reads the ends, as before.
  const file = made(t, 'running.exe', 'MZ inert', [[MIDDLE, STORES]]);
  const quick = await downloads.assess(file, fs.statSync(file), await downloads.hashStream(file), { api: async () => ({ known: false }) });
  assert.deepEqual([quick.summary.badge, quick.summary.looked], [null, 'part']);
});

test('Windows is not asked about a file too large for its check, and that is not called skipped', { skip: process.platform !== 'win32' }, async () => {
  assert.equal(await windows.check('C:\\none\\setup.exe', '0'.repeat(64), MAX_FILE_BYTES + 1), 'large');
});
