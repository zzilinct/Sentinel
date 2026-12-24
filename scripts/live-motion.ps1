# Can everything Sentinel draws still be seen when Windows' animation effects are switched while it runs? Run by
# scripts/live-e2e.ps1 -Mode motion, on a GitHub-hosted desktop only (never a person's computer). Green: yes, at every step.
# Chromium fades a transparent window as it hides and shows, only while the effects are on; hidden with them on and shown
# with them off, it stayed at opacity 0 (run 51662030204: 0 island px, a frame a second). main.js switches that fade off.
# "island px" counts pixels of the overlay's own fill (#0c0d10) on the screen; "frame gap" is the time between the
# overlay page's animation frames after a wheel notch (about 16 ms when drawn, 1000 ms when its surface is never drawn).
# "changed px": how much of the screen changes when a window's page hides its own body, so 0 is a window nobody can see.
# Uses $Out, $exe, $data, Say, Shot and [K] of live-e2e.ps1. Sets $motionExit.
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms -TypeDefinition @"
using System; using System.Collections.Generic; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; using System.Text;
public static class M {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  struct R { public int l, t, r, b; }
  public class W { public IntPtr H; public string Title; public int Ex, X, Y, Width, Height; public bool Tool { get { return (Ex & 0x80) != 0; } } public bool Top { get { return (Ex & 8) != 0; } }
    public override string ToString() { return "'" + Title + "' " + Width + "x" + Height + " at " + X + "," + Y + (Tool ? " tool" : "") + (Top ? " topmost" : ""); } }
  // The visible windows of these processes, front to back.
  public static W[] Windows(int[] pids) {
    var got = new List<W>();
    EnumWindows((h, p) => { uint pid; GetWindowThreadProcessId(h, out pid); if (Array.IndexOf(pids, (int)pid) < 0 || !IsWindowVisible(h)) return true;
      R r; GetWindowRect(h, out r); if (r.r - r.l < 5 || r.b - r.t < 5) return true; var s = new StringBuilder(200); GetWindowText(h, s, 200);
      got.Add(new W { H = h, Title = s.ToString(), Ex = GetWindowLong(h, -20), X = r.l, Y = r.t, Width = r.r - r.l, Height = r.b - r.t }); return true; }, IntPtr.Zero);
    return got.ToArray();
  }
  public static byte[] Grab(int x, int y, int w, int h) {
    using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppRgb)) using (var g = Graphics.FromImage(bmp)) {
      g.CopyFromScreen(x, y, 0, 0, bmp.Size);
      var d = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb); var a = new byte[w * h * 4];
      Marshal.Copy(d.Scan0, a, 0, a.Length); bmp.UnlockBits(d); return a;
    }
  }
  public static int Changed(byte[] a, byte[] b) { int n = 0; for (int i = 0; i < a.Length; i += 4) if (Math.Abs(a[i] - b[i]) + Math.Abs(a[i + 1] - b[i + 1]) + Math.Abs(a[i + 2] - b[i + 2]) > 24) n++; return n; }
  public static int Fill() {
    var s = System.Windows.Forms.Screen.PrimaryScreen.Bounds; var a = Grab(0, 0, s.Width, s.Height); int n = 0;
    for (int i = 0; i < a.Length; i += 4) if (a[i] == 16 && a[i + 1] == 13 && a[i + 2] == 12) n++;
    return n;
  }
}
"@ -ErrorAction Stop
$motionExit = 0
$unseen = @()
$motionFlagged = 'paypal-account-help.example'   # reserved name, on this desktop only: an address Sentinel flags
Add-Content "$env:SystemRoot\System32\drivers\etc\hosts" "`r`n127.0.0.1 $motionFlagged"

