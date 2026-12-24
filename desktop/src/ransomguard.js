'use strict';
/**
 * Ransomware guard: a program nobody has a name for yet is caught by what it does to the person's files.
 *
 * ransomguard.cs does the part that has to be quick, inside the helper that already runs (browsers.js): it watches the
 * person's own folders, tells damage from ordinary work, finds the program and pauses it. Its opening comment says how.
 * Here is everything that comes after: which folders, the decoys, what the person is asked, and what is done with the
 * answer.
 *
 * Paused, never ended on its own, with one exception: a program with no valid signature that has also scrambled a
 * hidden decoy, a file no person and no ordinary program has a reason to open. A paused program does no more harm, and
 * a person's own tool that was stopped by mistake goes on where it was. It stays paused until there is an answer, also
 * over a restart of Sentinel (`ransomHeld`).
 *
 * Decoys: one small hidden file in Documents, Pictures and Desktop that says what it is when opened. Not in a folder
 * that is synced (it would turn up on the person's other computers) and not while Windows' own Controlled folder
 * access is on (it would report Sentinel for writing there). Removed when the guard is switched off and on uninstall
 * (build/installer.nsh). The guard does not depend on them.
 *
 * Nothing leaves the computer. The log has counts and the program's name, never the name of a file or folder.
 *
 * Slow damage: fewer than six files in ten minutes pauses nothing, but the times are kept for a day, and at six the
 * person is asked, once a day at most. Which program it was cannot be told by then, and is not guessed at.
 *
 * What gets past it: a program run as administrator (it can be named, not paused), fewer than six damaged files
 * in a day, damage that keeps the first 512 bytes of each file, files overwritten with nothing but zeros, files less than
 * two minutes old, and the first few files in every case.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DECOY = '!Sentinel decoy, safe to ignore.rtf';
const DECOY_TEXT = '{\\rtf1\\ansi This is a decoy from Sentinel, the protection program on this computer. It holds nothing of yours. '
  + 'If a program scrambles it, Sentinel knows that program is damaging your files and pauses it. '
  + 'You can delete it. To stop Sentinel from making it, open Sentinel, then Settings, Protection, and switch off Ransomware guard.}';
const SYNCED = /(^|\\)(OneDrive[^\\]*|Dropbox[^\\]*|Google Drive|My Drive|iCloud ?Drive|Nextcloud|MEGA|Box)(\\|$)/i;
// They run whatever they are given: ended when the person says so, never quarantined, and allowed only while they run.
const HOSTS = /^(powershell|pwsh|cmd|wscript|cscript|mshta|rundll32|regsvr32|msbuild|installutil|pythonw?|py|node|javaw?)\.exe$/i;
const CFA_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows Defender\\Windows Defender Exploit Guard\\Controlled Folder Access';

const inside = (dir, p) => { const r = path.win32.relative(dir.toLowerCase(), p.toLowerCase()); return r === '' || (!r.startsWith('..') && !path.win32.isAbsolute(r)); };

/** The folders to watch: each once, none inside another, none on another computer or a whole drive. */
function roots(dirs) {
  const good = [...new Set((dirs || []).filter((d) => d && /^[a-z]:\\./i.test(d)).map((d) => path.win32.normalize(d).replace(/\\+$/, '')))].filter((d) => d.length > 3);
  return good.filter((d) => !good.some((o) => o !== d && inside(o, d) && !(inside(d, o) && good.indexOf(o) > good.indexOf(d))));
}

/** Is this folder copied to the cloud or to other computers? `env`: where OneDrive says it is. */
function synced(dir, env = process.env) {
  return SYNCED.test(dir) || [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].some((d) => d && inside(d, dir));
}

/** Windows' own Controlled folder access: true on, false off, null when Windows does not say. Only ever read. */
function controlledFolderAccess() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => execFile('reg', ['query', CFA_KEY, '/v', 'EnableControlledFolderAccess'], { windowsHide: true, timeout: 8000 }, (err, out) => {
    const m = /REG_DWORD\s+0x([0-9a-f]+)/i.exec(String(out || ''));
    // The value is only written once somebody has used the switch: absent is off, a refused read is not known.
    resolve(m ? parseInt(m[1], 16) === 1 : err && err.code === 1 ? false : null);
  }));
}

