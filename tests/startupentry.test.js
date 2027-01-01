'use strict';
// What a startup entry really runs (desktop/src/startupentry.js), and what Defense makes of it. The disk is a list of
// paths here, except in the last tests, which use harmless files in a temporary folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('../desktop/scripts/sync-shared.js');
const startupentry = require('../desktop/src/startupentry.js');
const defense = require('../desktop/src/defense.js');
const { fakeStealerExe } = require('./fixtures.js');

const windows = { skip: process.platform !== 'win32' };
const L = 'C:\\Users\\ana\\AppData\\Local';
const R = 'C:\\Users\\ana\\AppData\\Roaming';
const PF = 'C:\\Program Files';
const PF86 = 'C:\\Program Files (x86)';
const S32 = 'C:\\Windows\\System32';
const env = { LOCALAPPDATA: L, APPDATA: R, ProgramFiles: PF, 'ProgramFiles(x86)': PF86, windir: 'C:\\Windows', SystemRoot: 'C:\\Windows', Path: `${S32};C:\\Windows;${L}\\Microsoft\\WindowsApps` };
const SYSTEM = ['rundll32', 'wscript', 'cmd', 'mshta', 'SecurityHealthSystray', 'RtkAudUService64'].map((n) => `${S32}\\${n}.exe`).concat(`${S32}\\WindowsPowerShell\\v1.0\\powershell.exe`, 'C:\\Windows\\explorer.exe');

/** A reader over a made-up disk. `open`: folders this user may write to. `links`: a path that really lies elsewhere. */
function disk(there, { open = [], links = {}, shortcuts = {}, ...over } = {}) {
  const low = new Set([...SYSTEM, ...there, ...Object.keys(shortcuts)].map((f) => f.toLowerCase()));
  const r = startupentry.reader({
    roots: { windows: 'C:\\Windows', programs: [PF, PF86] }, env,
    isFile: async (f) => low.has(path.win32.normalize(f).toLowerCase()),
    real: async (f) => links[f] || f,
    canWrite: async (d) => open.some((o) => o.toLowerCase() === d.toLowerCase()),
    readShortcut: (f) => shortcuts[f], ...over
  });
  return (cmd) => r.files(cmd);
}

