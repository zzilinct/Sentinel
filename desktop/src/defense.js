'use strict';
/**
 * Defense: what happens after something bad lands on the computer.
 *
 * Download protection tells you a file is dangerous. Defense goes further,
 * for the places malware actually arrives and hides:
 *
 *   arrival     Downloads, Desktop, configured browser save folders and
 *               Startup are watched. Newly arrived programs and selected
 *               document and archive formats are scanned once stable.
 *   persistence Run keys (HKCU and HKLM) and the Startup folder are checked
 *               as they change, scheduled tasks every half hour. The program an entry launches is scanned. An
 *               entry is never changed by Sentinel on its own, whatever was
 *               found: the person is told and chooses (STARTUP_IS_THEIRS).
 *   running     A program that starts is checked by the run guard (runguard.js),
 *               which calls checkRunning and stopAndQuarantine here.
 *   response    A flagged file that just arrived is quarantined; with
 *               evidence, any process running from it is ended first. What
 *               starts it with Windows is removed only when the person asks.
 *               Each step is written to a ledger so it can be shown, and
 *               quarantine is a move, never a delete: the file can be put
 *               back.
 *
 * Limits, said plainly: this runs as an ordinary user program. It has no
 * kernel driver, so it cannot see everything a rootkit hides, and it does not
 * replace the system's own antivirus, which keeps running alongside it.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { assess, fileKey, unchanged, lookUp, summarize, moveFile, partOf, clearUnfinished } = require('./downloads');
const { keepFile } = require('./keepfile');
const arrival = require('./arrival');
const startupentry = require('./startupentry');

const { PROGRAM } = arrival;   // the files that can run or start something: one list, here and for what is unpacked
const DOCUMENT = /\.(zip|pdf|doc[xm]?|xls[xm]?|ppt[xm]?|rtf|iso|7z|rar|apk|html?)$/i;
const eligible = (name) => PROGRAM.test(name) || DOCUMENT.test(name);
const PARTIAL = /\.(crdownload|part|partial|download|tmp|opdownload)$/i;
const SETTLE_MS = 2000;
const PERSIST_EVERY_MS = 60 * 1000;          // the poll, only while Run key changes cannot be heard
const SAFETY_EVERY_MS = 30 * 60 * 1000;      // a look anyway while they can, in case a change was missed
const RUNKEYS_GRACE_MS = 30 * 1000;          // how long the helper has to say it hears them before the poll takes over
const SWEEP_EVERY_MS = 20 * 1000;
const FIRST_PERSIST_MS = 75 * 1000;   // not while the computer is still starting up

let opts = null;
/**
 * Is `file` inside the folder `dir`? A plain prefix test also matched a neighbour folder ("...\Programs\Sentinel"
 * covered "...\Programs\Sentinel Helper\x.exe"), and Windows paths compare without regard to case.
 */
function inside(dir, file) {
  if (!dir) return false;
  const rel = process.platform === 'win32' ? path.relative(dir.toLowerCase(), file.toLowerCase()) : path.relative(dir, file);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
/** Sentinel's own program: the very file it was started from, not whatever has that name. Anything else is looked at as anywhere. */
const fileId = (p) => { try { const st = fs.statSync(p, { bigint: true }); return `${st.dev}|${st.ino}`; } catch { return null; } };
const SELF = fileId(process.execPath);
const ours = (full) => path.relative(process.execPath, full) === '' && SELF !== null && fileId(full) === SELF;
let watchers = [];
let persistTimer = null;
let firstPersistTimer = null;
let sweepTimer = null;
let watched = [];                // the folders a watch was set on: what status() says, without asking the disk
let state = { active: false, reason: 'Starting', supported: process.platform === 'win32' };
const timers = new Map();
const seen = new Map();          // path -> completed scan of the same file version
const pendingScans = new Set();
const waiting = [];
let running = 0;
let generation = 0;
const blockedSeen = new Set();   // files the system antivirus would not let us open
let ledger = [];                 // newest first, persisted
let cleanCount = 0;              // files scanned and found clean since start

// STARTUP_IS_THEIRS: what starts with Windows (Run keys, the Startup folder, scheduled tasks) belongs to the programs
// and the person who set it up. Sentinel never changes it on its own, whatever it found: it says what it found and
// the person chooses (act). Only a choice the person made sets `chosen` on a response.
const LEFT_ALONE = { did: 'left as it was', detail: 'Sentinel never changes what starts with Windows on its own. Quarantine it from Sentinel if you do not recognise it.' };
const NOT_MOVED = { did: 'left as it was', detail: 'Warning signs, no proof; nothing was changed. Quarantine it from Sentinel if you do not recognise it.' };

function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout))));
}
function ps(script, timeout = 20000) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], timeout);
}

function status() { return { ...state, watched: [...watched], cleanCount }; }
function setState(active, reason) { state = { ...state, active, reason }; if (opts && opts.onChange) opts.onChange(); }

function ledgerPath() { return path.join(opts.dataDir, 'defense.json'); }
// What Defense only noticed (clean, noted, suspect) is one line per file version and place: looking at the same
// startup program again used to add the same line again. What it did (threat, restored) is history and stays.
const ONE_LINE = new Set(['clean', 'noted', 'suspect']);
const sameAs = (e) => `${e.kind}|${e.how || ''}|${String(e.path || '').toLowerCase()}|${e.sha256 || ''}`;
function dedupe(list) {
  const kept = new Set();
  return list.filter((e) => {
    if (!e || !ONE_LINE.has(e.kind)) return Boolean(e);
    const k = sameAs(e);
    if (kept.has(k)) return false;
    kept.add(k);
    return true;
  });
}
let book = null;   // the file it is kept in
function kept() {
  if (!book || book.file !== ledgerPath()) {
    if (book) book.close();
    book = keepFile(ledgerPath(), () => JSON.stringify(ledger, null, 2), { log, whole: Array.isArray });
  }
  return book;
}
let loaded = null;   // the file `ledger` came from: read once, memory is ahead of it from then on
/** `then`: once it is there, which is before this returns unless another program holds the file. */
function loadLedger(then = () => {}) {
  if (loaded === ledgerPath()) return then();
  loaded = ledgerPath();
  ledger = [];
  let inTime = true;
  kept().read((value) => {
    const all = [...ledger, ...(value || [])];
    ledger = dedupe(all).slice(0, 200);   // newest first, so the newest of each is kept
    if (ledger.length !== all.length) persist();
    if (!inTime && opts.onChange) opts.onChange();
    then();
  }, (what) => { if (what === 'damaged' && opts.onLogLost) opts.onLogLost(); });
  inTime = false;
}
/** On the disk at once: what was quarantined, removed or put back. A line about a file that was only looked at can wait. */
function persist(entry, change = entry) {
  if (entry && ONE_LINE.has(entry.kind) && !change.quarantined && !(change.actions || []).some((a) => a.undo)) kept().later();
  else try { kept().now(); } catch { /* said in the log, and tried again */ }
  if (opts.onChange) opts.onChange();
}
function record(entry) {
  // The same line again moves to the top with the same id, so a notification already shown can still act on it.
  const old = ONE_LINE.has(entry.kind) ? ledger.find((e) => ONE_LINE.has(e.kind) && sameAs(e) === sameAs(entry)) : null;
  const id = old ? old.id : crypto.randomBytes(6).toString('hex');
  if (old) ledger = ledger.filter((e) => e !== old);
  ledger.unshift({ id, at: Date.now(), ...entry });
  ledger = ledger.slice(0, 200);
  persist(entry);
  return id;
}
function amend(id, patch) {
  const entry = ledger.find((e) => e.id === id);
  if (entry) Object.assign(entry, patch);
  persist(entry, patch);
}

