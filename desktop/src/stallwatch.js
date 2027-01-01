'use strict';
/**
 * For the end-to-end runs on a GitHub desktop alone (started by main.js when they ask for the marks' trace): when the main
 * process stands still for 0.3 s, what it was doing is written beside the trace (frames.txt.stalls.txt). A 5.9 s one in run
 * 53111751451 left no word of its cause in any log.
 *
 * The main process counts up ten times a second; a thread of its own sees the counting stop and asks Node's own debugger
 * for the stack. Code that runs on is stopped where it is. A call into Windows that does not return (a file, a process)
 * is told the moment it does, with the lines that made it. If nothing of ours ran at all, the next code to run is what
 * shows, so how long after the asking the stack came is written with it.
 */
const { Worker, isMainThread, workerData } = require('worker_threads');

const SILENT_MS = 300;

function start(trace) {
  const beat = new Int32Array(new SharedArrayBuffer(4));
  const w = new Worker(__filename, { workerData: { beat, file: `${trace}.stalls.txt` } });
  w.on('error', () => { /* best effort */ });
  w.unref();
  setInterval(() => Atomics.add(beat, 0, 1), 100).unref();
}

function watch({ beat, file }) {
  const fs = require('fs');
  const { Session } = require('inspector');
  const say = (text) => { try { fs.appendFileSync(file, `${text}\n`); } catch { /* best effort */ } };
  let last = -1, since = Date.now(), asked = 0, session = null;
  function ask() {
    asked = Date.now();
    session = new Session();
    session.connectToMainThread();
    session.on('Debugger.paused', ({ params }) => {
      const stack = params.callFrames.slice(0, 25).map((f) => `    ${f.functionName || '(no name)'} ${String(f.url).split(/[\\/]/).slice(-3).join('/')}:${f.location.lineNumber + 1}`);
      session.post('Debugger.resume');
      say(`${new Date(since).toISOString()} still for ${asked - since} ms; its stack, ${Date.now() - asked} ms after the asking:\n${stack.join('\n')}`);
    });
    session.post('Debugger.enable');
    session.post('Debugger.pause');
  }
  say(`${new Date().toISOString()} watching`);
  setInterval(() => {
    const now = Date.now(), n = Atomics.load(beat, 0);
    if (n !== last) {
      if (asked) { say(`${new Date(now).toISOString()} moving again after ${now - since} ms`); session.disconnect(); asked = 0; }
      last = n; since = now;
    } else if (!asked && now - since >= SILENT_MS) ask();
  }, 50);
}

if (isMainThread) module.exports = { start }; else watch(workerData);
