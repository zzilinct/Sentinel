'use strict';
/**
 * Download protection (Pro and Max).
 *
 * Watches the Downloads folder. When a new file finishes downloading, Sentinel
 * scans it on this computer with the same static analyzer the server uses, and
 * asks the Sentinel service whether its hash is a known threat. Files never
 * leave the machine - only the SHA-256 is sent.
 *
 * On Free the same watch runs, and a new file is only compared with the list of known harmful files (compare below).
 *
 * Nothing is moved or deleted automatically: the user decides, from the app,
 * whether to quarantine a flagged file.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { END_BYTES, NOT_ON_LIST } = require('../shared/filescan');
const { plainFor } = require('../shared/plain');
const source = require('./source');
const arrival = require('./arrival');

// Inside a folder that was unpacked or is not Downloads itself only programs reach this module (arrival.js decides).

const PARTIAL = /\.(crdownload|part|partial|download|tmp|opdownload)$/i;
const SIGNABLE = /\.(exe|msi|msix|msixbundle|appx|appxbundle)$/i;
const SETTLE_MS = 2500;

let opts = null;
let releases = [];           // arrival.watch's way of stopping, one per watched folder
let state = { active: false, reason: 'Starting' };
const timers = new Map();
const recent = [];           // newest first, max 50
const seenHashes = new Map();
let compareOnly = false;     // Free: only the comparison with the list, on this computer
let noList = true;           // no list has answered yet: the app says it compares nothing

function status() { return { ...state, folder: opts ? opts.folder : null }; }

function init(options) {
  opts = options;
  restart();
}

/** The app's own caller: it survives a refused token by falling back to this computer's account. */
const api = (pathname, body) => opts.api(pathname, body);

let generation = 0;
async function restart() {
  stop(null, true);
  const mine = generation;   // overlapping restarts: only the newest may open a watcher
  if (!opts.enabled()) return setState(false, 'Download protection: off');
  if (!opts.getToken()) return setState(false, 'Sign in to turn on download protection');
  try {
    const free = await onFree();
    if (mine !== generation) return;
    compareOnly = free;
    // The comparison is this computer's own. Another server would be sent the fingerprint of every new file.
    if (compareOnly && !opts.embedded) return setState(false, 'Download protection is part of Pro, Max and Ultimate');
  } catch (err) {
    if (mine !== generation) return;
    if (err.status === 401) return setState(false, 'Sign in to turn on download protection');
    // "Will retry" has to be true: a scanner that is still starting answers a minute later.
    retryTimer = setTimeout(() => restart(), 30000);
    return setState(false, 'Sentinel is offline. Trying again shortly.');
  }
  try {
    releases.push(arrival.watch(opts.folder, true, schedule, () => setState(false, 'Cannot watch the Downloads folder')));
    setState(true, null);
  } catch {
    setState(false, 'Cannot watch the Downloads folder');
    return;
  }
  // Where the browsers are set to save, when that is not Downloads (read from their own settings, arrival.saveFolders).
  for (const dir of (opts.extraFolders && opts.extraFolders()) || []) {
    try { releases.push(arrival.watch(dir, true, schedule)); } catch { /* gone: Downloads is still watched */ }
  }
  if (compareOnly) await checkList();
}

const onFree = async () => !(await api('/api/v1/auth/me')).plan.features.liveScanning;

/** The plan may have changed (here, or in a browser): asked again without closing the watch, so no file is missed. */
async function checkPlan() {
  if (!releases.length) return restart();
  const mine = generation;
  let free;
  try { free = await onFree(); } catch { return; }   // no answer: the plan last known stands
  if (mine !== generation || free === compareOnly) return;
  if (free && !opts.embedded) return restart();
  compareOnly = free;
  setState(true, null);
  if (free) await checkList();
}

/** Free: is there a list to compare with? Asked until there is (it is downloaded after the first start), then no more. */
async function checkList() {
  const mine = generation;
  clearTimeout(retryTimer);
  const { offline } = await lookUp('0'.repeat(64), localList);
  if (mine !== generation || !compareOnly) return;
  if (offline !== noList) { noList = offline; setState(true, null); }
  if (offline) retryTimer = setTimeout(checkList, 60000);
}

