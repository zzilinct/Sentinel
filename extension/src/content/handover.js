/**
 * Sentinel Companion - one set of marks (search results: serp.js, inbox lists: mail.js).
 *
 * The Windows app draws its marks on a window above the browser, which can only follow a scroll. The companion's are in
 * the page, so while they are here the app's stand back (desktop/src/handover.js). This says so every few seconds.
 * Silence, for any reason, brings the app's marks back.
 */
(() => {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
  const BEAT_MS = 2500;
  let read = null;          // what is drawn now, { marks, level }, or null when something in view lacks its mark
  let timer = null;

  async function beat() {
    if (!timer || document.visibilityState !== 'visible') return;
    const now = read();
    if (!now) return;
    let res = null;
    try { res = await ext.runtime.sendMessage({ type: 'marks-drawn', ...now }); } catch { /* the worker is restarting, or the companion is gone */ }
    if (res && res.ok && res.app === false) { clearInterval(timer); timer = 0; }   // no Windows app to tell
  }
  // Back in front: the app forgets what was said when another window comes forward, so it is told at once, and once
  // more when it has surely noticed the change.
  const back = () => { beat(); setTimeout(beat, 1200); };

  globalThis.SentinelHandover = {
    /** Marks were just drawn: said once their entrance is over, and from then on again and again. */
    drawn(fn) {
      if (timer === null) {
        read = fn;
        timer = setInterval(beat, BEAT_MS);
        window.addEventListener('focus', back);
        document.addEventListener('visibilitychange', back);
      }
      setTimeout(beat, 180);
    },
    /** Is this mark, which the caller made itself, still in the page and to be seen? */
    seen: (el) => Boolean(el && el.isConnected && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true, opacityProperty: true })))
  };
})();
