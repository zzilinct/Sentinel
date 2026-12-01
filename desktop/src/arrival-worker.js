'use strict';
/**
 * The folder watches of arrival.js, off the main thread: every change Windows reports in a watched folder wakes the
 * thread that listens, and in the app's main thread that cost 1.3 to 1.5 s of processor time for 3000 small files.
 * Here the name filter (arrival.js nestedAccepted) runs, and only names that pass it are passed on.
 *
 * Receives { op: 'open', dir, recursive } and { op: 'close', dir }. Posts { dir, name } for a change worth looking at,
 * and { dir, error: true } when a folder cannot be watched or its watch ended.
 */
const fs = require('fs');
const { parentPort } = require('worker_threads');
const { nestedAccepted } = require('./arrival');

const watchers = new Map();   // folder -> FSWatcher

function close(dir) {
  const w = watchers.get(dir);
  watchers.delete(dir);
  if (w) try { w.close(); } catch { /* closed */ }
}

function open(dir, recursive) {
  const handler = (event, filename) => {
    if (!filename) return;
    const name = String(filename);
    if (/[\\/]/.test(name) && !nestedAccepted(name)) return;
    parentPort.postMessage({ dir, name });
  };
  let watcher;
  try { watcher = fs.watch(dir, { persistent: true, recursive }, handler); } catch (err) {
    if (!recursive) return parentPort.postMessage({ dir, error: true });
    try { watcher = fs.watch(dir, { persistent: true }, handler); } catch { return parentPort.postMessage({ dir, error: true }); }   // a platform that cannot watch subfolders: this folder only
  }
  watcher.on('error', () => { close(dir); parentPort.postMessage({ dir, error: true }); });
  watchers.set(dir, watcher);
}

parentPort.on('message', (m) => { if (m.op === 'open') open(m.dir, m.recursive); else if (m.op === 'close') close(m.dir); });
