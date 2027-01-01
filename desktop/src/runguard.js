'use strict';
/**
 * Run guard: looks at programs as they start. Files are scanned when they arrive (defense.js), but a program run from
 * a USB stick, a chat app's folder, Temp or a network share never arrives anywhere Sentinel watches, and a download
 * can be opened before its scan ends.
 *
 *   notice   runguard.cs, inside the running-browsers helper: no process of its own, no driver, no administrator.
 *            Each new program is noticed within about 50 ms. The other ways were measured in CI (the run-guard job,
 *            scripts/desktop-runguard-e2e.ps1): Windows' own start events and event tracing need an administrator,
 *            and a WMI query makes Windows walk every process once a second.
 *   sort     Windows, Program Files and Sentinel's own program: nothing to do. Signed by a publisher Windows can vouch for: only its
 *            fingerprint is compared with the list. Seen before and unchanged: nothing. The rest is checked at once.
 *   hold     An unsigned program run for the first time from where downloads, sticks and archives are opened waits
 *            while it is checked, HOLD_MS at most. Windows lets it go by itself if Sentinel ends (Windows 11; on
 *            Windows 10 there is no such way, so there it is checked while it runs). Never a signed one: games, their
 *            anti-cheat and nearly every installer are.
 *   act      Proof: ended with what it started, its file quarantined (defense.stopAndQuarantine). Only suspicious: the
 *            person is asked, and it goes on if nobody answers.
 *
 * What gets past it: a program that is over before it is noticed, anything one does in that moment, a program running as administrator (Windows does not
 * let an ordinary program end it), code loaded into a trusted program, and malware no list or check knows. Windows' own
 * antivirus stays on beside it.
 */
const fs = require('fs');
const path = require('path');

const HOLD_MS = 3000;            // a program waits this long at most when nothing was found
const ASK_S = 45;                // and this long while the person is being asked
const OLD_AFTER_MS = 75 * 1000;  // what already ran when Sentinel started: not while the computer is still starting up
const REMEMBER_DAYS = 60;
const AGAIN_MS = 15 * 1000;      // the list of known threats did not answer: one program asks again this often, AGAIN_TIMES over,
const AGAIN_TIMES = 20;
const SELDOM_MS = 10 * 60 * 1000;  // then this often, for a list that comes much later

let opts = null;
let state = { active: false, holds: false, reason: 'Starting' };
let ref = 0;
const answers = new Map();       // ref -> what waits for "ended"
const handling = new Set();      // files being checked, or that the person is being asked about
let old = [];
let oldTimer = null;
let vetted = null;               // "path|key" -> the day it was last checked
const unanswered = new Map();    // "path|key" -> { p, size }: let go while the list did not answer
let againTimer = null;
let againTimes = 0;

const b64 = (s) => Buffer.from(String(s || ''), 'utf8').toString('base64');
const un64 = (s) => Buffer.from(s || '', 'base64').toString('utf8');
const today = () => Math.floor(Date.now() / 86400000);
const log = (t) => { if (opts.log) opts.log(`run guard: ${t}`); };

function status() { return { ...state, supported: process.platform === 'win32' }; }
function setState(active, reason, holds = false) { state = { active, reason, holds }; if (opts.onChange) opts.onChange(); }

/**
 * options: { enabled(), listen(handler), tell(line), check(file, publisher), stop(item), note(entry), folders(),
 * ownFiles(), dataDir, onAsk(question), onChange(), log(text), holdMs }. onAsk gets { item, answer(stop) } and calls
 * answer(true) to stop the program, answer(false) to let it run.
 */
function init(options) { opts = options; restart(); }

function restart() {
  if (process.platform !== 'win32') return setState(false, 'Available on Windows');
  if (!opts.enabled()) return stop('Off');
  setState(false, 'Starting');
  opts.listen(heard);
}

function stop(reason = 'Off') {
  if (state.active) opts.tell('guard stop');
  opts.listen(null);
  quiet();
  setState(false, reason);
}

function quiet() {
  clearTimeout(oldTimer);
  oldTimer = null;
  old = [];
  clearTimeout(againTimer);
  againTimer = null;
  unanswered.clear();
  handling.clear();
  for (const done of answers.values()) done(null);
  answers.clear();
}

/* ------------------------------------------------------------- what the helper says */

