'use strict';
/**
 * "Check links I copy": many scams never reach a browser first. They arrive in a text message (shown on the
 * computer through Phone Link), a Discord or WhatsApp chat, a PDF. When the person copies a link anywhere, Sentinel
 * checks it the quick way and speaks up only if it is dangerous.
 *
 * What it reads: the clipboard's text, every 1.5 seconds, while this is switched on (it is off until the person
 * turns it on). Only a single web link is ever acted on; any other text is left alone, never sent, never kept. The
 * log records that a copied link was checked and how it came out, never the link itself.
 *
 * "Stop pasted commands" (the ClickFix shield) shares the same look at the clipboard, while a browser is open: a
 * command copied while a browser was in front that a fake "I am not a robot" page would want pasted into Windows
 * (see server/lib/scan/clickfix.js) is swapped for a harmless line, and the person can put it back in one click.
 * The same command copied in another program is only told about. The clipboard is read every half second while a
 * browser is in front, every 1.5 seconds otherwise. The command is judged here, on the computer: it is never sent,
 * logged or kept, except in memory for two minutes, for "Put it back".
 *
 * While Windows tells Sentinel of each clipboard change (browsers.js), the clipboard is opened only after one: opened on
 * the timer for nothing, it made other programs' copies fail now and then (8 of 600 in CI, 0 of 400 without the timer).
 *
 * "Wallet guard" shares it too: clipboard hijackers wait for a copied crypto address (or an IBAN) and put their own
 * in its place. When a copied address turns into a different one of the same kind within a few seconds, and no key
 * or mouse button was touched since (so the person did not copy again), Sentinel puts theirs back and tells them.
 * Addresses are never sent or logged.
 *
 * It also catches address poisoning, which needs no program on the computer: a scammer sends a tiny payment from an
 * address whose first and last characters match one the person really pays, and waits for them to copy it from their
 * history. For that, each crypto address copied is remembered for 30 days, in the app's own settings file: its kind,
 * its first 4 and last 4 characters and a scrambled code (salted HMAC) of the whole, never the address. A new address
 * of the same kind with the same ends but a different code gets one quiet note, once per pair. IBANs are not kept.
 */
// Loaded when the check starts, so the link rules can be tested without Electron. Electron's clipboard answers with a
// promise (it did not always): every read and write is awaited.
const clipboard = () => require('electron').clipboard;
const crypto = require('crypto');
const clickfix = require('../shared/clickfix');

const EVERY_MS = 1500;
// The shield looks more often while a browser is in front: from "copied" to "pasted into the Run box" is a few seconds.
const SHIELD_EVERY_MS = 500;
// Windows + R takes the front from the browser: a copy noticed this soon after the browser left still came from it.
const LEFT_MS = 2000;
const MAX_LENGTH = 2000;
const PUT_BACK_MS = 2 * 60 * 1000;

let timer = null;
let last = '';
let opts = null;
let held = null;              // { text, line, host, reason, at, until }: the command taken off the clipboard
let browserAt = 0;            // when a browser was last seen in front
let every = EVERY_MS;
let reads = 0;
let looks = 0;                // times the timer came round, whether or not the clipboard was opened
let changed = true;           // something was copied since the clipboard was last read, or that is not known
let looking = false;          // a look is under way
let again = false;            // a copy was finished during it
let empty = 0;                // reads in a row that gave no text
// Electron answers '' both for a clipboard without text (a picture) and for one another program holds just then; it never
// says which. So an empty answer is looked at again, this many times in all, then every ten seconds for a minute (a
// program can hold it that long), and then left until the next copy.
const EMPTY_READS = 6;
const EMPTY_AGAIN_MS = 10000;
const EMPTY_AGAIN = 6;
let emptyAt = Infinity;       // when to look again after that
const allowed = new Set();    // commands the person put back: not stopped again while Sentinel runs
let wallet = null;            // { kind, text, at, restores }: the address last copied, in memory only

// A swap comes within seconds of the copy. Read on the timer, the clipboard is read every half second for this long
// after an address. Heard as it changes, the same window applies: a clipper that waits a couple of seconds is caught
// too, and the person's own second copy is told apart by their key or mouse use in between, not by the time.
const WALLET_MS = 10 * 1000;
const LISTEN_MS = WALLET_MS;
// Keys and mouse used this long after the address was seen mean the person copied again (the copy's own key-up is earlier).
const TOUCH_MS = 300;
// A hijacker swaps again each time the clipboard changes: Sentinel puts the address back this many times, then stops.
const MAX_RESTORES = 3;
// Clipboards shared on purpose: a remote desktop session's.
const SHARED_CLIPBOARD = new Set(['rdpclip']);

