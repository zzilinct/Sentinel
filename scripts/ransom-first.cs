// Temporary, for scripts/ransom-first.js on the CI machine: the state of memory a helper starts in.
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
  static int Main(string[] a) {
    if (a[0] == "trim") Console.Write("trim " + EmptyWorkingSet(System.Diagnostics.Process.GetProcessById(int.Parse(a[1])).Handle) + " ");
    IntPtr t; TP p = new TP { n = 1, attr = 2 };
    OpenProcessToken(GetCurrentProcess(), 0x28, out t); LookupPrivilegeValueW(null, "SeProfileSingleProcessPrivilege", out p.luid); AdjustTokenPrivileges(t, false, ref p, 0, IntPtr.Zero, IntPtr.Zero);
    int w = 3, s = 4; Console.Write("flush " + NtSetSystemInformation(80, ref w, 4).ToString("x")); Console.Write(" purge " + NtSetSystemInformation(80, ref s, 4).ToString("x"));
    return 0;
  }
}
