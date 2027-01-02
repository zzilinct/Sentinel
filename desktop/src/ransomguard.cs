// "Stop file damage" (ransomguard.js), the part that has to be quick: it hears every change in the person's own
// folders, sees whether a file stopped being what it was, finds the program doing it and pauses it, in one process and
// without asking anyone. Compiled by the running-browsers helper (browsers.js) when the guard is switched on, so it
// costs no process of its own. C# 5: the compiler every Windows has.
//
// Why ordinary heavy work does not set it off. It does not count changes, it counts damage. A file that existed before
// is looked at after it was rewritten or renamed: its first 512 bytes only. A photo saved again is still a photo, an
// archive is still an archive, a renamed document still opens. Damage is a file of a known kind whose beginning is now
// none of the known kinds, is not text, and is as mixed as random numbers. An export, a sync, a checkout or an unzip
// makes none of that however many thousands of files it touches; scrambling a file to hold it to ransom always does.
//
// Which program: Windows does not tell an ordinary program who wrote a file. Two honest signs are put together: which
// programs have the file open at that moment (NtQueryInformationFile, class 47, what Restart Manager
// itself asks), and whose count of writes went up each time another file was damaged (GetProcessIoCounters). Neither
// needs administrator rights.
//
// What is read is thrown away at once. No file name is ever said: only counts, and the program's own path.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace SB {
public static class Ransom {
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GetProcessIoCounters(IntPtr h, out IO c);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long made, out long ended, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr h, int flags, StringBuilder s, ref int n);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetFileAttributesW(string p);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFileW(string p, uint access, uint share, IntPtr sec, uint how, uint flags, IntPtr t);
  [DllImport("kernel32.dll")] static extern bool ReadFile(IntPtr h, byte[] b, int n, out int got, IntPtr o);
  [DllImport("kernel32.dll")] static extern bool GetFileTime(IntPtr h, out long made, out long read, out long written);
  [DllImport("psapi.dll")] static extern bool EnumProcesses(int[] pids, int size, out int needed);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationFile(IntPtr f, IntPtr[] io, IntPtr buf, int len, int cls);
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr h);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr h);
  static readonly IntPtr None = new IntPtr(-1);

  // How much damage is enough. A decoy nobody has a reason to touch counts for four files.
  const int Need = 6, Decoy = 4;
  const long WindowMs = 10 * 60 * 1000;    // damage further apart than this is not one event
  const long AgainMs = 100;                // a file still being written, or changed again: looked at once more after this
  const long SoonMs = 5;                   // a document just given a strange name, and written to: that is one act, so no such wait
  const long PairMs = 10 * 1000;           // a new unreadable file and a vanished document this close together belong together
  // Damage told of this soon after a pause was done before it. Measured in 407 catches: 2 ms late at most. It was 400, and
  // whenever the wrong program was paused the right one had all that time: 254 to 342 files, five times.
  const long LateMs = 100;
  const long YoungFile = 2L * 60 * 10000000;   // the same two minutes as `made`, by the file's own date

  // The kinds of file people keep and that begin in a way that can be recognised.
  static readonly HashSet<string> Personal = new HashSet<string>(("jpg jpeg png gif bmp tif tiff webp heic heif psd dng cr2 cr3 nef arw pdf doc docx docm xls xlsx xlsm ppt pptx pptm " +
    "odt ods odp rtf txt csv md mp4 m4v mov avi mkv wmv zip rar 7z").Split(' '));
  // Programs in the Windows folder are never paused (a paused Explorer is a frozen desktop), except the ones that run
  // whatever they are given.
  static readonly HashSet<string> Hosts = new HashSet<string>(("powershell pwsh cmd wscript cscript mshta rundll32 regsvr32 msbuild installutil python pythonw py node java javaw").Split(' '));
  // They carry changes made on another computer: pausing one would not stop the damage, and would not say where it is.
  static readonly HashSet<string> Sync = new HashSet<string>(("onedrive onedrive.sync.service dropbox googledrivefs icloudservices iclouddrive icloudphotos megasync box nextcloud syncthing").Split(' '));

  class Ev { public char kind; public string path, old; public long at, tick; }
  class Job { public string path, key; public int tries, r; public long at; public bool who, young; public int[] by; }   // key null: for Pair
  class Again { public string path, key; public long at, seen; public int tries; }
  class Nest { public List<string> young = new List<string>(), gone = new List<string>(); public long at; }
  class Prog { public int pid; public IntPtr h; public string path, name; public ulong first, last, quiet; public long made, quietGap; public int hits, credit; public bool sync, canPause, host; }
  class Held { public int pid; public string path; public long made, at; public int hits; }

  static readonly Queue<Ev> q = new Queue<Ev>();
  static readonly Queue<Again> again = new Queue<Again>(), soon = new Queue<Again>();   // the second for looks after SoonMs
  // Opening a file that was saved a moment ago can take half a second: something in Windows holds the open until it is
  // done with the file (measured: 507 ms). The one who hears and decides never waits for that: others open the files.
  const int MaxLookers = 16;
  static readonly Queue<Job> jobs = new Queue<Job>(), answers = new Queue<Job>(); static int lookers, idle;   // answers: under lock (q)
  static readonly Dictionary<string, bool> open = new Dictionary<string, bool>(); static readonly HashSet<string> openNew = new HashSet<string>();   // being looked at; true: changed meanwhile
  static readonly HashSet<string> waiting = new HashSet<string>();
  static readonly Dictionary<string, long> judged = new Dictionary<string, long>();
  static readonly Dictionary<int, long> made = new Dictionary<int, long>();   // files that just arrived (as numbers), and when: not someone's old document yet
  static readonly Dictionary<string, Nest> nests = new Dictionary<string, Nest>();
  static readonly HashSet<string> damaged = new HashSet<string>();     // counted already
  static readonly Queue<long> when = new Queue<long>();
  static Dictionary<int, Prog> progs; static long progsAt, baseAt, evAt;   // evAt: when Windows told of the change being looked at
  static readonly List<Held> held = new List<Held>();
  static readonly HashSet<string> allowed = new HashSet<string>(); static readonly HashSet<string> allowedPids = new HashSet<string>();   // under lock (held)
  static volatile HashSet<string> decoys = new HashSet<string>();
  static readonly Dictionary<string, Ev> moved = new Dictionary<string, Ev>();   // a document given a new name, the name it had, and when
  static List<FileSystemWatcher> watchers = new List<FileSystemWatcher>();
  static Thread worker; static string me = ""; static volatile bool on;
  static int weight; static bool decoyHit; static long firstAt, lastAt, pausedAt = -100000, askedAt, unknownSaid = -WindowMs, totalAt; static int total, steps;
  static List<Prog> trial; static Prog trying, aside; static long trialAt, trialMs, triedAt; static int late;   // which of several it is, see Respond
  static long hurtAt, askMs = 10, settleAt; static string lastPath;   // the last damage, what asking who costs here, and a decision put off: see Damage
  static readonly HashSet<int> notThese = new HashSet<int>();   // Windows' own and other people's, looked at once
  static readonly Stopwatch clock = Stopwatch.StartNew();
  static readonly string windir = Environment.GetFolderPath(Environment.SpecialFolder.Windows).ToLowerInvariant() + "\\";
  static readonly int self = Process.GetCurrentProcess().Id;
  static long Now { get { return clock.ElapsedMilliseconds; } }

  // Only in the bench (scripts/ransom-bench.js compiles this file with BENCH): when each thing happened, for a file on the
  // test machine. In the app these calls are left out by the compiler.
  static readonly List<string> trace = new List<string>();
  [Conditional("BENCH")] static void T(string what, long at, string more) { lock (trace) if (trace.Count < 200000) trace.Add(what + "|" + at + "|" + Stopwatch.GetTimestamp() + "|" + more); }
  [Conditional("BENCH")] static void Dump() { lock (trace) { try { File.AppendAllLines(Environment.GetEnvironmentVariable("RANSOM_TRACE"), trace.ToArray()); } catch { } trace.Clear(); } }

  static void Say(string s) { Console.Out.WriteLine("ransom:" + s); Console.Out.Flush(); }
  static string B64(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s)); }

  /* ------------------------------------------------ what the app asks for */

  /// One line from the app: "start <base64 list>", "stop", "resume <pid>", "let <pid>" (resume, and never again).
  public static void Tell(string line) {
    try {
      string[] w = line.Split(new char[] { ' ' }, 2);
      if (w[0] == "start") Start(Encoding.UTF8.GetString(Convert.FromBase64String(w[1])).Split('\n'));
      else if (w[0] == "stop") Stop();
      else if (w[0] == "resume" || w[0] == "let") Resume(int.Parse(w[1]), w[0] == "let");
    } catch (Exception e) { Say("off|" + e.GetType().Name); }
  }

  static void Start(string[] lines) {
    Stop();
    List<string> roots = new List<string>(); string text = null; List<string> wanted = new List<string>(), before = new List<string>();
    lock (held) {
      allowed.Clear();
      foreach (string l in lines) {
        int i = l.IndexOf(' '); if (i < 0) continue;
        string k = l.Substring(0, i), v = l.Substring(i + 1);
        if (k == "root") roots.Add(v);
        else if (k == "me") me = v.ToLowerInvariant();
        else if (k == "allow") allowed.Add(v.ToLowerInvariant());
        else if (k == "text") text = v;
        else if (k == "decoy") wanted.Add(v);
        else if (k == "held") before.Add(v);
      }
    }
    HashSet<string> placed = new HashSet<string>();
    foreach (string d in wanted) if (Place(d, text)) placed.Add(d.ToLowerInvariant());
    decoys = placed;
    on = true;
    if (worker == null) { Warm(); worker = new Thread(Work); worker.IsBackground = true; worker.Priority = ThreadPriority.AboveNormal; worker.Start(); }
    foreach (string r in roots) { FileSystemWatcher f = Watch(r); if (f != null) watchers.Add(f); }
    Say(watchers.Count > 0 ? "on|" + watchers.Count + "|" + placed.Count : "off|nothing to watch");
    foreach (string b in before) Ask(b.Split('|'));
  }

  /// Paused before Sentinel was closed and never answered: still paused, so the question is asked again.
  static void Ask(string[] f) {
    string path = Encoding.UTF8.GetString(Convert.FromBase64String(f[3])); int found = 0;
    foreach (string one in f[0].Split(',')) {
      string[] w = one.Split(':'); int pid = int.Parse(w[0]); long made = long.Parse(w[1]), m, a, b, c;
      IntPtr h = OpenProcess(0x1000, false, pid); if (h == IntPtr.Zero) continue;
      if (GetProcessTimes(h, out m, out a, out b, out c) && m == made && a == 0) { lock (held) if (!held.Exists(x => x.pid == pid)) held.Add(new Held { pid = pid, path = path, made = made, at = -100000, hits = 1 }); found++; }
      CloseHandle(h);
    }
    if (found > 0) Say("paused|" + f[0] + "|" + f[1] + "|" + f[2] + "|0|again|" + f[3]); else Say("gone|" + f[0]);
  }

  /// Before the watching begins: everything here is compiled, and a damaged file that does not exist is counted once. .NET
  /// does both only when a method is first called, and reads what it needs from the disk: measured at the first damaged file
  /// of 72 helpers, 7 ms as a rule, half a second at most, and never again after it. Files go on being
  /// changed meanwhile. One file is too few for anybody to be paused.
  /// True when it went through to its end.
  static bool Warm() {
    bool done = false;
    try {
      const BindingFlags all = BindingFlags.Static | BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
      List<Type> types = new List<Type>(typeof(Ransom).GetNestedTypes(all)); types.Add(typeof(Ransom));
      foreach (Type t in types) foreach (MethodInfo m in t.GetMethods(all)) {
        if ((m.Attributes & MethodAttributes.PinvokeImpl) != 0) Marshal.Prelink(m); else if (!m.IsAbstract) RuntimeHelpers.PrepareMethod(m.MethodHandle);
      }
      done = Walk();
    } catch { }
    return done;
  }

  const long RestMs = 60 * 1000;
  static bool own; static long walkedAt;
  /// The whole way once, over this process alone and a file that does not exist. Before the watching begins, and once a
  /// minute of rest: Windows takes back memory nobody uses, and then every step of the first catch waits for the disk.
  /// No other program is opened for it, and what the count leaves behind is put back.
  static bool Walk() {
    bool done = false, young;
    try {
      own = true; evAt = walkedAt = Now;
      Damage("", ""); List<Prog> could = Could(true); Nearest();
      foreach (Prog p in progs.Values) { Score(p, 0); Over(p); Allowed(p); About(p); Look(p.path, out young); }
      byte[] b = new byte[512]; for (int i = 0; i < 512; i++) b[i] = (byte)(i * 167 + 13); Judge(b, 512);
      NtSuspendProcess(IntPtr.Zero); NtResumeProcess(IntPtr.Zero);   // no program at all: both only say so
      done = progs.Count == 1;
    } catch { }
    own = false; Forget(); damaged.Remove(""); hurtAt = lastAt = firstAt = evAt = 0; askMs = 10; steps = 0; lastPath = null; Drop();
    return done;
  }
  static void Drop() { if (progs != null) foreach (Prog p in progs.Values) CloseHandle(p.h); progs = null; }

  static void Stop() {
    on = false;
    foreach (FileSystemWatcher f in watchers) { try { f.Dispose(); } catch { } }
    watchers = new List<FileSystemWatcher>();
  }

  /// The decoy, hidden, written once. A file of that name that says something else is somebody else's: left alone.
  static bool Place(string path, string text) {
    try {
      if (File.Exists(path)) return File.ReadAllText(path) == text;
      if (!Directory.Exists(Path.GetDirectoryName(path))) return false;
      File.WriteAllText(path, text, new UTF8Encoding(false));
      File.SetAttributes(path, FileAttributes.Hidden);
      return true;
    } catch { return false; }
  }

  static FileSystemWatcher Watch(string root) {
    try {
      FileSystemWatcher f = new FileSystemWatcher(root);
      f.IncludeSubdirectories = true; f.InternalBufferSize = 65536;
      f.NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite;
      f.Changed += (s, e) => Add('c', e.FullPath, null);
      f.Created += (s, e) => Add('n', e.FullPath, null);
      f.Deleted += (s, e) => Add('d', e.FullPath, null);
      f.Renamed += (s, e) => Add('r', e.FullPath, e.OldFullPath);
      f.EnableRaisingEvents = true;
      return f;
    } catch { return null; }
  }

  static void Add(char kind, string path, string old) {
    if (!on || path == null) return;
    lock (q) {
      // Only so much is remembered: a tree of tens of thousands of files is a build or a restore, and the next ones tell as much.
      if (q.Count > 20000) return;
      q.Enqueue(new Ev { kind = kind, path = path, old = old, at = Now, tick = Stopwatch.GetTimestamp() });
      if (q.Count == 1) Monitor.Pulse(q);
    }
  }

  /* ------------------------------------------------------ one at a time */

  static void Work() {
    while (true) {
      Ev e = null; Job j = null;
      lock (q) {
        if (q.Count == 0 && answers.Count == 0) {
          // Nothing going on: asleep until Windows says a file changed.
          long due = Math.Min(trial != null ? trialAt : settleAt > 0 ? settleAt : long.MaxValue, Math.Min(again.Count > 0 ? again.Peek().at : long.MaxValue, soon.Count > 0 ? soon.Peek().at : long.MaxValue));
          int wait = due < long.MaxValue ? (int)Math.Max(1, due - Now) : askedAt > 0 || totalAt > 0 ? 200 : progs != null ? 5000 : (int)RestMs;
          Monitor.Wait(q, wait);
        }
        if (answers.Count > 0) j = answers.Dequeue(); else if (q.Count > 0) e = q.Dequeue();
      }
      try {
        if (j != null) { evAt = j.at; if (j.key == null) Paired(j); else Judged(j); }
        if (e != null) { long s = Stopwatch.GetTimestamp(); evAt = e.at; Handle(e); T("heard", s, e.tick + "|" + e.kind + "|" + q.Count + "|" + e.path); }
        Due(soon); Due(again);
        Tidy();
        if (e == null && j == null && Resting()) Walk();
      } catch { }
    }
  }

  static bool Resting() { return on && progs == null && totalAt == 0 && again.Count == 0 && soon.Count == 0 && Now - walkedAt >= RestMs; }
  static void Due(Queue<Again> w) { while (w.Count > 0 && w.Peek().at <= Now) { Again a = w.Dequeue(); waiting.Remove(a.path); evAt = a.seen; Judge(a.path, a.key, a.tries); } }
  /// Has a file looked at. The answer comes back through `answers`.
  static void Post(Job j) {
    lock (jobs) {
      jobs.Enqueue(j);
      if (jobs.Count > idle && lookers < MaxLookers) { lookers++; Thread t = new Thread(Looker, 262144); t.IsBackground = true; t.Priority = ThreadPriority.AboveNormal; t.Start(); }
      else Monitor.Pulse(jobs);
    }
  }
  static void Looker() {
    while (true) {
      Job j;
      lock (jobs) {
        while (jobs.Count == 0) { idle++; bool woken = Monitor.Wait(jobs, 30000); idle--; if (!woken && jobs.Count == 0) { lookers--; return; } }
        j = jobs.Dequeue();
      }
      long s = Stopwatch.GetTimestamp();
      try { j.r = Look(j.path, out j.young); if (j.r == 3 && j.who) j.by = Holders(j.path); } catch { j.r = 0; }
      T("look", s, j.r + "|" + j.tries + "|" + j.path);
      lock (q) { answers.Enqueue(j); Monitor.Pulse(q); }
    }
  }
  static bool Behind() { lock (q) return q.Count > 0; }

  static void Tidy() {
    long t = Now;
    if (settleAt > 0 && t >= settleAt && trial == null) { settleAt = 0; if (when.Count > 0) { Ask(lastPath); Respond(Could(true)); } }
    if (askedAt > 0 && t - askedAt > 2000) { askedAt = 0; if (t - unknownSaid > WindowMs) { unknownSaid = t; Say("unknown|" + when.Count + "|" + Nearest()); } Forget(); }
    if (trial != null && t >= trialAt) Next();
    if (totalAt > 0 && t > totalAt) { totalAt = 0; Say("total|" + total); Dump(); }
    if (progs != null && t - progsAt > 15000 && askedAt == 0 && trial == null && (when.Count == 0 || t - lastAt > WindowMs)) Drop();
    if (made.Count > 20000) made.Clear();       // the date a file was made still tells old from new
    if (judged.Count > 5000) judged.Clear();
    if (nests.Count > 500) nests.Clear();
    if (moved.Count > 5000) moved.Clear();
    if (damaged.Count > 20000) damaged.Clear();
  }

  static string Ext(string p) { int d = p.LastIndexOf('.'); return d < 0 || p.IndexOf('\\', d) >= 0 ? "" : p.Substring(d + 1).ToLowerInvariant(); }
  static bool Mine(string p) { return Personal.Contains(Ext(p)); }
  static int Num(string p) { return p.ToLowerInvariant().GetHashCode(); }
  static bool New(string p, bool forget) { int k = Num(p); long at; if (!made.TryGetValue(k, out at)) return false; if (forget) made.Remove(k); return Now - at < 120000; }
  static string Dir(string p) { int i = p.LastIndexOf('\\'); return i < 0 ? "" : p.Substring(0, i); }

  static void Handle(Ev e) {
    if (e.kind == 'c') {
      Ev was;
      if (!moved.TryGetValue(e.path, out was) && (!Mine(e.path) || New(e.path, false))) return;
      Ready();
      Check(e.path, was == null ? e.path : was.old);
    } else if (e.kind == 'n') {
      made[Num(e.path)] = Now;
      Nest n = Near(e.path);
      if (n.young.Count >= 50) n.young.RemoveAt(0);
      n.young.Add(e.path);
      if (n.gone.Count > 0) Pair(n);
    } else if (e.kind == 'd') {
      // A document that went away: on its own that is tidying up. Beside a new file nothing can read, it was swapped.
      if (!Mine(e.path) || New(e.path, true)) return;
      Nest n = Near(e.path);
      if (n.gone.Count >= 50) n.gone.RemoveAt(0);
      n.gone.Add(e.path);
      if (n.young.Count > 0) { Ready(); Pair(n); }
    } else if (e.kind == 'r') {
      bool fresh = New(e.old, true);
      if (fresh) made[Num(e.path)] = Now;
      if (Mine(e.old) && !fresh) { Ready(); if (!Mine(e.path)) moved[e.path] = e; Check(e.path, e.old); }
      else if (Mine(e.path)) Check(e.path, e.path);      // saved beside, then put in its place: counted only if it is an old file
    }
  }

  static void Check(string path, string key) {
    if (waiting.Contains(path)) return;
    if (open.ContainsKey(path)) { open[path] = true; return; }
    long at;
    if (judged.TryGetValue(path, out at) && Now - at < AgainMs) Later(path, key, 0); else Judge(path, key, 0);
  }
  static void Later(string path, string key, int tries) { bool s = Soon(path, tries); waiting.Add(path); (s ? soon : again).Enqueue(new Again { path = path, key = key, at = Now + (s ? SoonMs : AgainMs), seen = evAt, tries = tries }); }
  static bool Soon(string path, int tries) { Ev was; return tries < 3 && moved.TryGetValue(path, out was) && evAt - was.at < 500; }

  static void Judge(string path, string key, int tries) {
    judged[path] = Now; open[path] = false;
    // Who holds it is a dear question, and most are let go in a moment (every file of a restore): asked of one still held later.
    Post(new Job { path = path, key = key, tries = tries, at = evAt, who = tries > 0 && !Soon(path, tries) });
  }

  static void Judged(Job j) {
    bool changed; open.TryGetValue(j.path, out changed); open.Remove(j.path);
    if (j.r == 3) { if (evAt >= baseAt) Hits(j.by); if (j.tries < 8) Later(j.path, j.key, j.tries + 1); return; }
    if (j.r == 2 && (!j.young || decoys.Contains(j.key.ToLowerInvariant()))) Damage(j.path, j.key);
    else if (changed) Later(j.path, j.key, 0);     // what was seen may be from before that change
  }

  static Nest Near(string path) {
    string d = Dir(path); Nest n;
    if (!nests.TryGetValue(d, out n)) { n = new Nest(); nests[d] = n; }
    if (Now - n.at > PairMs) { n.young.Clear(); n.gone.Clear(); }
    n.at = Now;
    return n;
  }

  /// New files nothing can read, beside documents that vanished: one for one.
  static void Pair(Nest n) { for (int i = n.young.Count - 1; i >= 0; i--) if (openNew.Add(n.young[i])) Post(new Job { path = n.young[i], at = evAt }); }
  static void Paired(Job j) {
    openNew.Remove(j.path);
    Nest n;
    // Empty or held so far, or its document is not gone yet: asked again at the next change here.
    if (j.r == 0 || j.r == 3 || !nests.TryGetValue(Dir(j.path), out n) || (j.r == 2 && n.gone.Count == 0) || !n.young.Remove(j.path) || j.r != 2) return;
    string stem = j.path.ToLowerInvariant();
    int g = n.gone.FindIndex(x => stem.StartsWith(x.ToLowerInvariant())); if (g < 0) g = n.gone.Count - 1;
    string was = n.gone[g]; n.gone.RemoveAt(g);
    Damage(j.path, was);
  }

  /* --------------------------------------------- is it still what it was */

  /// 0 nothing to say yet, 1 fine, 2 not readable as anything any more, 3 held by a program just now.
  static int Look(string path, out bool young) {
    young = false;
    string p = path.StartsWith("\\\\") ? path : "\\\\?\\" + path;
    uint a = GetFileAttributesW(p);
    if (a == 0xFFFFFFFF || (a & 0x10) != 0) return 0;
    // Kept in the cloud and not on this computer: opening it would download it.
    if ((a & (0x1000 | 0x40000 | 0x400000)) != 0) return 1;
    IntPtr h = CreateFileW(p, 0x80000000, 7, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
    if (h == None) return Marshal.GetLastWin32Error() == 32 ? 3 : 0;
    byte[] b = new byte[512]; int n = 0;
    try {
      long m, r, w; if (GetFileTime(h, out m, out r, out w)) young = DateTime.UtcNow.ToFileTimeUtc() - m < YoungFile;
      if (!ReadFile(h, b, 512, out n, IntPtr.Zero)) return 0;
    } finally { CloseHandle(h); }
    return Judge(b, n);
  }

  /// The verdict on the first bytes of a file. Public for the tests.
  public static int Judge(byte[] b, int n) {
    if (n < 64) return 0;
    if (Known(b, n)) return 1;
    int[] c = new int[256]; int odd = 0;
    for (int i = 0; i < n; i++) { c[b[i]]++; if ((b[i] < 32 && b[i] != 0 && b[i] != 9 && b[i] != 10 && b[i] != 12 && b[i] != 13 && b[i] != 27) || b[i] == 127) odd++; }
    if (c[0] == n) return 0;                 // room made for a file that is still coming
    if (odd * 50 < n) return 1;              // text, in any alphabet
    double mix = 0;
    for (int i = 0; i < 256; i++) if (c[i] > 0) { double f = (double)c[i] / n; mix -= f * Math.Log(f, 2); }
    return mix >= 0.87 * Math.Log(Math.Min(n, 256), 2) ? 2 : 1;
  }

  static bool At(byte[] b, int n, int at, string s) {
    if (n < at + s.Length) return false;
    for (int i = 0; i < s.Length; i++) if (b[at + i] != (byte)s[i]) return false;
    return true;
  }
  static readonly string[] Starts = {
    "\u00FF\u00D8\u00FF", "\u0089PNG", "GIF8", "BM", "II*\0", "MM\0*", "IIU\0", "RIFF", "8BPS", "PK\u0003\u0004", "PK\u0005\u0006", "\u00D0\u00CF\u0011\u00E0", "{\\rtf",
    "\u001A\u0045\u00DF\u00A3", "\u0030\u0026\u00B2\u0075", "Rar!", "7z\u00BC\u00AF\u0027\u001C", "\u001F\u008B", "\u0028\u00B5\u002F\u00FD", "\u00FD7zXZ", "BZh", "ID3", "OggS", "fLaC", "wOFF", "wOF2",
    "MZ", "\u007FELF", "SQLite", "\0\0\u0001\0", "\0asm", "\u00CA\u00FE\u00BA\u00BE", "\u0000\u0000\u0001\u00BA", "\u0000\u0000\u0001\u00B3", "FLV", "%!PS", "AC10", "\0\0\0\u000CjP  "
  };
  static readonly string[] Boxes = { "ftyp", "moov", "mdat", "wide", "free", "skip", "pnot" };
  static bool Known(byte[] b, int n) {
    foreach (string s in Starts) if (At(b, n, 0, s)) return true;
    foreach (string s in Boxes) if (At(b, n, 4, s)) return true;
    for (int i = 0; i < n - 5; i++) if (b[i] == '%' && At(b, n, i, "%PDF-")) return true;   // a PDF may begin a little late
    return false;
  }

  /* ----------------------------------------------------- who is doing it */

  static string PathOf(IntPtr h) { StringBuilder s = new StringBuilder(1024); int n = 1024; return QueryFullProcessImageNameW(h, 0, s, ref n) ? s.ToString() : ""; }

  /// Every program of this person that could be the one, with its count of writes as it is now.
  static void Ready() { if (progs == null) { progs = new Dictionary<int, Prog>(); notThese.Clear(); Fill(true); baseAt = Now; steps = 0; } progsAt = Now; }   // a new list starts a new count: what the last catch counted is not this program's to answer for
  /// Counts from here. Without it an hour of ordinary work before the damage would count against every program that wrote anything.
  static void Afresh() { foreach (Prog p in progs.Values) { IO io; if (GetProcessIoCounters(p.h, out io)) p.first = p.last = io.writeOps; p.quiet = 0; p.quietGap = 0; p.hits = p.credit = 0; } baseAt = Now; steps = 0; }
  static void Fill(bool first) {
    int[] ids = new int[4096]; int size;
    if (!EnumProcesses(ids, ids.Length * 4, out size)) return;
    for (int i = 0; i < size / 4; i++) {
      int pid = ids[i];
      if (pid <= 4 || (pid == self) != own || progs.ContainsKey(pid) || notThese.Contains(pid)) continue;
      bool can = true;
      IntPtr h = OpenProcess(0x1000 | 0x800, false, pid);
      if (h == IntPtr.Zero) { can = false; h = OpenProcess(0x1000, false, pid); }
      if (h == IntPtr.Zero) { notThese.Add(pid); continue; }
      Prog p = new Prog { pid = pid, h = h, canPause = can, path = PathOf(h) };
      string low = p.path.ToLowerInvariant();
      p.name = Path.GetFileNameWithoutExtension(low);
      p.host = Hosts.Contains(p.name); p.sync = Sync.Contains(p.name);
      if (low == "" || low == me || (low.StartsWith(windir) && !p.host)) { CloseHandle(h); notThese.Add(pid); continue; }
      long a, b, c; GetProcessTimes(h, out p.made, out a, out b, out c);
      IO io; if (first && GetProcessIoCounters(h, out io)) p.first = p.last = io.writeOps;
      progs[pid] = p;
    }
  }

  /// The programs that have this file open now. Never asked about its folder: an editor, a terminal or a backup program has
  /// that open all day, and was taken for the culprit.
  static int[] Holders(string path) {
    int[] by = new int[0];
    IntPtr h = CreateFileW(path.StartsWith("\\\\") ? path : "\\\\?\\" + path, 0x80, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (h == None) return by;
    IntPtr buf = Marshal.AllocHGlobal(1032);
    try {
      if (NtQueryInformationFile(h, new IntPtr[2], buf, 1032, 47) != 0) return by;
      by = new int[Math.Min(Marshal.ReadInt32(buf), 1024 / IntPtr.Size)];
      for (int i = 0; i < by.Length; i++) by[i] = (int)Marshal.ReadIntPtr(buf, IntPtr.Size + i * IntPtr.Size).ToInt64();
      return by;
    } finally { Marshal.FreeHGlobal(buf); CloseHandle(h); }
  }
  static void Hits(int[] by) {
    if (progs == null || by == null) return;
    foreach (int pid in by) {
      Prog p;
      if (!progs.TryGetValue(pid, out p)) { if (pid == self) continue; Fill(false); if (!progs.TryGetValue(pid, out p)) continue; }
      p.hits++;
    }
  }

  static void Damage(string path, string key) {
    key = key.ToLowerInvariant();
    if (!damaged.Add(key)) return;
    long t = Now;
    if (trial != null) {
      total++;
      // By when Windows told of it, not by when the look was done: a slow one from before the pause proves nothing now.
      if (trying == null) { if (evAt - pausedAt > 200) late++; return; }
      if (evAt < triedAt) return;
      NtSuspendProcess(trying.h); foreach (Prog p in trial) { NtResumeProcess(p.h); T("resume", 0, p.name); }
      Prog it = trying; trial = null; trying = null; Convict(it); return;
    }
    if (evAt - pausedAt < LateMs || totalAt > 0) total++;
    if (evAt - pausedAt < LateMs) return;          // done before the pause, heard after it
    bool decoy = decoys.Contains(key);
    while (when.Count > 0 && t - when.Peek() > WindowMs) { when.Dequeue(); weight--; }
    if (when.Count == 0) { weight = 0; decoyHit = false; firstAt = t; }
    // Windows gives the number of a program that ended to the next one: after a pause, who is who is asked again.
    bool anew = Anew(when.Count, t - baseAt);
    int before = when.Count; long gap = evAt - hurtAt, span = lastAt - firstAt;   // by when it happened: a slow look is no pause
    if (anew || t - lastAt > 2000) notThese.Clear();
    when.Enqueue(t); weight++; lastAt = t;
    if (decoy && !decoyHit) { decoyHit = true; weight += Decoy - 1; }
    long s1 = Stopwatch.GetTimestamp();
    Ready();
    Fill(false);                             // it may have started a moment ago
    if (anew && baseAt < t) Afresh();
    // Only what happened after the writes were first read can be compared with them. Reading them for every program takes
    // a moment, longer on a busy computer, and files changed meanwhile were counted: the culprit then seemed to have
    // written too little for as long as it went on.
    if (evAt >= baseAt) steps++;
    // What was written while nothing was damaged counts as one write at most: a program that writes all day had written
    // more in that time than the culprit ever will, and was taken for it when one stray file came first and the rest later.
    foreach (Prog p in progs.Values) { IO io; if (GetProcessIoCounters(p.h, out io) && Count(io.writeOps, before, gap, span, ref p.first, ref p.last, ref p.quiet, ref p.quietGap)) p.credit++; }
    T("count", s1, when.Count + "|" + steps);
    // Asking Windows who has a file open takes it a long time (22 ms, measured on a PC with 400 programs running;
    // everything else here takes 2), and a program that is done with a file in a millisecond never has it open by then:
    // in 30 of 30 catches it found nobody. So it is not asked while files are lost quicker than it can answer.
    bool quick = when.Count == 1 ? Behind() : evAt - hurtAt < askMs;
    hurtAt = evAt; lastPath = path;
    if (!quick) Ask(path);
    if (weight < Need) return;
    if (!quick) { Respond(Could(true)); return; }
    List<Prog> could = Could(false);
    if (Enough(steps, could.Count, when.Count)) { if (could.Count != 1) { Ask(path); could = Could(true); } Respond(could); }
    else settleAt = Now + 50;                // no more after this one: decided then, with the question asked
  }

  /// Is the first damaged file where the writes are counted from? Not when the list of programs (`since`: how long ago it was
  /// made) is as good as new: the culprit's own first change may have made it. It was two seconds, and all that a busy program
  /// had written in the second and a half before the first damage stood against it. Public for the tests.
  public static bool Anew(int files, long since) { return files == 0 && since > 200; }
  /// Did the damage stop for a while before this file? `span`: how long the `files` before it took.
  /// A fifth of a second: a busy program writes some 11 times in it (measured, 54 a second), about as much as three times
  /// what the culprit writes until it is caught, and that is where Could() stops believing the culprit. Public for the tests.
  public static bool Rested(int files, long gap, long span) { return files > 0 && gap > 200 && gap * Math.Max(1, files - 1) > 5 * span; }
  /// One program's writes at one more damaged file; true when there were any. A gap can also turn out to have been a rest
  /// only by what comes after it: two stray files 1.5 s apart and the rest half a second later look like a slow pace until
  /// the next file is there in 3 ms. So what was written in such a gap is remembered (`quiet`), and once the damage comes
  /// five times quicker it counts as one write a gap as well. Public for the tests.
  public static bool Count(ulong now, int files, long gap, long span, ref ulong first, ref ulong last, ref ulong quiet, ref long quietGap) {
    if (quietGap > 5 * gap) { first += quiet; quiet = 0; quietGap = 0; }
    if (now <= last) return false;
    if (Rested(files, gap, span)) first += now - last - 1;
    else if (files > 0 && gap > 200) { quiet += now - last - 1; quietGap = Math.Max(quietGap, gap); }
    last = now; return true;
  }
  /// May it be decided without asking who has the files open? Only when one program alone fits, over as many damaged files
  /// as ever. Otherwise on to twice as many, and then the question is asked all the same. Public for the tests.
  public static bool Enough(int steps, int could, int files) { return files >= 2 * Need || (could == 1 && steps >= Need - 2); }
  static void Ask(string path) { long s = Now, s2 = Stopwatch.GetTimestamp(); Hits(Holders(path)); askMs = Math.Min(60, Now - s); T("ask", s2, ""); }

  /// For the log when nobody was found: the counts of the program that came nearest, never its name.
  static string Nearest() { Prog b = null; if (progs != null) foreach (Prog p in progs.Values) if (b == null || p.credit > b.credit) b = p; return (b == null ? "" : b.hits + "," + b.credit + "," + (b.last - b.first) + ",") + steps; }

  static bool Over(Prog p) { long m, e, k, u; return !GetProcessTimes(p.h, out m, out e, out k, out u) || e != 0; }
  static bool Allowed(Prog p) { lock (held) return (!p.host && allowed.Contains(p.path.ToLowerInvariant())) || allowedPids.Contains(p.pid + "|" + p.made); }
  static string told = ""; static long toldAt = -WindowMs;      // the same thing about the same program: once in ten minutes
  static string About(Prog p) { return when.Count + "|" + (decoyHit ? 1 : 0) + "|" + (Now - firstAt) + "|" + p.hits + "," + p.credit + "," + (p.last - p.first) + "|" + B64(p.path); }
  static void Told(string what, Prog p) { string about = About(p); Forget(); if (Now - toldAt > WindowMs || told != what + p.path) { toldAt = Now; told = what + p.path; Say(what + "|" + p.pid + ":" + p.made + "|" + about); } }

  /// The programs it could be, the likeliest first. `fresh`: their writes are counted once more.
  static List<Prog> Could(bool fresh) {
    List<Prog> could = new List<Prog>(); ulong most = 0;
    foreach (Prog p in progs.Values) {
      IO io; if (fresh) { if (!GetProcessIoCounters(p.h, out io)) continue; p.last = io.writeOps; }
      ulong wrote = p.last - p.first;
      if (held.Exists(x => x.pid == p.pid && x.made == p.made)) continue;
      // Seen with the files open, or as many writes as there were damaged files and more of them each time: having
      // written something in the meantime is no sign at all, every program does.
      if (wrote == 0 || !(p.hits >= 2 || ((long)wrote >= Math.Max(steps - 2, Math.Min(4, when.Count - 2)) && p.credit >= 2))) continue;
      could.Add(p); if (wrote > most) most = wrote;
    }
    long file = DateTime.UtcNow.ToFileTimeUtc();
    could.Sort((a, b) => { int d = Score(b, file) - Score(a, file); return d != 0 ? d : (b.last - b.first).CompareTo(a.last - a.first); });
    // Only those that come near the likeliest one, and always one that wrote at every damaged file: a program that reads
    // what changed, or writes a lot all the time, gives more of both signs than one that writes once to each file. Two of
    // them are told apart by what happens next (Respond), not by who has more.
    if (could.Count > 0) { int best = Score(could[0], file); could.RemoveAll(p => !(p.credit >= 2 && p.credit >= steps - 1) && (Score(p, file) * 2 < best || (p.hits < 2 && (p.last - p.first) * 3 < most))); }
    return could;
  }

  static void Respond(List<Prog> could) {
    settleAt = 0;
    if (could.Count == 0) { if (askedAt == 0) { askedAt = Now; notThese.Clear(); } return; }
    askedAt = 0;
    List<Prog> free = could.FindAll(p => p.canPause && !p.sync && !Allowed(p) && !Over(p)); aside = could.Find(p => !free.Contains(p));
    if (free.Count == 0) { Aside(); return; }
    if (free.Count > 4) free.RemoveRange(4, free.Count - 4);
    free.RemoveAll(p => NtSuspendProcess(p.h) != 0);
    if (free.Count == 0) { if (askedAt == 0) askedAt = Now; return; }
    pausedAt = Now; total = when.Count;
    foreach (Prog p in free) T("pause", 0, p.name + "|" + p.hits + "," + p.credit + "," + (p.last - p.first) + "," + steps);
    if (free.Count == 1 && aside == null) { Convict(free[0]); return; }
    // More than one it could be: all of them are paused, so no more is lost, and they are let go on one by one, the least
    // likely first. The one that damages another file is the one. An innocent program stands still for a second or two.
    trial = free; trying = null; late = 0; trialAt = Now + 400;
    trialMs = Math.Min(3000, Math.Max(400, 4 * (Now - firstAt) / Math.Max(1, when.Count)));
  }

  /// The likeliest one is not to be paused (a sync program, one the person allowed) or cannot be.
  static void Aside() {
    if (aside == null) { Forget(); return; }
    if (Allowed(aside)) Forget();
    else if (Over(aside)) { Hold(aside); Told("over", aside); }
    else Told(aside.sync ? "sync" : "cannot", aside);
  }

  static void Next() {
    if (trying == null && late >= 2) {
      // All paused and the damage went on: it is none of them.
      foreach (Prog p in trial) { NtResumeProcess(p.h); T("resume", 0, p.name); }
      trial = null; Aside(); return;
    }
    if (trial.Count == 1) { Prog last = trial[0]; trial = null; trying = null; Convict(last); return; }
    trying = trial[trial.Count - 1]; trial.RemoveAt(trial.Count - 1);
    T("resume", 0, trying.name); triedAt = Now; NtResumeProcess(trying.h); trialAt = Now + trialMs;
  }

  /// Paused already: written down, its other processes paused as well, and said.
  static void Convict(Prog top) {
    // It was somebody else, if the damage went on: the one paused before, only for its count of writes, goes on.
    foreach (Held x in held.ToArray()) if (x.hits == 0 && Now - x.at < 10000 && x.path != top.path) { Resume(x.pid, false); Say("wrong|" + x.pid); }
    Hold(top);
    string who = top.pid + ":" + top.made;
    if (!top.host) foreach (Prog p in progs.Values) if (p != top && p.canPause && p.path == top.path && NtSuspendProcess(p.h) == 0) { Hold(p); who += "," + p.pid + ":" + p.made; }
    string about = About(top);
    pausedAt = Now; totalAt = Now + 1500; T("guilty", 0, top.name);
    Forget();
    Say("paused|" + who + "|" + about);
  }
  static int Score(Prog p, long now) { return p.hits * 3 + p.credit + (now - p.made < 10L * 60 * 10000000 ? 2 : 0); }
  static void Forget() { baseAt = -100000; settleAt = 0; when.Clear(); weight = 0; decoyHit = false; }
  static void Hold(Prog p) { lock (held) held.Add(new Held { pid = p.pid, path = p.path, made = p.made, at = Now, hits = p.hits }); }

  /// Lets a paused program go on, and every other paused one of the same program. `never`: not paused again while it runs.
  static void Resume(int pid, bool never) {
    lock (held) {
      Held one = held.Find(x => x.pid == pid); if (one == null) return;
      foreach (Held x in held.ToArray()) {
        if (x.path != one.path) continue;
        IntPtr h = OpenProcess(0x1000 | 0x800, false, x.pid); held.Remove(x);
        if (h == IntPtr.Zero) continue;
        long m, a, b, c;
        if (GetProcessTimes(h, out m, out a, out b, out c) && m == x.made) { if (never) { allowedPids.Add(x.pid + "|" + x.made); if (!Hosts.Contains(Path.GetFileNameWithoutExtension(x.path).ToLowerInvariant())) allowed.Add(x.path.ToLowerInvariant()); } NtResumeProcess(h); }
        CloseHandle(h);
      }
    }
  }
}
}
