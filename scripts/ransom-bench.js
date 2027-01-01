'use strict';
/**
 * The ransomware guard, measured on a GitHub Windows machine (desktop-ransom-e2e.ps1 runs it). The guard is the real one:
 * browsers.js' helper, ransomguard.cs compiled in it, ransomguard.js deciding. The work is done by a small program
 * built here (ransom-bench.cs) and by the tools people really use, only on folders this run made.
 *
 *   ordinary   heavy work that must not set it off
 *   caught     files replaced with random numbers, four ways and at several speeds: how many were gone before the pause
 *   mixed      the same while another program is writing hard
 *   bystander  the same, slowly, beside an editor with the folder open, a backup that opens what changed, a busy writer
 *   allowed    a person's own tool: paused, let go on, and it finishes
 *   cost       processor time and memory of the helper at rest, with the guard and without
 *
 * usage: node scripts/ransom-bench.js <worktool.exe> <folder> <out>
 */
if (!process.env.GITHUB_ACTIONS) { console.error('Only on a GitHub machine: it writes and scrambles hundreds of files.'); process.exit(2); }

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const child = require('child_process');
const { spawn } = child;
// Nothing is waited for without end: a tool that never comes back is named in the log instead of taking the whole run along.
const execFileSync = (cmd, args) => child.execFileSync(cmd, args, { timeout: 180000 });
const browsers = require('../desktop/src/browsers.js');
const guard = require('../desktop/src/ransomguard.js');

const [tool, base, out] = process.argv.slice(2);
fs.mkdirSync(base, { recursive: true });
const FILES = 400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const say = (s) => { console.log(s); fs.appendFileSync(path.join(out, 'ransom.txt'), `${s}\n`); };
const check = (name, ok, detail) => { if (!ok) failed++; const l = `${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`; say(l); fs.appendFileSync(path.join(out, 'results.txt'), `${l}\n`); };
const until = async (ms, fn) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(20); } return fn(); };

const docs = path.join(base, 'Documents');
const seed = (name, n = FILES) => { const d = path.join(docs, name); execFileSync(tool, ['seed', d, String(n)]); return d; };
// The program of the round before was just ended, and Windows (or its virus scanner) can hold its file a while longer: seen once,
// EBUSY half a second after the end (run 53214302024). The copy waits until the file is free, 20 seconds at most, and says so.
const copy = (name) => {
  const f = path.join(base, 'tools', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  for (let tries = 1; ; tries++) {
    try { fs.copyFileSync(tool, f); if (tries > 1) say(`  ${name} was still held: copied at try ${tries}`); return f; }
    catch (e) { if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code) || tries >= 80) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); }
  }
};
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const sum = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const snapshot = (d) => new Map(walk(d).map((f) => [f, sum(f)]));
const lost = (before) => [...before].filter(([f, h]) => { try { return sum(f) !== h; } catch (e) { return e.code === 'ENOENT'; } }).length;
const run = (cmd, args, opts = {}) => child.spawnSync(cmd, args, { stdio: 'ignore', windowsHide: true, timeout: 300000, ...opts });

const store = { data: {}, get(k, d) { return k in this.data ? this.data[k] : d; }, set(k, v) { this.data[k] = v; } };
const asked = [];
const lines = [];
// The guard's own times of every step, written down only here: the app compiles this part away.
const trace = path.join(out, 'trace.txt');
process.env.RANSOM_TRACE = trace;
const helper = { ...browsers, ransomListen: (x) => browsers.ransomListen(x && { ...x, code: `#define BENCH\n${x.code}` }) };
const g = guard.create({
  helper, store, me: 'C:\\none\\Sentinel.exe', log: (t) => { lines.push(t); say(`  log: ${t}`); },
  dirs: () => ({ watch: [docs, path.join(base, 'Pictures')], decoys: [docs, path.join(base, 'Pictures')] }),
  signedBy: async () => null,
  stopProgram: async () => ({ quarantined: null, actions: [] }),
  alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
  stoppedNow: () => null,
  endTree: async (pid) => run('taskkill', ['/PID', String(pid), '/T', '/F']).status === 0,
  ask: (mode, data) => asked.push({ ...data, at: Date.now() }),
  onChange: () => {}
});

// One long look at the helper in a PowerShell of its own: processor seconds and memory.
const helperPid = () => Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' AND ParentProcessId=${process.pid}" | Where-Object { $_.CommandLine -match 'EncodedCommand' } | Select-Object -First 1).ProcessId`]).toString().trim());
const usage = (pid) => { const [cpu, ws, priv] = execFileSync('powershell.exe', ['-NoProfile', '-Command', `$p = Get-Process -Id ${pid}; "$($p.TotalProcessorTime.TotalMilliseconds) $($p.WorkingSet64 / 1MB) $($p.PrivateMemorySize64 / 1MB)"`]).toString().trim().split(' ').map(Number); return { cpu, ws, priv }; };