/** What goes on the clipboard instead. Pasted into the Run box it is only words Windows cannot find. */
const stoppedLine = (host) => `Sentinel stopped a command copied from ${host || 'a web page'}. It could have taken over this computer.`;

/** A single web address and nothing else ("https://x.y/z", or "x.y/z" as people often copy them), or null. */
function linkIn(text) {
  const t = String(text || '').trim();
  if (!t || t.length > MAX_LENGTH || /\s/.test(t)) return null;
  // A bare "name.ending" counts only when the ending is not a file type: a copied file name ("report.pdf") is not a link.
  const bare = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.([a-z]{2,24})(\/\S*)?$/i.exec(t);
  const fileLike = bare && !bare[3] && /^(pdf|docx?|xlsx?|pptx?|txt|csv|rtf|png|jpe?g|gif|bmp|webp|svg|mp[34]|mov|avi|wav|zip|rar|7z|exe|msi|dll|bat|cmd|ps1|js|json|md|log|ini|cfg|iso|lnk)$/i.test(bare[2]);
  const candidate = /^https?:\/\//i.test(t) ? t : (bare && !fileLike ? `https://${t}` : null);
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const hex = n ? n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0') : '';
  return Buffer.concat([Buffer.alloc(/^1*/.exec(s)[0].length), Buffer.from(hex, 'hex')]);
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
/** Base58Check (Bitcoin, Litecoin, Tron): the payload when the checksum holds, else null. */
function base58check(s) {
  const b = base58(s);
  if (!b || b.length < 5) return null;
  const body = b.subarray(0, -4);
  return sha256(sha256(body)).subarray(0, 4).equals(b.subarray(-4)) ? body : null;
}
/** An IBAN's check digits hold (ISO 13616, mod 97). */
function ibanOk(t) {
  let rem = 0;
  for (const c of t.slice(4) + t.slice(0, 4)) for (const d of String(parseInt(c, 36))) rem = (rem * 10 + Number(d)) % 97;
  return rem === 1;
}

/**
 * The kind of wallet address the clipboard holds, alone: 'btc', 'ltc', 'evm' (Ethereum and the chains that share its
 * addresses), 'trx', 'sol', 'xmr' or 'iban'. null for anything else.
 */
function walletIn(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 120) return null;
  if (/^0x[0-9a-f]{40}$/i.test(t)) return 'evm';
  // ponytail: bech32 is matched by shape, not checksum; base58 ones are checksummed, so a Solana key is never taken for Bitcoin.
  if (/^bc1[02-9ac-hj-np-z]{11,71}$/i.test(t)) return 'btc';
  if (/^ltc1[02-9ac-hj-np-z]{11,71}$/i.test(t)) return 'ltc';
  if (/^[48][1-9A-HJ-NP-Za-km-z]{94}([1-9A-HJ-NP-Za-km-z]{11})?$/.test(t)) return 'xmr';
  if (/^[1-9A-HJ-NP-Za-km-z]{25,44}$/.test(t)) {
    const body = base58check(t);
    if (body && body.length === 21) return { 0x00: 'btc', 0x05: 'btc', 0x30: 'ltc', 0x32: 'ltc', 0x41: 'trx' }[body[0]] || null;
    if (t.length >= 32 && base58(t).length === 32) return 'sol';
    return null;
  }
  const iban = t.replace(/ /g, '').toUpperCase();
  if (/^[A-Z]{2}\d{2}( ?[A-Z0-9]{1,4})+$/i.test(t) && /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) && ibanOk(iban)) return 'iban';
  return null;
}

// Address poisoning: how long a copied address is remembered, how many at most, and how many characters of each end.
const SEEN_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SEEN = 300;
const ENDS = 4;

/**
 * The part of an address its wallet chose, without the start every address of that kind shares: 0x; bc1q, bc1p, ltc1q
 * (the name, the 1 and the version letter); the first character of a base58 one (1 or 3, L or M, T for Tron, 4 or 8
 * for Monero). Solana has no fixed start. Hex and bech32 ignore case, so they are lowered; base58 keeps it.
 */
