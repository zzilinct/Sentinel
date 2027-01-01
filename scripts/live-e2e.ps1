# Live scanning, end to end, on a real Windows desktop (a GitHub-hosted runner, never a person's computer):
# install Sentinel (-Installer: a build of this commit; otherwise the released -Version, or the latest release),
# switch live scanning on, search in Edge, scroll and photograph the whole screen along the way. Screenshots and
# Sentinel's logs go to $Out for review. -Mode glue: only whether the marks stay glued to their links while a page
# scrolls, measured on stand-in pages (scripts/live-glue.ps1). -Mode motion: only whether everything Sentinel draws can
# still be seen when Windows' animation effects are switched while it runs (scripts/live-motion.ps1). -Mode open: how long
# marks wait when a page opens (scripts/open-check.js); told, never failed. -Mode tab: how long until the address of a page
# in a new tab is known, opened by another program and by hand (scripts/tab-check.js); told, never failed. -Mode hold:
# whether the computer's mouse waits while Sentinel's main process stands still (scripts/hold-check.js).
param([string]$Version = '', [string]$Installer = '', [string]$Out = 'e2e', [string]$Mode = '')
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
function Say($s) { "$(Get-Date -Format HH:mm:ss) $s" | Tee-Object -FilePath "$Out\run.txt" -Append }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class K {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, UIntPtr w, string l, uint flags, uint timeout, out UIntPtr result);
  // Windows' light or dark theme changed: tell every window, as the Settings app does, so open windows repaint in it.
  public static void ThemeChanged() { UIntPtr r; SendMessageTimeout((IntPtr)0xffff, 0x1A, UIntPtr.Zero, "ImmersiveColorSet", 2, 3000, out r); }
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  // One notch of the mouse wheel: what a person scrolling a results page does, smooth-scrolled by the browser.
  public static void Wheel(int notches) { mouse_event(0x0800, 0, 0, -120 * notches, UIntPtr.Zero); }
  // Windows' "Animation effects": off, a browser jumps a whole wheel notch at once instead of scrolling smoothly.
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool SpiGet(uint what, uint p, out int on, uint how);
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool SpiSet(uint what, uint p, IntPtr on, uint how);
  public static string Animations() { int on; return SpiGet(0x1042, 0, out on, 0) ? (on != 0 ? "on" : "off") : "unknown"; }
  public static void SetAnimations(bool on) { SpiSet(0x1043, 0, (IntPtr)(on ? 1 : 0), 3); }
  public static void Combo(byte mod, byte vk) { keybd_event(mod, 0, 0, UIntPtr.Zero); Tap(vk); keybd_event(mod, 0, 2, UIntPtr.Zero); }
  public static void Click(int x, int y) { SetCursorPos(x, y); mouse_event(0x2, 0, 0, 0, UIntPtr.Zero); mouse_event(0x4, 0, 0, 0, UIntPtr.Zero); }
  // Processor time in cycles, and how many of them a second of one core is: exact, where Windows' own figure (CPU) is
  // added up in ticks of 15.6 ms.
  [DllImport("kernel32.dll")] static extern bool QueryProcessCycleTime(IntPtr process, out ulong cycles);
  public static double Cycles(IntPtr process) { ulong c; return QueryProcessCycleTime(process, out c) ? c : 0; }
  public static double Rate() {
    IntPtr me = System.Diagnostics.Process.GetCurrentProcess().Handle; double best = 0;
    for (int i = 0; i < 5; i++) { double a = Cycles(me); var w = System.Diagnostics.Stopwatch.StartNew(); while (w.ElapsedMilliseconds < 200) { } best = Math.Max(best, (Cycles(me) - a) / w.Elapsed.TotalSeconds); }
    return best;
  }
  public static void Tap(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }
}
"@
$shot = 0
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $script:shot++
  $bmp.Save(("{0}\{1:D2}-{2}.png" -f $Out, $script:shot, $name), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

Say "screen: $([System.Windows.Forms.Screen]::PrimaryScreen.Bounds); Windows' animation effects: $([K]::Animations())"
# As on most people's computers, before Sentinel or a browser starts.
if ($Mode -in 'glue', 'open', 'tab', 'old', 'edge', 'hold') { [K]::SetAnimations($true); Say "Windows' animation effects now: $([K]::Animations())" }
# 1. The installer: built from this commit, or a released one exactly as people get it.
if ($Installer) { $setup = $Installer; $tag = 'this commit' }
else {
  $tag = if ($Version) { "v$Version" } else { (Invoke-RestMethod 'https://api.github.com/repos/zzilinct/Sentinel/releases/latest').tag_name }
  $setup = "$env:RUNNER_TEMP\Sentinel-Setup.exe"
  Invoke-WebRequest "https://github.com/zzilinct/Sentinel/releases/download/$tag/Sentinel-Setup.exe" -OutFile $setup -UseBasicParsing
}
Start-Process $setup -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
$built = (Get-Item $exe).VersionInfo.ProductVersion
Say "installed $tag -> $built"

# 2. Live scanning on, auto scanning on, before the first start.
$data = "$env:APPDATA\Sentinel"; New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":true,"autoScan":true,"openAtLogin":false}')
$env:SENTINEL_LINK_DUMP = "$Out\links.jsonl"   # what the reader saw on each results page, for review
$env:SENTINEL_OVERLAY_TRACE = "$Out\frames.txt" # every frame of the marks moving, to measure smoothness
# A stand-in webmail inbox served on this desktop (it cannot sign in to real webmail): scripts/e2e-inbox/mail/.
$env:SENTINEL_TEST_INBOX = '47900'
# Where Sentinel's main process writes a CPU profile of the idle minute, once the trigger file appears (see main.js).
New-Item -ItemType Directory -Force "$Out\profile" | Out-Null
$env:SENTINEL_CPU_PROFILE = "$Out\profile\idle"
$inboxServer = Start-Process python -ArgumentList '-m', 'http.server', '47900', '--bind', '127.0.0.1', '--directory', (Join-Path $PSScriptRoot 'e2e-inbox') -PassThru -WindowStyle Hidden
Start-Process $exe -ArgumentList '--hidden'
$up = $false
for ($i = 0; $i -lt 90 -and -not $up; $i++) { Start-Sleep 2; try { $up = (Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch {} }
Say "scanner up: $up"
# A start that failed: what was on the screen (a crash dialog says why; app.log is uploaded either way).
if (-not $up) { Shot 'not-started' }
Start-Sleep 20
# Pro for this test desktop's account (inbox and download protection are Pro features), then a fresh start so
# download protection sees the plan.
Say (node (Join-Path $PSScriptRoot 'e2e-pro.js') "$data\sentinel.db")
Stop-Process -Name Sentinel -Force -ErrorAction SilentlyContinue; Start-Sleep 3; $again = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
Start-Process $exe -ArgumentList '--hidden'
$up = $false
for ($i = 0; $i -lt 90 -and -not $up; $i++) { Start-Sleep 2; try { $up = (Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch {} }
Say "scanner up again: $up"
# The overlay's window is made about now, before any browser (overlay.js soon): nothing of it may be seen, and nothing loses the focus to it.
$front = [K]::GetForegroundWindow()
Start-Sleep 15
$overlaySeen = @(Get-Process Sentinel | Where-Object { $_.MainWindowHandle -ne 0 }).Count
$overlayFailed = $overlaySeen -gt 0 -or $front -ne [K]::GetForegroundWindow()
$made = @(Get-Content "$Out\frames.txt" -ErrorAction SilentlyContinue | Where-Object { $_ -match '^O (\d+) ' -and [long]$Matches[1] -ge $again }) | Select-Object -Last 1
Say "the overlay's window before any browser: $(if ($made) { $made } else { 'NOT made' }); windows of Sentinel's to be seen: $overlaySeen; the window in front is $(if ($front -eq [K]::GetForegroundWindow()) { 'the same' } else { 'ANOTHER' })"
if (-not $made) { $overlayFailed = $true }
if ($Mode -in 'glue', 'open', 'tab', 'old', 'edge', 'hold') {
  . (Join-Path $PSScriptRoot 'live-glue.ps1')
  if ($glueFailed) { Say 'FAILED: the marks are not glued to their links (see the FAIL lines)'; exit 1 }
  exit 0
}
if ($Mode -eq 'motion') { . (Join-Path $PSScriptRoot 'live-motion.ps1'); exit $motionExit }
# What Sentinel costs the computer: every process it runs, its memory and the processor time it has used so far.
function SentinelProcesses {
  # Sentinel's own processes, and the PowerShell helpers it started (the live scanning reader), not this script's.
  $mine = @(Get-Process Sentinel -ErrorAction SilentlyContinue)
  $ids = @($mine | ForEach-Object { $_.Id })
  $kids = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
  return @($mine + $kids)
}
function Footprint($when) {
  $ps = SentinelProcesses
  $mb = [math]::Round((($ps | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)
  $priv = [math]::Round((($ps | Measure-Object PrivateMemorySize64 -Sum).Sum) / 1MB)
  $cpu = [math]::Round((($ps | Measure-Object CPU -Sum).Sum), 1)
  Say "footprint ${when}: $($ps.Count) processes, $mb MB in memory ($priv MB private), $cpu s of processor time so far"
  $cmd = @{}
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(Sentinel|powershell)\.exe$' } | ForEach-Object { $cmd[[int]$_.ProcessId] = [string]$_.CommandLine }
  foreach ($p in $ps) {
    $c = $cmd[[int]$p.Id]
    $role = if ($p.ProcessName -eq 'powershell') { 'reader' } elseif ($c -match '--type=([a-z-]+)') { $Matches[1] + $(if ($c -match '--utility-sub-type=([^\s]+)') { " ($($Matches[1]))" } else { '' }) } elseif ($c -match 'ELECTRON_RUN_AS_NODE|server') { 'server' } else { 'main' }
    Say ("  {0,-34} {1,6} MB  {2,7} s  {3}" -f $role, [math]::Round($p.WorkingSet64 / 1MB), [math]::Round($p.CPU, 1), $p.PriorityClass)
  }
}
Footprint 'after start'
# Processor time so far by role (main, server, renderer, gpu, reader...), Sentinel's total, and Edge's (every call the
# reader makes costs the browser too).
function RoleCpu {
  $cmd = @{}
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(Sentinel|powershell)\.exe$' } | ForEach-Object { $cmd[[int]$_.ProcessId] = [string]$_.CommandLine }
  $r = @{ total = 0.0; cycles = 0.0; at = [Diagnostics.Stopwatch]::GetTimestamp() / [Diagnostics.Stopwatch]::Frequency; edge = [double](@(Get-Process msedge -ErrorAction SilentlyContinue) | Measure-Object CPU -Sum).Sum }
  foreach ($p in SentinelProcesses) {
    $c = $cmd[[int]$p.Id]
    $role = if ($p.ProcessName -eq 'powershell') { 'reader' } elseif ($c -match '--utility-sub-type=node') { 'server' } elseif ($c -match '--type=([a-z-]+)') { $Matches[1] } else { 'main' }
    $r[$role] = [double]$r[$role] + $p.CPU; $r.total += $p.CPU
    if ($role -ne 'server') { $r.cycles += [K]::Cycles($p.Handle) }
  }
  return $r
}
# Percent of one core each role used over a window, from two RoleCpu readings.
function CpuLine($a, $b, $secs) {
  $pct = { param($k) [math]::Round(([double]$b[$k] - [double]$a[$k]) / $secs * 100, 2) }
  $roles = @($b.Keys | Where-Object { $_ -notin 'total', 'edge', 'cycles', 'at' } | Sort-Object | ForEach-Object { "$_ $(& $pct $_)%" }) -join ', '
  return @{ total = (& $pct 'total'); edge = (& $pct 'edge'); text = "Sentinel $(& $pct 'total')% of one core ($roles); Edge $(& $pct 'edge')%" }
}

# Once the page is still, every mark sits where the browser last said its result is (scripts/marks-at-rest.js).
$marksOff = @()
function MarksAtRest($label) {
  $m = node (Join-Path $PSScriptRoot 'marks-at-rest.js') "$Out\frames.txt" $label
  if ($LASTEXITCODE) { $script:marksOff += $label }
  Say $m | Out-Null
}

# 3. A search in Edge, maximised.
function Search($url, $name, $menuAt) {
  # A new tab over the last page's marks: they must go at once (scripts/marks-at-rest.js --tab), checked below.
  Add-Content "$Out\frames.txt" "# $name opens"
  Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '--hide-crash-restore-bubble', $url
  Start-Sleep 12
  $p = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) { [K]::ShowWindow($p.MainWindowHandle, 3) | Out-Null; [K]::SetForegroundWindow($p.MainWindowHandle) | Out-Null }
  # Someone is at the keyboard (a runner has had no input for minutes, and Sentinel rests when nobody is there).
  [K]::Tap(0x11); [K]::SetCursorPos(500, 420) | Out-Null
  Start-Sleep 10
  Shot "$name-results"
  $m = node (Join-Path $PSScriptRoot 'marks-at-rest.js') "$Out\frames.txt" --tab "the $name tab"
  if ($LASTEXITCODE) { $script:marksOff += "the $name tab" }
  Say $m | Out-Null
  # Scroll in small steps, photographing between them: marks should travel with their results.
  for ($s = 1; $s -le 10; $s++) { if ($s -le 4) { [K]::Wheel(1) }; Start-Sleep -Milliseconds 70; Shot "$name-wheel$s" }
  Start-Sleep 3; Shot "$name-settled"
  for ($s = 1; $s -le 3; $s++) { [K]::Tap(0x22); Start-Sleep -Milliseconds 150; Shot "$name-page$s" }
  Start-Sleep 3; Shot "$name-page-settled"; MarksAtRest "$name after Page Down"
  # Jumps the page follower cannot line up (further than its band): the marks must still end on their results.
  [K]::Tap(0x23); Start-Sleep 4; Shot "$name-end"; MarksAtRest "$name after End"
  # One long, smooth scroll with nothing else going on (no screenshots in the middle): frames.txt records how the
  # marks followed it.
  [K]::Tap(0x24); Start-Sleep 4; Shot "$name-top"; MarksAtRest "$name after Home"
  Add-Content "$Out\frames.txt" "# $name long scroll"
  for ($s = 1; $s -le 14; $s++) { [K]::Wheel(1); Start-Sleep -Milliseconds 45 }
  Start-Sleep 3; Shot "$name-long-scroll-settled"
  # The browser's own menu opens over the page: it must cover the marks, not the other way round.
  [K]::Combo(0x12, 0x46); Start-Sleep 2; Shot "$name-edge-menu"; [K]::Tap(0x1B); Start-Sleep 1
  # A menu the page itself opens (DuckDuckGo's, like Google's apps grid): marks under it go away while it is open.
  if ($menuAt) { [K]::Tap(0x24); Start-Sleep 3; [K]::Click($menuAt[0], $menuAt[1]); Start-Sleep 2; Shot "$name-page-menu"; [K]::Tap(0x1B); Start-Sleep 2; Shot "$name-page-menu-closed" }
}
$n0 = RoleCpu; Start-Sleep 30; $n1 = RoleCpu; Say "before any browser, 30 s: $((CpuLine $n0 $n1 30).text)"
Search 'https://duckduckgo.com/?q=paypal+login+help' 'ddg' @(978, 119)
Search 'https://www.bing.com/search?q=cheap+airpods+pro+outlet' 'bing'
Search 'https://www.google.com/search?q=paypal+login+help&hl=en' 'google' @(871, 131)

# 3a. The results page left open while someone reads it: marks on screen, nobody touching anything for a minute and a half after
# fifteen seconds of rest. What live scanning costs while nothing moves is held to a limit of its own (1.15% of one core).
# The server is left out of the limit here: a still page asks nothing of it, and in this run it is still importing
# the threat lists of a fresh install (2.5% of one core during this minute in run 44401842122, its reader 1.1%).
# Its cost at rest is the idle minute's.
[K]::Tap(0x24); [K]::SetCursorPos(500, 420) | Out-Null; Start-Sleep 15
# As long as it can be: Sentinel rests altogether two minutes after the last input.
# Judged by processor cycles. By Windows' own figure, added up in ticks of 15.6 ms, the same work of the reader (1377 and
# 1386 million cycles) read 0.91 in one run and 1.25 in the next (51720193649). The limit was 1.5 of those ticks. By cycles
# the four runs of 1.23.5 (52003736864, 52007236874, 52007266604, 52007295816) read 0.90, 0.80, 0.90 and 0.85: at 1.15 all
# of them pass, and even the lowest fails with half as much again (tests/desktop.test.js).
$stillSecs = 90
# Over the limit is measured once more and fails only twice in a row: 1.23.11, already released, read 0.91, 1.27 and 1.37
# on three runners. The limit itself stays.
foreach ($try in 1, 2) {
  $s0 = RoleCpu; Start-Sleep $stillSecs; $s1 = RoleCpu
  $still = CpuLine $s0 $s1 $stillSecs
  $scan = [math]::Round(($s1.cycles - $s0.cycles) / [K]::Rate() / ($s1.at - $s0.at) * 100, 2)
  Say "still page: $($still.text); live scanning (all but the server) by cycles $scan%; the reader went quiet $(@(Select-String -Path "$data\logs\watch.log" -Pattern 'looking less often' -SimpleMatch -ErrorAction SilentlyContinue).Count) time(s) so far"
  $stillFailed = $scan -gt 1.15
  if (-not $stillFailed) { break }
  if ($try -eq 1) { [K]::Tap(0x11); Start-Sleep 15 }
}
Shot 'google-still'
# The reader's own account of that minute and a half, in processor cycles: said once the first key ends the quiet.
[K]::Tap(0x11); Start-Sleep 2
Say (Select-String -Path "$data\logs\watch.log" -Pattern 'still page, millions of cycles' -SimpleMatch -ErrorAction SilentlyContinue | Select-Object -Last 1).Line

# 3b. The first scroll after a rest: nobody has touched anything for 13 s, so the reader is resting (watch.js quiet),
# then Down arrow (a step the follower can line up, unlike a Page Down jump). The page's pixels must say it moved within WAKE_MS of the key (scripts/marks-at-rest.js --wake).
# Three keys, each after a rest of a different length, so the reader's own second is not always hit at the same moment.
foreach ($rest in 13000, 13400, 13800) {
  Start-Sleep -Milliseconds $rest
  Add-Content "$Out\frames.txt" ("# quiet key " + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
  [K]::Tap(0x28); Start-Sleep -Milliseconds 450
  Shot "quiet-key-$rest"   # where the page is a moment after the key: it must have moved, or the key proves nothing
  Start-Sleep -Milliseconds 1550
  [K]::Tap(0x24)
}
Start-Sleep 2
$wake = node (Join-Path $PSScriptRoot 'marks-at-rest.js') "$Out\frames.txt" --wake
$wakeFailed = [bool]$LASTEXITCODE
Say $wake | Out-Null

# 3c. The same rest, then Page Down: Edge jumps a whole page at once, further than the pixel follower can line up. The
# marks must be told within JUMP_MS of the key (scripts/marks-at-rest.js --jump), and sit on their results once it is still.
# Too late is pressed once more, both keys again, and fails only twice in a row (1.23.11, already released, read 256 and 270 ms).
foreach ($try in 1, 2) {
  foreach ($rest in 13000, 13400) {
    Start-Sleep -Milliseconds $rest
    Add-Content "$Out\frames.txt" ("# quiet page-down " + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    [K]::Tap(0x22); Start-Sleep -Milliseconds 450
    Shot "quiet-pagedown-$rest"   # the page a moment after the key: it must have jumped, or the key proves nothing
    Start-Sleep -Milliseconds 1550
    [K]::Tap(0x24)
  }
  Start-Sleep 3
  MarksAtRest 'after a Page Down on a quiet page'
  $jump = node (Join-Path $PSScriptRoot 'marks-at-rest.js') "$Out\frames.txt" --jump 2
  $jumpFailed = [bool]$LASTEXITCODE
  Say $jump | Out-Null
  if (-not $jumpFailed) { break }
}

# 4. An inbox (a Pro feature, given above). Everyday mail and scams side by side: the scams should get a mask, the
# rest nothing (the list shows the app no sender address, so no tick), and marks must stay inside the message list while it scrolls.
Search 'http://127.0.0.1:47900/mail/' 'inbox'
# A repaint that only looks like a scroll, made on purpose: the R key has every row of the inbox draw the next
# message's words, and back, while the rows keep their names and places. The pixels see a scroll the page never made; within a second the reader
# must say the rows never moved, and the marks must end on their messages (scripts/marks-at-rest.js --repaint).
# The R key's repaint changes the words the cells give UI Automation (each message is exposed as its row and as its
# cells), so it is put right by a new read. The P key paints the same picture over the list while every message keeps
# its words, as a theme change does: that must be put right by the reader's settle, the path a new read cannot reach.
function Repaint($label, $key = 0x52, $need = '') {
  Add-Content "$Out\frames.txt" "# inbox repaint $label"
  [K]::Tap($key); Start-Sleep 3; Shot "inbox-repaint-$label"
  $m = node (Join-Path $PSScriptRoot 'marks-at-rest.js') "$Out\frames.txt" --repaint "the inbox repainted $label" $need
  if ($LASTEXITCODE) { $script:marksOff += "the inbox repainted $label" }
  Say $m | Out-Null
}
[K]::Tap(0x24); Start-Sleep 3
Repaint 'one row up'
Repaint 'back'
Repaint 'painted over' 0x50 'settle'
Repaint 'paint gone' 0x50 'settle'
# 4a. Hover reasons: the pointer rests on a flagged mark and the overlay's tip says why, in the words masks.js
# reasonLine() gives for that message's scan (links.jsonl), in Windows' dark theme and then its light one.
function SetTheme($light) {
  $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
  Set-ItemProperty $k AppsUseLightTheme $light -Type DWord -ErrorAction SilentlyContinue
  Set-ItemProperty $k SystemUsesLightTheme $light -Type DWord -ErrorAction SilentlyContinue
  [K]::ThemeChanged()
}
function HoverReason($theme) {
  [K]::Tap(0x24); [K]::SetCursorPos(5, 600) | Out-Null; Start-Sleep 5
  # A theme change repaints the whole page without moving it: 1.20.0 once took that for a scroll and drew every mark
  # two rows low.
  MarksAtRest "inbox after the $theme theme"
  $k =Get-Content "$Out\frames.txt" -ErrorAction SilentlyContinue | Where-Object { $_ -match '^K ' } | Select-Object -Last 1
  if (-not $k) { Say "hover reason ${theme}: no flagged mark on screen" | Out-Null; return $null }
  $p = $k.Split(' ', 4)
  $before = @(Get-Content "$Out\frames.txt" | Where-Object { $_ -match '^T ' }).Count
  [K]::SetCursorPos([int]$p[1] - 30, [int]$p[2]) | Out-Null; Start-Sleep -Milliseconds 300
  [K]::SetCursorPos([int]$p[1], [int]$p[2]) | Out-Null; [K]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero); Start-Sleep 2
  Shot "live-hover-reason-$theme"
  Copy-Item ("{0}\{1:D2}-live-hover-reason-{2}.png" -f $Out, $script:shot, $theme) "$Out\live-hover-reason-$theme.png"
  $t = @(Get-Content "$Out\frames.txt" | Where-Object { $_ -match '^T ' }) | Select-Object -Skip $before -Last 1
  if ($t) { $t = $t.Substring(2) }
  Say "hover reason ${theme}: mark at $($p[1]),$($p[2]) reason '$($p[3])'; tip '$t'" | Out-Null
  return @{ reason = $p[3]; tip = $t }
}
SetTheme 0; Start-Sleep 3
$hd = HoverReason 'dark'
SetTheme 1; Start-Sleep 3
$hl = HoverReason 'light'
# The tip's reason line is reasonLine() of that message's own reasons, computed here from the repo's masks.js.
$hoverOk = $false
if ($hd -and $hd.tip -and $hl -and $hl.tip) {
  $env:E2E_REASON = ($hd.tip -split ' \| ', 2)[1]
  $check = node -e "const M=require(process.argv[1]);const want=process.env.E2E_REASON;const rows=require('fs').readFileSync(process.argv[2],'utf8').trim().split('\n').map(JSON.parse).filter(r=>r.inbox).flatMap(r=>r.inbox).filter(r=>r.badge&&r.badge!=='none'&&r.reasons);const hit=rows.find(r=>M.reasonLine(r.reasons,r.kind)===want&&r.reason===want);console.log(hit?'ok '+hit.t:'no row whose reasonLine is: '+want+' (rows: '+rows.map(r=>M.reasonLine(r.reasons,r.kind)).join(' / ')+')')" (Join-Path $PSScriptRoot '..\web\assets\js\masks.js') "$Out\links.jsonl"
  Say "hover reason check: $check"
  $hoverOk = ($check -match '^ok ') -and ($hd.tip -eq $hl.tip) -and ($hd.tip -match '^(Danger|Warning|Caution): ')
}
if (-not $hoverOk) { $hoverFailed = $true }
SetTheme 0
if ($inboxServer) { Stop-Process -Id $inboxServer.Id -Force -ErrorAction SilentlyContinue }

# 4b. Other browsers people use: the same search in Chrome and Firefox (links.jsonl says whether each page was read).
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
function OtherBrowser($exe, $proc, $argList, $name) {
  $path = (Get-Command $exe -ErrorAction SilentlyContinue).Source
  if (-not $path) { foreach ($c in @("$env:ProgramFiles\Google\Chrome\Application\$exe.exe", "$env:ProgramFiles\Mozilla Firefox\$exe.exe")) { if (Test-Path $c) { $path = $c } } }
  if (-not $path) { Say "${name}: not installed"; return }
  Start-Process $path -ArgumentList $argList
  Start-Sleep 15
  $p = Get-Process $proc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) { [K]::ShowWindow($p.MainWindowHandle, 3) | Out-Null; [K]::SetForegroundWindow($p.MainWindowHandle) | Out-Null }
  [K]::Tap(0x11); [K]::SetCursorPos(500, 420) | Out-Null
  Start-Sleep 10; Shot "$name-results"
  for ($s = 1; $s -le 4; $s++) { [K]::Wheel(1); Start-Sleep -Milliseconds 80 }
  Start-Sleep 4; Shot "$name-settled"
  Get-Process $proc -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep 2
}
$ddg = 'https://duckduckgo.com/?q=paypal+login+help'
OtherBrowser 'chrome' 'chrome' @('--no-first-run', '--no-default-browser-check', '--start-maximized', $ddg) 'chrome'
# Firefox's first start puts a welcome dialog over the page: a fresh profile that has already seen it.
$ffProfile = Join-Path $env:RUNNER_TEMP 'ff-profile'; New-Item -ItemType Directory -Force $ffProfile | Out-Null
@(
  'user_pref("browser.aboutwelcome.enabled", false);',
  'user_pref("trailhead.firstrun.didSeeAboutWelcome", true);',
  'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);',
  'user_pref("browser.startup.homepage_override.mstone", "ignore");',
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  'user_pref("browser.termsofuse.prompt.enabled", false);',
  'user_pref("termsofuse.acceptedDate", "1735689600000");',
  'user_pref("termsofuse.acceptedVersion", 999);'
) | Set-Content -Path (Join-Path $ffProfile 'user.js') -Encoding ascii
OtherBrowser 'firefox' 'firefox' @('-profile', $ffProfile, '-no-remote', '-new-window', $ddg) 'firefox'

# 5. Download protection: everyday files arrive in Downloads (a program, a text file, an archive). Each should be
# scanned (app.log says "download scanned"), and none of them flagged.
$dl = Join-Path $env:USERPROFILE 'Downloads'; New-Item -ItemType Directory -Force $dl | Out-Null
Copy-Item "$env:WINDIR\System32\notepad.exe" (Join-Path $dl 'notepad-copy.exe')
Set-Content -Path (Join-Path $dl 'shopping-list.txt') -Value 'eggs, milk, bread' -Encoding ascii
Compress-Archive -Path (Join-Path $dl 'shopping-list.txt') -DestinationPath (Join-Path $dl 'list.zip') -Force
# Real installers people download every day: none of them may be flagged (best effort: a moved link is skipped).
$popular = @(
  'https://www.7-zip.org/a/7z2409-x64.exe',
  'https://the.earth.li/~sgtatham/putty/latest/w64/putty.exe',
  'https://github.com/notepad-plus-plus/notepad-plus-plus/releases/download/v8.7/npp.8.7.Installer.x64.exe',
  'https://www.python.org/ftp/python/3.12.7/python-3.12.7-embed-amd64.zip'
)
foreach ($u in $popular) {
  try { Invoke-WebRequest $u -OutFile (Join-Path $dl ([IO.Path]::GetFileName($u))) -UseBasicParsing -TimeoutSec 60; Say "downloaded $u" } catch { Say "could not download $u" }
}
Start-Sleep 30

Footprint 'after browsing'
# A minute with nothing in front but the desktop: what Sentinel uses while someone plays a game or works.
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
# Background work first, up to twelve minutes: at rest is what counts. On a fresh install that is the threat-list
# import (its own thread in the server, below normal priority) and then its name index; server.log says when it ends.
# Until 1.21.1 the wait was six minutes and the import was still running in the idle minute: the server's 4 to 18% of
# one core there (runs 44401842122, 44834424724) was that import, not the server at rest, while the profile of the
# server's main thread read 99.9% idle because the import runs on another thread.
function ImportDone { $log = Get-Content "$data\logs\server.log" -Raw -ErrorAction SilentlyContinue; if (-not $log) { return $false }; $from = $log.LastIndexOf('starting embedded server'); $from -ge 0 -and $log.IndexOf('name index ready', $from) -gt 0 }
for ($i = 0; $i -lt 36; $i++) {
  $a = @(SentinelProcesses | Measure-Object CPU -Sum).Sum; Start-Sleep 20; $b = @(SentinelProcesses | Measure-Object CPU -Sum).Sum
  Say ("settling: {0:N1} s of processor time in 20 s; threat-list import finished: $(ImportDone)" -f ($b - $a))
  if (($b - $a) -lt 0.6) { break }
}
$importBefore = ImportDone
# Every reg.exe started during the idle minute (defense used to start two a minute to read the Run keys).
$regWatch = $false
try { Register-CimIndicationEvent -Query "SELECT * FROM Win32_ProcessStartTrace WHERE ProcessName='reg.exe'" -SourceIdentifier RegStarts -ErrorAction Stop; $regWatch = $true } catch { Say "could not count reg.exe starts: $($_.Exception.Message)" }
$i0 = RoleCpu
$before = $i0.total
Start-Sleep 60
$i1 = RoleCpu
$after = $i1.total
$regFailed = $false
if ($regWatch) {
  $regStarts = @(Get-Event -SourceIdentifier RegStarts -ErrorAction SilentlyContinue).Count
  Unregister-Event -SourceIdentifier RegStarts -ErrorAction SilentlyContinue; Remove-Event -SourceIdentifier RegStarts -ErrorAction SilentlyContinue
  Say "idle minute: reg.exe started $regStarts times"
  if ($regStarts -gt 0) { $regFailed = $true }
}
Say ("idle minute: Sentinel used {0:N1} s of processor time in 60 s ({1:N1}% of one core)" -f ($after - $before), (($after - $before) / 60 * 100))
$idle = CpuLine $i0 $i1 60
Say "idle minute: $($idle.text)"
Say "idle minute: threat-list import finished before it: $importBefore$(if (-not $importBefore) { "; finished by its end: $(ImportDone) (the server's share is the import of a fresh install)" })"
Footprint 'after an idle minute'
# At rest is held to the idle limit, the server included, once a fresh install's import is over.
$idleFailed = $importBefore -and $idle.total -gt 1.5
# How long a fresh install waited for its threat lists (server.log; 811 s in run 45050182668, before 1.21.2).
$importLine = [regex]::Match([string](Get-Content "$data\logs\server.log" -Raw -ErrorAction SilentlyContinue), 'name index ready \((\d+) s\)')
Say "threat-list import of a fresh install: $(if ($importLine.Success) { "$($importLine.Groups[1].Value) s" } else { 'not finished' })"
# Then a minute's CPU profile of the main process and the server (main.js, server-host.js), for review. Not inside the
# measured minute: until 1.20.4 they were, and the minute read 8.4% of one core (run 44390657427), where the same
# minute without them is 0.2-0.5% (run 44394136089).
Set-Content -Path "$Out\profile\idle" -Value 'now'
$p0 = RoleCpu; Start-Sleep 65; $p1 = RoleCpu
Say "profiled minute: $((CpuLine $p0 $p1 65).text)"
Say "cpu profile written: $(Test-Path "$Out\profile\idle.cpuprofile")"

# A new startup entry is looked at as soon as it is made, not up to a minute later. A harmless script of this test's
# own in a temporary folder; removed again straight after.
$appLog = "$data\logs\app.log"
if (Select-String -Path $appLog -Pattern 'startup entries are watched as they change' -Quiet) { Say 'defense hears Run key changes' } else { Say 'defense does NOT hear Run key changes'; $regFailed = $true }
$probe = Join-Path $env:TEMP 'sentinel-e2e-probe.cmd'
Set-Content -Path $probe -Value '@rem Sentinel live-e2e: does nothing'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$madeAt = Get-Date
New-ItemProperty -Path $runKey -Name 'SentinelE2EProbe' -Value "`"$probe`"" -PropertyType String -Force | Out-Null
$seen = $false
for ($i = 0; $i -lt 30 -and -not $seen; $i++) { Start-Sleep -Milliseconds 500; $seen = [bool](Select-String -Path $appLog -Pattern 'startup entry HKCU Run\SentinelE2EProbe, looked at' -SimpleMatch -Quiet) }
Say ("new Run entry: {0}" -f $(if ($seen) { "looked at within $([int]((Get-Date) - $madeAt).TotalMilliseconds) ms" } else { 'NOT looked at within 15 s' }))
if (-not $seen) { $regFailed = $true }
Remove-ItemProperty -Path $runKey -Name 'SentinelE2EProbe' -ErrorAction SilentlyContinue
Remove-Item $probe -ErrorAction SilentlyContinue
# 6. What Sentinel saw.
Copy-Item "$data\logs\*.log" $Out -ErrorAction SilentlyContinue
Say '--- watch.log'; Get-Content "$data\logs\watch.log" -ErrorAction SilentlyContinue | Select-Object -Last 40 | ForEach-Object { Say "  $_" }
Say '--- app.log'; Get-Content "$data\logs\app.log" -ErrorAction SilentlyContinue | Select-Object -Last 30 | ForEach-Object { Say "  $_" }

# Marks over the real Google's and Bing's own bars, in the pictures above.
$overBars = node (Join-Path $PSScriptRoot 'glue-check.js') --pictures $Out
$barsFailed = [bool]($overBars -match '^FAIL')
$overBars | ForEach-Object { Say $_ }

# The build installed above is still the one running: a release published meanwhile is not installed over it
# (SENTINEL_NO_UPDATE, set by live-e2e.yml; run 44172547176 updated itself to 1.20.2 part way through).
$now = (Get-Item $exe).VersionInfo.ProductVersion
Say "still $built at the end: $now"
if ([version]$now -ne [version]$built) { Say "FAILED: updated itself from $built to $now during the run"; exit 1 }
if ($regFailed) { Say 'FAILED: Run keys are still polled, or a new entry was not heard'; exit 1 }
if ($marksOff.Count) { Say "FAILED: marks off their results at rest: $($marksOff -join ', ')"; exit 1 }
if ($hoverFailed) { Say 'FAILED: resting on a flagged mark did not show its reasonLine() in the tip'; exit 1 }
if ($overlayFailed) { Say 'FAILED: the overlay''s window was not made before the first browser, was seen, or took the focus'; exit 1 }
if ($idleFailed) { Say "FAILED: Sentinel at rest, the import over, costs more than the idle limit: $($idle.text)"; exit 1 }
if ($wakeFailed) { Say "FAILED: $wake"; exit 1 }
if ($jumpFailed) { Say "FAILED: $jump"; exit 1 }
if ($barsFailed) { Say 'FAILED: marks are drawn over a search page''s own bar'; exit 1 }
if ($stillFailed) { Say "FAILED: live scanning on a results page left still costs more than its limit: $scan% by cycles ($($still.text))"; exit 1 }
