# Helpers shared by the desktop runs on a GitHub-hosted Windows desktop (scripts/desktop-e2e.ps1, desktop-qa.ps1, desktop-core-qa.ps1),
# dot-sourced after $Out is set. Never run on a person's computer.
# To the host, not the pipeline: functions below return values, and a line said inside one must not join them.
# Windows, their sizes and the display's scaling, read and set the way the Settings app does. Measured in real pixels
# (per-monitor aware), so screenshots and window sizes stay true at 125% and 150%.
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic;
public static class Qa {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public struct RECT { public int L, T, R, B; }
  // Visible top-level windows of these processes, one per line: "front|title|left,top,width,height".
  public static string Windows(int[] pids) {
    var set = new HashSet<int>(pids); var lines = new List<string>(); IntPtr fg = GetForegroundWindow();
    EnumWindows((h, l) => {
      int pid; GetWindowThreadProcessId(h, out pid);
      if (set.Contains(pid) && IsWindowVisible(h)) {
        var sb = new StringBuilder(256); GetWindowText(h, sb, 256); RECT r; GetWindowRect(h, out r);
        if (r.R - r.L > 40 && r.B - r.T > 40) lines.Add((h == fg ? "front" : "back") + "|" + sb + "|" + r.L + "," + r.T + "," + (r.R - r.L) + "," + (r.B - r.T));
      }
      return true;
    }, IntPtr.Zero);
    return string.Join("\n", lines);
  }
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint paths, byte[] pathArr, ref uint modes, byte[] modeArr, IntPtr topo);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(byte[] packet);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(byte[] packet);
  static readonly int[] Steps = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };
  static byte[] Packet(int type, int size) {
    uint p, m; GetDisplayConfigBufferSizes(2, out p, out m);
    var pa = new byte[p * 72]; var ma = new byte[m * 64];
    int r = QueryDisplayConfig(2, ref p, pa, ref m, ma, IntPtr.Zero);
    if (r != 0) throw new Exception("QueryDisplayConfig " + r);
    var k = new byte[size]; BitConverter.GetBytes(type).CopyTo(k, 0); BitConverter.GetBytes(size).CopyTo(k, 4); Array.Copy(pa, 0, k, 8, 12);
    return k;
  }
  // The primary display's scaling in percent: "current|recommended|largest allowed".
  public static string Scale() {
    var k = Packet(-3, 32); int r = DisplayConfigGetDeviceInfo(k); if (r != 0) return "unreadable " + r;
    int min = BitConverter.ToInt32(k, 20), cur = BitConverter.ToInt32(k, 24), max = BitConverter.ToInt32(k, 28), rec = Math.Abs(min);
    return Steps[rec + cur] + "|" + Steps[rec] + "|" + Steps[Math.Min(Steps.Length - 1, rec + max)];
  }
  public static int SetScale(int percent) {
    var g = Packet(-3, 32); int r = DisplayConfigGetDeviceInfo(g); if (r != 0) return r;
    int rec = Math.Abs(BitConverter.ToInt32(g, 20));
    var k = Packet(-4, 24); BitConverter.GetBytes(Array.IndexOf(Steps, percent) - rec).CopyTo(k, 20);
    return DisplayConfigSetDeviceInfo(k);
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettings(ref DEVMODE dm, int flags);
  public static string Modes() {
    var seen = new List<string>(); var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    for (int i = 0; EnumDisplaySettings(null, i, ref dm); i++) { var s = dm.dmPelsWidth + "x" + dm.dmPelsHeight; if (!seen.Contains(s)) seen.Add(s); }
    return string.Join(",", seen);
  }
  public static int Resolution(int w, int h) {
    var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE)); EnumDisplaySettings(null, -1, ref dm);
    dm.dmPelsWidth = w; dm.dmPelsHeight = h; dm.dmFields = 0x80000 | 0x100000;
    return ChangeDisplaySettings(ref dm, 0);
  }
}
"@
$aware = [Qa]::SetProcessDpiAwarenessContext([IntPtr](-4))
function Say($s) { $l = "$(Get-Date -Format HH:mm:ss) $s"; Add-Content "$Out\run.txt" $l; Write-Host $l }
$failed = 0
function Check($name, $ok, $detail) {
  $line = "$(if ($ok) { 'PASS' } else { 'FAIL' }) ${name}: $detail"
  if (-not $ok) { $script:failed++ }
  Say $line; Add-Content "$Out\results.txt" $line
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class K {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
  public struct P { public int X, Y; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(P p);
  public static long At(int x, int y) { P p; p.X = x; p.Y = y; return WindowFromPoint(p).ToInt64(); }
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  public static string ExStyle(long h) { return GetWindowLong(new IntPtr(h), -20).ToString("x8"); }
  public static void Tap(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, UIntPtr w, string l, uint flags, uint ms, out UIntPtr r);
  public static void ThemeChanged() { UIntPtr r; SendMessageTimeout((IntPtr)0xffff, 0x1A, UIntPtr.Zero, "ImmersiveColorSet", 2, 3000, out r); }
}
"@
# Windows' light (1) or dark (0) theme, for photographs of notifications in both. The runner's, never a person's.
function SetTheme($light) {
  $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
  Set-ItemProperty $k AppsUseLightTheme $light -Type DWord -ErrorAction SilentlyContinue
  Set-ItemProperty $k SystemUsesLightTheme $light -Type DWord -ErrorAction SilentlyContinue
  [K]::ThemeChanged()
}
$shot = 0
# The whole screen as it is now: Windows Forms keeps the size it saw first, and the screen changes size below.
function Shot($name) {
  $w = [Qa]::GetSystemMetrics(0); $h = [Qa]::GetSystemMetrics(1)
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0, 0, 0, 0, (New-Object System.Drawing.Size $w, $h))
  $script:shot++
  $script:lastShot = "{0}\{1:D2}-{2}.png" -f $Out, $script:shot, $name
  $bmp.Save($script:lastShot, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
# Ask one of Sentinel's windows (by part of its address) to evaluate an expression. Single quotes only inside it.
# Nothing printed (run 44948789986 attempt 1, warn.html) is an answer too, never a PowerShell error.
# A port that refuses (the app between two lives, or a window being rebuilt by a reload) never saw the expression, so
# asking again is safe: up to four times, two seconds apart, before it is an answer.
function Cdp($part, $expr) { for ($try = 1; $try -le 4; $try++) { $j = "$(node (Join-Path $PSScriptRoot 'e2e-cdp.js') $(if ($part -eq 'main') { 9334 } else { 9333 }) $part $expr)"; if ($j -notmatch 'ECONNREFUSED') { break }; Start-Sleep 2 }; Say "  cdp $part -> $($j.Substring(0, [Math]::Min(400, $j.Length)))"; if (-not $j) { return [pscustomobject]@{ error = 'no answer' } }; return ($j | ConvertFrom-Json) }
# Press a button in the shield's window by its words.
# The click waits for the answer to be sent: a button that closes the window (Yes, I did) would take the reply with it.
function Press($label) { return (Cdp 'guard.html' "(() => { const b = [...document.querySelectorAll('#row button')].find((x) => x.textContent === '$label'); if (b) setTimeout(() => b.click(), 50); return Boolean(b); })()").value }
# Motion, photographed mid-animation. The runner's Windows asks for reduced motion, so the window is asked for full
# motion while connected (E2E_MOTION_HOLD_MS, scripts/e2e-cdp.js). $setup starts what is to be seen (single quotes
# only); then every animation in the window is paused $ms in, and the screen is photographed while it holds there.
# Returns how many animations were paused: 0 means there was no motion to see.
function Frame($part, $setup, $ms, $name, [switch]$Layer) {
  # -Layer: a window left out of screen copies (the chat overlay) is photographed on its own and laid over the screen.
  $expr = "(async () => { $setup; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const a = document.getAnimations(); a.forEach((x) => { x.pause(); x.currentTime = $ms; }); return a.length + '|' + window.screenX + '|' + window.screenY; })()"
  $layerPng = $(if ($Layer) { Join-Path $env:RUNNER_TEMP 'layer.png' } else { '' })
  if ($layerPng) { Remove-Item $layerPng -ErrorAction SilentlyContinue }
  $job = Start-Job -ScriptBlock { param($js, $part, $expr, $shot) $env:E2E_MOTION_HOLD_MS = '4000'; $env:E2E_SHOT = $shot; node $js 9333 $part $expr } -ArgumentList (Join-Path $PSScriptRoot 'e2e-cdp.js'), $part, $expr, $layerPng
  $first = $null
  for ($i = 0; $i -lt 150 -and -not $first -and $job.State -in 'NotStarted', 'Running'; $i++) { Start-Sleep -Milliseconds 100; $first = @(Receive-Job $job -Keep) | Select-Object -First 1 }
  Start-Sleep -Milliseconds 250
  Shot $name
  [void](Wait-Job $job -Timeout 20); if (-not $first) { $first = @(Receive-Job $job) | Select-Object -First 1 }; Remove-Job $job -Force
  Say "  frame $name ($part at $ms ms): $first"
  $v = ''; try { $v = [string](([string]$first | ConvertFrom-Json).value) } catch {}
  $f = $v -split '\|'
  if ($layerPng -and (Test-Path $layerPng)) {
    # Where the window is, from the main process (the page's own screenX is 0 in a frameless tool window).
    $at = ([string](Cdp 'main' "(() => { const w = process.mainModule.require('electron').BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('$part')); const b = w.getBounds(); return b.x + '|' + b.y; })()").value) -split '\|'
    if ($at.Count -eq 2) { $f = @($f[0], $at[0], $at[1]) }
  }
  if ($layerPng -and (Test-Path $layerPng) -and $f.Count -eq 3) {
    $screen = [System.Drawing.Image]::FromFile($script:lastShot); $bmp = New-Object System.Drawing.Bitmap $screen; $screen.Dispose()
    $over = [System.Drawing.Image]::FromFile($layerPng); $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.DrawImage($over, [int]$f[1], [int]$f[2], $over.Width, $over.Height); $g.Dispose(); $over.Dispose()
    $bmp.Save($script:lastShot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  }
  # Let go: everything paused plays to its end, so nothing is left frozen half open.
  [void](Cdp $part "document.getAnimations().forEach((x) => { try { x.finish(); } catch (e) {} }), 1")
  try { return [int]$f[0] } catch { return 0 }
}
function Info($expr) { return (Cdp '127.0.0.1:4782' "window.sentinelDesktop.$expr").value }
function Until($seconds, [scriptblock]$test) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { if (& $test) { return $true }; Start-Sleep 2 }; return [bool](& $test) }
$data = "$env:APPDATA\Sentinel"
function AppLog { return (Get-Content "$data\logs\app.log" -Raw -ErrorAction SilentlyContinue) + '' }
# A window of this process to the front, maximised (Windows lets the program in front hand it over after an Alt tap).
function Front($proc) {
  $script:p = $null
  [void](Until 40 { $script:p = Get-Process $proc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; [bool]$script:p })
  if (-not $script:p) { Say "no window for $proc"; return $false }
  # Windows sometimes keeps the window that was in front (a notification's host, the app's own window) for a moment longer:
  # asked again, a few times, it hands the front over; when it never does, say who holds it.
  for ($try = 1; $try -le 4; $try++) {
    $script:p = Get-Process $proc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if (-not $script:p) { Start-Sleep 1; continue }
    [K]::Tap(0x12); [K]::ShowWindow($script:p.MainWindowHandle, 3) | Out-Null; [K]::SetForegroundWindow($script:p.MainWindowHandle) | Out-Null
    Start-Sleep 1
    if ([K]::GetForegroundWindow() -eq $script:p.MainWindowHandle) { return $true }
  }
  $fp = 0; [void][K]::GetWindowThreadProcessId([K]::GetForegroundWindow(), [ref]$fp)
  Say "front: $proc never got the front; it is held by $((Get-Process -Id $fp -ErrorAction SilentlyContinue).ProcessName)"
  return $false
}
# Edge on its own, in front. Started while the last Edge is still closing, the new one hands its page to the dying one
# and no window comes (my-sites-real-site, and the screen check reading the last section's shop): so every Edge is gone
# first, and a start that shows no window is tried once more.
function FreshEdge([string[]]$a) {
  for ($try = 1; $try -le 2; $try++) {
    Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    [void](Until 20 { -not (Get-Process msedge -ErrorAction SilentlyContinue) })
    # A fresh Edge after a forced close offers its first-run page or "Restore pages" over the page unless told not to.
    Start-Process msedge -ArgumentList (@('--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble') + ($a | Where-Object { $_ -notin '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble' }))
    Start-Sleep 8
    if (Front 'msedge') { return $true }
    Say "  Edge did not come to the front (try $try)"
  }
  return $false
}
function WaitUp { $up = $false; for ($i = 0; $i -lt 90 -and -not $up; $i++) { Start-Sleep 2; try { $up = (Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch {} }; return $up }
# Its scanner may come up on the next port when the last one's is not yet free: the window says where.
function StartSentinel { Start-Process $exe -ArgumentList '--remote-debugging-port=9333', '--inspect=9334'; return (Until 120 { (Cdp '127.0.0.1:4782' '1').value -eq 1 }) }
# Sentinel's own main processes (not its helpers): one, however many times the right-click menu starts it.
# A main process is one no other Sentinel started. Its command line alone is not enough: Windows gives none for a
# process that is just ending, so a window's page process closing at that moment counted as a second Sentinel
# (menu-in-30mb-one-start, run 42106326796, right after the result window was closed).
function MainProcs {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='Sentinel.exe'")
  $ids = @($all | ForEach-Object { $_.ProcessId })
  return @($all | Where-Object { $_.CommandLine -notmatch '--type=' -and $ids -notcontains $_.ParentProcessId })
}
function SentinelWindows { $ids = @(Get-Process Sentinel -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }); if (-not $ids.Count) { return @() }; return @(([Qa]::Windows([int[]]$ids)) -split "`n" | Where-Object { $_ }) }
function Starts { return ([regex]::Matches((AppLog), 'starting Sentinel')).Count }
function StopSentinel { Get-Process Sentinel -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; [void](Until 20 { -not (Get-Process Sentinel -ErrorAction SilentlyContinue) }); Start-Sleep 2 }
# How a window fits its words and the screen: its inside, the words' own height, buttons out of view, wider than itself,
# and (a warning card, pages/card.js) anything cut off or scrolling inside it: scrollHeight above clientHeight.
$fitExpr = "(() => { const r = document.documentElement, b = document.body; const out = [...document.querySelectorAll('button')].filter((x) => x.offsetParent).filter((x) => { const q = x.getBoundingClientRect(); return q.bottom > innerHeight + 1 || q.right > innerWidth + 1 || q.top < 0 || q.left < 0; }).map((x) => x.textContent).join('/'); r.style.height = b.style.height = 'auto'; const h = Math.ceil(b.getBoundingClientRect().height); r.style.height = b.style.height = ''; return [innerWidth, innerHeight, h, out, r.scrollWidth > innerWidth + 1 ? 'wide' : 'ok', window.SentinelCard ? window.SentinelCard.clipped().join(',') : 'not a card'].join('|'); })()"
# Frameless: the window is its page, give or take a pixel lost rounding DIP at 125%. The framed app window differs by
# 14 px across and 38 px down at 125% in CI.
$boundsExpr = "(() => { const e = process.mainModule.require('electron'); const d = e.screen.getPrimaryDisplay(); return JSON.stringify({ scale: d.scaleFactor, work: d.workArea, wins: e.BrowserWindow.getAllWindows().filter((w) => w.isVisible()).map((w) => { const b = w.getBounds(), c = w.getContentBounds(); return { page: w.webContents.getURL().split('?')[0], b, frameless: Math.abs(b.width - c.width) <= 2 && Math.abs(b.height - c.height) <= 2 }; }) }); })()"
# One window, by part of its address: on screen in full, its buttons in view, and how much empty space it has.
function Fit($part, $name) {
  $f = ([string](Cdp $part $fitExpr).value) -split '\|'
  $j = $null; try { $j = (Cdp 'main' $boundsExpr).value | ConvertFrom-Json } catch {}
  $w = $null; if ($j) { $w = @($j.wins | Where-Object { $_.page -like "*$part*" }) | Select-Object -First 1 }
  $a = $(if ($j) { $j.work } else { $null })
  $on = $w -and $a -and $w.b.x -ge $a.x - 1 -and $w.b.y -ge $a.y - 1 -and ($w.b.x + $w.b.width) -le ($a.x + $a.width + 1) -and ($w.b.y + $w.b.height) -le ($a.y + $a.height + 1)
  # A warning card: no title bar (the window is its page), nothing cut off or scrolling inside.
  $card = $f.Count -eq 6 -and $f[5] -eq '' -and $w -and $w.frameless
  $r = @{ ok = ($f.Count -eq 6 -and -not $f[3] -and $f[4] -eq 'ok' -and $on -and $card); card = [bool]$card; frameless = [bool]($w -and $w.frameless); cut = $(if ($f.Count -eq 6) { $f[5] }); view = "$($f[0])x$($f[1])"; words = $f[2]; outOfView = $f[3]; wide = $f[4]; onScreen = [bool]$on; gap = $(if ($f.Count -eq 6) { [int]$f[1] - [int]$f[2] } else { 0 }); bounds = $(if ($w) { "$($w.b.x),$($w.b.y) $($w.b.width)x$($w.b.height)" }); work = $(if ($a) { "$($a.x),$($a.y) $($a.width)x$($a.height) at $($j.scale)x" }) }
  Say "  fit ${name}: inside $($r.view), words $($r.words) px tall (empty $($r.gap) px), buttons out of view '$($r.outOfView)', $($r.wide), window $($r.bounds) in work area $($r.work): on screen $($r.onScreen); frameless $($r.frameless), cut off or scrolling '$($r.cut)'"
  return $r
}
# A warning card used with the keyboard, as a person would: a click into its words (the window never takes the
# keyboard by itself), Tab to a button inside it, then Escape. Returns what happened at each step.
function KeyboardDismiss($part) {
  $at = ([string](Cdp 'main' "(() => { const e = process.mainModule.require('electron'); const w = e.BrowserWindow.getAllWindows().find((x) => x.isVisible() && x.webContents.getURL().includes('$part')); if (!w) return ''; const r = e.screen.dipToScreenRect(w, w.getBounds()); return r.x + '|' + r.y; })()").value) -split '\|'
  $in = ([string](Cdp $part "(() => { const q = document.querySelector('.body p').getBoundingClientRect(); return devicePixelRatio + '|' + (q.left + 12) + '|' + (q.top + q.height / 2); })()").value) -split '\|'
  $r = @{ clicked = $false; focused = $false; tab = ''; closed = $false }
  if ($at.Count -eq 2 -and $in.Count -eq 3) {
    [void][K]::SetCursorPos([int]([double]$at[0] + [double]$in[1] * [double]$in[0]), [int]([double]$at[1] + [double]$in[2] * [double]$in[0]))
    [K]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 80; [K]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    $r.clicked = $true
    Start-Sleep 1
    $r.focused = [bool](Cdp $part 'document.hasFocus()').value
    [K]::Tap(0x09); Start-Sleep -Milliseconds 400
    $r.tab = [string](Cdp $part "(() => { const a = document.activeElement; return a && a.tagName === 'BUTTON' && document.body.contains(a) ? a.textContent : ''; })()").value
    [K]::Tap(0x1B)
    $r.closed = Until 10 { [string](Cdp $part '1').error -match 'no window' }
  }
  Say "  keyboard on ${part}: clicked $($r.clicked), has the keyboard $($r.focused), Tab to '$($r.tab)', Escape closed it $($r.closed)"
  return $r
}
# Something drawn on screen below the title bar: a stand-in Chrome sometimes shows its window and never paints the page
# (Roblox read nothing from a blank white window), so a blank one is started again. A page meant to be all black
# ($dark) is painted when it is black: taken for blank, a good one was closed and the next came up white (run 50711516629).
function Painted($dark) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $colours = @{}
  for ($y = 60; $y -lt $b.Height - 60; $y += 6) { for ($x = 0; $x -lt $b.Width; $x += 6) { $colours[$bmp.GetPixel($x, $y).ToArgb()] = 1 } }
  $mid = $bmp.GetPixel([int]($b.Width / 2), [int]($b.Height / 2)); $g.Dispose(); $bmp.Dispose()
  if ($dark) { return ($mid.R + $mid.G + $mid.B) -lt 24 }
  return $colours.Count -gt 1
}
function Fake($name, $page, $dark = $false) {
  for ($try = 1; $try -le 2; $try++) {
    $fp = Start-Process "$chromeDir\$name.exe" -ArgumentList '--no-first-run', '--no-default-browser-check', "--user-data-dir=$env:RUNNER_TEMP\$name-profile", '--start-maximized', "--app=http://127.0.0.1:47910/$page" -PassThru
    Start-Sleep 8
    $r = Front $name
    if ($r -and (Until 15 { Painted $dark })) { return $true }
    if ($r) { Say "  $name's window stayed blank (try $try)"; Shot "blank-$name" } else { FakeDiag $name $fp $page }
    if ($try -lt 2) { Get-Process $name -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 3 }
  }
  return $false
}
# When a stand-in has no window: what there is instead, so the log says why.
function FakeDiag($name, $fp, $page) {
  Say "  diag: started pid $($fp.Id), exited: $($fp.HasExited) $(if ($fp.HasExited) { "code $($fp.ExitCode)" })"
  Get-Process $name -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag: $name $($_.Id) hwnd $($_.MainWindowHandle) title '$($_.MainWindowTitle)' cpu $($_.CPU) start $($_.StartTime.ToString('HH:mm:ss'))" }
  Get-Process chrome, updater, setup, GoogleUpdate*, MsMpEng, TiWorker, TrustedInstaller -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag: other $($_.ProcessName) $($_.Id) cpu $($_.CPU) start $(try { $_.StartTime.ToString('HH:mm:ss') } catch { '?' })" }
  Say "  diag: chrome dir: $((Get-ChildItem $chromeDir | ForEach-Object { "$($_.Name)@$($_.LastWriteTime.ToString('HH:mm:ss'))" }) -join ', ')"
  Say "  diag: chrome.exe $((Get-Item "$chromeDir\chrome.exe").VersionInfo.ProductVersion), $name.exe $((Get-Item "$chromeDir\$name.exe").VersionInfo.ProductVersion)"
  PagesDiag $page
  $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
  Say "  diag: cpu load $cpu%"
  Get-Process | Sort-Object CPU -Descending | Select-Object -First 8 | ForEach-Object { Say "  diag: top $($_.ProcessName) $($_.Id) cpu $([int]$_.CPU)" }
  Shot "diag-$name"
}
# Ordinary copies, $n of each way people copy, and how many of each failed: @{ way = failures }. Through OLE in two steps
# (WPF, Set-Clipboard, Firefox's Copy button and Ctrl+C), and from a Windows text box, which hands its text over only when
# asked. A Firefox copy whose key never reached the page is made again. Needs the pages on port 47910.
function Pump($ms) { $w = [Diagnostics.Stopwatch]::StartNew(); while ($w.ElapsedMilliseconds -lt $ms) { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 5 } }
function OnClipboard { for ($i = 0; $i -lt 20; $i++) { try { return [Windows.Forms.Clipboard]::GetText().Trim() } catch { Start-Sleep -Milliseconds 30 } }; return '' }
function CopyPage {
  foreach ($f in Get-Process firefox -ErrorAction SilentlyContinue) { if ($f.MainWindowTitle -match 'Copies (\d+) (\d+) (\d+)') { return @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3]) } }
  return @(-1, -1, -1)
}
function HonestCopies([int]$n, [string[]]$ways = @('WPF', 'Windows Forms', 'Set-Clipboard', 'a text box', 'Firefox button', 'Firefox Ctrl+C'), [scriptblock]$after = {}) {
  Add-Type -AssemblyName PresentationCore
  $lost = [ordered]@{}
  foreach ($way in $ways) {
    $lost[$way] = 0
    if ($way -like 'Firefox*' -and (CopyPage)[0] -lt 0) {
      $prof = Join-Path $env:RUNNER_TEMP 'ff-copies'; New-Item -ItemType Directory -Force $prof | Out-Null
      @('user_pref("browser.aboutwelcome.enabled", false);', 'user_pref("trailhead.firstrun.didSeeAboutWelcome", true);', 'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);',
        'user_pref("browser.startup.homepage_override.mstone", "ignore");', 'user_pref("browser.shell.checkDefaultBrowser", false);', 'user_pref("browser.termsofuse.prompt.enabled", false);',
        'user_pref("termsofuse.acceptedDate", "1735689600000");', 'user_pref("termsofuse.acceptedVersion", 999);') | Set-Content (Join-Path $prof 'user.js') -Encoding ascii
      Start-Process "$env:ProgramFiles\Mozilla Firefox\firefox.exe" -ArgumentList '-profile', $prof, '-no-remote', '-new-window', 'http://127.0.0.1:47910/copies.html'
      Start-Sleep 15; Say "  Firefox in front: $(Front 'firefox'), its page: $((CopyPage) -join ' ')"; [K]::Tap(0x1B); Start-Sleep 1   # Front's Alt opens Firefox's menu, which would take the next key
    }
    if ($way -eq 'a text box') { $box = New-Object System.Windows.Forms.RichTextBox; [void]$box.Handle }
    $at = [int]($way -eq 'Firefox Ctrl+C'); $missing = 0
    for ($i = 1; $i -le $n; $i++) {
      $want = $null
      if ($way -eq 'WPF') { try { [Windows.Clipboard]::SetDataObject("milk $i", $true) } catch { $lost[$way]++ } }
      elseif ($way -eq 'Windows Forms') { try { [Windows.Forms.Clipboard]::SetDataObject("rice $i", $true, 5, 20) } catch { $lost[$way]++ } }   # as wallet-swap-ole copies
      elseif ($way -eq 'Set-Clipboard') { try { Set-Clipboard -Value "bread $i" -ErrorAction Stop } catch { $lost[$way]++ } }
      elseif ($way -eq 'a text box') { $box.Text = "eggs $i"; $box.SelectAll(); $box.Copy(); $want = "eggs $i" }
      else {
        $was = (CopyPage)[$at]
        if ($at) { [K]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [K]::Tap(0x43); [K]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero) } else { [K]::Tap(0x77) }
        # A copy that waits for the clipboard gives up after about a second.
        for ($k = 0; $k -lt 30 -and (CopyPage)[$at] -le $was; $k++) { Pump 50 }
        $now = (CopyPage)[$at]
        if ($now -le $was) { $missing++; if ($missing -gt 20) { $lost[$way] = "the page never heard the key ($($i - 1) copies made)"; break }; [void](Front 'firefox'); [K]::Tap(0x1B); Start-Sleep 1; $i--; continue }
        $want = "$(if ($at) { 'bread' } else { 'milk' }) $now"
      }
      Pump (300 + 37 * ($i % 8))
      if ($want -and (OnClipboard) -ne $want) { $lost[$way]++ }
    }
    if ($missing) { Say "  ${way}: $missing keys that never reached the page, pressed again" }
    & $after $way
  }
  if ($ways -like 'Firefox*') { Say "  Firefox's page at the end (button, Ctrl+C, refused): $((CopyPage) -join ' ')"; Get-Process firefox -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
  return $lost
}
# The update feed for desktop-core-qa.ps1, which tests the updater itself: this runner, never GitHub. Feed offers the
# installed version itself, unless a run hands it a newer build. Call PointUpdater after installing ($exe set). Every
# other run keeps its build with SENTINEL_NO_UPDATE (desktop-e2e.yml, live-e2e.yml), which also covers a build run
# straight from its folder (fuses) and live-e2e.
$feed = Join-Path $env:RUNNER_TEMP 'feed'
$feedServer = $null
function Feed($setup) {
  if (-not $script:feedServer) {
    New-Item -ItemType Directory -Force $feed | Out-Null
    $script:feedServer = Start-Process python -ArgumentList '-m', 'http.server', '47930', '--bind', '127.0.0.1', '--directory', $feed -PassThru -NoNewWindow -RedirectStandardError (Join-Path $Out 'feed.log') -RedirectStandardOutput (Join-Path $Out 'feed.out.log')
  }
  $v = (Get-Item $setup).VersionInfo.ProductVersion
  $name = "Sentinel-Setup-$v.exe"
  Copy-Item $setup (Join-Path $feed $name) -Force
  $sha = [Convert]::ToBase64String([Security.Cryptography.SHA512]::Create().ComputeHash([IO.File]::ReadAllBytes((Join-Path $feed $name))))
  $size = (Get-Item (Join-Path $feed $name)).Length
  [IO.File]::WriteAllText((Join-Path $feed 'latest.yml'), "version: $v`nfiles:`n  - url: $name`n    sha512: $sha`n    size: $size`npath: $name`nsha512: $sha`nreleaseDate: '$((Get-Date).ToUniversalTime().ToString('o'))'`n")
  Say "feed offers $v ($size bytes)"
}
function PointUpdater { [IO.File]::WriteAllText((Join-Path (Split-Path $exe) 'resources\app-update.yml'), "provider: generic`nurl: http://127.0.0.1:47930/`nupdaterCacheDirName: sentinel-desktop-updater`n") }
# What is still there after a quit, before it is ended: which process types, their threads and what they wait for, the main
# process's stacks with names (cdb.exe is on the runner; Windows' and Electron's own symbol servers), and the screen.
$cdb = 'C:\Program Files (x86)\Windows Kits\10\Debuggers\x64\cdb.exe'
function Role($c) { if (-not $c) { 'unknown' } elseif ($c -match '--type=(\S+)') { $t = $Matches[1]; if ($c -match '--utility-sub-type=(\S+)') { "$t $($Matches[1])" } else { $t } } else { 'main' } }
function Alive { return @(Get-Process Sentinel -ErrorAction SilentlyContinue) }
function Examine($name) {
  $dir = Join-Path $Out "stuck-$name"; New-Item -ItemType Directory -Force $dir | Out-Null
  $roles = @{}; Get-CimInstance Win32_Process -Filter "Name='Sentinel.exe'" | ForEach-Object { $roles[[int]$_.ProcessId] = Role $_.CommandLine }
  $lines = foreach ($p in (Alive)) {
    "$($p.Id) $($roles[$p.Id]): handles $($p.HandleCount), cpu $($p.CPU) s, children $((Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id)" | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')"
    foreach ($t in $p.Threads) { "   thread $($t.Id) $($t.ThreadState) $($t.WaitReason) cpu $([int]$t.TotalProcessorTime.TotalMilliseconds) ms" }
  }
  $lines | Set-Content "$dir\processes.txt"
  Say "  still there: $($roles.Values -join ' + '); crash windows: $((Get-Process WerFault, vsjitdebugger -ErrorAction SilentlyContinue | ForEach-Object { $_.ProcessName }) -join ', ')"
  netstat -ano | Select-String ':(9333|9334|47821) ' | Set-Content "$dir\ports.txt"
  Copy-Item "$data\logs\*" $dir -ErrorAction SilentlyContinue
  Shot "stuck-$name"
  $main = Alive | Where-Object { $roles[$_.Id] -eq 'main' } | Select-Object -First 1
  if ($main -and (Test-Path $cdb)) {
    $s = Join-Path $env:RUNNER_TEMP 'symbols'
    $c = Start-Process $cdb -ArgumentList '-pv', '-p', $main.Id, '-y', "srv*$s*https://msdl.microsoft.com/download/symbols;srv*$s*https://symbols.electronjs.org", '-c', '"~0kv 80; !locks; ~*kc 80; q"' -PassThru -NoNewWindow -RedirectStandardOutput "$dir\stacks.txt"
    if (-not $c.WaitForExit(600000)) { $c.Kill(); Say '  the stacks were not read in 10 minutes' }
  }
}