function heard(line) {
  const f = line.split('|');
  if (f[0] === 'ready') begin();
  else if (f[0] === 'on') { setState(true, null, f[1] === '1'); log(`on${f[1] === '1' ? '' : ' (this Windows cannot hold a program while it is checked)'}`); }
  else if (f[0] === 'off' || f[0] === 'gone') { quiet(); setState(false, 'Sentinel cannot see programs starting just now'); log(`stopped (${f[1] || 'the helper ended'})`); }
  else if (f[0] === 'new') {
    const p = { pid: f[1], start: f[2], held: f[3] === '1', hot: f[4] === 'hot', signer: un64(f[6]) || null, key: f[7], path: un64(f[8]), program: un64(f[9]) };
    if (f[5] !== '1') { look(p); return; }
    old.push(p);
    if (!oldTimer) oldTimer = setTimeout(lookAtOld, opts.oldAfterMs || OLD_AFTER_MS);
  } else if (f[0] === 'released' && f[3] === 'limit') log('a check took longer than its limit; the program was let go and the check went on');
  else if (f[0] === 'ended') {
    const done = answers.get(f[1]);
    answers.delete(f[1]);
    const list = (s) => (s ? s.split(';').map((x) => { const [pid, name] = x.split(','); return { pid: Number(pid), name: un64(name) }; }) : []);
    if (done) done({ found: Number(f[2]), ended: list(f[3]), failed: list(f[4]), left: list(f[5]), ageMs: Number(f[6]) || 0, ranMs: Number(f[7]) || 0 });
  }
}

/** The guard's code goes to the helper as text, then where to look and what was already checked. */
function begin() {
  const code = fs.readFileSync(path.join(__dirname, 'runguard.cs'), 'utf8');
  opts.tell(`load ${b64(code)}`);
  const lines = [...known()].filter(([, day]) => day === today()).map(([k]) => `1 ${k}`);
  const older = [...known()].filter(([, day]) => day !== today()).map(([k]) => `0 ${k}`);
  if (lines.length + older.length) opts.tell(`guard known ${b64([...lines, ...older].join('\n'))}`);
  opts.tell(`guard start ${b64(opts.folders().filter(Boolean).join('\n'))} ${b64(opts.ownFiles().join('\n'))} ${opts.holdMs === undefined ? HOLD_MS : opts.holdMs}`);
}

async function lookAtOld() {
  const list = old;
  old = [];
  oldTimer = null;
  const done = new Set();
  // One at a time, each file once: this is a catch-up, not a race.
  for (const p of list) { const k = `${p.path}|${p.key}`; if (!state.active) return; if (!done.has(k) && !fresh(k)) { done.add(k); await look(p); } }
}

/**
 * The list did not answer (or is not here yet, on a new install): the smallest program that waits for it asks again,
 * and only when it gets an answer are the others looked at. Each of them asking for itself read every running program
 * again four times a minute: 24% of a processor core on a page left still (run 52036348486).
 */
function askAgain() {
  if (againTimer || !unanswered.size) return;
  againTimer = setTimeout(async () => {
    againTimer = null;
    if (!unanswered.size) return;   // looked at meanwhile
    againTimes++;
    const [k, first] = [...unanswered].reduce((a, b) => (b[1].size < a[1].size ? b : a));
    unanswered.delete(k);
    await look(first.p, true);
    if (unanswered.has(k)) return askAgain();
    againTimes = 0;
    const rest = [...unanswered.values()];
    unanswered.clear();
    for (const { p } of rest) { if (!state.active) return; await look(p, true); }
    askAgain();
  }, againTimes < AGAIN_TIMES ? opts.againMs || AGAIN_MS : opts.seldomMs || SELDOM_MS);
  if (againTimer.unref) againTimer.unref();
}

/* ------------------------------------------------------------- one program */

