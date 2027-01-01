'use strict';
/**
 * Sentinel works from Windows' own folder, whatever folder it was started in (desktop/src/boot.js), and the helpers it
 * starts are Windows' own programs.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const BOOT = path.join(__dirname, '..', 'desktop', 'src', 'boot.js');

// Loads the real boot.js with Electron and main.js stood in for; "main.js" starts a helper by name the way the app does,
// from the main thread and from a worker.
const HELPER = `((() => {
  try { require('child_process').execFileSync('reg', ['query', 'HKCU'], { windowsHide: true }); return 'ok'; } catch (err) { return err.code || err.message; }
})())`;
const HOST = `
const Module = require('module');
const load = Module._load;
Module._load = function (name, ...rest) {
  if (name === 'electron') return { app: { getPath: () => process.env.START_OUT, whenReady: () => new Promise(() => {}) }, dialog: {} };
  if (name !== './main') return load.call(this, name, ...rest);
  const main = ${HELPER};
  new (require('worker_threads').Worker)(${JSON.stringify(`require('worker_threads').parentPort.postMessage(${HELPER})`)}, { eval: true })
    .once('message', (worker) => console.log(JSON.stringify({ main, worker, cwd: process.cwd(), setting: process.env.NoDefaultCurrentDirectoryInExePath })));
  return {};
};
require(${JSON.stringify(BOOT)});
`;

test('helpers are Windows\' own programs, whatever folder Sentinel was started in', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-start-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-start-out-'));
  try {
    fs.writeFileSync(path.join(dir, 'reg.exe'), 'a text file');
    // Some shells already set this one, which would answer the question for boot.js.
    const env = Object.fromEntries(Object.entries({ ...process.env, START_OUT: out }).filter(([k]) => !/^NoDefaultCurrentDirectoryInExePath$/i.test(k)));
    const r = spawnSync(process.execPath, ['-e', HOST], { cwd: dir, env, encoding: 'utf8', timeout: 60000 });
    assert.ok(r.stdout.trim(), `no answer: ${r.stderr}`);
    const said = JSON.parse(r.stdout);
    assert.equal(said.main, 'ok');
    assert.equal(said.worker, 'ok');
    assert.equal(said.setting, '1');
    assert.equal(said.cwd.toLowerCase(), path.join(process.env.SystemRoot, 'System32').toLowerCase());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the installer starts its helpers by their full path', () => {
  const nsh = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'build', 'installer.nsh'), 'utf8');
  const runs = nsh.split(/\r?\n/).filter((l) => /^\s*(nsExec::|Exec )/.test(l));
  assert.ok(runs.length >= 3);
  for (const l of runs) {
    assert.match(l, /(nsExec::Exec `|Exec ')"\$(PowerShellPath|CmdPath|INSTDIR\\)/, l);
    if (l.includes('/C ')) assert.match(l, /\/C \$SYSDIR\\\w+\.exe /, l);
  }
});