// Not the Temp folder: games, launchers, browsers and Discord write thousands of programs and libraries there
// (6,000 on the computer this was found on), and reading each of them, plus a full re-read every 20 seconds, made
// games stutter. What runs at login from there is still caught by the startup-entry check.
function folders() {
  const home = os.homedir();
  const list = [
    { label: 'Downloads', dir: opts.downloads },
    // Windows' own idea of the Desktop: OneDrive often moves it out of the home folder.
    { label: 'Desktop', dir: opts.desktop || path.join(home, 'Desktop') },
    { label: 'Startup', dir: path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'), flat: true, startup: true },
    { label: 'Startup for all users', dir: path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp'), flat: true, startup: true },
    // Where a browser is set to save, when that is not Downloads (arrival.saveFolders).
    ...((opts.extraFolders && opts.extraFolders()) || []).map((dir) => ({ label: 'Browser downloads', dir }))
  ];
  // Not looked up on the disk here: this runs on the main thread, every sweep and every status, and one check that a
  // folder exists once held it for 4.8 seconds (a busy disk, or a Desktop kept in the cloud). A folder that is not
  // there fails its watch and its read, and is left out then.
  return list.filter((f) => f.dir);
}

function init(options) {
  opts = options;
  clearUnfinished(opts.quarantineDir);
  loadLedger(() => {
    restoring = restoring.then(clearCutOffRestores);   // before anything is put back: its copy has that name again
    setImmediate(() => { if (state.active) finishCutOff(); });
  });
  restart();
}

/**
 * Sentinel ended in the middle of a response: the file is still there and its line says "responding" for good. The same
 * file gets the response that was decided on, on the same line: looking at it again could not tell what a program did or
 * what the person chose. Only a stop the person asked for, or proof from the last day: a doubt, or an old decision, may no
 * longer hold, so that file is looked at again, as is any other file at that place.
 */
async function finishCutOff() {
  const cut = ledger.filter((e) => e.kind === 'threat' && e.path && !e.quarantined && (e.actions || []).length === 1 && (e.actions[0].detail === 'responding' || e.actions[0].did === 'asked'));
  for (const e of cut) {
    const now = await hashFile(e.path).catch(() => null);
    if (!now || !state.active) continue;
    log(`a response was cut off; going on with ${e.name}`);
    const holds = e.actions[0].did === 'asked' || (!e.gentle && Date.now() - e.at < 24 * 3600 * 1000);
    if (now === e.sha256 && holds && !vouched(now)) { await stopAndQuarantine({ ...e, entryId: e.id, asked: true }); continue; }
    amend(e.id, { actions: [{ did: 'left in place', detail: now === e.sha256 ? 'Looked at again' : 'File changed or gone' }] });
    await inspect(e.path, e.how || 'arrived').catch(() => null);
  }
}

async function restart() {
  stop(null, true);
  if (!state.supported) return setState(false, 'Defense is available on Windows');
  if (!opts.enabled()) return setState(false, 'Defense: off');
  for (const f of folders()) {
    try {
      // With its subfolders, except Startup: what is unpacked there is where the programs people open are found.
      watchers.push(arrival.watch(f.dir, !f.flat, schedule));
      watched.push(f.label);
    } catch { /* a folder we cannot watch, or not there */ }
  }
  firstPersistAt = Date.now() + FIRST_PERSIST_MS;
  persistTimer = setInterval(() => { if (persistMode !== 'events' || Date.now() - lastPersist >= SAFETY_EVERY_MS) persistNow(); }, PERSIST_EVERY_MS);
  sweepTimer = setInterval(sweep, SWEEP_EVERY_MS);
  firstPersistTimer = setTimeout(persistNow, FIRST_PERSIST_MS);
  // Windows says when a Run key changes (the running-browsers helper, browsers.js). Until it says it hears them, and
  // whenever it cannot, the poll above does the job, with its reads off the main thread.
  persistMode = 'waiting';
  if (opts.runKeys) {
    graceTimer = setTimeout(() => { if (persistMode === 'waiting') setPersistMode('poll', 'the helper did not say it hears them'); }, RUNKEYS_GRACE_MS);
    opts.runKeys(runKeysHeard);
  } else setPersistMode('poll', 'no helper to hear them');
  setState(true, null);
}

/* Run key changes, heard or polled. */
let persistMode = 'waiting';     // 'events' (heard as they happen), 'poll' (every minute), 'waiting' (not known yet)
let firstPersistAt = 0;
let lastPersist = 0;
let graceTimer = null;
let changeTimer = null;
const log = (text) => { if (opts && opts.log) opts.log(`defense: ${text}`); };

function setPersistMode(mode, why) {
  if (persistMode === mode) return;
  persistMode = mode;
  log(mode === 'events' ? `startup entries are watched as they change${why ? ` (${why})` : ''}`
    : `startup entries are checked every minute, off the main thread (${why})`);
  // Changes made while nobody was listening are caught up on at once.
  if (mode === 'events') persistNow();
}

/** What the helper says about the Run keys (see browsers.runKeysListen). */
function runKeysHeard(word) {
  if (!state.active) return;
  if (word === 'changed') { clearTimeout(changeTimer); changeTimer = setTimeout(persistNow, 500); return; }
  if (word === 'on' || word === 'on|partial') { clearTimeout(graceTimer); setPersistMode('events', word === 'on|partial' ? 'one of the keys could not be opened' : null); return; }
  if (word === 'off') setPersistMode('poll', 'Windows would not report changes');
  else if (word === 'gone') setPersistMode('poll', 'the helper ended');
}

let persisting = false;
let lookAgain = false;           // an entry changed during a look, after its key was read: without this it waited half an hour
function persistNow() {
  if (!state.active || Date.now() < firstPersistAt) return;
  if (persisting) { lookAgain = true; return; }
  persisting = true;
  lastPersist = Date.now();
  checkPersistence().catch(() => {}).finally(() => { persisting = false; if (lookAgain) { lookAgain = false; persistNow(); } });
}

/** Belt and braces: look for program files that appeared recently, in case a watch event was missed. */
const sweptAt = new Map();
let sweeping = false;
// Asynchronous: a Downloads folder with thousands of files held up the main thread (which also relays live
// scanning's marks) on every sweep. One sweep at a time.
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try { await sweepOnce(); } catch { /* next time */ } finally { sweeping = false; }
}
async function sweepOnce() {
  const cutoff = Date.now() - 2 * SWEEP_EVERY_MS;
  for (const f of folders()) {
    let names = [];
    try { names = await fs.promises.readdir(f.dir); } catch { continue; }
    for (const name of names) {
      if (!eligible(name) || PARTIAL.test(name)) continue;
      const full = path.join(f.dir, name);
      let st;
      try { st = await fs.promises.stat(full); } catch { continue; }
      const version = fileKey(st, '');
      if (!st.isFile() || st.mtimeMs < cutoff || sweptAt.get(full) === version) continue;
      sweptAt.set(full, version);
      if (sweptAt.size > 2000) sweptAt.clear();
      inspect(full, 'arrived').catch((err) => record({ kind: 'error', path: full, name, detail: String(err && err.message || err) }));
    }
  }
}

function stop(reason, silent) {
  generation++;
  for (const release of watchers) { try { release(); } catch { /* closed */ } }
  watchers = [];
  watched = [];
  clearInterval(persistTimer);
  clearInterval(sweepTimer);
  clearTimeout(firstPersistTimer);
  clearTimeout(graceTimer);
  clearTimeout(changeTimer);
  if (opts && opts.runKeys) opts.runKeys(null);
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  if (!silent) setState(false, reason ? `Defense: ${reason.toLowerCase()}` : 'Defense: off');
}

/* ------------------------------------------------------------ arrival */

function schedule(full) {
  const name = path.basename(full);
  if (PARTIAL.test(name) || !eligible(name) || name.startsWith('~$')) return;
  clearTimeout(timers.get(full));
  timers.set(full, setTimeout(() => settle(full, -1), SETTLE_MS));
}

function settle(full, lastSize) {
  timers.delete(full);
  let stat;
  try { stat = fs.statSync(full); } catch { return; }
  if (!stat.isFile()) return;
  if (stat.size !== lastSize) { timers.set(full, setTimeout(() => settle(full, stat.size), SETTLE_MS)); return; }
  inspect(full, 'arrived').catch((err) => record({ kind: 'error', path: full, name: path.basename(full), detail: String(err && err.message || err) }));
}

async function hashFile(full) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(full).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

/** Scan a file on this computer and respond if it is dangerous. A file really checked is told to onChecked (counted for the person's week). */
async function inspect(full, how, about = {}) {
  if (pendingScans.has(full)) return null;
  pendingScans.add(full);
  const run = generation;
  // A burst of extracted files should not start a worker per file at once.
  if (running >= 2) await new Promise((resolve) => waiting.push(resolve));
  else running++;
  try {
    if (run !== generation) return null;
    const item = await inspectFile(full, how, run, about);
    if (item && opts.onChecked) opts.onChecked(item);
    return item;
  } finally {
    pendingScans.delete(full);
    if (waiting.length) waiting.shift()();
    else running--;
  }
}

async function inspectFile(full, how, run, about) {
  let stat;
  try { stat = fs.lstatSync(full); } catch { return null; }
  if (!stat.isFile() || stat.size === 0) return null;
  // Sentinel itself and its quarantine are never targets.
  if (inside(opts.quarantineDir, full) || ours(full)) return null;

  const name = path.basename(full);
  // A file that appears in the Startup folder is a startup entry, whoever put it there (Squirrel apps add shortcuts).
  const startupDir = folders().find((f) => f.startup && path.dirname(full).toLowerCase() === f.dir.toLowerCase());
  if (how === 'arrived' && startupDir) how = `startup entry ${startupDir.label}\\${name}`;
  // Hashed as a stream and analysed on a worker thread (downloads.analyze): the main thread, which also draws live
  // scanning's marks, never holds or reads through a whole file.
  let sha256;
  try {
    sha256 = await hashFile(full);
  } catch (err) {
    // Windows answers "this file contains a virus" (error 225, which Node
    // reports as UNKNOWN) when the system antivirus has already condemned a
    // file. It cannot be read, but what would relaunch it can still be removed.
    // Node reports other errors it has no name for as UNKNOWN too (a OneDrive
    // file while OneDrive is paused), so nothing is removed unless Defender
    // itself says it caught this file.
    if (err && err.code === 'UNKNOWN') {
      if (blockedSeen.has(full)) return null;
      if (!(await defenderCaught(full))) return null;
      blockedSeen.add(full);
      // What would start it again is not Sentinel's to change on its own (see STARTUP_IS_THEIRS): the person decides.
      const actions = [{ did: 'already blocked by the system antivirus', detail: 'Windows would not let the file be opened' }, LEFT_ALONE];
      const item = { path: full, name, size: stat.size, how, at: Date.now(), badge: 'red', label: 'Blocked by the system antivirus', threat: 'virus', reason: 'Windows refused to open this file because its antivirus flagged it', blocked: true };
      const entryId = record({ kind: 'suspect', ...item, actions });
      if (opts.onThreat) opts.onThreat({ ...item, entryId, suspect: true, actions });
      return item;
    }
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) return null;   // still being written, or not ours to read
    throw err;
  }
  if (run !== generation) return null;
  if (vouched(sha256)) { if (unchanged(full, stat)) rememberVetted(full, theirKey(full)); return null; }
  const key = fileKey(stat, sha256);
  const prior = seen.get(full);
  if (prior?.key === key && (prior.restored || (how !== 'exposure check' && prior.until > Date.now()))) return null;
  const { summary: worst, changed } = await assess(full, stat, sha256, opts);
  const stale = () => {
    sweptAt.delete(full);
    if (state.active && run === generation && how === 'arrived') schedule(full);
    return null;
  };
  if (changed || run !== generation) return stale();
  // Not for a task: the same file as a new startup entry a minute later is still news (`quiet`).
  if (worst.looked === 'all' && !about.quiet) {
    if (seen.size >= 3000) seen.delete(seen.keys().next().value);
    seen.set(full, { key, until: Date.now() + SAFETY_EVERY_MS });
  } else if (!about.quiet) sweptAt.delete(full);
  const item = { path: full, name, size: stat.size, sha256, how, at: Date.now(), badge: worst.badge, label: worst.label, threat: worst.threat, reason: worst.reason, plain: worst.plain, looked: worst.looked, ...(about.already ? { already: true } : {}) };
  if (!worst.badge) {
    if (worst.looked === 'all') cleanCount++;
    if (worst.note) record({ kind: 'noted', ...item, label: 'Shortcut into your own network', reason: worst.note, actions: [{ did: 'noted', detail: 'No warning; nothing was touched' }] });
    return item;
  }

  // What the on-device scan finds in a file is a guess from its contents. A guess is
  // never enough to act against a program whose publisher Windows can vouch for: Discord's
  // updater contains "DownloadFile", because downloading files is its job. But a signature
  // says who signed, not that the program is safe, so the guess is not wiped either: it
  // keeps its colour, is written down with the publisher, and nothing is touched. Evidence
  // (red) outranks a valid signature.
  // Only a complete check can clear a signed startup program on heuristics.
  // A list match or a provider detection always survives. Startup actions stay manual.
  const startupEntry = /^startup entry/.test(how || '');
  if (worst.badge !== 'red' && PROGRAM.test(name)) {
    const publisher = await signer(full);
    if (run !== generation || !unchanged(full, stat)) return stale();
    if (publisher && startupEntry && worst.looked === 'all') {
      cleanCount++;
      record({ kind: 'clean', path: full, name, how: `${how}, signed by ${publisher}` });
      return { ...item, badge: null, label: `Signed by ${publisher}`, threat: null, reason: null, signedBy: publisher };
    }
    if (publisher) {
      record({ kind: 'noted', ...item, signedBy: publisher, actions: [{ did: 'noted', detail: `Signed by ${publisher}; warning signs, and nothing was touched` }] });
      return { ...item, signedBy: publisher };
    }
  }
  // "Possible" means a few warning signs and nothing more. It is written down, and
  // that is all: no notification, nothing ended, nothing removed.
  if (worst.badge === 'yellow') {
    record({ kind: 'noted', ...item, actions: [{ did: 'noted', detail: 'A few warning signs; nothing was touched' }] });
    return item;
  }

  // Red is evidence: a known malicious file, or a pattern only malware carries. Orange is a strong suspicion from the
  // file's contents alone. Plenty of honest programs are unsigned (a game mod, an AutoHotkey script, a tool someone
  // built with Python), and ending one of those, or deleting how it starts with Windows, broke things people rely
  // on. So nothing that already runs at startup is touched, with or without evidence (STARTUP_IS_THEIRS): the person
  // is told and decides. A new file that just arrived is moved to quarantine (it can be put back).
  const evidence = worst.badge === 'red';
  // Named by the list and by nothing else, and Windows can vouch for who made it: lists also carry honest programs that
  // attackers use, so the person is told and decides, as the run guard does for a signed program.
  const publisher = worst.listOnly && PROGRAM.test(name) && !startupEntry ? await signer(full) : null;
  if (run !== generation || !unchanged(full, stat)) return stale();
  if (publisher) item.signedBy = publisher;
  // A link to a program is not the program: offices put such shortcuts on people's desktops, so it is told, not moved.
  if (publisher || startupEntry || ((!PROGRAM.test(name) || /\.url$/i.test(name)) && !evidence)) {
    const actions = [publisher ? { did: 'left as it was', detail: `Signed by ${publisher}, and only a list names it. Quarantine it from Sentinel if you did not expect it.` } : startupEntry ? LEFT_ALONE : NOT_MOVED];
    // A doubt about what a scheduled task runs is only written down (`quiet`): updaters and hardware tools live there.
    // An entry that was already there before Sentinel looked is no news: a doubt about it goes in the log, and all such
    // doubts of one look are told together, once (checkPersistence). Proof is told at once, whenever it is found.
    if (item.already && !evidence) {
      item.untold = !about.quiet && !ledger.some((e) => e.kind === 'suspect' && e.sha256 === sha256 && e.path === full);
      record({ kind: 'suspect', ...item, actions });
      return item;
    }
    const id = record({ kind: 'suspect', ...item, actions });
    if (opts.onThreat) opts.onThreat({ ...item, entryId: id, suspect: true, actions });
    return item;
  }
  item.gentle = !evidence || !PROGRAM.test(name);
  // It is already running and the run guard is asking the person about it: nothing is moved from under it.
  if (item.gentle && opts.handling && opts.handling(full)) return item;

  // A program can be replaced while a lookup or publisher check is in
  // progress. A response must still be for exactly the bytes we checked.
  const current = await hashFile(full).catch(() => null);
  if (run !== generation || current !== sha256 || !unchanged(full, stat)) {
    seen.delete(full);
    return stale();
  }

  return stopAndQuarantine(item, stat);
}

