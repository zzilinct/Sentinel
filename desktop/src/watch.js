'use strict';
/**
 * Live scanning: protection inside any browser with no add-on at all.
 *
 * Windows exposes every browser's current page through UI Automation, the
 * same accessibility layer screen readers use. While live scanning is on and a
 * browser is the window in front, Sentinel asks it, about twice a second:
 *
 *   - which page is showing          -> the address is checked; a dangerous page
 *                                       gets a warning
 *   - where the page sits on screen  -> so the overlay (overlay.js) can put the
 *                                       gold line, the corner mask and the marks
 *                                       exactly over it
 *   - on a search results page, which links are on screen and where, and those
 *     the page already holds in the results' column up to one screen above and
 *     below
 *                                    -> each one is checked and gets its mark
 *   - in a Gmail or Outlook inbox, the message rows as the inbox shows them
 *     (sender, subject, preview) and where: those on screen, and those the page
 *     has already loaded in the same list up to one screen above and below, so
 *     a row has its mark when it scrolls in
 *                                    -> each one is checked and gets its mark
 *
 * What this can and cannot do:
 *   - It reads addresses, the titles of results and the message rows above. It
 *     never reads other page text, form fields or anything typed, never opens
 *     a message, and never scrolls a list or makes it load more.
 *   - It only works on the window in front. A browser that is minimised, behind
 *     another program, or left alone for two minutes is not "in use": nothing is
 *     read, nothing is checked, and no live time is spent.
 *   - Private windows (InPrivate, Incognito, Private Browsing) are protected the
 *     same way, and nothing about them is kept: no history, no log line, no
 *     entry in the app's live feed.
 *   - Windows only for now. Other platforms report "not available".
 *
 * The reader is a small PowerShell loop, started hidden. Its script is written
 * to the app's data folder and run by a short loader that checks its SHA-256
 * (see readerLaunch). It prints one JSON line when something changes; this
 * module does the rest.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { reasonLine } = require('../shared/masks');
const { trace, dump } = require('./trace');

const RECHECK_MS = 10 * 60 * 1000;     // same host warned again after this long
const SETTLE_MS = 350;                 // a page must stay in front this long before it is checked (long enough to skip pages flicked past)
const VERDICT_TTL_MS = 10 * 60 * 1000; // a link's verdict is reused this long (scrolling re-reads the same links)
const MAX_LINKS = 40;
const RETRY_MS = 5000;                 // a failed results check is tried again after this long

// Foreground window -> owning process -> the page's document element -> its URL, its rectangle, its links.
const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
# UTF-8 out, as the app reads it: in the console's own code page every letter outside English (an address in
# another alphabet, an accented name) arrived damaged.
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
# Compiling this takes a second or more of CPU on every start. Compile it once into the app's data folder and load it from there afterwards.
$dll = '__HELPER_DLL__'
$src = @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class SW {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  // One clock for every message about movement: the one the app's own process and the overlay count by too (Windows'
  // performance counter), in milliseconds. TickCount steps 16 ms at a time, a whole frame.
  public static string Now() { return (System.Diagnostics.Stopwatch.GetTimestamp() * 1000.0 / System.Diagnostics.Stopwatch.Frequency).ToString("F1", System.Globalization.CultureInfo.InvariantCulture); }
  public static uint IdleMs() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.dwTime; }
  public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  // Restore if minimised, maximise, and bring to the front. Windows only lets the program in front hand over the
  // foreground, so Alt is tapped first (the documented way to be allowed).
  public static void Raise(IntPtr h) { ShowWindow(h, 3); Front(h); }
  public static void Front(IntPtr h) { keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); SetForegroundWindow(h); }
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  // The browser's own window, not a menu or popup it opened (those are owned by it).
  public static IntPtr Owner(IntPtr h) { IntPtr r = GetAncestor(h, 3); return r == IntPtr.Zero ? h : r; }
  // Is this browser's window, or a menu it opened, the one on top at this place? Sentinel's own marks are passed over: they let
  // clicks through. Windows answers by itself: no program is asked, so none can keep the answer waiting.
  [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(PT p);
  public static bool OnTop(IntPtr browser, int x, int y) { PT p; p.X = x; p.Y = y; IntPtr w = WindowFromPhysicalPoint(p); return w != IntPtr.Zero && Owner(w) == browser; }
  // Put the overlay directly above the browser, and no higher: whatever is already above the browser (its menus,
  // another program's window, a notification) stays above the overlay. Does nothing when it is already above.
  // A press of a mouse button lifts the browser over the overlay, and the reader comes by here once a round: the marks were
  // gone for 31 to 527 ms at the start of every drag of the scrollbar. So the look at the pixels asks again (Again).
  // Lifts: not in an inbox outside Firefox, which is followed as in 1.23.5.
  public static volatile bool Lifts = true;
  static IntPtr lastOverlay, lastBrowser;
  public static void Again() { Above(lastOverlay, lastBrowser); }
  public static bool Above(IntPtr overlay, IntPtr browser) {
    lastOverlay = overlay; lastBrowser = browser;
    if (overlay == IntPtr.Zero || browser == IntPtr.Zero) return false;
    IntPtr w = GetWindow(browser, 3);
    for (int n = 0; w != IntPtr.Zero && n < 400; n++) { if (w == overlay) return false; w = GetWindow(w, 3); }
    IntPtr prev = GetWindow(browser, 3);
    // Below a topmost window would make the overlay topmost too: then it goes to the top of the ordinary windows.
    IntPtr after = (prev == IntPtr.Zero || (GetWindowLong(prev, -20) & 0x8) != 0) ? IntPtr.Zero : prev;
    // 0x4000: asked, not waited for. The overlay's own program may be busy, and the pixels are looked at by this thread.
    return SetWindowPos(overlay, after, 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x200 | (Lifts ? 0x4000u : 0u));
  }
  // Where the pointer is, in the same screen pixels UI Automation uses (hover a link: the link under it).
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetPhysicalCursorPos(out PT p);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  // "Get me out of this page" (the tech-support scam shield): ask the browser window to close, as its own close
  // button does, and say whether it went within a few seconds. A page can hold it open with a "Leave site?" prompt.
  public static bool Close(IntPtr h) {
    if (h == IntPtr.Zero || !IsWindow(h)) return false;
    PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero);
    for (int i = 0; i < 25 && IsWindow(h); i++) System.Threading.Thread.Sleep(100);
    return !IsWindow(h);
  }
}

// The mouse wheel, the moment it turns, so marks can move with the page's own smooth scroll instead of waiting for
// the browser to report where its links went (only a few times a second). Raw input: Windows hands a copy of each
// wheel movement to a hidden window here; nothing is intercepted or held up, the keyboard is never read, and
// nothing is sent unless Enabled (a results page with marks is in front).
public class Wheel : System.Windows.Forms.NativeWindow {
  [StructLayout(LayoutKind.Sequential)] struct RAWINPUTDEVICE { public ushort UsagePage; public ushort Usage; public uint Flags; public IntPtr Target; }
  [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] devices, uint count, uint size);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr raw, uint command, IntPtr data, ref uint size, uint headerSize);
  public static volatile bool Enabled;
  public static volatile bool Registered;   // Windows is sending the mouse now (only while a browser page is in front)
  public static int Seen;                   // raw input messages seen, sent or not (for the log)
  public static int Msgs;                   // any message at all: tells a dead window from a quiet mouse
  public static volatile int LastWheel = Environment.TickCount - 1000;   // when the wheel last turned (TickCount), so the page's place is confirmed after
  static bool started;
  // Held here for the life of the process, so the window cannot be collected once the thread is inside
  // Application.Run and nothing else refers to it.
  static Wheel instance;
  static System.Windows.Forms.Timer sync;
  public static void Start() {
    if (started) return;
    started = true;
    var t = new System.Threading.Thread(() => {
      var w = new Wheel();
      instance = w;
      var cp = new System.Windows.Forms.CreateParams();
      cp.Parent = new IntPtr(-3);   // a message-only window: never shown
      w.CreateHandle(cp);
      // Windows is asked for the mouse only while a browser page is in front, and told to stop the moment it is not: a
      // gaming mouse reports thousands of times a second, and every report would wake this process during a game.
      trail = new System.Windows.Forms.Timer();
      trail.Interval = 35;
      trail.Tick += (s, e) => { trail.Stop(); Moved(true); };
      sync = new System.Windows.Forms.Timer();
      sync.Interval = 200;
      sync.Tick += (s, e) => w.Sync();
      sync.Start();
      System.Windows.Forms.Application.Run();
    });
    t.IsBackground = true;
    t.SetApartmentState(System.Threading.ApartmentState.STA);
    t.Start();
  }
  void Sync() {
    bool want = Enabled || watching;
    if (want == Registered) return;
    // The mouse, and a precision touchpad (its scrolling never arrives as a wheel): only that fingers are on it, which
    // wakes the page follower (Glide). Neither is held up; the keyboard is never asked for.
    var d = new RAWINPUTDEVICE[2];
    d[0].UsagePage = 1; d[0].Usage = 2;
    d[1].UsagePage = 0x0D; d[1].Usage = 0x05;
    // On: even when this window is not in front (RIDEV_INPUTSINK). Off: RIDEV_REMOVE, no window.
    for (int i = 0; i < 2; i++) { if (want) { d[i].Flags = 0x100; d[i].Target = Handle; } else { d[i].Flags = 0x1; d[i].Target = IntPtr.Zero; } }
    if (RegisterRawInputDevices(d, 2, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)))) Registered = want;
    // A touchpad-less machine refuses the pair on some versions: the mouse alone, as before.
    else if (RegisterRawInputDevices(new[] { d[0] }, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)))) Registered = want;
  }
  // Where the wheel turns the page: the message list, or the results page, with its scrollbar. Turned over something else (a
  // reading pane, another window) it moves that, and the marks ran up to 93 px with it until 1.23.2. The pointer's place
  // is compared here and goes nowhere. No box yet: everywhere.
  static readonly object over = new object(); static int x0, y0, x1, y1;
  public static void Over(int x, int y, int w, int h) { lock (over) { x0 = x; y0 = y; x1 = w > 0 ? x + w + 24 : x; y1 = y + h; } }
  public static bool Turns(int x, int y) { lock (over) { return x1 <= x0 || x >= x0 && x < x1 && y >= y0 && y < y1; } }
  static bool Turns() { SW.PT p; return !SW.GetPhysicalCursorPos(out p) || Turns(p.X, p.Y); }
  // The scrollbar of that page or list. Only a press on it is followed: text selected past the lower edge scrolls the page
  // the same way, and scam marks ran onto honest results with it (1.23.2, before it was released). Not placed: nothing is.
  static int b0, c0, b1, c1;
  public static void Bar(int x, int y, int w, int h) { lock (over) { b0 = x; c0 = y; b1 = x + w; c1 = y + h; } }
  public static bool OnBar(int x, int y) { lock (over) { return x >= b0 && x < b1 && y >= c0 && y < c1; } }
  [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  // How wide Windows draws a scrollbar on that window's screen.
  public static int BarWide(IntPtr h) { try { int w = GetSystemMetricsForDpi(2, GetDpiForWindow(h)); return w > 0 ? w : 17; } catch { return 17; } }
  static bool held;   // a mouse button is down: dragging the scrollbar or a selection moves the page too
  // Where the pointer is while the left button is held, for a dragged scrollbar: the page follows it by a fixed ratio, so
  // the marks know the page's place before any picture of it (scroll-model.js grab). Only while marks are on screen, only
  // within the app, and never kept. Asked of Windows: the mouse's own numbers are from before its acceleration.
  static bool pulling; static int pullX, pullY; static long pullAt;
  static void Pull(bool down) { SW.PT p; if (SW.GetPhysicalCursorPos(out p)) Pull(down, p); }
  static void Pull(bool down, SW.PT p) {
    long now = System.Diagnostics.Stopwatch.GetTimestamp();
    if (!pulling && (!down || !OnBar(p.X, p.Y))) return;
    // A fast mouse reports a thousand times a second: every 4 ms is plenty.
    if (pulling && down && (p.X == pullX && p.Y == pullY || now - pullAt < System.Diagnostics.Stopwatch.Frequency / 250)) return;
    if (pulling && p.Y < pullY) Glide.Up();
    pulling = down; pullX = p.X; pullY = p.Y; pullAt = now;
    Console.Out.WriteLine("{\"grab\":[" + p.X + "," + p.Y + "],\"t\":" + SW.Now() + (down ? "" : ",\"up\":1") + "}"); Console.Out.Flush();
  }
  // Where the pointer is over the page area, for the marks' cards and the island (overlay.js pointer). Until 1.25 Electron
  // told the overlay, by a hook on the main process's thread: every time that process was busy, Windows held up each
  // movement and each turn of the wheel on the whole computer by 300 ms (run 53111751451). Raw input holds nobody up.
  // Looked at only when the mouse reports a movement, 30 times a second at most and once more when it stops; within the app, never kept.
  static volatile bool watching; static int a0, d0, a1, d1;
  static System.Windows.Forms.Timer trail;
  static long lookedAt; static int atX = int.MinValue, atY; static bool inside;
  public static void Area(int x, int y, int w, int h) { lock (over) { a0 = x; d0 = y; a1 = x + w; d1 = y + h; } watching = w > 0; }
  static void Moved(bool last) {
    if (!watching) return;
    long now = System.Diagnostics.Stopwatch.GetTimestamp();
    // Always once more: the word of a movement can come before Windows has moved the pointer.
    if (!last) { trail.Start(); if (now - lookedAt < System.Diagnostics.Stopwatch.Frequency / 30) return; }
    lookedAt = now;
    SW.PT p;
    if (!SW.GetPhysicalCursorPos(out p) || p.X == atX && p.Y == atY) return;
    atX = p.X; atY = p.Y;
    bool on; lock (over) { on = p.X >= a0 && p.X < a1 && p.Y >= d0 && p.Y < d1; }
    if (on || inside) { Console.Out.WriteLine(on ? "{\"mouse\":[" + p.X + "," + p.Y + "]}" : "{\"mouse\":null}"); Console.Out.Flush(); }
    inside = on;
  }
  protected override void WndProc(ref System.Windows.Forms.Message m) {
    System.Threading.Interlocked.Increment(ref Msgs);
    if (m.Msg == 0x00FF) { System.Threading.Interlocked.Increment(ref Seen); Moved(false); }
    if (m.Msg == 0x00FF && Enabled) {
      uint header = (uint)(8 + 2 * IntPtr.Size);
      uint size = 0;
      GetRawInputData(m.LParam, 0x10000003, IntPtr.Zero, ref size, header);
      if (size > 0 && size < 1024) {
        IntPtr buf = Marshal.AllocHGlobal((int)size);
        try {
          int kind = GetRawInputData(m.LParam, 0x10000003, buf, ref size, header) == size ? Marshal.ReadInt32(buf) : -1;
          // A touchpad (RIM_TYPEHID): fingers on it may be scrolling the page.
          if (kind == 2) Glide.Poke(450);
          if (kind == 0) {
            ushort flags = (ushort)Marshal.ReadInt16(buf, (int)header + 4);
            if ((flags & 0x0001) != 0 || (flags & 0x0004) != 0 || (flags & 0x0010) != 0) held = true;
            if ((flags & 0x0002) != 0 || (flags & 0x0008) != 0 || (flags & 0x0020) != 0) held = false;
            if (held) Glide.Poke(300);
            if ((flags & 0x0001) != 0 || pulling) Pull((flags & 0x0002) == 0);
            if ((flags & 0x0400) != 0 && Turns()) {
              short delta = Marshal.ReadInt16(buf, (int)header + 6);
              LastWheel = Environment.TickCount;
              Glide.Poke(700);
              if (delta > 0) Glide.Up();
              Console.Out.WriteLine("{\"wheel\":" + delta + ",\"t\":" + SW.Now() + "}");
              Console.Out.Flush();
            }
          }
        } finally { Marshal.FreeHGlobal(buf); }
      }
    }
    base.WndProc(ref m);
  }
}

// The page itself, followed by its pixels while it scrolls: a narrow band of the results' own text is copied from the
// screen about 60 times a second and compared with the last copy to see how far it moved. That is the page's real
// movement a frame after it happens, whatever moved it (a wheel's smooth scroll, a touchpad, the scrollbar), where the
// browser itself says where its links went only every 150-300 ms. Only while something is scrolling (Poke), only the
// band (Region), and nothing is kept: each copy is reduced to one brightness number per row and dropped.
public class Glide {
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
  [DllImport("winmm.dll")] static extern uint timeEndPeriod(uint ms);
  // Off (no results page in front), the thread waits without waking; switched on, it starts looking at once.
  static volatile bool enabled;
  public static bool Enabled { get { return enabled; } set { bool was = enabled; enabled = value; if (value && !was) wake.Set(); } }
  public static volatile int Until = Environment.TickCount;
  static int rx, ry, rw, rh;
  // The rows of the screen the page's search box stands in, and the same in the band: they are left out of every copy, so
  // nothing typed there is ever looked at. Known whenever the page is read at rest; none while the box is out of view.
  static int boxTop, boxEnd; static int hole0, hole1;
  // whole: the page has drawn its box anew and it is not found yet, so the bar it stands in is left out whole. The pixels
  // cannot tell where such a bar ends, or that it went: it counts as standing until the page is read again (Learn).
  static bool boxBar; static volatile bool holeBar;
  public static void Without(int top, int end) { Without(top, end, false); }
  public static void Without(int top, int end, bool whole) { lock (gate) { boxTop = top; boxEnd = end; boxBar = whole; } }
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr to, int x, int y, int w, int h, IntPtr from, int fx, int fy, uint how);
  [DllImport("gdi32.dll")] static extern int ExcludeClipRect(IntPtr dc, int left, int top, int right, int bottom);
  // One copy, not one above the box and one below: each waits for the next picture of the screen.
  public static void Copy(System.Drawing.Graphics to, IntPtr from, int x, int y, int w, int h, int without, int end) {
    IntPtr dc = to.GetHdc();
    try {
      if (end > without) ExcludeClipRect(dc, 0, without, w, end);
      if (!BitBlt(dc, 0, 0, w, h, from, x, y, 0x00CC0020)) throw new System.ComponentModel.Win32Exception();
    } finally { to.ReleaseHdc(dc); }
  }
  static readonly object gate = new object();
  static bool started;
  public static int Sent;   // movements reported (for the log)
  // The page's position: one running count that never starts again. Everything said about movement is said as a place on
  // it, and every read of the page's links is stamped with the place it was read at (the reader's PageAt), so a read in
  // the middle of a scroll can neither count a movement twice nor lose one. The pixels move it here; the browser's own
  // positions correct it once the page rests (Right).
  static int total;
  public static int Total { get { return System.Threading.Thread.VolatileRead(ref total); } }
  public static volatile int LastMove = Environment.TickCount - 1000;
  // Put right further up than was counted, the way up is still to come: taken for it, the next wheel up was not cut for, and
  // a mark lay on the bar that came back (run 52165289484).
  public static void Right(int p) { headAt += p - Total; if (p > Total + 2) { Up(); upSeen = false; } word = wordWas = p; fresh = lost; System.Threading.Interlocked.Add(ref total, p - Total); lone = false; lost = false; doubt = false; jumps = 0; }
  // Nobody has touched the mouse or keyboard for a while and the page has not moved (the reader decides): nothing can
  // scroll it, so the band is looked at once a second. A wheel turning (Poke) wakes the look at once.
  public static volatile bool Quiet;
  static readonly System.Threading.AutoResetEvent wake = new System.Threading.AutoResetEvent(false);
  // A movement that no wheel, touchpad or mouse button came before, nor the browser's own positions since: a page
  // repainting itself in place (a new row, a banner) looks the same to the pixels as a scroll, and so does the
  // keyboard. Such a run is reported as unconfirmed ("lone") until the browser's own positions move too (Real) or the
  // reader has looked (Right): the marks step aside instead of riding the pixels onto other rows (scam masks on honest
  // emails, until 1.21.1). A wheel turned afterwards does not make an unexplained movement a true one.
  static volatile bool lone;
  // The page moved further than the band can line up: the count is short by an unknown distance until an older copy
  // lines up after all, or the reader puts it right.
  static volatile bool lost;
  // The browser says the page stands somewhere else than was counted (Doubted): marks step aside until the two agree, or the
  // reader puts the count right.
  static volatile bool doubt;
  public static bool Doubt { get { return doubt; } set { if (value == doubt) return; doubt = value; if (value) Say(0); } }
  // Pictures came that could not be lined up, so the count is where the page was before them.
  public static bool Behind { get { return lost || unsureAt != 0; } }
  public static bool Unsure { get { return lone || lost || doubt; } }
  // With Windows' animation effects off, Page Down moves the page a whole step between two pictures: too far to line up,
  // but the band changed once and then stood. How often it has changed since the page was lost, and when last.
  // Where the browser last said the page is (the reader's Word), and what it said before the last picture from before the
  // jump was looked at: only another word than that can be about the jump. The word comes first at times, up to 62 ms before
  // the first picture of the jump (runs 51690973400 and 51690985691): one that new is no old word yet.
  static volatile int word, wordWas, wordAt = Environment.TickCount - 1000, said;
  public static int Word { get { return word; } set { if (value == word) return; wordWas = word; wordAt = Environment.TickCount; word = value; } }
  static int Old() { return Environment.TickCount - wordAt > 100 ? word : wordWas; }
  public static bool News { get { return Math.Abs(Word - said) > 2; } }
  static int[] seen; static volatile int jumps; static volatile int jumpAt; static volatile bool fresh;
  public static bool OneJump { get { return lost && !lone && jumps == 1 && Environment.TickCount - jumpAt >= 60; } }
  static volatile int cause = Environment.TickCount;   // until when a movement has something behind it (TickCount)
  public static void Poke(int ms) { cause = Environment.TickCount + ms; Watch(ms); }
  // The browser says its links are at this place on the count now. That explains a run it agrees with, and no other: a word
  // about a scroll that began within 90 ms of a repaint ended the doubt about the repaint too, and the marks came back
  // 40 px off until the page rested.
  public static void Real(int at) {
    if (Math.Abs(at - Total) <= 2) lone = false;
    Poke(450);
  }
  static void Watch(int ms) { int u = Environment.TickCount + ms; if (u - Until > 0) Until = u; if (System.Threading.Thread.CurrentThread != self) wake.Set(); }
  static System.Threading.Thread self;   // the one that looks: it wakes nobody by asking for more time, or it never waits
  public static void Region(int x, int y, int w, int h) { lock (gate) { rx = x; ry = y; rw = Math.Max(0, w); rh = Math.Max(0, h); } }
  // Where the page shows from: the lower edge of the bar that stays at its top, as a row of the screen; -1 when nothing has
  // moved yet to tell it by, or when it is not to be learned (a message list has its own box). A bar that comes or grows
  // counts at once; one that goes, when two copies in a row say so: a mark a frame late is better than one over the bar.
  static volatile int bar = -1; static int less; static volatile bool learn;
  public static int Top { get { int b = bar, k = keep; return !learn || b < 0 && k <= atY ? -1 : Math.Max(atY + Math.Max(b, 0), k); } }
  // Nothing of ours over the bar: what is told above comes a picture or two after the bar does, and says no bar while one
  // slides away or a header scrolls up to where it sticks (8 to 20 pictures a glue run with marks over the search box).
  // So the marks are cut at once where the bar can be, and let up again late. keep: that edge, a row of the screen.
  // stays: the edge of the tallest bar that has stood while this page moved. lowAt: since when the pixels tell less.
  static volatile int keep, stays, lowAt; static int told; static volatile bool upSeen;
  // headEnd: where the bar ended when the browser last said so, with the page at headAt. A header goes up with the page from
  // there: what is left of it ends at Head. A step that did not show it going counts for nothing (headAt goes along).
  // restMove: the last movement before that word.
  static volatile int headEnd, headAt, restMove;
  static int Head() { return Math.Min(headEnd, headEnd - headAt + Total); }
  // A bar slides away in 200 ms (the glue page's, as most), and the first picture of that is told at once.
  const int LATE = 300;
  // The page is going up, or a wheel says it will: a bar that hides on the way down comes back now, over the results.
  // Once for each way up: where none came, the marks under its place are not taken away again at the next notch.
  public static void Up() {
    int top = stays > atY ? stays : Head() > atY ? headEnd : 0;
    if (upSeen || !learn || top <= atY) return;
    upSeen = true;

    if (keep >= top) return;
    int was = Top; keep = top; lowAt = Environment.TickCount | 1; SayTop(was);
  }
  // Told by the browser at rest: the bar ends here, or there is none on the screen (0).
  // Said at once: the read that found it says nothing where the results stand as before, and the first pixels of the next
  // scroll were not cut (2 pictures in run 52022376772, 1 in 52022415283).
  // The same bar at rest with the page more than its height away stands or comes back: no header does. Not seen to stand by
  // the pixels, it was not cut for at the turn of the wheel (runs 52028202167, 52029110534 and 52031798553). Every height keeps
  // the place it was first told at: asked half way in, the bar was told as 89, and 149 before it was forgotten (runs
  // 52034895320 and 52046979859).
  static readonly System.Collections.Generic.Dictionary<int, int> rested = new System.Collections.Generic.Dictionary<int, int>();
  // And a lower one takes the place of the one that stood only when it is told twice in a row (a page zoomed out): that 89
  // was the edge the marks were cut at from then on, with the bar on its way to 149 (runs 52050050947 and 52050091992).
  // One that grew since the last word, with the page where it was, was half way in then: that height is no bar's. (One of 64 was told
  // as 26 twice, then stood at 26 for good, and a mark lay on it as it came back; a run of 48aca6a.)
  static int lastRest, restAt;
  public static void Rests(int bottom) { Rests(bottom, 9999); }
  // tall: how high the browser says the bar is, wherever it says it is. Firefox says of one that sticks that it has gone.
  public static void Rests(int bottom, int tall) {
    int was = Top; keep = headEnd = bottom; lowAt = 0; headAt = Total; restMove = LastMove;
    if (bottom > atY) {
      if (lastRest > atY && bottom > lastRest && Math.Abs(Total - restAt) <= 2) { rested.Remove(lastRest); if (stays == lastRest) stays = bottom; }
      int at; bool known = rested.TryGetValue(bottom, out at);
      if (bottom < stays && bottom == lastRest || known && Math.Abs(Total - at) > bottom - atY && bottom > stays) stays = bottom;
      if (!known) rested[bottom] = Total;
    }
    lastRest = bottom; restAt = Total;
    // Taller by the pixels than the browser's bar is and than any that stood: a torn copy, whose upper part was still of the
    // last picture. Nothing else says so while the page rests, and results in full view had no mark (2.4 s in run 52050078771).
    // Not by where the browser says it ends: a bar of 73 was let go, and a mark lay on it (7 pictures in run 52168454346).
    int most = Math.Max(Math.Max(bottom, stays), atY + tall);
    if (bar > most - atY) { bar = most - atY; less = 0; if (whole > most) whole = most > atY ? most : -1; }
    if (bottom <= atY) Calm();
    SayTop(was);
  }
  // Told by the browser in the middle of the page, where no bar at the top can be: Firefox says it of one that sticks. So it
  // is where it has stood. Untold, the first pictures of a scroll from the page's top were not cut (run 52047020068).
  // But no lower than the bar the pixels show: of a header of 139 only 73 stick, and a result between the two had no mark for
  // as long as the page stood (2.3 to 5.2 s in five runs of five). What has stood is kept for the way up to the page's top.
  // Nor lower than what was told twice in a row: the last copy of a scroll up can be torn, and nothing after it puts it right (a
  // bar of 73 told as 120 and taken for one of 151 coming back: a result without its mark for 2.3 s, run 52185505731). Not where
  // that was no bar at all: one still coming in as the page stops is told once.
  // The same where the browser says the header has gone (73 told as 185, a scam's result without its mark for 2.6 s, run
  // 52190260961).
  static volatile int stood;
  static void Calm() { if (stood > 0 && bar > stood) { bar = stood; less = 0; } }
  public static void Astray() {
    if (stays <= atY) return;
    int was = Top;
    Calm();
    keep = headEnd = bar > 0 ? Math.Min(stays, atY + bar) : stays; lowAt = 0; headAt = Total; restMove = LastMove; upSeen = false;
    SayTop(was);
  }
  static void Hold(int rows) {
    int row = atY + rows;
    // It stood twice at the same height, or as tall as the page's own header.
    if (rows == told) stood = rows;
    if (rows > 0 && row > stays && (rows == told || Math.Abs(row - whole) <= 8)) stays = row;
    told = rows;
    if (stays > atY && row >= stays - 8) { keep = stays; lowAt = 0; upSeen = false; }
    else if (keep > atY && lowAt == 0) lowAt = Environment.TickCount | 1;
  }
  // At every look: has less been told for long enough? A header nobody has seen stick yet can still do so until the page
  // has gone its whole height; once the page stands, the marks are cut at what is left of it, and no lower.
  static void LetUp() {
    int now = Environment.TickCount, left = 0;
    // Not while the copies cannot say where the bar ends (told -1): a header that had just stuck was last told as the 10 px it
    // had on its way, and marks lay on it (6 pictures of run 52193533529). The read at rest says it soon.
    // Where no header is found that read says nothing: 1.5 s after the last movement the cut ends by itself.
    bool late = lowAt != 0 && now - lowAt >= LATE && (told >= 0 || now - LastMove >= 1500);
    // A wheel up that moved nothing, or the page put right: it stands where the browser last said, bar and all. Let go whole,
    // the marks lay on a bar in full view at the next step (3 pictures of run 52168471321).
    if (stays > atY && LastMove == restMove) left = headEnd;
    if (stays <= atY && Head() > atY) { left = Head(); late = keep < left || now - LastMove >= LATE && (lowAt == 0 || late); }
    if (!late || keep == left) return;
    int was = Top; keep = left; lowAt = 0; SayTop(was);
  }
  static void SayTop(int was) { if (Top != was) { Console.Out.WriteLine("{\"px\":{\"top\":" + Math.Max(Top, atY) + "}}"); Console.Out.Flush(); } }
  // A bar that comes back slides in over several pictures. It counts as whole from the first of them: taken only as far as
  // it had come, a mark lay on it all the way in (9 pictures of a scroll up in runs 51665663974 and 51665674131).
  // Kept as a row of the screen: it is told before the band has its place, and counted from the band's top it came out as
  // tall as everything above the page on a session's first results page (until 1.23.2).
  static volatile int whole = -1; static int was = 0;
  // Told at every read of a page at rest: a header that shrinks to a bar as the page leaves its top is no taller than that
  // when it is next asked.
  public static void Whole(int bottom) { whole = bottom; }
  public static void NewPage(bool learnBar) { veil = Environment.TickCount + (learnBar ? 2500 : 0); doubt = false; bar = -1; less = 0; whole = -1; was = 0; keep = 0; stays = 0; headEnd = 0; lowAt = 0; told = 0; stood = 0; rested.Clear(); lastRest = 0; upSeen = false; learn = learnBar; Without(0, 0); Wheel.Over(0, 0, 0, 0); Wheel.Bar(0, 0, 0, 0); }
  // up: the page is on its way up, which is when a bar comes back. On the way down the first look at a bar is only the first
  // look: Google's header is 139 px at the page's top and a bar of 73 px from the first notch on.
  public static void Learn(int rows, bool jumped, bool up) {
    if (holeBar && rows < hole1) rows = hole1;
    if (rows < 0) told = -1;
    if (rows < 0 || rows < bar && jumped) return;
    if (!jumped) Hold(rows);
    bool coming = up && rows >= was + 3;   // the first picture of one: 4 rows in run 52028202167, and the next was told when it stood
    // A bar that stands is not coming: 84 of its 73, told in a torn copy, made it the whole header of 139, and a result in full
    // view had no mark for 0.85 s (run 52200146568).
    if (stood > 0 && Math.Abs(was - stood) <= 2) coming = false;
    was = rows;
    int full = whole - atY;
    if (rows < full && (coming || rows >= full - 8)) rows = full;
    if (rows >= bar || ++less >= 2) { bar = rows; less = 0; }
    if (bar > 0 && bar > full) whole = atY + bar;
  }
  public static void Start() {
    if (started) return;
    started = true;
    var t = new System.Threading.Thread(Run);
    t.IsBackground = true;
    t.Priority = System.Threading.ThreadPriority.AboveNormal;
    t.Start();
  }
  // Windows makes a copy of the screen wait for the next picture: what it holds was shown when it returns, not when it was
  // asked for. Timed before the copy, every place was newer than said, and the marks ran that far ahead of a fast page
  // (13 to 70 px in run 51660024408).
  static int[] Profile(System.Drawing.Bitmap bmp, System.Drawing.Graphics g, int x, int y, int w, int h) {
    long before = System.Diagnostics.Stopwatch.GetTimestamp();
    IntPtr screen = GetDC(IntPtr.Zero);
    try { Copy(g, screen, x, y, w, h, hole0, hole1); } finally { ReleaseDC(IntPtr.Zero, screen); }
    copied = SW.Now(); took = (int)((System.Diagnostics.Stopwatch.GetTimestamp() - before) * 1000 / System.Diagnostics.Stopwatch.Frequency);
    var data = bmp.LockBits(new System.Drawing.Rectangle(0, 0, w, h), System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
    var p = new int[h];
    try {
      var row = new int[w];
      for (int i = 0; i < h; i++) {
        Marshal.Copy(data.Scan0 + i * data.Stride, row, 0, w);
        int s = 0;
        for (int j = 0; j < w; j += 2) { int c = row[j]; s += ((c >> 16) & 255) * 3 + ((c >> 8) & 255) * 6 + (c & 255); }
        p[i] = s;
      }
    } finally { bmp.UnlockBits(data); }
    // The rows left out are no black bar: as bright as the row beside them.
    for (int i = hole0; i < hole1; i++) p[i] = p[hole0 > 0 ? hole0 - 1 : Math.Min(hole1, h - 1)];
    return p;
  }
  static double Diff(int[] a, int[] b, int from, int to) { long d = 0; for (int i = from; i < to; i++) d += Math.Abs(a[i] - b[i]); return (double)d / (to - from); }
  // Did the band change a lot, and has it detail to have changed (not a blank page edge)? The same two tests Shift starts
  // with. A half that stayed as it was says the page did not move: something on it did (a picture, a video).
  static bool Changed(int[] a, int[] b) {
    int n = Math.Min(a.Length, b.Length);
    if (n < 80) return false;
    if (Diff(a, b, 0, n / 2) < 40 || Diff(a, b, n / 2, n) < 40) return false;
    long lo = long.MaxValue, hi = 0; for (int i = 0; i < n; i += 4) { lo = Math.Min(lo, a[i]); hi = Math.Max(hi, a[i]); }
    return hi - lo >= 600;
  }
  // How far the band moved between two copies: the shift that lines them up best, if one clearly does.
  public static int Shift(int[] a, int[] b, int max, out bool sure) {
    sure = false;
    int n = Math.Min(a.Length, b.Length);
    if (n < 80) return 0;
    double base0 = Diff(a, b, 0, n);
    // Nothing changed (or only a little: a cursor blinking): still.
    if (base0 < 40) { sure = true; return 0; }
    // A band without detail (blank page edge) cannot be lined up.
    long lo = long.MaxValue, hi = 0; for (int i = 0; i < n; i += 4) { lo = Math.Min(lo, a[i]); hi = Math.Max(hi, a[i]); }
    if (hi - lo < 600) return 0;
    // Judged below the top third: a bar that stays there, comes or goes says nothing about how the page moved.
    double best = double.MaxValue; int at = 0, third = n * 3 / 10;
    for (int s = -max; s <= max; s++) {
      if (s == 0) continue;
      int from = Math.Max(third, -s), to = Math.Min(n, n - s);
      if (to - from < n / 5) continue;
      long sum = 0;
      for (int i = from; i < to; i++) { sum += Math.Abs(b[i] - a[i + s]); if (sum > best * (to - from)) break; }
      double v = (double)sum / (to - from);
      if (v < best) { best = v; at = s; }
    }
    // Clearly the page moving, not something on it changing (a video, an image loading in): the shifted copy must line
    // up far better than the unmoved one, over the same rows.
    int start = Math.Max(third, -at), end = Math.Min(n, n - at);
    if (at == 0 || best >= Diff(a, b, start, end) * 0.35) return 0;
    // And not other lines of text or other emails that only keep the same spacing (a jump of a whole page looks like a
    // small step that way): of the rows that changed, most must be found again, the same, where the shift puts them. A
    // bar that stays put has no changed rows and does not count. In run 51490622530 every true scroll found 91% or more,
    // and the one false one (Google, Page Down) 63%.
    long near = 60 + (hi - lo) / 50; int changed = 0, again = 0;
    for (int i = start; i < end; i++) if ((i + at < hole0 || i + at >= hole1) && Math.Abs(b[i] - a[i]) > near) { changed++; if (Math.Abs(b[i] - a[i + at]) <= near) again++; }
    if (again < changed * 0.8) return 0;
    sure = true; return at;
  }
  // For the end-to-end run alone (the app was started with its trace on): what made the bar's edge change, with the rows
  // it was told by, so a wrong one can be replayed. Otherwise nothing is written.
  public static readonly bool Trace = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SENTINEL_OVERLAY_TRACE"));
  public static void Note(string what) { if (Trace) { Console.Out.WriteLine("{\"note\":\"" + what + "\"}"); Console.Out.Flush(); } }
  // And where the reader's processor time went while the page rested: the loop's own thread by part, the pixels' thread, all
  // threads together. In millions of cycles, which a faster machine does not change.
  [DllImport("kernel32.dll")] static extern bool QueryThreadCycleTime(IntPtr thread, out ulong cycles);
  [DllImport("kernel32.dll")] static extern bool QueryProcessCycleTime(IntPtr process, out ulong cycles);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  static ulong markAt, allAt, lookSpent, lookAt; static readonly ulong[] spent = new ulong[9]; static readonly int[] times = new int[9]; static int looks, looksAt, partAt;
  static readonly string[] names = { "follow", "page", "due", "read", "other", "find", "box", "links", "ahead" };
  // A part that took over half a second says so: the browser did not answer it (for 9.5 s in one run). Following waits by itself, 5 s at most.
  public static void Mark(int part) {
    if (!Trace) return;
    int now = Environment.TickCount, ms = now - partAt; if (partAt != 0 && ms > (part == 0 ? 5500 : 500)) Note("slow " + SW.Now() + " " + names[part] + " " + ms + " ms"); partAt = now;
    ulong c; QueryThreadCycleTime(GetCurrentThread(), out c); if (markAt != 0) { spent[part] += c - markAt; times[part]++; } markAt = c;
  }
  public static void Rested(bool starts) {
    if (!Trace) return;
    ulong all; QueryProcessCycleTime(GetCurrentProcess(), out all);
    if (!starts && allAt != 0) {
      var s = "rest " + SW.Now() + " all " + (all - allAt) / 1000000 + " pixels " + (lookSpent - lookAt) / 1000000 + "/" + (looks - looksAt);
      for (int i = 0; i < 9; i++) s += " " + names[i] + " " + spent[i] / 1000000 + "/" + times[i];
      Note(s);
    }
    allAt = all; lookAt = lookSpent; looksAt = looks; Array.Clear(spent, 0, 9); Array.Clear(times, 0, 9);
  }
  static void Edge(int[] a, int[] b, int s, bool jumped) {
    int rows = Bar(a, b, s), old = bar;
    Learn(rows, jumped, s < 0);
    if (!Trace || bar == old) return;
    int n = Math.Min(Math.Min(a.Length, b.Length), a.Length * 3 / 10 + Math.Abs(s) + 1);
    var pa = new int[n]; var pb = new int[n]; Array.Copy(a, pa, n); Array.Copy(b, pb, n);
    Note("bar " + SW.Now() + " " + old + ">" + bar + " told " + rows + " moved " + s + " at " + atY + " whole " + whole + " out " + hole0 + "-" + hole1 + (holeBar ? " all" : "") + " of " + a.Length + " a " + string.Join(",", pa) + " b " + string.Join(",", pb));
  }
  // How many rows at the top of the band belong to a bar that stays there while the page scrolls under it: 0 for none,
  // -1 when these two copies cannot say. moved: how far the page went between them (Shift), 0 when it jumped too far to
  // tell. A row of the page is found again where the movement puts it; a bar's is not. After a jump, a bar is the rows
  // that stayed as they were above the first that changed. Never more than a third of the band.
  static bool Out(int i) { return i >= hole0 && i < hole1; }
  public static int Bar(int[] a, int[] b, int moved) {
    int n = Math.Min(a.Length, b.Length), third = n * 3 / 10, edge = 0;
    long lo = long.MaxValue, hi = 0; for (int i = 0; i < n; i += 4) { lo = Math.Min(lo, b[i]); hi = Math.Max(hi, b[i]); }
    long near = 60 + (hi - lo) / 50;
    if (moved != 0) {
      if (Math.Abs(moved) > n / 4) return -1;
      // Scrolling up, the rows just under the bar come out from behind it and are not found again either: as many as the
      // page moved, and they are not the bar's.
      int up = Math.Max(0, -moved);
      for (int i = up, last = up; i < third + up; i++) {
        if (Out(i) || Out(i + moved)) {
          // One of the two was not looked at. Told the other way round: a bar's row stood still, and is not where the page
          // went. (The header stuck 66 px higher than the box was left out at, and hid the bar's edge: marks drew over it.)
          int k = i - up, q = moved > 0 ? k - moved : k - up;
          // A row of a bar that has stood stays its row while it stands still: a bar of 73 was told as 37, 33 and 18 where
          // Firefox had said the box was at 113, and the marks were let up over it (run 52047007017).
          if (Out(k) || Out(q) || q < 0) { last = i; if (k < stays - atY && !Out(k) && Math.Abs(b[k] - a[k]) <= near) edge = k + 1; continue; }
          if (Math.Abs(b[k] - a[k]) > near || Math.Abs(moved > 0 ? b[q] - a[k] : a[q] - b[k]) <= near) continue;
        }
        else if (Math.Abs(b[i] - a[i + moved]) <= near) continue;
        if (i - last > 40) break;   // far below the last: something on the page, not the bar
        last = i; edge = i + 1 - up;
      }
      // All the way down to where the search ends: no bar, but a torn copy, whose upper part is of another picture and has gone
      // another way. A bar of 73 was 185 and 190 that way in the last pictures of a scroll, and the scam's result under it had no
      // mark for 2.6 s (runs 52190260961 and 52193519535).
      return edge >= third - 8 || Torn(a, b, moved, edge) ? -1 : edge;
    }
    int first = 0; while (first < n && Math.Abs(b[first] - a[first]) <= near) first++;
    if (first >= third || Stood(a, b, first, near)) return -1;
    for (int i = 1; i < first; i++) if (Math.Abs(b[i] - b[i - 1]) > near) edge = i + 1;
    return edge;
  }
  // Whether the page stood still between two copies that no movement lines up, and only something on it changed: a page
  // drawing part of itself again, or our own marks and sweep over it. Everything above the first change was then taken for
  // the bar, and the result in it had no mark until the page next moved (run 52007872114: 119 rows for a bar of 70; on
  // the real pages 159 to 186 rows were told that way in 3 of 11 runs). Of the rows below that are unlike the one above them, a jump leaves few as they
  // were (22% at most in 11 runs of the real pages), a change in place most.
  static long Near(int[] b) { long lo = long.MaxValue, hi = 0; for (int i = 0; i < b.Length; i += 4) { lo = Math.Min(lo, b[i]); hi = Math.Max(hi, b[i]); } return 60 + (hi - lo) / 50; }
  // Until when the opening sweep can be on the page: 1.7 s (pages/overlay-page.js sweep()), and what the app takes to begin it.
  static volatile int veil = Environment.TickCount;
  static int wentAt = Environment.TickCount - 1000;   // when two copies last showed the page moving (LastMove: also when they could not say)
  static bool Stood(int[] a, int[] b, int first, long near) {
    int rows = 0, same = 0;
    for (int i = first + 1; i < Math.Min(a.Length, b.Length); i++) {
      if (Out(i) || Out(i - 1) || Math.Abs(a[i] - a[i - 1]) <= near) continue;
      rows++; if (Math.Abs(b[i] - a[i]) <= near) same++;
    }
    return same * 2 >= rows;
  }
  // Whether the rows that would make a known bar taller are the page's own: a copy whose upper part was already of the next
  // picture (or still of the last). They are not where the page went, but all of them went the same other way, which rows
  // of a bar that stands do not. In Firefox, 12 px down and 22 above it, a bar of 134 rows was told as 190 and marks beside
  // rows in full view went (run 51709820680). With no bar known yet it may be a header on its way to where it sticks.
  // Once a bar has stood here (stays), a taller one has to stand as well: most of its further rows are where they were a
  // picture ago. In a busy Firefox a copy is torn every few pictures, and one told as a bar of 161 made every later one of
  // 190 look right: rows in full view had no mark for up to 2.7 s (run 52025252469).
  static bool Torn(int[] a, int[] b, int moved, int edge) {
    int n = Math.Min(a.Length, b.Length), from = bar, need = 12, of = 9;
    bool stood = stays > atY; if (stood) from = stays - atY;
    if (moved <= 0 && !stood || from <= 0 || edge - from < 12) return false;
    long lo = long.MaxValue, hi = 0; for (int i = 0; i < n; i += 4) { lo = Math.Min(lo, b[i]); hi = Math.Max(hi, b[i]); }
    long near = 60 + (hi - lo) / 50;
    if (stood) {
      int all = 0, still = 0;
      for (int i = from + 1; i < edge; i++) if (!Out(i) && !Out(i - 1) && Math.Abs(b[i] - b[i - 1]) > near) { all++; if (Math.Abs(b[i] - a[i]) <= near) still++; }
      return Math.Abs(moved) <= 2 || all < 3 || still * 10 < all * 8;
    }
    for (int k = 1; k <= n / 4; k++) {
      if (k == moved) continue;
      int rows = 0, found = 0;
      // Only rows unlike the one above them tell one place from another.
      for (int i = from + 1; i < edge && i + k < n; i++) {
        if (Out(i) || Out(i - 1) || Out(i + k) || Math.Abs(b[i] - b[i - 1]) <= near) continue;
        rows++; if (Math.Abs(b[i] - a[i + k]) <= near) found++;
      }
      if (rows >= need && found * 10 >= rows * of) return true;
    }
    return false;
  }
  // One look at the band: how far the page moved since the last copy it could be lined up with. A copy taken at another
  // place on the screen is no comparison (a band moved by a row once read as a scroll the page never made). A look that
  // cannot be lined up keeps the older copy, so the next one still counts the whole distance.
  // When two copies in a row last differed (TickCount): the page has stood on the screen since.
  public static volatile int Drawn = Environment.TickCount;
  static int[] prev; static int atX, atY;
  // The picture that one was lined up with, and how far the page went between the two. A torn copy (its upper part already the next
  // picture) passes for a whole one, and then nothing lines up with it but its lower part, over 250 px on: one picture's way was
  // counted twice, and all marks stood 60 to 110 px off for the rest of the scroll (Firefox, run 53124933868).
  static int[] older; static int went; static volatile int unsureAt; static bool rolled;
  static string copied;   // when the copy looked at was made: a movement is said with the time it was on the screen
  static bool adrift;     // lost already as the doubt that is on now began
  static int took;        // and how long making it took (for the trace)
  // A band of another size is compared with nothing from before, the last copy looked at included: put right after a jump
  // by the read that also made the band narrower, that copy came back and was one more jump.
  static void Anew() { prev = null; seen = null; }
  public static void Look(int[] cur, int x, int y) {
    // Put right after a jump: what is compared from now on is the page as it stood since, not as it was before.
    if (fresh) { fresh = false; if (seen != null) { prev = seen; older = null; unsureAt = 0; } }
    LetUp();
    int[] before = seen; seen = cur;
    if (before == null || before.Length != cur.Length || Diff(before, cur, 0, cur.Length) >= 40) Drawn = Environment.TickCount;
    if (prev == null || prev.Length != cur.Length || atX != x || atY != y) { if (atY != y) bar = -1; prev = cur; older = null; atX = x; atY = y; unsureAt = 0; jumps = 0; said = Old(); return; }
    int now = Environment.TickCount;
    bool caused = cause - now > 0;
    bool sure;
    int s = Shift(prev, cur, Math.Min(400, cur.Length / 2), out sure);
    int[] from = prev; int way = s;
    // So where the last one does not fit, or only far off, the one before it is asked as well.
    if (older != null && older.Length == cur.Length && (!sure || Math.Abs(s) > cur.Length / 4)) {
      bool fits; int t = Shift(older, cur, Math.Min(400, cur.Length / 2), out fits);
      if (fits && (!sure || Math.Abs(t) < Math.Abs(s))) { sure = true; from = older; way = t; s = t - went; }
    }
    if (sure && (s != 0 || from != prev)) { older = from; went = way; }
    // Our own opening sweep crosses a results page as it opens: its tint and its line change every row, and no movement lines
    // the two copies up. That is not the page jumping, for which all marks stepped aside until the sweep was over and the page
    // had rested. In the pictures of run 52824916243 a page that stood under the sweep had 60% or more of its rows as they
    // were, 5728 pairs of pictures, and one that had moved 25% at most, 635 pairs. Not in the middle of a scroll, where half
    // of a torn copy is as it was too.
    if (!sure && veil - now > 0 && now - wentAt > 300 && Stood(prev, cur, 0, Near(cur))) sure = true;
    if (sure) {
      if (s != 0) { if (s < 0) Up(); else upSeen = false; if (way != 0) Edge(from, cur, way, false); }
      bool found = lost && unsureAt != 0;
      if (found && !adrift) lost = false;
      prev = cur; unsureAt = 0; jumps = 0;
      // The page has moved since that word: however new, it is about a place before (back at the top, down a notch and a
      // jump within 100 ms: the top's word was taken for where the jump led).
      if (s != 0) wordWas = word;
      said = Old();
      if (s != 0) {
        // Content moved up by s rows: the page's links moved by -s, as the anchor reports them.
        Sent++; System.Threading.Interlocked.Add(ref total, -s); LastMove = wentAt = now;
        if (s > 0 && told != 0) headAt -= s;
        if (s < 0) LetUp();   // a header on its way back is cut for in the same picture
        // Still moving on its own after what set it going (a touchpad's glide), or with nothing behind it: watch every
        // frame for a moment more.
        if (caused) Poke(400); else { lone = true; Watch(400); }
      }
      // And once when it has stopped, so the marks are not carried on.
      if (s != 0 || found || rolled) Say(-s);
      rolled = s != 0;
    } else if (!Changed(prev, cur)) { prev = cur; older = null; if (jumps == 0) said = Old(); }
    else {
      // Lost before this doubt began, and the copy from before it let go: that this one clears up says nothing of the way missing in
      // the count. The marks came back 200 to 360 px off (Firefox, runs 53111723145 to 53111830961).
      if (unsureAt == 0) { unsureAt = now | 1; adrift = lost; }
      // Below the top third, as in Shift: the bar there, and the box left out in it, say nothing about the page.
      if (before == null || before.Length != cur.Length || Diff(before, cur, cur.Length * 3 / 10, cur.Length) >= 40) { jumps++; jumpAt = now; }
      Edge(prev, cur, 0, true);
      // The page jumped further than the band can follow (Edge moves a whole page at once on Page Down), or a frame was
      // caught half drawn. With nothing but a key behind it, or when it does not clear up within a few frames, how far
      // the page went is not known: the marks step aside until it is.
      if (caused || SW.IdleMs() < 500) {
        LastMove = now; Watch(400);
        // Nor is it known where the bar ends: 3 px, told in a torn copy just before, let the cut up, and a mark lay on a bar of 73
        // for 0.8 s once the place was put right.
        if (!lost && (!caused || now - unsureAt > 150)) { lost = true; told = -1; Say(0); }
      }
      if (now - unsureAt > 500) { prev = cur; older = null; unsureAt = 0; }
    }
  }
  static void Say(int dy) {
    Console.Out.WriteLine("{\"px\":{\"dy\":" + dy + ",\"p\":" + Total + ",\"t\":" + (copied ?? SW.Now()) + ",\"c\":" + took + (Unsure ? ",\"lone\":1" : "") + (Top >= 0 ? ",\"top\":" + Top : "") + "}}"); Console.Out.Flush();
  }
  // The quiet pace is one look a second, but the rest ends the moment anyone touches the mouse or keyboard: the page
  // can start scrolling that instant (Page Down moves it further in 200 ms than the band can follow if the first frames
  // are missed), and until 1.21.3 the first scroll after a rest was seen up to a second late, or not at all. The
  // question asked is Windows own last-input time, which holds no key and no place; one answer every 40 ms.
  static void Rest(int ms) {
    int end = Environment.TickCount + ms;
    for (int left = ms; left > 0; left = end - Environment.TickCount) {
      if (wake.WaitOne(Math.Min(40, left))) return;
      if (SW.IdleMs() < 10000) { Watch(500); Console.Out.WriteLine("{\"woke\":1}"); Console.Out.Flush(); return; }
    }
  }
  static void Run() {
    self = System.Threading.Thread.CurrentThread;
    System.Drawing.Bitmap bmp = null; System.Drawing.Graphics g = null; int bw = 0, bh = 0;
    bool fast = false;
    var clock = System.Diagnostics.Stopwatch.StartNew();
    while (true) {
      try {
        int x, y, w, h;
        int top, end;
        lock (gate) { x = rx; y = ry; w = rw; h = rh; top = Math.Max(0, boxTop - ry); end = Math.Min(rh, boxEnd - ry); holeBar = boxBar && end > top; }
        if (end <= top) top = end = 0;
        if (!Enabled || w < 16 || h < 120) {
          if (fast) { timeEndPeriod(1); fast = false; }
          prev = null;
          wake.WaitOne(enabled ? 40 : System.Threading.Timeout.Infinite);
          continue;
        }
        // Between scrolls the band is looked at a few times a second, so the first frame of a scroll always has a
        // copy from before it to compare with (otherwise the first notch was missed), and a page moved by the
        // keyboard is followed too. While something scrolls, every frame.
        bool woken = Environment.TickCount - Until <= 0;
        if (woken && !fast) { timeBeginPeriod(1); fast = true; }
        if (!woken && fast) { timeEndPeriod(1); fast = false; }
        if (woken && SW.Lifts) SW.Again();
        long t0 = clock.ElapsedMilliseconds;
        // Another place for the box: a new bitmap, which has nothing in it. What was seen goes on: a page that jumped at that
        // moment was taken for one that had stood there all along (Page Down 0.9 s after another, runs 51680939978 and
        // 51680961770: no marks until the page rested).
        if (bmp == null || bw != w || bh != h || top != hole0 || end != hole1) {
          hole0 = top; hole1 = end;
          if (g != null) g.Dispose(); if (bmp != null) bmp.Dispose();
          bmp = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppRgb); g = System.Drawing.Graphics.FromImage(bmp);
          if (bw != w || bh != h) Anew();
          bw = w; bh = h;
        }
        Look(Profile(bmp, g, x, y, w, h), x, y);
        if (Trace) { ulong c; QueryThreadCycleTime(GetCurrentThread(), out c); lookSpent = c; looks++; }
        // Paced by the screen itself while something scrolls: the copy has waited for a picture, and any wait on top of it
        // misses the next one, so only every second was seen. Where a copy does not wait, 10 ms.
        int rest = (woken ? 10 : Quiet ? 1000 : 120) - (int)(clock.ElapsedMilliseconds - t0);
        if (!woken && Quiet) Rest(Math.Max(1, rest)); else if (rest > 0) wake.WaitOne(rest);
      } catch { prev = null; System.Threading.Thread.Sleep(50); }
    }
  }
}
"@
$loaded = $false
if ($dll -and (Test-Path $dll)) { try { Add-Type -Path $dll; $loaded = $true } catch { $loaded = $false } }
if (-not $loaded) {
  if ($dll) { try { Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms, System.Drawing -OutputAssembly $dll; Add-Type -Path $dll; $loaded = $true } catch { $loaded = $false } }
  if (-not $loaded) { Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms, System.Drawing }
}
Write-Output '{"ready":true}'
try { [Wheel]::Start() } catch { Write-Output (@{ wheelError = [string]$_.Exception.Message } | ConvertTo-Json -Compress) }
try { [Glide]::Start() } catch { Write-Output (@{ glideError = [string]$_.Exception.Message } | ConvertTo-Json -Compress) }
$A = [System.Windows.Automation.AutomationElement]
$VP = [System.Windows.Automation.ValuePattern]
$docCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
$linkCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Hyperlink)
# Message rows in a webmail inbox: Gmail lists them as table rows (DataItem), Outlook on the web as list items.
$rowCond = New-Object System.Windows.Automation.OrCondition(
  (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::DataItem)),
  (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)))
$rowCache = New-Object System.Windows.Automation.CacheRequest
$rowCache.Add($A::BoundingRectangleProperty); $rowCache.Add($A::IsOffscreenProperty)
$rowCache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::Full
# A message row's words, asked for row by row and only once its place says it is one to check: on screen, or just outside
# the list (Near). Until 1.23.2 the words of every row in the page came with their places, those far away as well, and
# were thrown away. Asked together with its place: a row that is somewhere else by now belongs to another moment.
$wordCache = New-Object System.Windows.Automation.CacheRequest
$wordCache.Add($A::NameProperty); $wordCache.Add($A::BoundingRectangleProperty)
$wordCache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::None
# A list on the move carries its rows along: Firefox says so almost every picture, and a read in which any row had moved was
# thrown away, so a long scroll had no marks for up to 3.2 s (runs 52018150648 and 52020374971). The places are all of the one
# moment they were asked at, and the page's place then is told by the rows known already (Matched). went: how far the last row
# had gone since. One that goes another way than the row before it, by a third of the page, was taken for another message.
# In Firefox only. Edge says it a few times a second: there a read is dropped at the first row that has moved, and the next,
# begun just after, has time to end. Read to the end, no read of a fast burst counted, and its inbox had no mark for 1.1 s
# (runs 52034908077, 52041183490, 52041196457 and 52044309367).
$torn = $false; $went = 0
function Gecko { return $fname -match '^(firefox|librewolf)$' }
function Words($row, $b) {
  try {
    $c = $row.GetUpdatedCache($wordCache); $n = $c.GetCachedPropertyValue($A::BoundingRectangleProperty)
    $far = $n.Y - $b.Y
    $gone = if (Gecko) { [Math]::Abs($far - $script:went) -gt $r.Height / 3 } else { [Math]::Abs($far) -gt 1 }
    if ($gone -or [Math]::Abs($n.X - $b.X) -gt 1) { $script:torn = $true; return '' }
    $script:went = $far
    return [string]$c.GetCachedPropertyValue($A::NameProperty)
  } catch { $script:torn = $true; return '' }
}
$mail = '^https://(mail\.google\.com/mail/|outlook\.live\.com/mail/|outlook\.office(365)?\.com/mail/)'
$mailDigest = [Security.Cryptography.SHA256]::Create()
$cache = New-Object System.Windows.Automation.CacheRequest
$cache.Add($A::BoundingRectangleProperty); $cache.Add($A::IsOffscreenProperty)
$cache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::Full
# A link's address and words, asked for link by link and only once its place says it is one to check: on screen, or one
# screen of the page away (Next). Until 1.23.2 those of every link in the page came with their places.
$linkCache = New-Object System.Windows.Automation.CacheRequest
$linkCache.Add($VP::ValueProperty); $linkCache.Add($A::NameProperty); $linkCache.Add($A::BoundingRectangleProperty)
$linkCache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::None
$docCache = New-Object System.Windows.Automation.CacheRequest
$docCache.Add($A::BoundingRectangleProperty); $docCache.Add($A::IsOffscreenProperty)
# What the page in front is asked on every pass: its address, its box, whether it is on screen. In one question.
$pageCache = New-Object System.Windows.Automation.CacheRequest
$pageCache.Add($VP::ValueProperty); $pageCache.Add($A::BoundingRectangleProperty); $pageCache.Add($A::IsOffscreenProperty)
$pageCache.Add($A::IsValuePatternAvailableProperty)
$pageCache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::None
# The anchor: one result link whose position is followed between full reads, so marks move WITH the page. readP: the
# page's place (Glide's running count) at the last read; readP + lastDy is where the browser itself says the page is.
$anchor = $null; $anchorX = 0; $anchorY = 0; $anchorName = ''; $lastDx = 0; $lastDy = 0; $readP = 0; $moved = $false; $confirmedWheel = [Wheel]::LastWheel
# owed: the last read was made while the page moved (or could not be placed, or the anchor is gone), so one more is due
# once it rests. Until then the marks go on with the pixels.
$owed = $false; $banded = $false; $pageStep = 0; $farEnds = $null; $ready = $null
# What the last read took, the list's own scroller (mail), and the results something lay over at the last read at rest.
$readMs = 0; $scrollEl = $null; $hidden = @{}; $askedAt = 0
# What scrolls inside that scroller, and where it stood (Deep) at the last read at rest, with the place of that read.
$inEl = $null; $deepWas = $null; $deepAt = 0
# Where each message of the last read stands on the page (Matched); and the ones seen there once, in a read made on the way (Sure).
$known = @{}; $maybe = @{}; $spots = @{}
$appCheckFor = [IntPtr]::Zero; $isApp = $false
$browsers = @('chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'duckduckgo', 'firefox', 'librewolf')
# A private window, by the words each browser puts in its title, in the languages most people use (English, German,
# French, Spanish, Portuguese, Italian, Dutch, Polish, Turkish, Russian, Japanese, Chinese, Korean). No word boundaries:
# .NET counts an accented letter as part of the word, so "Navigation priv\b" never matched "Navigation privee" with
# its accent, and French private windows were treated as ordinary ones until 1.21.1. A page title that happens to hold
# one of these words is treated as private too: nothing kept, which is the safe way to be wrong.
$private = 'InPrivate|Inc.gnito|Inkognito|Private Browsing|Private Window|Privates Fenster|Privater Modus|Navigation priv|Navegaci.n privada|Navega..o priv|Navega..o an.nima|\(An.nima\)|Navigazione anonima|Priv.navigatie|Tryb prywatny|\(Gizli\)|Gizli Gezinti|\(Private\)|\u043D\u043A\u043E\u0433\u043D\u0438\u0442\u043E|\u0440\u0438\u0432\u0430\u0442\u043D|\u30B7\u30FC\u30AF\u30EC\u30C3\u30C8|\u30D7\u30E9\u30A4\u30D9\u30FC\u30C8|\u65E0\u75D5|\u7121\u75D5|\u9690\u79C1|\u96B1\u79C1|\uC2DC\uD06C\uB9BF|\uC0AC\uC0DD\uD65C \uBCF4\uD638'
# A shop's checkout, by the page's title (the window's title, already read above): only whether it reads like one leaves
# this script, never the title. Its address is judged by the scanner (server/lib/scan/paycheck.js).
$checkoutTitle = '\b(check ?out|place (your )?order|kasse|paiement)\b'
# Pay pause: a gift card or crypto page whose address says nothing, by its title (shared/paywords.js TITLE, written in
# when the reader starts). Only 'gift' or 'crypto' leaves this script, never the title.
$payGift = '__PAY_GIFT__'; $payNotGift = '__PAY_NOT_GIFT__'; $payCrypto = '__PAY_CRYPTO__'
$search = '^https?://([a-z0-9-]+\.)*(google\.[a-z.]{2,6}/search|bing\.com/search|duckduckgo\.com/(\?|html)|search\.brave\.com/search|search\.yahoo\.com/search|ecosia\.org/search|startpage\.com/(do|sp)/|yandex\.[a-z.]{2,6}/search|mojeek\.com/search)'
$last = ''; $lastFront = ''; $lastWin = ''; $lastLinks = ''; $wasIdle = $false; $noDoc = ''; $pause = 450
$lastPid = 0; $lastProc = $null; $cachedDoc = $null; $cachedFor = [IntPtr]::Zero; $cachedTitle = ''; $cachedAt = 0
$forceRead = $true; $readAt = 0; $lastCount = 0
# The overlay's window (sent by the app once it exists) and the browser it belongs over.
$overlayH = [IntPtr]::Zero; $browserH = [IntPtr]::Zero; $browserPid = 0
$lastFocus = ''; $recheckAt = 0; $lastMoveAt = 0
# Quiet: nobody has touched the mouse or keyboard for 10 s, and the page has not moved or changed in that time. Then
# nothing a person does can be missed, and the page is looked at far less often. Any input ends it at once.
# On one runner (run 44394136089), a still DuckDuckGo results page cost this reader 4.6-6.1% of one core and Edge
# 11.5-15.2% before; 1.0-1.2% and 2.7-3.2% after.
$quiet = $false; $wasQuiet = $false; $changedAt = 0; $anchorAt = 0
# "Did you type anything?" (typedcheck.js): the window and site of a page the app flagged, and whether it has a password
# box or a box labelled for a card number. Only the kind of box and its label are asked for, never what is in it.
$flagH = [IntPtr]::Zero; $flagHost = ''; $flagPw = $false; $flagCard = $false; $flagAt = 0; $flagLook = 0; $pageUrl = ''
$editCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
$editCache = New-Object System.Windows.Automation.CacheRequest
$editCache.Add($A::IsPasswordProperty); $editCache.Add($A::NameProperty); $editCache.Add($A::AutomationIdProperty)
$cardWords = '(?i)card ?num|cc-?(number|num|csc)|credit ?card|debit ?card|\bcvv|\bcvc|security code|kartennummer|num.ro de (la )?carte|n.mero de (la )?tarjeta'
function HostOf($u) { if ([string]$u -match '^https?://([^/:?#]+)') { return $Matches[1].ToLower() }; return '' }
# Hover: the link the pointer rests on (outside results pages and inboxes), where it was, and where the pointer was.
$hoverEl = $null; $hoverB = $null; $lastCur = ''; $hoverTried = ''; $hoverAsks = 0
# The first look at a browser, step by step: milliseconds and the reader's own processor time, for the log (Step).
$first = @(); $firstAt = 0
function Step($name) { if ($script:firstAt -lt 0) { return }; $n = [Environment]::TickCount; if (-not $script:firstAt) { $script:firstAt = $n; $script:firstCpu = [Diagnostics.Process]::GetCurrentProcess().TotalProcessorTime.TotalMilliseconds }; $script:first += "$name $($n - $script:firstAt)" }
# Not the console's own reader (Console.In): in Windows PowerShell it is synchronized, and its ReadLineAsync runs synchronously,
# so the loop would stop at the first read until the app sent a command. A plain reader over the raw stream is
# truly asynchronous.
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$pendingLine = $stdin.ReadLineAsync()
# Is something drawn over this link, where its mark goes (a menu the page opened, like Google's apps grid, or a bar
# that stays at the top while the page scrolls under it)? Asks what is at the link's title line: the link itself (or
# its text) means it shows. Something containing the link might be its own container (the point fell in a gap) or a
# panel over it; only a panel that is not one of the link's ancestors covers it.
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
# Whether this is that part of the page, or inside it and its box.
function Within($el, $part) {
  $o = Stands $part; $b = Stands $el
  if (-not $o -or -not $b -or $b.Top -lt $o.Top - 2 -or $b.Bottom -gt $o.Bottom + 2) { return $false }
  for ($i = 0; $el -and $i -lt 8; $i++) { if ([System.Windows.Automation.Automation]::Compare($el, $part)) { return $true }; $el = $walker.GetParent($el) }
  return $false
}
function Covered($el, $b) {
  # The page must be where it was read: if the link has moved since (the page was still scrolling), what is at its
  # old place says nothing. Measured on a real desktop, nearly every "covered" link was one of those. Judge nothing
  # and read again shortly.
  try { $lb = $el.Current.BoundingRectangle } catch { return $false }
  if ([Math]::Abs($lb.Y - $b.Y) -gt 3 -or [Math]::Abs($lb.X - $b.X) -gt 3) { $script:staleRead = $true; return $false }
  $px = [int]($b.X + [Math]::Min(8, $b.Width / 2))
  # Where its mark goes: the title line, which is the last line of a Google result link and the first of anything
  # taller (a whole ad card).
  $py = if ($b.Height -gt 40 -and $b.Height -le 90) { [int]($b.Bottom - 12) } elseif ($b.Height -gt 90) { [int]($b.Y + 12) } else { [int]($b.Y + $b.Height / 2) }
  try {
    $hit = $A::FromPoint((New-Object System.Windows.Point($px, $py)))
    # Only the browser's own things count: another program's window (Sentinel's overlay included) is not the page.
    if (-not $hit -or $hit.Current.ProcessId -ne $fp) { return $false }
    # Firefox says of a search box that stays at the top that it is as far down the page as if it had scrolled along, and
    # answers for it there: a scam's result had no warning until the page moved again (five of six runs, 1.23.5 as well).
    # Where the pixels have the bar end above here, the box is not here, nor the header around it, nor a link in that header
    # (its tabs, runs 52185490490 and 52185510554). A menu hung from the header reaches out of it, and does cover.
    if ([Glide]::Top -gt $r.Top -and $py -gt [Glide]::Top -and (($boxEl -and [System.Windows.Automation.Automation]::Compare($hit, $boxEl)) -or (Within $hit $barEl))) { return $false }
    # The browser's own interface over the page (its menus, the link preview at the bottom, the address bar) is a
    # window above the page, and the overlay already sits under it (see Above). Only the page's own panels count.
    if ($hit.Current.ClassName -cmatch '^(Label|[A-Z][A-Za-z]*Views?|MenuSeparator|Chrome_WidgetWin_\d+)$') { return $false }
    $hr = $hit.Current.BoundingRectangle
    if ([double]::IsInfinity($hr.Width)) { return $false }
    # An answer that is not even at the point (the browser's hit test and its positions out of step, seen on real
    # pages) says nothing. A menu or panel over the link always is.
    if ($px -lt $hr.Left - 2 -or $px -gt $hr.Right + 2 -or $py -lt $hr.Top - 2 -or $py -gt $hr.Bottom + 2) { $script:staleRead = $true; return $false }
    # Quick answer: something inside the link's box is (almost always) the link's own text.
    $inside = $hr.X -ge $b.X - 2 -and $hr.Y -ge $b.Y - 2 -and $hr.Right -le $b.Right + 2 -and $hr.Bottom -le $b.Bottom + 2
    if ($inside) { return $false }
    # Part of the link (its text can stick out of the link's box a little)?
    $p = $hit
    for ($i = 0; $p -and $i -lt 6; $i++) { if ([System.Windows.Automation.Automation]::Compare($p, $el)) { return $false }; $p = $walker.GetParent($p) }
    # One of the link's own containers (the point fell in a gap inside it)?
    $p = $walker.GetParent($el)
    for ($i = 0; $p -and $i -lt 12; $i++) { if ([System.Windows.Automation.Automation]::Compare($p, $hit)) { return $false }; $p = $walker.GetParent($p) }
    # Something else is there. What it is (its kind and box, never its words) goes along for the end-to-end review.
    $script:coverHit = "$($hit.Current.ControlType.ProgrammaticName) $($hit.Current.ClassName) $([int]$hr.X),$([int]$hr.Y),$([int]$hr.Width)x$([int]$hr.Height)"
    return $true
  } catch { return $false }
}
# How far a result's title reaches from the left of its link, by where the browser drew its words (boxes only, never
# the words): Google's and DuckDuckGo's links are wider than their titles, and a width worked out from the words
# (overlay.js titleWidth) put the mark on the last letter of one page and 20 px away on another. Asked once per title
# and kept while the page is open (once more when the page is a few seconds old: its own type can arrive after its
# words), so a page at rest costs nothing more. 0: not known, and the estimate stands in. At most 120 ms of a read; the rest are asked at the next one.
$textCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
$textCache = New-Object System.Windows.Automation.CacheRequest
$textCache.Add($A::BoundingRectangleProperty)
$textCache.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition   # a link's own words are only in the raw view
$textCache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::None
$reach = @{}; $reachLeft = 0; $pageAt = 0
function TitleReach($el, $b, $name) {
  # One line of title type, or a Google result (its site and address above the title): the shapes titleWidth knows.
  if ($b.Width -lt 100 -or -not (($b.Height -ge 20 -and $b.Height -le 36) -or ($b.Height -ge 50 -and $b.Height -le 90 -and $name -match ' https?://'))) { return 0 }
  $k = "$name|$([int]$b.Width)|$([int]$b.Height)"
  $settled = ($tick - $pageAt) -gt 4000
  $had = $reach[$k]
  if ($had -and ($had.settled -or -not $settled)) { return $had.w }
  if ($script:reachLeft -le 0) { $script:staleRead = $true; return $(if ($had) { $had.w } else { 0 }) }
  $took = [Diagnostics.Stopwatch]::StartNew()
  $boxes = @()
  try {
    $ts = $textCache.Activate()
    try { $words = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $textCond) } finally { $ts.Dispose() }
    foreach ($t in $words) { $boxes += $t.GetCachedPropertyValue($A::BoundingRectangleProperty) }
  } catch { $boxes = @() }
  # The title is the lowest line; its end is the end of the last box on it.
  $boxes = @($boxes | Where-Object { -not [double]::IsInfinity($_.Width) -and $_.Width -ge 1 -and $_.Height -ge 1 })
  $low = $boxes | Sort-Object { $_.Y + $_.Height / 2 } | Select-Object -Last 1
  $w = 0
  if ($low) {
    $end = ($boxes | Where-Object { [Math]::Abs($_.Y + $_.Height / 2 - $low.Y - $low.Height / 2) -lt $low.Height / 2 } | ForEach-Object { $_.Right } | Measure-Object -Maximum).Maximum
    $w = [int][Math]::Min($b.Width, [Math]::Ceiling($end - $b.X))
    if ($w -lt 8) { $w = 0 }
  }
  # Out of view the browser may not say yet; in view it is asked again.
  if ($w -or -not $r -or ($b.Bottom -gt $r.Top -and $b.Top -lt $r.Bottom)) { $reach[$k] = @{ w = $w; settled = $settled } }
  $script:reachLeft -= [Math]::Max(1, $took.ElapsedMilliseconds)
  return $w
}
# Where the browser says the page is. sure: its word can be trusted at once, for the pixels say the same; settle: a read
# of the page at rest found every link where it was, which outranks the pixels (they saw a repaint, not a scroll).
function Shifted($kind = '', $at = $script:readP + $script:lastDy) { Write-Output ('{"shift":{"dx":' + $script:lastDx + ',"dy":' + $script:lastDy + ',"p":' + $at + ',"t":' + [SW]::Now() + $(if ($kind) { ',"' + $kind + '":1' } else { '' }) + '}}') }
# How far the anchor has moved since the last read, or nothing when it cannot say (gone, or its row now holds another
# message: webmail reuses rows as the list scrolls).
function AnchorDy {
  if (-not $anchor) { return $null }
  try { $c = $anchor.Current; $b = $c.BoundingRectangle; if ([double]::IsInfinity($b.Y) -or $b.Height -lt 1 -or [string]$c.Name -cne $anchorName) { return $null }; return [int]$b.Y - $anchorY } catch { return $null }
}
# The place on the page's running count that a read belongs to: where the page was when the browser's positions were
# true, which trail the screen by up to half a second while it scrolls. Asked of the anchor before and after the read:
# if it moved meanwhile the read is torn, half of it from one moment and half from another, and is thrown away. With no
# anchor to ask, only a page at rest can be placed.
function PageAt($before, $after) {
  if ($null -ne $before -and $null -ne $after) { if ($before -eq $after) { return $script:readP + $after }; return $null }
  if (Resting) { return [Glide]::Total }
  return $null
}
# The same, told by the messages themselves: where rows of the last read are now, each known by its words (a number made
# of them; no text is kept). For when the row that was followed holds another message by now, which a long scroll through
# webmail does every second: until 1.23.1 no read could be placed from then on, and the marks were gone until the page
# rested (3.2 s in run 51660024408). Rows that disagree were not read at one moment. Results the same way, by their address
# ($by 'u'): in Firefox the link that is followed has always moved during a read.
function Matched($rows, $by = 't') {
  $p = $null; $n = 0
  foreach ($it in $rows) {
    $was = $script:known[$it[$by].GetHashCode()]
    if ($null -eq $was -or [double]::IsNaN($was)) { continue }
    if ($null -eq $p) { $p = $it.y - $was } elseif ([Math]::Abs($it.y - $was - $p) -gt 1) { return $null }
    $n++
  }
  if ($n -ge 2) { return [int]$p }
  return $null
}
# Of a read made while the page moved, only the rows whose place is sure: known from before, or found there by two reads.
# Firefox answers one question over two pictures of a scroll (half the reads of run 52023276344: some rows a step of 26 to
# 30 px behind the rest). Rows known before show it, new ones do not, and one's mark would stand beside another row.
# once: what the read before found so; the page has gone on since, or a second answer would only be the first again.
function Sure($rows, $at, $by, $once) {
  foreach ($it in $rows) {
    $k = $it[$by].GetHashCode(); $y = [int]($it.y - $at); $o = $once[$k]
    if ($script:spots.ContainsKey("$k $y") -or $script:spots.ContainsKey("$k $($y - 1)") -or $script:spots.ContainsKey("$k $($y + 1)")) { $it }
    elseif ($o -and [Math]::Abs($o.y - $y) -le 1 -and [Math]::Abs($o.at - $at) -gt 2) { $it }
    else { $script:maybe[$k] = @{ y = $y; at = $at } }
  }
}
# What the next read is placed by: where each row stands on the page. One that is there twice says nothing about that, but
# is known at both its places (spots).
function Known($rows, $at, $by = 't') {
  $script:known = @{}; $script:spots = @{}
  foreach ($it in $rows) {
    $k = $it[$by].GetHashCode(); $script:spots["$k $([int]($it.y - $at))"] = 1
    $script:known[$k] = if ($script:known.ContainsKey($k)) { [double]::NaN } else { $it.y - $at }
  }
}
# The page is still and the browser has had time to say where everything is (at most 516 ms after the last movement in
# eleven live-e2e runs): from here on its word outranks the pixels' count.
# The column of links the page is followed by: the one with the widest links at one left edge, which is the results' own.
# Never a rail of icons or a logo beside it: those stand still while the page scrolls (Google's, until 1.23.1).
function Column($links) {
  $g = $links | Group-Object { $_.x } | Sort-Object { ($_.Group | ForEach-Object { $_.w } | Measure-Object -Sum).Sum } | Select-Object -Last 1
  if ($g) { return $g.Group }
}
# How wide the band of pixels at the results' left edge can be: up to the end of their shortest title. Our own marks stand
# after the titles, and beside short ones they were in it: a mark coming or going was taken for the page jumping, all marks
# stepped aside, which was the next such change, and so on for as long as the pointer moved (run 52006001593, 44 times in
# 6 s). Never wider again on the same page: another width means starting to compare anew. Not under 30 px: down to there
# all 136 scrolls of the real pages in 11 runs were told the same as with 160.
function Strip($rows, $x, $w) {
  foreach ($q in $rows) { if ([Math]::Abs($q.x - $x) -le 2) { $w = [Math]::Min($w, $(if ($q.tw) { $q.tw } else { $q.w })) } }
  return [int][Math]::Max(30, $w)
}
# The lower edge of the bar at the top of a results page, as a row of the screen. The pixels know it from the moment the
# page has moved; until then, and where the bar came while they could not tell, the page's own search box says it, by the
# widest thing around it that is no taller than a quarter of the page. The lower of the two. No result is ever above it.
$boxCond = New-Object System.Windows.Automation.OrCondition(
  (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
  (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::ComboBox)))
$barEl = $null; $boxEl = $null; $barTries = 0; $barAsked = 0; $barLow = 0; $partsOf = $null
# Where one of the two is now; nothing when the page has let go of it.
function Stands($el) {
  try { if ($el) { $b = $el.Current.BoundingRectangle; if (-not [double]::IsInfinity($b.Height) -and $b.Width -ge 1 -and $b.Height -ge 1) { return $b } } } catch { }
  return $null
}
# The same address in another tab is another page. The header kept from the first tab still answers, from where it last stood
# there, so the one in front was not known as the header, and where Firefox misplaces it, it "covered" a scam's result: no
# warning until the page moved again (runs of a45fbfa, second and third tab of the same search).
function Another($d) {
  if (-not $d) { return }
  $same = $false
  try { $same = $script:partsOf -and [System.Windows.Automation.Automation]::Compare($script:partsOf, $d) } catch { }
  # A results page starts anew altogether (no address of it is checked again; another site's would be, at every reload).
  if (-not $same -and $url -match $search) { $script:last = '' }
  if (-not $same) { $script:barEl = $null; $script:boxEl = $null; $script:scrollEl = $null; $script:barTries = 0; $script:barLow = 0 }
  $script:partsOf = $d
}
function BarBottom {
  $low = [int]$r.Top; $third = $r.Top + $r.Height * 0.3
  $box = Stands $script:boxEl
  if ($script:boxEl -and -not $box) { $script:boxEl = $null; $script:barTries = 0 }
  if ($script:barEl -and -not (Stands $script:barEl)) { $script:barEl = $null; $script:barTries = 0 }
  # Looked for at three reads, and every 10 s from then on: a page may draw it late, or draw it again.
  if (-not ($script:boxEl -and $script:barEl) -and ($script:barTries -lt 3 -or [Environment]::TickCount - $script:barAsked -ge 10000)) {
    $script:barTries++; $script:barAsked = [Environment]::TickCount
    try {
      $bs = $docCache.Activate()
      try { $boxes = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $boxCond) } finally { $bs.Dispose() }
      $first = $null; $fr = $null
      foreach ($e in $boxes) {
        $er = $e.GetCachedPropertyValue($A::BoundingRectangleProperty)
        if ([double]::IsInfinity($er.Width) -or $er.Width -lt 100 -or $er.Height -lt 10 -or $er.Top -lt $r.Top - 2 -or $er.Bottom -gt $third) { continue }
        if (-not $first -or $er.Top -lt $fr.Top) { $first = $e; $fr = $er }
      }
      $wide = 0; $script:boxEl = $first
      for ($i = 0; $first -and $i -lt 15; $i++) {
        $er = $first.Current.BoundingRectangle
        if ([double]::IsInfinity($er.Height) -or $er.Height -gt $r.Height / 4 -or $er.Bottom -gt $third) { break }
        if ($er.Width -gt $wide) { $wide = $er.Width; $script:barEl = $first }
        $first = $walker.GetParent($first)
      }
    } catch { }
    $box = Stands $script:boxEl
  }
  $bar = Stands $script:barEl
  if ($bar -and $bar.Bottom -le $third) { $script:barLow = [int]$bar.Bottom }
  # The bar and the box in it both gone, and three looks found no other: this page has none now.
  elseif (-not $bar -and -not $box -and $script:barTries -ge 3) { if ($script:barLow) { [Glide]::Rests(0) }; $script:barLow = 0 }
  if ($box) {
    if ($box.Bottom -gt $r.Top -and $box.Top -lt $r.Bottom) { [Glide]::Without([int][Math]::Floor($box.Top), [int][Math]::Ceiling($box.Bottom)) } else { [Glide]::Without(0, 0) }
  } elseif ($script:barLow -gt $r.Top) {
    $low = $script:barLow; [Glide]::Without([int]$r.Top, $low, $true)
    # Marks under that bar are away: not until the next read of a quiet page, 30 s later. Three looks say whether it is gone.
    if ($script:barTries -lt 3) { $script:recheckAt = $tick + 450 }
  } else { [Glide]::Without(0, 0) }
  if ($bar -and $bar.Bottom -gt $r.Top -and $bar.Bottom -le $third) { $low = [int]$bar.Bottom; [Glide]::Whole($low); [Glide]::Rests($low) }
  elseif ($bar -and $bar.Bottom -le $r.Top) { [Glide]::Rests(0, [int]$bar.Height) }
  elseif ($bar) { [Glide]::Astray() }
  if ([Glide]::Trace) { [Glide]::Note("edge $([SW]::Now()) page $([int]$r.Top) box $(if ($box) { "$([int]$box.Top)-$([int]$box.Bottom)" }) bar $(if ($bar) { "$([int]$bar.Top)-$([int]$bar.Bottom)" }) low $low pixels $([Glide]::Top)") }
  return [Math]::Max($low, [Glide]::Top)
}
# What scrolls the message list: the nearest part of the page around a row that can scroll up and down.
function Scroller($el) {
  try { for ($i = 0; $el -and $i -lt 15; $i++) { $sp = $null; if ($el.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$sp) -and $sp.Current.VerticallyScrollable) { return $el }; $el = $walker.GetParent($el) } } catch { }
  return $null
}
# The same where the browser names no scroller. Firefox says nothing about a list that scrolls in a box of its own: the
# marks were cut by the rows, a row half under the toolbar gives its whole box, and they lay over the search box (24 and 32
# pictures of five slow notches, runs 52019507360 and 52019548485); nor were rows read ahead. So: the nearest part of the
# page around a row that is wholly in view, lower than the page, and holds something that reaches out of it.
function Frame($el) {
  try {
    $in = $el.Current.BoundingRectangle
    for ($i = 0; $i -lt 15; $i++) {
      $el = $walker.GetParent($el); if (-not $el) { return $null }
      $b = $el.Current.BoundingRectangle
      if ([double]::IsInfinity($b.Height) -or $b.Height -lt 1) { continue }
      if ($b.Height -ge 120 -and $b.Height -lt $r.Height - 20 -and $b.Top -ge $r.Top - 1 -and $b.Bottom -le $r.Bottom + 1 -and $in.Height -gt $b.Height -and ($in.Top -lt $b.Top - 1 -or $in.Bottom -gt $b.Bottom + 1)) { return $el }
      if ($b.Height -gt $in.Height) { $in = $b; $script:inEl = $el }
    }
  } catch { }
  return $null
}
# How far the page (or list) can still go, in pixels: up and down from here. The marks never go past either end, so a
# wheel turned where nothing is left to scroll moves nothing. Nothing when the browser does not say.
function Room($el) {
  try {
    $s = $el.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern).Current; $h = $el.Current.BoundingRectangle.Height
    $script:pageStep = [int][Math]::Floor($h * 0.875)
    if ($s.VerticallyScrollable -and $s.VerticalViewSize -gt 0) { $all = $h * (100 / $s.VerticalViewSize - 1); $up = $all * $s.VerticalScrollPercent / 100; return @([int]$up, [int]($all - $up)) }
  } catch { }
  return $null
}
# Where Firefox says a message list stands, not told by its rows, which it uses again for other messages: the top of what
# scrolls in the list's box. A page that is busy goes on saying where it was, for as long as it is busy.
function Deep {
  try { $far = Room $scrollEl; if ($far) { return -$far[0] }; return [int]$inEl.Current.BoundingRectangle.Top } catch { return $null }
}
# Where the scrollbar of what scrolls is ($b is its box): the last strip of the box, by its right edge. A Chromium page's
# box and a list's hold their scrollbar (measured on live-e2e's Edge); a Firefox page's may end before it, and then the
# box around the page says so. Told by neither, or nothing to scroll: no bar.
function PlaceBar($el, $b, $room) {
  $x = 0; $w = 0
  try {
    if ($room -and $b -and -not [double]::IsInfinity($b.Width)) {
      $wide = [Wheel]::BarWide($browserH); $w = $wide; $x = $b.Right - $w
      if ((Gecko) -and $el.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document) {
        $pr = $walker.GetParent($el).Current.BoundingRectangle; $gap = $pr.Right - $b.Right
        if ([Math]::Abs($pr.Left - $b.Left) -gt 2) { $w = 0 }
        elseif ($gap -ge 6 -and $gap -le 1.5 * $wide) { $x = $b.Right; $w = $gap }
        elseif ([Math]::Abs($gap) -gt 2) { $w = 0 }
      }
    }
  } catch { $w = 0 }
  if ($w) { [Wheel]::Bar([int]$x, [int]$b.Top, [int]$w, [int]$b.Height) } else { [Wheel]::Bar(0, 0, 0, 0) }
}
# The page went out of the pixels' reach in one jump and stands since (Glide OneJump). The browser's word counts then
# without them, but only for a place such a jump leads to: one page step (Chromium: 0.875 of what scrolls, rounded down)
# from where the page last stood, or the page's own end. Rows swapped or repainted in place move no link: no such place.
# And only a word said since the jump: at the top of the page its old one is the page's end too, and the marks came back
# where they had been, 625 px off.
function Jumped($dy) {
  [Glide]::Word = $script:readP + $dy
  if (-not [Glide]::OneJump -or -not [Glide]::News) { return $false }
  $went = $script:readP + $dy - [Glide]::Total
  if ([Math]::Abs($went) -le 2) { return $false }
  if ($script:pageStep -gt 0 -and [Math]::Abs([Math]::Abs($went) - $script:pageStep) -le 2) { return $true }
  return [bool]($script:farEnds -and ([Math]::Abs($dy - $script:farEnds[0]) -le 2 -or [Math]::Abs($dy + $script:farEnds[1]) -le 2))
}
# In Firefox the browser's word of where its results are is never behind the picture: at 84 stops it last changed 21 ms after
# the page stood, at most, and mostly before (Edge's trails by up to 516 ms). So where the pixels have lost the page, or count
# it elsewhere, that word settles it once neither it nor the picture has changed for 150 ms. Left to the read at rest, every
# mark was gone or a row off for 1 to 2.4 s after a stop, a scam's warning too (8 of 24 runs).
function Settled($dy) {
  if (-not (Gecko) -or $url -notmatch $search) { return $false }
  $n = [Environment]::TickCount
  # The word is where the pixels last had the page: it settles a page that has just moved, never one that changed in place (an
  # answer opening under the followed link moves the rows below it, and their marks would come back beside other rows).
  if ([Math]::Abs($script:readP + $dy - [Glide]::Total) -le 2 -and (-not [Glide]::Unsure -or $n - $script:lastMoveAt -ge 1000)) { return $false }
  return $n - $script:lastMoveAt -ge 150 -and $n - [Glide]::Drawn -ge 150 -and $n - [Wheel]::LastWheel -ge 250
}
# In a Firefox inbox that word only takes marks away. A torn copy had the count 45 px off, or 480 where the list looks alike, and
# scam marks stood beside other emails in every pause of the scroll until the page rested (0.4 s in one recording). The word is
# not used as the place: an inbox that is busy goes on saying where it was (GluePage 'inbox that jams'), and there the count is
# right. $at: where the browser has the page. Asked only once the picture and the word have both stood for 60 ms: a word can meet a
# wrong count by chance on the way, and it is the first to say that a scroll begins (every slow notch hid the marks for 0.3 s).
$toldAt = $null; $toldOn = 0
function Doubted($at) {
  $n = [Environment]::TickCount
  if ($at -ne $script:toldAt) { $script:toldAt = $at; $script:toldOn = $n }
  if (-not (Gecko) -or $url -match $search -or $n - $script:toldOn -lt 60 -or $n - [Glide]::Drawn -lt 60) { return }
  $off = [Math]::Abs($at - [Glide]::Total)
  if ($off -gt 10) { [Glide]::Doubt = $true } elseif ($off -le 2 -and [Glide]::Doubt) { [Glide]::Doubt = $false; if (-not [Glide]::Unsure) { Shifted 'sure' ([Glide]::Total) } }
}
# Whether what was read ahead is running out: less than half a screen of it is left the way the page goes. The next read
# then need not wait its quarter of a second: in runs 51690973400 and 51690985691 one came 220 px into a burst of 1200,
# and the last rows waited half a second for the one after. It only ever brings a read forward. Holding the first one back
# until then left a results page, which the browser moves once in the middle of a burst, without any (runs 51709820680
# and 51709834121: no marks for 0.24 s).
function Short($dy) {
  if (-not $script:ready) { return $false }
  $left = $(if ($dy -lt 0) { $script:ready.down } else { $script:ready.up }) - [Math]::Abs($dy)
  return $left -lt $script:ready.high / 2
}
# How far past the part that shows ($top to $bottom) a read has rows, up and down.
function Ahead($items, $top, $bottom) {
  $up = 0; $down = 0
  foreach ($it in $items) { $up = [Math]::Max($up, $top - $it.y); $down = [Math]::Max($down, $it.y + $it.h - $bottom) }
  return @{ up = $up; down = $down; high = $bottom - $top }
}
# Whether a message row the list hides is one that scrolls in next: one of the same list (as wide, at the same left edge as
# a row on screen), wholly above or below the part that shows, by one screen of the list at most.
function Near($b, $like, $box) {
  if ([Math]::Abs($b.X - $like.X) -gt 2 -or [Math]::Abs($b.Width - $like.Width) -gt 2 -or $b.Height -lt 16 -or $b.Height -gt 220) { return $false }
  return ($b.Bottom -le $box.Top + 2 -and $b.Bottom -gt $box.Top - $box.Height) -or ($b.Top -ge $box.Bottom - 2 -and $b.Top -lt $box.Bottom + $box.Height)
}
# The same for a result: a link in the results' own column (at the same left edge), wholly above or below the page area, by
# one screen of it at most.
function Next($b, $x) {
  if ([double]::IsInfinity($b.Width) -or [Math]::Abs($b.X - $x) -gt 2 -or $b.Width -lt 40 -or $b.Height -lt 10) { return $false }
  return ($b.Bottom -le $r.Top + 2 -and $b.Bottom -gt $r.Top - $r.Height) -or ($b.Top -ge $r.Bottom - 2 -and $b.Top -lt $r.Bottom + $r.Height)
}
# A read that found everything where the last one did. A page that drew its rows again in place has let go of the link it was
# followed by: the same one of this read takes over, at the same place (until 1.23.2 nothing did: the next scroll was not
# followed, and every pass read the whole page).
function SameAgain {
  if (-not $script:anchor -and $firstEl) { $script:anchor = $firstEl; $script:anchorX = $fx; $script:anchorY = $fy; $script:anchorName = $fn; $script:lastDx = 0; $script:lastDy = 0 }
  if ($rest -and ($glideOff -or $moved -or $wasOwed)) { $script:lastDy = 0; [Glide]::Right($readP); Shifted 'settle' }
}
# Is this the page the window has its title from? Asked only when two are as large as each other: for about a second after another tab
# is chosen Firefox calls both the old page and the new one on screen, and the old one's marks and address were kept. A page that
# fills itself with a frame has the window's title too, and the frame has not.
function Titled($d) { try { $n = [string]$d.Current.Name; return $n -ne '' -and $title.StartsWith($n, [StringComparison]::Ordinal) } catch { return $false } }
# The browser window the person sees, when the one in front is none. A link opened by another program is brought to a running Firefox
# by a second one, which puts a hidden window of the first in front (nsWinRemoteClient.cpp). With Firefox in front already it stayed
# there: no page, no address and no marks until the next click. The window watched before, which is where the link opens, or the topmost.
function Shown($h, $p) {
  if ([SW]::IsWindowVisible($h)) { return $h }
  if ($browserPid -eq $fp -and [SW]::IsWindowVisible($browserH)) { return $browserH }
  $p.Refresh()
  if ($p.MainWindowHandle -ne [IntPtr]::Zero) { return $p.MainWindowHandle }
  return $h
}
# Trace only: what the browser said when it was asked for its pages, whenever that differs from the time before.
function Looked {
  $twice = @($docs | Where-Object { -not $_.GetCachedPropertyValue($A::IsOffscreenProperty) }).Count -gt 1   # which of them has the window's title
  $all = @($docs | ForEach-Object { $q = $_.GetCachedPropertyValue($A::BoundingRectangleProperty); "$(if ($_.GetCachedPropertyValue($A::IsOffscreenProperty)) { 'off' } else { 'on' })/$(if ([double]::IsInfinity($q.Width)) { 'none' } else { [int]$q.Width })$(if ($twice) { if ($title.StartsWith([string]$_.Current.Name)) { '/named' } else { '/other' } })" })
  $what = "$(if ($url) { 'address ' + ($url -replace '[^\w:/.?=&-]', '') } else { 'none' }) docs $($all.Count) $($all -join ' ') title $($title -replace '[^\w ]', '') window $([long]$h) front $([long][SW]::GetForegroundWindow()) $(if ([SW]::IsWindowVisible([SW]::GetForegroundWindow())) { 'shown' } else { 'hidden' }) idle $([int]([SW]::IdleMs() / 1000))"
  if (($what -replace ' idle .*') -ne $script:looked) { $script:looked = $what -replace ' idle .*'; [Glide]::Note("look $([long]([DateTime]::UtcNow - [DateTime]'1970-01-01').TotalMilliseconds) $what") }
}
function Resting { $n = [Environment]::TickCount; return ($n - [Glide]::LastMove) -ge 700 -and ($n - [Wheel]::LastWheel) -ge 300 }
function Off($why) { $script:anchor = $null; try { [Wheel]::Enabled = $false; [Wheel]::Area(0, 0, 0, 0); [Glide]::Enabled = $false } catch { }; $script:owed = $false; $script:hoverEl = $null; $script:hoverTried = ''; $script:hoverAsks = 0; if ($script:lastWin -ne '') { $script:lastWin = ''; $script:last = ''; $script:lastLinks = ''; Write-Output ('{"win":null,"why":"' + $why + '"}') } }
while ($true) {
  # Between full looks: follow the anchor about 60 times a second and report how far the page has moved, so the
  # marks move while the page scrolls instead of jumping after it. Wake at once for a command.
  # The wheel is reported only while there are marks to move (a results page in front): never in a game.
  try { [Wheel]::Enabled = [bool]$anchor -or $owed; [Glide]::Enabled = [bool]$anchor -or $owed } catch { }
  $now = [Environment]::TickCount
  $quiet = $lastWin -ne '' -and [SW]::IdleMs() -gt 10000 -and ($now - $lastMoveAt) -gt 10000 -and ($now - $changedAt) -gt 10000
  try { [Glide]::Quiet = $quiet } catch { }
  if ($quiet -and -not $wasQuiet) { Write-Output '{"quiet":true}' }
  if ([Glide]::Trace) { [Glide]::Mark($(if ($needRead) { 3 } else { 4 })); $needRead = $false; if ($quiet -ne $wasQuiet) { [Glide]::Rested($quiet) } }
  $wasQuiet = $quiet
  if ($quiet -and $pause -ge 180 -and $pause -lt 1000) { $pause = 1000 }
  $gotCmd = $false
  $until = $now + $pause
  $moved = $false
  # Nothing to follow (no results page in front, or a game): one quiet wait, not a loop that wakes 60 times a second.
  # A quiet page's longer wait is cut short by the first touch of the mouse or keyboard.
  if (-not $anchor) {
    do {
      $left = $until - [Environment]::TickCount
      if ($pendingLine.Wait([Math]::Max(1, $(if ($quiet) { [Math]::Min(250, $left) } else { $left })))) { $gotCmd = $true; break }
    } while ($quiet -and [SW]::IdleMs() -gt 10000 -and [Environment]::TickCount -lt $until)
  }
  # While the page moves it is followed every 8 ms (every 15 ms when it is still; faster only burns CPU, since a
  # browser updates link positions only every 150-300 ms while it scrolls). The full read waits until the page has
  # been still for 350 ms, so a pause between two of those updates is not taken for the end of a scroll. A full read
  # takes a few hundred milliseconds; done in the middle of a scroll it recorded links at different moments, and the
  # marks jumped back and forth.
  $stillAt = 0; $loopStart = [Environment]::TickCount
  while ($anchor -and -not $gotCmd -and [Environment]::TickCount -lt $until) {
    # The page's pixels moved further than the browser has said its links did: its positions are behind, and the read
    # that settles the page has to wait for them, up to 700 ms after the last move: in eleven
    # live-e2e runs (tests/live-715d32b-frames.txt is one) the browser's positions caught up at most 516 ms after it.
    # Longer only kept the marks where a repaint that looked like a scroll had sent them (1.5 s until 1.20.2).
    try {
      # The clock first: on a page at rest it answers alone, four times a second.
      if ([Environment]::TickCount - [Glide]::LastMove -lt 700 -and ($owed -or [Glide]::Unsure -or [Math]::Abs($readP + $lastDy - [Glide]::Total) -gt 2)) {
        $stillAt = [Environment]::TickCount + 120
        if ($until -lt $stillAt -and $stillAt - $loopStart -lt 5000) { $until = $stillAt }
        # The page stands on the screen and the browser has not said so yet: ask it what is in the middle of the page, once a
        # stop. It looks at its page to answer, and says the links' new places sooner (0.18 s after a Page Down at most in run
        # 51993449959, up to 0.47 s in the two before it). The answer is not used, and no word counts sooner or with less agreement.
        # Only the browser is asked: another program's window over the middle of the page is left alone.
        $stood = [Glide]::Drawn
        if ($r -and $stood -ne $askedAt -and [Environment]::TickCount - $stood -ge 60) {
          $askedAt = $stood; $mx = [int]($r.X + $r.Width / 2); $my = [int]($r.Y + $r.Height / 2)
          if ([SW]::OnTop($browserH, $mx, $my)) { [void]$A::FromPoint((New-Object System.Windows.Point($mx, $my))) }
        }
      }
    } catch { }
    # A page someone is reading, not scrolling, is looked at less and less often: every call costs the browser too.
    # Marks step aside while a page moves anyway, so a scroll noticed a few dozen milliseconds later looks the same.
    $sinceMove = [Environment]::TickCount - $lastMoveAt
    $wait = if ([Environment]::TickCount -lt $stillAt) { 8 } elseif ($sinceMove -lt 1500) { 15 } elseif ($sinceMove -lt 10000) { 40 } elseif ($quiet) { 250 } else { 90 }
    if ($pendingLine.Wait($wait)) { $gotCmd = $true; break }
    # A touch of the mouse or keyboard ends the quiet at once: the usual pace from here, and the page's address within
    # 300 ms. Not a full read at once: the touch may be a scroll starting, and until 1.23.1 that read put marks on the
    # wrong emails, two and a half rows off.
    if ($quiet -and [SW]::IdleMs() -lt 10000) { $quiet = $false; $readAt = [Environment]::TickCount; $until = [Math]::Min($until, $readAt + 300); try { [Glide]::Quiet = $false } catch { }; continue }
    # Quiet, the anchor is asked where it is once a second: each ask costs the browser too, and nothing can scroll.
    if ($quiet -and [Environment]::TickCount - $anchorAt -lt 1000) { continue }
    $anchorAt = [Environment]::TickCount
    if ($anchor) {
      try {
        $ar = $anchor.Current.BoundingRectangle
        # A link that went away reports an empty rectangle: following it would throw every mark to the top corner.
        # Let it go; the next full read places the marks again.
        if ([double]::IsInfinity($ar.Y) -or $ar.Width -lt 1 -or $ar.Height -lt 1) { $anchor = $null; $owed = $true }
        else {
          $dx = [int]$ar.X - $anchorX; $dy = [int]$ar.Y - $anchorY
          if (($dx -ne $lastDx -or $dy -ne $lastDy) -and $doc -and ($doc.Current.IsOffscreen -or ($r -and [Math]::Abs($doc.Current.BoundingRectangle.Y - $r.Y) -gt 2))) {
            # The page went behind another tab (a new tab opened over it): its links "move" by the page area's own
            # offset (80 px in live-e2e) as the tab is hidden, and the page itself moves with them, which a scroll
            # never does. The marks slid with it for 400 ms; gone at once instead, as for a new page. Asked of the page,
            # never of the link: a link scrolled out of view is no other tab, and every mark went with it (1.23.0).
            $anchor = $null; $owed = $false; $lastLinks = ''; $forceRead = $true
            Write-Output (@{ links = @(); covered = 0; for = $url; ends = ''; ms = 0 } | ConvertTo-Json -Compress)
            break
          }
          if (($dx -ne $lastDx -or $dy -ne $lastDy) -and [string]$anchor.Current.Name -cne $anchorName) {
            # The row holds another message now, at the other end of the list: its place says nothing about the page's.
            $anchor = $null; $owed = $true; $moved = $true; $lastMoveAt = [Environment]::TickCount
            break
          }
          if ($dx -ne $lastDx -or $dy -ne $lastDy) {
            $lastDx = $dx; $lastDy = $dy; $moved = $true
            $stillAt = [Environment]::TickCount + 350; $lastMoveAt = [Environment]::TickCount
            # Moving by something the follower was not woken for (a touchpad it cannot hear, the keyboard): it is real, and
            # followed now.
            try { [Glide]::Real($readP + $dy) } catch { }
            Shifted $(if (-not [Glide]::Unsure -and [Math]::Abs($readP + $dy - [Glide]::Total) -le 2) { 'sure' })
            # Never more than 5 s between full reads, even on a page that keeps moving by itself.
            if ($until -lt $stillAt -and $stillAt - $loopStart -lt 5000) { $until = $stillAt }
          } else {
            # Half a second after the wheel last turned, the page's place is said again even if it did not move: a
            # wheel turned over something that does not scroll otherwise leaves the marks where the wheel sent them. On a
            # page at rest that is the last word: a wheel turned while the read before it was on its way made the overlay
            # pass over that one, and marks that had stepped aside stayed away until the next scroll (until 1.23.2).
            $lw = [Wheel]::LastWheel
            if ($lw -ne $confirmedWheel -and [Environment]::TickCount - $lw -gt 500) {
              $confirmedWheel = $lw
              Shifted $(if ((Resting) -and -not [Glide]::Unsure -and [Math]::Abs($readP + $lastDy - [Glide]::Total) -le 2) { 'settle' })
            }
          }
          # The browser's word as before and no jump to explain: nothing to ask.
          if ([Glide]::Word -ne $readP + $dy -or [Glide]::OneJump) {
            if (Jumped $dy) { [Glide]::Right($readP + $dy); Shifted 'sure' }
          }
          if (Settled $dy) { [Glide]::Right($readP + $dy); Shifted 'settle' }
          Doubted ($readP + $dy)
          # The page has moved and new rows have come in: read them now, so they get their marks on the way. The marks on
          # screen are not disturbed (the read is stamped with its own place), and reading takes a fifth of the time at most,
          # or half of it while what was read ahead runs out.
          # Only right after the browser moved its rows, or once it has stopped: it moves them in steps, and a read across one
          # cannot be placed (runs 51665663974 and 51665674131: none was for 2.6 s of a long scroll).
          $now = [Environment]::TickCount; $sinceRead = $now - $readAt; $sinceStep = $now - $lastMoveAt
          if ([Math]::Abs($dy) -ge 40 -and ($sinceStep -lt 10 -or $sinceStep -ge 200) -and (($sinceRead -ge 250 -and $sinceRead -ge 5 * $readMs) -or ($sinceRead -ge 2 * $readMs -and (Short $dy)))) { $forceRead = $true; break }
        }
      } catch { $anchor = $null; $owed = $true }
    }
  }
  # The page has settled: the full read now puts every mark exactly where its link is.
  if ([Glide]::Trace) { [Glide]::Mark(0) }
  if ($moved) { $pause = 60 }
  if ($gotCmd) {
    $cmd = $pendingLine.Result
    if ($null -eq $cmd) { exit }   # the app closed the pipe: it is gone
    $pendingLine = $stdin.ReadLineAsync()
    if ($cmd -match '^above (\d{1,20})$') {
      $overlayH = [IntPtr][long]$Matches[1]
      if ($browserH -ne [IntPtr]::Zero) { [void][SW]::Above($overlayH, $browserH) }
    }
    if ($cmd -match '^raise ([a-z]{2,20})$') {
      $rp = Get-Process -Name $Matches[1] | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
      if ($rp) { [SW]::Raise($rp.MainWindowHandle); Write-Output ('{"raised":"' + $Matches[1] + '"}') } else { Write-Output ('{"noWindow":"' + $Matches[1] + '"}') }
    }
    # The shield's way out of a full-screen page takes the keyboard from it (main.js showGuard).
    if ($cmd -match '^front (\d{1,20})$') { [SW]::Front([IntPtr][long]$Matches[1]) }
    # The island's panel is done with the keyboard: to the browser, if the person has not gone somewhere else meanwhile.
    if ($cmd -eq 'back' -and $overlayH -ne [IntPtr]::Zero -and $browserH -ne [IntPtr]::Zero -and [SW]::GetForegroundWindow() -eq $overlayH) { [SW]::Front($browserH) }
    # A paused site is being checked again: read its links now, not at the next scroll.
    if ($cmd -eq 'reread') { $lastLinks = ''; $forceRead = $true }
    if ($cmd -eq 'wake') { $pause = 1 }
    # The person pressed "Get me out of this page": the browser window last watched is asked to close.
    if ($cmd -eq 'close') {
      $gone = [SW]::Close($browserH)
      Write-Output ('{"closed":' + $(if ($gone) { 'true' } else { 'false' }) + ',"pid":' + [int]$browserPid + '}')
    }
    # The page in front was flagged: watch it for a password or card box, and say when it is closed or left.
    if ($cmd -eq 'flag' -and $browserH -ne [IntPtr]::Zero) {
      $fh = HostOf $pageUrl
      if ($browserH -ne $flagH -or $fh -ne $flagHost) { $flagPw = $false; $flagCard = $false }
      $flagH = $browserH; $flagHost = $fh; $flagAt = [Environment]::TickCount; $flagLook = 0
    }
    continue
  }
  $pause = 300
  if ($flagH -ne [IntPtr]::Zero -and -not [SW]::IsWindow($flagH)) { $flagH = [IntPtr]::Zero; Write-Output '{"left":"closed"}' }
  # A menu or popup the browser opened is in front of the browser's own window, which is the one that holds the page.
  $h = [SW]::Owner([SW]::GetForegroundWindow())
  # The island's panel has the keyboard (overlay.js keyboard): the browser under it is still the window in front.
  if ($overlayH -ne [IntPtr]::Zero -and $h -eq $overlayH) { continue }
  # Development builds only (see start()): look at a named browser wherever it is, so the whole chain can be
  # exercised against a window nobody is looking at. In a released build this name is always empty.
  $testName = '__TEST_PROCESS__'
  if ($testName) { $tp = Get-Process -Name $testName | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1; if ($tp) { $h = $tp.MainWindowHandle } }
  if ($h -eq [IntPtr]::Zero) { continue }
  $fp = 0
  [void][SW]::GetWindowThreadProcessId($h, [ref]$fp)
  # The same window belongs to the same process: look it up once, not on every pass.
  if ($fp -ne $lastPid) { $lastPid = $fp; $lastProc = Get-Process -Id $fp }
  $p = $lastProc
  $fname = $p.ProcessName
  if ($fname -and $fname -ne $lastFront) { $lastFront = $fname; Write-Output (@{ front = $fname; isBrowser = ($browsers -contains $fname) } | ConvertTo-Json -Compress) }
  # Behind another program, minimised, or nobody at the keyboard: the browser is not "in use".
  # No browser in front: asleep, and woken the moment one is (the helper in browsers.js hears it, main.js says "wake").
  # The slow look is only for a helper that has died.
  if (-not $p -or ($browsers -notcontains $fname)) { Off 'not in front'; $pause = $(if ($testName) { 1000 } else { 5000 }); continue }
  $h = Shown $h $p
  if ([SW]::IsIconic($h)) { Off 'minimised'; continue }
  if (-not $testName -and [SW]::IdleMs() -gt 120000) { if (-not $wasIdle) { $wasIdle = $true; Write-Output '{"idle":true}' }; Off 'idle'; continue }
  if ($wasIdle) { $wasIdle = $false; Write-Output '{"awake":true}' }
  Step 'seen'
  # An app installed from the browser (Instagram, WhatsApp, YouTube as a window of their own) runs as the browser's
  # own process, but it is an app, not a browser: it has no address bar. Looked for once per window, and again every
  # few seconds while none is found: a browser that has only just started can answer before its address bar is
  # there, and that once left a whole Edge window unwatched for minutes.
  if ($h -ne $appCheckFor -or ($isApp -and ([Environment]::TickCount - $appCheckAt) -gt 5000)) {
    $appCheckFor = $h; $appCheckAt = [Environment]::TickCount; $isApp = $false
    if (@('chrome', 'msedge', 'brave') -contains $fname) {
      try { $isApp = -not $A::FromHandle($h).FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, 'OmniboxViewViews'))) } catch { $isApp = $false }
    }
  }
  if ($isApp) { Off 'an app, not a browser'; $pause = 1000; continue }
  Step 'kind'

  $url = $null; $r = $null; $doc = $null
  # Finding the page means walking the whole browser window, page included. The page in front only changes with
  # the tab or the title (or on navigation, when the old element stops answering), so the last one is reused for a
  # few seconds when neither changed (15 s on a quiet page: nobody can have switched tabs or followed a link).
  $title = [SW]::Title($h)
  $tick = [Environment]::TickCount
  $reuse = $cachedDoc -and $h -eq $cachedFor -and $title -eq $cachedTitle -and ($tick - $cachedAt) -lt $(if ($quiet) { 15000 } else { 3000 })
  if ($reuse) { try { $said = $cachedDoc.GetUpdatedCache($pageCache); if ($said.GetCachedPropertyValue($A::IsOffscreenProperty)) { $reuse = $false } } catch { $reuse = $false } }
  if ($reuse) { $doc = $cachedDoc }
  try {
    if (-not $reuse) {
      $root = $A::FromHandle($h)
      # A browser keeps a page for every tab. The one in front is the document that is on screen, with the largest
      # area: the first one found is often a background tab, which kept Sentinel on the first tab.
      $best = $null; $bestArea = 0
      $dscope = $docCache.Activate()
      try { $docs = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $docCond) } finally { $dscope.Dispose() }
      foreach ($d in $docs) {
        if ($d.GetCachedPropertyValue($A::IsOffscreenProperty)) { continue }
        $dr = $d.GetCachedPropertyValue($A::BoundingRectangleProperty)
        if ([double]::IsInfinity($dr.Width) -or $dr.Width -lt 1) { continue }
        $area = $dr.Width * $dr.Height
        if ($area -gt $bestArea -or ($area -eq $bestArea -and -not (Titled $best) -and (Titled $d))) { $bestArea = $area; $best = $d }
      }
      $doc = $best
      $cachedDoc = $best; $cachedFor = $h; $cachedTitle = $title; $cachedAt = $tick
      if ($doc) { $said = $doc.GetUpdatedCache($pageCache) }
    }
    # One that has no address to give is not the page: looked for again on the next pass.
    if ($doc -and -not $said.GetCachedPropertyValue($A::IsValuePatternAvailableProperty)) { throw 'no address' }
    if ($doc) { $url = [string]$said.GetCachedPropertyValue($VP::ValueProperty); $r = $said.GetCachedPropertyValue($A::BoundingRectangleProperty) }
  } catch { $url = $null; $cachedDoc = $null }
  if ([Glide]::Trace) { [Glide]::Mark(1) }
  if ([Glide]::Trace -and -not $reuse) { Looked }
  Step 'pages'
  if (-not $url -or -not $r -or [double]::IsInfinity($r.Width) -or $r.Width -lt 200) {
    if ($noDoc -ne $fname) { $noDoc = $fname; $noDocAt = $tick; Write-Output (@{ browser = $fname; nodoc = $true } | ConvertTo-Json -Compress) }
    Off 'no page'; continue
  }
  # How long the browser took to give its page address once it was in front: the log says whether that time was the
  # browser's (a cold start, its accessibility waking up) or the reader's, which looks again every 300 ms.
  if ($noDoc) { Write-Output (@{ browser = $noDoc; docAfter = $tick - $noDocAt } | ConvertTo-Json -Compress) }
  $noDoc = ''
  if (-not $reuse) { Another $doc }
  $pageUrl = $url
  # The flagged page: another site in its window means it was left. Until then, about once a second for two minutes,
  # whether it has a password box or a box labelled for a card number (a sign-in form often appears after a moment).
  if ($flagH -ne [IntPtr]::Zero -and $h -eq $flagH) {
    if ((HostOf $url) -ne $flagHost) { $flagH = [IntPtr]::Zero; Write-Output '{"left":"away"}' }
    elseif (-not ($flagPw -and $flagCard) -and ($tick - $flagAt) -lt 120000 -and ($tick - $flagLook) -gt 1000) {
      $flagLook = $tick
      $edits = $null
      $escope = $editCache.Activate()
      try { $edits = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond) } catch { $edits = $null } finally { $escope.Dispose() }
      $pw = $flagPw; $card = $flagCard
      foreach ($e in @($edits)) {
        if (-not $e) { continue }
        if ($e.GetCachedPropertyValue($A::IsPasswordProperty) -eq $true) { $pw = $true }
        elseif ("$($e.GetCachedPropertyValue($A::NameProperty)) $($e.GetCachedPropertyValue($A::AutomationIdProperty))" -match $cardWords) { $card = $true }
      }
      if ($pw -ne $flagPw -or $card -ne $flagCard) {
        $flagPw = $pw; $flagCard = $card
        Write-Output ('{"fields":{"pw":' + "$pw".ToLower() + ',"card":' + "$card".ToLower() + '}}')
      }
    }
  }
  $isPrivate = $title -match $private
  # Over this browser, and only just: anything opened on top of it stays on top of the marks.
  $browserH = $h; $browserPid = $fp
  if ($overlayH -ne [IntPtr]::Zero) { [void][SW]::Above($overlayH, $h) }

  if ($firstAt -ge 0) {
    Step 'placed'; $cpu = [int]([Diagnostics.Process]::GetCurrentProcess().TotalProcessorTime.TotalMilliseconds - $firstCpu)
    Write-Output (@{ first = ($first -join ', '); cpu = $cpu } | ConvertTo-Json -Compress); $firstAt = -1
  }
  $winKey = "$h|$([int]$r.X)|$([int]$r.Y)|$([int]$r.Width)|$([int]$r.Height)|$isPrivate"
  if ($winKey -ne $lastWin) {
    # The marks went with the old page area (overlay.js setWindow). The last read is forgotten with them, or results that
    # stand where they stood count as already told, and no mark comes back until the page moves (run 52011231244: 32 s).
    $lastWin = $winKey; $lastLinks = ''; $forceRead = $true; $banded = $false; $known = @{}; $maybe = @{}; $ready = $null; $scrollEl = $null; $barEl = $null; $boxEl = $null; $barTries = 0; $barLow = 0; [Glide]::NewPage($url -match $search); $changedAt = $tick
    Write-Output (@{ win = @{ browser = $fname; x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height; private = [bool]$isPrivate } } | ConvertTo-Json -Compress)
    try { [Wheel]::Area([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height) } catch { }
  }

  # A title that turns into a checkout's after the address changed (a page still loading, or a shop's steps on one
  # address) counts as a new page, so it is looked at again.
  $pay = [bool]($title -match $checkoutTitle)
  $payKind = if ($title -match $payCrypto) { 'crypto' } elseif ($title -match $payGift -and $title -notmatch $payNotGift) { 'gift' } else { '' }
  $key = $fname + '|' + $url + '|' + $pay + '|' + $payKind
  if ($key -ne $last) {
    [SW]::Lifts = (Gecko) -or $url -notmatch $mail
    $last = $key; $lastLinks = ''; $anchor = $null; $owed = $false; $banded = $false; $ready = $null; $scrollEl = $null; $barEl = $null; $boxEl = $null; $barTries = 0; $barLow = 0; [Glide]::NewPage($url -match $search); $hidden = @{}; $known = @{}; $maybe = @{}; $forceRead = $true; $changedAt = $tick; $reach = @{}; $pageAt = $tick; $hoverEl = $null; $hoverTried = ''; $hoverAsks = 0
    Write-Output (@{ browser = $fname; url = $url; private = [bool]$isPrivate; search = [bool]($url -match $search); pay = $pay; paykind = $payKind } | ConvertTo-Json -Compress)
  }

  # Reading every link on a page is the expensive part (hundreds of milliseconds on a slow machine). Read again only
  # when something can have changed: a new page or window position, the page moved, the last read found nothing
  # (still loading), nothing to follow the page by, or a few seconds passed (results that load in as you scroll;
  # on a quiet page, nothing scrolls, so every 30 s is enough to catch a panel the page opens by itself: each read with its hit tests is the costliest
  # thing the reader does, and run 44413525750 still measured the reader at 1.9% of one core on a still Google page).
  # Keyboard focus moving (a menu or panel opening in the page, or closing) can cover or uncover results: look again
  # at once, and once more when its opening animation has finished.
  $focusKey = ''
  try { $fe = $A::FocusedElement; if ($fe) { $focusKey = ($fe.GetRuntimeId() -join '.') } } catch { $focusKey = '' }
  if ($focusKey -ne $lastFocus) { $lastFocus = $focusKey; $forceRead = $true; $recheckAt = $tick + 450 }
  if ($recheckAt -and $tick -ge $recheckAt) { $recheckAt = 0; $forceRead = $true }
  # The page's pixels say it moved and its links never did (a repaint that looked like a scroll: a theme change, rows
  # that look alike): read now, and if nothing moved, say where the links really are, or the marks stay where the
  # pixels sent them (seen in live-e2e: two rows below their messages after a theme change).
  $glideOff = $false
  try { $glideOff = [bool]$anchor -and ($owed -or [Glide]::Unsure -or [Math]::Abs($readP + $lastDy - [Glide]::Total) -gt 2) } catch { }
  $needRead = $forceRead -or $moved -or $glideOff -or -not $anchor -or $lastCount -eq 0 -or ($tick - $readAt) -gt $(if ($quiet) { 30000 } else { 2500 })
  if ($needRead -and ($url -match $search -or $url -match $mail)) { $forceRead = $false; $readAt = $tick }
  if ([Glide]::Trace) { [Glide]::Mark(2) }

  # Hover a link, on any other page (results and inboxes have their marks already). Where the pointer is costs
  # nothing; Windows is asked what is under it only when the pointer has stayed put since the last pass (300 ms or
  # more), once per place it rests. Only the link's address and box are read. A mark already shown goes when the
  # pointer leaves the link or the link moves (the page scrolled).
  if ($url -notmatch $search -and $url -notmatch $mail) {
    $cp = New-Object SW+PT
    if ([SW]::GetPhysicalCursorPos([ref]$cp)) {
      $cur = "$($cp.X),$($cp.Y)"
      if ($hoverEl) {
        $hb = $null
        try { $hb = $hoverEl.Current.BoundingRectangle } catch { $hb = $null }
        $gone = -not $hb -or [double]::IsInfinity($hb.Width) -or [Math]::Abs($hb.X - $hoverB.X) -gt 3 -or [Math]::Abs($hb.Y - $hoverB.Y) -gt 3 -or $cp.X -lt $hb.Left - 4 -or $cp.X -gt $hb.Right + 4 -or $cp.Y -lt $hb.Top - 4 -or $cp.Y -gt $hb.Bottom + 4
        if ($gone) { $hoverEl = $null; $hoverTried = ''; $hoverAsks = 0; Write-Output '{"hover":null}' }
      }
      if (-not $hoverEl -and $cur -eq $lastCur -and $cur -ne $hoverTried -and $cp.X -ge $r.Left -and $cp.X -le $r.Right -and $cp.Y -ge $r.Top -and $cp.Y -le $r.Bottom) {
        # A page still being described to Windows answers with nothing, or with its outer frame. One such answer used to
        # be final until the pointer moved, and a dangerous link under a resting pointer got no mark (desktop-e2e
        # 51226172132 is the likely case). Asked up to four times per place, then left alone.
        $hoverAsks++
        if ($hoverAsks -ge 4) { $hoverTried = $cur }
        try {
          $hl = $A::FromPoint((New-Object System.Windows.Point($cp.X, $cp.Y)))
          if ($hl -and $hl.Current.ProcessId -ne $fp) { $hl = $null }
          # The words of a link, or a picture in it, are inside it: a few steps up at most, never past the page.
          for ($i = 0; $hl -and $i -lt 5; $i++) {
            $ct = $hl.Current.ControlType
            if ($ct -eq [System.Windows.Automation.ControlType]::Hyperlink) { break }
            if ($ct -eq [System.Windows.Automation.ControlType]::Document) { $hl = $null; break }
            $hl = $walker.GetParent($hl)
          }
          if ($hl -and $hl.Current.ControlType -eq [System.Windows.Automation.ControlType]::Hyperlink) {
            $hu = $hl.GetCurrentPattern($VP::Pattern).Current.Value
            $hb = $hl.Current.BoundingRectangle
            if ($hu -is [string] -and $hu -match '^https?://' -and -not [double]::IsInfinity($hb.Width) -and $hb.Width -ge 1) {
              $hoverEl = $hl; $hoverB = $hb; $hoverTried = $cur
              $hv = @{ u = $hu; x = [int]$hb.X; y = [int]$hb.Y; w = [int]$hb.Width; h = [int]$hb.Height }
              # The link's words (its name), for a link that shows one site and opens another. Never in a private window.
              $hn = [string]$hl.Current.Name
              if ($hn -and -not $isPrivate) { $hv.n = $hn.Substring(0, [Math]::Min(120, $hn.Length)) }
              Write-Output (@{ hover = $hv } | ConvertTo-Json -Compress)
            }
          }
        } catch { }
      }
      if ($cur -ne $lastCur) { $hoverAsks = 0 }
      $lastCur = $cur
    }
  }

  # On a results page: every link on screen, with where it is, and the ones the page already holds in the results' column
  # just above and below (Next). Addresses, rectangles and what the page shows for the link.
  if ($needRead -and $url -match $search) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $before = AnchorDy
    $found = $null
    $scope = $cache.Activate()
    try { $found = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $linkCond) } catch { $found = $null } finally { $scope.Dispose() }
    $list = New-Object System.Collections.ArrayList
    # While the page moves, what lies over a link cannot be asked (its answer is for another moment), and titles are
    # measured only a little: the read has to be quick. A link covered at the last read at rest stays so.
    $still = Resting; $seenOver = @{}
    $firstEl = $null; $covered = 0; $staleRead = $false; $hitBudget = $sw.ElapsedMilliseconds + 150; $reachLeft = $(if ($still) { 120 } else { 30 }); $midY = $r.Top + $r.Height / 2
    $cand = New-Object System.Collections.ArrayList; $off = New-Object System.Collections.ArrayList; $ahead = New-Object System.Collections.ArrayList
    [Glide]::Mark(5)
    # Where the results show from. While the page moves, only the pixels are asked; they cost nothing.
    $top = if ($still -or -not $banded) { BarBottom } else { [Math]::Max([int]$r.Top, [Glide]::Top) }
    [Glide]::Mark(6)
    if ($found) {
      foreach ($l in $found) {
        if ($l.GetCachedPropertyValue($A::IsOffscreenProperty)) { [void]$off.Add($l); continue }
        if ($list.Count -ge 60) { continue }
        $b = $l.GetCachedPropertyValue($A::BoundingRectangleProperty)
        if ([double]::IsInfinity($b.Width) -or $b.Width -lt 40 -or $b.Height -lt 10) { continue }
        if ($b.Bottom -lt $r.Top -or $b.Top -gt $r.Bottom) { continue }
        # Its place stays the one it was found at, with all the others: by now the page can be further on.
        try { $c = $l.GetUpdatedCache($linkCache) } catch { continue }
        $u = $c.GetCachedPropertyValue($VP::ValueProperty)
        if (-not ($u -is [string]) -or $u -notmatch '^https?://' -or [double]::IsInfinity($c.GetCachedPropertyValue($A::BoundingRectangleProperty).Width)) { continue }
        $n = [string]$c.GetCachedPropertyValue($A::NameProperty)
        $item = @{ u = $u; x = [int]$b.X; y = [int]$b.Y; w = [int]$b.Width; h = [int]$b.Height }
        # A covered link still says which result its neighbours belong to; the app leaves that result without a mark.
        if (-not $still) { if ($hidden[$u]) { $covered++; $item.c = 1; $item.by = $hidden[$u] } }
        # Under the bar it is not covered by a menu: it slides out again, and its mark with it.
        elseif ($b.Bottom - 12 -gt $top -and $sw.ElapsedMilliseconds -lt $hitBudget -and (Covered $l $b)) { $covered++; $item.c = 1; $item.by = $coverHit; $seenOver[$u] = $coverHit }
        if (-not $item.c) { [void]$cand.Add(@{ el = $l; x = $item.x; y = $item.y; w = $item.w; n = $n }) }
        # Google's own redirect (/goto?url=...) hides where a result leads. The address it shows under the result's
        # title is part of the link's name, so the name goes along for those links only.
        # What the results page shows for the link (its title, and on Google the address under it): the page's own
        # words about itself, as the search engine displays them. Google's /goto links hide where they lead; this
        # text is also how that is found (the address Google shows).
        if ($n) { $item.n = $n.Substring(0, [Math]::Min(400, $n.Length)); $tw = TitleReach $l $b $n; if ($tw) { $item.tw = $tw } }
        [void]$list.Add($item)
      }
    }
    if ($still) { $hidden = $seenOver }
    [Glide]::Mark(7)
    # The anchor the page's movement is measured by: the link nearest the middle of the page, of the results' own column.
    # The first one was often a header link (DuckDuckGo's logo) in a bar that hides and comes back while scrolling, so the
    # anchor moved by itself and threw every mark off.
    $column = @(Column $cand)
    $mid = $column | Sort-Object { [Math]::Abs($_.y - $midY) } | Select-Object -First 1
    if ($mid) { $firstEl = $mid.el; $fx = $mid.x; $fy = $mid.y; $fn = $mid.n }
    # Then the results just out of view, by the same column; their titles are measured while the read has time left for it.
    if ($column.Count) {
      $stale = $staleRead; $cx = $column[0].x
      foreach ($l in $off) {
        if ($ahead.Count -ge 60) { break }
        $b = $l.GetCachedPropertyValue($A::BoundingRectangleProperty)
        # Most links out of view are in another column: told apart here, without a call each.
        if ([Math]::Abs($b.X - $cx) -gt 2 -or -not (Next $b $cx)) { continue }
        try { $c = $l.GetUpdatedCache($linkCache) } catch { continue }
        $u = $c.GetCachedPropertyValue($VP::ValueProperty)
        if (-not ($u -is [string]) -or $u -notmatch '^https?://') { continue }
        $item = @{ u = $u; x = [int]$b.X; y = [int]$b.Y; w = [int]$b.Width; h = [int]$b.Height; a = 1 }
        $n = [string]$c.GetCachedPropertyValue($A::NameProperty)
        if ($n) { $item.n = $n.Substring(0, [Math]::Min(400, $n.Length)); $tw = TitleReach $l $b $n; if ($tw) { $item.tw = $tw } }
        [void]$ahead.Add($item)
      }
      if (-not $still) { $staleRead = $stale }
    }
    $sw.Stop(); $readMs = $sw.ElapsedMilliseconds
    [Glide]::Mark(8)
    $lastCount = $list.Count
    # Whether the page can still scroll up and down ("11"; "01" at its top, "10" at its end, "" when it does not say):
    # a wheel turned toward an end the page has reached moves nothing, and the marks must not move either.
    $ends = ''
    try { $sp = $doc.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern).Current; if ($sp.VerticallyScrollable) { $ends = "$([int]($sp.VerticalScrollPercent -gt 0.5))$([int]($sp.VerticalScrollPercent -lt 99.5))" } } catch { $ends = '' }
    $room = Room $doc
    PlaceBar $doc $r $room
    $sig = ((@($list) + @($ahead) | ForEach-Object { "$($_.u)|$($_.x)|$($_.y)|$($_.c)|$($_.tw)" }) -join ';') + "|$ends|$top"
    $dyNow = AnchorDy
    $at = PageAt $before $dyNow
    # The page jumped during this read, and until now it counted as at rest: not placed, the follower sees the jump first.
    # Placed as at rest, it told the pixels' count of a jump they had not seen, and when they did, nothing was left to explain
    # it: no marks for 1.25 s after a second Page Up (runs 52185510554 and 52185514167).
    if ($null -ne $dyNow -and $dyNow -ne $lastDy -and (Resting)) { $at = $null }
    elseif ($null -eq $at -and $column.Count) { $at = Matched (@($list | Where-Object { [Math]::Abs($_.x - $column[0].x) -le 2 }) + @($ahead)) 'u'
      if ($null -ne $at) {
        $once = $maybe; $maybe = @{}; $n = $list.Count + $ahead.Count
        $list = @(Sure $list $at 'u' $once); $ahead = @(Sure $ahead $at 'u' $once)
        if ($list.Count + $ahead.Count -lt $n) { $sig += '|some' }   # the rest are told by the next read, wherever they are then
        if (-not @(@($list) + @($ahead) | Where-Object { $_.y -eq $fy }).Count) { $at = $null }   # nor is a link followed whose own place is not sure
      }
    }
    $rest = Resting
    $wasOwed = $owed; $owed = -not $rest
    # Not placed: the marks on screen go on with the page, and it is read again, in Firefox soon while it moves (as in an inbox).
    if ($null -eq $at) { $forceRead = $true; if (-not $rest -and (Gecko)) { $pause = 60 } }
    elseif ($sig -ne $lastLinks) {
      $lastLinks = $sig; $changedAt = $tick
      if ($rest) { [Glide]::Right($at) }
      Known (@($list) + @($ahead)) $at 'u'
      Write-Output (@{ links = @($list) + @($ahead); p = $at; rest = [int]$rest; covered = $covered; for = $url; ends = $ends; room = $room; clip = @{ top = [Math]::Max($top, [Glide]::Top); bottom = [int]$r.Bottom }; ms = [int]$sw.ElapsedMilliseconds; wheel = "$([Wheel]::Registered)/$([Wheel]::Seen)/$([Wheel]::Enabled)/$([Wheel]::Msgs)" } | ConvertTo-Json -Compress -Depth 4)
      # New positions: the anchor starts again from here. The page's own count goes on.
      $anchor = $firstEl; $anchorX = $fx; $anchorY = $fy; $anchorName = $fn; $lastDx = 0; $lastDy = 0; $readP = $at; $farEnds = $room; $ready = Ahead $ahead ([int]$r.Top) ([int]$r.Bottom)
      try { [Wheel]::Over([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height) } catch { }
      # The band the page is followed by: the left edge of the results' own text, no wider than their shortest title (Strip:
      # the marks stand to the right of the titles, and must not be in it), from the top of the page to its bottom.
      # Only while the page rests (or for a page not followed yet): a band moved in the middle of a scroll has no copy to
      # compare with, and the movement of that moment was lost.
      if ($column.Count -and ($rest -or -not $banded)) {
        if (-not $banded) { $strip = 160 }
        $banded = $true
        # From the top of the page: the rows that do not move with it are the bar.
        $bx = [int][Math]::Max($r.Left, $column[0].x); $by = [int]$r.Top
        $strip = Strip (@($list) + @($ahead)) $bx $strip
        try { [Glide]::Region($bx, $by, [int][Math]::Min($strip, $r.Right - $bx), [int]($r.Bottom - $by)) } catch { }
      }
    } else { SameAgain }
    # A heavy page must not make the reader spin: rest at least twice as long as the read took.
    if ($sw.ElapsedMilliseconds * 2 -gt $pause) { $pause = [int][Math]::Min(3000, $sw.ElapsedMilliseconds * 2) }
    # A light page is read more often, so marks arrive sooner and keep up with scrolling.
    elseif ($sw.ElapsedMilliseconds -lt 70) { $pause = 180 }
    # The page was still moving while it was read: read it again soon, once it has settled.
    if ($staleRead) { $forceRead = $true; $pause = [Math]::Min($pause, 150) }
  }

  # In a webmail inbox: the message rows on screen, as the inbox shows them (sender, subject, preview) and where
  # they are, and the ones the page already holds just above and below them (Near). The words are what the inbox
  # displays in its list; nothing is opened, clicked, scrolled, loaded or marked as read.
  if ($needRead -and $url -match $mail) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    if (-not $scrollEl) { $deepWas = $null }
    # Asked before the rows: rows from before with a place from after would pass for new ones.
    $deep = $(if ($owed -and $null -ne $deepWas) { Deep })
    if ($null -ne $deep) { Doubted ($deepAt + $deep - $deepWas) }
    $before = AnchorDy; $drawn = [Glide]::Drawn
    $rows = $null
    $scope = $rowCache.Activate()
    try { $rows = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $rowCond) } catch { $rows = $null } finally { $scope.Dispose() }
    $list = New-Object System.Collections.ArrayList; $off = New-Object System.Collections.ArrayList
    $firstEl = $null; $midY = $r.Top + $r.Height / 2; $torn = $false; $went = 0
    if ($rows) {
      foreach ($row in $rows) {
        if ($list.Count -ge 40 -or $torn) { break }
        if ($row.GetCachedPropertyValue($A::IsOffscreenProperty)) { [void]$off.Add($row); continue }
        $b = $row.GetCachedPropertyValue($A::BoundingRectangleProperty)
        if ([double]::IsInfinity($b.Width) -or $b.Width -lt 300 -or $b.Height -lt 16 -or $b.Height -gt 220) { continue }
        if ($b.Bottom -lt $r.Top -or $b.Top -gt $r.Bottom) { continue }
        $t = Words $row $b
        if ($t.Length -lt 20) { continue }
        # A middle row stays on screen through more of a scroll in either direction.
        if (-not $firstEl -or [Math]::Abs($b.Y - $midY) -lt [Math]::Abs($fy - $midY)) { $firstEl = $row; $fb = $b; $fx = [int]$b.X; $fy = [int]$b.Y; $fn = $t }
        [void]$list.Add(@{ t = $t.Substring(0, [Math]::Min(600, $t.Length)); x = [int]$b.X; y = [int]$b.Y; w = [int]$b.Width; h = [int]$b.Height })
      }
    }
    # The list's own scroller says where the list shows and how far it can go. Found once per page (a few steps up from a
    # row); none, and the rows on screen have to do.
    $room = $null; $box = $null
    if ($firstEl) {
      if (-not $scrollEl) { $scrollEl = Scroller $walker.GetParent($firstEl) }
      if (-not $scrollEl -and (Gecko)) { $scrollEl = Frame $firstEl }
      if ($scrollEl) { try { $box = $scrollEl.Current.BoundingRectangle; $room = Room $scrollEl } catch { $scrollEl = $null; $box = $null } }
    }
    PlaceBar $scrollEl $box $room
    # Rows just outside the list's box, only where the list has one: without it nothing says what is the same list.
    $ahead = New-Object System.Collections.ArrayList; $probe = $firstEl; $probeB = $fb; $probeT = $fn
    if ($box -and -not [double]::IsInfinity($box.Height) -and $box.Height -ge 120) {
      foreach ($row in $off) {
        if ($ahead.Count -ge 80 -or $torn) { break }
        $b = $row.GetCachedPropertyValue($A::BoundingRectangleProperty)
        if ([double]::IsInfinity($b.Width) -or -not (Near $b $fb $box)) { continue }
        $t = Words $row $b
        if ($t.Length -ge 20) {
          # While the list scrolls, the row followed is the last one still to pass: it is reused latest.
          if ($lastDy -and ($b.Y - $fy) * $lastDy -lt 0) { $firstEl = $row; $fx = [int]$b.X; $fy = [int]$b.Y; $fn = $t }
          [void]$ahead.Add(@{ t = $t.Substring(0, [Math]::Min(600, $t.Length)); x = [int]$b.X; y = [int]$b.Y; w = [int]$b.Width; h = [int]$b.Height; a = 1 })
        }
      }
    }
    # The list moved meanwhile: the row asked about first holds the same message still, or the list gave its rows others halfway.
    if ($probe -and $went -and (Gecko) -and -not $torn -and (Words $probe $probeB) -cne $probeT) { $torn = $true }
    $sw.Stop(); $readMs = $sw.ElapsedMilliseconds
    $lastCount = $list.Count
    # Equal-length previews are common when Gmail recycles a row. The digest
    # is only for comparison here and is never written to a file or the pipe.
    $sig = (@($list) + @($ahead) | ForEach-Object {
      $tag = [Convert]::ToBase64String($mailDigest.ComputeHash([Text.Encoding]::UTF8.GetBytes($_.t)))
      "$tag|$($_.x)|$($_.y)|$($_.w)|$($_.h)"
    }) -join ';'
    $at = PageAt $before (AnchorDy)
    # A long scroll gives the row that was followed another message, and only a page at rest for 700 ms could be placed then. In
    # Firefox a whole read is as good, with not one new picture while it went on and the list where the pixels have it, before and
    # after: in 419 such reads of 7 runs not one of 10894 rows was out of place. A second one that found the same was waited for
    # until 1.23.9, and most pauses of a scroll were over by then. The read at rest still comes (owed). A page too busy to scroll
    # its rows says where they were: the list has not gone as far as the pixels then, and the read is not used.
    # Nor is it while the pixels have lost the page (Behind): count and list are both from before the jump then, and agree.
    $sure = Resting; $agreed = $false
    $whole = (Gecko) -and -not $torn -and -not $went -and $list.Count -and [Glide]::Drawn -eq $drawn -and -not [Glide]::Behind
    $new = $null -ne $deep -and [Math]::Abs(($deep - $deepWas) - ([Glide]::Total - $deepAt)) -le 2
    if ($null -eq $at -and $owed -and $whole -and $new -and (Deep) -eq $deep) { $at = [Glide]::Total; $agreed = $true }
    if ($null -eq $at -and -not $torn) {
      $at = Matched (@($list) + @($ahead))
      # Which rows are sure is asked in Firefox only: Edge drops a read at the first row that moved, and with this and the
      # sooner next read its inbox had more scam marks beside honest rows than 1.23.5 (232 pictures of four runs, 180 before).
      if ($null -ne $at -and (Gecko)) {
        $once = $maybe; $maybe = @{}; $n = $list.Count + $ahead.Count
        $list = @(Sure $list $at 't' $once); $ahead = @(Sure $ahead $at 't' $once)
        if ($list.Count + $ahead.Count -lt $n) { $sig += '|some' }
        # The message followed has a sure place, or the one in the middle is followed, or none is.
        if ($probe -and -not @(@($list) + @($ahead) | Where-Object { $_.y -eq $fy }).Count) { $firstEl = $probe; $fx = [int]$probeB.X; $fy = [int]$probeB.Y; $fn = $probeT }
        if (-not @(@($list) + @($ahead) | Where-Object { $_.y -eq $fy }).Count) { $at = $null }
      }
    }
    if ($torn) { $at = $null }
    $rest = $sure -or $agreed
    $wasOwed = $owed; $owed = -not $sure
    # Not placed: in Firefox again soon, not after the usual pause, or a fast scroll is over before the next try.
    if ($null -eq $at) { $forceRead = $true; if (-not $rest -and (Gecko)) { $pause = 60 } }
    elseif ($sig -ne $lastLinks) {
      $lastLinks = $sig; $changedAt = $tick
      if ($rest) { [Glide]::Right($at); if (Gecko) { $deepWas = Deep; $deepAt = $at } }
      Known (@($list) + @($ahead)) $at
      # The part of the page where the message list shows: rows scrolled out of it are hidden by the inbox (and
      # reported off screen), so the visible rows span it. Marks outside it are clipped by the overlay.
      $clipTop = [int]::MaxValue; $clipBottom = 0
      foreach ($it in $list) { if ($it.y -lt $clipTop) { $clipTop = $it.y }; if ($it.y + $it.h -gt $clipBottom) { $clipBottom = $it.y + $it.h } }
      # A row half under the toolbar gives its whole box, so the rows alone reach too far; the scroller's box does not.
      # Not a scroller as tall as the page: a toolbar can lie over that one.
      if ($box -and $list.Count -and -not [double]::IsInfinity($box.Height) -and $box.Height -ge 120 -and $box.Height -lt $r.Height - 20) { $clipTop = [int][Math]::Max($r.Top, $box.Top); $clipBottom = [int][Math]::Min($r.Bottom, $box.Bottom) }
      $clip = if ($list.Count) { @{ top = $clipTop; bottom = $clipBottom } } else { $null }
      Write-Output (@{ mail = @($list) + @($ahead); p = $at; rest = [int]$rest; clip = $clip; room = $room; for = $url; ms = [int]$sw.ElapsedMilliseconds } | ConvertTo-Json -Compress -Depth 4)
      $anchor = $firstEl; $anchorX = $fx; $anchorY = $fy; $anchorName = $fn; $lastDx = 0; $lastDy = 0; $readP = $at; $farEnds = $room; $ready = $(if ($clip) { Ahead $ahead $clipTop $clipBottom })
      if ($clip) { try { $wx = $(if ($box -and -not [double]::IsInfinity($box.Width)) { $box } else { $fb }); [Wheel]::Over([int]$wx.X, [int]$clipTop, [int]$wx.Width, [int]($clipBottom - $clipTop)) } catch { } }
      # The pixels follow the message list itself (its senders' column). Left to the last results page's band, they
      # watched the wrong part of the screen.
      if ($list.Count -and ($rest -or -not $banded)) { $banded = $true; try { [Glide]::Region([int]$list[0].x, [int]$clipTop, 160, [int]($clipBottom - $clipTop)) } catch { } }
    } else { SameAgain }
    if ($sw.ElapsedMilliseconds * 2 -gt $pause) { $pause = [int][Math]::Min(3000, $sw.ElapsedMilliseconds * 2) }
  }
}
`;

let child = null;
let opts = null;
let state = { active: false, reason: 'Starting', supported: process.platform === 'win32', current: null, window: null, counts: { checked: 0, flagged: 0 } };
const warned = new Map();
const verdicts = new Map();   // url -> { at, fast, mark }
let settleTimer = null;
let restartTimer = null;
// A reader that keeps failing is brought back more and more slowly (3 s doubling up to 5 min), so a machine where it
// cannot run is not made to start PowerShell every few seconds all day. A minute of running resets the pace.
let quickExits = 0;
let retryTimer = null;        // a failed results check, tried again (see checkLinks)
let mailRetryTimer = null;
let latestLinks = null;       // the last list of on-screen links, so late verdicts land where the links are now
let seenResults = { for: null, map: new Map() };   // which result each sitelink on this results page belongs to
let pending = new Set();
let pendingAhead = new Set();   // the same for results just out of view (checkAhead)
let usedMinute = -1;            // the last minute a result in view was checked in: that minute of live scanning is counted
// The flagged page last asked about: { host, private, pw, card }. When it is closed or left with a password or card
// box on it, onTyped asks whether anything was typed there (typedcheck.js). In memory only.
let flagged = null;
let linkEpoch = 0;          // one per full read of the links, so the overlay can tell a new read from a late verdict

let readerReady = false;
let overlayHandle = '';     // the overlay's window, kept just above the browser by the reader
const queued = [];
const raiseWaiters = [];
const closeWaiters = [];
function send(line) {
  if (!child || !child.stdin || child.stdin.destroyed) return false;
  if (!readerReady) { queued.push(line); return true; }
  try { child.stdin.write(`${line}\n`); return true; } catch { return false; }
}

/**
 * Bring a browser's window to the front, maximised, using the reader that is already running: no second
 * PowerShell to start, so it happens at once. Resolves true when a window was raised, false when that browser has
 * no window (the caller then opens it), null when there is no reader to ask.
 */
