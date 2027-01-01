'use strict';
/**
 * Where files arrive, watched once for everyone who wants to know (Download protection, downloads.js, and Defense,
 * defense.js).
 *
 * Two things were missing. A file unpacked from an archive lands in a subfolder, and a watch on one folder does not
 * report subfolders: the classic route (download a zip, extract it, run what is inside) was never looked at. And a
 * browser can be set to save somewhere other than Windows' Downloads folder, which nobody looked at either.
 *
 * One watch per folder, shared: Downloads is wanted by both modules and is opened once. A folder is watched with its
 * subfolders on Windows, and everything is decided from the name Windows reports, with no look-up on the disk (one
 * look-up once held the main thread for 4.8 seconds, see defense.js folders()). A file inside a subfolder is passed on
 * only when it can run or start something (PROGRAM, the list Defense uses at the top level: programs, installers,
 * scripts, shortcuts), at most 4 folders deep, not in a hidden folder or a node_modules, and at most
 * NESTED_PER_MINUTE a minute: unpacking a large project into Downloads must not start thousands of scans. A project
 * unpacks thousands of libraries and scripts (NOISY), so those share a smaller allowance and can never use up the
 * one the programs, installers and shortcuts have.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_DEPTH = 4;
const NESTED_PER_MINUTE = 60;
const NOISY_PER_MINUTE = 20;
const PROGRAM = /\.(exe|msi|msix|scr|com|pif|bat|cmd|ps1|vbs|vbe|js|jse|wsf|hta|jar|dll|cpl|lnk|url|reg)$/i;
const NOISY = /\.(dll|js)$/i;
const SKIPPED = /(^|[\\/])(\.[^\\/]+|node_modules|\$RECYCLE\.BIN)([\\/]|$)/i;

const watches = new Map();   // folder -> { watcher, subs: Set of { onFile, onError } }
const nestedSeen = new Map();   // relative path -> when it was first counted this minute

/** True when a file inside a subfolder is worth looking at, and the minute's allowance is not used up. */
function nestedAccepted(relative, now = Date.now()) {
  if (!PROGRAM.test(relative) || SKIPPED.test(relative) || relative.split(/[\\/]/).length - 1 > MAX_DEPTH) return false;
  for (const [k, t] of nestedSeen) if (now - t >= 60 * 1000) nestedSeen.delete(k);
  // A file being written reports many changes: it counts once.
  if (nestedSeen.has(relative)) return true;
  const noisy = NOISY.test(relative);
  let count = 0;
  for (const k of nestedSeen.keys()) if (NOISY.test(k) === noisy) count++;
  if (count >= (noisy ? NOISY_PER_MINUTE : NESTED_PER_MINUTE)) return false;
  nestedSeen.set(relative, now);
  return true;
}

/**
 * Tell onFile(fullPath) about each change under `dir` (subfolders too when `recursive`). Returns the function that
 * stops listening; the folder's watch is closed when nobody is left. onError() is told when Windows ends the watch.
 */
function watch(dir, recursive, onFile, onError = () => {}) {
  const sub = { onFile, onError };
  let entry = watches.get(dir);
  if (!entry) {
    entry = { watcher: null, subs: new Set(), recursive, windowAt: 0, count: 0, lastEvent: 0, calmSince: 0, timer: null };
    const e = entry;
    e.handler = (event, filename) => {
      if (!filename) return;
      const now = Date.now();
      e.lastEvent = now;
      // Windows reports every create, size change and write of every file under a recursive watch, about 0.6 ms of the
      // main process each (measured in the app: 1.5 s for 3000 small files made on the Desktop, 0.06 s for the same files
      // in a folder nobody watches). A tree of thousands of files being written is an archive or a build: the watch
      // narrows to the folder itself until it has been quiet, and then looks at what arrived (sweep), once.
      if (e.recursive && tune.burst) {
        if (now - e.windowAt > tune.burstMs) { e.windowAt = now; e.count = 0; }
        if (++e.count > tune.burst) { narrow(dir, e); return; }
      }
      const name = String(filename);
      const nested = /[\\/]/.test(name);
      if (nested && !nestedAccepted(name)) return;
      const full = path.join(dir, name);
      for (const s of e.subs) s.onFile(full);
    };
    open(dir, entry, recursive);
    entry.watcher.on('error', () => { const gone = watches.get(dir); close(dir); if (gone) for (const s of gone.subs) s.onError(); });
    watches.set(dir, entry);
  }
  entry.subs.add(sub);
  return () => { entry.subs.delete(sub); if (!entry.subs.size && watches.get(dir) === entry) close(dir); };
}

