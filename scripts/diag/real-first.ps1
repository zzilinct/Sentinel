# Which window or call keeps the first look waiting. Temporary.
param([string]$Mode)   # on: live scanning on; off: Sentinel without it; none: no Sentinel at all
$ErrorActionPreference = 'Continue'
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
$dbg = 'C:\Program Files (x86)\Windows Kits\10\Debuggers\x64\cdb.exe'
"CDB $(Test-Path $dbg)"
Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '"https://duckduckgo.com/?q=paypal+login+help&ia=web"'
Start-Sleep 12
$p = Get-Process msedge | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$h = $p.MainWindowHandle
[K]::SetForegroundWindow($h) | Out-Null
# A second, unrelated reader, loaded and waiting: it asks the same thing at the same moment.
$go = "$env:TEMP\go"; $dir = "$env:TEMP\dumps"; New-Item -ItemType Directory -Force $dir | Out-Null
$other = Start-Job -ArgumentList ([long]$h), $go { param($h, $go)
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $AE = [System.Windows.Automation.AutomationElement]
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, 'OmniboxViewViews')
  "OTHER ready"; while (-not (Test-Path $go)) { Start-Sleep -Milliseconds 20 }
  $t = [Diagnostics.Stopwatch]::StartNew(); $r = $AE::FromHandle([IntPtr]$h); $w = $t.ElapsedMilliseconds
  $found = $r.FindFirst('Descendants', $cond)
  "OTHER window $w ms, address bar $($null -ne $found) after $($t.ElapsedMilliseconds) ms" }
for ($i = 0; $i -lt 60 -and -not $other.HasMoreData; $i++) { Start-Sleep -Milliseconds 250 }
$readers = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue).ProcessName -eq 'Sentinel' } | ForEach-Object { $_.ProcessId })
$ids = New-Object 'Collections.Generic.HashSet[int]'; Get-Process msedge, Sentinel -ErrorAction SilentlyContinue | ForEach-Object { [void]$ids.Add($_.Id) }
$log = { Get-ChildItem $data -Recurse -Filter watch.log -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { Get-Content $_.FullName -TotalCount 12 } }
New-Item $go -ItemType File | Out-Null
[K]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [K]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
$t0 = [Diagnostics.Stopwatch]::StartNew()
"TAP $([DateTime]::UtcNow.ToString('HH:mm:ss.fff')), readers $($readers -join ' ')"
$dumped = $false
while ($t0.ElapsedMilliseconds -lt 20000) {
  $done = [bool]((& $log) -match 'first look')
  "ASK at $($t0.ElapsedMilliseconds) ms, first look done: $done, other reader: $($other.State)"
  [K]::Ask($ids) | ForEach-Object { "  WIN $_" }
  if (($done -or $Mode -ne 'on') -and $other.State -ne 'Running') { break }
  if (-not $dumped -and $t0.ElapsedMilliseconds -gt 1800 -and (Test-Path $dbg)) {
    $dumped = $true
    foreach ($id in @($p.Id) + $readers + @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' AND ParentProcessId=$PID" | ForEach-Object { $_.ProcessId })) {
      & $dbg -pv -p $id -c ".dump /mA $dir\$id.dmp; qd" | Out-Null; "DUMPED $id at $($t0.ElapsedMilliseconds) ms" }
  }
  Start-Sleep -Milliseconds 300
}
Start-Sleep 5
Receive-Job $other
& $log | ForEach-Object { "WATCH $_" }
Get-ChildItem $dir -Filter *.dmp | ForEach-Object {
  "STACKS $($_.BaseName) $(if ($_.BaseName -eq $p.Id) { 'Edge' } elseif ($readers -contains [int]$_.BaseName) { 'Sentinel reader' } else { 'other reader' })"
  & $dbg -z $_.FullName -y 'srv*C:\sym*https://msdl.microsoft.com/download/symbols' -c '~*kc 30; q' | Where-Object { $_ -match '^\s*\.?\s*\d+\s+Id:|!|^[0-9a-f]+ ' } | ForEach-Object { "  STACK $_" }
}
exit 0
