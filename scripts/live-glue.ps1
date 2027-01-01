# Are the marks glued to their links while a page scrolls? Run by scripts/live-e2e.ps1 -Mode glue once Sentinel is up,
# on a GitHub-hosted desktop only (never a person's computer). It opens two stand-in results pages and a stand-in inbox
# (scripts/e2e-inbox/search, mail/glue.html), scrolls them in every way a person does, and copies the screen to memory
# as fast as it can meanwhile. Nothing is worked out until the scroll is over; scripts/glue-check.js then reads where
# each link and each mark is from the same picture. Its last lines are PASS or FAIL, one per page and rule.
# Uses $Out, Say, Shot and [K] of live-e2e.ps1. Sets $glueFailed.
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms -TypeDefinition @"
using System; using System.Collections.Generic; using System.Diagnostics; using System.Drawing; using System.Drawing.Imaging; using System.IO; using System.IO.Compression; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Rec {
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
  [DllImport("msvcrt.dll", CallingConvention = CallingConvention.Cdecl)] static extern int memcmp(byte[] a, byte[] b, UIntPtr n);
  static List<byte[]> pics; static StringBuilder seen; static Thread thread; static volatile bool stop; static int W, H;
  public static int Copies; public static double CopyMs;
  public static double Began { get { return began; } }
  static double began;   // when the recording began, on the clock of the reader's own trace (frames.txt)
  // Desktop Duplication: every picture Windows puts on the screen, once, with the moment it was shown. Copying the screen
  // the old way (below, the fallback) waited 25-33 ms a copy on GitHub's desktop and saw one picture in four.
  [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid id, out IntPtr factory);
  [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int type, IntPtr sw, uint flags, IntPtr levels, uint n, uint sdk, out IntPtr device, out int level, out IntPtr context);
  delegate int Enum_(IntPtr me, uint i, out IntPtr got);
  delegate int Dup_(IntPtr me, IntPtr device, out IntPtr dup);
  delegate int Tex_(IntPtr me, uint[] desc, IntPtr data, out IntPtr tex);
  delegate int Next_(IntPtr me, uint ms, IntPtr info, out IntPtr res);
  delegate int Free_(IntPtr me);
  delegate void Part_(IntPtr me, IntPtr to, uint sub, uint x, uint y, uint z, IntPtr from, uint sub2, uint[] box);
  delegate int Map_(IntPtr me, IntPtr tex, uint sub, uint how, uint flags, IntPtr mapped);
  delegate void Unmap_(IntPtr me, IntPtr tex, uint sub);
  static T F<T>(IntPtr o, int slot) { return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(o), slot * IntPtr.Size), typeof(T)); }
  static void Ok(int hr, string what) { if (hr < 0) throw new Exception(what + " 0x" + hr.ToString("x8")); }
  static IntPtr As(IntPtr o, string id) { Guid g = new Guid(id); IntPtr r; Ok(Marshal.QueryInterface(o, ref g, out r), id); return r; }
  static IntPtr device, context, dup, stage; static int sw_, sh_;
  public static string How = "";
  static bool Open(int w, int h) {
    try {
      if (dup == IntPtr.Zero) {
        Guid g = new Guid("770aae78-f26f-4dba-a829-253c83d1b387"); IntPtr factory; Ok(CreateDXGIFactory1(ref g, out factory), "factory");
        string why = "no screen on any adapter"; IntPtr adapter, output; int level;
        for (uint a = 0; dup == IntPtr.Zero && F<Enum_>(factory, 7)(factory, a, out adapter) >= 0; a++) {
          if (F<Enum_>(adapter, 7)(adapter, 0, out output) < 0) continue;
          int hr = D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, out level, out context);
          if (hr < 0) { why = "device 0x" + hr.ToString("x8"); continue; }
          IntPtr one = As(output, "00cddea8-939b-4b83-a340-a685226666cc");
          hr = F<Dup_>(one, 22)(one, device, out dup);
          if (hr < 0) { why = "duplication 0x" + hr.ToString("x8"); dup = IntPtr.Zero; }
        }
        if (dup == IntPtr.Zero) throw new Exception(why);
      }
      if (stage == IntPtr.Zero || sw_ != w || sh_ != h) { Ok(F<Tex_>(device, 5)(device, new uint[] { (uint)w, (uint)h, 1, 1, 87, 1, 0, 3, 0, 0x20000, 0 }, IntPtr.Zero, out stage), "texture"); sw_ = w; sh_ = h; }
      How = "Desktop Duplication"; return true;
    } catch (Exception e) { How = "copies (" + e.Message + ")"; return false; }
  }
  // Every picture shown until stopped. seen's times are when Windows showed it.
  static void Follow(int x, int y, int w, int h) {
    long start = Stopwatch.GetTimestamp(); double per = Stopwatch.Frequency / 1000.0; began = start / per;
    var next = F<Next_>(dup, 8); var free = F<Free_>(dup, 14); var part = F<Part_>(context, 46); var map = F<Map_>(context, 14); var unmap = F<Unmap_>(context, 15);
    IntPtr info = Marshal.AllocHGlobal(64), mapped = Marshal.AllocHGlobal(16);
    byte[] now = new byte[w * h * 4], last = null;
    while (!stop && pics.Count < 700) {
      IntPtr res; int hr = next(dup, 50, info, out res);
      if (hr == unchecked((int)0x887A0027)) continue;   // nothing new on the screen
      if (hr < 0) { How = "stopped early 0x" + hr.ToString("x8"); Marshal.Release(dup); dup = IntPtr.Zero; break; }
      long shown = Marshal.ReadInt64(info, 0); int waiting = Marshal.ReadInt32(info, 16);
      long t0 = Stopwatch.GetTimestamp();
      bool image = last == null || shown != 0;   // 0: only the pointer moved
      if (image) { IntPtr tex = As(res, "6f15aaf2-d208-4e89-9ab4-489535d34f9c"); part(context, stage, 0, 0, 0, 0, tex, 0, new uint[] { (uint)x, (uint)y, 0, (uint)(x + w), (uint)(y + h), 1 }); Marshal.Release(tex); }
      Marshal.Release(res); free(dup);
      if (!image) continue;
      Ok(map(context, stage, 0, 1, 0, mapped), "map");
      IntPtr bits = Marshal.ReadIntPtr(mapped); int pitch = Marshal.ReadInt32(mapped, IntPtr.Size);
      for (int r = 0; r < h; r++) Marshal.Copy(bits + r * pitch, now, r * w * 4, w * 4);
      unmap(context, stage, 0);
      if (waiting > 1 && last != null) Skipped += waiting - 1;
      if (last == null || memcmp(now, last, (UIntPtr)now.Length) != 0) { pics.Add(now); last = now; now = new byte[w * h * 4]; }
      Copies++; CopyMs += (Stopwatch.GetTimestamp() - t0) / per;
      Note(Math.Max(0, shown == 0 ? 0 : (shown - start) / per));
    }
    if (pics.Count > 0) Note((Stopwatch.GetTimestamp() - start) / per);
    Marshal.FreeHGlobal(info); Marshal.FreeHGlobal(mapped);
  }
  public static int Skipped;
  static void Note(double t) { if (seen.Length > 0) seen.Append(','); seen.Append('[').Append(t.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture)).Append(',').Append(pics.Count - 1).Append(']'); }
  static void Copy(Bitmap bmp, Graphics g, int x, int y, byte[] into) {
    g.CopyFromScreen(x, y, 0, 0, bmp.Size, CopyPixelOperation.SourceCopy);
    var d = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
    try { Marshal.Copy(d.Scan0, into, 0, into.Length); } finally { bmp.UnlockBits(d); }
  }
  // Pictures are kept only when they differ from the last.
  public static void Start(int x, int y, int w, int h) {
    pics = new List<byte[]>(); seen = new StringBuilder(); stop = false; W = w; H = h; Skipped = 0; Copies = 0; CopyMs = 0;
    GC.Collect();
    timeBeginPeriod(1);
    bool all = Open(w, h);
    thread = new Thread(() => {
      if (all) { try { Follow(x, y, w, h); } catch (Exception e) { How = "stopped early: " + e.Message; } return; }
      using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppRgb)) using (var g = Graphics.FromImage(bmp)) {
        var clock = Stopwatch.StartNew(); began = Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency;
        byte[] now = new byte[w * h * 4], last = null;
        while (!stop && pics.Count < 700) {
          double t = clock.Elapsed.TotalMilliseconds;
          Copy(bmp, g, x, y, now);
          double took = clock.Elapsed.TotalMilliseconds - t;
          if (last == null || memcmp(now, last, (UIntPtr)now.Length) != 0) { pics.Add(now); last = now; now = new byte[w * h * 4]; }
          Copies++; CopyMs += took;
          Note(t);
          Thread.Sleep(Math.Max(1, 8 - (int)took));
        }
      }
    });
    thread.IsBackground = true; thread.Priority = ThreadPriority.AboveNormal; thread.Start();
  }
  public static string Save(string dir, string file, string page, string name) {
    stop = true; thread.Join();
    using (var z = new GZipStream(File.Create(Path.Combine(dir, file + ".bgra.gz")), CompressionLevel.Fastest)) foreach (var p in pics) z.Write(p, 0, p.Length);
    File.WriteAllText(Path.Combine(dir, file + ".json"), "{\"page\":\"" + page + "\",\"name\":\"" + name + "\",\"w\":" + W + ",\"h\":" + H + ",\"began\":" + began.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture) + ",\"seen\":[" + seen + "]}");
    string s = How + ": " + pics.Count + " pictures of " + Copies + " copies (" + Skipped + " more were shown while one was being copied), " + (CopyMs / Math.Max(1, Copies)).ToString("0.0") + " ms a copy";
    pics = null; GC.Collect();
    return s;
  }
  // Where the page is on the screen: its cyan stripe's top left corner and its magenta foot's bottom. { x, y, bottom }, or null.
  public static int[] Find() {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    using (var bmp = new Bitmap(b.Width, b.Height, PixelFormat.Format32bppRgb)) using (var g = Graphics.FromImage(bmp)) {
      var p = new byte[b.Width * b.Height * 4];
      Copy(bmp, g, 0, 0, p);
      Func<int, int, int, bool> run = (x, y, blue) => { for (int k = 0; k < 8; k++) { int i = (y * b.Width + x + k) * 4; if (p[i] < 215 || (blue == 1 ? p[i + 1] < 215 || p[i + 2] > 40 : p[i + 1] > 40 || p[i + 2] < 215)) return false; } return true; };
      for (int y = 0; y < b.Height - 60; y++) for (int x = 0; x < b.Width - 8; x++) if (run(x, y, 1) && run(x, y + 30, 1) && run(x, y + 60, 1)) {
        for (int f = b.Height - 1; f > y; f--) if (run(x, f, 0)) return new[] { x, y, f + 1 };
        return null;
      }
      return null;
    }
  }
}
"@ -ErrorAction Stop

