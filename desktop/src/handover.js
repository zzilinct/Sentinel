'use strict';
/**
 * When the companion has drawn its marks in the page in front, the app's own marks stand back: a mark inside the page
 * scrolls with it exactly, a mark on a window above it can only follow. Nothing else changes: the page is still read
 * and checked, and the island still counts.
 *
 * The companion says so every 2.5 s, signed with its own token, through the app's server (POST /api/v1/live/drawn). A
 * web page has no such token. What it says stands for TTL_MS and only for the same browser, the same kind of window and
 * the same address (compared as SHA-256, so no address is sent or kept). Switched off, crashed or gone, it falls silent
 * and the app's marks are back.
 *
 * Two profiles of one browser can show the same address, and only one may have the companion. A companion speaks only
 * while its own window has the focus, and what was said is forgotten as soon as another window is in front (or this
 * one moves): until the window in front speaks for itself, the app keeps its marks. Two marks for a moment, never none.
 */
const crypto = require('crypto');

const TTL_MS = 6000;
const WORST_FIRST = ['red', 'orange', 'yellow'];

/** An address as the companion hashes it (extension/src/background.js pageHash): without what follows #. */
function pageHash(url) {
  try { const u = new URL(url); u.hash = ''; return crypto.createHash('sha256').update(u.href).digest('hex'); } catch { return null; }
}

/**
 * `onChange(true)` when the app's marks are to stand back, `onChange(false)` when they are to show again. `level` is the
 * app's own Marks beside links setting, `levels` every choice there is, loudest first (masks.js LEVELS.marks).
 */
function create({ level, levels, onChange, now = () => performance.now() }) {
  let claim = null;      // the companion's last word: { page, browser, private, marks, level, at }
  let front = null;      // the page in front, or null
  let own = {};          // how many marks of each severity the app itself has on screen
  let back = false;
  let timer = null;
  const heard = {};      // the browsers a companion spoke from since the app started, for Settings, Browser add-on

  function covered() {
    if (!claim || !front || now() - claim.at >= TTL_MS) return false;
    if (claim.page !== front.page || claim.browser !== front.browser || claim.private !== front.private) return false;
    // Marks the companion was told to leave out would be missing here although this app was asked for them.
    if (levels.indexOf(claim.level) > levels.indexOf(level())) return false;
    // Never at the cost of a warning: the app keeps its marks where it flags more results than the companion does.
    let mine = 0, theirs = 0;
    for (const b of WORST_FIRST) { mine += own[b] || 0; theirs += claim.marks[b] || 0; if (mine > theirs) return false; }
    return true;
  }
  function update() {
    clearTimeout(timer);
    const is = covered();
    if (is) { timer = setTimeout(update, Math.max(1, TTL_MS - (now() - claim.at))); if (timer.unref) timer.unref(); }
    if (is !== back) { back = is; onChange(is); }
  }
  return {
    /** The companion's word, already checked by the server. */
    drawn(msg) { claim = { ...msg, at: now() }; heard[msg.browser] = true; update(); },
    /** Another browser window in front, or the same one moved (watch.js says both alike). */
    window() { claim = null; update(); },
    /** Another page in front, or none. */
    page(p) { front = p && p.url ? { page: pageHash(p.url), browser: p.browser, private: Boolean(p.private) } : null; own = {}; update(); },
    /** The app's own marks on screen, as watch.js publishes them. */
    // Not those read ahead of the view: nobody sees them, and the companion counts only what it has drawn.
    marks(list) { own = {}; for (const m of list) if (m.badge && !m.ahead) own[m.badge] = (own[m.badge] || 0) + 1; update(); },
    standingBack: () => back,
    heard: () => Object.keys(heard),
    update
  };
}

module.exports = { create, pageHash, TTL_MS };
