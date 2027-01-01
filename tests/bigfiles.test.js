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
  assert.throws(() => whole(file));
  assert.equal(asked, 2);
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