function Mine { ,[M]::Windows([int[]]@(Get-Process Sentinel -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })) }
function Edge { (Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle }
function Effects($on) { [K]::SetAnimations($on); Start-Sleep 2 }
function Away { $script:edge = Edge; [K]::ShowWindow($script:edge, 6) | Out-Null; Start-Sleep 4 }
function Back { [K]::ShowWindow($script:edge, 3) | Out-Null; [K]::SetForegroundWindow($script:edge) | Out-Null; [K]::Tap(0x11); [K]::SetCursorPos(500, 420) | Out-Null; Start-Sleep 9 }
function OpenPage($url) {
  Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '--hide-crash-restore-bubble', $url
  Start-Sleep 12
  $script:edge = Edge
  Back
}
function Until($seconds, [scriptblock]$test) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { if (& $test) { return $true }; Start-Sleep 1 }; return [bool](& $test) }
# One of Sentinel's pages (part of its address), or 'main' for its main process. Single quotes only in the expression.
function Cdp($part, $expr) { try { ("$(node (Join-Path $PSScriptRoot 'e2e-cdp.js') $(if ($part -eq 'main') { 9334 } else { 9333 }) $part $expr)" | ConvertFrom-Json).value } catch { $null } }
function CloseCards { foreach ($w in (Mine)) { if ($w.Top) { [M]::PostMessage($w.H, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null } }; Start-Sleep 2 }
function Judge($name, $ok, $detail) { if (-not $ok) { $script:unseen += $name }; Say "$(if ($ok) { 'PASS' } else { 'FAIL' }) ${name}: effects $([K]::Animations()); $detail" | Out-Null }
# The overlay: a picture, its own colour on the screen, and how often its page is given a frame.
function Look($name) {
  $px = [M]::Fill(); Shot $name
  $wins = (Mine | ForEach-Object { "$_" }) -join '; '
  $from = @(Get-Content "$Out\frames.txt" -ErrorAction SilentlyContinue).Count
  [K]::Wheel(1); Start-Sleep 5; [K]::Tap(0x24); Start-Sleep 3
  $f = @(Get-Content "$Out\frames.txt" -ErrorAction SilentlyContinue | Select-Object -Skip $from | Where-Object { $_ -match '^F ' } | ForEach-Object { [double]($_ -split ' ')[1] })
  $gaps = @(for ($i = 1; $i -lt $f.Count; $i++) { $f[$i] - $f[$i - 1] }) | Sort-Object
  $gap = if ($gaps.Count) { $gaps[[int][math]::Floor($gaps.Count / 2)] } else { 9999 }
  # The page's own motion still follows Windows: full with the effects on, off with them off.
  $motion = [string](Cdp 'overlay.html' 'document.documentElement.dataset.motion')
  $want = if ([K]::Animations() -eq 'on') { 'full' } else { 'off' }
  Judge $name ($px -ge 50 -and $gap -lt 200 -and $motion -eq $want) "island px $px; frame gap $([math]::Round($gap)) ms; the page's motion '$motion'; windows: $wins"
}
# A card, the chat overlay or the app window: does what its page draws reach the screen?
function Seen($part, $name) {
  # The chat overlay is left out of screen copies (chatoverlay.js); here a copy is how it is seen.
  $b = ([string](Cdp 'main' "(() => { const w = process.mainModule.require('electron').BrowserWindow.getAllWindows().find((x) => x.isVisible() && x.webContents.getURL().includes('$part')); if (!w) return ''; w.setContentProtection(false); const b = w.getBounds(); return [b.x, b.y, b.width, b.height].join('|'); })()")) -split '\|'
  Start-Sleep 1; Shot $name
  if ($b.Count -ne 4) { Judge $name $false "$part has no window on the screen"; return }
  $a = [M]::Grab([int]$b[0], [int]$b[1], [int]$b[2], [int]$b[3])
  [void](Cdp $part "document.body.style.visibility = 'hidden', 1"); Start-Sleep -Milliseconds 700
  $n = [M]::Changed($a, [M]::Grab([int]$b[0], [int]$b[1], [int]$b[2], [int]$b[3]))
  [void](Cdp $part "document.body.style.visibility = '', 1"); Start-Sleep 1
  Judge $name ($n -ge 2000) "$part at $($b -join ','), changed px $n"
}

Get-Process msedge, Sentinel -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 3
$conf = Get-Content "$data\settings.json" -Raw | ConvertFrom-Json
$conf | Add-Member -NotePropertyName chatSafety -NotePropertyValue $true -Force
[IO.File]::WriteAllText("$data\settings.json", ($conf | ConvertTo-Json -Compress -Depth 20))
$motionPages = Start-Process python -ArgumentList '-m', 'http.server', '47910', '--bind', '127.0.0.1', '--directory', (Join-Path $PSScriptRoot 'e2e-chat') -PassThru -WindowStyle Hidden
# Chrome's first start on a fresh runner can take minutes: paid here, before it stands in for Discord.
$chromeDir = "$env:ProgramFiles\Google\Chrome\Application"
Start-Process "$chromeDir\chrome.exe" -ArgumentList '--no-first-run', '--no-default-browser-check', "--user-data-dir=$env:RUNNER_TEMP\warm-profile", 'about:blank'
[void](Until 120 { [bool](Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }) })
Get-Process chrome -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Effects $true
Start-Process $exe -ArgumentList '--hidden', '--remote-debugging-port=9333', '--inspect=9334'
[void](Until 120 { try { (Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false } })
Start-Sleep 15
$inbox = 'http://127.0.0.1:47900/mail/'

# 1. The overlay (marks and island).
OpenPage $inbox
# The reader's first look at a cold Edge took 19 s once: the overlay's window comes with it.
Say "overlay window: $(Until 60 { [bool](Mine | Where-Object { $_.Tool }) })" | Out-Null; Start-Sleep 4
Look 'on'
Effects $false; Look 'off-while-shown'
Effects $true; Away
Effects $false; Back; Look 'off-while-hidden'
Away; Back; Look 'still-off-shown-again'

# 2. The warning card and the shield's question, effects still off. The remote-control program is a copy of ping.
OpenPage "http://${motionFlagged}:47900/"; Seen 'warn.html' 'warning-card'
CloseCards
$anydesk = Join-Path $env:RUNNER_TEMP 'AnyDesk.exe'; Copy-Item "$env:SystemRoot\System32\PING.EXE" $anydesk
$ad = Start-Process $anydesk -ArgumentList '-n', '900', '127.0.0.1' -WindowStyle Hidden -PassThru
[void](Until 60 { [bool](Mine | Where-Object { $_.Top }) }); Start-Sleep 3
Seen 'guard.html' 'shield-question'
Stop-Process -Id $ad.Id -Force -ErrorAction SilentlyContinue; CloseCards

# 3. The overlay, the other way round.
OpenPage $inbox
Away; Effects $true; Back; Look 'on-while-hidden'
Effects $false; Away; Effects $true; Back; Look 'hidden-off-shown-on'
Away

# 4. Chat warnings: Chrome under Discord's name, with a stand-in message list. Shown and hidden once with effects on.
New-Item -ItemType HardLink -Path "$chromeDir\Discord.exe" -Target "$chromeDir\chrome.exe" -Force | Out-Null
Start-Process "$chromeDir\Discord.exe" -ArgumentList '--no-first-run', '--no-default-browser-check', "--user-data-dir=$env:RUNNER_TEMP\Discord-profile", '--start-maximized', '--app=http://127.0.0.1:47910/discord.html'
$discord = $null
[void](Until 60 { $script:discord = (Get-Process Discord -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle; [bool]$script:discord })
# Discord in front, its overlay's window there and at least one warning on its page.
function ChatCards {
  if (-not $script:discord) { return 'no Discord window' }
  [K]::Tap(0x12); [K]::ShowWindow($script:discord, 3) | Out-Null; [K]::SetForegroundWindow($script:discord) | Out-Null
  Until 40 { [bool](Mine | Where-Object { $_.Tool }) -and (Cdp 'chat.html' "document.querySelectorAll('#cards .card').length") -ge 1 }
}
Say "chat warnings on the page: $(ChatCards)" | Out-Null; Start-Sleep 2
Seen 'chat.html' 'chat-on'
if ($discord) { [K]::ShowWindow($discord, 6) | Out-Null }; Start-Sleep 5
$chatGone = -not (Mine | Where-Object { $_.Tool })
Effects $false
Say "chat overlay left with Discord: $chatGone; chat warnings on the page: $(ChatCards)" | Out-Null; Start-Sleep 2
if (-not $chatGone) { Judge 'chat-hides' $false 'the chat overlay stayed, so the next line proves nothing' }
Seen 'chat.html' 'chat-off-while-hidden'
Get-Process Discord -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 5. The app window and its opening, effects on; then closed to the tray, switched off, opened again.
$app = '127.0.0.1:4782'
$opening = "document.documentElement.classList.contains('intro') + '|' + Boolean(document.querySelector('.intro-cover'))"
Effects $true
Start-Process $exe; Start-Sleep 12; Seen $app 'app-on'
[void](Cdp $app "setTimeout(() => { location.href = location.pathname + '?intro=1'; }, 50), 1"); Start-Sleep -Milliseconds 900
$playing = [string](Cdp $app $opening); Shot 'intro-playing'
$over = Until 20 { [string](Cdp $app $opening) -eq 'false|false' }
Start-Sleep 1; Shot 'intro-over'
Judge 'intro' ($playing -eq 'true|true' -and $over) "playing (class|cover): $playing; over: $over"
foreach ($w in (Mine)) { if (-not $w.Tool -and -not $w.Top) { [M]::PostMessage($w.H, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null } }
Start-Sleep 3; Effects $false
Start-Process $exe; Start-Sleep 8; Seen $app 'app-off-while-hidden'

if ($unseen.Count) { $motionExit = 1; Say "FAILED: $($unseen -join ', ')" | Out-Null } else { Say 'PASS: everything Sentinel draws can be seen, whichever way the effects were switched' | Out-Null }
foreach ($s in $motionPages, $inboxServer) { if ($s) { Stop-Process -Id $s.Id -Force -ErrorAction SilentlyContinue } }
