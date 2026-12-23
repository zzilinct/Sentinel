# Which window or call keeps the first look waiting. Temporary.
param([string]$Mode)   # on: live scanning on; off: Sentinel without it; none: no Sentinel at all
$ErrorActionPreference = 'Continue'
$data = "$env:APPDATA\Sentinel"
if ($Mode -ne 'none') {
  $setup = (Get-ChildItem dist -Filter *.exe | Select-Object -First 1).FullName
  Start-Process $setup -ArgumentList '/S' -Wait
  New-Item -ItemType Directory -Force $data | Out-Null
  [IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":' + $(if ($Mode -eq 'on') { 'true' } else { 'false' }) + ',"autoScan":true,"openAtLogin":false}')
  if ($Mode -ne 'installed') { Start-Process "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe" -ArgumentList '--hidden' }
}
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
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Threading; using System.Diagnostics; using System.Collections.Concurrent; using System.Runtime.InteropServices;
public class Probe {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr r);
  public static ConcurrentQueue<string> Slow = new ConcurrentQueue<string>();
  public static ConcurrentDictionary<string, string> Busy = new ConcurrentDictionary<string, string>();
  public static void Run(string name, Action a) {
    var t = new Thread(() => { while (true) { var w = Stopwatch.StartNew(); var at = DateTime.UtcNow; string e = ""; try { a(); } catch (Exception x) { e = " " + x.GetType().Name; }
      if (w.ElapsedMilliseconds > 700) Slow.Enqueue(name + " began " + at.ToString("HH:mm:ss.fff") + " took " + w.ElapsedMilliseconds + " ms" + e); Thread.Sleep(60); } }) { IsBackground = true }; t.Start();
  }
  public static void Start(string dir, string log) {
    string old = Path.Combine(dir, "probe-old.txt"); File.WriteAllText(old, "x"); IntPtr r;
    Run("clock only", () => {});
    Run("read an old file", () => File.ReadAllText(old));
    Run("write a new file", () => { var f = Path.Combine(dir, Guid.NewGuid() + ".txt"); File.WriteAllText(f, "x"); File.Delete(f); });
    Run("list a folder", () => Directory.GetFiles(dir));
    Run("read Sentinel's log", () => { if (File.Exists(log)) using (var f = new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)) f.ReadByte(); });
    Run("read a system library", () => { using (var f = File.OpenRead(Environment.SystemDirectory + "\\oleacc.dll")) f.ReadByte(); });
    Run("registry", () => { using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")) k.GetValue("ProductName"); });
    Run("message the front window", () => SendMessageTimeout(GetForegroundWindow(), 0, IntPtr.Zero, IntPtr.Zero, 0, 30000, out r));
    Run("start a program", () => { using (var q = Process.Start(new ProcessStartInfo(Environment.SystemDirectory + "\\where.exe", "where.exe") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true })) q.WaitForExit(); Thread.Sleep(400); });
    Run("name lookup", () => { System.Net.Dns.GetHostAddresses("github.com"); Thread.Sleep(400); });
  }
}
'@
$logPath = Get-ChildItem $data -Recurse -Filter watch.log -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
$pd = "$env:TEMP\probe"; New-Item -ItemType Directory -Force $pd | Out-Null
[Probe]::Start($pd, "$logPath")
Start-Sleep 45
"PROBES from $([DateTime]::UtcNow.ToString('HH:mm:ss'))"
Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '"https://duckduckgo.com/?q=paypal+login+help&ia=web"'
Start-Sleep 12
$p = Get-Process msedge | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$h = $p.MainWindowHandle
[K]::SetForegroundWindow($h) | Out-Null
# A second, unrelated reader, loaded and waiting: it asks the same thing at the same moment.
$go = "$env:TEMP\go"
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
Start-Sleep 90
Get-ChildItem $data -Recurse -Filter *.log -ErrorAction SilentlyContinue | Select-String "feeds     refreshed" | ForEach-Object { "LISTS $($_.Line)" }
Receive-Job $other
& $log | ForEach-Object { "WATCH $_" }
"PROBES to $([DateTime]::UtcNow.ToString('HH:mm:ss'))"
Get-Process | Sort-Object { $_.CPU } -Descending | Select-Object -First 6 | ForEach-Object { "CPUTOTAL $($_.ProcessName) $([int]$_.CPU)" }
$io = Get-CimInstance Win32_Process | Sort-Object WriteTransferCount -Descending | Select-Object -First 8; $io | ForEach-Object { "WROTE $($_.Name) $([int]($_.WriteTransferCount/1MB)) MB in $($_.WriteOperationCount) writes" }
[Probe]::Slow.ToArray() | ForEach-Object { "SLOW $_" }
$st = Get-MpComputerStatus; "DEFENDER real time $($st.RealTimeProtectionEnabled), cloud $((Get-MpPreference).MAPSReporting), wait $((Get-MpPreference).CloudExtendedTimeout)"
$since = (Get-Date).AddMinutes(-2)
foreach ($l in 'Microsoft-Windows-Windows Defender/Operational', 'System', 'Application') { Get-WinEvent -FilterHashtable @{ LogName = $l; StartTime = $since } -ErrorAction SilentlyContinue | ForEach-Object { "EVENT $($_.TimeCreated.ToUniversalTime().ToString('HH:mm:ss.fff')) $($_.ProviderName) $($_.Id) $((($_.Message -split "`n")[0]).Trim())" } }
exit 0
