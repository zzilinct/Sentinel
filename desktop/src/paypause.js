'use strict';
/**
 * Pay pause: a last word before paying with gift cards or crypto. When live scanning is on a page that sells gift
 * cards or sends crypto (the scanner says which: server/lib/scan/paycheck.js payPage), and something scam-shaped
 * happened on this computer in the last hour, the shield's window says once, calmly, that no real company asks to be
 * paid this way. Never without such a sign, never a block, once per site for as long as Sentinel runs.
 *
 * The signs: a remote-control program the tech-support scam shield noticed (or one running now), a page live scanning
 * flagged, a chat warning, or the call check answering "Hang up". Only the kind of sign and its time are kept, in memory.
 *
 * At a bank or a payment site, where a visit is mostly an ordinary one, only the last of them counts: the call check said
 * "Hang up" and nothing came after it. Then the window asks whether someone on the phone said to move money (`askBank`).
 */
const HOUR = 60 * 60 * 1000;
const SIGNS = ['remote', 'page', 'chat', 'call'];

function create() {
  const signs = new Map();
  const shown = new Set();
  const banks = new Map();   // site -> when the bank question was asked there
  /** The latest sign in the last hour, or null. */
  const latestSign = (at) => {
    let sign = null;
    let latest = -Infinity;
    for (const [kind, t] of signs) if (at - t < HOUR && t > latest) { sign = kind; latest = t; }
    return sign;
  };
  return {
    /** Something scam-shaped happened: 'remote', 'page', 'chat' or 'call'. */
    sign(kind, at = Date.now()) { if (SIGNS.includes(kind)) signs.set(kind, at); },
    /**
     * A gift card or crypto page on this site. Returns { sign, again }: the latest sign in the last hour (or null), and
     * whether the pause was already shown here. Show it when sign && !again; that counts as shown.
     */
    ask(site, { at = Date.now(), remoteNow = false } = {}) {
      const sign = remoteNow ? 'remote' : latestSign(at);
      const key = String(site || '');
      const again = shown.has(key);
      if (sign && !again) {
        if (shown.size >= 500) shown.clear();
        shown.add(key);
      }
      return { sign, again };
    },
    /** A bank or payment site in front: is the question to be asked here? Once per site an hour; true counts as asked. */
    askBank(site, at = Date.now()) {
      if (latestSign(at) !== 'call' || at - banks.get(site) < HOUR) return false;
      banks.set(site, at);
      return true;
    },
    /** When the call check last answered "Hang up" (0: never), for Quick Assist (remoteguard.js). */
    callAt() { return signs.get('call') || 0; }
  };
}

/**
 * Before you pay, the calm card at a young shop's checkout: once per shop an hour, since a checkout is often several
 * pages and a young shop is mostly an honest one. Counted once the card has stood long enough to read. The shops are
 * kept in memory only, for that hour; every private window is 'private' (main.js escapeKey). The pause above never asks here.
 */
function notes(standMs = 3000) {
  const told = new Set();
  let standing = null;
  return {
    /** Is the card to be shown at this shop? */
    show(site) {
      if (told.has(site)) return false;
      clearTimeout(standing);
      standing = setTimeout(() => { told.add(site); setTimeout(() => told.delete(site), HOUR).unref(); }, standMs);
      standing.unref();
      return true;
    },
    /** The card went with its page or its browser: too soon to have been read, it is not counted. */
    gone() { clearTimeout(standing); }
  };
}

module.exports = { create, notes, HOUR };
