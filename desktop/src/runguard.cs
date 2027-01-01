// The run guard's eyes and hands (see runguard.js), compiled once per start inside the running-browsers helper
// (browsers.js), so noticing programs costs no process of its own. C# 5: the compiler every Windows has.
//
// How a start is noticed: NtGetNextProcess hands out the process after the one it is given, in the order they were
// made. The newest one is held, and every TICK ms Windows is asked "anything after this one?". That is one system
// call that walks nothing, whatever runs on the computer, unlike a process list (hundreds of entries each time) or a
// WMI query (Windows does the same walk on Sentinel's behalf). It needs no administrator and no driver.
//
// Says, one line each, on standard output:
//   guard:on|<1 when it can hold>    guard:off|<why>
//   guard:new|pid|start|held|place|old|signer|key|what|program    a program worth a look (texts are base64)
//   guard:released|pid|start|why    guard:ended|ref|found|ended|failed|left|age ms|ran ms   (ran -1: it had already finished)
using System; using System.Collections.Generic; using System.IO; using System.Runtime.InteropServices; using System.Text;
using System.Text.RegularExpressions; using System.Threading; using System.Security.Cryptography.X509Certificates;
namespace SBG {
public static class Guard {
  [DllImport("ntdll.dll")] static extern int NtGetNextProcess(IntPtr p, uint access, uint attributes, uint flags, out IntPtr next);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr p, int what, IntPtr buf, int len, out int got);
  [DllImport("ntdll.dll")] static extern int NtCreateProcessStateChange(out IntPtr state, uint access, IntPtr oa, IntPtr p, UIntPtr reserved);
  [DllImport("ntdll.dll")] static extern int NtChangeProcessState(IntPtr state, IntPtr p, int change, IntPtr ext, UIntPtr extLen, UIntPtr reserved);
  [DllImport("kernel32.dll", CharSet = CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr m, string name);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr p, int flags, StringBuilder s, ref int n);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p, out long made, out long gone, out long k, out long u);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr p, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetLongPathNameW(string s, StringBuilder o, int n);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetFileAttributesW(string s);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetDriveTypeW(string s);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateFileW(string s, uint access, uint share, IntPtr sa, uint how, uint flags, IntPtr t);
  [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandleEx(IntPtr h, int cls, [Out] long[] info, int size);
  [StructLayout(LayoutKind.Sequential)] struct TrustFile { public int cb; public IntPtr path, handle, subject; }
  [StructLayout(LayoutKind.Sequential)] struct Trust { public int cb; public IntPtr policy, sip; public int ui, revoke, choice; public IntPtr file; public int action; public IntPtr state, url; public int flags, context; public IntPtr settings; }
  [DllImport("wintrust.dll")] static extern int WinVerifyTrust(IntPtr w, ref Guid action, ref Trust data);

  const uint LOOK = 0x1000;                  // PROCESS_QUERY_LIMITED_INFORMATION
  const int TICK = 50, SWEEP_MS = 10000;
  const int NO_MORE = unchecked((int)0x8000001A);

  class P { public int pid; public long start; public string path, what; public P parent; public bool windows, signed, cleared; public IntPtr handle, state; public DateTime until; public long heldTicks, heldFrom; }

  static readonly object gate = new object();
  static readonly Dictionary<int, P> live = new Dictionary<int, P>();
  static readonly Dictionary<string, bool> known = new Dictionary<string, bool>();      // what|key -> checked today
  static HashSet<long> seen = new HashSet<long>();
  static string[] hot = new string[0], system = new string[0];
  static Dictionary<string, string> own = new Dictionary<string, string>();   // Sentinel's own program -> its key at the start
  static string windows = "", windowsTemp = "";
  static HashSet<string> drives;
  static int holdMs = 3000, run = 0;
  static bool canHold;
  static long begun;

  // Programs of Windows (or of a language someone installed) that run what they are given: that file is looked at.
  static readonly HashSet<string> Hosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "wscript.exe", "cscript.exe", "mshta.exe", "cmd.exe",
    "powershell.exe", "pwsh.exe", "msiexec.exe", "rundll32.exe", "regsvr32.exe", "java.exe", "javaw.exe", "conhost.exe" };
  const string KINDS = @"\.(?:js|jse|vbs|vbe|wsf|hta|bat|cmd|ps1|msi|scr|jar|dll|cpl|ocx)";
  static readonly Regex Given = new Regex("\"((?:[A-Za-z]:|\\\\\\\\)[^\"<>|]*?" + KINDS + ")\"|((?:[A-Za-z]:\\\\|\\\\\\\\)[^\\s\"<>|]+?" + KINDS + ")(?=[\\s\",]|$)|'((?:[A-Za-z]:|\\\\\\\\)[^'<>|]*?" + KINDS + ")'", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

  static void Say(string s) { Console.Out.WriteLine("guard:" + s); Console.Out.Flush(); }
  static string B(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s ?? "")); }
  static string U(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }
  static string Long(string s) { try { StringBuilder o = new StringBuilder(1024); int n = GetLongPathNameW(s, o, 1024); return n > 0 && n < 1024 ? o.ToString() : s; } catch { return s; } }
  static string[] Folders(string b) {
    List<string> l = new List<string>();
    foreach (string s in U(b).Split('\n')) if (s.Trim().Length > 2) l.Add(Long(s.Trim()).TrimEnd('\\') + "\\");
    return l.ToArray();
  }
  static Dictionary<string, string> Files(string b) {
    Dictionary<string, string> l = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    foreach (string s in U(b).Split('\n')) if (s.Trim().Length > 2) { string f = Long(s.Trim()), k = Key(f); if (k != "0") l[f] = k; }
    return l;
  }
  static bool Under(string path, string[] dirs) { foreach (string d in dirs) if (path.StartsWith(d, StringComparison.OrdinalIgnoreCase)) return true; return false; }

  // What the app asks for. Called on the helper's own loop.
  public static void Told(string line) {
    string[] a = line.Split(' ');
    try {
      if (a[0] == "start") {
        lock (gate) {
          hot = Folders(a[1]); own = Files(a[2]); holdMs = int.Parse(a[3]);
          windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows).TrimEnd('\\') + "\\"; windowsTemp = windows + "Temp\\";
          List<string> s = new List<string>(); s.Add(windows);
          foreach (string v in new string[] { "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432" }) { string d = Environment.GetEnvironmentVariable(v); if (!string.IsNullOrEmpty(d)) s.Add(d.TrimEnd('\\') + "\\"); }
          system = s.ToArray();
          if (drives == null) { drives = new HashSet<string>(StringComparer.OrdinalIgnoreCase); foreach (string d in Environment.GetLogicalDrives()) drives.Add(d); }
          // Only this way of holding a program lets go by itself if Sentinel or this helper ends: Windows 11 and later.
          canHold = holdMs > 0 && GetProcAddress(GetModuleHandleW("ntdll.dll"), "NtChangeProcessState") != IntPtr.Zero;
          int mine = ++run;
          Thread t = new Thread(() => Loop(mine)); t.IsBackground = true; t.Priority = ThreadPriority.Highest; t.Start();
        }
      }
      else if (a[0] == "stop") Stop("off");
      else if (a[0] == "known") { lock (gate) foreach (string s in U(a[1]).Split('\n')) { int i = s.IndexOf(' '); if (i > 0) known[s.Substring(i + 1)] = s.Substring(0, i) == "1"; } }
      else if (a[0] == "release") { P p = Find(a[1], a[2]); if (p != null) { p.cleared = a.Length > 3 && a[3] == "clear"; Release(p, "answered"); } }
      else if (a[0] == "hold") { P p = Find(a[1], a[2]); lock (gate) if (p != null && p.state != IntPtr.Zero) p.until = DateTime.UtcNow.AddSeconds(Math.Min(60, int.Parse(a[3]))); }
      else if (a[0] == "end") End(a[1], int.Parse(a[2]), long.Parse(a[3]), U(a[4]));
    } catch (Exception e) { if (a[0] == "end" && a.Length > 1) Say("ended|" + a[1] + "|0|||" + "||0"); else Say("off|" + e.GetType().Name); }
  }

  static P Find(string pid, string start) { P p; lock (gate) return live.TryGetValue(int.Parse(pid), out p) && p.start == long.Parse(start) ? p : null; }

  static void Stop(string why) {
    lock (gate) { run++; foreach (P p in new List<P>(live.Values)) Release(p, "stopped"); live.Clear(); known.Clear(); seen.Clear(); }
    Say("off|" + why);
  }

  static void Loop(int mine) {
    IntPtr last = IntPtr.Zero;
    int bad = 0; DateTime sweep = DateTime.UtcNow.AddMilliseconds(SWEEP_MS);
    try {
      begun = DateTime.UtcNow.ToFileTimeUtc();
      // Everything already running: learned, and what is worth a look is said as "old" (never held).
      last = Walk(true);
      Say("on|" + (canHold ? 1 : 0));
      while (run == mine) {
        try {
          IntPtr next; int r;
          while ((r = NtGetNextProcess(last, LOOK, 0, 0, out next)) == 0) { if (last != IntPtr.Zero) CloseHandle(last); last = next; Met(next, false); }
          bool lost = r != NO_MORE;
          // A process too new to be opened is passed over when another follows it: a full look now and then finds it.
          if (lost || DateTime.UtcNow >= sweep) { sweep = DateTime.UtcNow.AddMilliseconds(SWEEP_MS); IntPtr l = Walk(false); if (last != IntPtr.Zero) CloseHandle(last); last = l; }
          Expire();
          bad = 0;
        } catch { if (++bad > 20) throw; }
        Thread.Sleep(TICK);
      }
    } catch (Exception e) { if (run == mine) Stop(e.GetType().Name); }
    finally { if (last != IntPtr.Zero) CloseHandle(last); }
  }

  static IntPtr Walk(bool old) {
    IntPtr at = IntPtr.Zero, next; HashSet<long> now = new HashSet<long>(); HashSet<int> pids = new HashSet<int>();
    while (NtGetNextProcess(at, LOOK, 0, 0, out next) == 0) {
      if (at != IntPtr.Zero) CloseHandle(at);
      at = next;
      int pid, parent; long start; if (!Ids(next, out pid, out parent, out start)) continue;
      pids.Add(pid); now.Add(start ^ pid);
      if (!seen.Contains(start ^ pid)) Met(next, old || start < begun);
    }
    lock (gate) { seen = now; foreach (int pid in new List<int>(live.Keys)) if (!pids.Contains(pid)) { Free(live[pid]); live.Remove(pid); } }
    return at;
  }

  static bool Ids(IntPtr h, out int pid, out int parent, out long start) {
    pid = parent = 0; start = 0; long a, b, c;
    IntPtr buf = Marshal.AllocHGlobal(IntPtr.Size * 6);
    try {
      int got; if (NtQueryInformationProcess(h, 0, buf, IntPtr.Size * 6, out got) != 0) return false;
      pid = (int)Marshal.ReadIntPtr(buf, IntPtr.Size * 4).ToInt64(); parent = (int)Marshal.ReadIntPtr(buf, IntPtr.Size * 5).ToInt64();
      return GetProcessTimes(h, out start, out a, out b, out c);
    } finally { Marshal.FreeHGlobal(buf); }
  }

  static string CommandLine(IntPtr h) {
    IntPtr buf = Marshal.AllocHGlobal(70000);
    try {
      for (int i = 0; i < 3; i++) {
        int got; if (NtQueryInformationProcess(h, 60, buf, 70000, out got) == 0) { int n = (ushort)Marshal.ReadInt16(buf) / 2; IntPtr s = Marshal.ReadIntPtr(buf, IntPtr.Size); return s == IntPtr.Zero ? "" : Marshal.PtrToStringUni(s, n); }
        Thread.Sleep(3);
      }
      return "";
    } finally { Marshal.FreeHGlobal(buf); }
  }

  static void Met(IntPtr h, bool old) {
    int pid, ppid; long start;
    if (!Ids(h, out pid, out ppid, out start) || pid <= 4) return;
    lock (gate) { if (!seen.Add(start ^ pid)) return; P gone; if (live.TryGetValue(pid, out gone)) { Free(gone); live.Remove(pid); } }
    StringBuilder sb = new StringBuilder(2048); int n = 2048;
    if (!QueryFullProcessImageNameW(h, 0, sb, ref n)) return;
    string path = Long(sb.ToString());
    string mine; if (own.TryGetValue(path, out mine) && mine == Key(path)) return;
    P p = new P(); p.pid = pid; p.start = start; p.path = path;
    lock (gate) { P up; if (live.TryGetValue(ppid, out up) && up.start <= start) p.parent = up; }
    bool sys = Under(path, system) && !path.StartsWith(windowsTemp, StringComparison.OrdinalIgnoreCase);
    string what = path;
    if (sys) {
      p.windows = true;
      what = null;
      if (Hosts.Contains(Path.GetFileName(path))) {
        foreach (Match m in Given.Matches(CommandLine(h))) {
          string f = Long(m.Groups[1].Value + m.Groups[2].Value + m.Groups[3].Value);   // one of the three
          if (!Under(f, system) && File.Exists(f) && Hot(f)) { what = f; break; }
        }
      }
      // Windows' and installed programs are not followed, unless something worth a look started them.
      if (what == null) { if (p.parent != null) lock (gate) live[pid] = p; return; }
    }
    p.what = what;
    lock (gate) live[pid] = p;
    string key = Key(what);
    bool today; bool was; lock (gate) was = known.TryGetValue(what + "|" + key, out today);
    if (was && today) return;
    bool place = Hot(what);
    // A publisher Windows can vouch for: read before anything is held, because the games and their anti-cheat are
    // signed and must never be. Reading a large signed program takes a while, so that happens beside this loop.
    if (HasSignature(what)) { bool o = old; ThreadPool.QueueUserWorkItem(delegate { try { string by = Signer(what); p.signed = by != null; Tell(p, what, key, place, was, o, by); } catch { } }); }
    else Tell(p, what, key, place, was, old, null);
  }

  static void Tell(P p, string what, string key, bool place, bool was, bool old, string by) {
    bool held = false;
    // Held only where downloads, sticks and archives are run from, only the first time, only unsigned, and only once
    // for a program and all it starts: an installer that has been checked is not stopped again at each step. That goes
    // for programs that were themselves held and cleared, not for a launcher or a shell that was running all along.
    if (canHold && place && !was && !old && by == null) {
      bool before = false; for (P u = p.parent; u != null; u = u.parent) if (u.cleared && u.heldFrom != 0) before = true;
      if (!before) held = Hold(p);
    }
    Say("new|" + p.pid + "|" + p.start + "|" + (held ? 1 : 0) + "|" + (place ? "hot" : "near") + "|" + (old ? 1 : 0) + "|" + B(by) + "|" + key + "|" + B(what) + "|" + B(p.path));
  }

  // Where things people did not install are run from: the arrival folders and Temp, a stick, a disc, an opened disk
  // image or any drive that appeared since the start, the network, and anything still marked as from the internet.
  static bool Hot(string f) {
    if (f.StartsWith("\\\\") || Under(f, hot) || f.StartsWith(windowsTemp, StringComparison.OrdinalIgnoreCase)) return true;
    string root = f.Substring(0, 3); uint t = GetDriveTypeW(root);
    if (t == 2 || t == 4 || t == 5 || !drives.Contains(root)) return true;
    return GetFileAttributesW(f + ":Zone.Identifier") != 0xFFFFFFFF;
  }

  // The file's size and dates, the change date Windows keeps itself among them. Not its contents: this is read at each start.
  static string Key(string f) {
    IntPtr h = CreateFileW(f, 0x80, 7, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) return "0";
    try { long[] b = new long[5], s = new long[3]; GetFileInformationByHandleEx(h, 0, b, 40); GetFileInformationByHandleEx(h, 1, s, 24); return s[1] + "." + b[0] + "." + b[2] + "." + b[3]; } finally { CloseHandle(h); }
  }

  // Does the file carry a signature at all? A few bytes of its header say so.
  static bool HasSignature(string f) {
    string x = Path.GetExtension(f).ToLowerInvariant();
    if (x == ".msi") return true;
    try {
      using (FileStream s = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1024)) {
        byte[] b = new byte[1024]; int n = s.Read(b, 0, 1024); if (n < 256 || b[0] != 'M' || b[1] != 'Z') return false;
        int pe = BitConverter.ToInt32(b, 60); if (pe < 64) return false;
        if (pe > 700) { s.Position = pe; byte[] c = new byte[320]; if (s.Read(c, 0, 320) < 200) return false; b = c; pe = 0; }
        int at = pe + 24 + (BitConverter.ToUInt16(b, pe + 24) == 0x20B ? 112 : 96) + 32;
        return BitConverter.ToInt32(b, at + 4) > 0;
      }
    } catch { return false; }
  }

  static string Signer(string f) {
    TrustFile tf = new TrustFile(); tf.cb = Marshal.SizeOf(typeof(TrustFile)); tf.path = Marshal.StringToHGlobalUni(f);
    IntPtr pf = Marshal.AllocHGlobal(tf.cb);
    try {
      Marshal.StructureToPtr(tf, pf, false);
      Trust t = new Trust(); t.cb = Marshal.SizeOf(typeof(Trust)); t.ui = 2; t.choice = 1; t.file = pf; t.flags = 0x1010;   // nothing shown, nothing fetched
      Guid g = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
      if (WinVerifyTrust(new IntPtr(-1), ref g, ref t) != 0) return null;
      string n = new X509Certificate2(X509Certificate.CreateFromSignedFile(f)).GetNameInfo(X509NameType.SimpleName, false);
      return string.IsNullOrEmpty(n) ? "a verified publisher" : n;
    } catch { return null; } finally { Marshal.FreeHGlobal(pf); Marshal.FreeHGlobal(tf.path); }
  }

  static bool Hold(P p) {
    IntPtr h = OpenProcess(LOOK | 0x800 | 0x200, false, p.pid), s = IntPtr.Zero;
    if (h == IntPtr.Zero) return false;
    long a, b, c, d;
    try {
      if (GetProcessTimes(h, out a, out b, out c, out d) && a == p.start && NtCreateProcessStateChange(out s, 1, IntPtr.Zero, h, UIntPtr.Zero) == 0
        && NtChangeProcessState(s, h, 0, IntPtr.Zero, UIntPtr.Zero, UIntPtr.Zero) == 0) {
        lock (gate) { p.handle = h; p.state = s; p.heldFrom = DateTime.UtcNow.ToFileTimeUtc(); p.until = DateTime.UtcNow.AddMilliseconds(holdMs); }
        return true;
      }
    } catch { canHold = false; }
    if (s != IntPtr.Zero) CloseHandle(s);
    CloseHandle(h);
    return false;
  }

  static bool Free(P p) {
    if (p.state == IntPtr.Zero) return false;
    NtChangeProcessState(p.state, p.handle, 1, IntPtr.Zero, UIntPtr.Zero, UIntPtr.Zero);
    CloseHandle(p.state); CloseHandle(p.handle); p.state = p.handle = IntPtr.Zero;
    p.heldTicks = DateTime.UtcNow.ToFileTimeUtc() - p.heldFrom;
    return true;
  }
  static void Release(P p, string why) { bool did; lock (gate) did = Free(p); if (did) Say("released|" + p.pid + "|" + p.start + "|" + why); }
  static void Expire() {
    List<P> due = null; DateTime now = DateTime.UtcNow;
    lock (gate) foreach (P p in live.Values) if (p.state != IntPtr.Zero && now >= p.until) { if (due == null) due = new List<P>(); due.Add(p); }
    if (due != null) foreach (P p in due) Release(p, "limit");
  }

  // End a program and what it started. By pid and start time, or (pid 0) every program running from that file.
  // Of what it started: programs that are not signed, and the hosts that run scripts. A browser it opened, or any other
  // program of Windows or of a known publisher, is left running and said so.
  static void End(string id, int pid, long start, string file) {
    List<string> ended = new List<string>(), failed = new List<string>(), left = new List<string>();
    List<P> refused = new List<P>(); HashSet<P> roots = new HashSet<P>(), done = new HashSet<P>(); long now = DateTime.UtcNow.ToFileTimeUtc(), age = 0, ran = -10000;
    if (file.Length > 0) file = Long(file);
    int quiet = 0;
    for (int turn = 0; turn < 40 && quiet < 3; turn++) {
      List<P> todo = new List<P>();
      lock (gate) {
        // Through what started it as well: a program that has already finished can have left others running.
        foreach (P p in live.Values) for (P u = p; u != null; u = u.parent) if ((u.pid == pid && u.start == start) || (file.Length > 0 && u.what != null && string.Equals(u.what, file, StringComparison.OrdinalIgnoreCase))) roots.Add(u);
        foreach (P p in live.Values) { if (done.Contains(p)) continue; for (P u = p; u != null; u = u.parent) if (roots.Contains(u)) { todo.Add(p); break; } }
      }
      if (roots.Count == 0) break;
      todo.Sort((x, y) => x.start.CompareTo(y.start));
      foreach (P p in todo) {
        done.Add(p);
        string say = p.pid + "," + B(Path.GetFileName(p.path));
        bool root = roots.Contains(p);
        if (!root && (p.signed || (p.windows && !Hosts.Contains(Path.GetFileName(p.path))))) { left.Add(say); continue; }
        if (p.windows && !Hosts.Contains(Path.GetFileName(p.path))) { left.Add(say); continue; }
        IntPtr h = OpenProcess(LOOK | 1 | 0x100000, false, p.pid);
        long a = 0, b, c, d;
        if (h == IntPtr.Zero) { refused.Add(p); continue; }
        if (GetProcessTimes(h, out a, out b, out c, out d) && a == p.start && WaitForSingleObject(h, 0) != 0) {
          bool ok = TerminateProcess(h, 1);
          long at = DateTime.UtcNow.ToFileTimeUtc();
          bool held; lock (gate) { held = p.state != IntPtr.Zero; Free(p); }
          if (!ok) { CloseHandle(h); refused.Add(p); continue; }
          ok = WaitForSingleObject(h, 3000) == 0;
          if (root) { age = Math.Max(age, at - p.start); ran = Math.Max(ran, at - p.start - p.heldTicks); }
          (ok ? ended : failed).Add(say);
        }
        CloseHandle(h);
      }
      quiet = todo.Count == 0 ? quiet + 1 : 0;
      Thread.Sleep(TICK);   // the loop beside this one meets anything started meanwhile
    }
    // A program that is already ending refuses too. Looked at only now, so that waiting for one never gives the others time;
    // one that ended by itself was not stopped by us, and is not said to be.
    for (int i = 0; i < 20 && refused.RemoveAll(Gone) >= 0 && refused.Count > 0; i++) Thread.Sleep(50);
    foreach (P p in refused) failed.Add(p.pid + "," + B(Path.GetFileName(p.path)));
    Say("ended|" + id + "|" + roots.Count + "|" + string.Join(";", ended.ToArray()) + "|" + string.Join(";", failed.ToArray()) + "|" + string.Join(";", left.ToArray()) + "|" + age / 10000 + "|" + ran / 10000);
  }
  static bool Gone(P p) { IntPtr h = OpenProcess(LOOK, false, p.pid); if (h == IntPtr.Zero) return true; try { long a, b, c, d; return !GetProcessTimes(h, out a, out b, out c, out d) || a != p.start || b != 0; } finally { CloseHandle(h); } }
}
}