/** This computer's own list, at the address that does not wait for new terms to be accepted (as Defense asks it). */
const localList = (pathname, body) => api('/api/v1/live/running-hash', body);

let retryTimer = null;
function stop(reason, silent) {
  generation++;   // a start still under way must not open a watch after this
  clearTimeout(retryTimer);
  for (const release of releases) release();
  releases = [];
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  if (!silent) setState(false, reason ? `Download protection: ${reason.toLowerCase()}` : 'Download protection: off');
}

function setState(active, reason) {
  state = { active, reason, ...(active && compareOnly ? { compareOnly, noList } : {}) };
  if (opts && opts.onChange) opts.onChange();
}

/** Wait until the file stops growing before scanning it. */
function schedule(full) {
  const filename = path.basename(full);
  if (PARTIAL.test(filename) || filename.startsWith('.') || filename.startsWith('~$')) return;
  clearTimeout(timers.get(full));
  timers.set(full, setTimeout(() => settle(full, -1), SETTLE_MS));
}

function settle(full, lastSize) {
  timers.delete(full);
  let stat;
  try { stat = fs.statSync(full); } catch { return; }
  if (!stat.isFile()) return;
  if (stat.size !== lastSize) {
    timers.set(full, setTimeout(() => settle(full, stat.size), SETTLE_MS));
    return;
  }
  // One file at a time: unpacking hundreds of files into Downloads must not start hundreds of scans at once.
  queue = queue.then(() => check(full, stat)).catch(() => { /* file vanished or unreadable */ });
}
let queue = Promise.resolve();

/** What the plan gives a new file, as the plan is now. Switched off while the file waited its turn: nothing. */
async function check(full, stat) {
  if (opts.enabled()) await checkPlan();
  if (opts.enabled()) await (compareOnly ? compare(full, stat) : scan(full, stat));
}

/**
 * The file's analysis, on a worker thread. Falls back to this thread only if a worker cannot start (and says so in
 * the log): the check itself matters more than where it runs.
 */
