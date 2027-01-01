/**
 * Sentinel Companion - service worker.
 *
 * Live protection: masks search results, checks pages as they load and marks
 * emails. Every plan has fast live scanning (Free has 15 minutes a week); the
 * server enforces plans and weekly live hours, and this worker mirrors that
 * state so the UI can explain what's happening.
 *
 * Plans with delicate scanning (Pro and up) get a second, researched pass: masks
 * appear instantly from the checklist, then upgrade once research finishes.
 */
import { ext, apiFetch, getSettings, setToken, siteUrl, recoverUrl, wantsConnectTab, COLORS, ApiError, keepLook, warns, levelsFrom, OLD_LEVEL_KEYS, DEFAULTS, reach, safeBase, APP_ORIGIN } from './lib/api.js';
import { BRAND } from './lib/brand.js';
import { listed, lookalike, linkSignal, listInfo } from './lib/engine.js';
import { recallList, refreshList } from './lib/device.js';
const Store = globalThis.SentinelStore;
// SentinelSay: the words of the warnings, shared with the block page, popup and settings.
import './lib/say.js';
import { PRESETS, MIN_LENGTH, KEEP, bankDomain, newSalt, hashPassword, sameHash, homeAccount, guardedHere, hashesOf } from './lib/pwalarm.js';

const TTL = { quick: 15 * 60 * 1000, research: 60 * 60 * 1000 };
const cache = new Map();                  // `${phase}|${url}` -> { verdict, at }
let account = { signedIn: false, user: null, plan: null, usage: null, checkedAt: 0 };
let live = { paused: null, resetsAt: 0, usedMinutes: 0, limitMinutes: 0 };
let intel = { hosts: new Map(), at: 0 };

/* --------------------------------------------------------------- helpers */

const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };

function cacheGet(phase, url) {
  const hit = cache.get(`${phase}|${url}`);
  if (hit && Date.now() - hit.at < TTL[phase]) return hit.verdict;
  return null;
}
function cacheSet(phase, url, verdict, isPrivate = false) {
  if (isPrivate) return;
  if (cache.size > 3000) cache.clear();
  cache.set(`${phase}|${url}`, { verdict, at: Date.now() });
  // A red answer closes the door on that one address until the browser closes. Never a private window's.
  if (verdict.overall && verdict.overall.badge === 'red') doorOnAddress(url);
}
/** A report, a "this is fine" or a new account: nothing the scanner said before still stands. */
function cacheReset() {
  cache.clear();
  doorOffAddresses();
}
/** A scanner verdict still cached for any page of this host (a search result, the page before a pushState), that `want`s. */
function cacheForHost(host, want = () => true) {
  if (!host) return null;
  for (const [key, hit] of cache) {
    const phase = key.slice(0, key.indexOf('|'));
    if (Date.now() - hit.at < TTL[phase] && hostOf(key.slice(phase.length + 1)) === host && want(hit.verdict)) return hit.verdict;
  }
  return null;
}
const isFlagged = (v) => Boolean(v && v.overall && (v.overall.badge === 'red' || v.overall.badge === 'orange'));

const features = () => (account.plan && account.plan.features) || {};
/** Fast live scanning is on every plan; delicate (liveScanning) from Pro up. */
const hasLive = () => Boolean(features().liveScanning || features().liveFast);
/** Delicate scanning only when it is chosen in Settings (and in the plan): it looks each site up with its registry. */
const delicateOn = (settings) => Boolean(features().liveScanning && features().liveResearch && settings.liveMode === 'delicate');
const liveMode = (settings) => (delicateOn(settings) ? 'delicate' : 'fast');
/**
 * Local signs, read here and never sent, that a site may not be what it seems: a raw IP address, a spelled-out
 * (punycode) name, a name and password inside the address, another address carried in the query (a redirect), or a
 * scanner verdict already flagging this site. Only then can the query help the check.
 */