$raw = Join-Path $Out 'glue'; New-Item -ItemType Directory -Force $raw | Out-Null
$glueFailed = $false
# The results pages' address: a name the reader's own rule takes for a search engine's, that only this desktop knows.
Add-Content "$env:SystemRoot\System32\drivers\etc\hosts" "`r`n127.0.0.1 www.google.test"
Stop-Service W3SVC, WAS -Force -ErrorAction SilentlyContinue
$web = Start-Process python -ArgumentList '-m', 'http.server', '80', '--bind', '127.0.0.1', '--directory', (Join-Path $PSScriptRoot 'e2e-inbox') -PassThru -WindowStyle Hidden -RedirectStandardError "$Out\web.txt"
Start-Sleep 3
try { Say "stand-in results page: $((Invoke-WebRequest 'http://www.google.test/search/' -UseBasicParsing -TimeoutSec 10).StatusCode)" | Out-Null } catch { Say "FAILED: the stand-in results page is not served: $($_.Exception.Message)" | Out-Null; $glueFailed = $true }
# A fresh install's threat lists take half a minute to import: not while scrolling is measured.
for ($i = 0; $i -lt 40; $i++) { if (Select-String -Path "$data\logs\server.log" -Pattern 'name index ready' -Quiet -ErrorAction SilentlyContinue) { break }; Start-Sleep 5 }
Say $(if ($i -lt 40) { "threat lists ready after another $($i * 5) s" } else { "threat lists still importing after $($i * 5) s: measured with that going on" }) | Out-Null