let workerBroken = false;
function analyze(file, name, known, whole = false) {
  // Should reading the middle fail or take too long, the answer from the two ends still stands.
  // A small file is read whole either way: a second run would only fail again, and the next download waits for it.
  if (whole) return analyze1(file, name, known, true).catch((err) => { if (fs.statSync(file).size <= require('../shared/filescan').MAX_FILE_BYTES) throw err; return analyze1(file, name, known, false); });
  return analyze1(file, name, known, false);
}
function analyze1(file, name, known, whole) {
  if (!workerBroken) {
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(path.join(__dirname, 'filescan-worker.js'), { workerData: { file, name, known, whole }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
      } catch (err) {
        workerBroken = true;
        log(`download scan worker could not start (${err.message}); scanning on the main thread`);
        resolve(analyze1(file, name, known, whole));
        return;
      }
      const timer = setTimeout(() => { worker.terminate(); reject(Object.assign(new Error('the scan took too long'), { timedOut: true })); }, 60000);
      worker.once('message', (m) => { clearTimeout(timer); worker.terminate(); if (m.error) reject(new Error(m.error)); else resolve(m.report); });
      worker.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
  }
  return Promise.resolve().then(() => require('./filescan-worker')({ file, name, known, whole }));
}

function log(text) { if (opts && opts.log) opts.log(text); }

/**
 * Free: the new file's fingerprint against the list, on this computer, and nothing else. A match is told and listed as
 * on every plan (Defense, on every plan, is what moves a program aside). Anything else says nothing: it was not checked.
 */
async function compare(full, stat) {
  if (stat.size === 0) return;
  const started = Date.now();
  const sha256 = await hashStream(full);
  const key = `compared|${fileKey(stat, sha256)}`;
  if (seenHashes.get(full) === key) return;
  const { known, offline } = await lookUp(sha256, localList);
  if (offline) return checkList();
  if (!unchanged(full, stat)) return;   // the change has its own turn
  if (seenHashes.size > 2000) seenHashes.clear();
  seenHashes.set(full, key);
  if (known) rememberDownload(full, stat, sha256, { ...summarize(null, known), looked: 'all', listOnly: true }, started);
}

async function scan(full, stat) {
  const name = path.basename(full);
  if (stat.size === 0) return;
  const started = Date.now();

  // Hashed as a stream: the main thread never holds a whole download.
  const sha256 = await hashStream(full);
  const key = fileKey(stat, sha256);
  if (seenHashes.get(full) === key) return;
  const { report, summary: threats, changed } = await assess(full, stat, sha256, { ...opts, whole: true });
  if (changed) return rememberDownload(full, stat, null, threats, started);
  // A valid signature says who signed the file and that it has not changed since, which is worth telling. It does not
  // say the file is safe (certificates get stolen), so it changes no verdict.
  if (threats.looked === 'part' && SIGNABLE.test(name) && opts.signedBy) {
    const publisher = await opts.signedBy(full).catch(() => null);
    if (publisher) threats.reason = `Signed by ${publisher}, and unchanged since. ${threats.reason}`;
  }
  const origin = await checkSource(full, name, report).catch(() => null);
  if (!unchanged(full, stat)) return rememberDownload(full, stat, null, summarize(null, null, { changed: true }), started);
  if (threats.looked === 'all') {
    if (seenHashes.size > 2000) seenHashes.clear();
    seenHashes.set(full, key);
  }
  const rank = { yellow: 1, orange: 2, red: 3 };
  if (origin && (rank[origin.badge] || 0) > (rank[threats.badge] || 0)) Object.assign(threats, origin);
  rememberDownload(full, stat, sha256, threats, started);
}

function rememberDownload(full, stat, sha256, threats, started) {
  const name = path.basename(full);
  log(`download scanned: ${name} (${Math.round(stat.size / 1024)} KB) - ${threats.label}${threats.reason ? ` (${threats.reason})` : ''}, ${Date.now() - started} ms`);
  const item = {
    id: crypto.randomBytes(8).toString('hex'),
    name,
    path: full,
    size: stat.size,
    read: threats.looked === 'none' ? 0 : threats.ends ? END_BYTES * 2 / stat.size : 1,
    sha256,
    scannedAt: Date.now(),
    ...threats
  };
  recent.unshift(item);
  if (recent.length > 50) recent.pop();
  if (opts.onChecked) opts.onChecked(item);
  if (item.badge) opts.onThreat(item);
}

/**
 * Where the file came from (its Zone.Identifier stream, read on this computer): a program named for Zoom or Discord
 * that came from another site is a likely fake, and a file from a site Sentinel flags is flagged with it. The source's
 * address is never logged; only the fast check on this computer sees it, without opening it.
 */
async function checkSource(full, name, report) {
  if (!source.RISKY.test(name)) return null;
  const zone = source.readZone(full);
  if (!zone) return null;
  const zipHasProgram = Boolean(report && report.checks.some((c) => c.id === 'F11' && c.status === 'fail'));
  const claim = source.judge(name, zone, { zipHasProgram });
  let flag = null;
  let said = 'source checked';
  if (claim && claim.genuine) said = `from ${claim.product}'s own site`;
  else if (claim) {
    // A genuine installer someone else hosts (a company's software portal) still carries its maker's signature.
    const publisher = /\.zip$/i.test(name) || !opts.signedBy ? null : await opts.signedBy(full).catch(() => null);
    if (publisher && claim.signer.test(publisher)) said = `signed by ${publisher}`;
    else { flag = { badge: 'orange', label: 'Possible fake installer', reason: claim.reason }; said = `not from ${claim.product}'s own site`; }
  }
  const from = source.web(zone.hostUrl);
  if (from && !(claim && claim.genuine)) {
    const url = from.origin + from.pathname;
    try {
      const { byUrl } = await api('/api/v1/live/batch', { urls: [url], private: true, mode: 'fast', purpose: 'download' });
      const v = byUrl && byUrl[url];
      const badge = v && v.overall ? v.overall.badge : null;
      if (badge !== 'red' && badge !== 'orange') said += `, its site is not flagged (${badge || 'clear'})`;
      else {
        said += `, and its site is flagged ${badge}`;
        const why = (v.reasons && v.reasons[0] && v.reasons[0].text) || v.overall.label;
        if (flag) flag.badge = badge;
        else flag = { badge, label: 'From a dangerous site', reason: `This came from ${from.hostname}, which Sentinel flags: ${why}. Do not open it.` };
      }
    } catch (err) { said += `, its site could not be checked (${(err && (err.status || err.code)) || 'offline'})`; }   // the name check stands
  }
  log(`download source: ${name} ${said}`);
  return flag;
}

/** The list of known threats, asked by hash, on every plan. offline: there was no answer; the analysis on this computer still runs. */
async function lookUp(sha256, request = api, members = null) {
  let timer;
  try {
    const r = await Promise.race([
      members ? request('/api/v1/live/archive-hashes', { members }) : request('/api/v1/live/file-hash', { sha256 }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Lookup timed out')), 6000); })
    ]);
    // No list there (not downloaded yet, or emptied): nothing was compared, the same as no answer.
    if (r?.known === false) return r.list === false ? { known: null, offline: true, noList: true } : { known: null, offline: false };
    if (r?.known !== true || !['virus', 'malware'].includes(r.threat)) throw new Error('Invalid file verdict');
    const name = typeof r.name === 'string' && r.name.trim() ? r.name.slice(0, 200) : 'Known malicious file';
    return { known: { threat: r.threat, name: members ? `Archive member: ${name}` : name, source: members ? 'archive' : 'sentinel' }, offline: false };
  } catch { return { known: null, offline: true }; }
  finally { clearTimeout(timer); }
}

const fileKey = (st, hash) => [hash, st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join('|');
function unchanged(file, stat) {
  try {
    const current = fs.lstatSync(file);
    return current.isFile() && fileKey(current, '') === fileKey(stat, '');
  } catch { return false; }
}

// Static analysis, list evidence and Windows' own provider are independent.
// Start them together. A warning or signature can never short-circuit a hit.
// options.whole: a large file is read between its ends too (filescan.scanPath). For a new download and for a file the
// person asks about, one at a time; not for Defense, which looks at every running program when the app starts.
async function assess(file, stat, sha256, options) {
  const name = path.basename(file);
  const analyzeFile = async () => {
    const report = await analyze(file, name, null, Boolean(options.whole));
    const members = report.memberHashes;
    delete report.memberHashes;
    // Only the embedded server sees archive hashes. Never pass them to a
    // hosted scanner, to the UI, or to the log.
    const list = members && options.embedded && options.api ? await lookUp(null, options.api, members) : null;
    // Signed out (no api), the lists are not asked by choice: nothing about the file leaves this computer.
    const missingMembers = Boolean(members && options.api && (!list || list.offline));
    return { report, list, missingMembers };
  };
  const own = analyzeFile().catch((failure) => ({ failure }));
  const outerLook = options.api ? lookUp(sha256, options.api) : { known: null, offline: false };
  // Windows may keep answering while Sentinel's own checks run: the person waits for those anyway (windows-scan.ask).
  const [{ report = null, list, failure, missingMembers }, outer, system] = await Promise.all([
    own,
    outerLook,
    Promise.resolve().then(() => options.systemScan ? options.systemScan(file, sha256, stat.size, Promise.all([own, outerLook])) : 'skipped').catch(() => 'unavailable')
  ]);
  const changed = system === 'changed' || Boolean(report?.sha256 && report.sha256 !== sha256) || !unchanged(file, stat);
  if (changed) return { changed: true, report: null, summary: summarize(null, null, { changed: true }), asked: false };
  const known = outer.known || list?.known || (system === 'detected'
    ? { threat: 'malware', name: 'Detected by the Windows antimalware provider', source: 'windows' } : null);
  // Only the list says so: neither Windows nor what the file holds. Lists also name honest programs (defense.inspect).
  const listOnly = Boolean(known) && known.source !== 'windows' && system !== 'detected' && !(report && (report.evidence.virus || report.evidence.malware));
  if (known && report) {
    // Keep the right-click breakdown consistent with the verdict even if
    // the local heuristic checks finished before the list lookup.
    const id = known.source === 'windows' ? 'windows' : known.source === 'archive' ? (known.threat === 'virus' ? 'F15' : 'F16') : 'F01';
    let check = report.checks.find((c) => c.id === id);
    if (!check) { check = { id, group: 'File analysis', title: 'Windows antimalware check' }; report.checks.push(check); }
    Object.assign(check, { threat: known.threat, status: 'fail', points: 100, detail: known.name });
    report.evidence[known.threat] = known.name;
  }
  // The analysis leaves the list's line as skipped; only an answer from a list there is makes it a pass.
  const listed = report && options.api && !outer.offline && !outer.known && report.checks.find((c) => c.id === 'F01' && c.status === 'skip');
  if (listed) Object.assign(listed, { status: 'pass', detail: NOT_ON_LIST });
  const summary = summarize(report, known, { failure, offline: outer.offline, noList: outer.noList, system, missingMembers });
  if (listOnly) summary.listOnly = true;
  return { report, known, summary, asked: Boolean(options.api) && !outer.offline, changed: false };
}

function hashStream(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

const READ_ENDS = 'Sentinel read the start and end of this file, not the middle.';
const NOT_LISTED = 'Sentinel read all of it, but could not reach its list of known threats.';
const NOT_LISTED_EITHER = 'It could not reach its list of known threats either.';
const NO_LIST = 'Sentinel read all of it and found nothing, but its list of known harmful files has not been downloaded yet, so the file was not compared with it.';
const NO_LIST_EITHER = 'Its list of known harmful files has not been downloaded yet either, so the file was not compared with it.';
const NOT_INSIDE = 'Sentinel could not see what is inside this archive.';
const WINDOWS_OFF = 'Windows\' own virus check was not available, so only Sentinel\'s checks ran.';
const WINDOWS_LARGE = 'Windows\' own virus check is only asked about files up to 25 MB, so only Sentinel\'s checks ran.';

/**
 * Same scoring rules as the server: evidence -> red, 55+ orange, 30+ yellow; no record -> 15% lower.
 * looked says how much stands behind the answer, whatever the answer: 'all' (every byte read and the list of known
 * threats asked), 'part' or 'none'. Finding nothing is "No threats found" only with 'all'. A hash that is not on the
 * list is not looking: on its own it leaves 'none'.
 */
function summarize(report, known, { failure = null, offline = false, noList = false, system = 'skipped', changed = false, missingMembers = false } = {}) {
  const totals = { virus: 0, malware: 0 };
  const evidence = { virus: null, malware: null };
  let reason = '';
  let plain = '';   // the same reason in one everyday sentence, for a question a person has to answer (plain.js)
  if (report) {
    for (const c of report.checks) if (c.status !== 'skip' && totals[c.threat] !== undefined) totals[c.threat] += c.points;
    Object.assign(evidence, report.evidence);
    const top = report.checks.filter((c) => c.status === 'fail' || c.status === 'warn').sort((a, b) => b.points - a.points)[0];
    reason = top ? top.detail : '';
    plain = top ? plainFor(top) || top.detail : '';
  }
  if (known) {
    evidence[known.threat] = known.name; reason = known.name;
    plain = known.source === 'windows' ? 'Windows\' own antivirus says this file is harmful.'
      : plainFor(known.source === 'archive' ? { id: known.threat === 'virus' ? 'F15' : 'F16', detail: 'Known threat' } : { id: 'F01' });
  }

  const out = {};
  let worst = null;
  const rank = { yellow: 1, orange: 2, red: 3 };
  for (const t of ['virus', 'malware']) {
    let score = totals[t] * (evidence.virus || evidence.malware ? 1 : 0.85);
    score = evidence[t] ? 100 : Math.max(0, Math.min(100, Math.round(score)));
    const badge = evidence[t] ? 'red' : score >= 55 ? 'orange' : score >= 30 ? 'yellow' : null;
    out[t] = { score, badge };
    if (badge && (!worst || rank[badge] > rank[out[worst].badge])) worst = t;
  }
  // Virus or malware is named only with evidence (red). Without it the words say what was found: signs, not proof.
  const labels = { virus: { yellow: 'A few warning signs', orange: 'Warning signs, no proof', red: 'Virus detected' }, malware: { yellow: 'A few warning signs', orange: 'Warning signs, no proof', red: 'Malware detected' } };
  // Packed so that only opening it would show the contents, or a zip whose list of contents was out of reach.
  const sealed = Boolean(report) && (report.archive?.complete === false || ['rar', '7z', 'gzip'].includes(report.type)
    || (report.type === 'zip' && report.checks.some((c) => c.id === 'F11' && c.status === 'skip')));
  // 'off': no antimalware provider runs on this computer (real-time protection off, no other antivirus). Not a failed
  // check, so the verdict keeps its colour, but the answer says plainly that only Sentinel looked.
  // 'large': it was not asked, for the file's size. That is said too.
  const systemOff = system === 'off' ? WINDOWS_OFF : system === 'large' ? WINDOWS_LARGE : '';
  const missingSystem = !['skipped', 'off', 'large', 'clear', 'detected'].includes(system);
  const looked = !report ? 'none' : report.part || offline || sealed || missingSystem || missingMembers ? 'part' : 'all';
  let label = 'No threats found';
  if (worst) label = labels[worst][out[worst].badge];
  else if (looked === 'none') {
    label = 'Not checked';
    reason = changed ? 'This file moved or changed during the scan. Check the current file again.'
      : failure && failure.timedOut ? 'The check took too long and was stopped.' : 'Sentinel could not open this file. It may have been moved, or another program may be using it.';
  } else if (looked === 'part') {
    label = 'Partly checked';
    reason = [report.part && READ_ENDS, offline && (noList ? (report.part ? NO_LIST_EITHER : NO_LIST) : report.part ? NOT_LISTED_EITHER : NOT_LISTED),
      sealed && (report.archive?.checked ? 'Some files inside this archive could not be checked.' : NOT_INSIDE),
      missingMembers && !noList && 'Sentinel could not compare files inside this archive with a local list of known threats.',
      missingSystem && (system === 'policy' ? 'A Windows policy restricted this file.' : 'The Windows antimalware check did not return a conclusive result.'),
      systemOff].filter(Boolean).join(' ');
  } else if (report.size === 0) {
    label = 'Empty file';
    reason = 'There is nothing in this file to check.';
  } else if (systemOff) reason = systemOff;
  // Worth a line in the log and no mark: an office's own shortcut to a program on its server (filescan F13).
  const note = !worst && report && (report.checks.find((c) => c.id === 'F13' && /in your own network/.test(c.detail)) || {}).detail;
  return { ...(note ? { note } : {}), virus: out.virus, malware: out.malware, badge: worst ? out[worst].badge : null, label, reason, looked, ...(worst ? { plain } : {}), ...(systemOff ? { windowsOff: true } : {}), ...(report && report.part ? { ends: true } : {}) };
}

/** Give a file its name, unless something has that name already. Both in one go: nothing else of ours runs in between. */
function place(from, to) {
  if (fs.existsSync(to)) throw Object.assign(new Error('Another file has that name now'), { code: 'EEXIST' });
  fs.renameSync(from, to);
}

const moves = new Map();   // the copies going on, and from where: quitting waits for them (main.js, will-quit)
const moving = () => (moves.size ? Promise.allSettled([...moves.keys()]) : null);
const movedTo = new Map(); // a file's old place -> where it was moved, while it is there: who asks for the same again is told it is done
const PART = /^sentinel-[0-9a-f]{16}\.partial$/;   // a copy that is not finished, in the folder it is going to

const partOf = (to) => path.join(path.dirname(to), `sentinel-${crypto.createHash('sha256').update(to).digest('hex').slice(0, 16)}.partial`);

/**
 * Move a file, also across drives, for quarantine and for putting back. A rename cannot leave its drive (EXDEV), so the
 * file is copied, off the main thread (a big one takes seconds), and then removed. The copy has a name nothing opens
 * until all of it is on the disk, and the original goes last: whatever stops this halfway, one of the two is whole.
 */
async function moveFile(from, to) {
  try { place(from, to); } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    const move = copyAcross(from, to);
    moves.set(move, from.toLowerCase());
    try { await move; } finally { moves.delete(move); }
  }
  for (const [old, now] of movedTo) if (now === from) movedTo.delete(old);
  movedTo.set(from.toLowerCase(), to);
}
async function copyAcross(from, to) {
  const disk = fs.promises;
  const part = partOf(to);
  const stat = await disk.lstat(from);
  try {
    await disk.rm(part, { force: true });   // what an earlier try left, if it was cut off
    await disk.copyFile(from, part);
    // Written out before the original goes, so a power cut cannot take both. A read-only copy cannot be opened for it.
    const copy = await disk.open(part, 'r+').catch(() => null);
    if (copy) try { await copy.sync(); } finally { await copy.close(); }
    if (!unchanged(from, stat)) throw new Error('File changed or gone');
    place(part, to);
  } catch (err) {
    await disk.unlink(part).catch(() => { /* not there, or held: cleared at a later start or try */ });
    throw err;
  }
  try { await disk.unlink(from); } catch (err) {
    if (err.code === 'ENOENT') return;   // already gone: the copy is the only one left
    await disk.unlink(to).catch(() => { /* keep going */ });
    throw err;
  }
}

/** Unfinished copies left in the quarantine folder when Sentinel ended in the middle; their originals are where they were. */
async function clearUnfinished(dir) {
  for (const name of await fs.promises.readdir(dir).catch(() => [])) if (PART.test(name)) await fs.promises.unlink(path.join(dir, name)).catch(() => { /* next start */ });
}

const quarantines = new Map();   // id -> the move going on: a second press gets its answer
function quarantine(id) {
  if (quarantines.has(id)) return quarantines.get(id).then((r) => ({ ...r, already: true }));
  const going = quarantineOne(id).finally(() => quarantines.delete(id));
  quarantines.set(id, going);
  return going;
}
/** Where Defense moved this file, if it did; a move of it that is going on is waited for. `already`: not counted again. */
async function movedAlready(item) {
  const from = item.path.toLowerCase();
  await Promise.allSettled([...moves].filter(([, f]) => f === from).map(([move]) => move));
  const to = movedTo.get(from);
  if (!to || fs.existsSync(item.path)) return null;
  item.quarantined = to;
  return { ok: true, movedTo: to, already: true };
}
async function quarantineOne(id) {
  const item = recent.find((r) => r.id === id);
  if (!item) throw new Error('That file is no longer in the recent list');
  if (!item.badge) throw new Error('Only flagged files can be quarantined');
  // Only the file that was checked: a clean one downloaded to the same name since is never moved.
  const now = (await movedAlready(item)) || await hashStream(item.path).catch(() => null);
  if (now && now.ok) return now;
  const done = await movedAlready(item);   // it may have begun while the file was read
  if (done) return done;
  if (!now || now !== item.sha256) throw new Error('That file has changed or gone since Sentinel checked it, so it was left alone.');
  fs.mkdirSync(opts.quarantineDir, { recursive: true });
  const target = path.join(opts.quarantineDir, `${Date.now()}-${path.basename(item.path)}.quarantined`);
  try { await moveFile(item.path, target); } catch (err) { const gone = await movedAlready(item); if (gone) return gone; throw err; }
  item.quarantined = target;
  return { ok: true, movedTo: target };
}

module.exports = { init, restart, checkPlan, stop, status, recent: () => recent.map(({ path: p, ...rest }) => ({ ...rest, folder: path.dirname(p) })), quarantine, summarize, analyze, lookUp, hashStream, assess, fileKey, unchanged, moveFile, moving, partOf, clearUnfinished, _test: { scan, compare, checkSource, configure: (o) => { opts = o; }, list: (item) => { recent.unshift(item); } } };
