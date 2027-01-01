'use strict';
/**
 * "Scan with Sentinel" in the Windows right-click menu for files (under "Show more options" on Windows 11).
 *
 * Registered for this Windows user only (HKCU, no administrator) on every start of the installed copy, so it always
 * points at that copy; taken away by the switch in the app and by the uninstaller (build/installer.nsh).
 * Choosing it starts Sentinel.exe with --scan-file=<the file>; a Sentinel already running gets that as a second
 * instance, and the app's Virus & malware scan checks the file with the scanner on this computer.
 * Signed out, there is no account to scan with: the file is checked by the on-device file scanner (the one download
 * protection uses), compared with the list of known harmful files the app keeps here, and the verdict shown in a small
 * window of its own (pages/filescan.html). Nothing about the file leaves the computer then.
 */
const path = require('path');
const { execFile } = require('child_process');

const KEY = 'HKCU\\Software\\Classes\\*\\shell\\SentinelScan';
const ARG = '--scan-file=';
const LABEL = 'Scan with Sentinel';

/** The command Windows runs. One quoted argument, so a file name with spaces stays whole. */
function command(exe) { return `"${exe}" "${ARG}%1"`; }

/** The file a right-click asked for, from a command line: a full path, or null. */
function fileFrom(argv) {
  const arg = (argv || []).find((a) => typeof a === 'string' && a.startsWith(ARG));
  if (!arg) return null;
  const file = arg.slice(ARG.length).trim();
  return file && path.win32.isAbsolute(file) ? file : null;
}

/** reg.exe, resolved to true when it succeeded. Never throws. */
function reg(args) {
  return new Promise((resolve) => execFile('reg', args, { windowsHide: true, timeout: 10000 }, (err) => resolve(!err)));
}

async function register(exe) {
  return await reg(['add', KEY, '/ve', '/d', LABEL, '/f'])
    && await reg(['add', KEY, '/v', 'Icon', '/d', `${exe},0`, '/f'])
    && reg(['add', `${KEY}\\command`, '/ve', '/d', command(exe), '/f']);
}

function unregister() { return reg(['delete', KEY, '/f']); }

/**
 * Check a file here: download protection's checks, and its question to the list of known harmful files, signed in or
 * not. Signed out, only the app's own server on this computer is asked (as this computer, like background protection);
 * with another server set, nothing is asked. Resolves { size, sha256, report, summary, asked }.
 */
async function look(file, { signedIn, embedded, api, systemScan }) {
  const fs = require('fs');
  const downloads = require('./downloads');
  let size = 0;
  try {
    const stat = await fs.promises.stat(file);
    size = stat.size;
    if (!stat.isFile()) throw new Error('not a file');
    const sha256 = await downloads.hashStream(file);
    return { size, sha256, ...await downloads.assess(file, stat, sha256, { api: signedIn || embedded ? api : null, embedded, systemScan, whole: true }) };
  } catch (failure) { return { size, report: null, summary: downloads.summarize(null, null, { failure }), asked: false }; }
}

/**
 * What the small result window shows for a file checked on this computer: its name (never its folder), the verdict in
 * download protection's words (downloads.summarize), and up to four things found when it is not clean. Only "No threats
 * found" is green; why says what stands between a file and that answer.
 */
function offlineResult(file, size, summary, report) {
  // A clean verdict lists nothing: "No threats found" over "Contains the classic process-injection API trio" (Google's
  // own chrome.exe) left a person unsure which to believe.
  const found = report && summary.badge
    ? report.checks.filter((c) => c.status === 'fail' || c.status === 'warn').sort((a, b) => b.points - a.points).slice(0, 4).map((c) => c.detail)
    : [];
  return {
    name: path.win32.basename(String(file)),
    size: String(Number(size) || 0),
    badge: summary.badge || (summary.label === 'No threats found' ? 'green' : summary.looked === 'part' ? 'part' : 'none'),
    label: summary.label,
    // A clean answer says nothing more, unless Windows' own check could not run: then it says so (summary.windowsOff).
    why: !summary.badge && (summary.label !== 'No threats found' || summary.windowsOff) ? summary.reason : '',
    found: found.join('\n')
  };
}

/**
 * "Move to Recycle Bin" on that window: only the very file that was checked. One changed or put in its place since is
 * left alone. trash is Electron's shell.trashItem. Resolves { ok, changed }.
 */
async function trashChecked(checked, trash) {
  if (!checked) return { ok: false };
  const now = await require('./downloads').hashStream(checked.file).catch(() => null);
  if (!now || now !== checked.sha256) return { ok: false, changed: true };
  try { await trash(path.resolve(checked.file)); return { ok: true }; } catch { return { ok: false }; }
}

module.exports = { trashChecked, KEY, LABEL, command, fileFrom, register, unregister, look, offlineResult };