function looksOff(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const host = u.hostname;
  return /^\d{1,3}(\.\d{1,3}){3}$|^\[/.test(host) || /(^|\.)xn--/.test(host) || Boolean(u.username || u.password)
    || /=(?:https?(?::|%3a)|www\.)/i.test(u.search) || Boolean(cacheForHost(hostOf(url), isFlagged));
}
/**
 * What of an address goes to the scanner: its site and path. The part after ? (a search, a sign-in link's token, an
 * email address) only when looksOff() says the site may not be what it seems, and never from a private window. The
 * part after # (read only by the page itself) never.
 */
const sendable = (url, isPrivate) => String(url).replace(!isPrivate && looksOff(url) ? /#.*$/ : /[?#].*$/, '');

function liveBlockReason() {
  if (!account.signedIn) return 'signed_out';
  if (!hasLive() || account.plan.modelLocked) return 'plan';
  if (live.paused === 'hours' && Date.now() < live.resetsAt) return 'hours';
  return null;
}

/** A null limit is uncapped; a limit of 0 means the mode is not in the plan. */
const timeLeft = (used, limit) => limit === null || (typeof limit === 'number' && (used || 0) < limit);

function noteLive(info) {
  if (!info) return;
  const fast = info.fast || null;
  // When delicate runs out the server falls back to fast, so live is only paused once both are used up.
  const left = timeLeft(info.usedMinutes, info.limitMinutes) || Boolean(fast && timeLeft(fast.usedMinutes, fast.limitMinutes));
  live = {
    ...live,
    usedMinutes: info.usedMinutes, limitMinutes: info.limitMinutes,
    fastUsedMinutes: fast ? fast.usedMinutes : 0, fastLimitMinutes: fast ? fast.limitMinutes : 0,
    resetsAt: info.resetsAt, paused: left ? null : 'hours'
  };
  ext.storage.local.set({ live });
}

function handleApiError(err) {
  if (err.code === 'live_hours_exhausted') {
    live = { ...live, paused: 'hours', resetsAt: err.extra.resetsAt || Date.now() + 3600e3, usedMinutes: err.extra.usedMinutes, limitMinutes: err.extra.limitMinutes };
    ext.storage.local.set({ live });
  }
  if (err.status === 401) { account = { signedIn: false, user: null, plan: null, usage: null, checkedAt: Date.now() }; setToken(null); }
}

/**
 * Instant verdict for confirmed hosts, from the locally cached threat lists: the small one the scanner serves (what the
 * door holds) and the large public one kept on this device (lib/device.js). No scanner is asked for either.
 */
function localVerdict(url) {
  const host = hostOf(url);
  if (!host) return null;
  // The site and every address under it, as the door's requestDomains matches them: the two must always agree.
  let threat = null;
  for (let h = host; h && !threat; h = h.includes('.') ? h.slice(h.indexOf('.') + 1) : '') threat = intel.hosts.get(h);
  threat = threat || listed(host);
  if (!threat) return null;
  const label = { scam: 'Confirmed scam', virus: 'Virus detected', malware: 'Malware detected' }[threat];
  const threats = { scam: null, virus: null, malware: null };
  threats[threat] = { level: 'confirmed', badge: 'red', label, score: 100, evidence: "Sentinel's confirmed threat list" };
  for (const t of Object.keys(threats)) if (!threats[t]) threats[t] = { level: 'safe', badge: null, label: 'No signs', score: 0 };
  return { ok: true, url, host, threats, overall: { level: 'confirmed', badge: 'red', label }, reasons: [{ id: 'K00', threat, text: `On Sentinel's confirmed ${threat} list` }], offline: true };
}

const NO_THREATS = () => ({ scam: { level: 'safe', badge: null, label: 'No signs', score: 0 }, virus: { level: 'safe', badge: null, label: 'No signs', score: 0 }, malware: { level: 'safe', badge: null, label: 'No signs', score: 0 } });
/**
 * An address that copies a well-known brand's (the scanner's own rule, run on this device): orange, never red, since a
 * copy is a likelihood and a list is evidence. The brand's real address is offered on the block page.
 */
function lookalikeVerdict(url) {
  const copy = lookalike(url);
  if (!copy) return null;
  const threats = NO_THREATS();
  threats.scam = { level: 'likely', badge: 'orange', label: 'Likely scam', score: 70, evidence: `Copies ${copy.brand}` };
  return { ok: true, url, host: copy.host, threats, overall: { level: 'likely', badge: 'orange', label: 'Likely scam' },
    reasons: [{ id: 'D01', threat: 'scam', text: `This address looks like ${copy.brand} but is not` }], realSite: { host: copy.brand, url: `https://${copy.brand}/` }, offline: true };
}
/** What this device can say about an address on no list that copies no brand: that it was checked here, and nothing more. */
function deviceClear(url) {
  return { ok: true, url, host: hostOf(url) || '', threats: NO_THREATS(), overall: { level: 'safe', badge: null, label: 'Checked on this device' }, reasons: [], device: true };
}

// The scanner may see the same shortened address for several links. Apply
// local cautions to each original separately, without modifying that shared
// result or sending a query, filename or recipient back to the scanner.
function withLinkSignal(url, verdict = null) {
  if (verdict?.overall?.badge || verdict?.override === 'allow' || verdict?.knowledge?.trusted) return verdict;
  const signal = linkSignal(url);
  if (!signal) return verdict;
  const { id, threat, points, text } = signal;
  const base = verdict?.ok ? verdict : deviceClear(sendable(url, true));
  const overall = { level: 'suspicious', badge: 'yellow', label: 'Suspicious' };
  return { ...base, overall, linkCaution: true, reasons: [{ id, threat, text }, ...(base.reasons || [])],
    threats: { ...base.threats, [threat]: { ...overall, score: points } } };
}

function deviceAnswer(url) {
  return localVerdict(url) || lookalikeVerdict(url) || withLinkSignal(url) || deviceClear(url);
}

/* ---------------------------------------------------------------- account */

async function connect() {
  // A signed-in browser session on the site can mint a token for this extension.
  try {
    const { token } = await apiFetch('/api/v1/auth/client-token', { method: 'POST', body: { client: 'extension' } });
    if (token) await setToken(token);
  } catch { /* not signed in on the site */ }
  return refreshAccount(true);
}

async function refreshAccount(force = false) {
  if (!force && Date.now() - account.checkedAt < 5 * 60 * 1000) return account;
  try {
    const data = await apiFetch('/api/v1/auth/me');
    account = { signedIn: true, user: data.user, plan: data.plan, usage: data.usage, week: data.week, checkedAt: Date.now() };
    const fast = data.usage.fastMinutes;
    noteLive({
      usedMinutes: data.usage.liveMinutes.used, limitMinutes: data.usage.liveMinutes.limit,
      fast: fast ? { usedMinutes: fast.used, limitMinutes: fast.limit } : null,
      resetsAt: data.week.resetsAt
    });
  } catch (err) {
    if (err.status === 401) account = { signedIn: false, user: null, plan: null, usage: null, checkedAt: Date.now() };
  }
  await ext.storage.local.set({ account });
  return account;
}

async function syncIntel() {
  if (!hasLive()) return;
  try {
    const data = await apiFetch('/api/v1/intel');
    intel = { hosts: hostMap(data.blocklist), at: Date.now() };
    await ext.storage.local.set({ intel: { hosts: data.blocklist, at: intel.at } });
    await syncDoor();
  } catch { /* keep the old list */ }
}
const hostMap = (rows) => new Map(rows.map((r) => [r.host.replace(/^www\./, ''), r.threat]));

/** A saved server address that may not be used (lib/api.js safeBase) is dropped. */
async function dropOldServer() {
  const { apiBase } = await Store.get(['apiBase']);
  if (apiBase && safeBase(apiBase) !== apiBase) await Store.remove(['apiBase']);
}

/** What this worker knew before it was stopped. Everything that reads the account or the list waits for this. */
async function recall() {
  await dropOldServer().catch(() => { /* never used meanwhile (safeBase); tried again at the next start */ });
  const stored = await ext.storage.local.get(['account', 'live', 'intel']);
  if (stored.account) account = { ...stored.account, checkedAt: 0 };
  if (stored.live) live = stored.live;
  if (stored.intel) intel = { hosts: hostMap(stored.intel.hosts), at: stored.intel.at };
  await recallList();
}
const recalled = recall();

async function restore() {
  await recalled;
  await refreshAccount(true);
  if (Date.now() - intel.at > 3600e3) syncIntel();
  refreshList();
}

/* ---------------------------------------------------------- the door */

// A site on the confirmed list never loads. The browser itself turns the navigation to the block page, before any
// request leaves, from one rule that holds the list: nothing runs per navigation, and it works with this worker
// stopped. Chrome (Manifest V3) has no way to hold a navigation while an extension thinks, and Firefox's would mean
// waiting for the scanner on every page, so an address nobody has answered for is never held: it opens, and if the
// scanner then flags it, the tab is taken to the block page (closeFlagged). A red answer from the scanner, for a
// search result or a link under the pointer, closes the door on that one address (never its whole site: one bad page
// on a shared host is not the host), in session rules gone when the browser closes.
const BLOCK_PAGE = 'src/block.html';
const blockUrl = (url, seen) => `${ext.runtime.getURL(BLOCK_PAGE)}${seen ? '?seen=1' : ''}#${url}`;
const DOOR_RULE = 1;
const DOOR_ADDRESSES = 200;
const dnr = () => ext.declarativeNetRequest || null;
const isLetThrough = (r, tabId, host) => r.action.type === 'allow' && (r.condition.tabIds || [])[0] === tabId && (host === undefined || (r.condition.requestDomains || [])[0] === host);
const addressFilter = (url) => `|${url}|`;
// One writer at a time: each rule's id comes from reading the rules there are.
const inDoorOrder = (step) => (dnr() ? inTabOrder('door', step) : Promise.resolve());
const nextId = (rules) => Math.max(1, ...rules.map((r) => r.id)) + 1;

async function syncDoor() {
  if (!dnr()) return;
  const { enabled, warnOnNavigate } = await getSettings();
  const hosts = enabled && warnOnNavigate && account.signedIn && hasLive() ? [...intel.hosts.keys()].filter((h) => /^[a-z0-9.-]+$/.test(h)) : [];
  const [now] = await dnr().getDynamicRules();
  if (String(now ? now.condition.requestDomains : '') === String(hosts)) return;
  const rule = { id: DOOR_RULE, priority: 1, action: { type: 'redirect', redirect: { regexSubstitution: `${blockUrl('')}\\0` } },
    condition: { regexFilter: '^https?://.*', requestDomains: hosts, resourceTypes: ['main_frame'] } };
  // A bad rule must not cost the rest of the worker: the page is still taken to the block page after it commits.
  await dnr().updateDynamicRules({ removeRuleIds: [DOOR_RULE], addRules: hosts.length ? [rule] : [] }).catch(() => {});
}

function doorOnAddress(url) {
  const clean = url.replace(/#.*$/, '');
  if (/[*^|]/.test(clean) || clean.length > 1800) return;   // the filter's own characters; such an address is caught after it commits
  inDoorOrder(async () => {
    const { enabled, warnOnNavigate } = await getSettings();
    if (!enabled || !warnOnNavigate) return;
    const rules = await dnr().getSessionRules();
    const doors = rules.filter((r) => r.action.type === 'redirect');
    if (doors.some((r) => r.condition.urlFilter === addressFilter(clean))) return;
    await dnr().updateSessionRules({ removeRuleIds: doors.length >= DOOR_ADDRESSES ? [doors[0].id] : [], addRules: [{ id: nextId(rules), priority: 1,
      action: { type: 'redirect', redirect: { url: blockUrl(clean) } }, condition: { urlFilter: addressFilter(clean), resourceTypes: ['main_frame'] } }] });
  });
}

/** Opens the door on these addresses again, or with none given on every one. */
const doorOffAddresses = (...urls) => inDoorOrder(async () => {
  const filters = urls.map((u) => addressFilter(u.replace(/#.*$/, '')));
  const rules = await dnr().getSessionRules();
  await dnr().updateSessionRules({ removeRuleIds: rules.filter((r) => r.action.type === 'redirect' && (!urls.length || filters.includes(r.condition.urlFilter))).map((r) => r.id) });
});
const doorOnFor = async (url) => Boolean(dnr()) && (await dnr().getSessionRules()).some((r) => r.condition.urlFilter === addressFilter(url.replace(/#.*$/, '')));

/** "Continue anyway", pressed by the person (warn-pass, block-pass) and never called otherwise: this tab may open this site until the tab closes. The rule is the only record of it. */
const letThrough = (tabId, url) => inDoorOrder(async () => {
  const host = hostOf(url);
  const rules = await dnr().getSessionRules();
  if (rules.some((r) => isLetThrough(r, tabId, host))) return;
  await dnr().updateSessionRules({ addRules: [{ id: nextId(rules), priority: 2, action: { type: 'allow' },
    condition: { requestDomains: [host], tabIds: [tabId], resourceTypes: ['main_frame'] } }] });
});
const isLetThroughHere = async (tabId, url) => Boolean(dnr()) && (await dnr().getSessionRules()).some((r) => isLetThrough(r, tabId, hostOf(url)));
const forgetTab = (tabId) => inDoorOrder(async () => {
  const gone = (await dnr().getSessionRules()).filter((r) => isLetThrough(r, tabId)).map((r) => r.id);
  if (gone.length) await dnr().updateSessionRules({ removeRuleIds: gone });
});

// Which page this worker closed in a tab, as a hash and in session storage only, until the tab closes: the block page
// says "flagged earlier" about it when the scanner cannot be asked again. The address alone (?seen=1) proves nothing.
const closedKey = (tabId) => `closed:${tabId}`;
const HID = 'hid ';   // before the hash: closed because the page kept taking a warning away (warn-hidden)
const closedHere = async (tabId, url, why = '') => (await sessionGet(closedKey(tabId))) === `${why}${await pageHash(url)}`;

/**
 * The page opened and then came back flagged. The tab goes to the block page, and the flagged page goes with it: its
 * scripts stop, what was in its boxes is gone, and Back does not return to it (location.replace, not a new entry).
 */
async function closeFlagged({ tabId, url }, hid = false) {
  // The scanner can take seconds, and the person may have moved on meanwhile.
  const tab = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
  if (!tab || hostOf(tab.url || '') !== hostOf(url)) return;
  const to = blockUrl(url, true);
  await sessionSet(closedKey(tabId), `${hid ? HID : ''}${await pageHash(url)}`);
  try {
    await ext.scripting.executeScript({ target: { tabId, frameIds: [0] }, injectImmediately: true, func: (where) => location.replace(where), args: [to] });
    // Run in the page, that one can come to nothing. Still there after a moment: the browser takes the tab instead.
    setTimeout(async () => {
      const now = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
      if (now && now.url === tab.url) Promise.resolve(ext.tabs.update(tabId, { url: to })).catch(() => {});
    }, 1500);
  } catch {
    await Promise.resolve(ext.tabs.update(tabId, { url: to })).catch(() => {});
  }
}

/* --------------------------------------------------------------- scanning */

// `hints`: a hovered link's words, by address (never from a private window). A verdict with words is kept apart from
// the one without: the words can add a warning (the scanner's X02).
async function liveBatch(urls, phase, isPrivate = false, hints = null) {
  // Signed out, out of weekly minutes or on a plan without live checks there is no scanner to ask: this device's lists
  // and rules answer, the same for all three, and say that they are all that did. No minute is spent.
  const alone = Boolean(liveBlockReason());
  const settings = await getSettings();
  // The second pass is the scanner's only: this device's answer must not take the place of what the scanner said first.
  if (phase === 'research' && (alone || !delicateOn(settings))) return { locked: 'fast', verdicts: {} };

  const keyOf = (url) => (hints && hints[url] ? `${url}\n${hints[url].text || ''}\n${JSON.stringify(hints[url].facts || '')}` : url);
  const out = {};
  const pending = [];
  for (const url of urls) {
    // A listed site or a copy of a brand is answered here and final: nothing about it is sent.
    const cached = (!isPrivate && cacheGet(phase, keyOf(url))) || (phase === 'quick' ? localVerdict(url) || lookalikeVerdict(url) : null);
    if (cached) out[url] = cached;
    else pending.push(url);
  }
  let device = alone;
  if (alone) {
    for (const url of pending) out[url] = deviceAnswer(url);
  } else if (pending.length) {
    try {
      // Plans without delicate ask for fast outright: once Free's fast minutes are used up, a
      // delicate request would come back as plan_required instead of live_hours_exhausted.
      const mode = liveMode(settings);
      // Each address goes as sendable() trims it; its answer comes back to every address it stands for.
      // A hovered link's words go keyed by the trimmed address the scanner sees.
      const asked = new Map();
      const sentHints = {};
      for (const url of pending) {
        const s = sendable(url, isPrivate);
        asked.set(s, [...(asked.get(s) || []), url]);
        if (hints && hints[url] && !isPrivate) sentHints[s] = hints[url];
      }
      const withHints = Object.keys(sentHints).length ? { hints: sentHints } : {};
      const data = await apiFetch('/api/v1/live/batch', { method: 'POST', body: { urls: [...asked.keys()], mode, quick: phase !== 'research', private: isPrivate, ...withHints }, timeout: phase === 'research' ? 90000 : 20000 });
      noteLive(data.live);
      for (const [sent, verdict] of Object.entries(data.byUrl)) {
        for (const url of asked.get(sent) || []) {
          out[url] = withLinkSignal(url, verdict);
          if (verdict.ok) cacheSet(phase, keyOf(url), out[url], isPrivate);
        }
      }
    } catch (err) {
      handleApiError(err);
      // The scanner could not be reached, or the minutes ran out with this question: what this device knows is all there
      // is, and the answer says so (never cached).
      if (err.code === 'offline' || err.code === 'live_hours_exhausted') { device = true; if (phase === 'quick') for (const url of pending) out[url] = deviceAnswer(url); }
    }
  }
  return { verdicts: out, device };
}

// Remember only which tab has a local badge, never the private address.
const linkBadges = new Set();
async function paint(tabId, verdict) {
  if (verdict?.linkCaution) linkBadges.add(tabId);
  else linkBadges.delete(tabId);
  const badge = verdict && verdict.overall && verdict.overall.badge;
  try {
    await ext.action.setBadgeText({ tabId, text: badge ? (badge === 'red' ? '!' : '?') : '' });
    if (badge) await ext.action.setBadgeBackgroundColor({ tabId, color: COLORS[badge] });
    // The title stays on the tab when this worker is stopped: the popup reads the last answer from it.
    await ext.action.setTitle({ tabId, title: badge ? `Sentinel: ${verdict.overall.label}` : verdict && verdict.overall ? NO_SIGNS : 'Sentinel' });
  } catch { /* tab closed */ }
}
const NO_SIGNS = 'Sentinel: No warning signs';

// "Did you type anything?" steps for one tab, one after another. Leaving a flagged page (onCommitted) and the next
// page finishing (onCompleted) are separate listeners; a fast page finished first, still looked flagged, and the
// question was lost.
const typedOrder = new Map();
function inTabOrder(tabId, step) {
  const next = (typedOrder.get(tabId) || Promise.resolve()).then(step).catch(() => {});
  typedOrder.set(tabId, next);
  return next;
}

async function onNavigate(details) {
  if (details.frameId !== 0) return;
  await inTabOrder(details.tabId, () => typedNavigated(details.tabId, details.url));
  if (!/^https?:/i.test(details.url)) return;
  await recalled;
  const settings = await getSettings();
  const blocked = liveBlockReason();
  // Signed out or out of minutes, this device still answers for what it knows (its lists and look-alikes); only the
  // scanner is out of reach.
  if (!settings.enabled) return;
  // Sentinel's own site is never judged as a visit: its check page carries the address being checked in ?url=, and
  // a look-alike sign-in there reads as a forwarded one (U62). A local copy is not on the verified list to stop that.
  if (settings.apiBase && new URL(details.url).origin === new URL(settings.apiBase).origin) return;

  const tab = await ext.tabs.get(details.tabId).catch(() => null);
  const isPrivate = !tab || Boolean(tab.incognito);
  let verdict = localVerdict(details.url) || (!isPrivate && (cacheGet('research', details.url) || cacheGet('quick', details.url))) || lookalikeVerdict(details.url);
  if (!verdict && blocked) verdict = withLinkSignal(details.url);
  if (!verdict) {
    if (blocked) return;
    try {
      // Never the part after # (the page's own); from a private window not the query either, and nothing about it is kept.
      const data = await apiFetch('/api/v1/live/visit', { method: 'POST', body: { url: sendable(details.url, isPrivate), mode: liveMode(settings), private: isPrivate }, timeout: 30000 });
      noteLive(data.live);
      // Before you pay (server/lib/scan/paycheck.js): kept with the verdict, for a checkout opened again on a later visit.
      verdict = data.pay ? { ...data.verdict, pay: data.pay } : data.verdict;
      if (data.paypage) verdict = { ...verdict, paypage: data.paypage };
      verdict = withLinkSignal(details.url, verdict);
      cacheSet(delicateOn(settings) ? 'research' : 'quick', details.url, verdict, isPrivate);
    } catch (err) {
      handleApiError(err);
      verdict = withLinkSignal(details.url);
      if (!verdict) return;
    }
  }
  // A page that finished loading before its answer came is read now (the other way round, onCompleted reads it).
  if (suspect(verdict)) Promise.resolve(ext.tabs.get(details.tabId)).then((t) => t && t.status === 'complete' && pageShape(details.tabId, details.url, verdict)).catch(() => {});
  return afterVerdict(details, verdict, settings);
}

// Everything that follows a verdict for a page: the mark, the notes, the warning or the block.
async function afterVerdict(details, verdict, settings) {
  paint(details.tabId, verdict);
  // A shop's checkout whose address is young or unknown: a calm note in the corner, the same rules as the Windows app.
  if (verdict.pay && verdict.pay.text) payNote(details.tabId, details.url, String(verdict.pay.text)).catch(() => {});

  // Pop-up warnings (Settings) decide only whether an orange page is warned over; the rest follows every flagged page.
  const severe = verdict.overall && (verdict.overall.badge === 'red' || verdict.overall.badge === 'orange');
  // The page itself keeps that it is flagged, for as long as it is open: a later pay pause on it is declined there,
  // in a private window too, with nothing about the page kept here.
  if (isFlagged(verdict)) Promise.resolve(ext.tabs.sendMessage(details.tabId, { type: 'sentinel:flagged' }, { frameId: 0 })).catch(() => {});
  if (severe) await sessionSet('paySign', Date.now());
  if (severe && settings.warnOnNavigate && !(await isLetThroughHere(details.tabId, details.url))) {
    // Red is evidence: the page goes. Orange is a guess: it is warned over and kept, with whatever was typed in it.
    if (verdict.overall.badge === 'red') return closeFlagged(details);
    if (warns(settings.warningsLevel, 'orange')) await warnInPlace(details.tabId, verdict, settings);
  }
  if (severe) await typedFlagged(details.tabId, details.url);
  else if (verdict.paypage) await payPause(details.tabId, details.url, verdict.paypage);
  else await payLook(details.tabId, details.url);
}

/* ------------------------------------------------------------ page shape */

// A page already suspect (a free host, or scored 8 or more) is read once it has loaded: a password box, whether its form
// sends it to another site, a window-sized frame, and which protected brand its title names (content/pagefacts.js).
// Only those four facts go to the scanner, as a hint beside the address (checklist X03), never from a private window
// and never when the page shows none of them. The page's text, its title and what is typed in it are not read out.
const BADGE_RANK = [null, 'yellow', 'orange', 'red'];
const rankOf = (v) => BADGE_RANK.indexOf((v && v.overall && v.overall.badge) || null);
const suspect = (v) => Object.values((v && v.threats) || {}).some((t) => t && t.score >= 8);
const shapeRead = new Map();   // tab -> the address read there, so a page is read once however its answer and its load line up
async function pageShape(tabId, url, before) {
  if (shapeRead.get(tabId) === url) return;
  shapeRead.set(tabId, url);
  const tab = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
  if (!tab || tab.incognito || hostOf(tab.url || '') !== hostOf(url)) return;
  const settings = await getSettings();
  if (!settings.enabled || liveBlockReason()) return;
  let r = null;
  try { [{ result: r } = {}] = await ext.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['src/content/brandtokens.js', 'src/content/pagefacts.js'] }); } catch { return; }
  if (!r || !(r.password || r.crossForm || r.frame || r.brand)) return;
  const facts = { password: r.password === true, crossForm: r.crossForm === true, frame: r.frame === true, brand: typeof r.brand === 'string' ? r.brand : null };
  const { verdicts } = await liveBatch([url], 'quick', false, { [url]: { facts } });
  const v = verdicts && verdicts[url];
  if (!v || !v.ok || rankOf(v) <= rankOf(before)) return;
  await afterVerdict({ tabId, url }, v, settings);
}

/* ------------------------------------------------------------- pay pause */

// A page that sells gift cards or sends crypto (the scanner says which: server/lib/scan/paycheck.js payPage), within
// an hour of the companion warning about a page: a calm note in the corner, once per site, never a block. Kept in
// session storage only (gone when the browser closes): when the last warning was, and the sites already told, never a
// private window's. The Windows app also counts remote-control programs, chat warnings and the call check.
const PAUSE_HOUR = 60 * 60 * 1000;
async function payPause(tabId, url, kind) {
  const at = await sessionGet('paySign');
  if (!at || Date.now() - at > PAUSE_HOUR) return;
  const tab = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
  const key = `paused:${tab && tab.incognito ? 'private' : hostOf(url)}`;
  if (await sessionGet(key)) return;
  await sessionSet(key, 1);
  // A page the companion flagged declines it (guard.js): the site is not counted as told.
  const res = await Promise.resolve(ext.tabs.sendMessage(tabId, { type: 'sentinel:paypause', kind: kind === 'crypto' ? 'crypto' : 'gift' }, { frameId: 0 })).catch(() => null);
  if (res && res.flagged) await sessionSet(key, null);
}
/**
 * Before you pay: once a visit. A checkout is often several pages (address, delivery, payment), and a young shop is mostly
 * an honest one, so within the hour it is not said again there. Kept as the pause's sites are: in session storage only.
 */
async function payNote(tabId, url, text) {
  const tab = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
  const key = `paynote:${tab && tab.incognito ? 'private' : hostOf(url)}`;
  if (Date.now() - (await sessionGet(key) || 0) < PAUSE_HOUR) return;
  // Counted once it has stood there long enough to read (guard.js): on a page that sends the person straight on it has not.
  Promise.resolve(ext.tabs.sendMessage(tabId, { type: 'sentinel:pay', text })).then((res) => res && res.told && sessionSet(key, Date.now())).catch(() => {});
}
/**
 * An address that says nothing (a wallet's send dialog, a store's gift card page under a generic path): only within
 * the hour after a warning, and only on a site not yet paused, content/payread.js reads the page's title and labels in
 * the tab and answers 'gift' or 'crypto' (the 'paywords' handler). Nothing is read on any other page, nothing is sent.
 */
async function payLook(tabId, url) {
  if (!ext.scripting) return;
  const at = await sessionGet('paySign');
  if (!at || Date.now() - at > PAUSE_HOUR) return;
  const tab = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
  if (await sessionGet(`paused:${tab && tab.incognito ? 'private' : hostOf(url)}`)) return;
  Promise.resolve(ext.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['src/content/paywords.js', 'src/content/payread.js'] })).catch(() => {});
}

/**
 * The scanner's own verdict for a page the door or the list already stopped: for the real-site button, which the
 * cached list cannot name, and for an address the worker has forgotten since. Any verdict already cached for the site
 * is used as it is (one look-alike, one answer). When the scanner cannot be reached it is not asked again for a few
 * minutes: this device's own answer for a copy of a brand is all there is, or null.
 */
let scannerAway = 0;
const AWAY_WAIT = 5 * 60 * 1000;
async function realSiteFor(details) {
  const known = cacheGet('research', details.url) || cacheGet('quick', details.url)
    || cacheForHost(hostOf(details.url), (v) => v.realSite) || cacheForHost(hostOf(details.url));
  if (known) return known;
  // A site on the list kept on this device is answered there: its address is not sent to the scanner, and a copy of a brand names the
  // brand's real site from the same rule. Signed out or out of minutes there is no scanner to ask.
  if (liveBlockReason() || listed(hostOf(details.url))) return lookalikeVerdict(details.url);
  if (Date.now() - scannerAway < AWAY_WAIT) return lookalikeVerdict(details.url);
  try {
    const tab = await ext.tabs.get(details.tabId).catch(() => null);
    const isPrivate = Boolean(tab && tab.incognito);
    const settings = await getSettings();
    const data = await apiFetch('/api/v1/live/visit', { method: 'POST', body: { url: sendable(details.url, isPrivate), mode: liveMode(settings), private: isPrivate }, timeout: 8000 });
    noteLive(data.live);
    cacheSet(delicateOn(settings) ? 'research' : 'quick', details.url, data.verdict, isPrivate);
    return data.verdict;
  } catch (err) {
    handleApiError(err);
    if (err.code === 'offline') scannerAway = Date.now();
    return lookalikeVerdict(details.url);
  }
}

/* ------------------------------------------------- did you type anything? */

// A page flagged red or orange that has a password or card box (content/typed.js finds them by their type and labels,
// never what is in them). When its tab is closed or moves on to another site, one calm question asks, in the corner of
// the next page the person sees, whether they typed a password or card number there. Yes opens the recovery guide with
// that ticked; No closes it. Once per site. Kept in session storage only (gone when the browser closes), and never for
// a private window. The Windows app asks the same question for live scanning (desktop/src/typedcheck.js).
const typedKey = (tabId) => `typed:${tabId}`;
const TYPED_WAIT = 10 * 60 * 1000;   // a question nobody saw is dropped after this long
async function sessionGet(key) {
  if (!session()) return null;
  const got = await session().get(key);
  return (got && got[key]) || null;
}
const sessionSet = (key, value) => (session() ? (value ? session().set({ [key]: value }) : session().remove(key)) : null);
/** What the recovery guide ticks: 'password', 'card' or both. */
const typedHappened = (f) => [f.pw && 'password', f.card && 'card'].filter(Boolean).join(',');

async function typedFlagged(tabId, url) {
  const tab = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
  if (!session() || !tab || tab.incognito) return;
  const host = hostOf(url);
  const was = await sessionGet(typedKey(tabId));
  if (!was || was.host !== host) await sessionSet(typedKey(tabId), { host, pw: false, card: false });
  typedWatch(tabId);
}

/** Every frame of the flagged page looks for the boxes: a card box is often in a payment provider's frame. */
function typedWatch(tabId, frameId) {
  const msg = { type: 'sentinel:typed-watch' };
  Promise.resolve(frameId === undefined ? ext.tabs.sendMessage(tabId, msg) : ext.tabs.sendMessage(tabId, msg, { frameId })).catch(() => {});
}

/** The flagged page's tab went somewhere: another site means the page was left. */
async function typedNavigated(tabId, url) {
  const was = await sessionGet(typedKey(tabId));
  if (was && hostOf(url) !== was.host) await typedLeft(tabId, was);
}

async function typedLeft(tabId, was) {
  await sessionSet(typedKey(tabId), null);
  if (!was.pw && !was.card) return;
  const asked = (await sessionGet('typedAsked')) || [];
  if (asked.includes(was.host)) return;
  await sessionSet('typedAsked', [...asked, was.host].slice(-200));
  await sessionSet('typedAsk', { happened: typedHappened(was), site: was.host, at: Date.now() });
}

/** The question, on this tab's page if it is an ordinary page that is not itself a flagged one. */
async function typedDeliver(tabId) {
  const ask = await sessionGet('typedAsk');
  if (!ask) return;
  if (Date.now() - ask.at > TYPED_WAIT) { await sessionSet('typedAsk', null); return; }
  if (await sessionGet(typedKey(tabId))) return;
  const tab = await Promise.resolve(ext.tabs.get(tabId)).catch(() => null);
  if (!tab || tab.incognito || !/^https?:/i.test(tab.url || '')) return;
  const res = await Promise.resolve(ext.tabs.sendMessage(tabId, { type: 'sentinel:typed-ask', happened: ask.happened, site: ask.site }, { frameId: 0 })).catch(() => null);
  if (!res || !res.shown) return;
  await sessionSet('typedAsk', null);
  await sessionSet(`typedShown:${tabId}`, ask.happened);
}

/* --------------------------------------------------------- password alarm */

// See lib/pwalarm.js. Only hashes live here; a password reaches the worker in a message from this extension's own
// content script, is hashed, and is dropped.
async function pwState() {
  const { pwalarm } = await ext.storage.local.get('pwalarm');
  return pwalarm && pwalarm.accounts ? pwalarm : { accounts: {} };
}
// pwalarmOn tells every page's content script whether to ask this worker anything at all: 0 when nothing is
// protected, otherwise a stamp that changes on every save so open pages load the new lengths.
const pwOn = (state) => (Object.values(state.accounts).some((a) => a.on) ? Date.now() : 0);
const pwSave = (state) => ext.storage.local.set({ pwalarm: state, pwalarmOn: pwOn(state) });
const frameHost = (sender) => { try { return new URL(sender.url).hostname.toLowerCase(); } catch { return ''; } };

// What "I use this password here on purpose" may allow on a tab ({ id, host }), decided here, not by the page. Kept in
// session storage: this worker is stopped after about 30 seconds idle, and an in-memory map went with it.
const alarmKey = (tabId) => `pwAlarm:${tabId}`;
const session = () => ext.storage.session || null;
async function lastAlarmGet(tabId) {
  if (!session()) return null;
  const got = await session().get(alarmKey(tabId));
  return (got && got[alarmKey(tabId)]) || null;
}
const lastAlarmSet = (tabId, value) => (session() ? (value ? session().set({ [alarmKey(tabId)]: value }) : session().remove(alarmKey(tabId))) : null);
// The first password learned for an account is said once, quietly, in the tab it was learned in (see pw-told).
const tellKey = (tabId) => `pwTell:${tabId}`;

/** Settings messages come only from the extension's own pages (a content script's sender.url is its web page). */
function fromOptions(sender) {
  if (!sender.url || !sender.url.startsWith(ext.runtime.getURL(''))) throw new ApiError('Not allowed', 403, 'forbidden');
}
/** Page messages come only from a content script in a web page. */
function fromPage(sender) {
  if (!sender.tab || !/^https?:/i.test(sender.url || '')) throw new ApiError('Not allowed', 403, 'forbidden');
}
/** A manifest match pattern ("*://*.google.com/search*") against an address. */
function urlMatches(pattern, url) {
  const m = /^(\*|https?):\/\/(\*|\*\.[^/]+|[^/*]+)(\/.*)$/.exec(pattern);
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!m) return false;
  const scheme = u.protocol.slice(0, -1);
  if (m[1] === '*' ? !/^https?$/.test(scheme) : scheme !== m[1]) return false;
  const host = m[2].includes(':') ? u.host : u.hostname;
  if (m[2] !== '*' && (m[2].startsWith('*.') ? host !== m[2].slice(2) && !host.endsWith(m[2].slice(1)) : host !== m[2])) return false;
  return new RegExp(`^${m[3].split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(u.pathname + u.search);
}
/** Is this one of the pages the manifest gives any of these content scripts? */
const runsOn = (url, ...files) => (ext.runtime.getManifest().content_scripts || []).some((c) => (c.js || []).some((f) => files.some((x) => f.endsWith(`/${x}`))) &&
  (c.matches || []).some((p) => urlMatches(p, url)));
/** Messages only a given content script sends: from a web page that script runs on, as the manifest says. */
function fromScript(sender, ...files) {
  fromPage(sender);
  if (!runsOn(sender.url, ...files)) throw new ApiError('Not allowed', 403, 'forbidden');
}
/**
 * May anything of an email leave this browser? Only with email protection on, and where the browser has a question of
 * its own about it (Firefox), only while that is answered yes: switched on in another browser, the setting arrives
 * here without it.
 */
const mayMail = async (settings) => Boolean(settings.enabled && settings.emailProtection && (await Store.mayMail()));

/** What the options page shows: never the hashes. */
function pwList(state) {
  const accounts = Object.values(state.accounts).map((a) => ({
    id: a.id, name: a.name, on: Boolean(a.on), bank: Boolean(a.bank), learned: hashesOf(a).length > 0,
    learnedAt: a.since || a.learnedAt || null, home: (a.homes || [])[0] || null, allowed: a.allowed || []
  }));
  return { presets: PRESETS.map(({ id, name, homes }) => ({ id, name, home: homes[0] })), accounts };
}

/**
 * A tab's checks go one after another, and after the first 20 in ten minutes each waits a second: nobody types that many
 * passwords, and a page trying them out gets nowhere fast. Never refused, so the person's own is still caught.
 */
const PW_FREE = 20, PW_WAIT = 1000, PW_FORGET = 10 * 60 * 1000;
const pwAsked = new Map();   // tab -> { n, since }
function pwTurn(tabId) {
  let asked = pwAsked.get(tabId);
  if (!asked || Date.now() - asked.since > PW_FORGET) pwAsked.set(tabId, asked = { n: 0, since: Date.now() });
  return ++asked.n <= PW_FREE ? null : inTabOrder(`pw:${tabId}`, () => new Promise((resolve) => setTimeout(resolve, PW_WAIT)));
}

const pwHandlers = {
  async 'pw-list'(msg, sender) { fromOptions(sender); return pwList(await pwState()); },
  async 'pw-set'({ id, on }, sender) {
    fromOptions(sender);
    const state = await pwState();
    const preset = PRESETS.find((p) => p.id === id);
    if (on && preset && !state.accounts[id]) state.accounts[id] = { id, name: preset.name, homes: preset.homes, on: true, allowed: [] };
    else if (state.accounts[id]) state.accounts[id].on = Boolean(on);
    await pwSave(state);
    return pwList(state);
  },
  async 'pw-bank'({ domain }, sender) {
    fromOptions(sender);
    const host = bankDomain(domain);
    if (!host) throw new ApiError('Type your bank’s own address, like chase.com', 400, 'bad_domain');
    const state = await pwState();
    const id = `bank:${host}`;
    state.accounts[id] = state.accounts[id] || { id, name: host, homes: [host], on: true, bank: true, allowed: [] };
    state.accounts[id].on = true;
    await pwSave(state);
    return pwList(state);
  },
  async 'pw-forget'({ id }, sender) {
    fromOptions(sender);
    const state = await pwState();
    delete state.accounts[id];
    await pwSave(state);
    return pwList(state);
  },
  async 'pw-unallow'({ id, host }, sender) {
    fromOptions(sender);
    const state = await pwState();
    if (state.accounts[id]) state.accounts[id].allowed = (state.accounts[id].allowed || []).filter((h) => h !== host);
    await pwSave(state);
    return pwList(state);
  },
  /** For the content script: whether this is a sign-in site to learn from, and the lengths worth checking. */
  async 'pw-config'(msg, sender) {
    fromPage(sender);
    if (!(await Store.agreed())) return { learn: false, lengths: [], tell: null };
    const state = await pwState();
    const host = frameHost(sender);
    const tell = sender.frameId === 0 && session() ? (await session().get(tellKey(sender.tab.id)))[tellKey(sender.tab.id)] : null;
    return { learn: Boolean(homeAccount(state, host)), lengths: [...new Set(guardedHere(state, host).flatMap((a) => hashesOf(a).map((h) => h.length)))], tell: tell || null };
  },
  /** The page showed "Your ... password is now protected" long enough to be read: it is not said again. */
  async 'pw-told'(msg, sender) {
    fromPage(sender);
    if (session()) await session().remove(tellKey(sender.tab.id));
    return { told: true };
  },
  /**
   * A sign-in on the account's own site: keep the hash of what was typed. The last KEEP different passwords are kept,
   * so a second Google account, or a password changed lately, is protected too.
   */
  async 'pw-learn'({ password }, sender) {
    fromPage(sender);
    if (typeof password !== 'string' || password.length < MIN_LENGTH || password.length > 512 || !(await Store.agreed())) return { learned: false };
    const state = await pwState();
    const account = homeAccount(state, frameHost(sender));
    if (!account) return { learned: false };
    // Set before saving: the save makes this tab's page ask pw-config again, and that answer carries it.
    if (!hashesOf(account).length && session()) await session().set({ [tellKey(sender.tab.id)]: account.name });
    const kept = [];
    let same = null;
    for (const h of hashesOf(account)) {
      if (!same && h.length === password.length && sameHash(await hashPassword(password, h.salt), h.hash)) same = h;
      else kept.push(h);
    }
    const salt = same ? same.salt : newSalt();
    const fresh = same ? { ...same, at: Date.now() } : { salt, hash: await hashPassword(password, salt), length: password.length, at: Date.now() };
    account.hashes = [fresh, ...kept].slice(0, KEEP);
    account.since = account.since || account.learnedAt || Date.now();
    for (const old of ['salt', 'hash', 'length', 'learnedAt']) delete account[old];
    await pwSave(state);
    return { learned: true };
  },
  /** A password typed anywhere else: is it one of the protected ones? On a match, the top frame shows the alarm. */
  async 'pw-check'({ password }, sender) {
    fromPage(sender);
    await pwTurn(sender.tab.id);
    if (typeof password !== 'string' || password.length < MIN_LENGTH || password.length > 512 || !(await Store.agreed())) return { match: null };
    const state = await pwState();
    const host = frameHost(sender);
    for (const a of guardedHere(state, host)) {
      let match = false;
      for (const h of hashesOf(a)) {
        if (h.length === password.length && sameHash(await hashPassword(password, h.salt), h.hash)) { match = true; break; }
      }
      if (!match) continue;
      await lastAlarmSet(sender.tab.id, { id: a.id, host });
      const tabUrl = sender.tab.url || sender.url;
      const verdict = localVerdict(tabUrl) || cacheGet('research', tabUrl) || cacheGet('quick', tabUrl);
      const { apiBase } = await getSettings();
      const recover = recoverUrl(apiBase, 'password');
      Promise.resolve(ext.tabs.sendMessage(sender.tab.id, { type: 'sentinel:pw-alarm', name: a.name, host, bank: Boolean(a.bank), verdict: verdict || null, recover }, { frameId: 0 })).catch(() => {});
      return { match: { name: a.name } };
    }
    return { match: null };
  },
  /** "I use this password here on purpose", confirmed twice by the person: stop sounding the alarm for this account on that host. */
  async 'pw-allow'(msg, sender) {
    fromPage(sender);
    const alarm = await lastAlarmGet(sender.tab.id);
    if (!alarm) return { allowed: false };
    await lastAlarmSet(sender.tab.id, null);
    const state = await pwState();
    const a = state.accounts[alarm.id];
    if (!a) return { allowed: false };
    a.allowed = [...new Set([...(a.allowed || []), alarm.host])].slice(-50);
    await pwSave(state);
    return { allowed: true };
  }
};

/* --------------------------------------------------------------- messages */


/**
 * Origins this build recognises as Sentinel, taken from the manifest so the
 * list is exactly what the build was granted (the production build strips the
 * dev server from it).
 */
function sentinelOrigins() {
  const manifest = ext.runtime.getManifest();
  const connect = (manifest.content_scripts || []).find((c) => (c.js || []).some((f) => f.endsWith('connect.js')));
  const patterns = (connect && connect.matches) || [];
  return new Set(patterns.map((p) => new URL(p.replace(/\*$/, '')).origin));
}

/** Whether this browser is being looked after right now, as lib/say.js protection() takes it. */
const standing = async () => ({ ok: true, settings: await getSettings(), account, live, locked: liveBlockReason(), away: reach.away > 0, agreed: await Store.agreed(), device: listInfo(), siteAccess: await siteAccess() });

async function siteAccess() {
  try { return await ext.permissions.contains({ origins: ['<all_urls>'] }); } catch { return true; }
}

/**
 * A full scan of one link: the popup's button, and the right-click menu (which no web page can reach). With no mode named
 * the scanner gives the best the plan has, which on Pro and higher asks the registry and the DNS about the site. From a
 * private window it is always the fast one, without the part after ?, and nothing is kept.
 */
async function deepScan(url, isPrivate) {
  const body = isPrivate ? { url: sendable(url, true), mode: 'fast', private: true } : { url };
  const data = await apiFetch('/api/v1/scan/link', { method: 'POST', body, timeout: 90000 });
  account.usage = data.usage;
  return data;
}
/** This browser by the name the Windows app knows its program by. One that calls itself Chrome (Vivaldi) goes as Chrome, which then matches nothing. */
function browserName() {
  const brands = ((navigator.userAgentData && navigator.userAgentData.brands) || []).map((b) => b.brand).join('|');
  if (/Edge/.test(brands)) return 'msedge';
  if (/Opera/.test(brands)) return 'opera';
  if (/Brave/.test(brands)) return 'brave';
  return /Firefox\//.test(navigator.userAgent) ? 'firefox' : 'chrome';
}
/** An address as the Windows app hashes it (desktop/src/handover.js pageHash): without what follows #. */
async function pageHash(url) {
  const u = new URL(url);
  u.hash = '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(u.href));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The Windows app on this computer, asked for its look: its answer in a moment, or null without the app. */
async function appLook() {
  try {
    const res = await fetch(`${APP_ORIGIN}/api/v1/look`, { credentials: 'omit', signal: AbortSignal.timeout(1500) });
    return res.ok ? res : null;
  } catch { return null; }
}

/**
 * Where the companion's links to Sentinel lead (sign in, create an account, open Sentinel). Paired, the Sentinel that
 * paired it. Not yet paired, the Windows app on this computer when it answers, since the hosted site may not be live;
 * `live` false says neither is there, so nothing links to a site that would not open.
 */
async function home(apiBase) {
  if (apiBase !== DEFAULTS.apiBase) return { site: apiBase, live: true };
  if (await appLook()) return { site: APP_ORIGIN, live: true };
  return { site: apiBase, live: BRAND.launched === true };
}

const handlers = {
  async state(msg, sender) {
    fromOptions(sender);
    const settings = await getSettings();
    await refreshAccount();
    const { site, live: reachable } = account.signedIn ? { site: settings.apiBase, live: true } : await home(settings.apiBase);
    return { ...(await standing()), site, reachable, browser: globalThis.browser ? 'firefox' : 'chromium' };
  },
  /**
   * The look (light or dark, and the accent) for the companion's own pages, which ask as they open (lib/lookhere.js).
   * Three places choose it: the Windows app, asked here on this computer (an answer in a moment, or none without the
   * app); the account, whose answers lib/api.js keeps; and the companion's own settings (`change`). Each setting comes
   * from whichever chose it last (look.js merge). Kept for the marks on search pages; written only when it changed.
   */
  async look({ change }, sender) {
    fromOptions(sender);
    const L = globalThis.SentinelLook;
    const { look: kept } = await ext.storage.local.get('look');
    let rec = L.record(kept);
    // The app on this computer wins a tie: what it says is a choice, what was kept may only be the default.
    const res = await appLook();
    if (res) rec = L.merge(await res.json(), rec);
    if (change && typeof change === 'object') {
      const now = Date.now();
      for (const k of L.KEYS) if (k in change) rec = L.merge(rec, { [k]: change[k], at: { [k]: now } });
    }
    return { look: await keepLook(rec, kept && kept.rev) };
  },
  /** The answer on the settings page. A yes goes on where a fresh install would have: signing in. */
  async agree({ yes }, sender) {
    fromOptions(sender);
    await ext.storage.local.set({ agreed: yes === true ? Store.AGREED : 0 });
    if (yes === true && !account.signedIn) { await connect(); await welcome('install'); }
    return {};
  },
  async connect(msg, sender) { fromOptions(sender); return { account: await connect() }; },
  async 'set-token'({ token }, sender) {
    // Only accept tokens relayed from a Sentinel this build trusts: the hosted
    // site, the desktop app's embedded server, or (dev builds only) the dev server.
    const from = sender.tab && sender.tab.url ? new URL(sender.tab.url).origin : null;
    if (!from || !sentinelOrigins().has(from) || typeof token !== 'string' || token.length > 200) {
      throw new ApiError('Not allowed', 403, 'forbidden');
    }
    // Follow whichever Sentinel paired us, so pairing from the desktop app
    // makes the companion talk to that app's own server.
    await Store.set({ apiBase: from });
    await setToken(token);
    cacheReset();
    await refreshAccount(true);
    syncIntel();
    // The connect page says what is true now, in the popup's own words.
    const { title, line } = globalThis.SentinelSay.protection(await standing());
    return { account, said: { title, line } };
  },
  async 'live-batch'({ urls, phase = 'quick' }, sender) {
    fromScript(sender, 'serp.js', 'webchat.js');
    const settings = await getSettings();
    if (!settings.enabled) return { locked: 'disabled' };
    // A private window is protected like any other; the server keeps nothing about it.
    return liveBatch((urls || []).slice(0, 60), phase, Boolean(sender && sender.tab && sender.tab.incognito));
  },
  /**
   * The marks on this results page or inbox are drawn (content/handover.js, every few seconds while it is looked at):
   * the Windows app's own stand back. Only from the window in front: two profiles of one browser can show one address,
   * and the app cannot tell them apart, so a companion in a window behind says nothing. Only to the app on this
   * computer, and only when it paired this companion. Which page it is comes from the browser, never from the message,
   * and goes as a hash.
   */
  async 'marks-drawn'({ marks, level }, sender) {
    fromScript(sender, 'serp.js', 'mail.js');
    const { apiBase, enabled } = await getSettings();
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(apiBase)) return { app: false };
    if (!enabled || !account.signedIn || sender.frameId !== 0 || !sender.tab.active) return {};
    try {
      if (!(await ext.windows.get(sender.tab.windowId)).focused) return {};
      await apiFetch('/api/v1/live/drawn', { method: 'POST', timeout: 2000,
        body: { page: await pageHash(sender.tab.url), browser: browserName(), private: Boolean(sender.tab.incognito), marks, level } });
      return {};
    } catch (err) { return err.status === 404 ? { app: false } : {}; }   // 404: a server that is not the Windows app's, or an older app
  },
  /** A link the pointer rests on (content/hover.js): the cache and the threat list first, then the fast check when live scanning allows it. */
  async 'hover-check'({ url, text }, sender) {
    fromPage(sender);
    const settings = await getSettings();
    if (!settings.enabled) return { locked: 'disabled' };
    if (typeof url !== 'string' || url.length > 2048 || !/^https?:\/\//i.test(url)) return { verdict: null };
    // A link in an email is part of the email: without that permission this device alone answers for it.
    if (runsOn(sender.url, 'mail.js') && !(await mayMail(settings))) return { verdict: deviceAnswer(url) };
    const isPrivate = Boolean(sender.tab && sender.tab.incognito);
    // The link's words go along so the scanner can see a link that shows one site and opens another. Never from a
    // private window, never kept.
    const words = !isPrivate && typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    const key = words ? `${url}\n${words}` : url;
    const known = localVerdict(url) || (!isPrivate && (cacheGet('research', key) || cacheGet('quick', key)));
    if (known) return { verdict: known };
    const { verdicts, locked } = await liveBatch([url], 'quick', isPrivate, words ? { [url]: { text: words } } : null);
    return { verdict: (verdicts && verdicts[url]) || null, locked: locked || null };
  },
  /** Asked by content/mail.js before it reads a single message. */
  async 'may-mail'(msg, sender) {
    fromScript(sender, 'mail.js');
    return { may: await mayMail(await getSettings()) };
  },
  async 'live-email'({ emails }, sender) {
    fromScript(sender, 'mail.js');
    if (!(await mayMail(await getSettings()))) return { locked: 'disabled' };
    const blocked = liveBlockReason();
    if (blocked) return { locked: blocked };
    if (!features().emailLive) return { locked: 'plan' };
    try {
      const data = await apiFetch('/api/v1/live/email', { method: 'POST', body: { emails: (emails || []).slice(0, 50) }, timeout: 45000 });
      noteLive(data.live);
      return { results: data.results };
    } catch (err) {
      handleApiError(err);
      return { error: err.message, locked: err.code === 'live_hours_exhausted' ? 'hours' : null };
    }
  },
  /** What live scanning already said about the popup's page, from what this worker holds: nothing is scanned for it. */
  async 'page-verdict'({ url }, sender) {
    fromOptions(sender);
    if (typeof url !== 'string' || !/^https?:/i.test(url)) return { verdict: null };
    const known = localVerdict(url) || cacheGet('research', url) || cacheGet('quick', url);
    if (known || !(await getSettings()).enabled) return { verdict: known || null };
    return { verdict: lookalikeVerdict(url) || withLinkSignal(url) };
  },
  async 'deep-scan'({ url, private: isPrivate }, sender) {
    fromOptions(sender);
    return deepScan(url, isPrivate !== false);   // not told: treated as private
  },
  async report({ url, category }, sender) {
    // The block page; a search page (serp.js, about a result); or any page about itself (pwalarm.js).
    if (!String(sender.url || '').startsWith(ext.runtime.getURL(''))) {
      fromPage(sender);
      let own = false;
      try { own = new URL(url).hostname === new URL(sender.url).hostname; } catch { /* not an address */ }
      if (!own) fromScript(sender, 'serp.js');
    }
    const data = await apiFetch('/api/v1/report', { method: 'POST', body: { url, category } });
    cacheReset();
    return data;
  },
  async override({ url, action }, sender) {
    fromScript(sender, 'serp.js');
    const data = await apiFetch('/api/v1/sites/override', { method: 'POST', body: { url, action } });
    cacheReset();
    return data;
  },
  /**
   * The block page asks what to show for its address, which a web page could have written: nothing it says is believed.
   * A flagged address gets its verdict and the recovery guide; any other gets { pass: true } and the page moves on, with
   * its own door open again and nothing else allowed: what the site turns out to be later is still warned about.
   */
  async 'block-info'({ url, seen }, sender) {
    fromOptions(sender);
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { verdict: null, pass: false };
    const tabId = sender.tab.id;
    let verdict = localVerdict(url) || cacheGet('research', url) || cacheGet('quick', url) || await realSiteFor({ url, tabId });
    // The scanner cannot be asked again, and the worker has forgotten what it said: the door was closed for a reason.
    if (!verdict && ((seen === true && await closedHere(tabId, url)) || await doorOnFor(url))) verdict = { url, host: hostOf(url), threats: {}, reasons: [], overall: { badge: 'red', level: 'earlier', label: 'Flagged earlier' } };
    const to = (await inDoorOrder(() => askedAddress(tabId, url))) || url;   // after the note of what was asked for lands
    // Closed for taking a warning away: that is said, even where the scanner has nothing against the address (the password alarm).
    if (!isFlagged(verdict) && await closedHere(tabId, url, HID)) verdict = { url, host: hostOf(url), threats: {}, reasons: [{ text: 'This page kept taking Sentinel\'s warning away.' }], overall: { badge: 'orange', level: 'earlier', label: 'Flagged earlier' } };
    if (!isFlagged(verdict)) { await doorOffAddresses(url, to); return { verdict: null, pass: true, to }; }
    paint(tabId, verdict);
    await sessionSet('paySign', Date.now());
    const settings = await getSettings();
    if (verdict.overall.badge === 'red' && warns(settings.warningsLevel, 'red') && !sender.tab.active) {
      Promise.resolve(ext.notifications.create(`sentinel-${Date.now()}`, {
        type: 'basic',
        iconUrl: ext.runtime.getURL('icons/icon128.png'),
        title: `Sentinel: ${verdict.overall.label}`,
        message: `${verdict.host}: ${(verdict.reasons[0] && verdict.reasons[0].text) || 'Sentinel stopped this page in another tab.'}`,
        priority: 2
      })).catch(() => {});
    }
    return { verdict, recover: recoverUrl(settings.apiBase, globalThis.SentinelSay.page(verdict).threat === 'scam' ? '' : 'file'), plain: to !== url };
  },
  /** The cached list names no brand. The scanner may: the block page then offers the real site. */
  async 'block-real'({ url }, sender) {
    fromOptions(sender);
    const full = await realSiteFor({ url, tabId: sender.tab.id });
    return { realSite: (full && full.realSite) || null };
  },
  /** Continue anyway on the warning over a page: this tab may open this site until it closes. */
  async 'warn-pass'(msg, sender) {
    fromPage(sender);
    await letThrough(sender.tab.id, sender.tab.url);
    return { pass: true };
  },
  /** A warning over a page (the scanner's, or the password alarm) that the page would not leave up: the page is closed. */
  async 'warn-hidden'(msg, sender) {
    fromPage(sender);
    if (sender.frameId === 0) await closeFlagged({ tabId: sender.tab.id, url: sender.tab.url }, true);
    return {};
  },
  async 'block-pass'({ url }, sender) {
    fromOptions(sender);
    await letThrough(sender.tab.id, url);
    return { pass: true, to: (await inDoorOrder(() => askedAddress(sender.tab.id, url))) || url };
  },
  ...pwHandlers,
  /** content/typed.js found a password or card box on the flagged page in this tab, in the page or one of its frames. */
  async 'typed-fields'({ pw, card }, sender) {
    fromPage(sender);
    const was = await sessionGet(typedKey(sender.tab.id));
    if (!was || was.host !== hostOf(sender.tab.url || '')) return { kept: false };
    await sessionSet(typedKey(sender.tab.id), { ...was, pw: was.pw || pw === true, card: was.card || card === true });
    return { kept: true };
  },
  /** "Yes, I did": the recovery guide, with what the page asked for ticked (decided here, not by the page). */
  async 'typed-yes'(msg, sender) {
    fromPage(sender);
    const happened = await sessionGet(`typedShown:${sender.tab.id}`);
    if (!happened) return { opened: false };
    await sessionSet(`typedShown:${sender.tab.id}`, null);
    const { apiBase } = await getSettings();
    await ext.tabs.create({ url: recoverUrl(apiBase, happened) });
    return { opened: true };
  },
  /**
   * "Go to the real paypal.com" on the block page or in the popup: the tab goes to the real site the scanner named for
   * this page (brands.js, or one of the person's own sites), looked up here again, never an address from the page.
   */
  async 'real-site'({ url, tabId }, sender) {
    // From the warning over a page: that page's own address, never one it sends. Otherwise the block page or the popup.
    const fromWeb = Boolean(sender.tab && /^https?:/i.test(sender.url || ''));
    if (fromWeb) url = sender.tab.url; else fromOptions(sender);
    const tab = sender.tab ? sender.tab.id : tabId;
    // The scanner's verdict, not the cached list's (which names no brand). The worker may have been asleep since the
    // warning was drawn, its cache gone: then it is asked again.
    const verdict = await realSiteFor({ url, tabId: tab });
    const real = verdict && verdict.realSite && verdict.realSite.url;
    if (typeof real !== 'string' || !/^https:\/\/[a-z0-9.-]+\/$/.test(real)) return { opened: false };
    await ext.tabs.update(tab, { url: real });
    return { opened: true };
  },
  /** payread.js saw a gift card or crypto page by its wording: only the kind comes. A flagged page has its own warning. */
  async paywords(msg, sender) {
    fromPage(sender);
    if (msg.kind !== 'gift' && msg.kind !== 'crypto') return { ok: false };
    const url = sender.tab.url || sender.url;
    const verdict = localVerdict(url) || cacheGet('research', url) || cacheGet('quick', url);
    if (isFlagged(verdict) || cacheForHost(hostOf(url), isFlagged)) return { ok: false };
    await payPause(sender.tab.id, url, msg.kind);
    return { ok: true };
  },
  async 'typed-no'(msg, sender) {
    fromPage(sender);
    await sessionSet(`typedShown:${sender.tab.id}`, null);
    return { ok: true };
  },
  async 'sign-out'(msg, sender) {
    fromOptions(sender);
    try { await apiFetch('/api/v1/auth/logout', { method: 'POST', body: {} }); } catch { /* already signed out */ }
    await setToken(null);
    account = { signedIn: false, user: null, plan: null, usage: null, checkedAt: Date.now() };
    await ext.storage.local.set({ account });
    return { ok: true };
  },
  async refresh(msg, sender) {
    fromOptions(sender);
    cacheReset();
    await refreshAccount(true);
    await syncIntel();
    return { account };
  }
};

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only this extension's own pages and content scripts may talk to the worker.
  if (sender.id !== ext.runtime.id) return false;
  const handler = msg && Object.prototype.hasOwnProperty.call(handlers, msg.type) ? handlers[msg.type] : null;
  if (!handler) return false;
  recalled.then(() => handler(msg, sender))
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((err) => sendResponse({ ok: false, error: err.message, code: err.code, status: err.status, extra: err instanceof ApiError ? err.extra : undefined }));
  return true;
});

/** The web app hands over a token right after sign-in, or pings to show "protection active". */
if (ext.runtime.onMessageExternal) ext.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  const origin = sender.origin || (sender.url ? new URL(sender.url).origin : '');
  getSettings().then(async (settings) => {
    if (!settings.apiBase || origin !== new URL(settings.apiBase).origin) { sendResponse({ ok: false }); return; }
    if (msg && msg.type === 'sentinel:ping') {
      sendResponse({ ok: true, version: ext.runtime.getManifest().version, signedIn: account.signedIn });
      return;
    }
    if (msg && msg.type === 'sentinel:connect' && typeof msg.token === 'string' && msg.token.length < 200) {
      await setToken(msg.token);
      const acc = await refreshAccount(true);
      syncIntel();
      sendResponse({ ok: acc.signedIn });
      return;
    }
    sendResponse({ ok: false });
  });
  return true;
});

/* ----------------------------------------------------------------- wiring */

ext.runtime.onInstalled.addListener(async (details) => {
  try { ext.contextMenus.create({ id: 'sentinel-check-link', title: 'Scan this link with Sentinel', contexts: ['link'] }, () => void ext.runtime.lastError); } catch { /* already there */ }
  ext.alarms.create('sentinel:intel', { periodInMinutes: 60 });
  ext.alarms.create('sentinel:account', { periodInMinutes: 15 });
  // The older mask and notification settings, once, in the words Settings uses now (lib/api.js levelsFrom).
  try {
    const old = await Store.get(OLD_LEVEL_KEYS);
    if (old && Object.keys(old).length) { await Store.set(levelsFrom(old)); await Store.remove(OLD_LEVEL_KEYS); }
  } catch { /* kept as it was; tried again at the next update */ }
  // Email protection used to be on unless switched off; now it is off until switched on. Once, on the first update
  // since, someone who never chose either way is told in the popup (popup.js emailNote). A new install never is.
  try {
    const { emailDefaultOff } = await ext.storage.local.get('emailDefaultOff');
    if (!emailDefaultOff) {
      const chose = await Store.get(['emailProtection']);
      await ext.storage.local.set({ emailDefaultOff: true, ...(details.reason === 'update' && !('emailProtection' in chose) ? { emailNoteDue: true } : {}) });
    }
  } catch { /* asked again at the next update */ }
  await restore();
  if (await firefoxAsked(details)) await ext.storage.local.set({ agreed: Store.AGREED });
  // Not asked yet, on a first run or after an update to the version that asks: the settings page is the question.
  if (!(await Store.agreed())) {
    if (/^(install|update)$/.test(details.reason) && await notAnswered()) ext.runtime.openOptionsPage();
    return;
  }
  if (!account.signedIn) await connect();
  await welcome(details.reason);
});
/**
 * Did Firefox itself just ask the person about the data (its built-in question)? Only where Mozilla says it does: at an
 * ordinary first install, in Firefox 140 and later, on Android 142 and later (extensionworkshop.com, "Firefox built-in
 * data consent"). Loaded by hand from about:debugging everything is granted silently ("Test permission requests"), and
 * about a policy or another program putting it there Mozilla says nothing. In all of those Sentinel's own page asks.
 */
async function firefoxAsked({ reason, temporary }) {
  if (!Store.asksForData() || reason !== 'install' || temporary !== false) return false;
  try {
    const [{ name, version }, { os }, { installType }] = await Promise.all([ext.runtime.getBrowserInfo(), ext.runtime.getPlatformInfo(), ext.management.getSelf()]);
    return name === 'Firefox' && installType === 'normal' && parseInt(version, 10) >= (os === 'android' ? 142 : 140);
  } catch { return false; }
}
async function welcome(reason) {
  if (!(await wantsConnectTab(reason, account.signedIn))) return;
  // Never a tab that would not open: with no Windows app here and no live site, the companion's own settings page
  // (packaged with it, nothing fetched) shows the install worked and says how to sign in.
  const { site, live: reachable } = await home((await getSettings()).apiBase);
  if (reachable) ext.tabs.create({ url: siteUrl(site, '/connect') });
  else ext.runtime.openOptionsPage();
}

/** Neither yes nor "Not now" yet. A "Not now" (0) is an answer: nothing asks again by itself, the popup says how. */
async function notAnswered() {
  if (await Store.agreed()) return false;
  return (await ext.storage.local.get('agreed')).agreed !== 0;
}
/** The button in the toolbar says that Sentinel waits for an answer, in every tab, until there is one. */
async function askBadge() {
  const waiting = await notAnswered();
  try {
    await ext.action.setBadgeText({ text: waiting ? 'Yes?' : '' });
    if (waiting) await ext.action.setBadgeBackgroundColor({ color: COLORS.yellow });
    await ext.action.setTitle({ title: waiting ? 'Sentinel is off until you say yes' : 'Sentinel' });
  } catch { /* the browser is closing */ }
}
notAnswered().then((waiting) => { if (waiting) askBadge(); });

ext.runtime.onStartup.addListener(restore);

// Allowed or taken back in the browser's own add-on settings: open mail pages cannot hear it, but they hear a write.
for (const change of ['onAdded', 'onRemoved']) {
  if (ext.permissions && ext.permissions[change]) ext.permissions[change].addListener(() => ext.storage.local.set({ permissionsAt: Date.now() }));
}

/*
 * Stop pasted commands: content/clipguard.js runs in the page's own world, where it cannot read the settings, so it
 * is registered here only while the switch is on (and is not in the manifest).
 */
const CLIPGUARD = {
  id: 'sentinel-clipguard',
  // alarm.page.js is alarm.js under another name (scripts/build-extension.js): a file already run in the frame in the
  // companion's world is not run again in the page's.
  js: ['src/content/clickfix.js', 'src/content/alarm.page.js', 'src/content/clipguard.js'],
  matches: ['http://*/*', 'https://*/*'],
  world: 'MAIN',
  allFrames: true,
  runAt: 'document_start'
};
async function syncClipGuard() {
  if (!ext.scripting || !ext.scripting.registerContentScripts) return;
  const { commandGuard } = await getSettings();
  const [old] = await ext.scripting.getRegisteredContentScripts({ ids: [CLIPGUARD.id] });
  let there = Boolean(old);
  try {
    // Registered by an earlier version with other files: register it again.
    if (old && String(old.js) !== String(CLIPGUARD.js)) { await ext.scripting.unregisterContentScripts({ ids: [CLIPGUARD.id] }); there = false; }
    if (commandGuard && !there) {
      // Frames a page opens on about:blank too, where the browser can do that.
      await Promise.resolve().then(() => ext.scripting.registerContentScripts([{ ...CLIPGUARD, matchOriginAsFallback: true }]))
        .catch(() => ext.scripting.registerContentScripts([CLIPGUARD]));
    }
    if (!commandGuard && there) await ext.scripting.unregisterContentScripts({ ids: [CLIPGUARD.id] });
  } catch { /* registered meanwhile by another start of this worker */ }
}
ext.storage.onChanged.addListener((changes, area) => {
  const set = Store.changed(changes, area, DEFAULTS) || {};
  if ('commandGuard' in set) syncClipGuard();
  if ('enabled' in set || 'warnOnNavigate' in set) { syncDoor(); doorOffAddresses(); }
  if (area === 'local' && changes.account) syncDoor();
  if (area === 'local' && changes.agreed) {
    askBadge(); syncClipGuard(); syncDoor(); doorOffAddresses(); refreshList();
    if (changes.agreed.newValue !== Store.AGREED) cacheReset();
    pwState().then((s) => ext.storage.local.set({ pwalarmOn: pwOn(s) }));   // open pages ask again what to watch for
  }
});
syncClipGuard();
// Pages wait for this flag before asking anything; set it once (a new stamp at every start would reload every page).
Promise.all([pwState(), ext.storage.local.get('pwalarmOn')]).then(([state, got]) => {
  const on = pwOn(state);
  if (!got || got.pwalarmOn === undefined || Boolean(got.pwalarmOn) !== Boolean(on)) ext.storage.local.set({ pwalarmOn: on });
});

ext.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'sentinel:intel') { syncIntel(); refreshList(); }
  if (alarm.name === 'sentinel:account') refreshAccount(true);
});

ext.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'sentinel-check-link' || !info.linkUrl) return;
  let title;
  let message;
  try {
    const { verdict, usage } = await deepScan(info.linkUrl, !tab || tab.incognito !== false);
    title = `Sentinel: ${verdict.overall.label}`;
    message = `${verdict.host}\n${verdict.reasons.slice(0, 2).map((r) => r.text).join('\n') || (verdict.pageOpened ? 'Nothing suspicious found.' : 'Nothing suspicious in its address. The page itself was not opened.')}\n${usage.linkScans.limit - usage.linkScans.used} scans left this week`;
    if (tab) paint(tab.id, verdict);
  } catch (err) {
    title = 'Sentinel could not scan that link';
    message = err.message;
  }
  Promise.resolve(ext.notifications.create({ type: 'basic', iconUrl: ext.runtime.getURL('icons/icon128.png'), title, message })).catch(() => {});
});