function open(dir, entry, recursive) {
  try { entry.watcher = fs.watch(dir, { persistent: true, recursive }, entry.handler); entry.recursive = recursive; } catch (err) {
    if (!recursive) throw err;
    entry.watcher = fs.watch(dir, { persistent: true }, entry.handler);   // a platform that cannot watch subfolders: this folder only
    entry.recursive = false;
  }
}

// How much is too much, and how long a quiet folder has to be left alone before the subfolders are watched again.
const tune = { burst: 400, burstMs: 2000, quietMs: 10000, tickMs: 2000 };

function narrow(dir, entry) {
  try { entry.watcher.close(); } catch { /* closed */ }
  entry.calmSince = Date.now();
  try { open(dir, entry, false); } catch { const subs = [...entry.subs]; close(dir); for (const s of subs) s.onError(); return; }
  entry.watcher.on('error', () => { const gone = watches.get(dir); close(dir); if (gone) for (const s of gone.subs) s.onError(); });
  entry.timer = setInterval(() => {
    if (Date.now() - entry.lastEvent < tune.quietMs) return;
    clearInterval(entry.timer); entry.timer = null;
    try { entry.watcher.close(); } catch { /* closed */ }
    entry.windowAt = 0; entry.count = 0;
    try { open(dir, entry, true); } catch { const subs = [...entry.subs]; close(dir); for (const s of subs) s.onError(); return; }
    entry.watcher.on('error', () => { const gone = watches.get(dir); close(dir); if (gone) for (const s of gone.subs) s.onError(); });
    sweep(dir, entry, entry.calmSince - 2000);
  }, tune.tickMs);
  entry.timer.unref();
}

const SWEEP_LOOKED_AT = 20000;   // entries, at most: a sweep of an enormous tree must not become the cost it avoids

/** What arrived under `dir` while only the folder itself was watched: programs and scripts newer than `since`. */
async function sweep(dir, entry, since) {
  let looked = 0;
  const todo = [[dir, 0]];
  while (todo.length && looked < SWEEP_LOOKED_AT) {
    const [here, depth] = todo.pop();
    let items;
    try { items = await fs.promises.readdir(here, { withFileTypes: true }); } catch { continue; }
    if (watches.get(dir) !== entry) return;   // stopped meanwhile
    for (const it of items) {
      if (++looked > SWEEP_LOOKED_AT) break;
      const full = path.join(here, it.name);
      const relative = path.relative(dir, full);
      if (SKIPPED.test(relative)) continue;
      if (it.isDirectory()) { if (depth < MAX_DEPTH) todo.push([full, depth + 1]); continue; }
      if (depth === 0 || !PROGRAM.test(it.name)) continue;   // the folder's own files were watched all along
      let st;
      try { st = await fs.promises.stat(full); } catch { continue; }
      if (st.mtimeMs >= since && nestedAccepted(relative)) for (const s of entry.subs) s.onFile(full);
    }
  }
}

function close(dir) {
  const e = watches.get(dir);
  watches.delete(dir);
  if (e) { clearInterval(e.timer); try { e.watcher.close(); } catch { /* closed */ } }
}

/* ------------------------------------------------------------ where browsers save */

