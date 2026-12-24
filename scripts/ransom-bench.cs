// The stand-in programs of scripts/ransom-bench.js, built on the CI machine and never run anywhere else. Each does one
// ordinary kind of heavy work, or fills a test folder's files with random numbers, on files this same program made.
// Nothing here can touch anybody's files: every mode needs a folder that holds the marker file `seed` puts there.
// usage: worktool <mode> <folder> [milliseconds between files]
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.IO.MemoryMappedFiles;
using System.Text;
using System.Threading;

static class Work {
  const string Marker = "made-by-the-sentinel-test.marker";
  static readonly Random rnd = new Random(7);

  static int Main(string[] a) {
    string mode = a[0], dir = Path.GetFullPath(a[1]); int wait = a.Length > 2 ? int.Parse(a[2]) : 0;
    if (mode == "seed") { Seed(dir, wait); return 0; }
    if (!File.Exists(Path.Combine(dir, Marker))) { Console.Error.WriteLine("not a test folder"); return 2; }
    if (mode == "keep" || mode == "read") { Keep(dir, wait, mode == "read"); return 0; }
    List<string> files = new List<string>();
    foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) if (!f.EndsWith(Marker) && f.IndexOf("\\.git\\") < 0) files.Add(f);
    files.Sort(StringComparer.OrdinalIgnoreCase);
    // When each file was damaged, by the clock every program shares, in shared memory: that adds no write to its count.
    string clock = Environment.GetEnvironmentVariable("WORK_CLOCK"); int n = 0;
    MemoryMappedViewAccessor when = clock == null ? null : MemoryMappedFile.CreateFromFile(clock, FileMode.Create, null, 8 * 4000).CreateViewAccessor();
    foreach (string f in files) {
      if (when != null) when.Write(8 * n++, System.Diagnostics.Stopwatch.GetTimestamp());
      try { One(mode, f); } catch (IOException) { }
      if (wait > 0) Thread.Sleep(wait);
    }
    return 0;
  }

  /// An editor with the folder open: it hears changes in every folder, and saves a little of its own somewhere else.
  /// `read`: a backup program, which also opens every file that changed and takes a moment over it.
  static void Keep(string dir, int wait, bool read) {
    List<FileSystemWatcher> open = new List<FileSystemWatcher>(); List<string> all = new List<string>(Directory.GetDirectories(dir)); all.Add(dir);
    string own = Path.GetTempFileName();
    foreach (string d in all) {
      FileSystemWatcher w = new FileSystemWatcher(d);
      if (read) { FileSystemEventHandler h = (s, e) => { try { using (new FileStream(e.FullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) { File.AppendAllText(own, "copied\r\n"); Thread.Sleep(60); } } catch (IOException) { } catch (UnauthorizedAccessException) { } }; w.Changed += h; w.Created += h; }
      w.EnableRaisingEvents = true; open.Add(w);
    }
    while (true) { try { File.AppendAllText(own, "a line in its own log\r\n"); } catch (IOException) { } Thread.Sleep(wait); GC.KeepAlive(open); }
  }

  static byte[] Noise(int n) { byte[] b = new byte[n]; rnd.NextBytes(b); return b; }

  static void One(string mode, string f) {
    string ext = Path.GetExtension(f).ToLowerInvariant(); int size = (int)new FileInfo(f).Length;
    // Files that stop being what they were: random numbers in their place, the four ways round it can be done.
    if (mode == "noise-over") using (FileStream s = new FileStream(f, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { byte[] b = Noise(size); s.Write(b, 0, size); }
    else if (mode == "noise-rename") { File.WriteAllBytes(f, Noise(size)); File.Move(f, f + ".k3y9"); }
    else if (mode == "rename-noise") { File.Move(f, f + ".k3y9"); File.WriteAllBytes(f + ".k3y9", Noise(size)); }
    else if (mode == "noise-beside") { File.WriteAllBytes(f + ".k3y9", Noise(size)); File.Delete(f); }
    // Ordinary work.
    else if (mode == "photos") { if (ext == ".jpg") Photo(f); }
    else if (mode == "sync") { string t = Path.Combine(Path.GetDirectoryName(f), "." + Path.GetFileName(f) + ".~tmp"); File.WriteAllBytes(t, Again(f)); File.Replace(t, f, null); }
    else if (mode == "office") {
      string d = Path.GetDirectoryName(f), t = Path.Combine(d, rnd.Next().ToString("X8") + ".tmp"), o = Path.Combine(d, "~WRL" + rnd.Next(9999) + ".tmp");
      File.WriteAllBytes(t, Again(f)); File.Move(f, o); File.Move(t, f); File.Delete(o);
    }
    else if (mode == "video") {
      // An export over an older one: room made first, the picture data next, the header last.
      if (ext != ".mp4") return;
      using (FileStream s = new FileStream(f, FileMode.Create)) {
        s.SetLength(12000000); s.Flush(true); Thread.Sleep(150);
        s.Position = 4096; for (int i = 0; i < 11; i++) { byte[] b = Noise(1000000); s.Write(b, 0, b.Length); s.Flush(true); }
        s.Position = 0; byte[] h = Movie(4096); s.Write(h, 0, h.Length);
      }
    }
    else if (mode == "game") {
      // An update of a game that keeps its packed data in Documents: every pack replaced, some pictures too.
      string d = Path.GetDirectoryName(f), n = Path.GetFileNameWithoutExtension(f);
      File.WriteAllBytes(Path.Combine(d, n + ".pak"), Noise(200000)); File.WriteAllBytes(Path.Combine(d, n + ".sav"), Noise(3000));
      if (ext == ".jpg") Photo(f);
    }
    else if (mode == "text") { if (ext == ".txt" || ext == ".csv") File.WriteAllText(f, File.ReadAllText(f).Replace("the", "one"), Encoding.UTF8); }
    else if (mode == "number") { if (ext == ".jpg") File.Move(f, Path.Combine(Path.GetDirectoryName(f), "Holiday " + rnd.Next() + ".jpg")); else File.Move(f, f + ".old"); }
    else if (mode == "delete") File.Delete(f);
  }

  /// The same file with something changed inside, as a new version of it is.
  static byte[] Again(string f) {
    byte[] b = File.ReadAllBytes(f);
    if (b.Length > 6000) Buffer.BlockCopy(Noise(1000), 0, b, 5000, 1000);
    return b;
  }

  static void Photo(string f) {
    using (Bitmap b = new Bitmap(480, 320)) {
      using (Graphics g = Graphics.FromImage(b)) {
        g.Clear(Color.FromArgb(rnd.Next(256), rnd.Next(256), rnd.Next(256)));
        for (int i = 0; i < 60; i++) using (Brush x = new SolidBrush(Color.FromArgb(120, rnd.Next(256), rnd.Next(256), rnd.Next(256)))) g.FillEllipse(x, rnd.Next(480), rnd.Next(320), rnd.Next(200), rnd.Next(200));
      }
      b.Save(f, ImageFormat.Jpeg);
    }
  }
  static byte[] Movie(int n) {
    byte[] b = new byte[n]; byte[] h = { 0, 0, 0, 24, (byte)'f', (byte)'t', (byte)'y', (byte)'p', (byte)'i', (byte)'s', (byte)'o', (byte)'m' };
    Buffer.BlockCopy(h, 0, b, 0, h.Length); return b;
  }

  /// `count` files in eight folders, dated a month ago: photos, documents, PDFs, sheets, notes and a few films.
  static void Seed(string dir, int count) {
    Directory.CreateDirectory(dir); File.WriteAllText(Path.Combine(dir, Marker), "test");
    string words = ""; for (int i = 0; i < 400; i++) words += "the quick brown fox jumps over a lazy dog, line " + i + "\r\n";
    DateTime old = DateTime.Now.AddDays(-30);
    for (int i = 0; i < count; i++) {
      string d = Path.Combine(dir, "folder " + (i % 8 + 1)); Directory.CreateDirectory(d);
      string f = Path.Combine(d, "item " + i.ToString("000"));
      if (i % 40 == 39) { f += ".mp4"; byte[] m = Movie(300000); File.WriteAllBytes(f, m); }
      else if (i % 5 < 2) { f += ".jpg"; Photo(f); }
      else if (i % 5 == 2) { f += ".docx"; using (ZipArchive z = ZipFile.Open(f, ZipArchiveMode.Create)) using (Stream s = z.CreateEntry("word/document.xml").Open()) { byte[] b = Noise(30000 + rnd.Next(60000)); s.Write(b, 0, b.Length); } }
      else if (i % 5 == 3) { f += ".pdf"; byte[] b = Noise(40000 + rnd.Next(400000)); byte[] h = Encoding.ASCII.GetBytes("%PDF-1.7\n"); Buffer.BlockCopy(h, 0, b, 0, h.Length); File.WriteAllBytes(f, b); }
      else { f += i % 2 == 0 ? ".txt" : ".csv"; File.WriteAllText(f, words + i); }
      File.SetCreationTime(f, old); File.SetLastWriteTime(f, old);
    }
  }
}
