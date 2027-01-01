'use strict';
/**
 * For the end-to-end runs on a GitHub desktop alone (started by main.js when they ask for the marks' trace): when the main
 * process stands still for 0.3 s, what it was doing is written beside the trace (frames.txt.stalls.txt). A 5.9 s one in run
 * 53111751451 left no word of its cause in any log.
 *
 * The main process counts up seven times a second while there is something to trace; a thread of its own sees the counting stop and asks Node's own debugger
 * for the stack. Code that runs on is stopped where it is. A call into Windows that does not return (a file, a process)
 * is told the moment it does, with the lines that made it. If nothing of ours ran at all, the next code to run is what
 * shows, so how long after the asking the stack came is written with it.
 *
 * It runs while live-e2e measures what the app costs at rest, so the thread sleeps outside its event loop until something is
 * wrong, and five seconds after the last line of the trace both go down to once a second: there 1.3 s is the shortest that is seen.
 * With timers on both sides, 30 a second, a still page read 1.33% of one core where its limit is 1.15% (run 53131923889).
 */
const { Worker, isMainThread, workerData } = require('worker_threads');

const SILENT_MS = 300, BEAT_MS = 150, REST_MS = 1000;

function start(trace) {
  const beat = new Int32Array(new SharedArrayBuffer(8));   // the count, and how long until the next one
  beat[1] = BEAT_MS;
  const w = new Worker(__filename, { workerData: { beat, file: `${trace}.stalls.txt` } });
  w.on('error', () => { /* best effort */ });
  w.unref();
  let lineAt = Date.now(), timer = null;
  function count() {
    const next = Date.now() - lineAt < 5000 ? BEAT_MS : REST_MS;
    Atomics.add(beat, 0, 1);
    if (Atomics.exchange(beat, 1, next) !== next) Atomics.notify(beat, 1);
    timer = setTimeout(count, next);
    timer.unref();
  }
  count();
  require('./trace').onTrace(() => { lineAt = Date.now(); if (beat[1] === REST_MS) { clearTimeout(timer); count(); } });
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
  (function look() {
    while (!asked) {
      const every = Atomics.load(beat, 1);
      Atomics.wait(beat, 1, every, every);
      const now = Date.now(), n = Atomics.load(beat, 0);
      if (n !== last) { last = n; since = now; } else if (now - since >= (every === BEAT_MS ? 0 : every) + SILENT_MS) ask();
    }
    // The answer comes by way of this thread's events: they run until the main process counts again.
    const timer = setInterval(() => {
      if (Atomics.load(beat, 0) === last) return;
      clearInterval(timer);
      say(`${new Date().toISOString()} moving again after ${Date.now() - since} ms`);
      session.disconnect(); asked = 0; since = Date.now();
      look();
    }, 50);
  })();
}

if (isMainThread) module.exports = { start }; else watch(workerData);
