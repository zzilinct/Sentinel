'use strict';
/**
 * What the end-to-end runs on a GitHub desktop (scripts/live-e2e.ps1) ask the app to write down: how the marks moved
 * (SENTINEL_OVERLAY_TRACE) and what the reader saw (SENTINEL_LINK_DUMP). Nobody else sets these, and then nothing is written.
 *
 * One open stream per file. Until 1.25.0 every message opened, wrote and closed the file while the whole main process
 * waited: thousands of times in one scroll, and one slow answer from the disk is a stall the app itself never has.
 */
const fs = require('fs');

const open = new Map();
function write(file, text) {
  if (!file) return;
  let to = open.get(file);
  if (!to) {
    to = fs.createWriteStream(file, { flags: 'a' });
    to.on('error', () => { /* best effort */ });
    open.set(file, to);
  }
  to.write(`${text}\n`);
}

let told = () => {};
/** One line of how the marks moved. */
const trace = (line) => { told(); write(process.env.SENTINEL_OVERLAY_TRACE, line); };
/** One thing the reader saw. */
const dump = (row) => write(process.env.SENTINEL_LINK_DUMP, JSON.stringify(row));

module.exports = { trace, dump, onTrace: (f) => { told = f; } };