function core(kind, text) {
  const t = text.trim();
  if (kind === 'evm') return t.slice(2).toLowerCase();
  if (/^(bc|ltc)1/i.test(t)) return t.toLowerCase().replace(/^(bc|ltc)1./, '');
  return kind === 'sol' ? t : t.slice(1);
}

const code = (salt, s) => crypto.createHmac('sha256', salt).update(s).digest('hex').slice(0, 32);

/**
 * A crypto address the person copied: remembered (its ends and code only), and compared with the ones copied in the
 * last 30 days. True when it shares both ends with a different one of the same kind, the first time for that pair.
 */
function recall(now) {
  if (!opts.memory || !now.kind || now.kind === 'iban') return false;
  const t = Date.now();
  const kept = opts.memory.read() || {};
  const m = {
    salt: kept.salt || crypto.randomBytes(16).toString('hex'),
    seen: (kept.seen || []).filter((e) => t - e.at < SEEN_MS),
    warned: (kept.warned || []).filter((e) => t - e.at < SEEN_MS)
  };
  const c = core(now.kind, now.text);
  const id = code(m.salt, `${now.kind}:${c}`);
  const mine = { k: now.kind, h: c.slice(0, ENDS), t: c.slice(-ENDS), id, at: t };
  const same = m.seen.find((e) => e.id === id);
  let warn = false;
  if (same) same.at = t;
  else {
    for (const e of m.seen) {
      if (e.k !== mine.k || e.h !== mine.h || e.t !== mine.t) continue;
      const pair = code(m.salt, [e.id, id].sort().join(':'));
      if (m.warned.some((w) => w.id === pair)) continue;
      m.warned.push({ id: pair, at: t });
      warn = true;
    }
    m.seen.push(mine);
  }
  m.seen = m.seen.slice(-MAX_SEEN);
  m.warned = m.warned.slice(-MAX_SEEN);
  opts.memory.write(m);
  return warn;
}

/**
 * A swap: `now` (an address of some kind at time `at`, with a key or the mouse last used at `inputAt`, written by
 * `owner`) replaced `before`, of the same kind, within `windowMs`, with nothing touched since `before` was seen.
 */
function isSwap(before, now, windowMs) {
  return Boolean(before && now.kind && before.kind === now.kind && before.text !== now.text && now.at - before.at <= windowMs &&
    now.inputAt <= before.at + TOUCH_MS && before.restores < MAX_RESTORES && !SHARED_CLIPBOARD.has(now.owner));
}

/**
 * The clipboard now holds `now` ({ kind, text, at, inputAt, owner }). When it swapped out the address just copied,
 * that address goes back. True when it did (or tried). `at` and `inputAt` are on one clock, whichever the caller has.
 */
async function judge(now, windowMs) {
  const before = wallet;
  // The same address again (or Sentinel's own write putting it back): still the one to guard, from now.
  if (before && now.text === before.text) { wallet = { ...before, at: now.at }; return false; }
  wallet = now.kind ? { kind: now.kind, text: now.text, at: now.at, restores: 0 } : null;
  if (!isSwap(before, now, windowMs)) {
    // Copied, not swapped in: remembered, and compared with the ones copied before. The clipboard is left alone.
    if (recall(now)) {
      if (opts.log) opts.log(`wallet address look-alike copied (${now.kind})`);
      if (opts.onWallet) opts.onWallet({ kind: now.kind, reason: 'lookalike' });
    }
    return false;
  }
  // Set before writing: the echo of Sentinel's own write must not look like a swap.
  wallet = { ...before, at: now.at, restores: before.restores + 1 };
  last = before.text;
  let putBack = true;
  try { await clipboard().writeText(before.text); } catch { putBack = false; }
  const program = now.owner && now.owner !== 'electron' && now.owner !== 'sentinel' ? now.owner : null;
  if (opts.log) opts.log(`wallet address swap caught (${now.kind})${program ? `, written by ${program}` : ''}${putBack ? '' : ', could not put it back'}`);
  if (opts.onWallet && before.restores === 0) opts.onWallet({ kind: now.kind, reason: 'swap', program, putBack });
  return true;
}

