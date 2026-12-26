'use strict';
// What the live scanning reader itself uses while a results page stands still, for several versions on the same desktop
// in turns (GitHub's only, never a person's computer): node scripts/still-cost.js <out> <url> <name>=<watch.js>...
// The last one named is the one whose account the older ones are given.
// Counted in processor cycles. Windows' own processor time is added up in ticks of 15.6 ms, by whoever happens to be
// running at the tick: a reader that works a few milliseconds a second got anything from 0.4 to 1.25 percent for the same
// work. Both are printed. The parts are the reader's own account ([Glide]::Mark in watch.js); a version from before it
// has the same marks put in the same places here.
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');

const REST = 12, WINDOW = 95, WINDOWS = 2;   // seconds: Sentinel rests altogether 120 s after the last input
const one = (text, find, put) => { if (text.split(find).length !== 2) throw new Error(`not once in the older reader: ${find.slice(0, 80)}`); return text.replace(find, () => put); };

// The older reader with the new one's account in it. Nothing it does is changed.
function counted(old, now) {
  if (old.includes('public static void Mark(int part)')) return old;
  const from = now.indexOf('  public static readonly bool Trace'), to = now.indexOf('  static void Edge(');
  const mark = (n) => `[Glide]::Mark(${n})\n`;
  let s = one(old, '  static int[] Profile(', `${now.slice(from, to).replace(/SW\.Now\(\)/g, 'Environment.TickCount')}  static int[] Profile(`);
  s = one(s, '        prev = cur;\n        int rest = ', '        prev = cur;\n        { ulong c; QueryThreadCycleTime(GetCurrentThread(), out c); lookSpent = c; looks++; }\n        int rest = ');
  s = one(s, '  $wasQuiet = $quiet\n', `  [Glide]::Mark($(if ($needRead) { 3 } else { 4 })); $needRead = $false; if ($quiet -ne $wasQuiet) { [Glide]::Rested($quiet) }\n  $wasQuiet = $quiet\n`);
  s = one(s, '  if ($moved) { $pause = 60 }\n', `  ${mark(0)}  if ($moved) { $pause = 60 }\n`);
  s = one(s, "  Step 'pages'\n", `  ${mark(1)}  Step 'pages'\n`);
  const due = '  if ($needRead -and ($url -match $search -or $url -match $mail)) { $forceRead = $false; $readAt = $tick }\n';
  s = one(s, due, due + '  ' + mark(2));
  const find = '    try { $found = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $linkCond) } catch { $found = $null } finally { $scope.Dispose() }\n';
  s = one(s, find, find + '    ' + mark(5));
  const stop = '    $sw.Stop()\n    $lastCount = $list.Count\n    # Whether the page';
  return one(s, stop, '    ' + mark(7) + stop);
}
module.exports = { counted };
if (require.main !== module) return;

