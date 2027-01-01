'use strict';
/**
 * Is anyone there? Live scanning counts a minute only while someone is at the computer with a browser in front.
 *
 * Only the Windows app can say: its server (this process) asks the app that started it, over the channel between the
 * two. Anywhere else, or when no answer comes, a check counts as it always did.
 */
const ANSWER_MS = 500;
const waiting = new Map();
let port = null;
let last = 0;

/** True only when the app says that nobody is there. */
function nobodyThere() {
  const now = process.parentPort;
  if (!now || typeof now.on !== 'function') return Promise.resolve(false);
  if (port !== now) {
    port = now;
    port.on('message', ({ data }) => {
      if (data && data.type === 'there' && waiting.has(data.id)) waiting.get(data.id)(data.there === false);
    });
  }
  return new Promise((resolve) => {
    const id = ++last;
    const done = (away) => { clearTimeout(timer); waiting.delete(id); resolve(away); };
    const timer = setTimeout(() => done(false), ANSWER_MS);
    waiting.set(id, done);
    port.postMessage({ type: 'there', id });
  });
}

module.exports = { nobodyThere };