# How the page itself drew the last scroll, as it told the test's web server.
function PageFrames { $l = Select-String -Path "$Out\web.txt" -Pattern 'fps\?frames=(\d+)&ms=(\d+)' -ErrorAction SilentlyContinue | Select-Object -Last 1; if ($l) { $f = $l.Matches[0].Groups; "the page drew $($f[1].Value) frames in $($f[2].Value) ms" } else { 'the page did not say' } }
function Notches($n, $gap, $delta = -120) { for ($k = 0; $k -lt $n; $k++) { [K]::mouse_event(0x0800, 0, 0, $delta, [UIntPtr]::Zero); Start-Sleep -Milliseconds $gap } }
# As people scroll an inbox: strokes of 4 to 6 notches, and a pause of 0.2 to 0.4 s between them.
function Strokes($delta) { $gap = 200, 400, 300, 200, 400, 0; $j = 0; foreach ($c in 5, 4, 6, 5, 4, 6) { Notches $c 40 $delta; Start-Sleep -Milliseconds $gap[$j]; $j++ } }
# The movements. before: made and settled before the recording; go: while it runs. $s: where the scrollbar's thumb is.
$moves = [ordered]@{
  'fast burst'       = @{ go = { Notches 12 30 } }
  'one notch'        = @{ go = { Notches 1 300 } }
  'slow notches'     = @{ go = { Notches 5 400 } }
  'slow notches up'  = @{ before = { Notches 9 60 }; go = { Notches 5 400 120 } }
  'turn mid scroll'  = @{ before = { Notches 3 60 }; go = { Notches 6 45; Notches 5 45 120 } }
  'scrollbar drag'   = @{ go = { [K]::SetCursorPos($s[0], $s[1]) | Out-Null; [K]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); for ($k = 1; $k -le 50; $k++) { [K]::SetCursorPos($s[0], $s[1] + 2 * $k) | Out-Null; [K]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 16 }; [K]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) } }
  'Page Down'        = @{ go = { [K]::Tap(0x22); Start-Sleep -Milliseconds 900; [K]::Tap(0x22) } }
  'Page Down jammed' = @{ go = { Notches 8 60; [K]::Tap(0x22); Start-Sleep -Milliseconds 900; [K]::Tap(0x22) } }
  'Page Up'          = @{ before = { [K]::Tap(0x22); Start-Sleep 1; [K]::Tap(0x22); Start-Sleep 1; [K]::Tap(0x22) }; go = { [K]::Tap(0x21); Start-Sleep -Milliseconds 900; [K]::Tap(0x21) } }
  'Space'            = @{ go = { [K]::Tap(0x20); Start-Sleep -Milliseconds 900; [K]::Tap(0x20) } }
  'Page Down held'   = @{ go = { for ($k = 0; $k -lt 6; $k++) { [K]::Tap(0x22); Start-Sleep -Milliseconds 33 } } }
  'touchpad steps'   = @{ go = { Notches 80 12 -15 } }
  'after a rest'     = @{ rest = 13; go = { Notches 3 120 } }
  'long scroll'      = @{ go = { Notches 40 60 } }
  'strokes down'     = @{ go = { Strokes -120 } }
  'strokes up'       = @{ before = { Notches 40 60 }; go = { Strokes 120 } }
}
$n = 0
function GluePage($page, $url, $names, $browser = 'msedge', $control = $false) {
  $exe = $browser; $open = @('--no-first-run', '--start-maximized', '--hide-crash-restore-bubble', $url)
  if ($browser -eq 'firefox') { $exe = "$env:ProgramFiles\Mozilla Firefox\firefox.exe"; $open = @(if ($ffGlue) { '-profile', $ffGlue }) + @('-new-tab', $url) }
  Start-Process $exe -ArgumentList $open
  Start-Sleep 14
  # Firefox takes its time on some runners (no window after 24 s in run 52003657898): waited for, 60 s more at most.
  for ($n = 0; $n -le 60; $n++) {
    $p = Get-Process $browser -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($p) { break }
    Start-Sleep 1
  }
  if ($n) { Say "${page}: $browser had its window $n s later than usual" | Out-Null }
  if ($p -and $browser -eq 'firefox' -and -not $script:ffAt) { $script:ffAt = Get-Date }
  if ($p) { [K]::ShowWindow($p.MainWindowHandle, 3) | Out-Null; [K]::SetForegroundWindow($p.MainWindowHandle) | Out-Null }
  [K]::Tap(0x11); [K]::SetCursorPos(300, 420) | Out-Null
  Start-Sleep 10
  Shot "glue-$page"
  $at = [Rec]::Find()
  for ($n = 0; -not $at -and $n -lt 30; $n++) { Start-Sleep 1; $at = [Rec]::Find() }
  if (-not $at) { Say "FAILED ${page}: the page was not found on the screen" | Out-Null; $script:glueFailed = $true; return }
  $inbox = $page -like 'inbox*'
  $x = $at[0]; $x -= $(if ($inbox) { 48 } else { 552 })
  $y = $at[1]; $h = $at[2] - $y
  Say "${page}: the page's corner is at $x,$y, $h px tall" | Out-Null
  $script:corner = $x, $y, $h
  # A click on an empty spot gives the scrolling part the keyboard; then the pointer waits where no mark comes.
  $spot = if ($inbox) { @(($x + 13), ($y + 300)) } else { @(($x + 620), ($y + 300)) }
  $wait = if ($inbox) { @(($x + 300), ($y + 300)) } else { $spot }
  $s = if ($inbox) { @(($x + 632), ($y + 64 + 32)) } else { @(([System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width - 11), ($y + 32)) }
  [K]::Click($spot[0], $spot[1])
  foreach ($name in $names) {
    $m = $moves[$name]
    [K]::SetCursorPos($wait[0], $wait[1]) | Out-Null
    [K]::Tap(0x24); Start-Sleep 3
    if ($m.before) { & $m.before; Start-Sleep 3 }
    if ($m.rest) { Start-Sleep $m.rest }
    [Rec]::Start($x, $y, 560, $h)
    Start-Sleep -Milliseconds 400
    if (Test-Path "$Out\frames.txt") { Add-Content "$Out\frames.txt" "# $page, $name" }
    . $m.go
    Start-Sleep -Milliseconds 2500
    $script:n++
    $took = [Rec]::Save($raw, ('{0:D2}-{1}-{2}' -f $script:n, ($page -replace '[^\w]+', '-'), ($name -replace ' ', '-')), $page, $name)
    Say "${page}, ${name}: $took; $(PageFrames)" | Out-Null
  }
  # The same burst with nothing recording: what copying the screen costs the page.
  if ($control) { [K]::Tap(0x24); Start-Sleep 3; Add-Content "$Out\frames.txt" "# $page, recorder off"; Notches 12 30; Start-Sleep 2; Say "${page}, fast burst with the recorder off: $(PageFrames)" | Out-Null }
}
# What a mouse wheel does: measured the same in both browsers, so they can be compared.
$wheel = 'fast burst', 'one notch', 'slow notches', 'slow notches up', 'turn mid scroll', 'after a rest', 'long scroll'
$usual = 'fast burst', 'one notch', 'slow notches', 'slow notches up', 'turn mid scroll', 'scrollbar drag', 'Page Down', 'touchpad steps', 'after a rest'
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
# Pages opening, one after another in the same tab, recorded from before the browser is asked for them (-Mode open). A person has just
# clicked or pressed Enter: a hand that stays on the mouse moves it a little, one that lies still does not. The page scrolls
# (wheel or Page Down) as soon as the app has said where the marks go, while the sweep still plays.
function OpenPage($page, $how) {
  $x, $y, $h = $script:corner
  $script:n++
  $file = '{0:D2}-{1}-{2}' -f $script:n, ($page -replace '[^\w]+', '-'), ($how -replace ' ', '-')
  $at = if ($page -like 'inbox*') { ($x + 300), ($y + 300) } else { ($x + 620), ($y + 300) }
  [K]::SetCursorPos($at[0], $at[1]) | Out-Null
  $seen = @(Get-Content "$Out\frames.txt" -ErrorAction SilentlyContinue).Count
  [Rec]::Start($x, $y, 560, $h)
  Start-Sleep -Milliseconds 200
  $wall = ([DateTime]::UtcNow - [DateTime]'1970-01-01').TotalMilliseconds; $perf = [Diagnostics.Stopwatch]::GetTimestamp() * 1000.0 / [Diagnostics.Stopwatch]::Frequency
  Add-Content "$Out\frames.txt" ("# open $file wall {0:0.0} perf {1:0.0}" -f $wall, $perf)
  [K]::Tap($(if ($how -match 'before') { 0x42 } else { 0x4E }))
  $clock = [Diagnostics.Stopwatch]::StartNew(); $went = $how -notmatch 'scroll|Page Down'; $k = 0
  while ($clock.ElapsedMilliseconds -lt 9000) {
    if ($how -match 'moving') { $k++; [K]::mouse_event(1, $(if ($k % 2) { 1 } else { -1 }), 0, 0, [UIntPtr]::Zero) }
    if (-not $went -and ((Get-Content "$Out\frames.txt" | Select-Object -Skip $seen | Where-Object { $_ -match '^L ' }) -join ' ') -match 'L \d+ 0 0.* L \d+ [1-9]') {
      $went = $true
      if ($how -match 'Page Down') { [K]::Tap(0x22) } else { Notches 6 60 }
    }
    Start-Sleep -Milliseconds 40
  }
  $took = [Rec]::Save($raw, $file, $page, $how)
  Say "${page}, ${how}: $took" | Out-Null
  Start-Sleep 1
}
# A page in a new tab, and how long until its address is known (-Mode tab): opened by another program that has the keyboard (as
# a mail program or a chat does), by one that closes as it does so, by a program that has not the keyboard, or by hand with Ctrl+T. No key and no movement comes after it.
# Still no address after 20 s: one thing a person might do after another, in turn, until there is one.
# -Mode old: the page that opens is one without marks, recorded, and then the two tabs are switched between: are the old page's
# marks still there over the new one (scripts/old-check.js)? -Mode edge: only Edge, only by a program with the keyboard, often.
# Every opening says which arm it was (0, 1, 1, 0, ...): a build made to compare two versions reads it from frames.txt.arm.
if ($Mode -in 'tab', 'old', 'edge') {
  # Firefox as people have it, on its own profile, so that links reach it by the very command Windows has for them.
  $ffGlue = $null
  [regex]::Matches((Get-Content -Raw $PSCommandPath), "'user_(pref\([^']*;)'") | ForEach-Object { $_.Groups[1].Value } | Set-Content -Path "$env:ProgramFiles\Mozilla Firefox\defaults\pref\sentinel-test.js" -Encoding ascii
  $helper = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'tab-opener.ps1'), "$Out\open-this.txt" -PassThru -WindowStyle Hidden
  $edgeExe = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"; $ffExe = "$env:ProgramFiles\Mozilla Firefox\firefox.exe"
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; $button = @(($area.Right - 60), ($area.Bottom - 30))
  function Record($what) { $script:file = '{0}-{1}' -f $id, $what; $x, $y, $h = $script:corner; [Rec]::Start($x, $y, 560, $h); Start-Sleep -Milliseconds 300 }
  function Wall { [long]([DateTime]::UtcNow - [DateTime]'1970-01-01').TotalMilliseconds }
  function Known($id, $s) { $w = [Diagnostics.Stopwatch]::StartNew(); while ($w.Elapsed.TotalSeconds -lt $s) { if (Select-String -Path "$Out\frames.txt" -Pattern "^B look \d+ address \S*fresh=$id " -Quiet) { return $true }; Start-Sleep -Milliseconds 200 }; return $false }
  # Its first click was lost in two runs of two: one that opens nothing.
  Set-Content "$Out\open-this.txt" 'cmd|/c exit'; Start-Sleep 5; [K]::Click($button[0], $button[1]); Start-Sleep 5; [K]::Click($button[0], $button[1]); Start-Sleep 2
  $id = 1000; $turn = 0
  foreach ($b in $(if ($Mode -eq 'edge') { 'msedge' } else { 'firefox', 'msedge' })) {
    GluePage "tab, $b" "http://www.google.test/search/?q=library&bar=hide&fresh=$id" @() $b
    # Firefox is busy with work of its own a minute after its window is up (see below): not measured.
    if ($b -eq 'firefox') { Start-Sleep 80 }
    $ways = if ($b -eq 'firefox') { @('program', 'program', 'by hand', 'by hand', 'behind', 'behind', 'closing', 'closing') * 2 } else { @('program', 'program', 'behind', 'behind') * 2 }
    if ($Mode -eq 'edge') { $ways = @('program') * 24 } elseif ($Mode -eq 'old') { $ways = 'by hand', 'by hand', 'program', 'program', 'behind', 'behind', 'program', 'program', 'by hand', 'by hand', 'behind', 'behind' }
    foreach ($way in $ways) {
      $arm = (0, 1, 1, 0)[$turn++ % 4]; Set-Content "$Out\frames.txt.arm" $arm
      $id++; $url = "http://www.google.test/$(if ($Mode -eq 'old') { 'plain.html?q=notes' } else { 'search/?q=library&bar=hide' })&tab=1&fresh=$id"
      $x, $y, $null = $script:corner
      [K]::Click(($x + 620), ($y + 300)); Start-Sleep 5
      $line = if ($b -eq 'firefox') { "$ffExe|-osint -url `"$url`"" } else { "$edgeExe|--single-argument $url" }
      if ($way -in 'program', 'closing') { if ($way -eq 'closing') { Set-Content "$Out\open-this.txt.hide" 1 }; Set-Content "$Out\open-this.txt" $line; [K]::SetCursorPos($button[0], $button[1]) | Out-Null; Start-Sleep 1 }
      $tell = "$b, $way, arm $arm"
      if ($Mode -eq 'old') { Record 'open' }
      Add-Content "$Out\frames.txt" "# tab $id $tell wall $(Wall)"
      if ($way -in 'program', 'closing') { [K]::Click($button[0], $button[1]) }
      elseif ($way -eq 'behind') { $exe, $rest = $line -split '\|', 2; Start-Process $exe -ArgumentList $rest }
      else { [K]::Combo(0x11, 0x54); Start-Sleep -Milliseconds 700; [System.Windows.Forms.SendKeys]::SendWait($url); Add-Content "$Out\frames.txt" "# enter $id wall $(Wall)"; [System.Windows.Forms.SendKeys]::SendWait('~') }
      if (-not (Known $id 20)) {
        Shot "tab-$id-no-address"
        $main = (Get-Process $b -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
        foreach ($do in 'mouse', 'key', 'front', 'click' | Get-Random -Count 4) {
          Add-Content "$Out\frames.txt" "# try $id $do wall $(Wall)"
          if ($do -eq 'mouse') { [K]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero) } elseif ($do -eq 'key') { [K]::Tap(0x11) } elseif ($do -eq 'front') { [K]::SetForegroundWindow($main) | Out-Null } else { [K]::Click(($x + 620), ($y + 300)) }
          if (Known $id 5) { break }
        }
      } else { Start-Sleep 3 }
      if ($Mode -eq 'old') {
        [Rec]::Save($raw, $file, 'results', "$tell, open") | Out-Null
        # The first tab and the last one, by their numbers. After a link from outside Firefox may not have the keyboard: a click first.
        [K]::Click(($x + 620), ($y + 300))
        foreach ($to in 'back', 'away') { Start-Sleep 2; Record $to; Add-Content "$Out\frames.txt" "# switch $id $to wall $(Wall)"; [K]::Combo(0x11, $(if ($to -eq 'back') { 0x31 } else { 0x39 })); Start-Sleep 4; [Rec]::Save($raw, $file, 'results', "$tell, $to") | Out-Null }
      }
      Remove-Item "$Out\open-this.txt.hide" -ErrorAction SilentlyContinue; Start-Sleep 1
      # Back to the tab from before. A page that never opened has no tab to close: the only one there is would end the browser.
      [K]::Click(($x + 620), ($y + 300)); Start-Sleep -Milliseconds 500
      if (Select-String -Path "$Out\web.txt" -Pattern "tab=1&fresh=$id " -Quiet) { [K]::Combo(0x11, 0x57) } elseif ($way -eq 'by hand') { [K]::Combo(0x11, 0x57) } else { Say "${b}, ${way}: page $id never opened" | Out-Null }
      if ($Mode -eq 'old') { Start-Sleep 1; [K]::Combo(0x11, 0x31) }
      Start-Sleep 4
    }
    # A page of results left open for 12 s, and one that is a single big frame: do its marks stay?
    if ($Mode -eq 'old') {
      foreach ($what in 'framed', 'framed', 'ordinary', 'ordinary') {
        $arm = (0, 1, 1, 0)[$turn++ % 4]; Set-Content "$Out\frames.txt.arm" $arm; $id++
        [K]::Click(($x + 620), ($y + 300)); Start-Sleep 1; [K]::Combo(0x11, 0x54); Start-Sleep 1
        [System.Windows.Forms.SendKeys]::SendWait("http://www.google.test/search/$(if ($what -eq 'framed') { 'framed.html' })?q=library&bar=hide&fresh=$id"); Add-Content "$Out\frames.txt" "# stay $id $what wall $(Wall)"; [System.Windows.Forms.SendKeys]::SendWait('~')
        Start-Sleep 5; Record 'stay'; for ($k = 0; $k -lt 12; $k++) { [K]::mouse_event(1, $(if ($k % 2) { 3 } else { -3 }), 0, 0, [UIntPtr]::Zero); Start-Sleep 1 }
        [Rec]::Save($raw, $file, 'results', "$b, $what, arm $arm, stay") | Out-Null
        Shot "$b-$what-$arm"
        [K]::Combo(0x11, 0x57); Start-Sleep 1; [K]::Combo(0x11, 0x31); Start-Sleep 3
      }
    }
    Get-Process $b -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
  }
  foreach ($s in $web, $inboxServer, $helper) { if ($s) { Stop-Process -Id $s.Id -Force -ErrorAction SilentlyContinue } }
  node (Join-Path $PSScriptRoot 'tab-check.js') $Out | ForEach-Object { Say $_ }
  if ($Mode -eq 'old') { node (Join-Path $PSScriptRoot 'old-check.js') $Out | ForEach-Object { Say $_ } }
  return
}
# Does the computer's mouse wait for Sentinel's main process (-Mode hold, scripts/hold-check.js)? This build has a test switch
# (scripts/hold-main.js): the main process stands still for 2 s in the middle of a scroll, as built and with the hook the overlay had until 1.25.0.
# First, in both browsers: a flagged mark explains itself under the pointer, at 125% too (the most this screen takes). And what the mouse costs at rest, moving and turning its wheel.
if ($Mode -eq 'hold') {
  $ffGlue = Join-Path $env:RUNNER_TEMP 'ff-glue'; New-Item -ItemType Directory -Force $ffGlue | Out-Null
  [regex]::Matches((Get-Content -Raw $PSCommandPath), "'(user_pref\([^']*;)'") | ForEach-Object { $_.Groups[1].Value } | Set-Content -Path (Join-Path $ffGlue 'user.js') -Encoding ascii
  $script:did = 0
  function Do-It($what) { $script:did++; Set-Content "$Out\frames.txt.do" "$did $what" -Encoding ascii }
  # In the overlay's own pixels, which are not the screen's at 125%: as a part of the whole screen then, which no scaling changes.
  $zoom = 1; $placed = $false
  function PointAt($px, $py) {
    if ($placed) { [K]::SetCursorPos($px, $py) | Out-Null; return }
    if ($zoom -eq 1) { [K]::SetCursorPos($px, $py) | Out-Null; [K]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero); return }
    [K]::mouse_event(0x8001, [int](($px + 1) * $zoom * 65535 / $wide[0]), [int]($py * $zoom * 65535 / $wide[1]), 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 100; Say "pointer sent to $(($px + 1) * $zoom),$($py * $zoom); this script sees it at $([System.Windows.Forms.Cursor]::Position)" | Out-Null
  }
  $wide = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width, [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height
  function Tip($b, $when) {
    [K]::SetCursorPos(5, 600) | Out-Null; [K]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero); [K]::Tap(0x24); Start-Sleep 4
    $k = Get-Content "$Out\frames.txt" | Where-Object { $_ -match '^K ' } | Select-Object -Last 1
    $before = @(Get-Content "$Out\frames.txt" | Where-Object { $_ -match '^T ' }).Count
    if ($k) { $at = $k.Split(' ', 4); PointAt ([int]$at[1] - 30) ([int]$at[2]); Start-Sleep -Milliseconds 300; PointAt ([int]$at[1] - 1) ([int]$at[2]); Start-Sleep 2 }
    Shot "tip-$b-$when"
    $t = @(Get-Content "$Out\frames.txt" | Where-Object { $_ -match '^T ' }) | Select-Object -Skip $before -Last 1
    $ok = $k -and $t -and $t.EndsWith($at[3])
    Say "$(if ($ok) { 'ok  ' } else { 'FAIL' }) ${b}, ${when}: the pointer rests on a flagged mark ($k); its card: $t" | Out-Null
    if (-not $ok) { $script:glueFailed = $true }
  }
  function Used {
    $all = Get-CimInstance Win32_Process -Filter "Name='Sentinel.exe' OR Name='powershell.exe'"; $own = @($all | Where-Object { $_.Name -eq 'Sentinel.exe' } | ForEach-Object { $_.ProcessId })
    $r = [ordered]@{ main = 0.0; reader = 0.0; renderers = 0.0; gpu = 0.0 }
    foreach ($q in $all) {
      $role = if ($q.Name -eq 'powershell.exe') { if ($own -contains $q.ParentProcessId) { 'reader' } } elseif ($q.CommandLine -match '--type=renderer') { 'renderers' } elseif ($q.CommandLine -match '--type=gpu') { 'gpu' } elseif ($q.CommandLine -notmatch '--type=') { 'main' }
      if ($role) { $h = Get-Process -Id $q.ProcessId -ErrorAction SilentlyContinue; if ($h) { $r[$role] += [K]::Cycles($h.Handle) } }
    }
    return $r
  }
  function Cost($b, $what, $go) {
    $a = Used; $w = [Diagnostics.Stopwatch]::StartNew(); while ($w.Elapsed.TotalSeconds -lt 20) { . $go }; $s = $w.Elapsed.TotalSeconds; $z = Used
    Say "cost, $b, ${what}: $(($z.Keys | ForEach-Object { '{0} {1:N2}%' -f $_, (($z[$_] - $a[$_]) / $rate / $s * 100) }) -join ', ') of one core" | Out-Null
  }
  $rate = [K]::Rate()
  foreach ($b in 'firefox', 'msedge') {
    GluePage "inbox, $b" 'http://127.0.0.1:47900/mail/glue.html?scams=1' @() $b
    if ($b -eq 'firefox') { Start-Sleep 70 }   # its own work after a start (see below)
    Tip $b 'usual'
    # Placed by a program, with no mouse input at all: what a finger or a pen looks like to the reader.
    $placed = $true; Tip $b 'placed without the mouse'; $placed = $false
    $x, $y, $null = $script:corner; [K]::SetCursorPos(($x + 300), ($y + 300)) | Out-Null; Start-Sleep 15
    Cost $b 'at rest' { Start-Sleep 20 }
    Cost $b 'mouse moving' { [K]::mouse_event(1, 2, 1, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 15; [K]::mouse_event(1, -2, -1, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 15 }
    Cost $b 'scrolling' { Notches 12 60; Notches 12 60 120 }
    $n = 0
    foreach ($arm in 'asis', 'hook', 'hook', 'asis', 'asis', 'hook') {
      Do-It 'asis'; Start-Sleep 1; Do-It $arm; Start-Sleep 1
      [K]::SetCursorPos(($x + 300), ($y + 300)) | Out-Null; [K]::Tap(0x24); Start-Sleep 3
      $n++; Add-Content "$Out\frames.txt" "# hold $b $arm $n"
      Do-It 'hold 1000 2000'; Notches 60 60; Start-Sleep 3
    }
    Do-It 'asis'; Start-Sleep 1
    Tip $b 'afterwards'
    if ($b -eq 'msedge') {
      try { Add-Type ([regex]::Match((Get-Content -Raw (Join-Path $PSScriptRoot 'desktop-e2e-lib.ps1')), '(?s)@"\r?\n(.*?class Qa .*?)\r?\n"@').Groups[1].Value) -ErrorAction Stop; Say "scaling 125%: $([Qa]::SetScale(125)), now $([Qa]::Scale())" | Out-Null; $script:zoom = 1.25; Get-Process msedge, Sentinel -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 3; Start-Process $exe -ArgumentList '--hidden'; Start-Sleep 45; Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '--hide-crash-restore-bubble', 'http://127.0.0.1:47900/mail/glue.html?scams=1'; Start-Sleep 12; [K]::Tap(0x11); Start-Sleep 10; Do-It 'tell'; Start-Sleep 1; Tip $b 'at 125%'; Do-It 'hook'; Start-Sleep 1; Tip $b 'at 125%, with the old hook' } catch { Say "no scaling on this runner: $($_.Exception.Message)" | Out-Null }
    }
    Get-Process $b -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
  }
  foreach ($s in $web, $inboxServer) { if ($s) { Stop-Process -Id $s.Id -Force -ErrorAction SilentlyContinue } }
  $old = if (Select-String -Path (Join-Path $PSScriptRoot '..\desktop\src\overlay.js') -Pattern '{ forward: true }' -SimpleMatch -Quiet) { 'hooked' } else { '' }
  node (Join-Path $PSScriptRoot 'hold-check.js') "$Out\frames.txt" $old | ForEach-Object { Say $_ }
  if ($LASTEXITCODE) { $glueFailed = $true }
  return
}
if ($Mode -eq 'open') {
  $ffGlue = Join-Path $env:RUNNER_TEMP 'ff-glue'; New-Item -ItemType Directory -Force $ffGlue | Out-Null
  $prefs = [regex]::Matches((Get-Content -Raw $PSCommandPath), "'(user_pref\([^']*;)'") | ForEach-Object { $_.Groups[1].Value }
  $prefs | Set-Content -Path (Join-Path $ffGlue 'user.js') -Encoding ascii
  foreach ($b in 'firefox', 'msedge') {
    $as = if ($b -eq 'firefox') { ', Firefox' } else { '' }
    # Other addresses in each browser: what was checked in the first is known in the second.
    $from = if ($b -eq 'firefox') { 100 } else { 200 }
    GluePage "results$as" "http://www.google.test/search/?q=library&bar=hide&fresh=$from" @() $b
    if ($b -eq 'firefox') { Start-Sleep 60 }   # its own work after a start (see below)
    foreach ($how in 'hand moving', 'hand still', 'hand moving', 'scroll', 'hand moving', 'hand still', 'scroll', 'Page Down', 'hand moving', 'hand moving, checked before') { OpenPage "results$as" $how }
    GluePage "inbox$as" "http://127.0.0.1:47900/mail/glue.html?fresh=$from" @() $b
    foreach ($how in 'hand moving', 'hand still', 'hand moving', 'scroll') { OpenPage "inbox$as" $how }
    Get-Process $b -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
  }
  foreach ($s in $web, $inboxServer) { if ($s) { Stop-Process -Id $s.Id -Force -ErrorAction SilentlyContinue } }
  node (Join-Path $PSScriptRoot 'open-check.js') $Out | ForEach-Object { Say $_ }
  if ($LASTEXITCODE) { $glueFailed = $true }
  return
}
GluePage 'results, sticky bar' 'http://www.google.test/search/?q=library&bar=sticky' ($usual + 'long scroll') 'msedge' $true
GluePage 'results, hiding bar' 'http://www.google.test/search/?q=library&bar=hide' ($usual + 'long scroll')
GluePage 'inbox' 'http://127.0.0.1:47900/mail/glue.html' ($usual + 'long scroll')
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
# Firefox scrolls by a curve and a distance of its own. Nothing about scrolling is set in this profile: its defaults are
# what is measured. One window, a tab for each page: a second start with the same profile would only show an error.
Say "Firefox $((Get-Item "$env:ProgramFiles\Mozilla Firefox\firefox.exe").VersionInfo.ProductVersion), Windows scrolls $([System.Windows.Forms.SystemInformation]::MouseWheelScrollLines) lines a notch" | Out-Null
$ffGlue = Join-Path $env:RUNNER_TEMP 'ff-glue'; New-Item -ItemType Directory -Force $ffGlue | Out-Null
@('user_pref("browser.aboutwelcome.enabled", false);', 'user_pref("trailhead.firstrun.didSeeAboutWelcome", true);', 'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);',
  'user_pref("browser.startup.homepage_override.mstone", "ignore");', 'user_pref("browser.shell.checkDefaultBrowser", false);', 'user_pref("browser.termsofuse.prompt.enabled", false);',
  'user_pref("termsofuse.acceptedDate", "1735689600000");', 'user_pref("termsofuse.acceptedVersion", 999);', 'user_pref("dom.security.https_first", false);') | Set-Content -Path (Join-Path $ffGlue 'user.js') -Encoding ascii
# Firefox does work of its own a minute after its window is up, and answers the reader late or, with Windows busy too, not
# for seconds (14.4 s at worst in 70 runs). A minute of scrolling on purpose, which is told and never fails the run; the
# recordings that count begin 90 s after the window. A block of 2 s or more in them has a line of its own (glue-check.js).
GluePage 'results, first minute, Firefox' 'http://www.google.test/search/?q=library&bar=sticky' @('slow notches', 'slow notches up', 'slow notches', 'slow notches up', 'turn mid scroll') 'firefox'
if ($ffAt) { $left = 90 - ((Get-Date) - $ffAt).TotalSeconds; if ($left -gt 0) { Start-Sleep ([int][Math]::Ceiling($left)) }; Say "Firefox's window has been up for $([int]((Get-Date) - $ffAt).TotalSeconds) s or more" | Out-Null }
GluePage 'results, sticky bar, Firefox' 'http://www.google.test/search/?q=library&bar=sticky' $wheel 'firefox' $true
GluePage 'results, hiding bar, Firefox' 'http://www.google.test/search/?q=library&bar=hide' $wheel 'firefox'
GluePage 'inbox, Firefox' 'http://127.0.0.1:47900/mail/glue.html' $wheel 'firefox'
GluePage 'inbox with many scams, Firefox' 'http://127.0.0.1:47900/mail/glue.html?scams=1' @('strokes down', 'strokes up', 'strokes down', 'strokes up') 'firefox'
GluePage 'inbox that jams, Firefox' 'http://127.0.0.1:47900/mail/glue.html?jam=1' @('fast burst', 'turn mid scroll', 'long scroll', 'Page Down jammed') 'firefox'
Get-Process firefox -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
# Some people switch Windows' animation effects off: the browser then jumps a whole notch at once. Sentinel starts again
# as it would on their computer: switched off under a running Sentinel (runs 51655296871 and 51656971006), the whole
# overlay stayed invisible, which is a fault of its own and not what this pass is about.
[K]::SetAnimations($false); Say "Windows' animation effects: $([K]::Animations())" | Out-Null
Stop-Process -Name Sentinel -Force -ErrorAction SilentlyContinue; Start-Sleep 3
Start-Process $exe -ArgumentList '--hidden'; Start-Sleep 40
GluePage 'results, animations off' 'http://www.google.test/search/?q=library&bar=sticky' @('fast burst', 'one notch', 'Page Down', 'Page Up', 'Space', 'Page Down held')
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
foreach ($s in $web, $inboxServer) { if ($s) { Stop-Process -Id $s.Id -Force -ErrorAction SilentlyContinue } }

node (Join-Path $PSScriptRoot 'glue-check.js') $raw $Out | ForEach-Object { Say $_ }
if ($LASTEXITCODE) { $glueFailed = $true }
