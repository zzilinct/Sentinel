'use strict';
/**
 * Download protection's file analysis, off the main thread (see downloads.js). Reading a download and looking through
 * it took long enough on the main thread to hold up everything else Sentinel does there: the live scanning overlay,
 * the tray, the window.
 *
 * workerData: { file, name, known, whole }. Posts back { report } or { error }.
 */
const { parentPort, workerData } = require('worker_threads');
const { scanPath } = require('../shared/filescan');

function localScan({ file, name, known, whole = false }) {
  // The outer file's verdict is never a verdict on its members. Return only
  // the bounded set of member digests to the local coordinator.
  const members = new Set();
  const report = scanPath(file, name, {
    whole,
    lookupHash: () => known || undefined,   // nothing is compared here: downloads.assess asks the list
    lookupEntryHash: (hash) => { members.add(hash); return null; }
  });
  if (members.size) report.memberHashes = [...members];
  return report;
}

if (parentPort && require.main === module) {
  try { parentPort.postMessage({ report: localScan(workerData) }); }
  catch (err) { parentPort.postMessage({ error: err && err.message ? err.message : String(err) }); }
}
module.exports = localScan;
