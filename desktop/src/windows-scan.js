'use strict';
/**
 * Ask the Windows antimalware provider to inspect a bounded buffer. The helper
 * has no commands for opening documents, running samples, changing protection
 * or acting on files. Its only input is a digest and a base64-encoded path,
 * both read as data on stdin. Use one process at a time and retire it at idle.
 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const { MAX_FILE_BYTES } = require('../shared/filescan');

const HELPER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.Runtime.InteropServices;

public static class SentinelFileCheck {
  [DllImport("amsi.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern int AmsiInitialize(string appName, out IntPtr context);
  [DllImport("amsi.dll", ExactSpelling=true)]
  static extern void AmsiUninitialize(IntPtr context);
  [DllImport("amsi.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern int AmsiScanBuffer(IntPtr context, byte[] data, uint length, string name, IntPtr session, out int result);

  static string Read(IntPtr context, string line) {
    string[] pair = line.Split(' ');
    if (pair.Length != 2 || pair[0].Length != 64) return "unavailable";
    string file = Encoding.UTF8.GetString(Convert.FromBase64String(pair[1]));
    using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
      long length = stream.Length;
      if (length < 1 || length > ${MAX_FILE_BYTES}) return "changed";
      byte[] data = new byte[(int)length];
      int at = 0;
      while (at < data.Length) {
        int n = stream.Read(data, at, data.Length - at);
        if (n == 0) return "changed";
        at += n;
      }
      using (var hash = SHA256.Create()) {
        string actual = BitConverter.ToString(hash.ComputeHash(data)).Replace("-", "");
        if (!String.Equals(pair[0], actual, StringComparison.OrdinalIgnoreCase)) return "changed";
      }
      int result;
      int hr = AmsiScanBuffer(context, data, (uint)data.Length, Path.GetFileName(file), IntPtr.Zero, out result);
      // ERROR_NOT_READY: no antimalware provider is running on this computer (real-time protection off), so there is
      // nobody to ask. Not a failed check: the same as a computer without the Windows check.
      if (hr == unchecked((int)0x80070015)) return "off";
      if (hr != 0 || result < 0) return "unavailable";
      if (result >= 32768) return "detected";
      if (result >= 16384 && result <= 20479) return "policy";
      return result <= 1 ? "clear" : "inconclusive";
    }
  }

  public static void Run() {
    IntPtr context;
    if (AmsiInitialize("Sentinel Desktop", out context) != 0 || context == IntPtr.Zero) return;
    try {
      string line;
      while ((line = Console.ReadLine()) != null) {
        try { Console.WriteLine(Read(context, line)); }
        catch { Console.WriteLine("unavailable"); }
        Console.Out.Flush();
      }
    } finally { AmsiUninitialize(context); }
  }
}
'@
[SentinelFileCheck]::Run()
`;

let helper = null;
let queued = Promise.resolve();
let backoffUntil = 0;
let epoch = 0;
const current = new Map();
const replies = new Set(['detected', 'clear', 'inconclusive', 'unavailable', 'policy', 'changed', 'off']);

function retire(h, failed = false) {
  if (helper !== h) return;
  helper = null;
  clearTimeout(h.timer);
  if (failed) backoffUntil = Date.now() + 30000;
  if (h.resolve) h.resolve('unavailable');
  try { h.child.stdin.end(); } catch { /* process closed */ }
  if (failed) { try { h.child.kill(); } catch { /* already stopped */ } }
}

function start() {
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const ps = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', HELPER],
    { cwd: system, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const h = helper = { child, timer: null, resolve: null };
  const failed = () => retire(h, true);
  child.on('error', failed).on('exit', failed);
  child.stdin.on('error', failed);
  let line = '';
  child.stdout.setEncoding('utf8').on('error', failed).on('data', (s) => {
    if (helper !== h || !h.resolve) return;
    line += s;
    if (line.length > 64) return failed();
    if (!line.includes('\n')) return;
    const status = line.trim();
    if (!replies.has(status)) return failed();
    if (!['clear', 'detected', 'off'].includes(status)) log(`windows check: answered "${status}"`);   // the window can only say it was not conclusive
    line = '';
    clearTimeout(h.timer);
    const done = h.resolve;
    h.resolve = null;
    h.timer = setTimeout(() => retire(h), 12000);
    // 'off': no antimalware provider is running. Said apart from 'skipped' so the result can say Windows' check did not run.
    done(status);
  });
  return h;
}

/**
 * How long Windows may take before the check counts as unanswered. A flat 7 s covered starting PowerShell and
 * compiling the helper as well as reading the file, and on a slow computer a 24 MB file ran out of it (run
 * 50174717099: "did not return a conclusive result" after 14 s, where it normally takes under a second). So the
 * deadline grows with the file and with a cold start, and while Sentinel's own checks are still running (`others`)
 * Windows keeps its turn: waiting for it then costs the person nothing.
 */
const deadline = (size, cold) => (cold ? 15000 : 7000) + Math.ceil(size / (1024 * 1024)) * 400;

function ask(file, sha256, size, others) {
  if (Date.now() < backoffUntil) return 'unavailable';
  const cold = !helper;
  const h = helper || start();
  clearTimeout(h.timer);
  const started = Date.now();
  return new Promise((resolve) => {
    h.resolve = resolve;
    const expire = () => {
      if (h.resolve !== resolve) return;
      log(`windows check: no answer after ${Math.round((Date.now() - started) / 1000)} s (${Math.round(size / 1048576)} MB, ${cold ? 'cold' : 'warm'} start)`);
      retire(h, true);
    };
    h.timer = setTimeout(() => {
      if (!others) return expire();
      // Sentinel's own checks are not done yet: wait for them, then a short grace.
      Promise.resolve(others).catch(() => {}).then(() => { if (h.resolve === resolve) h.timer = setTimeout(expire, 2000); });
    }, deadline(size, cold));
    h.child.stdin.write(sha256 + ' ' + Buffer.from(file, 'utf8').toString('base64') + '\n');
  });
}

let log = () => {};

function check(file, sha256, size, others) {
  if (process.platform !== 'win32' || size < 1) return Promise.resolve('skipped');
  if (size > MAX_FILE_BYTES) return Promise.resolve('large');   // not asked: the whole file would have to be in memory
  if (!path.isAbsolute(file) || !/^[0-9a-f]{64}$/i.test(sha256)) return Promise.resolve('unavailable');
  const key = file + '|' + sha256;
  if (current.has(key)) return current.get(key);
  const run = epoch;
  const result = queued.then(() => run === epoch ? ask(file, sha256, size, others) : 'unavailable')
    .catch(() => 'unavailable').finally(() => current.delete(key));
  queued = result;
  current.set(key, result);
  return result;
}

function close() {
  epoch++;
  if (helper) retire(helper);
}

module.exports = { check, close, deadline, setLog: (fn) => { log = fn || (() => {}); } };
