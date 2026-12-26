# The colour chosen in the app, photographed on a real Windows desktop (a GitHub-hosted runner, never a person's computer):
# the installed Sentinel's own window (the title bar the page draws, and the page inside), the tray icon, and the taskbar
# button, in gold and in other colours. A part left gold in a colour that is not gold fails. Until 1.21.5 the window's own
# parts were checked only by wiring tests and a page drawn in a browser.
#   What a photograph reads: the pixels of a part (its box from the page, or from UI Automation for the taskbar and the
#   tray), the ones that carry a colour (saturated, not near black or white), and how many of those are gold's hue.
#   Gold: nearly all of them. Another colour: almost none, and some of its own.
#   The taskbar's button is drawn by Windows from Sentinel's shortcut (which the app re-casts for the new colour) once Windows
#   knows it, and from the window's icon before that: read live, and again after the app is started once more.
#   Signed in as a person would be (a new free account on the app's own server), the colour is pressed on the Overview's colour coins,
#   the way a person presses it; the page, the app and the window follow.
# Results go to $Out\results.txt; the script exits 1 when a check failed.
param([string]$Installer = '', [string]$Out = 'e2e-look')
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
. (Join-Path $PSScriptRoot 'desktop-e2e-lib.ps1')
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.Drawing;
public static class Tint {
  // { pixels that carry a colour, of those how many are gold's hue (25 to 65 degrees) } inside a box of a picture.
  static int[] Count(Func<int, int, Color> at, int w, int h, int x0, int y0, int bw, int bh, float minS, float minL, int minA, float maxL) {
    int coloured = 0, gold = 0;
    for (int y = Math.Max(0, y0); y < Math.Min(h, y0 + bh); y++) for (int x = Math.Max(0, x0); x < Math.Min(w, x0 + bw); x++) {
      Color c = at(x, y);
      if (c.A < minA) continue;
      float s = c.GetSaturation(), l = c.GetBrightness();
      if (s < minS || l < minL || l > maxL) continue;
      coloured++;
      float hue = c.GetHue();
      if (hue >= 25 && hue <= 65) gold++;
    }
    return new[] { coloured, gold };
  }
  public static int[] Box(Bitmap b, int x, int y, int w, int h) { return Count((px, py) => b.GetPixel(px, py), b.Width, b.Height, x, y, w, h, 0.3f, 0.15f, 128, 0.92f); }
  // A dimmed icon (the tray's, at 40%) over the flyout: much paler than the same icon at full strength, so a lower bar for colour.
  public static int[] Soft(Bitmap b, int x, int y, int w, int h) { return Count((px, py) => b.GetPixel(px, py), b.Width, b.Height, x, y, w, h, 0.06f, 0.05f, 128, 0.97f); }
  // Electron's own bitmap of an icon: BGRA, colour already multiplied by alpha.
  public static int[] Bgra(byte[] d, int side) {
    return Count((px, py) => { int i = (py * side + px) * 4; int a = d[i + 3]; if (a == 0) return Color.FromArgb(0, 0, 0, 0); return Color.FromArgb(a, Math.Min(255, d[i + 2] * 255 / a), Math.Min(255, d[i + 1] * 255 / a), Math.Min(255, d[i] * 255 / a)); }, side, side, 0, 0, side, side, 0.3f, 0.15f, 60, 0.92f);
  }
}
"@

# Said and judged the same way for every part: gold wants nearly all gold, anything else almost none (and some colour of its own).
function Judge($name, $accent, $r) {
  $c = [int]$r[0]; $g = [int]$r[1]
  $frac = $(if ($c) { [math]::Round($g / $c, 3) } else { 1 })
  $ok = $c -ge 20 -and $(if ($accent -eq 'gold') { $frac -ge 0.8 } else { $frac -le 0.05 })
  Check "$name-$accent" $ok "$c pixels carry a colour, $g of them gold's hue ($frac)"
}

