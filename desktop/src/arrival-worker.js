'use strict';
/**
 * The folder watches of arrival.js, off the main thread, and without Windows' recursive watch.
 *
 * Why: a recursive watch makes Windows report every change anywhere in the tree, and each report wakes the thread that
 * listens. For 3000 small files made on the Desktop one by one that cost 1.3 to 1.5 s of processor time on the test
 * runner (2 s in a worker), while the filter threw every one of them away (runs 46554870851, 46556597372, 46557996007:
 * the main thread's JavaScript was 99.9 % idle, one thread of it was busy; with the watches stopped the same files cost
 * nothing). So only the folder itself is watched. A change to a folder inside it (a zip being unpacked there) starts a
 * look: once it has been quiet for SETTLE_MS (at most MAX_WAIT_MS after it began), the folder is read, at most four
 * folders deep and BUDGET entries, and each program, installer or script created since the change began is passed on.
 * Nothing is read until a folder changed, and nothing is read on the main thread.
 *
 * What it does not see: a program written into a folder that is itself deeper than the watched one and already
 * existed, with nothing changing the watched folder's own entries (the unpacking of an archive into a fresh folder, or
 * a folder with new entries in it, is seen).
 *
 * Receives { op: 'open', dir, recursive } and { op: 'close', dir }. Posts { dir, name } for a change worth looking at,
 * and { dir, error: true } when a folder cannot be watched or its watch ended.
 */
const fs = require('fs');
const path = require('path');
const { parentPort, workerData } = require('worker_threads');
const { nestedAccepted, PROGRAM } = require('./arrival');

const SETTLE_MS = (workerData && workerData.settle) || 3000;
const MAX_WAIT_MS = 20000;
const BUDGET = 5000;       // entries read in one look
const MAX_DEPTH = 4;
const MAX_PENDING = 200;   // folders waiting to be looked at
const HIDDEN = /^(\.|node_modules$|\$RECYCLE\.BIN$)/i;

const watchers = new Map();   // folder -> { watcher, pending: Map name -> { first, timer }, queue, busy }
const seen = new Set();       // what was passed on, so a folder looked at twice does not say it twice

function close(dir) {
  const e = watchers.get(dir);
  watchers.delete(dir);
  if (!e) return;
  try { e.watcher.close(); } catch { /* closed */ }
  for (const p of e.pending.values()) clearTimeout(p.timer);
  e.pending.clear();
  e.queue.length = 0;
}

/** The programs, installers and scripts that appeared in folder `name` since `first` (a little before, for the clock). */
async function look(e, name, first) {
  const since = first - 2000;
  let budget = BUDGET;
  const stack = [[name, 0]];
  while (stack.length && budget > 0 && watchers.get(e.dir) === e) {
    const [rel, depth] = stack.pop();
    let items;
    try { items = await fs.promises.readdir(path.join(e.dir, rel), { withFileTypes: true }); } catch { continue; }   // a file, or gone
    for (const it of items) {
      if (--budget < 0) break;
      const r = `${rel}${path.sep}${it.name}`;
      if (it.isDirectory()) { if (depth < MAX_DEPTH && !HIDDEN.test(it.name)) stack.push([r, depth + 1]); continue; }
      if (!PROGRAM.test(it.name) || seen.has(r)) continue;
      // Created since the change began: an unpacked file keeps the time it had in the archive, but not its creation time.
      try { if ((await fs.promises.stat(path.join(e.dir, r))).birthtimeMs < since) continue; } catch { continue; }
      if (seen.size > 5000) seen.clear();
      seen.add(r);
      if (nestedAccepted(r)) parentPort.postMessage({ dir: e.dir, name: r });
    }
  }
}

async function drain(e) {
  if (e.busy) return;
  e.busy = true;
  try { while (e.queue.length) { const item = e.queue.shift(); await look(e, item.name, item.first); } } finally { e.busy = false; }
}

function changed(e, name) {
  const now = Date.now();
  let p = e.pending.get(name);
  if (!p) {
    if (e.pending.size >= MAX_PENDING) return;
    p = { first: now, timer: null };
    e.pending.set(name, p);
  }
  clearTimeout(p.timer);
  p.timer = setTimeout(() => {
    e.pending.delete(name);
    if (e.queue.length < MAX_PENDING) { e.queue.push({ name, first: p.first }); drain(e); }
  }, Math.max(0, Math.min(SETTLE_MS, p.first + MAX_WAIT_MS - now)));
}

function open(dir, recursive) {
  const e = { dir, watcher: null, pending: new Map(), queue: [], busy: false };
  const handler = (event, filename) => {
    if (!filename) return;
    const name = String(filename);
    parentPort.postMessage({ dir, name });
    if (recursive) changed(e, name);
  };
  try { e.watcher = fs.watch(dir, { persistent: true }, handler); } catch { return parentPort.postMessage({ dir, error: true }); }
  e.watcher.on('error', () => { close(dir); parentPort.postMessage({ dir, error: true }); });
  watchers.set(dir, e);
}

parentPort.on('message', (m) => { if (m.op === 'open') open(m.dir, m.recursive); else if (m.op === 'close') close(m.dir); });
