'use strict';
/*
 * A file the live masks need (a model, a studio), asked for again when its request fails or has not answered in
 * STALL_MS. Asked only once, a request that failed or never answered held that mask's build for as long as the page
 * was open, and the mask stayed on its still picture for good: run 50667808449's colours mask was not ready in 40 s on
 * one page load, while the same build was ready in about 3 s on each of 90 later loads (verify-web flip). A request
 * that is slow but still coming is not dropped: the next one is asked alongside it and the first to arrive is used.
 * After TRIES requests have failed, the promise fails and the still picture stays. Shared by mask3d.src.js and
 * tests/mask-again.test.js.
 */
const TRIES = 3;
const STALL_MS = 30000;

function again(load, stallMs = STALL_MS, waitMs = 1000) {
  return new Promise((resolve, reject) => {
    let asked = 0;
    let failed = 0;
    let timer = 0;
    const ask = () => {
      asked++;
      clearTimeout(timer);
      if (asked < TRIES) timer = setTimeout(ask, stallMs);
      Promise.resolve().then(load).then((v) => { clearTimeout(timer); resolve(v); }, (e) => {
        failed++;
        if (failed === TRIES) reject(e);
        // Every request so far has failed: the next after a short wait, longer each time.
        else if (failed === asked) { clearTimeout(timer); timer = setTimeout(ask, waitMs * failed); }
      });
    };
    ask();
  });
}

module.exports = { again, TRIES, STALL_MS };