/**
 * A page that changes without loading (history.pushState or a #fragment, as most web apps and wallets do): the same
 * tab and the same site, so nothing new is asked of the scanner. A flagged page's boxes are looked for again, and any
 * other page gets the pay pause's rules again, within the hour after a warning as on a full load. Nothing more is read.
 */
async function onSameDocument(details) {
  if (details.frameId !== 0 || !/^https?:/i.test(details.url)) return;
  await recalled;
  const settings = await getSettings();
  const blocked = liveBlockReason();
  if (!settings.enabled) return;
  const flagged = await sessionGet(typedKey(details.tabId));
  if (flagged && flagged.host === hostOf(details.url)) { typedWatch(details.tabId); return; }
  const verdict = localVerdict(details.url) || cacheGet('research', details.url) || cacheGet('quick', details.url);
  // The new address was never scanned; the site's page before it may have been (a private window keeps no record).
  if (isFlagged(verdict) || cacheForHost(hostOf(details.url), isFlagged)) return;
  const caution = withLinkSignal(details.url, verdict);
  if (caution?.linkCaution || linkBadges.has(details.tabId)) await paint(details.tabId, caution);
  if (blocked) return;
  if (verdict && verdict.paypage) await payPause(details.tabId, details.url, verdict.paypage);
  else await payLook(details.tabId, details.url);
}