const [out, url, ...named] = process.argv.slice(2);
const say = (s) => { console.log(s); fs.appendFileSync(path.join(out, 'still-cost.txt'), s + '\n'); };
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
const versions = named.map((n) => ({ name: n.split('=')[0], ...require(path.resolve(n.split('=')[1]))._test }));
const HELP = `
Add-Type @"
using System; using System.Diagnostics; using System.Runtime.InteropServices;
public static class C {
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("kernel32.dll")] static extern bool QueryProcessCycleTime(IntPtr p, out ulong c);
  public static void Front(IntPtr h) { ShowWindow(h, 3); SetForegroundWindow(h); }
  public static void Tap() { SetCursorPos(500, 420); keybd_event(0x11, 0, 0, UIntPtr.Zero); keybd_event(0x11, 0, 2, UIntPtr.Zero); }
  static ulong Of(Process p) { ulong c; QueryProcessCycleTime(p.Handle, out c); return c; }
  public static string Cost(int id) { using (var p = Process.GetProcessById(id)) return Of(p) + " " + p.TotalProcessorTime.TotalMilliseconds; }
  public static double Edge() { double ms = 0; foreach (var p in Process.GetProcessesByName("msedge")) try { ms += Of(p) / 1e6; } catch { } return ms; }
  // How many cycles a second of one core is.
  public static double Rate() { var me = Process.GetCurrentProcess(); double best = 0; for (int i = 0; i < 5; i++) { ulong a = Of(me); var w = Stopwatch.StartNew(); while (w.ElapsedMilliseconds < 200) { } best = Math.Max(best, (Of(me) - a) / w.Elapsed.TotalSeconds); } return best; }
}
"@
while ($null -ne ($l = [Console]::In.ReadLine())) {
  $a = $l.Split(' ')
  $r = try { switch ($a[0]) {
    'rate' { [C]::Rate() }
    'front' { $p = Get-Process msedge | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; [C]::Front($p.MainWindowHandle); [C]::Tap(); $p.MainWindowTitle }
    'tap' { [C]::Tap(); 'ok' }
    'cost' { "$([C]::Cost([int]$a[1])) $([C]::Edge())" }
  } } catch { "failed: $_" }
  [Console]::Out.WriteLine([string]$r); [Console]::Out.Flush()
}`;
const lines = (stream, on) => { let buf = ''; stream.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { on(buf.slice(0, i).trim()); buf = buf.slice(i + 1); } }); };

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const helper = spawn('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(HELP, 'utf16le').toString('base64')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const asked = [];
  lines(helper.stdout, (l) => { const f = asked.shift(); if (f) f(l); });
  const ask = (q) => new Promise((r) => { asked.push(r); helper.stdin.write(q + '\n'); });
  const rate = Number(await ask('rate'));
  say(`one core: ${(rate / 1e6).toFixed(0)} million cycles a second`);
  let edge = '';
  for (const dir of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) { const f = path.join(String(dir), 'Microsoft/Edge/Application/msedge.exe'); if (!edge && fs.existsSync(f)) edge = f; }
  {
    spawn(edge, ['--no-first-run', '--start-maximized', '--hide-crash-restore-bubble', url], { detached: true, stdio: 'ignore' }).unref();
    await wait(15);
    say(`\n${url}: "${await ask('front')}"`);
    const all = versions.map(() => []);
    for (const v of [...all.keys(), ...[...all.keys()].reverse()]) {
      const { SCRIPT, payTitles, readerLaunch } = versions[v];
      const text = counted(SCRIPT, versions[versions.length - 1].SCRIPT).replace('__TEST_PROCESS__', '').replace('__HELPER_DLL__', '');
      const body = payTitles(text), { file, args } = readerLaunch(body, os.tmpdir());
      fs.writeFileSync(file, body, 'utf8');
      const reader = spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, SENTINEL_OVERLAY_TRACE: '1' } });
      os.setPriority(reader.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      let err = '', links = 0, rest = '';
      reader.stderr.on('data', (c) => { err += c; });
      lines(reader.stdout, (l) => { try { const m = JSON.parse(l); if (m.links) links = m.links.length; if (/^rest /.test(m.note)) rest = m.note.replace(/^rest \S+ /, ''); } catch { /* not a line of its own */ } });
      await ask('tap'); await wait(25);   // compiled, first reads done
      for (let w = 0; w < WINDOWS; w++) {
        await ask('front'); await wait(REST);
        const a = (await ask(`cost ${reader.pid}`)).split(' ').map(Number), t = process.hrtime.bigint();
        await wait(WINDOW);
        const b = (await ask(`cost ${reader.pid}`)).split(' ').map(Number), secs = Number(process.hrtime.bigint() - t) / 1e9;
        rest = ''; await ask('tap'); await wait(2);   // the quiet is over: the reader says where it went
        const pct = (b[0] - a[0]) / rate / secs * 100;
        all[v].push(pct);
        say(`${versions[v].name} ${pct.toFixed(3)}% of one core by cycles, ${((b[1] - a[1]) / 10 / secs).toFixed(2)}% by the clock; Edge ${((b[2] - a[2]) * 1e6 / rate / secs * 100).toFixed(2)}%; ${links} links; ${rest || 'no account: ' + err.slice(0, 200)}`);
      }
      reader.kill(); await wait(2);
    }
    const mean = (l) => l.reduce((x, y) => x + y, 0) / l.length;
    say(`mean: ${all.map((l, v) => `${versions[v].name} ${mean(l).toFixed(3)}%`).join(', ')}`);
  }
  helper.stdin.end();
})().catch((e) => { say(`FAILED: ${e.stack}`); process.exit(1); });