test('programs that commonly start with Windows: one in the person\'s own folders is read, the machine\'s own are not', async () => {
  // [entry, the files Defense reads for it]
  const common = [
    [`"${L}\\Microsoft\\OneDrive\\OneDrive.exe" /background`, [`${L}\\Microsoft\\OneDrive\\OneDrive.exe`]],
    [`${L}\\Discord\\Update.exe --processStart Discord.exe`, [`${L}\\Discord\\Update.exe`]],
    [`"${L}\\Microsoft\\Teams\\Update.exe" --processStart "Teams.exe" --process-start-args "--system-initiated"`, [`${L}\\Microsoft\\Teams\\Update.exe`]],
    [`"${L}\\slack\\slack.exe" --process-start-args --startup`, [`${L}\\slack\\slack.exe`]],
    [`"${R}\\Spotify\\Spotify.exe" --autostart --minimized`, [`${R}\\Spotify\\Spotify.exe`]],
    [`"${R}\\Zoom\\bin\\Zoom.exe" --background`, [`${R}\\Zoom\\bin\\Zoom.exe`]],
    [`"${L}\\Programs\\Microsoft VS Code\\Code.exe" --startup`, [`${L}\\Programs\\Microsoft VS Code\\Code.exe`]],
    [`"${L}\\Google\\Update\\1.3.36.372\\GoogleUpdateCore.exe"`, [`${L}\\Google\\Update\\1.3.36.372\\GoogleUpdateCore.exe`]],
    [`${S32}\\SecurityHealthSystray.exe`, []],
    [`"${S32}\\RtkAudUService64.exe" -background`, []],
    [`${S32}\\rundll32.exe ${S32}\\LogiLDA.dll,LogiFetch`, []],
    [`rundll32.exe "${PF}\\NVIDIA Corporation\\NvContainer\\nvstart.dll",Start`, []],
    [`${PF}\\Elgato\\StreamDeck\\StreamDeck.exe --runinbk`, []],
    [`"${PF86}\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe" -silent`, []],
    [`"${PF86}\\Microsoft\\Edge\\Application\\msedge.exe" --no-startup-window --win-session-start`, []],
    [`"${PF}\\Google\\Drive File Stream\\90.0\\GoogleDriveFS.exe" --startup_mode`, []],
    [`"${PF}\\Logi\\LogiBolt\\LogiBolt.exe" --startup`, []],
    ['%windir%\\system32\\SecurityHealthSystray.exe', []],
    [`${S32}\\cmd.exe /q /c rmdir /s /q "${L}\\Microsoft\\OneDrive\\24.1"`, []]
  ];
  const there = common.map(([cmd, want]) => want[0] || (/^"?([A-Z]:\\.*?\.exe)/.exec(cmd) || [])[1]).filter(Boolean).concat(`${S32}\\LogiLDA.dll`, `${PF}\\NVIDIA Corporation\\NvContainer\\nvstart.dll`);
  const files = disk(there);
  for (const [cmd, want] of common) assert.deepEqual(await files(cmd), want, cmd);
  // A launcher whose installer lets every user write to its folder is read like any other program there.
  const steam = `${PF86}\\Steam\\steam.exe`;
  assert.deepEqual(await disk([steam], { open: [`${PF86}\\Steam`] })(`"${steam}" -silent`), [steam]);
});

test('a folder that only has the name of a system folder is not one', async () => {
  for (const f of ['C:\\Users\\ana\\windows\\tool.exe', 'D:\\Program Files\\Tool\\tool.exe', 'C:\\Program Files Extra\\tool.exe', `${R}\\Program Files\\tool.exe`, 'C:\\WindowsOld\\tool.exe']) {
    assert.deepEqual(await disk([f])(`"${f}"`), [f]);
  }
  const up = `${PF}\\..\\Users\\ana\\tool.exe`;
  assert.deepEqual(await disk(['C:\\Users\\ana\\tool.exe'])(`"${up}"`), ['C:\\Users\\ana\\tool.exe'], 'a way out of it again');
  const link = `${PF}\\Tool\\tool.exe`;
  assert.deepEqual(await disk([link], { links: { [link]: 'C:\\Users\\ana\\tool.exe' } })(`"${link}"`), [link], 'a junction that leads elsewhere');
});

test('under Windows and Program Files, a folder any user can write to is read', async () => {
  for (const f of ['C:\\Windows\\Temp\\tool.exe', 'C:\\Windows\\Tasks\\tool.exe', `${S32}\\spool\\drivers\\color\\tool.exe`, 'C:\\Windows\\Temp\\new\\tool.exe']) assert.deepEqual(await disk([f])(f), [f]);
  const f = `${PF}\\Shared\\tool.exe`;
  assert.deepEqual(await disk([f])(`"${f}"`), []);
  assert.deepEqual(await disk([f], { open: [`${PF}\\Shared`] })(`"${f}"`), [f]);
  assert.deepEqual(await disk([f], { open: [`${PF}\\Shared`, S32] })(`"${f}"`), [], 'an administrator can write everywhere: that says nothing');
});

test('what a program of Windows is told to open is read, not only the program', async () => {
  const s = `${R}\\My notes\\start.vbs`; const d = `${L}\\Tool\\helper.dll`; const e = `${L}\\Tool\\tool.exe`; const p = `${L}\\Tool\\backup.ps1`;
  const files = disk([s, d, e, p, `${PF}\\Java\\bin\\javaw.exe`, `${L}\\Tool\\app.jar`, `${L}\\Tool\\wscript.exe`]);
  assert.deepEqual(await files(`${S32}\\wscript.exe "${s}"`), [s]);
  assert.deepEqual(await files(`wscript ${s} //B`), [s], 'spaces without quotes, and a bare name');
  assert.deepEqual(await files(`rundll32.exe ${d},Start`), [d]);
  assert.deepEqual(await files('wscript.exe "%APPDATA%\\My notes\\start.vbs"'), [s]);
  assert.deepEqual(await files('powershell -File "$env:LOCALAPPDATA\\Tool\\backup.ps1"'), [p]);
  assert.deepEqual(await files(`cmd.exe /c start "" "${e}"`), [e]);
  assert.deepEqual(await files(`explorer.exe ${e}`), [e]);
  assert.deepEqual(await files(`"${PF}\\Java\\bin\\javaw.exe" -jar ${L}\\Tool\\app.jar`), [`${L}\\Tool\\app.jar`]);
  assert.deepEqual(await files(`"${L}\\Tool\\wscript.exe" "${s}"`), [`${L}\\Tool\\wscript.exe`, s], 'a copy of a script host: both');
  assert.deepEqual(await files(`"${e}" "${d}"`), [e], 'an ordinary program\'s own arguments are its own business');
  assert.deepEqual(await files('mshta.exe https://example.com/page'), [], 'no file, nothing to read');
  assert.deepEqual(await files(`wscript.exe "${R}\\gone.vbs"`), []);
});

test('a path with spaces and no quotes is read the way Windows does', async () => {
  const f = `${L}\\My App\\my app.exe`;
  assert.deepEqual(await disk([f])(`${f} --tray`), [f]);
  assert.deepEqual(await disk([f])(`${L}\\My App\\my app --tray`), [f], 'no ending given');
  assert.deepEqual(await disk(['C:\\Program.exe', `${PF}\\Tool\\tool.exe`])(`${PF}\\Tool\\tool.exe`), ['C:\\Program.exe'], 'the program Windows would start instead');
});

test('a shortcut: its target and what the target is told to open', async () => {
  const lnk = `${R}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Notes.lnk`;
  const s = `${R}\\notes\\start.vbs`; const e = `${L}\\GitHubDesktop\\Update.exe`;
  const to = (target, args = '', cwd = '') => disk([s, e], { shortcuts: { [lnk]: { target, args, cwd } } })(`"${lnk}"`);
  assert.deepEqual(await to(e, '--processStart GitHubDesktop.exe'), [e]);
  assert.deepEqual(await to(`${S32}\\wscript.exe`, `"${s}"`), [s]);
  assert.deepEqual(await to(`${S32}\\wscript.exe`, 'start.vbs', `${R}\\notes`), [s], 'named from its working folder');
  assert.deepEqual(await to('C:\\Windows\\explorer.exe'), []);
  assert.deepEqual(await to(''), []);
  assert.deepEqual(await disk([], { shortcuts: { [lnk]: {} }, readShortcut: () => { throw new Error('damaged'); } })(`"${lnk}"`), []);
  assert.deepEqual(await to(lnk), [], 'one that points at itself ends');
});

test('an answer is kept, except an empty one and a shortcut\'s', async () => {
  const e = `${L}\\Tool\\tool.exe`; const lnk = `${R}\\Tool.lnk`; const there = new Set(); let asked = 0; let to = e;
  const files = disk([], { shortcuts: { [lnk]: {} }, isFile: async (f) => { asked++; return there.has(f) || f === lnk; }, readShortcut: () => ({ target: to }) });
  assert.deepEqual(await files(`"${e}"`), [], 'the entry came before its file');
  there.add(e);
  assert.deepEqual(await files(`"${e}"`), [e]);
  const before = asked;
  assert.deepEqual(await files(`"${e}"`), [e]);
  assert.equal(asked, before, 'not looked for again');
  assert.deepEqual(await files(`"${lnk}"`), [e]);
  to = `${L}\\Tool\\other.exe`; there.add(to);
  assert.deepEqual(await files(`"${lnk}"`), [to], 'the shortcut was pointed elsewhere');
});

test('the machine\'s folders come from its registry, not from variables a program can change', () => {
  const nt = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\r\n    SystemRoot    REG_SZ    D:\\Windows\r\n';
  const cv = '\r\n    ProgramFilesDir    REG_SZ    D:\\Program Files\r\n    ProgramFilesDir (x86)    REG_SZ    D:\\Program Files (x86)\r\n    ProgramFilesPath    REG_EXPAND_SZ    %ProgramFiles%\r\n    ProgramW6432Dir    REG_SZ    D:\\Program Files\r\n';
  assert.deepEqual(startupentry.rootsFrom([nt, cv], { SystemRoot: 'C:\\Users\\ana', ProgramFiles: 'C:\\Users' }), { windows: 'D:\\Windows', programs: ['D:\\Program Files', 'D:\\Program Files (x86)'] });
  assert.deepEqual(startupentry.rootsFrom([], env), { windows: 'C:\\Windows', programs: [PF, PF86] }, 'the registry gave nothing');
});

test('asking Windows whether this user may write to a folder: nothing is written', windows, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-entry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(await startupentry.disk.canWrite(dir), true);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(await startupentry.disk.canWrite(path.join(dir, 'none')), false);
  t.diagnostic(`System32 can be written to here: ${await startupentry.disk.canWrite(path.join(process.env.SystemRoot, 'System32'))} (true only for an administrator)`);
});

/** Defense over real, harmless files: Run values and a Startup folder of its own. */
async function look(t, run, shortcut, known = () => false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-entry-'));
  const { APPDATA: appdata, ProgramData: programs } = process.env;
  process.env.APPDATA = path.join(dir, 'Roaming'); process.env.ProgramData = path.join(dir, 'ProgramData');   // never this computer's own entries
  t.after(() => { process.env.APPDATA = appdata; process.env.ProgramData = programs; defense._test.setSigner(null); fs.rmSync(dir, { recursive: true, force: true }); });
  const startup = path.join(dir, 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  fs.mkdirSync(startup, { recursive: true });
  fs.mkdirSync(path.join(dir, 'ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'my tools'));
  const threats = []; const doubts = []; const checked = []; const logs = [];
  const options = {
    dataDir: path.join(dir, 'data'), quarantineDir: path.join(dir, 'data', 'q'), downloads: path.join(dir, 'dl'), enabled: () => true,
    api: async (url, body) => (known(body) ? { known: true, threat: 'malware', name: 'On the list' } : { known: false }), systemScan: async () => 'clean', onThreat: (x) => threats.push(x), onOldDoubts: (d) => doubts.push(d.map((x) => x.name)), onChecked: (x) => checked.push(x), log: (x) => logs.push(x),
    readShortcut: () => shortcut(dir), readRunKeys: async () => [run(dir, startup).map(([n, c]) => `    ${n}    REG_SZ    ${c}`).join('\r\n'), '']
  };
  defense._test.configure(options);
  defense._test.setSigner(async () => null);
  return { dir, startup, options, threats, doubts, checked, logs, go: () => defense._test.checkPersistence() };
}

test('Defense reads the file behind a Windows program and behind a shortcut, tells once, and changes nothing', windows, async (t) => {
  const tool = (dir) => path.join(dir, 'my tools', 'helper.exe'); const other = (dir) => path.join(dir, 'my tools', 'other.exe');
  const box = await look(t, (dir) => [['Helper', `cmd.exe /c start "" "${tool(dir)}"`]], (dir) => ({ target: 'C:\\Windows\\System32\\cmd.exe', args: `/c "${other(dir)}"` }));
  fs.writeFileSync(tool(box.dir), fakeStealerExe());
  fs.writeFileSync(other(box.dir), Buffer.concat([fakeStealerExe(), Buffer.from('2')]));
  fs.writeFileSync(path.join(box.startup, 'Other.lnk'), 'a shortcut');
  const all = path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp', 'Everyone.exe');
  fs.writeFileSync(all, 'MZ a small tool for every account');
  for (let i = 0; i < 3; i++) await box.go();
  assert.deepEqual(box.checked.map((x) => [x.name, x.how, x.badge]), [['helper.exe', 'startup entry HKCU Run\\Helper', 'orange'], ['other.exe', 'startup entry Startup\\Other.lnk', 'orange'], ['Everyone.exe', 'startup entry Startup for all users\\Everyone.exe', null]]);
  assert.deepEqual([box.doubts, box.threats], [[['helper.exe', 'other.exe']], []], 'both were there already: one message for the two, once');
  assert.equal(defense.ledger().filter((e) => e.kind === 'suspect').length, 2, 'and a line each in the Defense log');
  assert.ok(fs.existsSync(tool(box.dir)) && fs.existsSync(other(box.dir)) && fs.existsSync(all) && fs.existsSync(path.join(box.startup, 'Other.lnk')), 'nothing was changed (STARTUP_IS_THEIRS)');
  assert.ok(box.logs.every((x) => !x.includes(box.dir)), 'the log names the entry, never the file');
});

test('a startup program the person put back is read once, and again only when its file changes', windows, async (t) => {
  const file = (dir) => path.join(dir, 'my tools', 'mine.exe');
  const box = await look(t, (dir) => [['Mine', `"${file(dir)}"`]], () => null);
  const body = fakeStealerExe();
  fs.writeFileSync(file(box.dir), body);
  fs.mkdirSync(path.join(box.dir, 'data'), { recursive: true });
  const again = () => {   // as after a start of Sentinel
    defense._test.configure({ ...box.options });
    fs.writeFileSync(path.join(box.dir, 'data', 'defense.json'), JSON.stringify([{ id: 'r', kind: 'restored', restored: 1, path: file(box.dir), sha256: require('crypto').createHash('sha256').update(body).digest('hex') }]));
    defense._test.loadLedger();
  };
  again();
  let reads = 0;
  const open = fs.createReadStream;
  t.mock.method(fs, 'createReadStream', (f, ...rest) => { if (f === file(box.dir)) reads++; return open.call(fs, f, ...rest); });
  for (let i = 0; i < 4; i++) await box.go();
  assert.equal(reads, 1, 'four looks, one read');
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + 2 * 86400000);
  again();
  for (let i = 0; i < 2; i++) await box.go();
  assert.equal(reads, 1, 'nor after a restart or on another day');
  assert.equal(box.checked.length, 0, 'and it is not judged');
  fs.writeFileSync(file(box.dir), Buffer.concat([body, Buffer.from('2')]));
  await box.go();
  assert.ok(reads > 1);
  assert.deepEqual(box.checked.map((x) => x.badge), ['orange'], 'another file in its place is looked at as any other');
});

test('a look at forty entries that did not change costs next to nothing', windows, async (t) => {
  const box = await look(t, (dir) => Array.from({ length: 40 }, (_, i) => [`App${i}`, i % 2 ? `"${path.join(dir, 'my tools', `app${i}.exe`)}" --tray` : `wscript.exe "${path.join(dir, 'my tools', `app${i}.vbs`)}"`]), () => null);
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(box.dir, 'my tools', `app${i}.${i % 2 ? 'exe' : 'vbs'}`), `' a small tool ${i}`);
  await box.go();
  assert.equal(box.checked.length, 40);
  const cpu = process.cpuUsage(); const at = Date.now();
  for (let i = 0; i < 10; i++) await box.go();
  const c = process.cpuUsage(cpu);
  t.diagnostic(`one look at 40 unchanged entries: ${((c.user + c.system) / 10000).toFixed(1)} ms of processor time, ${((Date.now() - at) / 10).toFixed(1)} ms`);
  assert.equal(box.checked.length, 40, 'none is read again');
});

test('the first look after an update is no burst: what was there already is not called new, and proof is still told at once', windows, async (t) => {
  const p = (dir, n) => path.join(dir, 'my tools', n);
  let more = [];
  const bad = Buffer.from('MZ a harmless stand-in for a listed program');
  const sha = require('crypto').createHash('sha256').update(bad).digest('hex');
  const box = await look(t, (dir) => [...Array.from({ length: 6 }, (_, i) => [`Old${i}`, `"${p(dir, `old${i}.exe`)}"`]), ['Listed', `"${p(dir, 'listed.exe')}"`], ...more], () => null, (body) => JSON.stringify(body).includes(sha));
  for (let i = 0; i < 6; i++) fs.writeFileSync(p(box.dir, `old${i}.exe`), Buffer.concat([fakeStealerExe(), Buffer.from(String(i))]));
  fs.writeFileSync(p(box.dir, 'listed.exe'), bad);
  await box.go();
  assert.deepEqual(box.threats.map((x) => [x.name, x.badge]), [['listed.exe', 'red']], 'proof is told at once');
  assert.deepEqual(box.doubts.map((d) => d.length), [6], 'six doubts, one message');
  assert.ok(box.checked.every((x) => x.already), 'none of them is new');

  // Another start of Sentinel: nothing is said again about the old doubts, and one added since is new.
  const again = () => { const l = defense.ledger(); fs.writeFileSync(path.join(box.dir, 'data', 'defense.json'), JSON.stringify(l)); box.threats.length = box.doubts.length = box.checked.length = 0; };
  again();
  defense._test.configure({ ...box.options }); defense._test.loadLedger();
  more = [['New', `"${p(box.dir, 'new.exe')}"`]];
  fs.writeFileSync(p(box.dir, 'new.exe'), Buffer.concat([fakeStealerExe(), Buffer.from('new')]));
  await box.go();
  assert.deepEqual(box.doubts, []);
  assert.deepEqual(box.threats.map((x) => x.name).sort(), ['listed.exe', 'new.exe']);
  assert.equal(box.checked.find((x) => x.name === 'new.exe').already, undefined);

  // Updated by its own maker: a new file behind an old entry is not a new entry.
  fs.writeFileSync(p(box.dir, 'old0.exe'), 'MZ version two');
  box.checked.length = 0;
  await box.go();
  assert.deepEqual(box.checked.map((x) => [x.name, x.already]), [['old0.exe', true]]);
  const memory = fs.readFileSync(path.join(box.dir, 'data', 'defense-entries.json'), 'utf8');
  assert.match(memory, /^\[("[0-9a-f]{16}",?)+\]$/, 'codes, no names');
});

test('"new and unsigned" is never said about an old entry, nor about what an installer runs once', async (t) => {
  const { look: odd, _test } = require('../desktop/src/oddstartup.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-odd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'tool.exe'); fs.writeFileSync(file, 'MZ');
  const ask = (item) => { _test.told.clear(); return odd({ path: file, name: 'tool.exe', badge: null, ...item }, { signedBy: async () => null, env: { TEMP: dir } }); };
  assert.equal((await ask({ how: 'startup entry HKCU Run\\Tool' }) || {}).label, 'New and unsigned');
  assert.equal(await ask({ how: 'startup entry HKCU Run\\Tool', already: true }), null);
  assert.equal(await ask({ how: 'startup entry HKLM 32-bit RunOnce\\{setup}' }), null);
});

test('all six Run keys and both Startup folders are read, heard and searched for what the person wants gone', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
  const src = read('desktop/src/defense.js');
  assert.match(src, /\[\['HKCU', 'Run'\], \['HKLM', 'Run'\], \['HKLM', 'Run', true\], \['HKLM', 'RunOnce', true\], \['HKCU', 'RunOnce'\], \['HKLM', 'RunOnce'\]\]/);
  assert.match(src, /for \(const \[h, \{ hive, key \}\] of RUN_KEYS\.entries\(\)\)/);
  assert.match(src, /label: 'Startup for all users'/);
  assert.match(src, /could not remove startup entry\$\{hive === 'HKLM' \? ' \(needs administrator\)'/);
  assert.match(src, /could not remove Startup shortcut \(needs administrator\)/);
  const heard = read('desktop/src/browsers.js');
  assert.match(heard, /string\[\] subs = new string\[\] \{ run, run, run32, run \+ "Once", run \+ "Once", run32 \+ "Once" \}/);
  assert.match(heard, /hives = new UIntPtr\[\] \{ me, all, all, me, all, all \}/);
});

// Harmless commands, put together here so that no file holds a line that looks like an attack. None of them is ever run.
const packed = (code) => Buffer.from(code, 'utf16le').toString('base64');
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const hush = ['-Window', 'Style Hidden'].join('');
const scrambled = (code) => [PS, '-NoProfile', ['-Encoded', 'Command'].join(''), packed(code)].join(' ');
const FETCH = 'Invoke-WebRequest https://notes.example/list.txt';

test('a command that hides its code and fetches from an address is a doubt; ordinary commands that do one of them are not', () => {
  const { hiddenCode } = require('../desktop/src/startupentry.js');
  assert.equal(hiddenCode(scrambled(FETCH)), 'notes.example');
  assert.equal(hiddenCode(`"${PS}" ${hush} -Command "${FETCH}"`), 'notes.example');
  assert.equal(hiddenCode(`cmd /c start /min ${scrambled(FETCH)}`), 'notes.example');
  const ordinary = [
    `"${PS}" ${hush} -ExecutionPolicy Bypass -File "C:\\Tools\\mount drives.ps1"`,           // a quiet script of one's own
    `${PS} ${hush} -Command "Start-Process 'https://intranet.example/start'"`,               // opens the company's start page
    scrambled('Write-Output "a text with \\"quotes\\" in it, packed by a management tool"'),
    `${PS} -Command "${FETCH}"`,                                                             // nothing hidden
    'cmd /c curl -s -E /certificates/client/me https://ip.example/now -o "%TEMP%\\ip.txt"',    // a path that could pass for scrambled code
    '"C:\\Users\\sam\\cmd tools\\tray.exe" --headless --with curl https://notes.example',
    'cmd /c curl -s https://ip.example/now -o "%TEMP%\\ip.txt"',
    'cmd.exe /c start "" "C:\\Users\\sam\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe',
    '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --no-startup-window --app=https://calendar.example/ -w 1',
    '"C:\\Users\\sam\\AppData\\Local\\Programs\\curl tray\\tray.exe" -e aGVsbG8gdGhlcmUgZnJpZW5k https://notes.example',
    'C:\\Windows\\System32\\rundll32.exe C:\\Windows\\System32\\shell32.dll,Control_RunDLL desk.cpl',
    'C:\\Windows\\System32\\wscript.exe //B "C:\\Users\\sam\\AppData\\Roaming\\My notes\\start.vbs"',
    '"C:\\Users\\sam\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background',
    'C:\\Windows\\System32\\cmd.exe /c "C:\\Program Files\\Vendor\\certutil helper\\run.cmd"'
  ];
  for (const c of ordinary) assert.equal(hiddenCode(c), null, c);
});

const { tasksFrom } = require('../desktop/src/startupentry.js');
const TASKS = (list) => `<Tasks>\r\n${list.map(([name, program, args = '', off = false]) => `<!-- ${name} -->\r\n<Task version="1.2"><Settings>${off ? '<Enabled>false</Enabled>' : ''}<Hidden>false</Hidden></Settings><Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers><Actions><Exec><Command>${program}</Command><Arguments>${args}</Arguments></Exec></Actions></Task>`).join('\r\n')}</Tasks>`;
test('scheduled tasks: what each runs, read from Windows\' own description', () => {
  assert.deepEqual(tasksFrom(TASKS([['\\Vendor\\Update', '"C:\\A b\\u.exe"', '--a &quot;x &amp; y&quot;'], ['\\Off', 'C:\\x.exe', '', true], ['\\Plain', '%windir%\\system32\\sc.exe', 'start x']])),
    [{ name: '\\Vendor\\Update', cmd: '"C:\\A b\\u.exe" --a "x & y"' }, { name: '\\Plain', cmd: '"%windir%\\system32\\sc.exe" start x' }]);
  assert.deepEqual(tasksFrom(''), []);
  assert.deepEqual(tasksFrom(undefined), []);
});

test('scheduled tasks are made out in the worker, and a shortcut is asked about once for each version of it', windows, async (t) => {
  const child = require('child_process');
  const worker = require.resolve('../desktop/src/regread-worker.js');
  const real = child.execFileSync;
  let xml = TASKS([['\\Vendor\\Update', 'C:\\A b\\u.exe', '--a'], ['\\Off', 'C:\\x.exe', '', true]]);
  child.execFileSync = () => xml;
  delete require.cache[worker];
  try {
    const { read } = require(worker);
    assert.deepEqual(read(['tasks']), [[{ name: '\\Vendor\\Update', cmd: '"C:\\A b\\u.exe" --a' }]]);
    xml = '';
    assert.deepEqual(read(['tasks']), [''], 'no answer is no list, as for a key');
  } finally { child.execFileSync = real; delete require.cache[worker]; }

  let asked = 0; let to = 'one.exe';
  const box = await look(t, () => [['Other', '"C:\\none\\other.exe"']], (dir) => { asked++; return { target: path.join(dir, 'my tools', to), args: '' }; });
  const lnk = path.join(box.startup, 'Tool.lnk');
  fs.writeFileSync(lnk, 'a shortcut');
  for (const n of ['one', 'two']) fs.writeFileSync(path.join(box.dir, 'my tools', `${n}.exe`), Buffer.concat([fakeStealerExe(), Buffer.from(n)]));
  for (let i = 0; i < 3; i++) await box.go();
  assert.equal(asked, 1, 'Windows answers on the main thread: once, not twice at every look');
  to = 'two.exe';
  fs.writeFileSync(lnk, 'pointed elsewhere');
  await box.go();
  assert.equal(asked, 2);
  assert.deepEqual(box.threats.map((x) => x.name), ['two.exe'], 'where it leads now is looked at');
});

test('Defense: a proven threat behind a scheduled task is told, a doubt only written down, ordinary ones are silent', windows, async (t) => {
  const bad = Buffer.from('MZ a harmless stand-in for a program on the list');
  const sha = require('crypto').createHash('sha256').update(bad).digest('hex');
  let run = [];
  const box = await look(t, () => run, () => null, (body) => JSON.stringify(body).includes(sha));
  const p = (n) => path.join(box.dir, 'my tools', n);
  fs.writeFileSync(p('listed.exe'), bad);
  fs.writeFileSync(p('odd.exe'), Buffer.concat([fakeStealerExe(), Buffer.from('task')]));
  fs.writeFileSync(p('updater.exe'), 'MZ an ordinary updater');
  let asked = 0;
  const readKeys = box.options.readRunKeys;
  const code = `${['-Encoded', 'Command'].join('')} ${packed(FETCH)}`;
  const options = { ...box.options, readRunKeys: async (keys) => {
    const out = await readKeys(keys);
    const at = keys.indexOf('tasks');
    if (at >= 0) { asked++; out[at] = tasksFrom(TASKS([['\\Listed', p('listed.exe')], ['\\Odd', p('odd.exe')], ['\\Vendor\\Update', p('updater.exe'), '/ua'], ['\\Code', PS, code], ['\\Microsoft\\Windows\\Defrag', '%windir%\\system32\\defrag.exe', '-c']])); }
    return out;
  } };
  defense._test.configure(options);
  for (let i = 0; i < 3; i++) await box.go();
  assert.equal(asked, 1, 'read now and then, not at every look');
  assert.deepEqual(box.threats.map((x) => [x.name, x.how, x.suspect]), [['listed.exe', 'startup entry Task \\Listed', true]]);
  assert.deepEqual(box.doubts, [], 'no message about a doubt');
  const lines = defense.ledger().filter((e) => e.kind !== 'clean').map((e) => [e.kind, e.name]).sort();
  assert.deepEqual(lines, [['noted', 'Code'], ['suspect', 'listed.exe'], ['suspect', 'odd.exe']]);
  assert.ok(fs.existsSync(p('listed.exe')), 'nothing was touched');
  // What a task runs also sets itself to start with Windows, right after: that is news, and told as ever.
  run = [['Odd', `"${p('odd.exe')}"`]];
  await box.go();
  assert.deepEqual(box.threats.slice(1).map((x) => [x.name, x.how]), [['odd.exe', 'startup entry HKCU Run\\Odd']]);
});

test('Defense: a startup command with hidden code is told once, with nothing to quarantine, also after a restart', windows, async (t) => {
  let said = FETCH;
  const box = await look(t, () => [['Notes sync', scrambled(said)], ['Quiet', `"${PS}" ${hush} -File "C:\\none\\a.ps1"`]]);
  for (let i = 0; i < 2; i++) await box.go();
  assert.deepEqual(box.doubts, [['Notes sync']]);
  const line = defense.ledger().find((e) => e.name === 'Notes sync');
  assert.deepEqual([line.kind, line.path], ['noted', ''], 'PowerShell itself can never be put in quarantine for it');
  assert.match(line.reason, /notes\.example/);
  defense._test.configure(box.options);
  await box.go();
  assert.equal(box.doubts.length, 1);
  // The same entry with another number in its command is not told again.
  said = FETCH + '?day=2';
  await box.go();
  assert.equal(box.doubts.length, 1);
});

test('a startup entry with letters outside English is read as it is written', { skip: process.platform !== 'win32' || !process.env.CI ? 'writes a registry key of its own: on the test machine only' : false }, () => {
  const { execFileSync } = require('child_process');
  const key = `HKCU\\Software\\SentinelTest${process.pid}`;
  const value = '"C:\\Users\\José Łukasz Müller\\AppData\\Local\\tool.exe" /tray';
  execFileSync('reg', ['add', key, '/v', 'Straße', '/d', value, '/f'], { stdio: 'ignore', windowsHide: true });
  try {
    const [gone, out] = require('../desktop/src/regread-worker.js').read([`${key}none`, key]);
    assert.equal(gone, '', 'no such key');
    assert.ok(out.includes('Straße') && out.includes(value), out);
  } finally { execFileSync('reg', ['delete', key, '/f'], { stdio: 'ignore', windowsHide: true }); }
});

test('entries that could not be read before this version are not called new, and later ones are', windows, async (t) => {
  let extra = [];
  const box = await look(t, (dir) => [['Plain', `"${path.join(dir, 'my tools', 'plain.exe')}"`], ...extra.map((n) => [n, `"${path.join(dir, 'my tools', `${n}.exe`)}"`])], () => null);
  const put = (n) => fs.writeFileSync(path.join(box.dir, 'my tools', `${n}.exe`), Buffer.concat([fakeStealerExe(), Buffer.from(n)]));
  put('plain'); put('José'); put('Zoë');
  await box.go();
  // The list as the version before left it: without the mark that every alphabet could be read.
  const file = path.join(box.options.dataDir, 'defense-entries.json');
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).filter((x) => x !== '0000000000065001')));
  extra = ['José'];
  await box.go();
  assert.deepEqual(box.threats, [], 'seen for the first time, not new: no alarm of its own');
  assert.deepEqual(box.doubts.at(-1), ['José.exe'], 'told with the old ones');
  extra = ['José', 'Zoë'];
  await box.go();
  assert.deepEqual(box.threats.map((x) => x.name), ['Zoë.exe'], 'this one is new');
});

test('a removed Run value counts as removed in any language of Windows, and can be put back', windows, async () => {
  const name = `SentinelTestNone${process.pid}`;   // in no registry: reg.exe has nothing to delete
  const line = `    ${name}    REG_SZ    "C:\\none\\odd.exe" /tray`;
  let looks = 0;
  const options = (after) => ({ dataDir: os.tmpdir(), readRunKeys: async (keys) => { looks++; return keys.map((k, i) => (i ? '' : looks === 1 ? line : after)); } });
  defense._test.configure(options('    Other    REG_SZ    x'));
  const [done] = await defense._test.removeRunKeys('C:\\none\\odd.exe');
  assert.equal(done.did, 'removed startup entry');
  assert.deepEqual([done.undo.name, done.undo.data], [name, '"C:\\none\\odd.exe" /tray']);
  looks = 0;
  defense._test.configure(options(line));
  assert.match((await defense._test.removeRunKeys('C:\\none\\odd.exe'))[0].did, /^could not remove/);
});