function raise(processName) {
  if (!child || !/^[a-z]{2,20}$/.test(processName)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { const i = raiseWaiters.indexOf(done); if (i >= 0) raiseWaiters.splice(i, 1); resolve(null); }, 6000);
    const done = (ok) => { clearTimeout(timer); resolve(ok); };
    raiseWaiters.push(done);
    if (!send(`raise ${processName}`)) { raiseWaiters.pop(); clearTimeout(timer); resolve(null); }
  });
}

/**
 * "Get me out of this page": the reader asks the browser window it last watched to close, as its own close button
 * would. Resolves { closed, pid } (pid: that browser's process, for "End the browser" when a page holds the window
 * open), or null when there is no reader to ask. Nothing is typed or clicked in the browser.
 */
function closeBrowser() {
  if (!child) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { const i = closeWaiters.indexOf(done); if (i >= 0) closeWaiters.splice(i, 1); resolve(null); }, 8000);
    const done = (r) => { clearTimeout(timer); resolve(r); };
    closeWaiters.push(done);
    if (!send('close')) { closeWaiters.pop(); clearTimeout(timer); resolve(null); }
  });
}

/** Bring one of Sentinel's own windows (its handle, a decimal string) to the front, keyboard included. Windows lets
 * only the program in front hand that over, so the reader, which taps Alt first as Raise does, asks for it. */
