'use strict';
/**
 * Temporary: the first round of a fresh helper, many times, with times of every step. Two sources take turns on each machine:
 * "new" is ransomguard.cs as it is, "old" the same without the call of Warm().
 * kinds: plain (Windows' file memory let go before the helper starts, npm install, then the round), busy (the same with
 * the disk kept busy), rest (the helper's own memory let go as well, just before the round).
 * letgo: a file saved in between, and 23 s of rest: the list of programs was made and let go.
 * usage: node ransom-first.js <worktool.exe> <folder> <out> <minutes> [round kind which]
 */
if (!process.env.GITHUB_ACTIONS) { console.error('Only on a GitHub machine.'); process.exit(2); }
const fs = require('fs');
const path = require('path');
const child = require('child_process');
const [tool, base, out, minutes, round, kind, which] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docs = path.join(base, 'Documents');
const mem = path.join(base, 'mem.exe');
const run = (cmd, args, opts = {}) => child.spawnSync(cmd, args, { windowsHide: true, timeout: 280000, encoding: 'utf8', ...opts });
const KINDS = (process.env.KINDS || 'plain,busy,letgo').split(',');

if (!round) {
  (async () => {
    fs.mkdirSync(docs, { recursive: true });
    console.log(run('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Path '${path.join(__dirname, 'ransom-first.cs')}' -OutputAssembly '${mem}' -OutputType ConsoleApplication; (Get-MpComputerStatus).RealTimeProtectionEnabled`]).stdout.trim());
    const most = 60; for (let i = 0; i < most; i++) { run(tool, ['seed', path.join(docs, `set-${i}`), '400']); const d = path.join(docs, `set-${60 + i}`); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'note.txt'), 'some words of a note\n'.repeat(20)); }
    await sleep(125000);
    const end = Date.now() + Number(minutes) * 60000;
    for (let i = 0; i < most && Date.now() < end; i++) {
      const k = KINDS[(i >> 1) % KINDS.length], w = ((i >> 1) + i) % 2 ? 'old' : 'new';
      const load = k === 'busy' ? [1, 2, 3].map((n) => child.spawn(process.execPath, ['-e', `const fs=require('fs'),b=Buffer.alloc(33554432,7),f=fs.openSync(process.argv[1],'w+');for(let i=0;;i++){fs.writeSync(f,b,0,b.length,(i%24)*b.length);fs.fsyncSync(f)}`, path.join(base, `load-${n}.bin`)], { stdio: 'ignore' })) : [];
      const pu = run(mem, ['purge']).stdout;
      const r = run(process.execPath, [__filename, tool, base, out, minutes, String(i), k, w]);
      load.forEach((l) => l.kill());
      const l = (r.stdout.split('\n').find((x) => x.startsWith('{')) || JSON.stringify({ i, k, w, error: (r.stderr || r.stdout || String(r.error)).slice(-300) })).trim();
      console.log(l, pu); fs.appendFileSync(path.join(out, 'first.jsonl'), `${l}\n`);
    }
    process.exit(0);
  })();
} else {
  const browsers = require('../desktop/src/browsers.js');
  const guard = require('../desktop/src/ransomguard.js');
  const trace = path.join(base, `trace-${round}.txt`);
  process.env.RANSOM_TRACE = trace;
  // Marks: process-wide hard faults and this thread's processor cycles, beside the time.
  const swap = (s, a, b) => { if (!s.includes(a)) throw new Error(`not in the source: ${a}`); return s.replace(a, () => b); };
  const marked = (c) => {
    c = `#define BENCH\n${c}`.replace(/\r\n/g, '\n');
    c = swap(c, '  static void Say(string s)', `  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
  [DllImport("kernel32.dll")] static extern bool QueryThreadCycleTime(IntPtr t, out ulong c);
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int c, IntPtr b, int n, out int got);
  static readonly IntPtr room = Marshal.AllocHGlobal(4194304); static int marks;
  static int Hard() { int g, at = 0; if (NtQuerySystemInformation(5, room, 4194304, out g) != 0) return -1; while (true) { if (Marshal.ReadInt64(room, at + 80) == self) return Marshal.ReadInt32(room, at + 16); int n = Marshal.ReadInt32(room, at); if (n == 0) return -2; at += n; } }
  static void M(string what, bool before) { if (what == "respond" ? marks >= 100 : marks % 100 > 6) return; marks += what == "respond" ? 100 : 1; ulong c; long t = Stopwatch.GetTimestamp(); QueryThreadCycleTime(GetCurrentThread(), out c); int h = Hard(); if (before) { t = Stopwatch.GetTimestamp(); QueryThreadCycleTime(GetCurrentThread(), out c); } lock (trace) trace.Add("mark|" + what + "|" + t + "|" + c + "|" + h); }
  static void Say(string s)`);
    c = swap(c, 'else Judged(j); }', 'else { if (j.r == 2) M("judged", true); Judged(j); } }');
    c = swap(c, 'static void Damage(string path, string key) {', 'static void Damage(string path, string key) { M("damage", false);');
    c = swap(c, '    long s1 = Stopwatch.GetTimestamp();', '    M("before-list", false); long s1 = Stopwatch.GetTimestamp();');
    c = swap(c, 'static void Respond(List<Prog> could) {', 'static void Respond(List<Prog> could) { M("respond", false); T("fits", 0, could.Count + "|" + when.Count + "|" + steps + "|" + Nearest());');
    c = swap(c, 'Say("unknown|"', 'Dump(); Say("unknown|"');
    c = swap(c, '{ Warm(); worker = new Thread(Work);', which === 'old' ? '{ M("x", false); trace.Clear(); marks = 0; worker = new Thread(Work);' : '{ M("x", false); long w0 = Stopwatch.GetTimestamp(); Warm(); long w1 = Stopwatch.GetTimestamp(); trace.Clear(); marks = 0; T("warm", w0, ((w1 - w0) / 10000.0).ToString(System.Globalization.CultureInfo.InvariantCulture)); worker = new Thread(Work);');
    return c;
  };
  const log = []; const asked = []; const data = {};
  const g = guard.create({
    helper: { ...browsers, ransomListen: (x) => browsers.ransomListen(x && { ...x, code: marked(x.code) }) },
    store: { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = v; } },
    me: 'C:\\none\\Sentinel.exe', log: (t) => log.push(t),
    dirs: () => ({ watch: [docs], decoys: [docs] }), signedBy: async () => null, stopProgram: async () => ({ quarantined: null }),
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }, stoppedNow: () => null,
    endTree: async (pid) => run('taskkill', ['/PID', String(pid), '/T', '/F']).status === 0,
    ask: (m, d) => asked.push(d), onChange: () => {}
  });
  (async () => {
    const real = child.spawn; let helper = null;
    child.spawn = (...a) => { const p = real(...a); if (a[0] === 'powershell.exe') helper = p; return p; };
    browsers.watch({ onChange: () => {}, others: { names: [], onChange: () => {} } });
    await sleep(6000);
    const s0 = Date.now(); await g.start();
    while (!g.status().active && Date.now() - s0 < 130000) await sleep(20);
    const on = Date.now() - s0;
    if (!g.status().active) throw new Error(`not started: ${log.join(';')}`);
    await sleep(3000);
    const p = path.join(docs, `project-${round}`); fs.mkdirSync(p); fs.writeFileSync(path.join(p, 'package.json'), '{}');
    run('cmd', ['/c', 'npm', 'install', '--no-audit', '--no-fund', 'typescript', 'date-fns'], { cwd: p, stdio: 'ignore' });
    await sleep(4000);
    if (kind === 'letgo') { const f = path.join(docs, `set-${60 + Number(round)}`, 'note.txt'); fs.writeFileSync(f, 'saved again, in words\n'.repeat(20)); await sleep(23000); }
    let trim = '';
    if (kind === 'rest') { const h = run('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' AND ParentProcessId=${process.pid}" | Where-Object { $_.CommandLine -match 'EncodedCommand' } | Select-Object -First 1).ProcessId`]).stdout.trim(); trim = run(mem, ['trim', h]).stdout; await sleep(500); }
    const dir = path.join(docs, `set-${round}`);
    const exe = path.join(base, 'tools', `stranger-${round}.exe`); fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.copyFileSync(tool, exe);
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const files = walk(dir).map((f) => { fs.readFileSync(f); return [f, fs.statSync(f).mtimeMs]; });   // read first, as the bench does: then the program is quick
    const w = child.spawn(exe, ['noise-over', dir, '0'], { stdio: 'ignore' });
    const t = Date.now();
    while (!asked.length && Date.now() - t < 15000) await sleep(20);
    await sleep(1800);
    const n = files.filter(([f, m]) => fs.statSync(f).mtimeMs !== m).length;
    const right = asked[0] && ['paused', 'over'].includes(asked[0].state) && asked[0].name === path.basename(exe);
    for (const h of g.status().held) await g.stop(h.pid);
    if (w.exitCode === null) w.kill();
    const T = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split(/\r?\n/).map((l) => l.split('|')) : [];

    const heard = T.find((l) => l[0] === 'heard' && /\\item /.test(l[6]) && l[6].includes(`set-${round}\\`));
    const r2 = (x) => Math.round(x * 100) / 100;
    const o = { i: Number(round), k: kind, w: which, n, right: Boolean(right), state: asked[0] ? asked[0].state : 'none', others: asked.length - (right ? 1 : 0), on };
    const warm = T.find((l) => l[0] === 'warm'); if (warm) o.warm = Number(warm[3]);
    if (heard) {
      const z = Number(heard[3]), at = (v) => r2((Number(v) - z) / 1e4);
      o.heard = [at(heard[1]), at(heard[2])];
      const near = (l) => Number(l[2]) > z;
      const look = T.find((l) => l[0] === 'look' && near(l)); if (look) o.look = [at(look[1]), at(look[2])];
      const m = T.filter((l) => l[0] === 'mark').map((l) => ({ what: l[1], at: at(l[2]), c: Number(l[3]), h: Number(l[4]) }));
      const pick = (x) => m.find((y) => y.what === x);
      const a = pick('judged'), b = pick('damage'), c = pick('before-list'), d = pick('respond');
      if (a && b) o.enter = { ms: r2(b.at - a.at), mcycles: r2((b.c - a.c) / 1e6), hard: b.h - a.h };
      if (a && c) o.toList = r2(c.at - a.at);
      if (d) o.respond = d.at;
      for (const x of ['count', 'pause', 'guilty']) { const l = T.find((y) => y[0] === x && near(y)); if (l) o[x] = at(l[2]); }
      o.seq = m.slice(0, 5).map((x) => `${x.what}@${x.at}h${x.h}`).join(' ');
    }
    if (trim) o.trim = trim;
    const wrote = Number((T.find((l) => l[0] === 'heard' && l[6].includes(`set-${60 + Number(round)}\\`)) || [])[1]); if (wrote && heard) o.restBefore = r2((Number(heard[3]) - wrote) / 1e7);
    if (!right || n > 45 || o.pause > 100) { const z = heard ? Number(heard[3]) : 0; fs.writeFileSync(path.join(out, `trace-${round}-${kind}-${which}.txt`), T.filter((l) => Number(l[2]) >= z).map((l) => l.join('|')).join('\n')); }
    fs.rmSync(trace, { force: true });
    if (!right) o.log = log.slice(-2);
    console.log(JSON.stringify(o));
    process.exit(0);
  })().catch((e) => { console.log(JSON.stringify({ i: Number(round), k: kind, w: which, error: e.stack.slice(0, 300) })); process.exit(1); });
}
