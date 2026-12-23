# Which window or call keeps the first look waiting. Temporary.
param([string]$Mode)   # on: live scanning on; off: Sentinel without it; none: no Sentinel at all
$data = "$env:APPDATA\Sentinel"
if ($Mode -ne 'none') {
  $setup = (Get-ChildItem dist -Filter *.exe | Select-Object -First 1).FullName
  Start-Process $setup -ArgumentList '/S' -Wait
  New-Item -ItemType Directory -Force $data | Out-Null
  [IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":' + $(if ($Mode -eq 'on') { 'true' } else { 'false' }) + ',"autoScan":true,"openAtLogin":false}')
  Start-Process "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe" -ArgumentList '--hidden'
}
Start-Sleep 60
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices;
public class K {
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr r);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  public static List<string> Ask(HashSet<int> pids) {
    var all = new List<IntPtr>(); var o = new List<string>();
    EnumWindows((h, l) => { int p; GetWindowThreadProcessId(h, out p); if (pids.Contains(p)) { all.Add(h); EnumChildWindows(h, (c, x) => { all.Add(c); return true; }, IntPtr.Zero); } return true; }, IntPtr.Zero);
    foreach (var h in all) {
      int p; int t = GetWindowThreadProcessId(h, out p); var s = new StringBuilder(80); GetClassName(h, s, 80); IntPtr r;
      var w = Stopwatch.StartNew(); bool ok = SendMessageTimeout(h, 0, IntPtr.Zero, IntPtr.Zero, 0, 1500, out r) != IntPtr.Zero; long a = w.ElapsedMilliseconds;
      if (a > 30 || IsWindowVisible(h)) o.Add(s + " pid " + p + " thread " + t + " answered " + ok + " in " + a);
    }
    return o;
  }
}
'@
Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '"https://duckduckgo.com/?q=paypal+login+help&ia=web"'
Start-Sleep 12
$p = Get-Process msedge | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$h = $p.MainWindowHandle
[K]::SetForegroundWindow($h) | Out-Null
[K]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [K]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
$t0 = [Diagnostics.Stopwatch]::StartNew()
"TAP $([DateTime]::UtcNow.ToString('HH:mm:ss.fff'))"
# A second, unrelated reader asks the same thing at the same moment.
$other = Start-Job -ArgumentList ([long]$h) { param($h)
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $A = [System.Windows.Automation.AutomationElement]
  $t = [Diagnostics.Stopwatch]::StartNew(); $r = $A::FromHandle([IntPtr]$h); $a = $t.ElapsedMilliseconds
  [void]$r.FindFirst('Descendants', (New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, 'OmniboxViewViews')))
  "OTHER $([DateTime]::UtcNow.ToString('HH:mm:ss.fff')) window $a ms, found after $($t.ElapsedMilliseconds) ms" }
$log = { Get-ChildItem $data -Recurse -Filter watch.log -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { Get-Content $_.FullName -TotalCount 12 } }
for ($i = 0; $i -lt 8; $i++) {
  Start-Sleep -Milliseconds 700
  $ids = New-Object 'Collections.Generic.HashSet[int]'; Get-Process msedge, Sentinel -ErrorAction SilentlyContinue | ForEach-Object { [void]$ids.Add($_.Id) }
  "ASK at $($t0.ElapsedMilliseconds) ms, first look done: $([bool]((& $log) -match 'first look'))"
  [K]::Ask($ids) | ForEach-Object { "  WIN $_" }
  $w = (Get-Process -Id $p.Id).Threads | Where-Object { $_.ThreadState -eq 'Wait' } | Group-Object WaitReason | ForEach-Object { "$($_.Name) $($_.Count)" }
  "  THREADS $($w -join ', ')"
}
Get-Process msedge | ForEach-Object { "PROC $($_.Id) $((Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)").CommandLine -replace '.*?(--type=[a-z-]+).*', '$1' -replace '^(?!--type).*', 'browser')" }
Start-Sleep 14
Receive-Job $other
& $log | ForEach-Object { "WATCH $_" }
