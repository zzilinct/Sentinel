'use strict';
/**
 * The run guard on its own, in the real helper, without the app: how soon a start is noticed, what noticing costs at
 * rest, that a held program is let go at the limit, and that it is let go by Windows when the helper dies. Called by
 * scripts/desktop-runguard-e2e.ps1 on a GitHub test desktop only.
 *   node scripts/runguard-bench.js <beat.exe> <folder to work in, inside Temp> <results file>
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
if (process.env.GITHUB_ACTIONS !== 'true' && !process.argv.includes('--on-ci')) { console.error('GitHub test desktops only'); process.exit(2); }
const browsers = require('../desktop/src/browsers');
const runguard = require('../desktop/src/runguard');

const [beat, dir, out] = process.argv.slice(2);
fs.mkdirSync(dir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = [];
const say = (s) => { lines.push(s); fs.writeFileSync(out, lines.join('\n') + '\n'); };
const check = (name, ok, detail) => say(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);

/** A harmless program of its own fingerprint: the same one with a number after it. */
let n = 0;
function copy(where = dir) { const f = path.join(where, `beat-${process.pid}-${++n}.exe`); fs.writeFileSync(f, Buffer.concat([fs.readFileSync(beat), Buffer.from(`#${n}-${Date.now()}`)])); return f; }
function run(file, seconds) { const log = `${file}.log`; const c = spawn(file, [log, String(seconds)], { stdio: 'ignore' }); c.on('error', () => {}); return { log, child: c }; }
const beats = (log) => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number); } catch { return []; } };
/** The longest silence in a program's beats, its start counted as the first: how long it stood still. */
const gap = (b) => b.slice(1).reduce((m, x, i) => Math.max(m, x - b[i]), 0);

const cpuOf = (pid) => Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.TotalMilliseconds`]).toString().trim().replace(',', '.'));
const helperPid = () => Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND Name='powershell.exe'" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match 'EncodedCommand' } | Select-Object -First 1).ProcessId`]).toString().trim());
const memoryOf = (pid) => Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PrivateMemorySize64`]).toString().trim()) / 1048576;
async function cost(seconds) { const pid = helperPid(); const a = cpuOf(pid); const t = Date.now(); await sleep(seconds * 1000); return (cpuOf(pid) - a) / (Date.now() - t) * 100; }

(async () => {
  const watcher = browsers.watch({ onChange() {} });
  await sleep(15000);
  const without = await cost(60);
  const memBefore = memoryOf(helperPid());
  let enabled = true;
  let answer = async () => ({ badge: null, looked: 'all' });
  const noticed = [];
  let raw = null;
  let onDown = null;
  runguard.init({
    enabled: () => enabled, tell: browsers.guardTell, check: (f) => answer(f), stop: async (i) => runguard.end(i), note: () => 'x', onAsk() {},
    listen: (h) => browsers.guardListen(h && ((l) => { const f = l.split('|'); if (f[0] === 'new' && f[5] !== '1' && Buffer.from(f[9], 'base64').toString().includes(`beat-${process.pid}-`)) noticed.push({ ms: Date.now() - (Number(f[2]) / 10000 - 11644473600000), held: f[3] === '1' }); if (f[0] === 'gone' && onDown) onDown(); raw = l; h(l); })),
    folders: () => [dir], ownFolders: () => [], dataDir: dir, log: (t) => say(`  ${t}`), oldAfterMs: 3600000
  });
  for (let i = 0; i < 60 && !runguard.status().active; i++) await sleep(500);
  const s = runguard.status();
  check('guard-starts', s.active, `active ${s.active}, can hold a program ${s.holds}${s.active ? '' : ` (${s.reason}; last line ${raw})`}`);
  if (!s.active) process.exit(1);
  await sleep(5000);
  const withGuard = await cost(60);
  say(`idle: the helper uses ${without.toFixed(2)}% of one core without the guard, ${withGuard.toFixed(2)}% with it`);
  const memWith = memoryOf(helperPid());
  say(`memory: the helper holds ${memBefore.toFixed(1)} MB of its own without the guard, ${memWith.toFixed(1)} MB with it`);
  check('memory-cost', memWith - memBefore < 40, `the guard adds ${(memWith - memBefore).toFixed(1)} MB (limit 40)`);
  check('idle-cost', withGuard - without < 0.5, `noticing adds ${(withGuard - without).toFixed(2)}% of one core at rest (limit 0.5%)`);

  // How soon a start is noticed: from Windows' own start time of the program to the app hearing of it.
  noticed.length = 0;
  for (let i = 0; i < 30; i++) { run(copy(), 1); await sleep(300); }
  await sleep(2000);
  const ms = noticed.map((x) => x.ms).sort((a, b) => a - b);
  check('noticed-all', ms.length === 30, `${ms.length} of 30 programs noticed, ${noticed.filter((x) => x.held).length} of them held`);
  say(`latency: median ${ms[ms.length >> 1].toFixed(0)} ms, 90% within ${ms[Math.floor(ms.length * 0.9)].toFixed(0)} ms, longest ${ms.at(-1).toFixed(0)} ms`);
  check('noticed-quickly', ms[ms.length >> 1] < 150, `median ${ms[ms.length >> 1].toFixed(0)} ms (limit 150)`);
  // Many at once: none may slip past.
  noticed.length = 0;
  const many = Array.from({ length: 40 }, () => copy());
  for (const f of many) run(f, 1);
  await sleep(12000);
  check('burst-noticed', noticed.length === 40, `${noticed.length} of 40 programs started together noticed`);

  // A program Windows does not let this one end (desktop-runguard-e2e.ps1 made it so) is reported as refused, not as closed.
  const refuses = (process.argv.find((a) => a.startsWith('--refuses=')) || '').slice(10);
  if (refuses) {
    const r = await runguard.end({ path: refuses });
    const was = beats(`${refuses}.log`).length;
    await sleep(1000);
    const is = beats(`${refuses}.log`).length;
    check('refusal-said', r && r.failed.length === 1 && r.ended.length === 0 && is > was, `closed ${r?.ended.length}, refused ${r?.failed.length}; it went on: ${is > was}`);
  }

  if (s.holds) {
    // A check that takes too long: the program is let go at the limit and goes on.
    answer = () => sleep(9000).then(() => ({ badge: null, looked: 'all' }));
    const slow = run(copy(), 8);
    await sleep(7000);
    const b = beats(slow.log);
    check('let-go-at-limit', b.length > 20 && gap(b) > 2000 && gap(b) < 4500, `stood still for ${Math.round(gap(b))} ms, then went on (${b.length} beats); the limit is ${runguard._test.HOLD_MS} ms`);
    // The helper is killed while it holds a program: Windows lets the program go by itself.
    const orphan = run(copy(), 8);
    await sleep(700);
    const before = beats(orphan.log).length;
    const down = new Promise((r) => { onDown = r; });
    process.kill(helperPid());
    await down;
    await sleep(2000);
    const after = beats(orphan.log).length;
    check('let-go-if-sentinel-dies', after > before + 5, `beats while held ${before}, two seconds after the helper was killed ${after}`);
  } else say('this Windows cannot hold a program in the way that lets go by itself: checked while running');
  enabled = false;
  runguard.stop();
  watcher.stop();
  process.exit(lines.some((l) => l.startsWith('FAIL')) ? 1 : 0);
})().catch((err) => { say(`FAIL bench: ${err.stack}`); process.exit(1); });
