'use strict';
/**
 * The app's log files (logs/app.log and logs/watch.log; the server's is server.js's own stream), written without making
 * the app wait. One line written the plain way once held everything for two seconds (run 53140720619: a busy disk), and
 * any virus scanner can do the same.
 *
 * A line is stamped by whoever says it and put in a queue; what has gathered for a file is added to it in one go, in
 * order, usually within a few milliseconds. When the disk does not answer, at most MOST characters are kept and one line
 * tells how many lines were left out. What could not be written is tried once more a moment later, then counted in the
 * same way. flush() writes all of it at once and waits for it: when the app quits or ends
 * itself, and before a line about a crash. A process ended from outside loses what was still in the queue.
 */
const fs = require('fs');
const path = require('path');

const MOST = 1024 * 1024;
const AGAIN_MS = 200;
let waiting = [];            // { file, text, cap, roll }
let size = 0;                // characters in `waiting`
let job = null;              // what is being written now: { ..., fd, until } once the write itself has been handed over
let pumping = false;
let direct = true;           // while the app is still loading, and once it has ended: no queue
const leftOut = new Map();   // file -> how many lines

/** `cap`: a file that has grown past it is emptied. `roll`: a file past it becomes .previous.log first. Never throws. */
function say(file, line, { cap, roll } = {}) {
  const text = `${line}\n`;
  if (direct) { put({ file, text, cap, roll }); return; }
  if (size + (job ? job.text.length : 0) + text.length > MOST) { leftOut.set(file, (leftOut.get(file) || 0) + 1); return; }
  add({ file, text, cap, roll });
  if (!pumping) pump();
}
function add(entry) { waiting.push(entry); size += entry.text.length; }
function tellLeftOut() {
  for (const [file, n] of leftOut) add({ file, text: `[${new Date().toISOString()}] # ${n} line${n === 1 ? ' was' : 's were'} left out here: the disk did not answer\n` });
  leftOut.clear();
}

/** Everything waiting for the file whose line is the oldest, as one piece. */
function take() {
  const mine = waiting.filter((w) => w.file === waiting[0].file);
  waiting = waiting.filter((w) => w.file !== mine[0].file);
  const text = mine.map((w) => w.text).join('');
  size -= text.length;
  return { file: mine[0].file, text, cap: mine.map((w) => w.cap).find(Boolean), roll: mine.map((w) => w.roll).find(Boolean), again: mine.some((w) => w.again) };
}

async function pump() {
  pumping = true;
  await null;   // the lines said in one go are written in one go
  while (waiting.length) {
    job = take();
    const missed = await write(job);
    const { file, text, cap, roll, again } = job;
    job = null;
    if (!missed) { tellLeftOut(); continue; }
    // Told once a line gets through: said now, that line would only be the next to fail.
    if (again || missed === 'begun') { leftOut.set(file, (leftOut.get(file) || 0) + text.split('\n').length - 1); continue; }
    waiting.unshift({ file, text, cap, roll, again: true });
    size += text.length;
    await new Promise((r) => setTimeout(r, AGAIN_MS));
  }
  pumping = false;
}

const previous = (file) => file.replace(/\.log$/, '.previous.log');

/** Says 'missed' when nothing of it was written, 'begun' when some of it may have been. */
async function write(j) {
  const disk = fs.promises;
  let to = null;
  try {
    await disk.mkdir(path.dirname(j.file), { recursive: true });
    if (j.roll) try { if ((await disk.stat(j.file)).size > j.roll) await disk.rename(j.file, previous(j.file)); } catch { /* no log yet */ }
    to = await disk.open(j.file, 'a');
    const bytes = Buffer.from(j.text);
    const until = (await to.stat()).size + bytes.length;
    if (j.done) return;   // flush() has written it
    Object.assign(j, { fd: to.fd, until });
    await to.write(bytes);
    j.done = true;
    if (j.cap && until > j.cap) await disk.writeFile(j.file, '');
  } catch { if (!j.done) return j.fd === undefined ? 'missed' : 'begun'; } finally {
    j.done = true;
    if (to) await to.close().catch(() => {});
  }
}

/** The plain way: on return it is in the file. */
function put({ file, text, cap, roll }) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (roll) try { if (fs.statSync(file).size > roll) fs.renameSync(file, previous(file)); } catch { /* no log yet */ }
    fs.appendFileSync(file, text);
    if (cap && fs.statSync(file).size > cap) fs.writeFileSync(file, '');
  } catch { /* logging must never break the app */ }
}

/** Write all that was said so far, now. What is being written is waited for (half a second at most) or taken over. */
function flush() {
  if (job && !job.done) {
    if (job.fd === undefined) { job.done = true; put(job); } else {
      const end = Date.now() + 500;
      const arrived = () => { try { return fs.fstatSync(job.fd).size >= job.until; } catch { return true; } };
      while (!arrived() && Date.now() < end) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } catch { /* asked again at once */ } }
    }
  }
  tellLeftOut();
  while (waiting.length) put(take());
}

/** What `f` says goes straight to the file. */
function plainly(f) { const was = direct; direct = true; try { f(); } finally { direct = was; } }

/** The app has loaded: from here on no line waits for the disk. */
function start() { direct = false; }
// Electron says this on every way out of its own: app.quit() and app.exit().
process.on('exit', () => { flush(); direct = true; });

module.exports = { say, flush, plainly, start, MOST };