// Too wide or not ours to watch: a drive, the home folder itself, Windows and program folders, application data, and
// cloud-synced folders (their placeholder files are not there until someone opens them, and a watch only adds noise).
const TOO_WIDE = /(^|\\)(AppData|Windows|Program Files( \(x86\))?|ProgramData|Temp|Documents|OneDrive[^\\]*)(\\|$)/i;

// The folders are Windows paths whatever runs this (path.win32 is path on Windows, the only place the app runs): the
// suite also runs on Linux (Publish site), where path.isAbsolute('D:\\Saves') is false and a drive path was refused.
function usable(dir, exclude) {
  const w = path.win32;
  if (!dir || !w.isAbsolute(dir)) return false;
  const norm = w.normalize(dir).replace(/[\\/]+$/, '');
  if (w.parse(norm).root.replace(/[\\/]+$/, '') === norm || norm.toLowerCase() === w.normalize(os.homedir()).toLowerCase()) return false;
  if (TOO_WIDE.test(norm)) return false;
  return !exclude.some((e) => e && w.normalize(e).replace(/[\\/]+$/, '').toLowerCase() === norm.toLowerCase());
}

/** The folder a browser is set to save into, from its own settings file: Chromium's Preferences, Firefox's prefs.js. */
function savedBy(engine, file, text) {
  if (engine === 'gecko') {
    const dir = /user_pref\("browser\.download\.dir",\s*"((?:[^"\\]|\\.)*)"\)/.exec(text);
    const custom = /user_pref\("browser\.download\.folderList",\s*2\)/.test(text);
    if (!dir || !custom) return null;
    try { return JSON.parse(`"${dir[1]}"`); } catch { return null; }
  }
  try { return JSON.parse(text).download.default_directory || null; } catch { return null; }
}

/**
 * The folders the browsers on this computer save into, other than `exclude` (Downloads and Desktop are watched
 * anyway), read once and only from each browser's own settings. At most three, each one that exists. Nothing is kept
 * but the folder value; no browser file is changed. Never rejects.
 */
async function saveFolders({ exclude = [], local = process.env.LOCALAPPDATA, roaming = process.env.APPDATA } = {}) {
  const { BROWSERS } = require('./browsers');
  const { chromiumProfiles, geckoProfiles } = require('./checkup');
  const found = [];
  for (const b of BROWSERS) {
    for (const d of b.data || []) {
      const base = d.local ? local : roaming;
      if (!base) continue;
      const root = path.join(base, ...(d.local || d.roaming));
      let files = [];
      try {
        files = b.engine === 'gecko'
          ? geckoProfiles(root).map((p) => path.join(p.dir, 'prefs.js'))
          : chromiumProfiles(root, d.flat).map((p) => path.join(p, 'Preferences'));
      } catch { /* not installed */ }
      for (const file of files) {
        try {
          const dir = savedBy(b.engine, file, await fs.promises.readFile(file, 'utf8'));
          if (usable(dir, [...exclude, ...found]) && (await fs.promises.stat(dir)).isDirectory()) found.push(path.normalize(dir));
        } catch { /* unreadable or gone */ }
      }
    }
  }
  return found.slice(0, 3);
}

/**
 * The files in a folder last changed from one time up to another, at most `most`. Each is asked about off the main
 * thread: a folder can hold thousands, and a sleeping disk answers slowly.
 */
async function changedBetween(folder, from, to, most = 200) {
  const files = [];
  for (const name of await fs.promises.readdir(folder).catch(() => [])) {
    const full = path.join(folder, name);
    try { const st = await fs.promises.stat(full); if (st.isFile() && st.mtimeMs >= from && st.mtimeMs < to) files.push(full); } catch { /* gone */ }
    if (files.length >= most) break;
  }
  return files;
}

module.exports = { changedBetween, watch, saveFolders, PROGRAM, _test: { nestedAccepted, savedBy, usable, tune, narrowed: (d) => Boolean(watches.get(d) && watches.get(d).timer), reset: () => nestedSeen.clear() } };
