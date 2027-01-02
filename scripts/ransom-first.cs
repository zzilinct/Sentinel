// Temporary, for scripts/ransom-first.js on the CI machine: the state of memory a helper starts in.
//   fill <s>     takes memory until little is left, and holds it for that long
//   purge        what Windows keeps of files in memory is let go
//   trim <pid>   the same, and the memory of one process first
using System;
using System.Runtime.InteropServices;
static class Mem {
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int c, ref int v, int n);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, int a, out IntPtr t);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValueW(string s, string n, out long l);
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct TP { public int n; public long luid; public int attr; }
  [DllImport("advapi32.dll")] static extern bool AdjustTokenPrivileges(IntPtr t, bool off, ref TP p, int n, IntPtr a, IntPtr b);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("psapi.dll")] static extern bool EmptyWorkingSet(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] struct MS { public uint len, load; public ulong total, free, page, pageFree, virt, virtFree, ext; }
  [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MS m);
  static ulong Free() { MS m = new MS(); m.len = 64; GlobalMemoryStatusEx(ref m); return m.free / 1048576; }
  static void Fill(int s) {
    var all = new System.Collections.Generic.List<IntPtr>(); var t = System.Diagnostics.Stopwatch.StartNew(); var rnd = new Random(1); byte[] page = new byte[4096]; rnd.NextBytes(page);
    while (t.ElapsedMilliseconds < s * 1000L) {
      if (Free() > 350) { IntPtr p; try { p = Marshal.AllocHGlobal(33554432); } catch (OutOfMemoryException) { System.Threading.Thread.Sleep(500); continue; } for (int i = 0; i < 8192; i++) Marshal.Copy(page, 0, new IntPtr(p.ToInt64() + 4096L * i), 4096); all.Add(p); }
      else System.Threading.Thread.Sleep(200);
    }
    Console.Write("held " + all.Count * 32 + " MB, free " + Free());
  }
  static int Main(string[] a) {
    if (a[0] == "fill") { Fill(int.Parse(a[1])); return 0; }
    if (a[0] == "trim") Console.Write("trim " + EmptyWorkingSet(System.Diagnostics.Process.GetProcessById(int.Parse(a[1])).Handle) + " ");
    IntPtr t; TP p = new TP { n = 1, attr = 2 };
    OpenProcessToken(GetCurrentProcess(), 0x28, out t); LookupPrivilegeValueW(null, "SeProfileSingleProcessPrivilege", out p.luid); AdjustTokenPrivileges(t, false, ref p, 0, IntPtr.Zero, IntPtr.Zero);
    int w = 3, s = 4; Console.Write("flush " + NtSetSystemInformation(80, ref w, 4).ToString("x")); Console.Write(" purge " + NtSetSystemInformation(80, ref s, 4).ToString("x"));
    return 0;
  }
}
