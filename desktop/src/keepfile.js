'use strict';
/**
 * A small file that must survive anything: the settings (store.js) and Defense's log with the quarantine record
 * (defense.js). What is in memory is the truth; this brings it to the disk.
 *
 * Every write goes to a temporary file of its own, is flushed, and then takes the file's name: whatever stops it, one
 * whole state is there. Antivirus, the search indexer or OneDrive can hold the file, and Windows then refuses the swap.
 * Nobody waits for that: the temporary file is complete, it counts as the newest state at the next start, and the swap
 * is tried again in the background. Each carries a rising time, which becomes the file's own, so that a write that
 * ends late never wins over a newer one.
 *
 * now() is on the disk when it returns (and throws when nothing could be written); later() returns at once, and what
 * was changed in the meantime is written in one go. When the app quits, all of it is written.
 *
 * Nothing is written before what is there has been read once: a file held at the start would otherwise be replaced by an
 * empty one. It is asked for again in the background, and what was changed meanwhile goes on top of it. A damaged file is
 * put aside, never written over.
 */
const fs = require('fs');
const path = require('path');

const AGAIN_MS = [50, 200, 1000, 5000, 30000];
const pause = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* asked again at once */ } };
const nap = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); });

/**
 * `text`: gives what belongs in the file now. `whole(value)`: is this what such a file holds? `log`: told once when it
 * cannot be read or written, never what is in it.
 */