/** One line from the helper, as an object. */
function read(line) {
  const f = String(line).split('|');
  const what = f[0];
  if (['paused', 'over', 'sync', 'cannot'].includes(what)) {
    const file = Buffer.from(f[6] || '', 'base64').toString('utf8');
    return { what, who: f[1], pids: f[1].split(',').map((w) => parseInt(w, 10)), files: Number(f[2]), decoy: f[3] === '1', ms: Number(f[4]), how: f[5], path: file, name: path.win32.basename(file), b64: f[6] };
  }
  return { what, value: f[1] || '', more: f[2] || '' };
}

/** Enough to end it without asking: nobody signed it, and it opened and scrambled the decoy as well as other files. */
const certain = (p, publisher) => Boolean(p.decoy && p.files >= 2 && !publisher && !HOSTS.test(p.name));

// The one place that decides whether it is on for a person who never touched its switch. false: it ships switched off and
// Settings says it is still being tested; the privacy page has to say the same (tests/ransomguard.test.js).
const ON_BY_DEFAULT = true;

const SLOW = 6; const DAY = 24 * 60 * 60 * 1000;

const fileKey = (file) => { try { const s = fs.statSync(file); return `${s.size}|${Math.round(s.mtimeMs)}`; } catch { return null; } };

/**
 * `deps`: helper (ransomListen, ransomTell of browsers.js), store, dirs() -> { watch, decoys }, me (Sentinel.exe),
 * signedBy(file), stopProgram(file, about) (defense.js: one response and one line in the log, whichever guard asks),
 * alive(pid), endTree(pid), stoppedNow(file) (what the run guard stopped a moment ago, this file or any),
 * ask(mode, data, file), onChange(), log(text), graceMs.
 */
