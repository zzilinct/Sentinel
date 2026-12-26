/**
 * Sentinel Companion - one set of marks (search results: serp.js, inbox lists: mail.js).
 *
 * The Windows app draws its marks on a window above the browser, which can only follow a scroll. The companion's are in
 * the page, so while they are here the app's stand back (desktop/src/handover.js). This says so every few seconds.
 * Silence, for any reason, brings the app's marks back, TTL_MS after the last word: marks that are to go for good
 * (switched off, or the companion taken out of the browser) stay until then, so no result is ever without one.
 */
(() => {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
  const BEAT_MS = 2500;
  const TTL_MS = 6000;      // desktop/src/handover.js
  let read = null;          // what is drawn now, { marks, level }, or null when something in view lacks its mark
  let timer = null;
  let clear = null;         // takes this script's marks out of the page
  let heard = false;        // did a worker that knows of the app ever take the word?
  let leaving = null;

  async function beat() {
    if (!timer || leaving) return;
    // Taken out of the browser, or replaced by a newer one: this script is all that is left, and its marks would stay.
    if (!ext.runtime || !ext.runtime.id) { stop(clear); clearInterval(timer); return; }
    if (document.visibilityState !== 'visible') return;
    const now = read();
    if (!now) return;
    let res = null;
    try { res = await ext.runtime.sendMessage({ type: 'marks-drawn', ...now }); } catch { /* the worker is restarting, or the companion is gone */ }
    if (res && res.ok && res.app !== false) heard = true;
    if (res && res.ok && res.app === false) { clearInterval(timer); timer = 0; }   // no Windows app to tell
  }
  // Back in front: the app forgets what was said when another window comes forward, so it is told at once, and once
  // more when it has surely noticed the change.
  const back = () => { beat(); setTimeout(beat, 1200); };

  /** Nothing more is said. The marks go (`fn`) once the app's are surely back; at once where no app was told. null: they stay after all. */
  function stop(fn) {
    clearTimeout(leaving);
    leaving = null;
    if (!fn) return;
    if (!timer || !heard) { fn(); return; }
    leaving = setTimeout(() => { leaving = null; fn(); }, TTL_MS + 500);
  }

  globalThis.SentinelHandover = {
    stop,
    /** Marks were just drawn: said once their entrance is over, and from then on again and again. */
    drawn(fn, clearFn) {
      clear = clearFn;
      if (timer === null) {
        read = fn;
        timer = setInterval(beat, BEAT_MS);
        window.addEventListener('focus', back);
        document.addEventListener('visibilitychange', back);
      }
      // And once more: a page that has just opened often has no address for the app yet, and it forgets what it heard
      // before it found the window again.
      setTimeout(beat, 180);
      setTimeout(beat, 1200);
    },
    /** Is this mark, which the caller made itself, still in the page and to be seen? */
    seen: (el) => Boolean(el && el.isConnected && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true, opacityProperty: true })))
  };
})();