function front(handle) {
  if (/^\d{1,20}$/.test(String(handle || ''))) send(`front ${handle}`);
}

/** A browser just came to the front: look now, not at the end of the reader's rest. */
function wake() { if (readerReady) send('wake'); }

/** The island's panel has finished with the keyboard: the browser gets it back. */
function backToBrowser() { send('back'); }

/** The overlay's window handle (a decimal string): the reader keeps it directly above the browser, never above
 * everything, so the browser's menus and other programs' windows cover it the way they cover the browser. */
function keepAbove(handle) {
  if (!/^\d{1,20}$/.test(String(handle || ''))) return;
  overlayHandle = String(handle);
  if (readerReady) send(`above ${overlayHandle}`);
}

function status() { return { ...state, mode: currentMode(), spent: state.spentUntil ? weekWords(state.spentUntil, state.spentLeft) : null }; }
function currentMode() { return opts && opts.mode && opts.mode() === 'delicate' ? 'delicate' : 'fast'; }
function log(text) { if (opts && opts.onLog) opts.onLog(text); }

function setState(active, reason) {
  // Why live scanning is off belongs in the log: "nothing was checked" must always have a reason on file.
  if (!active && reason && reason !== state.reason) log(`not watching: ${reason}`);
  state = { ...state, active, reason };
  if (opts && opts.onChange) opts.onChange(status());
}