/** The person put these exact bytes back once: theirs, now and after a restart. */
const vouched = (sha256) => ledger.some((e) => e.restored && e.sha256 === sha256);

const stops = new Map();   // path -> the response going on, or just done (a guard that saw what it did has no fingerprint of it)
/**
 * Stop it and put it away: end the program and what it started, move its file to quarantine, write each step down and
 * tell the person (opts.onThreat). For a program with proof against it, or one the person asked to stop; the caller
 * decides that. The run guard, the arrival scan and any other guard (ransomware behaviour) all come through here, and
 * two of them at once get one response, one ledger line and one message. What runs is ended for each of them: a large file
 * takes a while to move, and it can be started in the meantime.
 *
 * item: { path, badge, label, reason, threat, how } and, when known, { sha256, pid, start } (start as the run guard
 * gives it). Without a pid, every program running from the file is ended. `gentle`: end nothing, only move the file if
 * it is free. Resolves the item with { entryId, actions, quarantined, stopped: { ended, failed, left, ageMs, ranMs } };
 * stopped is null when nothing could be asked to end it. Never rejects.
 */
function stopAndQuarantine(item, stat) {
  const key = item.path.toLowerCase();
  // One just done stands only while its file is gone: the same file back at the same place is stopped again.
  const now = stops.get(key);
  if (now && now.going && !item.gentle) return endAndJoin(item, stat, now);
  if (now && (now.going || !fs.existsSync(item.path))) return now;
  return share(item, stat, (more, seenAs) => stopOnce(item, seenAs, more));
}
/** A response others can join while it is going. `more`: who was ended after its beginning (see withEnded). */
function share(item, stat, work) {
  const key = item.path.toLowerCase();
  const more = [];
  if (!stat) try { stat = fs.lstatSync(item.path); } catch { /* gone: said by the response */ }
  const going = work(more, stat);
  Object.assign(going, { going: true, gentle: Boolean(item.gentle), more, stat });
  stops.set(key, going);
  const over = () => { going.going = false; setTimeout(() => { if (stops.get(key) === going) stops.delete(key); }, 5000).unref(); };
  going.then(over, over);
  return going;
}
async function endAndJoin(item, stat, now) {
  now.more.push(await endRunning(item));
  const done = await now.catch(() => null);
  // The one going was for a doubt and left a file in use alone, or for the file that was here before; this one is for more.
  return done && (done.quarantined || !now.gentle) && stillThat(item.path, now.stat) ? done : stopAndQuarantine(item, stat);
}
/** No other file has come to this place since: the one that was judged is there, or it has been moved away. */
const stillThat = (file, stat) => !stat || !fs.existsSync(file) || unchanged(file, stat);
/** Is a response for the file at this place going on? { gentle }, or null, also when it is for one that was there before. */
const responding = (file) => { const now = stops.get(String(file).toLowerCase()); return now && now.going && stillThat(file, now.stat) ? { gentle: now.gentle } : null; };

