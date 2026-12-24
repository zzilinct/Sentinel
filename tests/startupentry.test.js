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
async function look(t, run, shortcut) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-entry-'));
  const appdata = process.env.APPDATA;
  process.env.APPDATA = path.join(dir, 'Roaming');
  t.after(() => { process.env.APPDATA = appdata; defense._test.setSigner(null); fs.rmSync(dir, { recursive: true, force: true }); });
  const startup = path.join(dir, 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  fs.mkdirSync(startup, { recursive: true });
  fs.mkdirSync(path.join(dir, 'my tools'));
  const threats = []; const checked = []; const logs = [];
  defense._test.configure({
    dataDir: path.join(dir, 'data'), quarantineDir: path.join(dir, 'data', 'q'), downloads: path.join(dir, 'dl'), enabled: () => true,
    api: async () => ({ known: false }), systemScan: async () => 'clean', onThreat: (x) => threats.push(x), onChecked: (x) => checked.push(x), log: (x) => logs.push(x),
    readShortcut: () => shortcut(dir), readRunKeys: async () => [run(dir, startup).map(([n, c]) => `    ${n}    REG_SZ    ${c}`).join('\r\n'), '']
  });
  defense._test.setSigner(async () => null);
  return { dir, startup, threats, checked, logs, go: () => defense._test.checkPersistence() };
}

test('Defense reads the file behind a Windows program and behind a shortcut, tells once, and changes nothing', windows, async (t) => {
  const tool = (dir) => path.join(dir, 'my tools', 'helper.exe'); const other = (dir) => path.join(dir, 'my tools', 'other.exe');
  const box = await look(t, (dir) => [['Helper', `cmd.exe /c start "" "${tool(dir)}"`]], (dir) => ({ target: 'C:\\Windows\\System32\\cmd.exe', args: `/c "${other(dir)}"` }));
  fs.writeFileSync(tool(box.dir), fakeStealerExe());
  fs.writeFileSync(other(box.dir), Buffer.concat([fakeStealerExe(), Buffer.from('2')]));
  fs.writeFileSync(path.join(box.startup, 'Other.lnk'), 'a shortcut');
  for (let i = 0; i < 3; i++) await box.go();
  assert.deepEqual(box.threats.map((x) => [x.name, x.how, x.suspect]), [['helper.exe', 'startup entry HKCU Run\\Helper', true], ['other.exe', 'startup entry Startup\\Other.lnk', true]]);
  assert.ok(fs.existsSync(tool(box.dir)) && fs.existsSync(other(box.dir)) && fs.existsSync(path.join(box.startup, 'Other.lnk')), 'nothing was changed (STARTUP_IS_THEIRS)');
  assert.ok(box.logs.every((x) => !x.includes(box.dir)), 'the log names the entry, never the file');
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