function init(options) {
  opts = options;
  quickExits = 0;   // switched on (again): a fresh start, not the tail of an earlier run of failures
  restart();
}

/*
 * The week's live time is used up. The reader goes on, because the sites on the lists already on this computer still
 * bring their warning; every other page, and every mark on a link or a message, waits for the new week.
 */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
let weekTimer = null;
/** What a person is told while it lasts: the same words in the notification, the tray, the island and the app.
 * `left`: 'delicate' when only fast time is used up and the plan has delicate time the person can switch to. */
function weekWords(until, left) {
  const d = new Date(until);
  const back = `${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })} at ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  const day = d.toLocaleDateString('en-US', { weekday: 'long' });
  const what = left ? 'fast' : 'live';
  return { until, back, left: left || null, title: `${left ? 'Fast' : 'Live'} scanning is paused until ${day}`,
    tray: left ? `fast time used up until ${day}, delicate can be chosen in Settings` : `only known dangers until ${back}`,
    says: `This week's ${what} scanning time is used up. Sites on Sentinel's lists of known dangers still bring a warning. Other pages and links are not checked until ${back}.${left ? ' Delicate scanning still has time: you can switch to it in Settings, under Scanning mode.' : ''}` };
}
/** Is the mode in use out of time, by the account's own numbers? { until, left }, or null. Delicate carries on as fast. */
function spentBy(me) {
  const out = (m) => Boolean(m) && m.limit !== null && m.used >= m.limit;
  if (!me.week || !me.usage || !out(me.usage.fastMinutes)) return null;
  const all = out(me.usage.liveMinutes);
  return all || currentMode() === 'fast' ? { until: me.week.resetsAt, left: all ? null : 'delicate' } : null;
}
/** The person chose another mode. While time is used up, it starts again at once if that mode still has some. */
async function modeChanged() {
  if (!state.spentUntil) return;
  const run = generation;
  const me = await opts.api('/api/v1/auth/me').catch(() => ({}));
  if (run !== generation || !state.spentUntil) return;
  const spent = spentBy(me);
  if (spent) return outOfTime(spent.until, spent.left);
  timeAgain();
  lookAgain();
}
/** The page in front, checked now that there is time. */
function lookAgain() {
  if (state.current && state.current.url && !sitePaused()) check(state.current).catch(() => {});
}
function outOfTime(until, left = null) {
  const at = Number(until) > 0 ? Number(until) : Date.now() + 60 * 60 * 1000;
  if (!child || (state.spentUntil === at && state.spentLeft === left)) return;   // an answer that came after scanning was stopped changes nothing
  log(`this week's ${left ? 'fast' : 'live'} time is used up: only known dangers are warned about until ${new Date(at).toISOString()}`);
  state = { ...state, spentUntil: at, spentLeft: left };
  clearTimeout(retryTimer);
  clearTimeout(mailRetryTimer);
  latestLinks = null;
  if (opts.onMarks) opts.onMarks({ marks: [] });
  // By the clock on the wall, looked at every minute: one long timer would be wrong after a sleep or a changed clock.
  clearInterval(weekTimer);
  weekTimer = setInterval(() => {
    const now = Date.now();
    if (now < state.spentUntil && now >= state.spentUntil - WEEK_MS) return;
    timeAgain();
    lookAgain();
  }, 60 * 1000);
  if (weekTimer.unref) weekTimer.unref();
  if (opts.onSpent) opts.onSpent(weekWords(at, left));
  if (opts.onChange) opts.onChange(status());
}
function timeAgain() {
  clearInterval(weekTimer);
  state = { ...state, spentUntil: null };
  log('there is live time again: pages and links are checked');
  if (opts.onChange) opts.onChange(status());
  send('reread');
}