/** A clipboard change heard the moment it happened (browsers.js): { tick, idle, owner, text }, text only for an address. */
function heard(e) {
  empty = 0;
  emptyAt = Infinity;
  // No text on it: nothing to open it for. The next copy is new, whatever it says.
  changed = e.plain !== false;
  if (!changed) last = '';
  // Read now, when the helper says the copy is finished, and not at the timer's next round: that one could fall into the
  // middle of the next copy and make it fail. It also leaves less time to paste a command.
  // Heard during a look, it is read as soon as that one ends.
  else if (opts && timer && last !== null) { again = looking; tick().catch(() => {}); }
  if (!opts || !opts.wallets || !opts.wallets()) return;
  const text = String(e.text || '');
  judge({ kind: walletIn(text), text, at: e.tick, inputAt: e.tick - e.idle, owner: e.owner }, LISTEN_MS).catch(() => {});
}

/**
 * The fallback, while changes are not heard as they happen: the clipboard, read on the timer, holds `text`. Who wrote
 * it and when a key was last used are asked only when it could be a swap; not known, nothing is touched.
 */
async function guardWallet(text) {
  const kind = walletIn(text);
  if (kind) every = SHIELD_EVERY_MS;
  const at = Date.now();
  const now = { kind, text, at, inputAt: Infinity, owner: null };
  const before = wallet;
  if (kind && before && before.kind === kind && before.text !== text && at - before.at <= WALLET_MS) {
    const who = opts.clipOwner ? await opts.clipOwner().catch(() => null) : null;
    if (who && Number.isFinite(who.idle)) { now.inputAt = Date.now() - who.idle; now.owner = who.owner; }
  }
  return judge(now, WALLET_MS);
}

/**
 * Was the text just read copied in a browser? Yes while one is in front, or left the front a moment ago. When which
 * window is in front is not known (the helper that says is not running), any open browser counts, as before.
 */
function fromBrowser() {
  const front = opts.browserInFront ? opts.browserInFront() : undefined;
  if (front === undefined) return opts.browserOpen();
  if (front) browserAt = Date.now();
  return Date.now() - browserAt < LEFT_MS;
}

/** A command a page wanted pasted into Windows: stopped (taken off the clipboard) or told about. True when it was one. */
async function shield(text, browser) {
  if (!opts.commands() || allowed.has(text)) return false;
  const found = clickfix.classify(text);
  if (!found) return false;
  // Only a copy made in a browser is stopped, and only then is the page in front named. One from a terminal, an
  // editor or a password manager is the person's own: they are told, and the clipboard is left alone.
  const page = (browser && opts.page && opts.page()) || {};
  const action = browser ? clickfix.decide(found, page.badge) : 'tell';
  if (action === 'stop') {
    const line = stoppedLine(page.host);
    try { await clipboard().writeText(line); } catch { return true; }
    last = line;
    held = { text, line, host: page.host || null, reason: found.reason, at: Date.now(), until: Date.now() + PUT_BACK_MS };
  }
  if (opts.log) opts.log(`copied command ${action === 'stop' ? 'stopped' : 'flagged'}${browser ? '' : ' (copied in a program)'}: ${found.reason}`);
  if (opts.onCommand) opts.onCommand({ action, reason: found.reason, host: page.host || null, from: browser ? 'browser' : 'program' });
  return true;
}

/**
 * "Put it back": the command returns to the clipboard, and is left alone from now on. Answers { ok, why }: why is
 * 'gone' (more than two minutes, or nothing was stopped), 'newer' (something else was copied since, which is not
 * overwritten) or 'failed' (Windows did not let Sentinel write the clipboard). In the last two the command is still
 * left alone if the person copies it again.
 */
async function putBack() {
  if (!held || Date.now() > held.until) { held = null; return { ok: false, why: 'gone' }; }
  const h = held;
  held = null;
  allowed.add(h.text);
  let now = null;
  try { now = String(await clipboard().readText()); } catch { /* not readable: written anyway */ }
  if (now !== null && now !== h.line) return { ok: false, why: 'newer' };
  try { await clipboard().writeText(h.text); } catch { return { ok: false, why: 'failed' }; }
  last = h.text;
  return { ok: true };
}

/** The command held for "Put it back", without its text: { host, reason, at, until }, or null. */
function heldCommand() {
  if (held && Date.now() > held.until) held = null;
  return held ? { host: held.host, reason: held.reason, at: held.at, until: held.until } : null;
}

async function tick() {
  if (looking) return;
  looking = true;
  try {
    do {
      again = false;
      const url = await look();
      // Not waited for: the server can take its time, and a command copied meanwhile has to be seen.
      if (url) checkLink(url);
    } while (again);
  } finally { looking = false; }
}

