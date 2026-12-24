# What becomes of Sentinel's windows when Windows' animation effects are switched while it runs. Run by
# scripts/live-e2e.ps1 -Mode motion, on a GitHub-hosted desktop only (never a person's computer). Two passes: Sentinel
# as it starts, then Sentinel with Chromium's own window animations off (--wm-window-animations-disabled).
# "island px" counts pixels of the overlay's own fill (#0c0d10) on the screen; "frame gap" is the time between the
# overlay page's animation frames after a wheel notch (about 16 ms when drawn, 1000 ms when its surface is never drawn).
# Uses $Out, $exe, Say, Shot and [K] of live-e2e.ps1. Sets $motionExit: 1 when a pass has an overlay nobody can see.
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms -TypeDefinition @"
using System; using System.Collections.Generic; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; using System.Text;
public static class M {
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool SpiGet(uint what, uint p, out int on, uint how);
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool SpiSet(uint what, uint p, IntPtr on, uint how);
  public static string Effects() { int on; return SpiGet(0x1042, 0, out on, 0) ? (on != 0 ? "on" : "off") : "unknown"; }
  public static void SetEffects(bool on) { SpiSet(0x1043, 0, (IntPtr)(on ? 1 : 0), 3); }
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
  public static int Fill() {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds; int n = 0;
    using (var bmp = new Bitmap(b.Width, b.Height, PixelFormat.Format32bppRgb)) using (var g = Graphics.FromImage(bmp)) {
      g.CopyFromScreen(0, 0, 0, 0, bmp.Size);
      var d = bmp.LockBits(b, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb); var a = new byte[d.Stride * b.Height];
      Marshal.Copy(d.Scan0, a, 0, a.Length); bmp.UnlockBits(d);
      for (int i = 0; i < a.Length; i += 4) if (a[i] == 16 && a[i + 1] == 13 && a[i + 2] == 12) n++;
    }
    return n;
  }
}
"@ -ErrorAction Stop
$motionExit = 0
$motionFlagged = 'paypal-account-help.example'   # reserved name, on this desktop only: an address Sentinel flags
Add-Content "$env:SystemRoot\System32\drivers\etc\hosts" "`r`n127.0.0.1 $motionFlagged"

function Mine { ,[M]::Windows([int[]]@(Get-Process Sentinel -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })) }
function Edge { (Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle }
function Effects($on) { [M]::SetEffects($on); Start-Sleep 2 }
function Away { $script:edge = Edge; [K]::ShowWindow($script:edge, 6) | Out-Null; Start-Sleep 4 }
function Back { [K]::ShowWindow($script:edge, 3) | Out-Null; [K]::SetForegroundWindow($script:edge) | Out-Null; [K]::Tap(0x11); [K]::SetCursorPos(500, 420) | Out-Null; Start-Sleep 9 }
function OpenPage($url) {
  Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '--hide-crash-restore-bubble', $url
  Start-Sleep 12
  $script:edge = Edge
  Back
}
# One moment: a picture, what of the overlay can be seen, and how often its page is given a frame. $see: it should show.
function Look($name, $see = $true) {
  $px = [M]::Fill(); Shot "$pass-$name"
  $wins = (Mine | ForEach-Object { "$_" }) -join '; '
  $gap = ''
  if ($see) {
    $from = @(Get-Content "$Out\frames.txt" -ErrorAction SilentlyContinue).Count
    [K]::Wheel(1); Start-Sleep 5; [K]::Tap(0x24); Start-Sleep 3
    $f = @(Get-Content "$Out\frames.txt" | Select-Object -Skip $from | Where-Object { $_ -match '^F ' } | ForEach-Object { [double]($_ -split ' ')[1] })
    $gaps = @(for ($i = 1; $i -lt $f.Count; $i++) { $f[$i] - $f[$i - 1] }) | Sort-Object
    $gap = if ($gaps.Count) { "frame gap $([math]::Round($gaps[[int][math]::Floor($gaps.Count / 2)])) ms (median of $($gaps.Count))" } else { 'no frames' }
    if ($px -lt 50) { $script:unseen += $name }
  }
  Say "${pass}, ${name}: effects $([M]::Effects()); island px $px; $gap; windows: $wins" | Out-Null
}
function MotionPass($label, $switches) {
  $script:pass = $label; $script:unseen = @()
  Get-Process msedge, Sentinel -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 3
  Effects $true
  Start-Process $exe -ArgumentList (@('--hidden') + $switches)
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep 2; try { if ((Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) { break } } catch {} }
  Start-Sleep 15
  $inbox = 'http://127.0.0.1:47900/mail/'
  OpenPage $inbox
  Look '1-on'
  Effects $false; Look '2-off-while-shown'
  Effects $true
  Away; Look '3-hidden' $false
  Effects $false; Back; Look '4-off-while-hidden'
  Away; Back; Look '5-still-off-shown-again'
  OpenPage "http://${motionFlagged}:47900/"; Look '6-still-off-flagged-page' $false
  foreach ($w in (Mine)) { if ($w.Top) { [M]::PostMessage($w.H, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null } }
  OpenPage $inbox
  Away; Effects $true; Back; Look '7-on-while-hidden'
  Effects $false; Away; Effects $true; Back; Look '8-hidden-off-shown-on'
  # The app window: shown, closed to the tray with effects on, opened again with them off.
  Away
  Start-Process $exe; Start-Sleep 12; Look '9-app-on' $false
  foreach ($w in (Mine)) { if (-not $w.Tool -and -not $w.Top) { [M]::PostMessage($w.H, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null } }
  Start-Sleep 3; Effects $false
  Start-Process $exe; Start-Sleep 8; Look '10-app-off' $false
  Say $(if ($script:unseen.Count) { $script:motionExit = 1; "FAIL ${label}: the overlay cannot be seen at: $($script:unseen -join ', ')" } else { "PASS ${label}: the overlay can be seen every time" }) | Out-Null
}
MotionPass 'plain' @()
MotionPass 'switch' @('--wm-window-animations-disabled')
Copy-Item "$data\logs\*.log" $Out -ErrorAction SilentlyContinue
