'use strict';
/**
 * Which browsers this computer has, and which are running right now.
 *
 * Sentinel does not need a browser add-on to know a browser is open: it looks
 * at the installed applications and the running processes. This module is what
 * lets the app list "Your browsers" and open or raise one for "Scan with ...".
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// `data`: where the browser keeps its settings on Windows, for the browser checkup (checkup.js). `local` is under
// %LOCALAPPDATA%, `roaming` under %APPDATA%. Chromium keeps profiles in "User Data\Default" and "Profile 1"; Opera
// has kept its profile in the folder itself, and Opera 137 in a Default there (`flat`: both). Gecko lists its profiles in profiles.ini there. `scheme`: the
// browser's own pages (chrome://extensions); `policy`: its key under Software\Policies.
const BROWSERS = [
  { id: 'chrome', name: 'Google Chrome', process: 'chrome', engine: 'chromium', scheme: 'chrome', policy: 'Google\\Chrome', data: [{ local: ['Google', 'Chrome', 'User Data'] }] },
  { id: 'edge', name: 'Microsoft Edge', process: 'msedge', engine: 'chromium', scheme: 'edge', policy: 'Microsoft\\Edge', data: [{ local: ['Microsoft', 'Edge', 'User Data'] }] },
  { id: 'brave', name: 'Brave', process: 'brave', engine: 'chromium', scheme: 'brave', policy: 'BraveSoftware\\Brave', data: [{ local: ['BraveSoftware', 'Brave-Browser', 'User Data'] }] },
  {
    id: 'opera', name: 'Opera', process: 'opera', engine: 'chromium', scheme: 'opera', policy: null,
    data: [{ roaming: ['Opera Software', 'Opera Stable'], flat: true }, { id: 'operagx', name: 'Opera GX', roaming: ['Opera Software', 'Opera GX Stable'], flat: true }]
  },
  { id: 'vivaldi', name: 'Vivaldi', process: 'vivaldi', engine: 'chromium', scheme: 'vivaldi', policy: null, data: [{ local: ['Vivaldi', 'User Data'] }] },
  // A Microsoft Store app on WebView2: its settings are not in a place the checkup can read yet, so it says so.
  { id: 'duckduckgo', name: 'DuckDuckGo', process: 'duckduckgo', engine: 'webview2' },
  { id: 'firefox', name: 'Firefox', process: 'firefox', engine: 'gecko', policy: 'Mozilla\\Firefox', data: [{ roaming: ['Mozilla', 'Firefox'] }] },
  { id: 'librewolf', name: 'LibreWolf', process: 'librewolf', engine: 'gecko', policy: null, data: [{ roaming: ['librewolf'] }] }
];

// Where each browser's executable usually is. The Windows registry is checked
// first; these are fallbacks and the only option on the other platforms.
const CANDIDATES = {
  win32: {
    chrome: ['%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe', '%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe'],
    edge: ['%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe', '%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe'],
    brave: ['%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', '%LocalAppData%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
    firefox: ['%ProgramFiles%\\Mozilla Firefox\\firefox.exe', '%ProgramFiles(x86)%\\Mozilla Firefox\\firefox.exe', '%LocalAppData%\\Mozilla Firefox\\firefox.exe'],
    opera: ['%LocalAppData%\\Programs\\Opera\\opera.exe', '%LocalAppData%\\Programs\\Opera GX\\opera.exe', '%ProgramFiles%\\Opera\\opera.exe'],
    vivaldi: ['%LocalAppData%\\Vivaldi\\Application\\vivaldi.exe'],
    duckduckgo: ['%LocalAppData%\\Microsoft\\WindowsApps\\DuckDuckGo.exe', '%ProgramFiles%\\WindowsApps\\DuckDuckGo.exe'],
    librewolf: ['%ProgramFiles%\\LibreWolf\\librewolf.exe', '%LocalAppData%\\LibreWolf\\librewolf.exe']
  },
  darwin: {
    chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    brave: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
    firefox: ['/Applications/Firefox.app/Contents/MacOS/firefox'],
    opera: ['/Applications/Opera.app/Contents/MacOS/Opera'],
    vivaldi: ['/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
    duckduckgo: ['/Applications/DuckDuckGo.app/Contents/MacOS/DuckDuckGo'],
    librewolf: ['/Applications/LibreWolf.app/Contents/MacOS/librewolf']
  },
  linux: {
    chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/snap/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
    brave: ['/usr/bin/brave-browser', '/snap/bin/brave'],
    firefox: ['/usr/bin/firefox', '/snap/bin/firefox'],
    opera: ['/usr/bin/opera'],
    vivaldi: ['/usr/bin/vivaldi', '/usr/bin/vivaldi-stable'],
    duckduckgo: [],
    librewolf: ['/usr/bin/librewolf']
  }
};

const expand = (p) => p.replace(/%([^%]+)%/g, (m, name) => process.env[name] || process.env[name.toUpperCase()] || m);

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

/** Windows: the registered path of a browser, from the App Paths key. */
async function registeredPath(exe) {
  for (const hive of ['HKCU', 'HKLM']) {
    const out = await run('reg', ['query', `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, '/ve']);
    const m = /REG_SZ\s+(.+\.exe)/i.exec(out);
    if (m && fs.existsSync(m[1].trim())) return m[1].trim();
  }
  return null;
}

let installedCache = null;
/** Installed browsers with their executable paths. Cached: installs rarely change while running. */
async function installed() {
  if (installedCache) return installedCache;
  const out = [];
  const table = CANDIDATES[process.platform] || {};
  for (const b of BROWSERS) {
    let exe = null;
    if (process.platform === 'win32') exe = await registeredPath(`${b.process}.exe`);
    if (!exe) exe = (table[b.id] || []).map(expand).find((p) => fs.existsSync(p)) || null;
    if (exe) out.push({ ...b, exe });
  }
  installedCache = out;
  return out;
}

/**
 * Windows: one small PowerShell that stays running and looks at the process list itself every three seconds,
 * printing the browsers only when they change. Starting tasklist every four seconds cost a new process (and its
 * console host) fifteen times a minute, the one thing Sentinel's main process did while nothing else was going on.
 * It ends by itself when Sentinel does: its standard input closes.
 * It also says which window is in front and whose it is, the moment that changes ("front:msedge|1234"): Windows tells it
 * (a WinEvent hook, as screen readers use, which runs nothing inside any other program), and every other part of
 * Sentinel that cares is told from here, so nothing else has to keep asking. "Stop pasted commands" looks at the
 * clipboard often only while a browser is in front, and chat safety reads only the window in front.
 * Windows names a window in that event before it is the one in front (360 of 360 times when another program opened a link
 * in Edge), so Front.Told looks again every 20 ms until it is, for a second at most. Before, this was said up to 3 s late.
 * Asked "clip" on its input, it answers which program wrote the clipboard and how many milliseconds ago a key or the
 * mouse was last used ("clip:powershell|5230"), for wallet guard (clipwatch.js). Asked "busy", it answers whether a
 * game, video or presentation is full screen ("busy:3"), so nothing interrupts it (main.js fullscreenInFront).
 * Told "listen", it hears every clipboard change the moment it happens (a message-only window registered with
 * AddClipboardFormatListener, on its own thread) and says "clipboard:<sequence>|<tick>|<idle ms>|<owner>|<text>". The
 * ("|0" at the end: no text on it, a picture say.) Said once the copy is finished, so the clipboard can be opened then. The
 * text is given only when it is shaped like a wallet address or an IBAN, and is otherwise dropped on the spot: a
 * hijacker swaps the address within milliseconds of the copy, far quicker than any look at the clipboard on a timer.
 * "ransom ..." carries the ransomware guard's part (ransomguard.cs), compiled only when that guard is switched on.
 * Told "changes" instead, it says only that something was copied ("clipboard:<sequence>||||") and never opens the
 * clipboard: wallet guard is off.
 * "quiet" stops it hearing. "clipboard:on" or "clipboard:off" says whether it is listening.
 */
const WATCH_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace SB -Name F -MemberDefinition '[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int p); [DllImport("user32.dll")] public static extern System.IntPtr GetClipboardOwner(); [DllImport("user32.dll")] public static extern bool GetLastInputInfo([In, Out] int[] p); [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int s);'
Add-Type -TypeDefinition @'
using System; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text; using System.Text.RegularExpressions; using System.Threading;
namespace SB {
public static class Clip {
  delegate IntPtr WndProc(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct WNDCLASS { public uint style; public WndProc proc; public int cls, wnd; public IntPtr inst, icon, cursor, bg; public string menu, name; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w, l; public uint t; public int x, y; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassW(ref WNDCLASS c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowExW(int ex, string cls, string name, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr p);
  [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool AddClipboardFormatListener(IntPtr h);
  [DllImport("user32.dll")] static extern int GetMessageW(out MSG m, IntPtr h, uint a, uint b);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref MSG m);
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint f);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr r);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormatW(string s);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int p);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo([In, Out] int[] p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
  static readonly Regex Shape = new Regex("^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{25,106}|(bc1|ltc1|BC1|LTC1)[0-9a-zA-Z]{11,71}|[A-Za-z]{2}[0-9]{2}[A-Za-z0-9 ]{11,40})$");
  static WndProc keep; static IntPtr hwnd; static Thread pump; static volatile bool on, words; static uint done;
  public static void Listen(bool yes, bool text) {
    on = yes; words = text;
    if (yes && pump == null) { pump = new Thread(Run); pump.IsBackground = true; pump.Start(); }
    else Say(yes && hwnd != IntPtr.Zero ? "clipboard:on" : "clipboard:off");
  }
  static void Run() {
    keep = Proc;
    WNDCLASS c = new WNDCLASS(); c.proc = keep; c.name = "SentinelClipboard";
    RegisterClassW(ref c);
    hwnd = CreateWindowExW(0, "SentinelClipboard", "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    if (hwnd == IntPtr.Zero || !AddClipboardFormatListener(hwnd)) { hwnd = IntPtr.Zero; Say("clipboard:off"); return; }
    Say(on ? "clipboard:on" : "clipboard:off");
    Pump();
  }
  internal static void Pump() { MSG m; while (GetMessageW(out m, IntPtr.Zero, 0, 0) > 0) DispatchMessageW(ref m); }
  static IntPtr Proc(IntPtr h, uint m, IntPtr w, IntPtr l) { if (m == 0x031D && on) Changed(); return DefWindowProcW(h, m, w, l); }
  // A program copying through OLE (WPF, Windows Forms, Firefox, Office) first promises its text, then hands it over. Opened
  // between the two, the clipboard waits for that program and the program for the clipboard, until its copy fails (run
  // 53161046112). So nothing of Sentinel's reads it, and nobody here is told, before the program answers a message that
  // asks nothing: it is done, or hands its text over when asked. One that does not answer is either still copying (the
  // first copy a program makes takes the longest) or done and busy. Only what OLE keeps under "DataObject" tells
  // which: its window while the text is promised, 0 once handed over (run 53172655850). That is looked at once per change
  // of the clipboard, in under a millisecond. Text only promised by a program that hangs cannot be pasted either.
  static bool Copying(ref uint s, ref uint seen) {
    IntPtr o = GetClipboardOwner(), r; uint n = GetClipboardSequenceNumber(); StringBuilder c = new StringBuilder(64);
    if (o == IntPtr.Zero || GetClassNameW(o, c, 64) == 0 || c.ToString() != "CLIPBRDWNDCLASS" || SendMessageTimeoutW(o, 0, o, o, 0, 99, out r) != IntPtr.Zero) return false;
    if (n != s) { s = n; return true; }
    if (n == seen || !OpenClipboard(hwnd)) return true;
    seen = n;
    IntPtr d = GetClipboardData(RegisterClipboardFormatW("DataObject")), p = GlobalLock(d);
    bool promised = p != IntPtr.Zero && Marshal.ReadInt32(p) != 0;
    GlobalUnlock(d); CloseClipboard();
    return promised;
  }
  static void Changed() {
    int tick = Environment.TickCount; uint seq = GetClipboardSequenceNumber();
    // One copy is heard two or three times, once for each of its steps. Read after the last, it is not opened again.
    if (seq == done) return;
    int[] li = new int[] { 8, 0 }; GetLastInputInfo(li);
    uint s = 0, seen = 0;
    while (on && Copying(ref s, ref seen)) Thread.Sleep(50);
    if (!on) return;
    seq = GetClipboardSequenceNumber();
    string none = IsClipboardFormatAvailable(13) ? "" : "|0";
    if (!words) { done = seq; Say("clipboard:" + seq + "||||" + none); return; }
    // Read before the owner's name is looked up: that lookup walks every process (tens of ms on a busy machine), and a
    // hijacker swaps within milliseconds. (Not what failed wallet-swap-restored in runs 42533665233 and 42534207196, as
    // this said before: the stand-in there names no window, so no owner was looked up. In run 53138918568 all 19 misses
    // of 1,000 were first addresses Windows had refused, and every one that was copied was read within 1 ms.)
    string t = Read();
    if (t != null) done = seq;
    t = (t ?? "").Trim();
    // Whose text it is, asked again: after the wait above it can be another program's than the one the change came from,
    // and the one the person copied in would be named as the one that swapped the address.
    IntPtr o = GetClipboardOwner();
    if (t.Length > 120 || !Shape.IsMatch(t)) t = "";
    string owner = "";
    if (o != IntPtr.Zero) { int pid; GetWindowThreadProcessId(o, out pid); try { owner = Process.GetProcessById(pid).ProcessName.ToLower(); } catch {} }
    Say("clipboard:" + seq + "|" + (uint)tick + "|" + unchecked((uint)(tick - li[1])) + "|" + owner + "|" + t + none);
  }
  static string Read() {
    for (int i = 0; i < 20; i++) {
      if (OpenClipboard(hwnd)) {
        try {
          IntPtr d = GetClipboardData(13); if (d == IntPtr.Zero) return null;
          IntPtr p = GlobalLock(d); if (p == IntPtr.Zero) return null;
          try { return Marshal.PtrToStringUni(p); } finally { GlobalUnlock(d); }
        } finally { CloseClipboard(); }
      }
      Thread.Sleep(5);
    }
    return null;
  }
  internal static void Say(string s) { lock (Shape) { Console.Out.WriteLine(s); Console.Out.Flush(); } }
}
// The window in front, as Windows says it changes. Check is also called on the loop's slow beat, for a change the hook
// was never told about.
public static class Front {
  delegate void Heard(IntPtr hook, uint ev, IntPtr h, int obj, int child, uint thread, uint ms);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, Heard f, uint pid, uint thread, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int p);
  static Heard keep; static IntPtr last; static int heard; static readonly object gate = new object();
  public static void Start() {
    Thread t = new Thread(() => { keep = (a, b, c, d, e, f, g) => Told(c); SetWinEventHook(3, 3, IntPtr.Zero, keep, 0, 0, 2); Check(); Clip.Pump(); });
    t.IsBackground = true; t.Start();
  }
  static void Told(IntPtr h) {
    int n = ++heard; Check();
    if (last != h) ThreadPool.QueueUserWorkItem(x => { for (int i = 0; i < 50 && n == heard && last != h; i++) { Thread.Sleep(20); Check(); } });
  }
  public static void Check() {
    lock (gate) {
      IntPtr h = GetForegroundWindow();
      if (h == IntPtr.Zero || h == last) return;
      last = h; int id; string n = ""; GetWindowThreadProcessId(h, out id);
      try { n = Process.GetProcessById(id).ProcessName.ToLower(); } catch {}
      Clip.Say("front:" + n + "|" + h.ToInt64());
    }
  }
}
// The Run and RunOnce keys where programs ask to start with Windows: Windows says the moment one changes, so
// defense no longer starts reg.exe every minute to look. Read only: nothing is ever written to them from here.
public static class RunKeys {
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] static extern int RegOpenKeyExW(UIntPtr hive, string sub, int opt, int sam, out IntPtr key);
  [DllImport("advapi32.dll")] static extern int RegNotifyChangeKeyValue(IntPtr key, bool tree, int filter, IntPtr ev, bool async);
  static Thread t; static volatile string said = "";
  public static void Start() {
    if (t != null) { if (said.Length > 0) Clip.Say(said); return; }
    t = new Thread(Run); t.IsBackground = true; t.Start();
  }
  // Name added or removed, or a value changed. The wait is armed again before saying so, so no change falls between.
  static bool Arm(IntPtr k, AutoResetEvent e) { return RegNotifyChangeKeyValue(k, false, 0x1 | 0x4, e.SafeWaitHandle.DangerousGetHandle(), true) == 0; }
  static void Tell(string s) { said = s; Clip.Say(s); }
  static void Run() {
    try {
      UIntPtr me = new UIntPtr(0x80000001u), all = new UIntPtr(0x80000002u);
      UIntPtr[] hives = new UIntPtr[] { me, all, all, me, all, all };
      string run = "Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run", run32 = "Software\\\\WOW6432Node\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run";
      string[] subs = new string[] { run, run, run32, run + "Once", run + "Once", run32 + "Once" };
      IntPtr[] keys = new IntPtr[6]; AutoResetEvent[] evs = new AutoResetEvent[6]; int n = 0;
      for (int i = 0; i < 6; i++) {
        IntPtr k;
        if (RegOpenKeyExW(hives[i], subs[i], 0, 0x20019, out k) != 0) continue;
        AutoResetEvent e = new AutoResetEvent(false);
        if (Arm(k, e)) { keys[n] = k; evs[n] = e; n++; }
      }
      if (n == 0) { Tell("runkeys:off"); return; }
      AutoResetEvent[] waits = new AutoResetEvent[n]; Array.Copy(evs, waits, n);
      Tell(n == 6 ? "runkeys:on" : "runkeys:on|partial");
      while (true) {
        int i = WaitHandle.WaitAny(waits);
        if (!Arm(keys[i], waits[i])) { Tell("runkeys:off"); return; }
        Clip.Say("runkeys:changed");
      }
    } catch { Tell("runkeys:off"); }
  }
}
}
'@
$names = @(__NAMES__)
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$pending = $stdin.ReadLineAsync()
$last = $null; $clock = $null
[SB.Front]::Start()
while ($true) {
  if (-not $clock -or $clock.ElapsedMilliseconds -ge 2900) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $now = (@(Get-Process -Name $names | ForEach-Object { $_.ProcessName.ToLower() }) | Sort-Object -Unique) -join ','
    if ($now -ne $last) { $last = $now; [Console]::Out.WriteLine('running:' + $now); [Console]::Out.Flush() }
    [SB.Front]::Check()
  }
  if ($pending.Wait(3000)) {
    if ($null -eq $pending.Result) { exit }
    if ($pending.Result -eq 'clip') {
      $o = [SB.F]::GetClipboardOwner(); $c = ''
      if ($o -ne [IntPtr]::Zero) { $id = 0; [void][SB.F]::GetWindowThreadProcessId($o, [ref]$id); try { $c = [Diagnostics.Process]::GetProcessById($id).ProcessName.ToLower() } catch {} }
      $li = [int[]](8, 0); [void][SB.F]::GetLastInputInfo($li)
      [Console]::Out.WriteLine('clip:' + $c + '|' + (([int64][Environment]::TickCount - $li[1]) -band 4294967295)); [Console]::Out.Flush()
    }
    elseif ($pending.Result -eq 'busy') { $q = 0; [void][SB.F]::SHQueryUserNotificationState([ref]$q); [Console]::Out.WriteLine('busy:' + $q); [Console]::Out.Flush() }
    elseif ($pending.Result -eq 'listen') { [SB.Clip]::Listen($true, $true) }
    elseif ($pending.Result -eq 'changes') { [SB.Clip]::Listen($true, $false) }
    elseif ($pending.Result -eq 'quiet') { [SB.Clip]::Listen($false, $false) }
    elseif ($pending.Result -eq 'runkeys') { [SB.RunKeys]::Start() }
    elseif ($pending.Result -like 'ransom *') {
      $a = $pending.Result.Substring(7)
      if ($a -like 'code *') { Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($a.Substring(5)))) }
      elseif ('SB.Ransom' -as [type]) { [SB.Ransom]::Tell($a) }
      else { [Console]::Out.WriteLine('ransom:off|compile'); [Console]::Out.Flush() }
    }
    elseif ($pending.Result.StartsWith('load ')) { try { Add-Type -EA Stop -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($pending.Result.Substring(5)))) } catch { [Console]::Out.WriteLine('guard:off|load') } }
    elseif ($pending.Result.StartsWith('guard ')) { [SBG.Guard]::Told($pending.Result.Substring(6)) }
    $pending = $stdin.ReadLineAsync()
  }
}`;
let watcherChild = null;
let watcherRunning = null;   // the helper's latest answer: process names, or null before it has one
let watcherFront = null;     // the program whose window is in front ('' for none), or null before the helper says
let watcherHandle = '';      // that window
let frontHandler = null;     // told each time the window in front changes, and null when the helper ended
const waiters = { clip: [], busy: [] };   // answers owed for "clip" and "busy"
let clipHandler = null;      // wallet guard's ear for clipboard changes, or null when it does not want them
let clipWord = 'listen';      // or 'changes': only that something was copied, never what
let clipHearing = false;     // the helper said "clipboard:on"
let ransom = null;           // the ransomware guard: { hear, code, start } or null when it is off
let guardHandler = null;     // the run guard's ear (runguard.js): 'ready' when the helper starts, its own words, 'gone' when it ended
let runKeysHandler = null;   // defense's ear for Run key changes: 'on', 'on|partial', 'off', 'changed', or 'gone'

// What the helper is started with. All of it is the same on every computer. Windows takes a command line of 32,767
// characters at most, and past that no helper starts at all (tests/desktop.test.js holds it 300 below).
function helperArgs(extra) {
  // Browsers, and any other programs a caller asked about (the remote-control programs of remoteguard.js): one
  // helper looks at them all, so watching more costs no extra process.
  const names = [...BROWSERS.map((b) => b.process), ...extra.filter((n) => /^[a-z0-9_.]{2,40}$/.test(n))].map((n) => `'${n}'`).join(',');
  // Its comment lines stay here, and the spaces its lines start with: they took more than 6,000 characters of the line.
  const script = WATCH_SCRIPT.replace(/^[ \t]*(?:\/\/|#).*\n/gm, '').replace(/^[ \t]+/gm, '').replace('__NAMES__', names);
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

function startProcessWatcher(onNames, extra = [], onGone = null) {
  if (process.platform !== 'win32' || watcherChild) return;
  const { spawn } = require('child_process');
  try {
    watcherChild = spawn('powershell.exe', helperArgs(extra), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch { watcherChild = null; return; }
  try { require('os').setPriority(watcherChild.pid, require('os').constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
  let buf = '';
  watcherChild.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('running:')) { watcherRunning = new Set(line.slice(8).split(',').filter(Boolean)); onNames(); }
      else if (line.startsWith('front:')) {
        [watcherFront, watcherHandle] = line.slice(6).split('|');
        tellFront(watcherFront);
      }
      else if (line.startsWith('clipboard:')) {
        const rest = line.slice(10);
        if (rest === 'on' || rest === 'off') { clipHearing = rest === 'on'; continue; }
        const [seq, tick, idle, owner, text, none] = rest.split('|');
        if (clipHandler) { try { clipHandler({ seq: Number(seq), tick: Number(tick), idle: Number(idle), owner: owner || null, text, plain: none !== '0' }); } catch { /* keep going */ } }
      }
      else if (line.startsWith('clip:')) {
        const [owner, idle] = line.slice(5).split('|');
        const answer = { owner: owner || null, idle: Number(idle) };
        waiters.clip.splice(0).forEach((done) => done(answer));
      }
      else if (line.startsWith('busy:')) {
        const answer = Number(line.slice(5));
        waiters.busy.splice(0).forEach((done) => done(Number.isFinite(answer) ? answer : null));
      }
      else if (line.startsWith('runkeys:')) tellRunKeys(line.slice(8));
      else if (line.startsWith('ransom:')) tellRansom(line.slice(7));
      else if (line.startsWith('guard:')) tellGuard(line.slice(6));
    }
  });
  if (clipHandler) tellHelper(clipWord);
  if (runKeysHandler) tellHelper('runkeys');
  ransomCoded = false;
  startRansom();
  tellGuard('ready');
  const child = watcherChild;
  let ended = false;
  const gone = () => {
    if (ended) return;
    ended = true;
    const current = watcherChild === child || watcherChild === null;   // not a newer helper that already said 'on'
    watcherChild = null; watcherRunning = null; watcherFront = null; clipHearing = false; for (const w of Object.values(waiters)) w.splice(0).forEach((done) => done(null));
    if (current) { tellRansom('gone'); tellRunKeys('gone'); tellGuard('gone'); tellFront(null); if (onGone) onGone(); }
  };
  // Words still on their way when it is ended (every quit) fail with EPIPE: 'exit' takes it from here.
  watcherChild.stdin.on('error', () => {});
  watcherChild.on('exit', gone);
  watcherChild.on('error', gone);
}
function stopProcessWatcher() {
  if (watcherChild) { try { watcherChild.stdin.end(); watcherChild.kill(); } catch { /* gone */ } }
  watcherChild = null; watcherRunning = null; watcherFront = null; clipHearing = false;
}
function tellHelper(word) {
  if (!watcherChild) return;
  try { watcherChild.stdin.write(`${word}\n`); } catch { /* gone: told again when it starts */ }
}

/**
 * Wallet guard hears each clipboard change as it happens: handler({ seq, tick, idle, owner, text, plain }), text only for a
 * wallet-shaped one. With `words` false it hears only that something was copied: nothing is read. null stops it. Asked
 * again each time the helper starts.
 */
function clipListen(handler, words = true) {
  clipHandler = handler || null;
  clipWord = words ? 'listen' : 'changes';
  tellHelper(clipHandler ? clipWord : 'quiet');
}
/**
 * Defense hears when a Run key changes: handler('on' | 'on|partial' | 'off' | 'changed' | 'gone'). 'gone' means the
 * helper ended; it is asked again each time the helper starts.
 */
function runKeysListen(handler) {
  runKeysHandler = handler || null;
  if (runKeysHandler) tellHelper('runkeys');
}
/**
 * Whoever cares which window is in front hears it here: handler(processName, windowHandle) at each change, and
 * handler(null) when the helper ended and nobody knows. Told at once when it is already known.
 */
function frontListen(handler) {
  frontHandler = handler || null;
  if (frontHandler && watcherFront !== null) tellFront(watcherFront);
}
function tellFront(name) {
  if (frontHandler) { try { frontHandler(name, watcherHandle); } catch { /* keep going */ } }
}
/**
 * The ransomware guard (ransomguard.js) runs inside this helper: `guard` is { code, start(), hear(line) }. `code` is
 * its source, handed over once per helper; `start()` gives the line that starts it, asked again each time the helper
 * starts. null stops it.
 */
let ransomCoded = false;
function ransomListen(guard) {
  if (ransom && !guard) tellHelper('ransom stop');
  ransom = guard || null;
  startRansom();
}
function startRansom() {
  if (!ransom || !watcherChild) return;
  if (!ransomCoded) { ransomCoded = true; tellHelper(`ransom code ${Buffer.from(ransom.code, 'utf8').toString('base64')}`); }
  tellHelper(`ransom ${ransom.start()}`);
}
function ransomTell(line) { tellHelper(`ransom ${line}`); }
function tellRansom(line) {
  if (ransom) { try { ransom.hear(line); } catch { /* keep going */ } }
}
/**
 * The run guard lives in the same helper (runguard.cs, sent to it as text once it is up): handler('ready' | its own
 * lines | 'gone'), and guardTell to answer. Returns false when there is no helper to tell.
 */
function guardListen(handler) {
  guardHandler = handler || null;
  if (guardHandler && watcherChild) tellGuard('ready');
}
function guardTell(line) { if (!watcherChild) return false; tellHelper(line); return true; }
function tellGuard(word) {
  if (guardHandler) { try { guardHandler(word); } catch { /* keep going */ } }
}
function tellRunKeys(word) {
  if (runKeysHandler) { try { runKeysHandler(word); } catch { /* keep going */ } }
}

/** True while the helper hears clipboard changes as they happen. */
const clipListening = () => Boolean(watcherChild && clipHearing && clipHandler);

/** The id of the browser whose window is in front, null when another program's is, undefined when not known. */
function inFront() {
  if (!watcherChild || watcherFront === null) return undefined;
  const b = BROWSERS.find((x) => x.process === watcherFront);
  return b ? b.id : null;
}

/**
 * Who wrote the clipboard and how long since a key or the mouse was used: { owner, idle } (owner is a process name,
 * or null), from the running helper. null when the helper is not running or does not answer within a second.
 */
function clipOwner() { return ask('clip'); }

/**
 * Windows' word on whether this is a moment to interrupt (SHQueryUserNotificationState: 2 busy, 3 a Direct3D game
 * full screen, 4 a presentation), from the running helper. null when it cannot say.
 */
function busy() { return ask('busy'); }

function ask(word) {
  if (!watcherChild) return Promise.resolve(null);
  const list = waiters[word];
  return new Promise((resolve) => {
    const done = (answer) => { clearTimeout(timer); resolve(answer); };
    const timer = setTimeout(() => { const i = list.indexOf(done); if (i >= 0) list.splice(i, 1); resolve(null); }, 1000);
    list.push(done);
    try { watcherChild.stdin.write(`${word}\n`); } catch { done(null); }
  });
}

/** Ids of the browsers running right now. */
async function running() {
  // The helper's answer when it is running: no process started to ask.
  if (watcherRunning) return BROWSERS.filter((b) => watcherRunning.has(b.process)).map((b) => b.id);
  let names = new Set();
  if (process.platform === 'win32') {
    const out = await run('tasklist', ['/FO', 'CSV', '/NH']);
    for (const line of out.split(/\r?\n/)) {
      const m = /^"([^"]+)\.exe"/i.exec(line);
      if (m) names.add(m[1].toLowerCase());
    }
  } else {
    const out = await run('ps', ['-axo', 'comm=']);
    for (const line of out.split('\n')) {
      const base = path.basename(line.trim()).toLowerCase();
      if (base) names.add(base.replace(/^google chrome$/, 'chrome').replace(/^microsoft edge$/, 'msedge').replace(/^brave browser$/, 'brave'));
    }
  }
  return BROWSERS.filter((b) => names.has(b.process)).map((b) => b.id);
}

// Put a browser's window in front and maximised: restore it if it is minimised,
// raise it if it is behind something. Windows only lets the program in front hand
// the foreground to another, so a tap of Alt is sent first (the documented way to
// be allowed). Prints FRONT when a window was raised, NONE when there is none.
const RAISE = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class FW {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
"@
$p = Get-Process -Name '__NAME__' | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
if (-not $p) { 'NONE'; exit }
[FW]::ShowWindow($p.MainWindowHandle, 3) | Out-Null
[FW]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [FW]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[FW]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
'FRONT'
`;

/**
 * "Scan with <browser>": open it if it is closed, and bring it to the front,
 * maximised, if it is minimised or behind something.
 */
async function bringForward(id, { raise } = {}) {
  const b = (await installed()).find((x) => x.id === id);
  if (!b) throw new Error('That browser is not installed');
  // The live-scanning reader is already running and already has the Windows calls loaded: ask it. That is instant,
  // where starting a PowerShell of our own takes a second or more (several, on a busy computer).
  if (raise) {
    const raised = await raise(b.process);
    if (raised === true) return { ok: true, launched: false, name: b.name };
    if (raised === false) return launch(b);   // no window: the browser is closed (or only in the background)
  }
  if (process.platform === 'win32') {
    const encoded = Buffer.from(RAISE.replace('__NAME__', b.process), 'utf16le').toString('base64');
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], 15000);
    if (/FRONT/.test(out)) return { ok: true, launched: false, name: b.name };
  }
  return launch(b);
}

/** An address opened in that browser, open already or not. main.js gives only the add-on's own (addon.js). */
async function openIn(id, url) {
  const b = (await installed()).find((x) => x.id === id);
  if (!b) throw new Error('That browser was not found on this computer.');
  return launch(b, [url]);
}

async function launch(b, args = b.engine === 'chromium' ? ['--start-maximized'] : []) {
  await new Promise((resolve, reject) => {
    const child = execFile(b.exe, args, { windowsHide: false }, () => {});
    child.on('error', reject);
    child.on('spawn', () => { child.unref(); resolve(); });
  });
  return { ok: true, launched: true, name: b.name };
}

// What Windows opens web links with, by the ProgId it records for https.
const PROG_IDS = [
  [/^ChromeHTML/i, 'chrome'], [/^MSEdgeHTM/i, 'edge'], [/^BraveHTML/i, 'brave'], [/^Firefox/i, 'firefox'],
  [/^Opera/i, 'opera'], [/^VivaldiHTM/i, 'vivaldi'], [/^DuckDuckGo/i, 'duckduckgo'], [/^LibreWolf/i, 'librewolf']
];

/** The browser Windows opens links with, or null. */
async function defaultBrowser() {
  if (process.platform !== 'win32') return null;
  const out = await run('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId']);
  const m = /ProgId\s+REG_SZ\s+(\S+)/.exec(out);
  const hit = m && PROG_IDS.find(([rx]) => rx.test(m[1]));
  return hit ? hit[1] : null;
}

/**
 * The browser "Start scanning" works with: the one chosen in Sentinel, else the computer's default browser, else
 * one that is open, else any installed. null when the computer has no browser Sentinel knows.
 */
async function preferred(chosen) {
  const have = (await installed()).map((b) => b.id);
  if (chosen && have.includes(chosen)) return chosen;
  const def = await defaultBrowser().catch(() => null);
  if (def && have.includes(def)) return def;
  const open = (await running().catch(() => [])).find((id) => have.includes(id));
  return open || have[0] || null;
}

/**
 * Polls the running browsers and reports when one appears or goes away.
 * `onChange(state)` gets { installed: [...], running: [...] }. `everyMs` may be a function, asked before each wait.
 * `others` ({ names, onChange }): more process names to look for in the same helper (Windows only); `onChange` gets
 * the ones running, each time the helper reports a change.
 */
function watch({ onChange, everyMs = 15000, others = null }) {
  let last = '';
  let timer = null;
  let stopped = false;
  const report = async () => {
    try {
      const [inst, run] = await Promise.all([installed(), running()]);
      const state = { installed: inst.map(({ exe, ...rest }) => rest), running: run };
      const key = JSON.stringify(state.running);
      if (key !== last) { last = key; onChange(state); }
    } catch { /* keep going */ }
  };
  // Windows: the helper says when something changes. Elsewhere, or while the helper is not running, poll.
  const extra = (others && others.names) || [];
  const heard = () => {
    if (stopped) return;
    report();
    if (others && watcherRunning) { try { others.onChange(extra.filter((n) => watcherRunning.has(n))); } catch { /* keep going */ } }
  };
  // The window in front and the clipboard depend on the helper: it comes back within seconds, not at the next minute,
  // and more and more slowly if it keeps failing (the live reader's own pace, watch.js). A minute of running resets it.
  let quickExits = 0;
  let startedAt = Date.now();
  const ended = () => {
    if (stopped) return;
    quickExits = Date.now() - startedAt > 60000 ? 0 : quickExits + 1;
    clearTimeout(timer);
    timer = setTimeout(tick, Math.min(300000, 3000 * 2 ** Math.max(0, quickExits - 1)));
  };
  startProcessWatcher(heard, extra, ended);
  const tick = async () => {
    if (stopped) return;
    if (!watcherChild) await report();
    // With the helper running this only looks after it: starts it again if it ended.
    if (process.platform === 'win32' && !watcherChild) { startedAt = Date.now(); startProcessWatcher(heard, extra, ended); }
    if (!stopped) timer = setTimeout(tick, watcherChild ? 60000 : (typeof everyMs === 'function' ? everyMs() : everyMs));
  };
  tick();
  return { stop() { stopped = true; clearTimeout(timer); stopProcessWatcher(); } };
}

module.exports = {
  defaultBrowser, preferred, BROWSERS, installed, running, inFront, clipOwner, busy, clipListen, clipListening, runKeysListen, ransomListen, ransomTell, guardListen, guardTell, frontListen, bringForward, openIn, watch, _test: { WATCH_SCRIPT, helperArgs } };