let generation = 0;
async function restart() {
  stop(null, true);
  // Two restarts can overlap (the tray and the app, or two clicks). Only the newest may start a reader,
  // or the older reader would be orphaned: never stopped, and still feeding this module.
  const mine = ++generation;
  let me;
  if (!state.supported) return setState(false, 'Live scanning is available on Windows');
  if (!opts.enabled()) return setState(false, 'Live scanning is off');
  if (!opts.getToken()) return setState(false, 'Sign in to start live scanning');
  try {
    me = await opts.api('/api/v1/auth/me');
    if (mine !== generation) return;
    if (!me.plan.features.liveScanning && !me.plan.features.liveFast) return setState(false, 'Live scanning is not part of this plan');
  } catch (err) {
    if (mine !== generation) return;
    if (err.status === 401) return setState(false, 'Sign in to start live scanning');
    // "Will retry" has to be true: a scanner that is still starting answers a minute later.
    restartTimer = setTimeout(() => restart(), 30000);
    return setState(false, 'Sentinel is offline. Trying again shortly.');
  }
  if (mine !== generation) return;
  start();
  const spent = spentBy(me);
  if (spent) outOfTime(spent.until, spent.left);
}

/** The pay pause's title rules (shared/paywords.js), written into the reader as single-quoted PowerShell strings. */
function payTitles(body) {
  const { TITLE } = require('../shared/paywords');
  const q = (t) => t.replace(/'/g, "''");
  return body.replace('__PAY_GIFT__', () => q(TITLE.gift)).replace('__PAY_NOT_GIFT__', () => q(TITLE.notGift)).replace('__PAY_CRYPTO__', () => q(TITLE.crypto));
}

/**
 * The reader is too long for a command line (Windows allows 32,767 characters, and -EncodedCommand more than
 * doubles its size), so it is written to a file and a short loader runs it. The loader carries the file's SHA-256
 * and refuses to run a file that changed after it was written.
 */
function readerLaunch(body, dir) {
  const hash = crypto.createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex').toUpperCase();
  const file = path.join(dir, `sentinel-reader-${hash.slice(0, 12)}.ps1`);
  const q = (t) => t.replace(/'/g, "''");
  const loader = [
    `$f = '${q(file)}'`,
    '$s = [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8)',
    '$h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($s))).Replace(\'-\', \'\')',
    `if ($h -ne '${hash}') { [Console]::Error.WriteLine('the reader file changed after it was written'); exit 3 }`,
    'Invoke-Expression $s'
  ].join('\n');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(loader, 'utf16le').toString('base64')];
  return { file, args };
}

function start() {
  const testProcess = opts.testProcess && /^[a-z]{2,20}$/.test(opts.testProcess) ? opts.testProcess : '';
  if (testProcess) log(`TEST MODE: reading ${testProcess} wherever it is, not the window in front`);
  const src = /\$src = @"([\s\S]*?)"@/.exec(SCRIPT)[1];
  const dll = opts.helperDll ? path.join(path.dirname(String(opts.helperDll)), `reader-helper-${crypto.createHash('sha256').update(src).digest('hex').slice(0, 12)}.dll`) : '';
  const helper = dll.replace(/'/g, "''");
  // The end-to-end run (scripts/live-e2e.ps1) serves a stand-in inbox on this computer, since a test desktop cannot
  // sign in to real webmail. Only a page on 127.0.0.1 can be added this way.
  const inboxPort = /^\d{2,5}$/.test(String(process.env.SENTINEL_TEST_INBOX || '')) ? process.env.SENTINEL_TEST_INBOX : '';
  let body = payTitles(SCRIPT.replace('__TEST_PROCESS__', () => testProcess).replace('__HELPER_DLL__', () => helper));
  if (inboxPort) body = body.replace("$mail = '^https://(", () => `$mail = '^http://127\\.0\\.0\\.1:${inboxPort}/mail/|^https://(`);
  try {
    const { file, args } = readerLaunch(body, opts.helperDll ? path.dirname(String(opts.helperDll)) : os.tmpdir());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, 'utf8');
    // Readers and helpers from earlier versions are never used again.
    try {
      for (const name of fs.readdirSync(path.dirname(file))) {
        const old = (/^sentinel-reader-[0-9A-F]{12}\.ps1$/.test(name) && name !== path.basename(file))
          || (/^reader-helper-[\w-]+\.dll$/.test(name) && dll && name !== path.basename(dll));
        if (old) try { fs.unlinkSync(path.join(path.dirname(file), name)); } catch { /* still in use: next time */ }
      }
    } catch { /* best effort */ }
    child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    // Below normal priority: reading the browser must never compete with the browser.
    try { require('os').setPriority(child.pid, require('os').constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
  } catch (err) {
    log(`could not start the reader: ${err.message}`);
    return setState(false, `Live scanning could not start (${err.message})`);
  }
  log('reader started');
  const mine = child;
  const startedAt = Date.now();
  let errText = '';
  child.on('error', (err) => {
    if (child !== mine) return;
    log(`reader failed: ${err.message}`);
  });
  child.stdin.on('error', () => { /* the reader exited; its exit handler takes it from here */ });
  child.stderr.on('data', (c) => { if (errText.length < 600) { errText += c.toString('utf8'); } });
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  });
  child.on('exit', (code) => {
    if (child !== mine) return;   // stopped on purpose, or already replaced
    log(`reader exited (${code})${errText ? `: ${errText.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
    child = null;
    setWindow(null);
    if (!state.active) return;
    // Keep watching: the reader is cheap to bring back.
    setState(false, 'Live scanning stopped. Starting it again.');
    quickExits = Date.now() - startedAt > 60000 ? 0 : quickExits + 1;
    restartTimer = setTimeout(() => restart(), Math.min(300000, 3000 * 2 ** Math.max(0, quickExits - 1)));
  });
  setState(true, null);
}

function stop(reason, silent) {
  clearTimeout(settleTimer);
  clearTimeout(retryTimer);
  clearTimeout(mailRetryTimer);
  clearTimeout(restartTimer);
  clearInterval(weekTimer);
  state.spentUntil = null;
  const old = child;
  child = null;
  readerReady = false;
  queued.length = 0;
  for (const r of raiseWaiters.splice(0)) r(null);
  for (const r of closeWaiters.splice(0)) r(null);
  if (old) { try { old.kill(); } catch { /* gone */ } }
  state.current = null;
  latestLinks = null;
  flagged = null;
  setWindow(null);
  generation++;
  if (!silent) setState(false, reason || 'Live scanning is off');
}

function setWindow(win) {
  // One line when a browser starts or stops being watched (never for a private window), so the log can answer "is it working?".
  const was = state.window;
  if (win && !win.private && (!was || was.browser !== win.browser)) log(`watching ${win.browser}: page area ${win.w}x${win.h} at ${win.x},${win.y}`);
  if (!win && was && !was.private) log('no browser in front: resting');
  state.window = win;
  if (opts && opts.onWindow) opts.onWindow(win);
}

function onLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.ready) {
    readerReady = true;
    for (const line of queued.splice(0)) send(line);
    if (overlayHandle) send(`above ${overlayHandle}`);   // a restarted reader learns where the overlay is again
    return;
  }
  if (msg.raised || msg.noWindow) { const r = raiseWaiters.shift(); if (r) r(Boolean(msg.raised)); return; }
  if ('closed' in msg) { const r = closeWaiters.shift(); if (r) r({ closed: msg.closed === true, pid: Number(msg.pid) || 0 }); return; }
  if (msg.front) { if (msg.isBrowser) log(`${msg.front} is in front`); return; }
  if (msg.docAfter !== undefined) { log(`${msg.browser} gave its page address ${Math.round(Number(msg.docAfter) || 0)} ms after it first gave none`); return; }
  if (msg.nodoc) { log(`${msg.browser} is in front, but Windows gave no page address (a start page, a dialog over the page, or the browser's accessibility is off)`); return; }
  if (msg.first) { log(`first look: ${msg.first} ms, ${Number(msg.cpu) || 0} ms of it processor time`); return; }
  if (msg.idle) { log('nobody at the keyboard: paused'); return; }
  if (msg.awake) { log('in use again'); return; }
  if (msg.note) { if (/^rest /.test(msg.note)) log(`still page, millions of cycles by kind of work: ${msg.note.slice(5)}`); trace(`B ${msg.note}`); return; }
  if (msg.quiet) { log('page still and nobody at the mouse or keyboard: looking less often'); return; }
  if (msg.woke) { log('the first touch of the mouse or keyboard after the rest: looking at the page at once'); return; }
  if ('win' in msg) {
    if (!msg.win) { clearTimeout(settleTimer); state.current = null; latestLinks = null; }
    setWindow(msg.win || null);
    return;
  }
  if (msg.wheelError) { log(`wheel following could not start: ${String(msg.wheelError).slice(0, 200)}`); return; }
  if (typeof msg.wheel === 'number') { if (opts.onWheel && latestLinks) opts.onWheel({ delta: msg.wheel, t: msg.t }); return; }
  if ('grab' in msg) { if (opts.onGrab && latestLinks) opts.onGrab({ x: Number(msg.grab[0]), y: Number(msg.grab[1]), t: msg.t, up: msg.up === 1 }); return; }
  if ('mouse' in msg) { if (opts.onPointer) opts.onPointer(msg.mouse ? { x: Number(msg.mouse[0]), y: Number(msg.mouse[1]) } : null); return; }
  if (msg.glideError) { log(`page following by pixels could not start: ${String(msg.glideError).slice(0, 200)}`); return; }
  // The page's own pixels moved by dy since the last frame (Glide): the surest word on a scroll, a frame late.
  if (msg.px) { if (opts.onPixels && latestLinks) opts.onPixels({ dy: msg.px.dy, p: msg.px.p, t: msg.px.t, took: msg.px.c, lone: msg.px.lone === 1, top: msg.px.top }); return; }
  if (msg.shift) { if (opts.onShift && latestLinks) opts.onShift({ dx: msg.shift.dx, dy: msg.shift.dy, p: msg.shift.p, t: msg.shift.t, settle: msg.shift.settle === 1, sure: msg.shift.sure === 1 }); return; }
  if ('hover' in msg) return onHover(msg.hover);
  if (msg.links) return onLinks(msg);
  if (msg.mail) return onMail(msg);
  if (msg.fields) return onFields(msg.fields);
  if (msg.left) return onLeft(msg.left);
  if (!msg.url) return;

  clearTimeout(settleTimer);
  latestLinks = null;
  if (!/^https?:\/\//i.test(msg.url)) { state.current = null; if (opts.onPage) opts.onPage(null); return; }
  // Sentinel's own pages and the app's server are not "sites".
  if (opts.origin && msg.url.startsWith(opts.origin)) { state.current = null; if (opts.onPage) opts.onPage(null); return; }
  const page = { browser: msg.browser, url: msg.url, private: Boolean(msg.private), search: Boolean(msg.search), checkout: msg.pay === true, paykind: msg.paykind === 'gift' || msg.paykind === 'crypto' ? msg.paykind : '', at: Date.now() };
  // What a private window shows is never kept, not even in memory the app's window can read.
  state.current = page.private ? { browser: page.browser, url: null, private: true, at: page.at } : page;
  if (opts.onPage) opts.onPage(page);
  if (sitePaused()) return;
  settleTimer = setTimeout(() => check(page).catch(() => {}), SETTLE_MS);
}

/** The person paused the site in front from the island (main.js): no check of it, its links or its messages. */
function sitePaused() {
  const u = state.current && state.current.url;
  if (!u || !opts.paused) return false;
  try { return opts.paused(new URL(u).hostname); } catch { return false; }
}

/** The site in front was paused just now, or is to be checked again: its marks go, or it is checked at once. */
function pauseChanged() {
  if (sitePaused()) { clearTimeout(settleTimer); latestLinks = null; return; }
  if (state.current && state.current.url) check(state.current).catch(() => {});
  send('reread');
}

async function check(page) {
  let host;
  try { host = new URL(page.url).hostname; } catch { return; }
  // A results page is the search engine's own; its links are what matter, and they are checked one by one.
  if (page.search) {
    if (state.spentUntil) { if (opts.onUnchecked) opts.onUnchecked(status().spent); return; }
    if (opts.onVerdict) opts.onVerdict({ page, badge: null, label: 'Search results' });
    return;
  }

  let verdict;
  let answer;
  try {
    // Exposure alerts (switched on by the person) ask the server to remember a clean page; a private window never.
    const remember = !page.private && Boolean(opts.remember && opts.remember());
    // Your sites (on unless switched off): a clean page counts towards learning the sites the person uses.
    const learn = !page.private && Boolean(opts.learn && opts.learn());
    const tz = remember || learn ? { tz: new Date().getTimezoneOffset() } : {};
    ({ verdict, ...answer } = await opts.api('/api/v1/live/visit', { url: page.url, private: page.private, mode: currentMode(), ...(page.checkout ? { checkout: true } : {}), ...(page.paykind ? { paykind: page.paykind } : {}), ...(remember ? { remember: true } : {}), ...(learn ? { learn: true } : {}), ...tz }));
    noteMode(answer);
    if (state.spentUntil) timeAgain();
  } catch (err) {
    const spent = err.code === 'live_hours_exhausted';
    if (spent) outOfTime(err.resetsAt, err.left);
    else log(`check failed${page.private ? '' : ` for ${host}`}: ${err.status || ''} ${err.code || err.message}`);
    // Refused, not a hiccup: stop reading the browser altogether. A reader left running would keep asking, and the
    // gold mask would keep saying "scanning" while nothing is checked.
    if (err.status === 401) stop('Sign in to start live scanning');
    else if (err.status === 403) stop('Live scanning is not part of this plan');
    // Out of time, the scanner still says when a site is on its lists: that warning goes on like any other.
    if (!spent || !err.known) {
      if (opts.onUnchecked && state.current && state.current.at === page.at) opts.onUnchecked(status().spent);
      return;
    }
    verdict = err.known;
    answer = {};
  }
  const badge = (verdict && verdict.overall && verdict.overall.badge) || null;
  const label = verdict && verdict.overall ? verdict.overall.label : 'Checked';
  const stillThere = Boolean(state.current) && state.current.at === page.at;
  // A fake virus alert (kinds.js "Tech support scam") of any colour: the tech-support scam shield watches for it.
  const support = Boolean(verdict && verdict.threats && verdict.threats.scam && verdict.threats.scam.kind === 'support');
  const first = verdict && verdict.reasons && verdict.reasons[0];
  if (opts.onVerdict && stillThere) opts.onVerdict({ page, badge, label, kind: worstKind(verdict), support, why: first && first.text ? String(first.text) : '' });
  // Before you pay: a shop's checkout whose address is young or unknown (the scanner decides). The log says that it
  // was shown, never where.
  if (answer.pay && stillThere && opts.onPay && opts.onPay(answer.pay, page)) log(`before you pay: shown (${answer.pay.young ? 'a young shop' : 'a shop of unknown age'})`);
  // Pay pause: a page that sells gift cards or sends crypto (main.js decides whether something recent calls for it).
  if (answer.paypage && stillThere && opts.onPayPage) opts.onPayPage({ page, kind: answer.paypage === 'crypto' ? 'crypto' : 'gift' });
  count(page.private, badge);
  if (opts.onChecked && !page.private) opts.onChecked({ browser: page.browser, url: page.url, host, badge, label, at: Date.now() });
  // A flagged page: the reader looks for a password or card box on it, and says when it is closed or left.
  if ((badge === 'red' || badge === 'orange') && stillThere && opts.onTyped) {
    if (!flagged || flagged.host !== host) flagged = { host, private: page.private, pw: false, card: false };
    send('flag');
  }
  if (badge !== 'red' && badge !== 'orange') return;
  const last = warned.get(host);
  if (last && Date.now() - last < RECHECK_MS) return;
  warned.set(host, Date.now());
  if (warned.size > 500) warned.clear();
  opts.onThreat({ browser: page.browser, url: page.url, host, verdict, private: page.private });
}

/** What the server actually used. Delicate that is used up (or not in the plan) carries on as fast, and the person is told once. */
function noteMode(answer) {
  const used = answer && answer.mode;
  const fellBack = (answer && answer.fellBack) || null;
  if (!used || (state.usedMode === used && state.fellBack === fellBack)) return;
  state = { ...state, usedMode: used, fellBack, live: answer.live || state.live };
  if (fellBack) log(`delicate scanning is not available (${fellBack}); carrying on in fast mode`);
  if (opts.onChange) opts.onChange(status());
}

/** A running total for the app's Live panel. Numbers only, and a private window adds nothing to them. */
let countTimer = null;
function count(isPrivate, badge) {
  if (isPrivate) return;
  state.counts = { checked: state.counts.checked + 1, flagged: state.counts.flagged + (badge ? 1 : 0) };
  if (countTimer) return;
  countTimer = setTimeout(() => { countTimer = null; if (opts && opts.onChange) opts.onChange(status()); }, 1500);
}

/** Which mask a verdict wears: the threat with the worst badge. */
function worstKind(verdict) {
  const rank = { red: 3, orange: 2, yellow: 1 };
  let best = 'scam';
  let top = 0;
  for (const [kind, t] of Object.entries((verdict && verdict.threats) || {})) {
    const r = rank[t && t.badge] || 0;
    if (r > top) { top = r; best = kind; }
  }
  return best;
}

const ENGINE_HOSTS = /(^|\.)(google\.[a-z.]+|gstatic\.com|googleusercontent\.com|youtube\.com|bing\.com|microsoft\.com|msn\.com|live\.com|duckduckgo\.com|duck\.ai|brave\.com|yahoo\.com|ecosia\.org|startpage\.com|yandex\.[a-z.]+|mojeek\.com)$/i;

/**
 * Where a search engine's own redirect link really goes. Bing wraps every result in Edge ("bing.com/ck/a?...&u=a1"
 * + the address in base64), Google sometimes ("/url?q="), DuckDuckGo's plain pages too ("/l/?uddg="), Yahoo always
 * (".../RU=<address>/RK="). Unwrapped, the result is checked like any other; left wrapped, it was skipped as the
 * engine's own link, and a Bing results page got no marks at all. Ads ("bing.com/aclk") cannot be unwrapped: they
 * are only a redirect on Bing's side.
 */
// The address Google shows under a result's title ("https://www.paypal.com › cshelp › contact-us"), from the link's
// name. The title before it is the website's own words and could imitate an address, so the last one is taken:
// Google writes that one, from where the link really goes. Shortened parts ("help_login_...") are left out.
function citedAddress(name) {
  const text = String(name || '');
  const cite = /(?:^|\s)(https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,63})((?:\s[›>]\s[^\s›>]+)*)/gi;
  let last = null;
  for (let m; (m = cite.exec(text));) last = m;
  if (!last) return null;
  const parts = last[2].split(/\s[›>]\s/).map((p) => p.trim()).filter(Boolean);
  const kept = [];
  for (const p of parts) { if (/\.\.\.|…/.test(p)) break; kept.push(encodeURIComponent(p)); }
  return `${last[1]}/${kept.join('/')}`;
}

function unwrapResult(u, name) {
  const host = u.hostname;
  let target = null;
  try {
    if (/(^|\.)google\.[a-z.]+$/.test(host) && u.pathname === '/goto') target = citedAddress(name);
    else
    if (/(^|\.)bing\.com$/.test(host) && u.pathname === '/ck/a') {
      const v = u.searchParams.get('u') || '';
      if (v.startsWith('a1')) target = Buffer.from(v.slice(2), 'base64url').toString('utf8');
    } else if (/(^|\.)bing\.com$/.test(host) && /^\/(aclk|aclick)$/.test(u.pathname)) {
      // An ad: the advertiser's address, percent-encoded, then base64.
      const v = u.searchParams.get('u') || '';
      if (v) target = decodeURIComponent(Buffer.from(v, 'base64url').toString('utf8'));
    } else if (/(^|\.)google\.[a-z.]+$/.test(host) && u.pathname === '/url') {
      target = u.searchParams.get('q') || u.searchParams.get('url');
    } else if (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/(pagead\/)?aclk$/.test(u.pathname)) {
      target = u.searchParams.get('adurl');
    } else if (/(^|\.)duckduckgo\.com$/.test(host) && u.pathname.startsWith('/l/')) {
      target = u.searchParams.get('uddg');
    } else if (/(^|\.)duckduckgo\.com$/.test(host) && u.pathname === '/y.js') {
      // An ad: the ad network's own link (u3, unwrapped in turn), or at least the advertiser's site.
      let inner = null;
      try { inner = unwrapResult(new URL(u.searchParams.get('u3'))); } catch { /* none */ }
      if (inner) return inner;
      const site = u.searchParams.get('ad_domain');
      if (site && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(site)) target = `https://${site}/`;
    } else if (/(^|\.)search\.yahoo\.com$/.test(host)) {
      const m = /\/RU=([^/]+)\//.exec(u.pathname);
      if (m) target = decodeURIComponent(m[1]);
    } else if (/(^|\.)facebook\.com$/.test(host) && u.pathname === '/l.php') {
      // Links shared on Facebook, and Outlook's "safe links" in mail: the address rides along (hover a link).
      target = u.searchParams.get('u');
    } else if (/(^|\.)safelinks\.protection\.outlook\.com$/.test(host)) {
      target = u.searchParams.get('url');
    }
    if (!target) return null;
    const t = new URL(target);
    return t.protocol === 'http:' || t.protocol === 'https:' ? t : null;
  } catch {
    return null;
  }
}

// Pages anyone can publish on the search engines' own domains: checked like any result, never skipped as the
// engine's own links (phishing on Google Sites, Docs and Forms is common).
const USER_PAGES_ON_ENGINES = /^((sites|docs|drive|forms)\.google\.com|forms\.gle|storage\.googleapis\.com|[a-z0-9-]+\.blogspot\.com)$/i;

// Ad-click trackers an ad goes through before the shop: the shop's address rides along in a parameter, sometimes not
// even encoded (DoubleClick Search puts it last, raw, so everything after "ds_dest_url=" is the address).
const TRACKERS = /(^|\.)(clickserve\.dartsearch\.net|ad\.doubleclick\.net|googleadservices\.com|pixel\.everesttech\.net|click\.linksynergy\.com|go\.redirectingat\.com|[a-z0-9-]*\.?genieshopping\.com|ad\.atdmt\.com|clk\.tradedoubler\.com)$/i;
function trackerTarget(u) {
  if (!TRACKERS.test(u.hostname)) return null;
  const raw = /[?&]ds_dest_url=(https?:\/\/.+)$/i.exec(u.href);
  const candidates = raw ? [raw[1]] : [];
  for (const k of ['adurl', 'url', 'murl', 'u', 'dest', 'destination', 'targeturl', 'redirect', 'r']) {
    const v = u.searchParams.get(k);
    if (v) candidates.push(v);
  }
  for (const c of candidates) {
    try { const t = new URL(/^https?%3a/i.test(c) ? decodeURIComponent(c) : c); if (t.protocol === 'https:' || t.protocol === 'http:') return t; } catch { /* next */ }
  }
  return null;
}

const APP_STORES =/^(apps\.apple\.com|play\.google\.com|apps\.microsoft\.com|chromewebstore\.google\.com|microsoftedge\.microsoft\.com|addons\.mozilla\.org)$/i;

// Hosts where every page belongs to someone different: one mark per page there, not one per host.
const SHARED_HOSTS = /(^|\.)(sites\.google\.com|docs\.google\.com|drive\.google\.com|forms\.gle|dropbox\.com|onedrive\.live\.com|1drv\.ms|notion\.site|linktr\.ee|medium\.com|substack\.com|reddit\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|tiktok\.com|linkedin\.com|youtube\.com|github\.com|gitlab\.com|t\.me|wixsite\.com|weebly\.com|blogspot\.com)$/i;

/**
 * One mark per search result, beside its main link. A result's sitelinks (PayPal: Login, Sign up, Contact us...)
 * sit close under its title and share its site: they join that result's mark. A citation chip in an AI answer (a
 * small link) joins its site's main link wherever that is. Two separate results from the same site, further apart,
 * each keep their own mark: one marked and one not looked like a mistake. On shared hosts, each page is its own.
 */
const SAME_RESULT_PX = 150;   // links of one site this close together (vertically) belong to one result
const SAME_PAGE_PX = 40;      // a second link to the same page this close under the first is the same result (further
                              // down, it is another result that happens to lead to the same page)
// The site an address belongs to: its last two labels (three under a country's own co., com., org. ...), so a
// result's sitelink on another of its site's hosts (securepayments.paypal.com under paypal.com) joins it.
function siteOf(host) {
  const parts = host.split('.');
  const n = parts.length >= 3 && /^[a-z]{2}$/.test(parts[parts.length - 1]) && /^(co|com|org|net|gov|edu|ac|or|ne|go)$/.test(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-n).join('.');
}
// seen: what this results page showed before (a sitelink -> its result's page), so a result's sitelinks left on screen
// after its title scrolled away don't each become a result of their own. A sitelink is its page and its place across the
// screen, which scrolling never changes: by its page alone, a page that was a sitelink of the first result and also a
// result of its own further down lost its mark there (until 1.23.1: most of a DuckDuckGo page for one well-known site).
const placeOf = (page, l) => `${page} ${l.x || 0} ${l.w || 0}`;
function resultLinks(links, pageUrl, seen = new Map(), most = MAX_LINKS) {
  let pageHost = '';
  try { pageHost = new URL(pageUrl).hostname; } catch { /* keep all */ }
  const brand = pageHost.split('.').slice(-2, -1)[0] || '';   // duckduckgo, bing, google
  const groups = [];   // { key, page, head (x of its first link), link (where the mark goes), left, wide, top, bottom }
  const chips = [];
  const members = [];   // [the link's place, its page, its group]
  for (const l of links) {
    let u;
    try { u = new URL(l.u); } catch { continue }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    const engines = (h) => (h === pageHost || ENGINE_HOSTS.test(h)) && !USER_PAGES_ON_ENGINES.test(h);
    if (engines(u.hostname)) {
      // The engine's own link, unless it is a redirect to a result.
      u = unwrapResult(u, l.n);
      if (!u || engines(u.hostname)) continue;
    }
    const behind = trackerTarget(u);
    if (behind) u = behind;
    // The engine's own app in an app store ("Get the DuckDuckGo browser" in its menu) is its own link too.
    if (APP_STORES.test(u.hostname) && brand && u.href.toLowerCase().includes(brand)) continue;
    const host = u.hostname.replace(/^www\./, '');
    const key = SHARED_HOSTS.test(host) ? `${host}${u.pathname.split('/').slice(0, 3).join('/')}` : siteOf(host);
    const { n: name, by: _by, ...box } = l;   // by is for review only
    // The result's title, as the search engine shows it: what the page says it is (see the scanner's X01 and U24).
    const link = { ...box, u: u.href, ...(l.a ? { ahead: true } : {}), ...(name ? { title: String(name).slice(0, 200) } : {}) };
    // Google shortens a long address ("signin > i-have-a-problem-wi..."), so several results can come down to one page.
    // Each keeps a mark of its own, told apart by Google's own link to it: one mark per page left the others bare.
    if (/^https?:\/\/[^/]+\/goto\?/.test(l.u)) link.instance = ':' + markKey(l.u).slice(0, 8);
    const page = host + u.pathname.replace(/\/+$/, '') + u.search;
    if ((l.w || 0) < 100 && (l.h || 0) < 24) { chips.push({ key, link }); continue; }
    // A second link to the same page (or a part of it) is the same result. A sitelink sits just under its result,
    // indented or clearly narrower than the result's title. A separate result from the same site starts where the
    // one before it started, with a link about as wide (DuckDuckGo opens each result with a small site-name link,
    // then the title further left; its ads' sitelinks line up with the ad but are much narrower). Height says
    // nothing: DuckDuckGo's sitelinks carry their description and are as tall as a title.
    const x = l.x || 0, w = l.w || 0;
    const near = groups.find((g) => g.key === key && l.y >= g.top && l.y < g.bottom + SAME_RESULT_PX
      && ((g.page === page && l.y <= g.bottom + SAME_PAGE_PX) || (!(Math.abs(x - g.head) < 4 && w >= 0.5 * g.headW) && (x >= g.left + 4 || w < 0.75 * g.wide))));
    if (!near) {
      const g = { key, page, head: x, headW: w, link, cands: [link], left: x, wide: w, top: l.y, bottom: l.y + (l.h || 0) };
      groups.push(g); members.push([placeOf(page, link), page, g]); continue;
    }
    members.push([placeOf(page, link), page, near]);
    if (near.page === page) near.cands.push(link);
    near.left = Math.min(near.left, x);
    near.wide = Math.max(near.wide, w);
    near.bottom = Math.max(near.bottom, l.y + (l.h || 0));
  }
  // The mark goes beside the title: the topmost link to the result's own page that is sized like one (a single
  // line in title type, taller than the address line under it). Not simply the widest: a Bing ad's description is a link too, wider than its
  // title, and the mark landed in the middle of the text. A Google result is one tall link: then the widest.
  for (const g of groups) {
    if (!g.cands || g.cands.length < 2) continue;
    const widest = g.cands.reduce((a, c) => ((c.w || 0) > (a.w || 0) ? c : a));
    const title = g.cands.filter((c) => (c.h || 0) >= 22 && (c.h || 0) <= 34 && (c.w || 0) >= 0.4 * (widest.w || 0)).sort((a, b) => a.y - b.y)[0];
    g.link = title || widest;
  }
  // A group that was part of another result last time, whose title is now off screen, went with that title.
  const heads = new Set(groups.map((g) => g.page));
  for (let i = groups.length - 1; i >= 0; i--) {
    const was = seen.get(placeOf(groups[i].page, groups[i].link));
    if (was && was !== groups[i].page && !heads.has(was)) groups.splice(i, 1);
  }
  for (const [place, page, g] of members) if (groups.includes(g) && page !== g.page) seen.set(place, g.page);
  // A small link with no bigger link of its site on screen is a result of its own.
  for (const c of chips) if (!groups.some((g) => g.key === c.key)) groups.push({ key: c.key, link: c.link, top: c.link.y, bottom: c.link.y + (c.link.h || 0) });
  // A result whose title is covered (by a menu the page opened, or a bar at the top) gets no mark at all: not one
  // moved onto its sitelinks. In reading order (top to bottom), at most MAX_LINKS.
  return groups.filter((g) => !g.link.c).map((g) => g.link).sort((a, b) => a.y - b.y || a.x - b.x).slice(0, most);
}

function markFor(url) {
  const hit = verdicts.get(url);
  if (!hit || Date.now() - hit.at >= VERDICT_TTL_MS) return null;
  // Delicate that fell back to fast (used up, or not in the plan) takes fast answers; otherwise they are asked again.
  if (hit.fast && currentMode() === 'delicate' && !state.fellBack) return null;
  return hit.mark;
}

const markKey = (u) => crypto.createHash('sha1').update(u).digest('base64url').slice(0, 12);

function publishMarks() {
  if (!latestLinks || !opts.onMarks) return;
  opts.onMarks({
    for: latestLinks.for,
    epoch: latestLinks.epoch,
    p: latestLinks.p,          // the page's place when these positions were true, on the count every movement is said on
    rest: latestLinks.rest,
    clip: latestLinks.clip || null,
    ends: latestLinks.ends || '',
    room: latestLinks.room || null,
    checking: latestLinks.links.filter((l) => !l.ahead && !markFor(verdictKey(l))).length,
    // `k` keeps each mark on its own element in the overlay while results scroll in and out. A hash, so no address
    // reaches the overlay window.
    // `title` stops in overlay.js, which only takes from it how wide the title is drawn when the browser did not say (tw).
    marks: latestLinks.links.map((l) => ({ x: l.x, y: l.y, w: l.w, h: l.h, tw: l.tw || 0, title: l.title || '', k: markKey(l.u) + (l.instance || ''), row: l.u.startsWith('mail:'), ahead: Boolean(l.ahead), ...(markFor(verdictKey(l)) || { pending: true }) }))
  });
}

// How far the page (or message list) can still go up and down from here, in pixels, or null when the browser did not say.
const roomOf = (msg) => (Array.isArray(msg.room) && msg.room.length === 2 && msg.room.every((n) => Number.isFinite(n) && n >= -2) ? { up: Math.max(0, msg.room[0]), down: Math.max(0, msg.room[1]) } : null);

// The part of the page where its results or messages show, in screen rows: marks outside it are cut off.
const clipOf = (msg) => (msg.clip && Number.isFinite(msg.clip.top) && Number.isFinite(msg.clip.bottom) ? { top: msg.clip.top, bottom: msg.clip.bottom } : null);

/**
 * Results read a moment ago that have scrolled just out of view, at most one screen away: their marks stay where they
 * are on the page, so scrolling back finds them there. Nothing is read for it. Not when the page changed meanwhile and the
 * old places are wrong: a result both reads hold has moved on it, or its height is another (something opened or came in
 * below the last result in view, which moves none of those). Where the browser gives no height, two results both reads
 * hold have to agree once the page rests: the one the page is followed by always agrees with itself.
 */
function stillNear(was, links, msg) {
  const clip = clipOf(msg);
  if (!was || was.for !== msg.for || !clip || !Number.isFinite(was.p) || !Number.isFinite(msg.p)) return [];
  const now = new Map(links.map((l) => [l.u, l.y]));
  const old = was.links.map((l) => ({ ...l, y: l.y + msg.p - was.p, ahead: true }));
  if (old.some((l) => now.has(l.u) && Math.abs(now.get(l.u) - l.y) > 3)) return [];
  const room = roomOf(msg);
  if (was.room && room ? Math.abs(was.room.up + was.room.down - room.up - room.down) > 3 : msg.rest === 1 && old.filter((l) => now.has(l.u)).length < 2) return [];
  const tall = clip.bottom - clip.top;
  return old.filter((l) => !now.has(l.u) && ((l.y + l.h <= clip.top + 2 && l.y > clip.top - tall) || (l.y >= clip.bottom - 2 && l.y < clip.bottom + tall)));
}

async function onLinks(msg) {
  if (sitePaused()) return;
  if (state.spentUntil) return;
  const page = state.window ? { private: Boolean(state.window.private) } : { private: false };
  if (seenResults.for !== msg.for) seenResults = { for: msg.for, map: new Map() };
  const read = Array.isArray(msg.links) ? msg.links : [];
  const links = resultLinks(read.filter((l) => l.a !== 1), msg.for, seenResults.map);
  // The ones just out of view, told apart on their own: they can take no mark or place from one in view.
  const next = read.some((l) => l.a === 1) ? resultLinks(read, msg.for, new Map(seenResults.map), 3 * MAX_LINKS).filter((l) => l.ahead) : [];
  // The end-to-end run on a GitHub desktop (scripts/live-e2e.ps1) asks for what the reader saw; nobody else sets this.
  if (process.env.SENTINEL_LINK_DUMP && !page.private) {
    dump({ for: msg.for, covered: msg.covered || 0, raw: msg.links, marked: links.map((l) => l.u) });
  }
  const fresh = !latestLinks || latestLinks.for !== msg.for;
  // A page read while it was still loading has no results yet: say so again when they arrive, or the log reads
  // "0 results" for a page that is fully marked.
  const arrived = !fresh && latestLinks.links.length === 0 && links.length > 0;
  latestLinks = { for: msg.for, links: links.concat(next, stillNear(latestLinks, links.concat(next), msg)), p: msg.p, rest: msg.rest === 1, epoch: ++linkEpoch, ends: /^[01]{2}$/.test(msg.ends) ? msg.ends : '', room: roomOf(msg), clip: clipOf(msg) };
  if ((fresh || arrived) && !page.private) {
    log(`results page: ${links.length} results on screen and ${next.length} just outside, read in ${msg.ms} ms${msg.wheel ? ` (wheel ${msg.wheel})` : ''}`);
    state.lastResults = { count: links.length, ms: msg.ms, at: Date.now() };
  }
  publishMarks();   // positions first: marks already known move at once
  await checkLinks(links, page, msg.for);
}

/**
 * The results just out of view, so their marks are there when they scroll in. The quick check only (the lists and the
 * checklist; no registry is asked about a site nobody has looked at), counted nowhere, and asked only in a minute of live
 * scanning that a result in view has already used. In view, a result is checked and counted as if this had not been.
 */
async function checkAhead(page, forUrl) {
  if (!latestLinks || latestLinks.for !== forUrl || Math.floor((Date.now() + 1000) / 60000) !== usedMinute) return;
  const waiting = latestLinks.links.filter((l) => l.ahead && !markFor(l.u) && !pendingAhead.has(l.u));
  if (!waiting.length) return;
  const urls = [...new Set(waiting.map((l) => l.u))];
  const mode = currentMode();
  urls.forEach((u) => pendingAhead.add(u));
  try {
    for (let i = 0; i < urls.length; i += 60) {
      const part = urls.slice(i, i + 60);
      const { byUrl } = await opts.api('/api/v1/live/batch', { urls: part, private: page.private, mode, quick: true, ahead: true, hints: page.private ? undefined : hintsFor(waiting, part, forUrl) });
      for (const u of part) if (byUrl && byUrl[u] && !markFor(u)) verdicts.set(u, { at: Date.now(), fast: mode !== 'delicate', early: true, mark: markOf(byUrl[u]) });
    }
  } catch (err) {
    log(`results just outside: check failed: ${err.status || ''} ${err.code || err.message}`);   // asked again once in view
  } finally {
    urls.forEach((u) => pendingAhead.delete(u));
  }
  publishMarks();
}
function markOf(v) {
  const badge = (v.overall && v.overall.badge) || null, kind = worstKind(v);
  return { badge, kind, label: v.overall ? v.overall.label : 'Checked', reason: badge || (v.overall && v.overall.level === 'caution') ? reasonLine(v.reasons, kind) : '' };
}

/**
 * Check the results on screen that have no mark yet. A check that fails (the network dropped, the scanner is
 * restarting) is tried again a few seconds later: a results page left still would otherwise never be marked,
 * because nothing on it changes to cause another read.
 */
/**
 * What the results page says about each result, for the scanner to read without opening anything: the title the
 * search engine shows, and what was searched for ("q" on Google, Bing and DuckDuckGo, "p" on Yahoo).
 */
function searchQuery(forUrl) {
  try { const s = new URL(forUrl).searchParams; return String(s.get('q') || s.get('p') || s.get('query') || '').slice(0, 200); } catch { return ''; }
}
function hintsFor(links, urls, forUrl) {
  const query = searchQuery(forUrl);
  const hints = {};
  for (const u of urls) {
    const l = links.find((x) => x.u === u);
    if ((l && (l.title || l.words)) || query) hints[u] = { title: (l && l.title) || '', query, ...(l && l.words ? { text: l.words } : {}) };
  }
  return hints;
}

// A hovered link's verdict depends on its words too (X02): kept apart from the same address's verdict without them.
const verdictKey = (l) => (l.words ? `${l.u}\n${l.words}` : l.u);

async function checkLinks(links, page, forUrl) {
  clearTimeout(retryTimer);
  const known = (l) => markFor(verdictKey(l)) && !verdicts.get(verdictKey(l)).early;
  const waiting = links.filter((l) => !known(l) && !pending.has(verdictKey(l)));
  if (!waiting.length) return checkAhead(page, forUrl);
  const missing = [...new Set(waiting.map((l) => l.u))];
  waiting.forEach((l) => pending.add(verdictKey(l)));
  const store = (byUrl, final, fast) => {
    for (const l of waiting) {
      const v = byUrl && byUrl[l.u];
      if (!v) continue;
      const mark = markOf(v);
      verdicts.set(verdictKey(l), { at: Date.now(), fast, mark });
      if (final) count(page.private, mark.badge);
    }
  };
  try {
    const started = Date.now();
    const mode = currentMode();
    const minute = Math.floor(started / 60000);
    // Delicate is shown in two steps: the quick answer (lists and checklist, a few ms) goes on screen at once, and
    // the researched answer replaces it when it lands. Nobody waits five seconds for a mark.
    if (mode === 'delicate' && !page.private) {
      const quick = await opts.api('/api/v1/live/batch', { urls: missing, private: false, mode, quick: true, hints: hintsFor(links, missing, forUrl) });
      store(quick.byUrl, false, false);   // shown until the researched answer replaces it
      publishMarks();
      log(`results marked: ${missing.length} in ${Date.now() - started} ms (quick pass)`);
      usedMinute = minute; checkAhead(page, forUrl);
    }
    const { byUrl, ...answer } = await opts.api('/api/v1/live/batch', { urls: missing, private: page.private, mode, hints: page.private ? undefined : hintsFor(links, missing, forUrl) });
    noteMode(answer); usedMinute = minute;
    if (!page.private) log(`results checked: ${missing.length} in ${Date.now() - started} ms (${answer.mode || 'fast'})`);
    store(byUrl, true, (answer.mode || mode) !== 'delicate');
    if (verdicts.size > 2000) { for (const k of [...verdicts.keys()].slice(0, 1000)) verdicts.delete(k); }
  } catch (err) {
    log(`results check failed: ${err.status || ''} ${err.code || err.message}`);
    if (err.code === 'live_hours_exhausted') {
      outOfTime(err.resetsAt, err.left);
      // A results page has no verdict of its own; a hovered link does not unsay the one its page has.
      if (opts.onUnchecked && !String(forUrl).startsWith('hover:')) opts.onUnchecked(status().spent);
    } else if (err.status !== 401 && err.status !== 403) {
      retryTimer = setTimeout(() => {
        if (child && latestLinks && latestLinks.for === forUrl) checkLinks(latestLinks.links.filter((l) => !l.ahead), page, forUrl).catch(() => {});
      }, RETRY_MS);
    }
  } finally {
    waiting.forEach((l) => pending.delete(verdictKey(l)));
  }
  publishMarks();
  await checkAhead(page, forUrl);
}

/** The flagged page has a password box or a card box (the reader's word: only the kind of box, never what is in it). */
function onFields(f) {
  if (!flagged) return;
  const pw = flagged.pw || f.pw === true;
  const card = flagged.card || f.card === true;
  // Which kind of box, never the site.
  if (pw && !flagged.pw) log('typed check: the flagged page has a password box');
  if (card && !flagged.card) log('typed check: the flagged page has a card number box');
  flagged = { ...flagged, pw, card };
}

/** The flagged page was closed, or its window moved on to another site. */
function onLeft(how) {
  const f = flagged;
  flagged = null;
  if (f && (f.pw || f.card) && opts.onTyped) opts.onTyped({ ...f, how: how === 'closed' ? 'closed' : 'away' });
}

/**
 * Hover a link: the link the pointer rests on, on a page that is not a results page or an inbox, gets one mark beside
 * it, checked like a result. Where it really leads is read through the redirect wrappers sites put around links. A
 * link within the site in front is left alone: the page itself was checked when it opened.
 */
function hoverLink(h, pageUrl) {
  let u;
  try { u = new URL(h.u); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u = unwrapResult(u) || u;
  u = trackerTarget(u) || u;
  let pageHost = '';
  try { pageHost = new URL(pageUrl).hostname; } catch { /* a private window: its address is not kept */ }
  if (pageHost && siteOf(u.hostname.replace(/^www\./, '')) === siteOf(pageHost.replace(/^www\./, ''))) return null;
  // Its words, as the page shows them: the scanner flags a link that shows one site and opens another (X02).
  // Only words that could name a site go: an address, or a few words. The same test as the companion's (content/hover.js).
  const shown = String(h.n || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const words = /\w\.\w/.test(shown) || (shown && shown.split(' ').length <= 5) ? shown : '';
  return { u: u.href, x: h.x, y: h.y, w: h.w, h: h.h, ...(words ? { words } : {}) };
}

async function onHover(h) {
  if (sitePaused()) return;
  if (state.spentUntil) return;
  const cur = state.current;
  if (!h) {
    if (latestLinks && latestLinks.hover) { latestLinks = { ...latestLinks, links: [], epoch: ++linkEpoch }; publishMarks(); }
    return;
  }
  if (!cur || (latestLinks && !latestLinks.hover)) return;
  const link = hoverLink(h, cur.url);
  if (!link) return;
  const page = { private: Boolean(cur.private) };
  // Not an address: no search words or titles go along as hints for a hovered link (see hintsFor).
  const forUrl = `hover:${markKey(link.u)}`;
  // The words never leave a private window, and are never logged.
  if (page.private) delete link.words;
  latestLinks = { for: forUrl, links: [link], epoch: ++linkEpoch, hover: true };
  publishMarks();
  await checkLinks([link], page, forUrl);
  const mark = markFor(verdictKey(link));
  // Whether it was flagged, never the address.
  if (!page.private) log(`link under the pointer: ${mark ? mark.badge || 'clean' : 'not checked'}`);
}

/**
 * One inbox row as the inbox shows it: "unread, PayPal, Your account is limited, 3:45 PM, Dear customer...".
 * The first short part is usually the sender, the next the subject, and what follows is the body.
 * A row with no such label is read as its cells' words with nothing between them ("PayPal Your account is limited - Dear
 * customer..."): where the sender ends cannot be told, so the words up to the dash or the time are both the name and the
 * subject, and the whole row is the body: nothing said across a guessed border goes unseen. Until 1.23.8 all of it was
 * taken for the sender's name and cut at 120 characters.
 * Only ever a displayed name (fromName), whatever it looks like: a sender chooses it, and the list shows no address.
 */
function mailFromRow(text) {
  const parts = String(text).split(/,\s+/).map((p) => p.trim()).filter((p) => p && !/^(unread|read|starred|important|has attachment|flagged|pinned)$/i.test(p));
  // A label has its date or time between commas, before the text; a row without one only ends in it.
  const dated = parts.some((p, i) => i > 1 && i < 7 && (/^\d{1,2}[:.]\d\d(\s?[AP]M)?$/i.test(p) || (i < parts.length - 1 && p.length <= 20 && /\d/.test(p))));
  const labelled = parts.length > 1 && parts[0].length <= 60 && (dated || (parts.length === 2 && !/\s[-\u2013\u2014]\s/.test(parts[0])));
  if (!labelled) {
    const all = parts.join(', ');
    const cut = /\s[-\u2013\u2014]\s|\s\d{1,2}:\d\d(?:\s?[AP]M)?\s/i.exec(all);
    const head = all.slice(0, cut && cut.index <= 300 ? cut.index : 300);
    return { fromName: head.slice(0, 120), subject: head, body: all.slice(0, 1500) };
  }
  const subject = (parts[1] || '').slice(0, 300);
  return { fromName: (parts[0] || '').slice(0, 120), subject, body: parts.slice(2).join(' ').slice(0, 1500) };
}

const rowKey = (text) => `mail:${require('crypto').createHash('sha1').update(String(text)).digest('hex').slice(0, 20)}`;

/**
 * One entry per message. An inbox can expose a message twice (the row, and a list item inside it): each was checked
 * on its own and got a mark of its own, so one email showed a tick and a mask side by side. Of rows that overlap on
 * screen, the widest (the whole message row) is kept.
 */
function distinctRows(rows) {
  const kept = [];
  for (const r of [...rows].sort((a, b) => b.w - a.w)) {
    const clash = kept.some((k) => Math.min(k.y + k.h, r.y + r.h) - Math.max(k.y, r.y) > Math.min(k.h, r.h) / 2);
    if (!clash) kept.push(r);
  }
  return kept.sort((a, b) => a.y - b.y);
}

// Separate visual identities for identical previews. Only one verdict is
// needed per distinct preview, and no message text stays in latestLinks.
function mailPositions(rows) {
  const counts = new Map();
  return rows.map(({ u, x, y, w, h, ahead }) => {
    const n = counts.get(u) || 0;
    counts.set(u, n + 1);
    return { u, x, y, w, h, ahead, instance: n ? ':' + n : '' };
  });
}

async function onMail(msg) {
  if (sitePaused()) return;
  if (state.spentUntil) return;
  const run = generation;
  const forUrl = msg.for;
  const isPrivate = Boolean(state.window && state.window.private);
  const rows = distinctRows((Array.isArray(msg.mail) ? msg.mail : []).map((r) => ({ u: rowKey(r.t), x: r.x, y: r.y, w: r.w, h: r.h, text: r.t, ahead: r.a === 1 })));

  // The end-to-end run's dump only: each read's rows as the reader compared them (name length and box), so a read that
  // differed from the last can be told apart from one that did not.
  if (process.env.SENTINEL_LINK_DUMP && !isPrivate) {
    dump({ for: msg.for, mailRead: (msg.mail || []).map((r) => [String(r.t || '').length, r.x, r.y, r.w, r.h, r.a || 0]), ms: msg.ms });
  }
  const fresh = !latestLinks || latestLinks.for !== msg.for;
  const clip = clipOf(msg);
  const failures = fresh ? 0 : latestLinks.failures || 0;
  latestLinks = { for: msg.for, links: mailPositions(rows), p: msg.p, rest: msg.rest === 1, clip, room: roomOf(msg), epoch: ++linkEpoch, failures };
  if (fresh && !isPrivate) log(`inbox: ${rows.filter((r) => !r.ahead).length} messages on screen and ${rows.filter((r) => r.ahead).length} just outside, read in ${msg.ms} ms`);
  publishMarks();
  // A message counts as checked, or flagged, once it is in view: not while it waits just outside the list.
  const tally = () => latestLinks.links.forEach((l) => {
    const hit = l.ahead ? null : verdicts.get(l.u);
    if (hit && !hit.counted) { hit.counted = true; count(isPrivate, hit.mark.badge); }
  });
  tally();
  const inView = new Set(rows.filter((r) => !r.ahead).map((r) => r.u));
  const unique = new Map(rows.map((r) => [r.u, r]));
  const missing = [...unique.values()].filter((r) => !markFor(r.u) && !pending.has(r.u));
  if (!missing.length) return;
  missing.forEach((r) => pending.add(r.u));
  const requested = new Set(missing.map((r) => r.u));
  let locked = false;
  const scanned = new Map();   // the end-to-end run's dump only: each message's reasons as the scan returned them
  try {
    // Those in view first and shown at once; then the ones just outside. The scanner takes 50 at a time.
    const ahead = missing.filter((r) => !inView.has(r.u));
    for (const batch of [missing.filter((r) => inView.has(r.u)), ahead.slice(0, 50), ahead.slice(50)]) {
      if (!batch.length) continue;
      const { results } = await opts.api('/api/v1/live/email', { preview: true, emails: batch.map((r) => ({ key: r.u, ...mailFromRow(r.text) })) });
      if (generation !== run || sitePaused()) return;
      for (const item of results || []) {
        const v = item.verdict;
        if (!v || !v.overall || !requested.delete(item.key)) continue;
        const badge = (v.overall && v.overall.badge) || null;
        const kind = worstKind(v);
        verdicts.set(item.key, { at: Date.now(), mark: { badge, kind, partial: v.overall.partial === true, label: v.overall ? v.overall.label : 'Checked', reason: badge || (v.overall && v.overall.level === 'caution') ? reasonLine(v.reasons, kind) : '' } });
        if (process.env.SENTINEL_LINK_DUMP) scanned.set(item.key, { kind, reasons: v.reasons || [] });
        if (verdicts.size > 2000) { for (const k of [...verdicts.keys()].slice(0, 1000)) verdicts.delete(k); }
      }
      if (!latestLinks || latestLinks.for !== forUrl) return;
      tally();
      publishMarks();
    }
  } catch (err) {
    // Email checks are part of Pro and up: on another plan the inbox is simply left unmarked.
    locked = err.status === 403 || err.status === 401;
    if (!locked) log(`inbox check failed: ${err.status || ''} ${err.code || 'no response'}`);
  } finally {
    missing.forEach((r) => pending.delete(r.u));
  }
  if (generation !== run || !latestLinks || latestLinks.for !== forUrl || sitePaused()) return;
  if (latestLinks.links.some((l) => requested.has(l.u))) {
    // Retry from a fresh foreground read so no message text is held by a timer.
    if (!locked && latestLinks.failures < 2) {
      clearTimeout(mailRetryTimer);
      mailRetryTimer = setTimeout(() => {
        if (run === generation && latestLinks?.for === forUrl && !sitePaused()) send('reread');
      }, 1200 * ++latestLinks.failures);
    } else {
      // An unavailable check is neither a pending animation nor a clear tick.
      latestLinks.links = latestLinks.links.filter((l) => !requested.has(l.u));
    }
  } else if (!requested.size) latestLinks.failures = 0;
  // The end-to-end run's stand-in inbox (see onLinks): what each message got.
  if (process.env.SENTINEL_LINK_DUMP && !isPrivate) {
    const got = rows.map((r) => { const m = markFor(r.u); return { t: r.text.slice(0, 70), y: r.y, badge: m ? m.badge : 'none', label: m ? m.label : '', reason: m ? m.reason : '', ...(scanned.get(r.u) || {}) }; });
    dump({ for: msg.for, inbox: got });
  }
  publishMarks();
}

module.exports = { init, restart, modeChanged, stop, status, raise, front, wake, closeBrowser, keepAbove, backToBrowser, pauseChanged, _test: { resultLinks, unwrapResult, hoverLink, worstKind, mailFromRow, distinctRows, mailPositions, stillNear, readerLaunch, hintsFor, payTitles, SCRIPT } };