/**
 * The warning over a page that stays: the block page's own words (lib/say.js), drawn by content/guard.js. Sent again
 * when the page has loaded, in case its script was not listening yet; the page draws it once.
 */
function warnInPlace(tabId, verdict, settings) {
  const said = globalThis.SentinelSay.page(verdict);
  const message = { type: 'sentinel:warn', host: String(verdict.host || ''), recover: recoverUrl(settings.apiBase, said.threat === 'scam' ? '' : 'file'),
    said: { title: said.title, line: said.line, reason: said.reason, action: said.action, threat: said.threat, mask: said.mask } };
  return Promise.resolve(ext.tabs.sendMessage(tabId, message, { frameId: 0 })).catch(() => null);
}

// What the person asked for, for Continue anyway (askedAddress below). An address asked for on https stays https: someone
// who can break a site's https must not get the person onto plain http by Sentinel's hand. What was asked for is noted
// only for a site the door would stop, before the browser's switch (onBeforeNavigate, http addresses only), as a rule in
// the browser's session rules that matches nothing (a ping from that tab to that exact address): no storage holds it, a
// private window keeps it as well as any other, a stopped worker does not lose it, and it goes with the tab.
const askedRule = (r, tabId) => r.action.type === 'allow' && (r.condition.tabIds || [])[0] === tabId && String(r.condition.resourceTypes) === 'ping';
function askedFor(d) {
  if (d.frameId !== 0 || /[*^|]/.test(d.url) || d.url.length > 1800) return null;
  return inDoorOrder(async () => {
    await recalled;
    if (!(await Store.agreed())) return;
    if (!localVerdict(d.url) && !(await doorOnFor(d.url))) return;
    const rules = await dnr().getSessionRules();
    await dnr().updateSessionRules({ removeRuleIds: rules.filter((r) => askedRule(r, d.tabId)).map((r) => r.id),
      addRules: [{ id: nextId(rules), priority: 1, action: { type: 'allow' }, condition: { urlFilter: addressFilter(d.url), tabIds: [d.tabId], resourceTypes: ['ping'] } }] });
  });
}
const askedHttp = async (tabId, url) => Boolean(dnr()) && (await dnr().getSessionRules()).some((r) => askedRule(r, tabId) && r.condition.urlFilter === addressFilter(url));
/**
 * The address the person asked for, for Continue anyway: the block page holds the https one when the browser switched
 * an http address before the door saw it (Chrome 157 does for every public site). Going there afresh has no way back
 * to http, so Continue anyway goes to the http address the person asked for, and the browser does with it what it does
 * with any http address: tries https, falls back, or shows its own "not secure" warning with its own way on. An address
 * asked for on https stays https.
 */