// A program that has nothing to do with it and is paused all the same is the worst mistake the guard can make, and here
// it can be the very program running this. A PowerShell apart from it all looks twice a second, writes down any paused
// program that is not one of the test's own, and lets it go on.
const innocent = path.join(out, 'innocent.txt');
fs.writeFileSync(path.join(base, 'watch.ps1'), `
Add-Type -Namespace W -Name P -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) {
  foreach ($p in Get-Process) {
    if ($p.Id -eq $PID -or -not $p.Path -or $p.Path -like '${base}\\*' -or ($p.Path -like "$env:windir\\*" -and $p.ProcessName -notin 'powershell', 'cmd', 'wscript', 'cscript') -or $p.Path -like '*\\WindowsApps\\*' -or $p.Path -like '*\\SystemApps\\*') { continue }
    $t = @($p.Threads); if (-not $t.Count) { continue }
    if (@($t | Where-Object { $_.ThreadState -eq 'Wait' -and $_.WaitReason -eq 'Suspended' }).Count -eq $t.Count) { Add-Content -LiteralPath '${innocent}' $p.Path; [void][W.P]::NtResumeProcess($p.Handle) }
  }
  Start-Sleep -Milliseconds 500
}`);
spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(base, 'watch.ps1')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();

(async () => {
  for (const d of [docs, path.join(base, 'Pictures')]) fs.mkdirSync(d, { recursive: true });
  const watching = browsers.watch({ onChange: () => {}, others: { names: [], onChange: () => {} } });
  await sleep(8000);

  // Everything is made before the guard starts: files that were there already, as a person's are.
  const work = Object.fromEntries(['photos', 'sync', 'office', 'text', 'number', 'delete', 'game', 'unzip', 'zipall', 'locked', 'backup', 'compact'].map((n) => [n, seed(n)]));
  work.video = seed('video', 480);
  const repo = seed('repo');
  const git = (...a) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { cwd: repo });
  git('init', '-b', 'one'); git('add', '-A'); git('commit', '-m', 'one'); git('checkout', '-b', 'two');
  execFileSync(tool, ['photos', repo]); execFileSync(tool, ['sync', repo]); for (const f of walk(repo).filter((x) => /item 0\d\d\.(txt|pdf)$/.test(x))) fs.unlinkSync(f);
  git('add', '-A'); git('commit', '-m', 'two');
  const sevenZip = 'C:\\Program Files\\7-Zip\\7z.exe';
  const archive = path.join(base, 'photos.zip');
  run(sevenZip, ['a', '-tzip', archive, `${work.unzip}\\*`]);
  const mirror = path.join(base, 'backup');
  run('robocopy', [work.backup, mirror, '/MIR']);
  execFileSync(tool, ['sync', mirror]);

  const styles = [['noise-over', 0], ['noise-over', 20], ['noise-over', 200], ['noise-rename', 0], ['noise-rename', 20], ['rename-noise', 0], ['rename-noise', 20], ['noise-beside', 0], ['noise-beside', 20], ['noise-beside', 200]];
  const rounds = [];
  for (const [mode, wait] of styles) for (const r of [1, 2, 3]) rounds.push({ mode, wait, r, dir: seed(`${mode}-${wait}-${r}`) });
  // The last three at full speed: who it is has to be told from one that writes hard in the very same moment.
  const mixed = [1, 2, 3, 4, 5, 6].map((r) => ({ mode: r % 3 === 2 ? 'noise-beside' : 'noise-over', wait: r > 3 ? 0 : 10, r, dir: seed(`mixed-${r}`), busy: seed(`busy-${r}`, 480) }));
  // At full speed beside a program writing hard, more often: where the time goes is not the same every time.
  const burst = [1, 2, 3, 4].flatMap((r) => ['noise-over', 'noise-rename', 'rename-noise', 'noise-beside'].map((mode) => ({ mode, wait: 0, r, dir: seed(`burst-${mode}-${r}`), busy: seed(`burst-busy-${mode}-${r}`, 480) })));
  const stray = Array.from({ length: 9 }, (_, i) => ({ mode: ['noise-over', 'noise-rename', 'noise-beside'][i % 3], wait: 0, r: i + 1, one: seed(`stray-one-${i}`, i < 6 ? 1 : 2), dir: seed(`stray-${i}`), busy: seed(`stray-busy-${i}`, 480) }));
  const beside = ['keep', 'read', 'sync'].flatMap((other) => ['noise-over', 'noise-rename', 'noise-beside'].map((mode) => ({ other, mode, wait: 200 })))
    .map((x, i) => ({ ...x, r: i + 1, dir: seed(`beside-${i}`), busy: x.other === 'sync' ? seed(`beside-busy-${i}`, 480) : null }));
  const own = seed('own', 60);
  const again = [1, 2, 3, 4, 5].map((r) => ({ mode: r < 4 ? 'noise-beside' : 'noise-over', wait: r < 4 ? 20 : 10, r, dir: seed(`again-${r}`), busy: r < 4 ? null : seed(`again-busy-${r}`, 480) }));
  const pictures = path.join(base, 'Pictures');
  execFileSync(tool, ['seed', pictures, '60']);

  const pid = helperPid();
  const without = usage(pid);
  await sleep(60000);
  const rest0 = usage(pid);
  say(`cost: helper without the guard: ${(rest0.cpu - without.cpu).toFixed(0)} ms of processor time in 60 s, ${rest0.ws.toFixed(0)} MB (${rest0.priv.toFixed(0)} MB private)`);

  await g.start();
  await until(30000, () => g.status().active);
  check('starts', g.status().active && g.status().decoys === 2, JSON.stringify(g.status()));
  if (!g.status().active) process.exit(1);
  await sleep(5000);
  const with0 = usage(pid);
  await sleep(60000);
  const with1 = usage(pid);
  say(`cost: helper with the guard: ${(with1.cpu - with0.cpu).toFixed(0)} ms of processor time in 60 s, ${with1.ws.toFixed(0)} MB (${with1.priv.toFixed(0)} MB private)`);
  check('cost-at-rest', with1.cpu - with0.cpu - (rest0.cpu - without.cpu) < 120 && with1.priv - rest0.priv < 40, `${(with1.cpu - with0.cpu - (rest0.cpu - without.cpu)).toFixed(0)} ms more in a minute, ${(with1.priv - rest0.priv).toFixed(0)} MB more`);

  async function ordinary(name, what, fn) {
    asked.length = 0;
    const a = usage(pid); const t = Date.now();
    const n = fn();
    const took = Date.now() - t;
    await sleep(4000);
    const b = usage(pid);
    check(`ordinary-${name}`, asked.length === 0 && !n, `${what}, ${(took / 1000).toFixed(1)} s, helper ${(b.cpu - a.cpu).toFixed(0)} ms${n ? `, did not run: ${n}` : ''}${asked.length ? `, asked: ${JSON.stringify(asked)}` : ''}`);
    for (const h of g.status().held) g.allow(h.pid);
  }
  const mode = (m, d) => () => { const r = run(tool, [m, d]); return r.status ? `exit ${r.status}` : ''; };
  const ok = (r, max = 0) => (r.status > max || r.status === null ? `exit ${r.status}` : '');
  await ordinary('photo-export', `${FILES} files, every photo saved again in place`, mode('photos', work.photos));
  await ordinary('cloud-sync', `${FILES} files, each new version put in place of the old one`, mode('sync', work.sync));
  await ordinary('office-saves', `${FILES} documents saved the way Word does`, mode('office', work.office));
  await ordinary('video-export', '12 films of 12 MB written over older ones, header last', mode('video', work.video));
  await ordinary('git', 'four checkouts between two branches that differ in every file, then gc', () => { let e = ''; for (const b of ['one', 'two', 'one', 'two']) e = e || ok(git('checkout', '-f', b)); return e || ok(git('gc')); });
  await ordinary('unzip', `7-Zip unpacks ${FILES} files over the ones there`, () => ok(run(sevenZip, ['x', '-aoa', `-o${work.unzip}`, archive])));
  await ordinary('zip-each', '7-Zip packs each file by itself and deletes the original', () => { let e = ''; for (const f of walk(work.zipall).slice(0, 80)) e = e || ok(run(sevenZip, ['a', '-sdel', `${f}.7z`, f])); return e; });
  await ordinary('zip-password', '7-Zip packs each file with a password and deletes the original', () => { let e = ''; for (const f of walk(work.locked).slice(0, 80)) e = e || ok(run(sevenZip, ['a', '-sdel', '-pabc', '-mhe=on', `${f}.7z`, f])); return e; });
  await ordinary('restore', `robocopy brings ${FILES} files back from a backup, then backs them up again`, () => ok(run('robocopy', [mirror, work.backup, '/MIR', '/IS']), 7) || ok(run('robocopy', [work.backup, mirror, '/MIR']), 7));
  await ordinary('game-update', 'a game replaces 800 packed files of random data and 160 pictures', () => mode('game', work.game)() || mode('game', work.game)());
  await ordinary('text-replace', 'words replaced in every note and sheet', mode('text', work.text));
  await ordinary('bulk-rename', `${FILES} files renamed, or given another ending`, mode('number', work.number));
  await ordinary('clean-up', `${FILES} files deleted`, mode('delete', work.delete));
  await ordinary('compress-folder', 'Windows compresses the folder (compact)', () => ok(run('compact', ['/c', '/s:' + work.compact, '/i', '/q'])));
  await ordinary('npm-install', 'npm installs two large packages', () => { const d = path.join(docs, 'project'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'package.json'), '{}'); return ok(run('cmd', ['/c', 'npm', 'install', '--no-audit', '--no-fund', 'typescript', 'date-fns'], { cwd: d })); });

  async function caught({ mode: m, wait, r, dir, busy }, exe, other, by) {
    asked.length = 0;
    const before = snapshot(dir);
    before.delete(path.join(dir, 'made-by-the-sentinel-test.marker'));
    const noise = by && by !== 'sync' ? spawn(other, [by, dir, '300'], { stdio: 'ignore' }) : busy ? spawn(other, ['sync', busy, '5'], { stdio: 'ignore' }) : null;
    if (noise) await sleep(1500);
    const t = Date.now();
    const clock = path.join(base, `clock-${path.basename(exe)}.bin`);
    fs.rmSync(trace, { force: true });
    const p = spawn(exe, [m, dir, String(wait)], { stdio: 'ignore', env: { ...process.env, WORK_CLOCK: clock } });
    const seen = await until(30000, () => asked[0] || (p.exitCode !== null && Date.now() - t > 4000 ? 'ended' : null));
    await sleep(700);
    const n1 = lost(before);
    await sleep(1000);
    const n2 = lost(before);
    // At full speed 400 small files are gone in a fifth of a second: named after the fact is the least it must do.
    const right = seen && (seen.state === 'paused' || (seen.state === 'over' && wait === 0)) && seen.name === path.basename(exe);
    const row = { mode: m, wait, r, changed: n1, still: n1 === n2, right, others: asked.filter((x) => x.name && x.name !== path.basename(exe)).map((x) => x.name), ms: asked[0] ? asked[0].at - t : null, ended: p.exitCode !== null };
    say(`${busy ? 'mixed' : 'caught'} ${m} ${wait} ms #${r}: ${right ? (seen.state === 'paused' ? 'paused' : 'too quick, but named') : `NOT paused (${JSON.stringify(asked[0] || seen)})`}, ${n1} of ${before.size} files changed${n1 === n2 ? '' : `, then ${n2}`}, ${row.ms} ms after it started`);
    for (const h of g.status().held) await g.stop(h.pid);
    if (p.exitCode === null) p.kill();
    if (noise) noise.kill();
    await sleep(500);
    {
      // Kept as it is, one pair of files a round, and read afterwards.
      const to = path.join(out, 'trace', `${path.basename(exe, '.exe')}-${m}`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      try { fs.copyFileSync(trace, `${to}.txt`); fs.copyFileSync(clock, `${to}.bin`); } catch (e) { say(`  no times for this round: ${e.code}`); }
    }
    return row;
  }
  const rows = [];
  for (const x of rounds) rows.push(await caught(x, copy(`stranger-${rows.length}.exe`)));
  for (const [m, wait] of styles) {
    const of = rows.filter((x) => x.mode === m && x.wait === wait);
    check(`caught-${m}-${wait}`, of.every((x) => x.right && x.still), `${of.filter((x) => x.right).length} of ${of.length} paused or named; files changed first: ${of.map((x) => x.changed).join(', ')} of ${FILES}`);
  }
  const mix = [];
  for (const x of mixed) mix.push(await caught(x, copy(`stranger-m${x.r}.exe`), copy('syncer.exe')));
  check('mixed', mix.every((x) => x.right && x.still), `the right one of two busy programs paused ${mix.filter((x) => x.right).length} of ${mix.length}; files changed first: ${mix.map((x) => x.changed).join(', ')}`);

  const hard = [];
  for (const x of burst) hard.push(await caught(x, copy(`stranger-h${hard.length}.exe`), copy('syncer.exe')));
  check('burst', hard.every((x) => x.right && x.still), `the right one of two at full speed ${hard.filter((x) => x.right).length} of ${hard.length}; files changed first: ${hard.map((x) => x.changed).join(', ')}`);

  // One damaged file first, a program writing hard for 1.6 s (three rounds) or half a second (three), then the rest: all that it wrote meanwhile is no sign.
  // In the last three, two damaged files a second apart come first: half a second after those looks like their own pace.
  const strays = [];
  for (const x of stray) {
    const one = copy('stranger-one.exe');
    if (x.r < 4) run(one, ['noise-over', x.one]); else setTimeout(() => spawn(one, ['noise-over', x.one, '1000'], { stdio: 'ignore' }), x.r < 7 ? 1000 : 0);
    strays.push(await caught(x, copy(`stranger-o${x.r}.exe`), copy('syncer.exe')));
  }
  check('stray', strays.every((x) => x.right && x.still && !x.others.length), `one stray file or two, then the rest at full speed beside a busy program: the right one ${strays.filter((x) => x.right && !x.others.length).length} of ${strays.length}; files changed first: ${strays.map((x) => x.changed).join(', ')}`);

  // Beside a program that has the folder open (an editor), one that opens every file that changed (a backup), and one that
  // writes without a pause (a download): all of them give more signs than the one that writes once to each file.
  const by = [];
  for (const x of beside) by.push(await caught(x, copy(`stranger-b${x.r}.exe`), copy(`${x.other}er.exe`), x.other));
  check('bystander', by.every((x) => x.right && x.still && !x.others.length), `the right one paused, and never an editor, a backup or a busy program beside it, ${by.filter((x) => x.right && !x.others.length).length} of ${by.length}; files changed first: ${by.map((x) => x.changed).join(', ')}`);

  // After a rest the guard has let go of its list of programs and makes a new one: nothing counted for the last catch may
  // stand in the way of this one (1 and 3), nor files changed while 200 more programs make the list slow (2),
  // nor what a busy program wrote since it had the list made, a second and a half before the first damage (4 and 5).
  const rested = [];
  for (const x of again) {
    const many = Array.from({ length: x.r === 2 ? 200 : 0 }, () => spawn('ping', ['-n', '90', '127.0.0.1'], { stdio: 'ignore', windowsHide: true }));
    await sleep(22000);
    rested.push(await caught(x, copy(`stranger-n${x.r}.exe`), x.busy && copy('syncer.exe')));
    many.forEach((w) => w.kill());
  }
  check('after-a-rest', rested.every((x) => x.right && x.still && !x.others.length && x.changed < 20), `${rested.filter((x) => x.right).length} of ${rested.length} paused 22 s after the last catch, the second with 200 more programs running, the last two beside a busy one; files changed first: ${rested.map((x) => x.changed).join(', ')} of ${FILES}`);

  // The hidden decoy comes first in the folder: scrambled with one more file, that is certain, and it is ended at once.
  asked.length = 0;
  const pics0 = snapshot(pictures);
  const d = spawn(copy('stranger-d.exe'), ['noise-over', pictures, '20'], { stdio: 'ignore' });
  const first = await until(15000, () => asked[0]);
  await sleep(1000);
  check('decoy', Boolean(first) && first.state === 'ended' && first.name === 'stranger-d.exe' && (d.exitCode !== null || d.signalCode !== null), `${first ? `${first.state} ${first.name}` : 'nothing said'}; files changed first, the decoy among them: ${lost(pics0)} of ${pics0.size - 1}`);

  // The person's own tool that locks files because they asked it to: paused, let go on, and it finishes.
  asked.length = 0;
  const own0 = snapshot(own);
  const mine = spawn(copy('mytool.exe'), ['noise-beside', own, '20'], { stdio: 'ignore' });
  const q = await until(15000, () => asked[0]);
  await sleep(1000);
  const paused = mine.exitCode === null && Boolean(q);
  if (q) g.allow(q.pid);
  await until(20000, () => mine.exitCode !== null);
  check('allowed', paused && mine.exitCode === 0 && asked.length === 1 && lost(own0) === own0.size - 1, `asked once: ${asked.length === 1}, then finished ${lost(own0)} of ${own0.size - 1} files, exit ${mine.exitCode}`);

  const wronged = fs.existsSync(innocent) ? fs.readFileSync(innocent, 'utf8').trim() : '';
  check('innocent', !wronged, `programs paused that had nothing to do with it: ${wronged || 'none'}`);
  const end = usage(pid);
  say(`cost: helper after all of it: ${end.ws.toFixed(0)} MB (${end.priv.toFixed(0)} MB private)`);
  await g.off();
  check('decoy-removed', !fs.existsSync(path.join(docs, guard.DECOY)), 'the decoy is gone once the guard is off');
  watching.stop();
  say(`checks failed: ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { say(`FAIL bench: ${err.stack}`); process.exit(1); });