async function look(p, again = false) {
  const k = `${p.path}|${p.key}`;
  const file = p.path.toLowerCase();
  // Its file is being put away right now: what is known of it from before does not count, and with proof nothing is read
  // again first. With a doubt it is checked as ever, and held for as long as the move takes.
  const moving = () => (opts.moving ? opts.moving(p.path) : null);
  const now = moving();
  if (now && !now.gentle) { await opts.stop({ path: p.path, name: path.basename(p.path), pid: p.pid, start: p.start, how: 'started', badge: 'red' }); return; }
  if (!now && fresh(k)) return let_go(p, true);
  const first = !handling.has(file);
  handling.add(file);
  let asking = false;
  const hold = () => opts.tell(`guard hold ${p.pid} ${p.start} ${ASK_S}`);
  let holding = null;
  if (now && p.held) { hold(); holding = setInterval(() => { if (moving()) hold(); }, ASK_S * 500); }
  try {
    const item = await opts.check(p.path, p.signer);
    if (!item) { let_go(p); return; }   // it could not be read
    if (!item.badge && item.offline) {
      // It goes on, but nothing is remembered as clean until the list has answered.
      let_go(p);
      if (!state.active) return;
      unanswered.set(k, { p: { ...p, held: false }, size: item.size || 0 });
      if (again) return;   // askAgain goes on from here
      if (unanswered.size === 1) log('the list of known threats did not answer; asked again shortly');
      if (againTimes >= AGAIN_TIMES) { clearTimeout(againTimer); againTimer = null; }   // asked seldom by now: soon again
      againTimes = 0;
      askAgain();
      return;
    }
    if (!item.badge) {
      let_go(p, true);
      remember(k);
      return;
    }
    const which = { ...item, pid: p.pid, start: p.start };
    // Proof, and nobody Windows can vouch for behind it. A signed program a list names is asked about: lists also carry
    // honest tools that scammers use.
    if (item.evidence && !item.signedBy) { await opts.stop(which); return; }
    // A few signs, or a program that is installed or already ran unharmed before this start of Sentinel: written down.
    if (item.badge === 'yellow' || (!item.evidence && !p.hot)) {
      let_go(p, !item.offline);
      if (!item.offline) remember(k);   // the list may still have proof
      opts.note({ kind: 'noted', ...item, actions: [{ did: 'noted', detail: 'Warning signs, no proof; nothing was touched' }] });
      return;
    }
    if (!first) { let_go(p); return; }   // asked already
    asking = true;
    if (p.held) hold();
    const id = opts.note({ kind: 'suspect', ...item, actions: [{ did: 'asked', detail: 'Warning signs, no proof; you decide' }] });
    opts.onAsk({
      item: { ...item, held: p.held }, seconds: ASK_S,
      answer: async (stopIt) => {
        handling.delete(file);
        if (stopIt) return opts.stop({ ...which, entryId: id, asked: true });
        let_go(p, true);
        remember(k);
        return null;
      },
      // Nobody answered, or it could not be shown: it goes on, and it is asked about again next time.
      unanswered: () => { handling.delete(file); let_go(p); }
    });
  } catch (err) { let_go(p); log(`a check failed (${err && err.code || err && err.name})`); } finally { clearInterval(holding); if (!asking && first) handling.delete(file); }
}

function let_go(p, clear) { opts.tell(`guard release ${p.pid} ${p.start}${clear ? ' clear' : ''}`); }

/**
 * End a running program and what it started (for defense.stopAndQuarantine): { pid, start } or, without them, every
 * program running from { path }. null when the guard is not running or does not answer.
 */
function end({ pid, start, path: file }) {
  if (!state.active) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = String(++ref);
    const timer = setTimeout(() => { answers.delete(id); resolve(null); }, 10000);
    answers.set(id, (r) => { clearTimeout(timer); resolve(r); });
    if (!opts.tell(`guard end ${id} ${start ? Number(pid) : 0} ${start || 0} ${b64(file)}`)) { clearTimeout(timer); answers.delete(id); resolve(null); }
  });
}

/* ------------------------------------------------------------- what was already checked */

const memory = () => path.join(opts.dataDir, 'runguard-known.json');
function known() {
  if (!vetted) { try { vetted = new Map(Object.entries(JSON.parse(fs.readFileSync(memory(), 'utf8')))); } catch { vetted = new Map(); } }
  return vetted;
}
const fresh = (k) => known().get(k) === today();   // the lists change: an unchanged program is looked at again another day
let saveTimer = null;
function remember(k) {
  known().delete(k);
  known().set(k, today());
  for (const [x, day] of known()) if (known().size > 1500 || today() - day > REMEMBER_DAYS) known().delete(x);
  opts.tell(`guard known ${b64(`1 ${k}`)}`);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.promises.writeFile(memory(), JSON.stringify(Object.fromEntries(known()))).catch(() => {}), 2000);
  if (saveTimer.unref) saveTimer.unref();
}

module.exports = {
  init, restart, stop, status, end, handling: (file) => handling.has(String(file).toLowerCase()),
  _test: { heard, reset: () => { quiet(); vetted = null; }, HOLD_MS, ASK_S }
};