async function askedAddress(tabId, url) {
  if (!/^https:/i.test(url)) return url;
  const plain = url.replace(/^https:/i, 'http:');
  return (await askedHttp(tabId, plain)) ? plain : url;
}
// The large list on this device is kept as hashes, so the browser's one rule (syncDoor) cannot hold it. A navigation to a
// site on it closes the door on that one address as it starts: the same session rule a red answer makes. The rule is
// written while the browser sets the request up, so it can lose the race; then onNavigate (below) replaces the page.
if (ext.webNavigation.onBeforeNavigate && dnr()) {
  ext.webNavigation.onBeforeNavigate.addListener(async (d) => {
    if (d.frameId !== 0) return;
    await recalled;
    if (listed(hostOf(d.url)) && await Store.agreed()) doorOnAddress(d.url);
  }, { url: [{ schemes: ['http', 'https'] }] });
}
if (ext.webNavigation.onBeforeNavigate) ext.webNavigation.onBeforeNavigate.addListener(askedFor, { url: [{ schemes: ['http'] }] });

ext.webNavigation.onCommitted.addListener(onNavigate);
ext.webNavigation.onHistoryStateUpdated.addListener(onSameDocument);
ext.webNavigation.onReferenceFragmentUpdated.addListener(onSameDocument);
// "Did you type anything?": a flagged tab closed counts as leaving it; the question waits for the next page shown.
ext.tabs.onRemoved.addListener(async (tabId, info) => {
  linkBadges.delete(tabId);
  typedOrder.delete(tabId);
  typedOrder.delete(`pw:${tabId}`);
  pwAsked.delete(tabId);
  forgetTab(tabId);
  sessionSet(closedKey(tabId), null);
  const was = await sessionGet(typedKey(tabId));
  if (!was) return;
  await typedLeft(tabId, was);
  const [front] = await Promise.resolve(ext.tabs.query({ active: true, windowId: info.windowId })).catch(() => []);
  if (front) typedDeliver(front.id);
});
ext.tabs.onActivated.addListener((info) => { typedDeliver(info.tabId); });
ext.webNavigation.onCompleted.addListener((details) => inTabOrder(details.tabId, async () => {
  if (!(await Store.agreed())) return;
  // A frame of a flagged page (a payment provider's card box, often added late) looks for the boxes too.
  if (details.frameId !== 0) {
    const was = await sessionGet(typedKey(details.tabId));
    if (was) typedWatch(details.tabId, details.frameId);
    return;
  }
  // A flagged page that loaded before its content script could hear the first word is told again.
  const known = localVerdict(details.url) || cacheGet('research', details.url) || cacheGet('quick', details.url);
  if (isFlagged(known)) {
    Promise.resolve(ext.tabs.sendMessage(details.tabId, { type: 'sentinel:flagged' }, { frameId: 0 })).catch(() => {});
    const settings = await getSettings();
    if (known.overall.badge === 'orange' && settings.warnOnNavigate && warns(settings.warningsLevel, 'orange') && !(await isLetThroughHere(details.tabId, details.url))) warnInPlace(details.tabId, known, settings);
  }
  if (known && suspect(known)) pageShape(details.tabId, details.url, known).catch(() => {});
  if (await sessionGet(typedKey(details.tabId))) typedWatch(details.tabId);
  else await typedDeliver(details.tabId);
}));

restore();