function Geometry {
  $o = ([string](Cdp 'main' @'
(() => { const e = process.mainModule.require('electron'); const w = e.BrowserWindow.getAllWindows().find((x) => x.isVisible() && x.webContents.getURL().includes('127.0.0.1:4782')); if (!w) return ''; const r = e.screen.dipToScreenRect(w, w.getContentBounds()); return r.x + '|' + r.y; })()
'@).value) -split '\|'
  $p = (Cdp '127.0.0.1:4782' @'
(() => { const q = ['.frame__mark svg', '.side .logo__mark svg', '.scanbox .btn--gold']; return JSON.stringify({ d: devicePixelRatio, r: q.map((s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; }) }); })()
'@).value
  if ($o.Count -ne 2 -or -not $p) { return $null }
  return @{ x = [double]$o[0]; y = [double]$o[1]; page = ($p | ConvertFrom-Json) }
}
$parts = @('title bar mark', 'side bar mark', 'Check button')

# The window and its page, photographed, then each part read where the page says it is.
function PhotographWindow($accent) {
  # The colours are the last thing on the Overview, and choosing one leaves the page scrolled to them: back to the top, where Check is.
  # No quotes in it: Windows PowerShell drops them on the way to node. The page scrolls smoothly, so it is given its time.
  [void](Until 5 { (Cdp '127.0.0.1:4782' '(scrollTo(0, 0), scrollY)').value -eq 0 })
  Start-Sleep -Milliseconds 400
  Shot "window-$accent"
  $g = Geometry
  if (-not $g) { Check "window-geometry-$accent" $false 'the window or its page did not answer'; return }
  $bmp = [System.Drawing.Bitmap]::FromFile($script:lastShot)
  for ($i = 0; $i -lt 3; $i++) {
    $b = $g.page.r[$i]
    if (-not $b) { Check "window-$($parts[$i])-$accent" $false "not on the page (the window shows: $((Cdp '127.0.0.1:4782' 'location.pathname').value))"; continue }
    $d = [double]$g.page.d
    $r = [Tint]::Box($bmp, [int]($g.x + $b[0] * $d), [int]($g.y + $b[1] * $d), [int]($b[2] * $d), [int]($b[3] * $d))
    Judge "window-$($parts[$i])" $accent $r
  }
  $bmp.Dispose()
}

# Pressed as a person presses it: the colour coin on the Overview (look-app.js draws it and tells the app, which recasts the
# tray icon, the window's mark, the shortcuts and Windows' own buttons).
function Choose($accent) {
  $r = (Cdp '127.0.0.1:4782' "(() => { const c = document.querySelector('.look__coin:has(input[value=$accent])'); if (!c) return 'no coin'; c.click(); return 'pressed'; })()").value
  [void](Until 20 { (Cdp '127.0.0.1:4782' "document.documentElement.dataset.accent || 'gold'").value -eq $accent })
  Start-Sleep 3
  $said = (Cdp '127.0.0.1:4782' "document.documentElement.dataset.accent || 'gold'").value
  Say "chosen $accent ($r) -> the page says $said"
  return $said
}

# The tray's icon as the app hands it to Windows (its own pixels), read from the main process.
$trayHook = @'
(() => { const e = process.mainModule.require('electron'); if (!global.qaTrayHooked) { global.qaTrayHooked = true; const o = e.Tray.prototype.setImage; e.Tray.prototype.setImage = function (img) { try { global.qaTrayImg = { side: img.getSize().width, bmp: img.toBitmap({ scaleFactor: 1 }).toString('base64') }; } catch (x) { global.qaTrayImg = { err: String(x) }; } return o.apply(this, arguments); }; } return true; })()
'@
function TrayImage($accent) {
  $j = (Cdp 'main' 'JSON.stringify(global.qaTrayImg || null)').value
  if (-not $j -or $j -eq 'null') { Check "tray-image-$accent" $false 'the app did not give Windows a new tray icon'; return }
  $t = $j | ConvertFrom-Json
  if ($t.err) { Check "tray-image-$accent" $false $t.err; return }
  Judge 'tray-image' $accent ([Tint]::Bgra([Convert]::FromBase64String($t.bmp), [int]$t.side))
}

# Buttons of the taskbar and the tray by UI Automation: where each is on the screen.
$A = [Windows.Automation.AutomationElement]
function Buttons($class) {
  $out = @()
  foreach ($w in @($A::RootElement.FindAll([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.PropertyCondition($A::ClassNameProperty, $class))))) {
    $out += @($w.FindAll([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Button))))
  }
  return $out
}
# The taskbar's button is named 'Sentinel - 1 running window'; the tray's is its tooltip, 'Sentinel 1.21.4: live scanning off'.
function SentinelButton($classes, $pattern = 'Sentinel - *') {
  foreach ($c in $classes) {
    $hit = @(Buttons $c | Where-Object { $_.Current.Name -like $pattern }) | Select-Object -First 1
    if ($hit -and -not $hit.Current.IsOffscreen) { return $hit }
  }
  return $null
}
# The button's picture, read from a photograph of the screen: its middle part (the icon), not the highlight round it.
function ReadButton($el, $name, $accent, [switch]$Dim) {
  $r = $el.Current.BoundingRectangle
  Shot $name
  $bmp = [System.Drawing.Bitmap]::FromFile($script:lastShot)
  $x = [int]($r.X + $r.Width * 0.2); $y = [int]($r.Y + $r.Height * 0.1); $w = [int]($r.Width * 0.6); $h = [int]($r.Height * 0.7)
  $res = $(if ($Dim) { [Tint]::Soft($bmp, $x, $y, $w, $h) } else { [Tint]::Box($bmp, $x, $y, $w, $h) })
  $crop = $bmp.Clone((New-Object System.Drawing.Rectangle ([math]::Max(0, $x)), ([math]::Max(0, $y)), ([math]::Max(4, [math]::Min($w, $bmp.Width - $x))), ([math]::Max(4, [math]::Min($h, $bmp.Height - $y)))), $bmp.PixelFormat)
  $crop.Save((Join-Path $Out "$name-icon.png"), [System.Drawing.Imaging.ImageFormat]::Png); $crop.Dispose(); $bmp.Dispose()
  Say "  $name button '$($el.Current.Name)' at $([int]$r.X),$([int]$r.Y) $([int]$r.Width)x$([int]$r.Height)"
  return $res
}
function DumpTaskbar {
  foreach ($c in 'Shell_TrayWnd', 'TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow') { foreach ($b in (Buttons $c)) { Say "  ui $c : '$($b.Current.Name)' offscreen $($b.Current.IsOffscreen)" } }
}
# The tray: in the notification area, or behind its chevron (a new icon starts hidden there).
function TrayButton {
  $b = SentinelButton @('Shell_TrayWnd') '*Sentinel [0-9]*'
  if ($b) { return $b }
  $chev = @(Buttons 'Shell_TrayWnd' | Where-Object { $_.Current.Name -like '*hidden icons*' -or $_.Current.Name -like '*Notification Chevron*' }) | Select-Object -First 1
  if ($chev) {
    try { ($chev.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)).Invoke() } catch { Say "  chevron: $($_.Exception.Message)" }
    Start-Sleep 2
    return (SentinelButton @('TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow', 'Shell_TrayWnd') '*Sentinel [0-9]*')
  }
  return $null
}

# 1. Install, and start the way a person's Start menu does, window shown, no account.
Say "screen: $([System.Windows.Forms.Screen]::PrimaryScreen.Bounds)"
Start-Process $Installer -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
Say "installed -> $((Get-Item $exe).VersionInfo.ProductVersion)"
New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"openAtLogin":false}')
# Started within a few seconds of the install, the button is drawn from the window's icon and follows any colour; a person's
# later starts are drawn from the shortcut, which is the case to check (runs 52003399905 and 52003431882: without and with this).
Start-Sleep 30
$started = StartSentinel
Check 'start' $started 'the installed app started and its window answers'
if (-not $started) { Shot 'not-started'; exit 1 }
Check 'window-in-front' (Front 'Sentinel') 'the app window is in front, maximised'
Start-Sleep 4
[void](Cdp 'main' $trayHook)
Say "the window shows: $((Cdp '127.0.0.1:4782' 'location.pathname').value)"
# A new free account on the app's own server (signing up signs in), then the Overview, where the colour coins are.
$made = (Cdp '127.0.0.1:4782' "(async () => { const em = 'look-$(Get-Random)@example.com'; const r = await fetch('/api/v1/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: em, password: 'Lantern-orchard-62Wb', firstName: 'Robin', ageConfirmed: true, termsAccepted: true }) }); const l = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: em, password: 'Lantern-orchard-62Wb' }) }); location.href = '/app'; return r.status + '|' + l.status; })()").value
Say "an account made: $made"
Check 'overview-open' (Until 40 { (Cdp '127.0.0.1:4782' "location.pathname + '|' + Boolean(document.querySelector('.look__coin')) + '|' + Boolean(document.querySelector('.scanbox .btn--gold'))").value -eq '/app|True|True' }) "the Overview with its colour coins is in the window: $((Cdp '127.0.0.1:4782' 'location.pathname').value)"
Start-Sleep 3
DumpTaskbar