/** Who was ended along the way, added to what was done (before the file's own line) and to item.stopped. */
function withEnded(item, actions, more) {
  const said = new Set(actions.map((a) => a.detail));
  const lines = [];
  for (const r of more.filter((x) => x && x.ended.length + x.failed.length + x.left.length)) {
    for (const a of endedActions(r)) if (!said.has(a.detail)) { said.add(a.detail); lines.push(a); }
    if (!item.stopped) item.stopped = r;
    else for (const k of ['ended', 'failed', 'left']) item.stopped[k] = [...item.stopped[k], ...r[k].filter((p) => !item.stopped[k].some((x) => x.pid === p.pid))];
  }
  const at = actions.findIndex((a) => /quarantine|left in place/.test(a.did));
  return at < 0 ? [...actions, ...lines] : [...actions.slice(0, at), ...lines, ...actions.slice(at)];
}

async function stopOnce(item, stat, more) {
  item = { name: path.basename(item.path), badge: 'red', at: Date.now(), ...item };
  // The harm first: ended before anything else is read or written.
  if (!item.gentle) item.stopped = await endRunning(item);
  // A program the person was asked about keeps its line in the log.
  let entryId = item.asked && item.entryId;
  if (!item.sha256) item.sha256 = await hashFile(item.path).catch(() => null);   // so that "Put back" is remembered
  if (entryId) amend(entryId, { kind: 'threat', stopped: item.stopped, label: item.label, threat: item.threat, reason: item.reason, sha256: item.sha256 });
  else entryId = record({ kind: 'threat', ...item, actions: [{ did: 'detected', detail: 'responding' }] });
  item.entryId = entryId;
  let actions;
  try {
    if (!stat) stat = fs.lstatSync(item.path);
    // Only the bytes that were judged are moved: a different file at the same place is left alone.
    if (item.sha256 && item.stopped && item.stopped.ended.length && (await hashFile(item.path)) !== item.sha256) actions = [...endedActions(item.stopped), { did: 'left in place', detail: 'File changed or gone' }];
    else actions = await respond(item, stat, more);
  } catch (err) { actions = [...endedActions(item.stopped), { did: 'could not quarantine', detail: err && err.code === 'ENOENT' ? 'The file is gone' : String(err && err.message || err) }]; }
  seen.delete(item.path);
  sweptAt.delete(item.path);
  actions = withEnded(item, actions, more);
  item.actions = actions;
  amend(entryId, { actions, quarantined: item.quarantined || null });
  if (opts.onThreat) { try { opts.onThreat({ ...item }); } catch { /* told as far as it could be */ } }
  return item;
}

/** End it through the run guard, in milliseconds. null when that is not running (respond then uses PowerShell). */
async function endRunning(item) {
  try { return (opts.endRunning && await opts.endRunning(item)) || null; } catch { return null; }
}
/** The same without the run guard: slower, and only for the program's own file. */
async function endPlainly(file) {
  const out = await ps(`Get-Process | Where-Object { $_.Path -eq ${psq(file)} } | ForEach-Object { $id = $_.Id; Stop-Process -Id $id -Force; "KILLED $id" }`);
  return { ended: [...out.matchAll(/KILLED (\d+)/g)].map((m) => ({ pid: Number(m[1]), name: path.basename(file) })), failed: [], left: [], ageMs: 0, ranMs: 0 };
}
function endedActions(s) {
  if (!s) return [];
  return [
    ...s.ended.map((p) => ({ did: 'ended process', detail: `${p.name} (PID ${p.pid})` })),
    ...s.failed.map((p) => ({ did: 'could not end process', detail: `${p.name} (PID ${p.pid}): Windows did not allow it` })),
    ...s.left.map((p) => ({ did: 'left running', detail: `${p.name} (PID ${p.pid}), a known program it had opened` }))
  ];
}

/**
 * A program that is running right now: is there anything against it? Nothing is done about it here (runguard.js
 * decides). The list of known threats is asked first, by fingerprint, so a known one is answered in milliseconds; the
 * full check follows only for a program nobody signed. Resolves null when it could not be read, or
 * { path, name, size, sha256, badge, label, threat, reason, looked, evidence, signedBy }.
 */