function create(deps) {
  let state = { active: false, reason: 'Starting', folders: 0, decoys: 0 };
  let cfa = null;
  let held = [];          // paused and waiting for an answer
  let foundAt = 0;        // counts the programs named so far
  const set = (next) => { state = { ...state, ...next }; deps.onChange(); };
  const allowed = () => (deps.store.get('ransomAllowed', []) || []).filter((a) => a && a.path);
  const keep = () => deps.store.set('ransomHeld', held.filter((h) => h.what === 'paused').map(({ who, files, decoy, b64 }) => ({ who, files, decoy, b64 })));

  async function removeDecoys(dirs) {
    for (const d of dirs) {
      const f = path.join(d, DECOY);
      // Only ours: a file of that name that says something else is left.
      try { if (await fs.promises.readFile(f, 'utf8') === DECOY_TEXT) await fs.promises.unlink(f); } catch { /* not there */ }
    }
  }

  let turn = 0;
  async function start() {
    const mine = ++turn;
    const { watch, decoys } = deps.dirs();
    cfa = await controlledFolderAccess();
    if (mine !== turn) return;
    const places = cfa ? [] : roots(decoys).filter((d) => !synced(d));
    await removeDecoys(decoys.filter((d) => d && !places.includes(path.win32.normalize(d).replace(/\\+$/, ''))));
    if (mine !== turn) return;
    deps.helper.ransomListen({
      code: fs.readFileSync(path.join(__dirname, 'ransomguard.cs'), 'utf8'),
      start: () => `start ${Buffer.from([
        `me ${deps.me}`, `text ${DECOY_TEXT}`,
        ...roots(watch).map((d) => `root ${d}`),
        ...places.map((d) => `decoy ${path.win32.join(d, DECOY)}`),
        // An allowed program that was replaced since is a different program.
        ...allowed().filter((a) => fileKey(a.path) === a.key).map((a) => `allow ${a.path}`),
        ...(deps.store.get('ransomHeld', []) || []).map((h) => `held ${h.who}|${h.files}|${h.decoy ? 1 : 0}|${h.b64}`)
      ].join('\n'), 'utf8').toString('base64')}`,
      hear: (line) => { hear(read(line)).catch((err) => deps.log(`ransomware guard: ${err.message}`)); }
    });
  }

  async function hear(m) {
    if (m.what === 'on') { deps.log(`ransomware guard: on, ${m.value} folder(s), ${m.more} decoy(s)`); return set({ active: true, reason: null, folders: Number(m.value), decoys: Number(m.more) }); }
    if (m.what === 'off' || m.what === 'gone' && !m.value) { deps.log(`ransomware guard: not watching (${m.value || 'the helper ended'})`); return set({ active: false, reason: 'Starting again' }); }
    if (m.what === 'gone') { held = held.filter((h) => h.who !== m.value); return keep(); }
    if (m.what === 'total') return deps.log(`ransomware guard: ${m.value} file(s) damaged before the pause took hold`);
    if (m.what === 'wrong') { held = held.filter((h) => !h.pids.includes(Number(m.value))); keep(); return set({}); }
    if (m.what === 'few') {
      const now = Date.now();
      const times = [...(deps.store.get('ransomSlow', []) || []).filter((at) => now - at < DAY && at <= now), ...Array(Math.min(Number(m.value) || 0, SLOW)).fill(now)];
      const ask = times.length >= SLOW && !(now - deps.store.get('ransomSlowAsked', 0) < DAY);
      deps.store.set('ransomSlow', ask ? [] : times.slice(-SLOW));
      deps.log(`ransomware guard: ${m.value} file(s) damaged, too few to pause anything; ${times.length} in a day`);
      if (ask) { deps.store.set('ransomSlowAsked', now); deps.ask('ransom', { state: 'slow', files: times.length }); }
      return undefined;
    }
    if (['paused', 'over', 'sync', 'cannot', 'unknown'].includes(m.what)) deps.store.set('ransomSlow', []);   // told about now
    if (m.what === 'unknown') {
      const before = foundAt;
      // Gone already? Then the run guard may be stopping it this very moment, and will know which one it was.
      await new Promise((resolve) => setTimeout(resolve, deps.graceMs ?? 2000));
      if (foundAt !== before) return deps.log(`ransomware guard: ${m.value} file(s) damaged before the program was found (${m.more})`);
      const s = deps.stoppedNow();
      deps.log(`ransomware guard: ${m.value} file(s) damaged, ${s ? 'by a program the run guard stopped' : 'program not found'} (${m.more})`);
      return s ? deps.ask('ransom', { state: 'ended', files: m.value, name: s.name }, s.path) : deps.ask('ransom', { state: 'unknown', files: m.value });
    }
    if (!['paused', 'over', 'sync', 'cannot'].includes(m.what)) return undefined;
    foundAt++;
    deps.log(`ransomware guard: ${m.what} ${m.name}, ${m.files} file(s)${m.decoy ? ' and a decoy' : ''}, ${m.ms} ms after the first (${m.how})`);
    if (m.what === 'sync' || m.what === 'cannot') return deps.ask('ransom', { state: m.what, files: m.files, name: m.name });
    if (m.what === 'over' && deps.stoppedNow(m.path)) return deps.ask('ransom', { state: 'ended', files: m.files, name: m.name, ...(m.decoy ? { decoy: '1' } : {}) }, m.path);
    held = [...held.filter((h) => h.who !== m.who), m];
    keep();
    set({});
    const publisher = await Promise.resolve(deps.signedBy(m.path)).catch(() => null);
    m.publisher = publisher;
    if (!held.includes(m)) return undefined;       // answered, or found innocent, meanwhile
    if (certain(m, publisher)) {
      const r = await stop(m.pids[0]);
      return deps.ask('ransom', { state: r.ok ? 'ended' : m.what, files: m.files, name: m.name, pid: m.pids[0], decoy: '1' }, m.path);
    }
    return deps.ask('ransom', { state: m.what, files: m.files, name: m.name, pid: m.pids[0], ...(publisher ? { publisher } : {}), ...(HOSTS.test(m.name) ? { host: '1' } : {}) }, m.path);
  }

  /** "Stop it": every process of it is ended; an unsigned program goes to quarantine too. */
  async function stop(pid) {
    const m = held.find((h) => h.pids.includes(Number(pid)));
    if (!m) return { ok: false };
    m.stopping = true;
    if (m.publisher === undefined) m.publisher = await Promise.resolve(deps.signedBy(m.path)).catch(() => null);
    let quarantined = false;
    if (!m.publisher && !HOSTS.test(m.name)) {
      try {
        const r = await deps.stopProgram(m.path, { label: 'Ransomware', threat: 'ransomware', reason: `It was scrambling files on this computer (${m.files} before Sentinel paused it)` });
        quarantined = Boolean(r.quarantined);
      } catch (err) { deps.log(`ransomware guard: could not quarantine it: ${err.code || err.message}`); }
    }
    let ok = true;
    for (const p of m.pids) if (deps.alive(p)) ok = await deps.endTree(p) && ok;
    m.stopping = false;
    deps.log(`ransomware guard: ending ${m.name} ${ok ? 'worked' : 'did not work'}${quarantined ? ', quarantined' : ''}`);
    if (ok) { held = held.filter((h) => h !== m); keep(); }
    set({});
    return { ok, quarantined };
  }

  /** "It is mine, let it go on": it continues, and is not paused again (a script runner: only until it ends). */
  function allow(pid) {
    const m = held.find((h) => h.pids.includes(Number(pid)));
    if (!m) return { ok: false };
    deps.helper.ransomTell(`let ${m.pids[0]}`);
    if (!HOSTS.test(m.name)) deps.store.set('ransomAllowed', [...allowed().filter((a) => a.path !== m.path), { path: m.path, key: fileKey(m.path) }].slice(-50));
    held = held.filter((h) => h !== m);
    keep();
    deps.log(`ransomware guard: ${m.name} was let go on by the person`);
    set({});
    return { ok: true };
  }

  /**
   * The run guard stopped this program (defense.js onThreat). True when it was paused here too: then this guard's
   * window says what happened, and nobody else's.
   */
  function ended(item) {
    const m = held.find((h) => h.path.toLowerCase() === item.path.toLowerCase());
    if (!m || (item.stopped && item.stopped.failed.length)) return false;
    if (m.stopping) return true;   // the same response, asked for here: said where it was asked
    held = held.filter((h) => h !== m);
    keep();
    set({});
    deps.ask('ransom', { state: 'ended', files: m.files, name: m.name, ...(m.decoy ? { decoy: '1' } : {}) }, m.path);
    return true;
  }

  const byDefault = deps.byDefault ?? ON_BY_DEFAULT;
  const enabled = () => deps.store.get('ransomGuard', byDefault);
  return {
    start, stop, allow, ended,
    /** When Sentinel starts. Switched off, nothing at all happens: no decoys, and the helper is not even given the code. */
    begin: async () => { if (enabled()) await start(); },
    /** Off: nothing is watched, paused programs go on, and the decoys are gone. */
    async off() {
      turn++;
      for (const h of held) deps.helper.ransomTell(`resume ${h.pids[0]}`);
      held = [];
      keep();
      deps.helper.ransomListen(null);
      set({ active: false, reason: 'Off', folders: 0, decoys: 0 });
      await removeDecoys(deps.dirs().decoys.filter(Boolean));
    },
    forget() { deps.store.set('ransomAllowed', []); if (state.active) start(); },
    status: () => ({ enabled: enabled(), testing: !byDefault, ...state, windowsGuard: cfa, held: held.filter((h) => h.what === 'paused').map((h) => ({ pid: h.pids[0], name: h.name, files: h.files })), allowed: allowed().map((a) => path.win32.basename(a.path)) }),
    _hear: (line) => hear(read(line))
  };
}

module.exports = { create, ON_BY_DEFAULT, roots, synced, read, certain, controlledFolderAccess, DECOY, DECOY_TEXT, HOSTS };