# PROBE (temporary).
$ID = 'com.usesentinel.desktop'
$W = "const E = process.mainModule.require('electron'); const w = E.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('127.0.0.1:4782'));"
function Main($js) { return (Cdp 'main' "(() => { $W $js; return 1; })()").value }
function Hook { [void](Main "global.qaMode = 'none'; w.qaSet = w.setAppDetails.bind(w); w.setAppDetails = (d) => { const m = global.qaMode; if (m === 'none' || !d.appId.endsWith('.recolour')) return; w.qaSet(d); setTimeout(() => w.qaSet({ appId: '$ID' }), m); }") }
function Mode($m) { [void](Main "global.qaMode = $m") }
# Asked from a new process each time: this one's view of the taskbar goes blank once Explorer has been restarted.
@'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [Windows.Automation.AutomationElement]
foreach ($c in 'Shell_TrayWnd', 'TopLevelWindowForOverflowXamlIsland') { foreach ($w in @($A::RootElement.FindAll('Children', (New-Object Windows.Automation.PropertyCondition($A::ClassNameProperty, $c))))) { foreach ($b in @($w.FindAll('Descendants', (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Button))))) { $r = $b.Current.BoundingRectangle; "$c|$(($b.Current.Name -replace '\s+', ' '))|$([int]$r.X)|$([int]$r.Y)|$([int]$r.Width)|$([int]$r.Height)" } } }
'@ | Out-File "$env:TEMP\ui.ps1" -Encoding utf8
function Ui { return @(powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\ui.ps1" | ForEach-Object { $f = $_ -split '\|'; if ($f.Count -ge 6) { [pscustomobject]@{ Bar = $f[0]; Name = $f[1]; X = [int]$f[2]; Y = [int]$f[3]; Width = [int]$f[4]; Height = [int]$f[5] } } }) }
function AllButtons { return @(Ui | Where-Object { $_.Bar -eq 'Shell_TrayWnd' -and $_.Name -like 'Sentinel*' -and $_.Name -notmatch 'Sentinel [0-9]' }) }
function Colour($b, $bmp) {
  $r = $b; $n = @{ gold = 0; teal = 0; sapphire = 0; rose = 0 }
  for ($x = [int]($r.X + $r.Width * 0.2); $x -lt $r.X + $r.Width * 0.8; $x++) { for ($y = [int]($r.Y + $r.Height * 0.1); $y -lt $r.Y + $r.Height * 0.8; $y++) {
    $c = $bmp.GetPixel($x, $y); if ($c.GetSaturation() -lt 0.4 -or $c.GetBrightness() -lt 0.2 -or $c.GetBrightness() -gt 0.9) { continue }
    $h = $c.GetHue(); if ($h -ge 25 -and $h -le 65) { $n.gold++ } elseif ($h -ge 165 -and $h -le 195) { $n.teal++ } elseif ($h -ge 205 -and $h -le 245) { $n.sapphire++ } elseif ($h -ge 315 -and $h -le 350) { $n.rose++ } } }
  $top = $n.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1
  return "$($top.Key):$($top.Value)"
}
function Look($name) {
  $bs = AllButtons; Shot $name; $bmp = [System.Drawing.Bitmap]::FromFile($script:lastShot)
  $t = @($bs | ForEach-Object { "'$($_.Name)' x$($_.X) $(Colour $_ $bmp)" }) -join ' | '; $bmp.Dispose()
  return "$(@($bs).Count) button(s): $t [explorer $((Get-Process explorer -ErrorAction SilentlyContinue).Id -join ',')]"
}
$script:turn = 0
function Next { $script:accent = @('sapphire', 'rose', 'teal', 'gold')[$script:turn++ % 4]; $said = Choose $script:accent; if ($said -ne $script:accent) { Say "PROBE INVALID: wanted $($script:accent), page $said" } }
function Try1($name, [scriptblock]$do) { Next; & $do; Start-Sleep 6; Say "PROBE $name want $($script:accent) -> $(Look "p-$name")" }
Add-Type 'using System; using System.Runtime.InteropServices; public static class Sh { [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern void SHChangeNotify(int e, uint f, string a, IntPtr b); [DllImport("shell32.dll", EntryPoint = "SHChangeNotify")] public static extern void Bare(int e, uint f, IntPtr a, IntPtr b); }'
$sm = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs"
$rel = "relaunchCommand: process.execPath, relaunchDisplayName: 'Sentinel'"
Hook
Try1 'nothing' { }
foreach ($gap in 100, 500, 1000, 2000, 5000, 15000) { foreach ($i in 1, 2) { Mode $gap; Try1 "gap-$gap-$i" { Start-Sleep ([int]($gap / 1000)) }; Mode "'none'"; Try1 "gap-$gap-$i-then-nothing" { } } }
# During a long swap: whose are the notification and the tray's menu?
Mode 30000; Next
Say "PROBE during-swap want $($script:accent) -> $(Look 'p-during')"
[void](Main "global.qaN = new E.Notification({ title: 'Swap probe', body: 'A notice during the swap' }); global.qaN.show()")
Start-Sleep 2
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
foreach ($a in $ID, "$ID.recolour") { $n = 'none'; try { $n = @([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($a)).Count } catch { $n = $_.Exception.Message }; Say "PROBE notices kept under $a : $n" }
$u = Ui; $chev = $u | Where-Object { $_.Name -like '*hidden icons*' } | Select-Object -First 1
function Click($b, $down, $up) { [void][K]::SetCursorPos([int]($b.X + $b.Width / 2), [int]($b.Y + $b.Height / 2)); Start-Sleep -Milliseconds 200; [K]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero); [K]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero) }
if ($chev) { Click $chev 2 4; Start-Sleep 2 }
$tb = Ui | Where-Object { $_.Name -match 'Sentinel [0-9]' } | Select-Object -First 1
if ($tb) { Click $tb 8 16; Start-Sleep 2; Shot 'p-tray-menu'; Say "PROBE tray button in the swap: '$($tb.Name)'"; [K]::Tap(0x1B); [K]::Tap(0x1B) } else { Say "PROBE no tray button; chevron $([bool]$chev)" }
Start-Sleep 30
Say "PROBE after-swap want $($script:accent) -> $(Look 'p-after')"
Mode "'none'"
Try1 'same-id' { [void](Main "w.qaSet({ appId: '$ID' })") }
foreach ($i in 1, 2) { Try1 "same-id-icon-$i" { [void](Main "w.qaSet({ appId: '$ID', appIconPath: E.app.getPath('userData') + '\\shortcut-$($script:accent).ico', appIconIndex: 0 })") } }
foreach ($i in 1, 2, 3) { if ($script:turn % 4 -eq 3) { $script:turn++ }; Try1 "same-id-icon-relaunch-$i" { [void](Main "w.qaSet({ appId: '$ID', appIconPath: E.app.getPath('userData') + '\\shortcut-$($script:accent).ico', appIconIndex: 0, $rel })") } }

# Pinned: Windows' own taskbar layout policy, with Sentinel's Start menu shortcut in it.
Next; StopSentinel
@"
<?xml version="1.0" encoding="utf-8"?>
<LayoutModificationTemplate xmlns="http://schemas.microsoft.com/Start/2014/LayoutModification" xmlns:defaultlayout="http://schemas.microsoft.com/Start/2014/FullDefaultLayout" xmlns:start="http://schemas.microsoft.com/Start/2014/StartLayout" xmlns:taskbar="http://schemas.microsoft.com/Start/2014/TaskbarLayout" Version="1">
  <CustomTaskbarLayoutCollection><defaultlayout:TaskbarLayout><taskbar:TaskbarPinList><taskbar:DesktopApp DesktopApplicationLinkPath="%APPDATA%\Microsoft\Windows\Start Menu\Programs\Sentinel.lnk"/></taskbar:TaskbarPinList></defaultlayout:TaskbarLayout></CustomTaskbarLayoutCollection>
</LayoutModificationTemplate>
"@ | Out-File C:\layout.xml -Encoding utf8
foreach ($k in 'HKLM:\Software\Policies\Microsoft\Windows\Explorer', 'HKCU:\Software\Policies\Microsoft\Windows\Explorer') { New-Item $k -Force | Out-Null; Set-ItemProperty $k StartLayoutFile 'C:\layout.xml' -Type ExpandString; Set-ItemProperty $k LockedStartLayout 1 -Type DWord }
Stop-Process -Name explorer -Force; Start-Sleep 8; if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer.exe }
[void](Until 60 { @(AllButtons).Count -gt 0 }); Start-Sleep 5
$pins = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
function Pin { $wsh = New-Object -ComObject WScript.Shell; return @(Get-ChildItem $pins -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)=$($wsh.CreateShortcut($_.FullName).IconLocation)" }) -join '; ' }
Say "PROBE pin, app closed: $(Look 'pin-closed') ; pin folder: $(Pin)"
if (@(AllButtons).Count) {
  function Open { [void](StartSentinel); [void](Front 'Sentinel'); Start-Sleep 4; [void]((Cdp '127.0.0.1:4782' "(async () => { const em = 'look-$(Get-Random)@example.com'; const r = await fetch('/api/v1/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: em, password: 'Lantern-orchard-62Wb', firstName: 'Robin', ageConfirmed: true, termsAccepted: true }) }); const l = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: em, password: 'Lantern-orchard-62Wb' }) }); location.href = '/app'; return r.status + '|' + l.status; })()").value); [void](Until 40 { (Cdp '127.0.0.1:4782' "Boolean(document.querySelector('.look__coin'))").value -eq $true }); Start-Sleep 2; Hook }
  Open
  Say "PROBE pinned, opened, last colour $($script:accent): $(Look 'pin-open')"
  foreach ($i in 1, 2) { Try1 "pinned-no-swap-$i" { }; Say "  pin folder: $(Pin)" }
  foreach ($gap in 5000, 1000, 100) {
    Mode $gap
    $script:accent = @('sapphire', 'rose', 'teal', 'gold')[$script:turn++ % 4]
    [void](Cdp '127.0.0.1:4782' "(() => { document.querySelector('.look__coin:has(input[value=$($script:accent)])').click(); return 1; })()")
    foreach ($f in 1..6) { Shot "pin-swap-$gap-$f"; Start-Sleep -Milliseconds 250 }
    if ($gap -eq 5000) { Say "PROBE pinned, in the swap, want $($script:accent) -> $(Look 'pin-in-swap')" }
    Start-Sleep 7
    Say "PROBE pinned, after swap $gap, want $($script:accent) -> $(Look "pin-after-swap-$gap")"
  }
  Mode "'none'"; Next; StopSentinel; Start-Sleep 3
  Say "PROBE pinned, closed after $($script:accent): $(Look 'pin-closed-2') ; $(Pin)"
  Open
  Say "PROBE pinned, reopened in $($script:accent): $(Look 'pin-reopened')"
  foreach ($i in 1, 2) { Try1 "pinned-notice-associations-$i" { [Sh]::Bare(0x8000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero) } }
}
Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000, 1002 } -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'explorer' } | ForEach-Object { Say "PROBE event $($_.TimeCreated.ToString('HH:mm:ss')) $($_.Message.Substring(0, 160) -replace '\s+', ' ')" }
exit 0