async function checkRunning(full, signedByWho = null) {
  let stat;
  try { stat = fs.lstatSync(full); } catch { return null; }
  if (!stat.isFile() || stat.size === 0 || inside(opts.quarantineDir, full) || ours(full)) return null;
  const sha256 = await hashFile(full).catch(() => null);
  if (!sha256) return null;
  const base = { path: full, name: path.basename(full), size: stat.size, sha256, how: 'started', at: Date.now(), badge: null, looked: 'all', signedBy: signedByWho };
  const key = fileKey(stat, sha256);
  const prior = seen.get(full);
  if (vouched(sha256) || (prior?.key === key && (prior.restored || prior.until > Date.now()))) return base;
  // Asked where the answer does not wait for new terms to be accepted, as the address for new files does.
  const api = opts.api && ((url, body) => opts.api(opts.embedded && url === '/api/v1/live/file-hash' ? '/api/v1/live/running-hash' : url, body));
  const quick = api ? await lookUp(sha256, api) : { known: null, offline: false };
  const say = (s) => ({ ...base, badge: s.badge, label: s.label, threat: s.threat || null, reason: s.reason, plain: s.plain, looked: s.looked, evidence: s.badge === 'red' });
  if (quick.known) return { ...say(summarize(null, quick.known)), threat: quick.known.threat };
  if (quick.offline) base.offline = true;   // the list did not answer: not yet known to be clean
  if (signedByWho) return { ...base, looked: quick.offline ? 'part' : 'all' };
  // Before any file that only arrived: this one is running.
  if (running >= 2) await new Promise((resolve) => waiting.unshift(resolve)); else running++;
  try {
    const { summary, changed } = await assess(full, stat, sha256, { ...opts, api });
    if (changed) return null;
    const item = say(summary);
    if (!item.badge && item.looked === 'all') {
      if (seen.size >= 3000) seen.delete(seen.keys().next().value);
      seen.set(full, { key, until: Date.now() + SAFETY_EVERY_MS });
      cleanCount++;
    }
    if (opts.onChecked) opts.onChecked(item);
    return item;
  } finally { if (waiting.length) waiting.shift()(); else running--; }
}

/* ----------------------------------------------------------- response */

/**
 * Response order is "stop the harm first": end the process and quarantine the
 * file within a second or two, then clean up what would have relaunched it.
 * PowerShell is slow to start, so there is one PowerShell process for the
 * whole response, and its output is read as it arrives: the moment it reports
 * that the processes are gone, the file is moved, while the same script carries
 * on with shortcuts and scheduled tasks.
 */