function keepFile(file, text, { whole = Boolean, log = () => {} } = {}) {
  const dir = path.dirname(file);
  const base = `${path.basename(file)}.`;
  let changes = 0;             // how many changes were made, and how many of them are in the file itself
  let saved = 0;
  let last = 0;                // the time of the newest write
  let left = null;             // { tmp, at }: a complete newer state that could not take the file's name yet
  let busy = false;
  let told = false;
  let waiting = null;          // { take, damaged }: read() was asked and the file is still held
  let heard = [];              // who waits for that, see ready()
  let closed = false;
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* said by the first write */ }

  const next = () => { last = Math.max(Date.now(), last + 1); return { at: last, upTo: changes, tmp: path.join(dir, `${base}${last}.tmp`) }; };
  const drop = (tmp) => { try { fs.unlinkSync(tmp); } catch { /* gone, or cleared at the next start */ } };
  function failed(err) {
    if (told) return;
    told = true;
    log(`${path.basename(file)} could not be written (${err.code || err.name}); it is tried again`);
  }
  /** Its name for a complete one. In one go, never handed to the disk's threads: two of those could end in the wrong order. */
  function swap(w) {
    if (w.upTo <= saved || (left && left.at > w.at)) { drop(w.tmp); return true; }   // a newer one was faster
    try { fs.renameSync(w.tmp, file); } catch (err) {
      if (left && left !== w) drop(left.tmp);
      left = err.code === 'ENOENT' ? null : w;   // ENOENT: the temporary file itself was taken away
      failed(err);
      return false;
    }
    if (left && left !== w) drop(left.tmp);
    left = null; saved = w.upTo; told = false;
    return true;
  }

  function write() {
    const w = next();
    let fd = null;
    try {
      fd = fs.openSync(w.tmp, 'w', 0o600);
      fs.writeFileSync(fd, text());
      fs.futimesSync(fd, new Date(w.at), new Date(w.at));
      fs.fsyncSync(fd);
      fs.closeSync(fd); fd = null;
    } catch (err) {
      if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ }
      drop(w.tmp);
      throw err;
    }
    return swap(w);
  }
  async function writeAside() {
    const w = next();
    const body = text();
    let to = null;
    try {
      to = await fs.promises.open(w.tmp, 'w', 0o600);
      await to.writeFile(body);
      await to.utimes(new Date(w.at), new Date(w.at));
      await to.sync();
      await to.close(); to = null;
    } catch (err) {
      if (to) await to.close().catch(() => {});
      drop(w.tmp);
      failed(err);
      return false;
    }
    return swap(w);
  }
  async function work(first) {
    if (busy || waiting) return;
    busy = true;
    for (let i = first; saved < changes; i++) {
      await (i ? nap(AGAIN_MS[Math.min(i, AGAIN_MS.length) - 1]) : null);
      if (saved === changes) break;
      // Complete already and nothing new since: only the name is missing.
      if (left && left.upTo === changes) { swap(left); continue; }
      if (await writeAside()) i = -1;
    }
    busy = false;
  }

  function now() {
    changes++;
    if (waiting) return;
    try { if (!write()) work(1); } catch (err) { failed(err); work(1); throw err; }
  }
  function later() { changes++; work(0); }
  function flush() {
    if (waiting && changes > saved) tryRead(5);
    if (waiting) return;
    for (let i = 0; i < 5 && saved < changes; i++) {
      if (i) pause(20 * i);
      try { if (left && left.upTo === changes) swap(left); else write(); } catch (err) { failed(err); }
    }
    // Held to the end. A Sentinel from before 1.25.3, which an update can go back to, reads only the file itself, so it
    // is written in place as well; the whole one beside it stays, should this be cut off.
    if (saved < changes && left && left.upTo === changes) try { fs.writeFileSync(file, text()); saved = changes; } catch { /* the one beside it counts */ }
  }
  process.on('exit', flush);

  const parse = (body) => { try { const v = JSON.parse(body); return whole(v) ? v : null; } catch { return null; } };
  const missing = (f) => { try { return f(); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } };
  /** The newest complete state on the disk. Throws when any file that could be it cannot be read now. */
  function look() {
    let value = null; let at = -1; let damaged = false; let newer = false;
    const body = missing(() => fs.readFileSync(file, 'utf8'));
    if (body !== null) {
      value = parse(body);
      if (value === null) damaged = true; else at = Math.round(fs.statSync(file).mtimeMs);
    }
    // `.tmp` alone is the name up to 1.25.2. Newer than the file and whole, it is the last change before Sentinel was
    // ended between writing it and the swap: taken, like one of ours.
    const beside = (missing(() => fs.readdirSync(dir)) || []).filter((n) => n.startsWith(base) && /^(\d+\.)?tmp$/.test(n.slice(base.length))).map((n) => path.join(dir, n));
    for (const tmp of beside) {
      const own = /\.(\d+)\.tmp$/.exec(tmp);
      const t = own ? Number(own[1]) : missing(() => Math.round(fs.statSync(tmp).mtimeMs));
      if (t === null || t <= at) continue;
      const v = parse(missing(() => fs.readFileSync(tmp, 'utf8')));   // not whole: cut off while it was written
      if (v !== null) { value = v; at = t; newer = true; }
    }
    return { value, at, newer, beside, damaged: damaged && value === null };
  }
  /** The first damaged one is kept for good, as the likeliest to hold what the person had; then only the latest. */
  function putAside() {
    const aside = file.replace(/\.json$/, '.damaged');
    fs.renameSync(file, fs.existsSync(`${aside}.json`) ? `${aside}.2.json` : `${aside}.json`);
  }
  function tryRead(times, late = true) {
    let found = null;
    for (let i = 0; i < times && !found; i++) {
      if (i) pause(50 * i);
      try { found = look(); if (found.damaged) putAside(); } catch (err) {
        found = null;
        if (i === times - 1 && !waiting.said) { waiting.said = true; log(`${path.basename(file)} cannot be read (${err.code || err.name}); it is asked for again, and nothing is saved until then`); }
      }
    }
    if (!found) return false;
    const { take, damaged, said } = waiting;
    waiting = null;
    last = Math.max(0, found.at);
    if (said) log(`${path.basename(file)} could be read now`);
    take(found.value, late);
    if (found.damaged) { log(`${path.basename(file)} was damaged; it was put aside and everything in it starts anew`); damaged(); }
    // The newest is given its name before the others go.
    if (found.newer || saved < changes) try { now(); } catch { /* tried again */ }
    if (saved === changes) found.beside.forEach(drop);
    heard.forEach((f) => f()); heard = [];
    return true;
  }
  /**
   * Gives the newest complete state to take(value or null, late): before this returns, or, `late`, once the file can be
   * read. `damaged`: told when nothing of it could be.
   */
  function read(take, damaged = () => {}) {
    waiting = { take, damaged };
    if (tryRead(5, false)) return;
    (async () => { for (let i = 1; waiting && !closed; i++) { await nap(AGAIN_MS[Math.min(i, AGAIN_MS.length - 2)]); if (waiting && !closed) tryRead(1); } })();
  }
  /** Settled once it has been read, or after `ms`. */
  const ready = (ms) => (waiting ? new Promise((r) => { heard.push(r); setTimeout(r, ms); }) : Promise.resolve());

  return { file, now, later, flush, read, ready, known: () => !waiting, close: () => { flush(); closed = true; process.removeListener('exit', flush); } };
}

module.exports = { keepFile };
