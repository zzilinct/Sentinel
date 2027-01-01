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
 */
const fs = require('fs');
const path = require('path');

const AGAIN_MS = [50, 200, 1000, 5000, 30000];
const HELD = ['EPERM', 'EACCES', 'EBUSY'];
const pause = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* asked again at once */ } };
const nap = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); });

/** `text`: gives what belongs in the file now. `log`: told once when it cannot be written, never what is in it. */
function keepFile(file, text, log = () => {}) {
  const dir = path.dirname(file);
  const base = `${path.basename(file)}.`;
  let changes = 0;             // how many changes were made, and how many of them are in the file itself
  let saved = 0;
  let last = 0;                // the time of the newest write
  let left = null;             // { tmp, at }: a complete newer state that could not take the file's name yet
  let busy = false;
  let told = false;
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
    if (busy) return;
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
    try { if (!write()) work(1); } catch (err) { failed(err); work(1); throw err; }
  }
  function later() { changes++; work(0); }
  function flush() {
    for (let i = 0; i < 5 && saved < changes; i++) {
      if (i) pause(20 * i);
      try { if (left && left.upTo === changes) swap(left); else write(); } catch (err) { failed(err); }
    }
  }
  process.on('exit', flush);

  /** The newest complete state on the disk, or null. Once, before anything is changed. */
  function read() {
    saved = changes; left = null;   // what was still waiting belongs to before
    let best = null; let bestAt = -1;
    for (let i = 0; i < 5; i++) {
      try { best = JSON.parse(fs.readFileSync(file, 'utf8')); bestAt = Math.round(fs.statSync(file).mtimeMs); } catch (err) {
        if (HELD.includes(err.code) && i < 4) { pause(50 * (i + 1)); continue; }   // everything it says is at stake
        if (err.code !== 'ENOENT') log(`${path.basename(file)} could not be read (${err.code || err.name})`);
      }
      break;
    }
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.startsWith(base) && /^\d+\.tmp$/.test(n.slice(base.length))); } catch { /* none */ }
    let newer = false;
    for (const n of names) {
      const at = Number(n.slice(base.length, -4));
      if (at > bestAt) try { best = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); bestAt = at; newer = true; } catch { /* cut off while it was written */ }
    }
    last = Math.max(0, bestAt);
    return { value: best, tidy: () => {
      // The newest is given its name before the others go.
      if (newer) try { now(); } catch { return; }
      if (saved === changes) for (const n of names) drop(path.join(dir, n));
    } };
  }

  return { file, now, later, flush, read, close: () => { flush(); process.removeListener('exit', flush); } };
}

module.exports = { keepFile };