async function respond(item, scannedStat, more = []) {
  const actions = [];
  const wantQuarantine = item.badge === 'red' || item.badge === 'orange';
  // Startup entries and scheduled tasks only at the person's request (STARTUP_IS_THEIRS).
  const chosen = item.chosen === true;
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$chosen = ${chosen ? '$true' : '$false'}
# UTF-8 out, as the app reads it: in the console's own code page every letter outside English (an address in
# another alphabet, an accented name) arrived damaged.
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
$target = ${psq(item.path)}
$moved = ${psq('__MOVED__')}
Get-Process | Where-Object { $_.Path -and (($_.Path -eq $target) -or ($moved -and $_.Path -eq $moved)) } | ForEach-Object { $id = $_.Id; Stop-Process -Id $id -Force; "KILLED $id" }
'STOPPED'
# Shortcuts and tasks are kept in the quarantine folder before they go, so Restore can put them back.
$q = ${psq(opts.quarantineDir)}
New-Item -ItemType Directory -Force -Path $q | Out-Null
foreach ($dir in @(${folders().filter((f) => f.startup).map((f) => psq(f.dir)).join(', ')})) { if ($chosen -and $dir -and (Test-Path $dir)) {
  $ws = New-Object -ComObject WScript.Shell
  Get-ChildItem -Path $dir -Filter *.lnk | ForEach-Object { $s = $ws.CreateShortcut($_.FullName); if ($s.TargetPath -eq $target -or ([string]$s.Arguments).ToLower().Contains($target.ToLower())) {
    $bak = Join-Path $q ('lnk-' + [DateTime]::Now.Ticks + '-' + $_.Name)
    Copy-Item -LiteralPath $_.FullName -Destination $bak -Force
    Remove-Item -LiteralPath $_.FullName -Force
    # The one for all users can only be removed by an administrator.
    if (Test-Path -LiteralPath $_.FullName) { Remove-Item -LiteralPath $bak -Force; "LNKFAIL $($_.Name)" } else { "LNK $($_.Name)\`t$($_.FullName)\`t$bak" }
  } }
} }
@(if ($chosen) { Get-ScheduledTask }) | ForEach-Object {
  $t = $_
  foreach ($a in $t.Actions) {
    if ($a.Execute -and (($a.Execute + ' ' + $a.Arguments).ToLower().Contains($target.ToLower()))) {
      $bak = Join-Path $q ('task-' + [DateTime]::Now.Ticks + '.xml')
      Export-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName | Set-Content -LiteralPath $bak -Encoding Unicode
      Unregister-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName -Confirm:$false
      if (Get-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName) { "TASKFAIL $($t.TaskPath)$($t.TaskName)" } else { "TASK $($t.TaskPath)$($t.TaskName)\`t$($t.TaskPath)\`t$($t.TaskName)\`t$bak" }
      break
    }
  }
}
'DONE'`;

  let quarantined = false;
  let inUse = false;
  const quarantine = async () => {
    if (quarantined || !wantQuarantine) return;
    quarantined = true;
    const at = actions.length;   // its place in the log: the clean-up goes on and writes its own lines meanwhile
    let moved = null;
    let lastErr = null;
    // A just-ended process can hold its file for a moment, so try a few times.
    for (let attempt = 0; attempt < 8 && !moved; attempt++) {
      // Another file by now, an update for one: what runs from it was never judged.
      if (scannedStat && !unchanged(item.path, scannedStat)) { lastErr = new Error('File changed or gone'); break; }
      // Started again since the last try, it would hold its file for good.
      if (!item.gentle && (attempt || inUse)) more.push(await endRunning({ path: item.path }) || (attempt ? await endPlainly(item.path) : null));
      try {
        if (scannedStat && !unchanged(item.path, scannedStat)) { lastErr = new Error('File changed or gone'); break; }
        fs.mkdirSync(opts.quarantineDir, { recursive: true });
        const target = path.join(opts.quarantineDir, `${Date.now()}-${item.name}.quarantined`);
        await moveFile(item.path, target);
        fs.writeFileSync(`${target}.json`, JSON.stringify({ from: item.path, sha256: item.sha256, label: item.label, at: Date.now() }, null, 2));
        moved = target;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (moved) { item.quarantined = moved; actions.splice(at, 0, { did: 'quarantined', detail: moved }); }
    else actions.splice(at, 0, { did: 'could not quarantine', detail: lastErr ? lastErr.message : 'unknown' });
    if (item.entryId) amend(item.entryId, { actions: [...actions], quarantined: item.quarantined || null });
  };

  if (!item.gentle && item.stopped === undefined) item.stopped = await endRunning(item);
  actions.push(...endedActions(item.stopped));

  // If nothing runs from the file, it can be moved right now, before PowerShell has even started.
  if (wantQuarantine) {
    try {
      if (scannedStat && !unchanged(item.path, scannedStat)) return [...actions, { did: 'left in place', detail: 'File changed or gone' }];
      fs.mkdirSync(opts.quarantineDir, { recursive: true });
      const target = path.join(opts.quarantineDir, `${Date.now()}-${item.name}.quarantined`);
      await moveFile(item.path, target);
      fs.writeFileSync(`${target}.json`, JSON.stringify({ from: item.path, sha256: item.sha256, label: item.label, at: Date.now() }, null, 2));
      item.quarantined = target;
      quarantined = true;
      actions.push({ did: 'quarantined', detail: target });
      if (item.entryId) amend(item.entryId, { actions: [...actions], quarantined: target });
    } catch { inUse = true; /* PowerShell ends the process first */ }
  }

  // Only suspicion (see inspect): the file is moved if it is free, and nothing else is done: no program is ended,
  // no startup entry or task removed.
  if (item.gentle) {
    if (!item.quarantined) actions.push({ did: 'left in place', detail: 'In use, and only warning signs: nothing was ended' });
    return actions;
  }

  // Run keys: reg.exe answers in milliseconds. Only at the person's request.
  if (chosen) {
    actions.push(...await removeRunKeys(item.path));
    if (item.entryId) amend(item.entryId, { actions: [...actions] });
  }

  // The run guard has already ended it: nothing is left for PowerShell, which takes seconds to start.
  if (item.stopped && !chosen) { await quarantine(); return actions; }

  // A running program can be renamed on Windows, so the early move may have
  // succeeded while it still runs: end it by either path.
  const finalScript = script.replace("'__MOVED__'", () => psq(item.quarantined || ''));

  let finished = false;
  await new Promise((resolve) => {
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(finalScript, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { resolve(); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 180000);
    let buf = '';
    const pending = [];
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line.startsWith('KILLED ')) actions.push({ did: 'ended process', detail: `PID ${line.slice(7)}` });
        else if (line === 'STOPPED') pending.push(quarantine());
        else if (line.startsWith('LNK ')) {
          const [name, to, lnk] = line.slice(4).split('\t');
          actions.push({ did: 'removed Startup shortcut', detail: name, ...(lnk ? { undo: { lnk, to } } : {}) });
        } else if (line.startsWith('LNKFAIL ')) actions.push({ did: 'could not remove Startup shortcut (needs administrator)', detail: line.slice(8) });
        else if (line.startsWith('TASKFAIL ')) actions.push({ did: 'could not remove scheduled task (needs administrator)', detail: line.slice(9) });
        else if (line.startsWith('TASK ')) {
          const [name, taskPath, taskName, task] = line.slice(5).split('\t');
          actions.push({ did: 'removed scheduled task', detail: name, ...(task ? { undo: { task, taskPath, taskName } } : {}) });
        }
        else if (line === 'DONE') finished = true;
      }
    });
    const end = () => { clearTimeout(timer); Promise.all(pending).then(resolve, resolve); };
    child.on('exit', end);
    child.on('error', end);
  });
  await quarantine();
  if (!finished) actions.push({ did: 'cleanup did not finish', detail: 'PowerShell did not answer in time' });
  if (!wantQuarantine) actions.push({ did: 'left in place', detail: 'Only a few warning signs; nothing was moved' });
  return actions;
}

const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;

const signatures = new Map();
let signer = (full) => signedBy(full);   // replaceable in tests, which have no signed malware-shaped file to hand
/** The publisher of a program with a valid Authenticode signature, or null. */
async function signedBy(full) {
  if (process.platform !== 'win32') return null;
  let key = full;
  try { key = full + '|' + fileKey(fs.statSync(full), ''); } catch { return null; }
  if (signatures.has(key)) return signatures.get(key);
  const out = await ps(`$s = Get-AuthenticodeSignature -LiteralPath ${psq(full)}; if ($s.Status -eq 'Valid') { $s.SignerCertificate.GetNameInfo('SimpleName', $false) }`, 30000);
  const publisher = String(out || '').split(/[\r\n]+/).map((x) => x.trim()).filter(Boolean)[0] || null;
  if (signatures.size > 500) signatures.clear();
  signatures.set(key, publisher);
  return publisher;
}

// Where programs ask to start with Windows. A 32-bit program that asks for every user is put in the third and fourth.
const RUN_KEYS = [['HKCU', 'Run'], ['HKLM', 'Run'], ['HKLM', 'Run', true], ['HKLM', 'RunOnce', true], ['HKCU', 'RunOnce'], ['HKLM', 'RunOnce']]
  .map(([hive, name, wow]) => ({ hive, key: `Software\\${wow ? 'WOW6432Node\\' : ''}Microsoft\\Windows\\CurrentVersion\\${name}`, where: `${hive} ${wow ? '32-bit ' : ''}${name}` }));

/** Delete Run / RunOnce values that launch `target`. */
async function removeRunKeys(target) {
  const actions = [];
  const lower = target.toLowerCase();
  const look = () => (opts.readRunKeys || readRunKeys)(RUN_KEYS.map((k) => `${k.hive}\\${k.key}`));
  const before = await look();
  for (const [h, { hive, key }] of RUN_KEYS.entries()) {
    for (const line of (before[h] || '').split(/\r?\n/)) {
      const m = /^\s+(\S.*?)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/.exec(line);
      if (m && startupentry.expand(m[2], process.env).toLowerCase().includes(lower)) {
        await run('reg', ['delete', `${hive}\\${key}`, '/v', m[1], '/f']);
        // Whether it is gone is looked up, not read from what reg.exe says: it says "success" in Windows' own language, so
        // outside English a removed entry was reported as still there, and Restore could not bring it back.
        const after = await look();
        const ok = after.some(Boolean) && !(after[h] || '').split(/\r?\n/).includes(line);
        const action = { did: ok ? 'removed startup entry' : `could not remove startup entry${hive === 'HKLM' ? ' (needs administrator)' : ''}`, detail: `${hive}\\...\\${key.split('\\').pop()}\\${m[1]}` };
        // Everything needed to put it back exactly as it was.
        if (ok) action.undo = { hive, key, name: m[1], data: m[2].trim(), type: /REG_EXPAND_SZ/.test(line) ? 'REG_EXPAND_SZ' : 'REG_SZ' };
        actions.push(action);
      }
    }
  }
  return actions;
}

/** Everything that would relaunch `target`, for a file that cannot be quarantined (already blocked). */
/** Has Microsoft Defender recorded a detection for this very file? */
async function defenderCaught(file) {
  const p = file.replace(/'/g, "''");
  const out = await ps(`$p = '${p}'
foreach ($d in @(Get-MpThreatDetection -ErrorAction SilentlyContinue)) { foreach ($r in @($d.Resources)) { if ([string]$r -and ([string]$r).IndexOf($p, [StringComparison]::OrdinalIgnoreCase) -ge 0) { 'caught'; exit } } }
# Without administrator the list above can come back empty: Defender's own event log (threat found, action taken)
# says the same.
foreach ($e in @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-Windows Defender/Operational'; Id = 1116, 1117; StartTime = (Get-Date).AddDays(-7) } -MaxEvents 200 -ErrorAction SilentlyContinue)) { if ($e.Message -and $e.Message.IndexOf($p, [StringComparison]::OrdinalIgnoreCase) -ge 0) { 'caught'; exit } }`, 15000);
  return out.includes('caught');
}

/** At the person's request only (act): end it and remove what would start it again. */
async function removePersistence(target) {
  const actions = await respond({ path: target, name: path.basename(target), badge: null, chosen: true });
  return actions.filter((a) => a.did !== 'left in place');
}

/* -------------------------------------------------------- persistence */

const knownEntries = new Map();   // Run value or Startup file -> { version (path, size, dates, day), until }
const PARTLY_AGAIN_MS = 6 * 60 * 60 * 1000;   // a partly checked entry that did not change: looked at again after this
let entries = null;            // startupentry's reader, once the machine's own folders are known
let persistPrimed = false;     // the first read only learns what is there; later ones log what is new

// Startup programs that were read and found clean, remembered across restarts by path, size and date. Without this
// every start of Sentinel read every startup program again in full (tens of megabytes each), just as the
// computer was busiest.
let vetted = null;
function vettedPath() { return path.join(opts.dataDir, 'defense-vetted.json'); }
function vettedKey(exe) {
  // Recheck on replacement or the next day, even if the command did not
  // change. Old records from before independent hash checks do not qualify.
  try { return `v2|${Math.floor(Date.now() / 86400000)}|${exe.toLowerCase()}|${fileKey(fs.lstatSync(exe), '')}`; }
  catch { return null; }
}
// One the person put back: theirs for as long as the file is the same, so without the day.
function theirKey(exe) {
  try { return `theirs|${exe.toLowerCase()}|${fileKey(fs.lstatSync(exe), '')}`; } catch { return null; }
}
function isVetted(exe, key = vettedKey(exe)) {
  if (!vetted) { try { vetted = new Set(JSON.parse(fs.readFileSync(vettedPath(), 'utf8'))); } catch { vetted = new Set(); } }
  return Boolean(key) && vetted.has(key);
}
function rememberVetted(exe, key = vettedKey(exe)) {
  if (!key || !vetted || vetted.has(key)) return;
  vetted.add(key);
  if (vetted.size > 400) vetted = new Set([...vetted].slice(-300));
  try { fs.mkdirSync(opts.dataDir, { recursive: true }); fs.writeFileSync(vettedPath(), JSON.stringify([...vetted])); } catch { /* best effort */ }
}
/**
 * The output of `reg query` for each key, read in a worker (regread-worker.js) so starting reg.exe never holds up
 * the main thread. If a worker cannot start, read here as before.
 */
function readRunKeys(keys) {
  return new Promise((resolve) => {
    let w;
    try {
      const { Worker } = require('worker_threads');
      w = new Worker(path.join(__dirname, 'regread-worker.js'), { workerData: { keys }, resourceLimits: { maxOldGenerationSizeMb: 64 } });
    } catch {
      return resolve(require('./regread-worker').read(keys));
    }
    let done = false;
    const finish = (outputs) => { if (!done) { done = true; resolve(outputs); } };
    w.once('message', (m) => finish((m && m.outputs) || keys.map(() => '')));
    w.once('error', () => finish(keys.map(() => '')));
    w.once('exit', () => finish(keys.map(() => '')));
  });
}

// Only Windows itself reads a shortcut the way it will be followed, and it can be asked from the main thread alone. So it
// is asked once for each version of a shortcut, not twice at every look; whether it changed is asked off the thread.
const shortcuts = new Map();   // shortcut -> { version, says }
async function readShortcut(file) {
  const version = fileKey(await fs.promises.stat(file), '');
  const kept = shortcuts.get(file);
  if (kept && kept.version === version) return kept.says;
  const says = opts.readShortcut(file);
  if (shortcuts.size > 200) shortcuts.clear();
  shortcuts.set(file, { version, says });
  return says;
}

/** Scan the files behind every new startup entry: its program, a shortcut's target, what a script host is told to open. */
async function checkPersistence() {
  if (!state.active) return;
  const launches = [];
  // Windows does not say when a scheduled task is added, so they are read now and then, never at every change of a Run key.
  const tasks = Date.now() - tasksAt >= SAFETY_EVERY_MS;
  if (tasks) tasksAt = Date.now();
  const keys = [...RUN_KEYS.map((k) => `${k.hive}\\${k.key}`), ...(entries ? [] : startupentry.ROOT_KEYS), ...(tasks ? ['tasks'] : [])];
  const outputs = await (opts.readRunKeys || readRunKeys)(keys);
  if (!entries) entries = startupentry.reader({ roots: startupentry.rootsFrom(outputs.slice(RUN_KEYS.length)), readShortcut: opts.readShortcut && readShortcut });
  for (let h = 0; h < RUN_KEYS.length; h++) {
    const out = outputs[h] || '';
    for (const line of out.split(/\r?\n/)) {
      const m = /^\s+(\S.*?)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/.exec(line);
      if (m) launches.push({ where: `${RUN_KEYS[h].where}\\${m[1]}`, cmd: m[2] });
    }
  }
  for (const f of folders().filter((x) => x.startup)) {
    let names = [];
    try { names = await fs.promises.readdir(f.dir); } catch { /* no such folder */ }
    for (const name of names) {
      const l = { where: `${f.label}\\${name}`, cmd: `"${path.join(f.dir, name)}"` };
      // What a shortcut runs can be code too.
      if (/\.lnk$/i.test(name) && opts.readShortcut) { try { const s = await readShortcut(path.join(f.dir, name)); l.code = `"${s.target}" ${s.args || ''}`; } catch { /* damaged */ } }
      launches.push(l);
    }
  }
  if (tasks) for (const t of outputs[keys.indexOf('tasks')] || []) launches.push({ where: `Task ${t.name}`, cmd: t.cmd, task: true });

  const primed = persistPrimed;
  persistPrimed = true;
  const run = generation;
  const before = entriesBefore();
  const now = new Set(outputs.some(Boolean) ? [READ_WELL] : []);
  // Entries with letters outside English could not be read before (regread-worker.js): seen for the first time, not new.
  const unread = (text) => !before.has(READ_WELL) && /[^\x00-\x7f]/.test(text);
  const doubts = [];
  for (const l of launches) {
    for (const file of await entries.files(l.cmd).catch(() => [])) {
      const id = crypto.createHash('sha256').update(`${l.where}|${l.cmd}|${file}`.toLowerCase()).digest('hex').slice(0, 16);
      now.add(id);
      const item = await checkEntry(l, file, primed, !before || before.has(id) || unread(l.where + l.cmd + file));
      if (item && item.untold) doubts.push(item);
    }
    const host = startupentry.hiddenCode(startupentry.expand(l.code || l.cmd, process.env));
    if (!host) continue;
    // No file to look at and nothing to quarantine: a line in the log, once, and a word about it unless it is a task's.
    // By entry and site, not by the whole command: one that changes a number in it every day is not told every day.
    const id = crypto.createHash('sha256').update(`${l.where}|${host}`.toLowerCase()).digest('hex').slice(0, 16);
    now.add(id);
    if ((before && before.has(id)) || saidCode.has(id)) continue;
    saidCode.add(id);
    const doubt = { name: l.where.split('\\').pop(), path: '', sha256: id, how: `startup entry ${l.where}`, badge: 'orange', label: 'Hidden command', threat: 'startup', reason: `It runs a command out of sight that can fetch from the internet, and that names ${host}.${l.task ? ' If you do not know it, look it up in Windows\' Task Scheduler.' : / RunOnce\\/.test(l.where) ? '' : ' If you do not know it, switch it off in Task Manager, under Startup apps.'}`, already: !before };
    record({ kind: 'noted', ...doubt, actions: [LEFT_ALONE] });
    if (!l.task) doubts.push(doubt);
  }
  if (run !== generation) return;   // stopped halfway: the next look starts from what was known
  // Kept for good, not only while it is there: a look at which Windows did not answer must not make every entry new at
  // the next one. For the same reason nothing is learned from a first look without any answer.
  if (outputs.some(Boolean) && (!before || [...now].some((id) => !before.has(id)))) {
    try { fs.mkdirSync(opts.dataDir, { recursive: true }); fs.writeFileSync(entriesPath(), JSON.stringify([...(before || []), ...now].filter((id, i, all) => all.indexOf(id) === i).slice(-2000))); } catch { /* best effort */ }
  }
  if (doubts.length && opts.onOldDoubts) opts.onOldDoubts(doubts);
}

// Which entries were there at the last look, as scrambled codes: how one that was already there is told from a new one,
// also after a restart. Null before the first look ever, or the first after the update that brought this: nothing can
// be called new then.
const READ_WELL = '0000000000065001';   // among the codes: the last look could read every alphabet
const saidCode = new Set();   // for a computer where that file cannot be written
let tasksAt = -Infinity;
const entriesPath = () => path.join(opts.dataDir, 'defense-entries.json');
function entriesBefore() {
  try { const list = JSON.parse(fs.readFileSync(entriesPath(), 'utf8')); return Array.isArray(list) ? new Set(list) : null; } catch { return null; }
}

async function checkEntry(l, exe, primed, already) {
  const key = `${l.where}|${l.cmd}|${exe}`;
  const version = vettedKey(exe);
  const known = knownEntries.get(key);
  if (!version || (known && known.version === version && Date.now() < known.until) || isVetted(exe) || isVetted(exe, theirKey(exe))) return null;
  if (primed) log(`startup entry ${l.where}, looked at`);
  const item = await inspect(exe, `startup entry ${l.where}`, l.task ? { already: true, quiet: true } : { already }).catch(() => null);
  // Looked at, fully or in part: not again until this entry or its file changes (version), or, if only part of it
  // could be checked, after a back-off. Since Run key changes are heard (PR #10), every change used to re-check
  // every partly checked entry.
  if (item && version === vettedKey(exe)) {
    knownEntries.set(key, { version, until: item.looked === 'all' ? Infinity : Date.now() + PARTLY_AGAIN_MS });
    if (item.looked === 'all' && !item.badge) rememberVetted(exe);
  }
  return item;
}

/**
 * Put a quarantined file back where it was, and the startup entries that were removed with it. One at a time: a copy from
 * another drive takes a while, and a second press in the meantime finds it done instead of copying it again.
 */
let restoring = Promise.resolve();
function restore(id) {
  const done = restoring.then(() => restoreOne(id));
  restoring = done.catch(() => { /* told to whoever asked */ });
  return done;
}
/** The n-th name a file can come back under: its own, then beside what is there now. */
function backAt(file, n) {
  const ext = path.extname(file);
  return n ? path.join(path.dirname(file), `${path.basename(file, ext)} (restored${n > 1 ? ` ${n}` : ''})${ext}`) : file;
}
/** A copy back that Sentinel's end cut off, in a folder of the person's: only the exact name that copy has. */
async function clearCutOffRestores() {
  const disk = fs.promises;
  for (const e of ledger.filter((x) => x.quarantined && !x.restored && x.path)) {
    for (let n = 0, there = true; there; n++) {
      const dest = backAt(e.path, n);
      await disk.unlink(partOf(dest)).catch(() => { /* as it should be */ });
      there = await disk.access(dest).then(() => true, () => false);
    }
  }
}
async function restoreOne(id) {
  const entry = ledger.find((e) => e.id === id && !e.restored && (e.quarantined || (e.actions || []).some((a) => a.undo)));
  if (!entry) throw new Error('Nothing to restore');
  let dest = entry.path;
  if (entry.quarantined) {
    fs.mkdirSync(path.dirname(entry.path), { recursive: true });
    // Something new saved at the old place since is never overwritten: the file comes back beside it.
    for (let n = 0; ; n++) {
      dest = backAt(entry.path, n);
      if (fs.existsSync(dest)) continue;
      // EEXIST: it was saved there while the file was being copied.
      try { await moveFile(entry.quarantined, dest); break; } catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
    try { fs.unlinkSync(`${entry.quarantined}.json`); } catch { /* fine */ }
  }
  // Startup entries point at the original place: brought back only when the file is back there, never to start
  // whatever new file is at that place now.
  const notRestored = [];
  for (const a of entry.actions || []) {
    if (!a.undo) continue;
    if (dest !== entry.path) { notRestored.push(a.detail || a.did); continue; }
    if (a.undo.hive) await run('reg', ['add', `${a.undo.hive}\\${a.undo.key}`, '/v', a.undo.name, '/t', a.undo.type, '/d', a.undo.data, '/f']);
    else if (a.undo.lnk) { try { fs.copyFileSync(a.undo.lnk, a.undo.to); fs.unlinkSync(a.undo.lnk); } catch { notRestored.push(a.detail); } }
    else if (a.undo.task) {
      // The backup is deleted only once Windows has the task again (a task that needs administrator can be refused).
      const out = await ps(`try { Register-ScheduledTask -Xml (Get-Content -LiteralPath ${psq(a.undo.task)} -Raw) -TaskPath ${psq(a.undo.taskPath)} -TaskName ${psq(a.undo.taskName)} -Force -ErrorAction Stop | Out-Null; Remove-Item -LiteralPath ${psq(a.undo.task)} -Force; 'OK' } catch { 'FAIL' }`);
      if (!out.includes('OK')) notRestored.push(a.detail);
    }
  }
  // The person has vouched for this file: do not judge it again, now or after a restart, while it is unchanged.
  if (entry.sha256) seen.set(dest, { key: fileKey(fs.lstatSync(dest), entry.sha256), restored: true });
  isVetted(dest);
  rememberVetted(dest);
  entry.restored = Date.now();
  record({ kind: 'restored', restored: Date.now(), sha256: entry.sha256, path: dest, name: path.basename(dest), ...(notRestored.length ? { notRestored } : {}) });
  return { ok: true, path: dest, notRestored };
}

/** The person decided: quarantine a startup program that was only suspected (and left alone), with the full response. */
const acting = new Set();   // asked twice while the first is at work: the second would write "could not" over its answer
async function act(id) {
  const entry = ledger.find((e) => e.id === id && e.kind === 'suspect');
  if (!entry || acting.has(id)) throw new Error('That entry can no longer be acted on');
  acting.add(id);
  try { return await actOn(entry); } finally { acting.delete(id); }
}
async function actOn(entry) {
  // A file the system antivirus blocked cannot be read or moved: what would start it again is removed.
  if (entry.blocked) {
    const actions = await removePersistence(entry.path);
    amend(entry.id, { kind: 'threat', actions: [{ did: 'removed at your request' }, ...actions] });
    return { ok: true, quarantined: false };
  }
  // Only the file that was checked: a different one saved at the same place since is left alone.
  let stat;
  try { stat = fs.lstatSync(entry.path); } catch { /* said below */ }
  const now = await hashFile(entry.path).catch(() => null);
  if (!now || (entry.sha256 && now !== entry.sha256)) throw new Error('That file has changed or gone since Sentinel checked it, so it was left alone.');
  const item = { path: entry.path, name: entry.name, sha256: entry.sha256, badge: entry.badge, label: entry.label, entryId: entry.id, chosen: true };
  // Shared as any other response is, so that a start of the program in the meantime is ended too.
  const other = stops.get(item.path.toLowerCase());
  if (other && other.going) {
    const done = await endAndJoin(item, stat, other);
    // That response left what starts it with Windows alone: only the person can ask for that, and did.
    const cleared = (await removePersistence(entry.path)).filter((a) => !done.actions.some((b) => b.detail === a.detail));
    amend(entry.id, { kind: 'threat', actions: [{ did: 'quarantined at your request' }, ...done.actions, ...cleared], quarantined: done.quarantined || null });
    // One line to put all of it back from: this one, and only now that it is written.
    const first = ledger.find((e) => e.id === done.entryId && e !== entry);
    if (first) amend(first.id, { quarantined: null, actions: (first.actions || []).map(({ undo, ...a }) => a) });
    return { ok: true, quarantined: Boolean(done.quarantined) };
  }
  // `actions` on it: whoever joins this response reads them there.
  await share(item, stat, async (more, seenAs) => { item.actions = withEnded(item, await respond(item, seenAs, more), more); return item; });
  amend(entry.id, { kind: 'threat', actions: [{ did: 'quarantined at your request' }, ...item.actions], quarantined: item.quarantined || null });
  return { ok: true, quarantined: Boolean(item.quarantined) };
}

/**
 * Another guard caught a running program by what it did (ransomguard.js): the same response as proof against it. A
 * question already in the log about this program (the run guard's) becomes this answer instead of a second line.
 */
function stopProgram(file, about) {
  const open = ledger.find((e) => e.kind === 'suspect' && e.path && e.path.toLowerCase() === file.toLowerCase());
  return stopAndQuarantine({ path: file, how: 'what it did', ...about, ...(open ? { asked: true, entryId: open.id } : {}) });
}
/** Another guard's doubt about a startup program (oddstartup.js): nothing is touched, the person is told and decides (act). */
function suspectStartup(item) {
  const actions = [LEFT_ALONE];
  const entryId = record({ kind: 'suspect', ...item, actions });
  if (opts.onThreat) opts.onThreat({ ...item, entryId, suspect: true, actions });
}

module.exports = {
  ours, init, restart, stop, status, inspect, checkRunning, stopAndQuarantine, responding, stopProgram, suspectStartup, note: (entry) => record(entry), restore, act, ledger: () => ledger.slice(0, 50), signedBy: (full) => signer(full),
  // For tests: set the options without starting any watcher, and stand in for the signature check.
  _test: {
    // Run key mode changes without reading anything: the first look is held off for good.
    runKeys: (word) => {
      const was = state.active; state.active = true; firstPersistAt = Infinity;
      try { runKeysHeard(word); } finally { state.active = was; clearTimeout(changeTimer); }
      return persistMode;
    },
    // One look at the startup entries, with opts.readRunKeys standing in for reg.exe.
    checkPersistence: async () => {
      const was = state.active; state.active = true;
      try { await checkPersistence(); } finally { state.active = was; }
    },
    loadLedger: () => { if (book) book.close(); book = loaded = null; loadLedger(); },   // as after a restart
    removeRunKeys, signedBy, configure: (options) => { if (book) book.close(); book = loaded = null; opts = options; ledger = []; knownEntries.clear(); shortcuts.clear(); entries = null; tasksAt = -Infinity; saidCode.clear(); persistPrimed = false; vetted = null; }, setSigner: (fn) => { signer = fn || ((full) => signedBy(full)); } }
};
