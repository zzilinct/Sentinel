# TEMPORARY. Does the threat list import stop other programs from opening files?
param([string]$Variant)
$ErrorActionPreference = 'Continue'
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
$pd = "$env:TEMP\probe"; New-Item -ItemType Directory -Force $pd, "$env:TEMP\sdb" | Out-Null
[Probe]::Start($pd, '')
Start-Sleep 8
$env:DIAG_VARIANT = $Variant; $env:DB_PATH = "$env:TEMP\sdb\sentinel.db"
"PROBES import starts $([DateTime]::UtcNow.ToString('HH:mm:ss')) $Variant"
node scripts/diag/import.js; $code = $LASTEXITCODE
"PROBES import ended $([DateTime]::UtcNow.ToString('HH:mm:ss'))"
Start-Sleep 25
[Probe]::Slow.ToArray() | ForEach-Object { "SLOW $_" }
exit $code