/** One look at the clipboard. Answers the single link on it, when links are to be checked. */
async function look() {
  const links = opts.links();
  const shieldOn = opts.commands() && opts.browserOpen();
  const browser = shieldOn && fromBrowser();
  // While clipboard changes are heard as they happen, the timer has nothing to do for wallet guard.
  const wallets = Boolean(opts.wallets && opts.wallets()) && !(opts.listening && opts.listening());
  every = browser || (wallets && wallet && Date.now() - wallet.at < WALLET_MS) ? SHIELD_EVERY_MS : EVERY_MS;
  // The shield alone reads nothing while no browser is open: a command only comes from a page.
  if (!links && !shieldOn && !wallets) return;
  const hearing = Boolean(opts.listening && opts.listening());
  if (hearing && !changed && Date.now() < emptyAt) return;
  emptyAt = Infinity;
  // Set before reading, so a copy made meanwhile is read next time. Not heard, every look reads.
  changed = !hearing;
  let text = '';
  reads++;
  try { text = String(await clipboard().readText()); } catch { /* as good as empty */ }
  if (text) empty = 0;
  else if (++empty < EMPTY_READS) changed = true;
  else if (empty < EMPTY_READS + EMPTY_AGAIN) emptyAt = Date.now() + EMPTY_AGAIN_MS;
  if (text === last) return;
  last = text;
  if (held && Date.now() > held.until) held = null;
  if (wallets && await guardWallet(text)) return;
  if (shieldOn && await shield(text, browser)) return;
  return links ? linkIn(text) : null;
}

async function checkLink(url) {
  try {
    const { byUrl } = await opts.api('/api/v1/live/batch', { urls: [url], private: false, mode: 'fast', purpose: 'clipboard' });
    const v = byUrl && byUrl[url];
    const badge = v && v.overall ? v.overall.badge : null;
    if (opts.log) opts.log(`copied link checked: ${badge || 'clear'}`);
    if (v && (badge === 'red' || badge === 'orange')) opts.onDanger({ url, host: v.host, badge, label: v.overall.label, reason: (v.reasons && v.reasons[0] && v.reasons[0].text) || '' });
  } catch (err) {
    if (opts.log && err && err.status !== 401) opts.log(`copied link could not be checked: ${err.status || ''} ${err.code || err.message}`);
  }
}

/**
 * Started (or restarted) whenever a switch changes. options: api, log, links(), commands() and wallets() (the three
 * switches), clipOwner() (who wrote the clipboard, and ms since the last key or mouse use: { owner, idle }), listen(handler)
 * and listening() (clipboard changes heard as they happen, from the running-browsers helper), browserOpen(), browserInFront() (the browser in front, null for another program, undefined when not known),
 * page() (the page in front: { host, badge }), memory ({ read(), write(m) }: what the look-alike check keeps between
 * starts), onDanger (a dangerous link), onCommand (a command), onWallet (a swap, or reason 'lookalike').
 */
function start(options) {
  opts = options;
  stop();
  // Whatever is on the clipboard when this starts was copied before: it is not checked.
  last = null;
  wallet = null;
  changed = true;
  empty = 0;
  emptyAt = Infinity;
  // With wallet guard off, only that something was copied: no text is read for it.
  if (opts.listen) opts.listen(heard, Boolean(opts.wallets && opts.wallets()));
  Promise.resolve().then(() => clipboard().readText()).then((t) => { if (last === null) last = String(t); }, () => { if (last === null) last = ''; });
  const loop = async () => {
    looks++;
    if (last !== null) await tick().catch(() => {});
    if (opts !== options || !timer) return;
    timer = setTimeout(loop, every);
    timer.unref();
  };
  timer = setTimeout(loop, every);
  timer.unref();
}

function stop() {
  if (opts && opts.listen) opts.listen(null);
  if (timer) clearTimeout(timer);
  timer = null;
}

/** How often the clipboard is looked at now, how many times so far, and how many times it was read: for the end-to-end check. */
const status = () => ({ every, looks, reads, running: Boolean(timer), hearing: Boolean(opts && opts.listening && opts.listening()) });

module.exports = { start, stop, putBack, heldCommand, status, _test: { linkIn, stoppedLine, tick, walletIn, heard, core } };
