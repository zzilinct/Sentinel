/** Sentinel API client shared by the service worker, popup and options page. */
import { BRAND } from './brand.js';
// The look's one table (globalThis.SentinelLook), the site's own file.
import './look.js';
// Where the settings live, sync or local (globalThis.SentinelStore), for every reader and writer.
import './store.js';

// Firefox answers through `browser` (promises); Chrome, Edge and Brave through
// `chrome` (promises too, in Manifest V3). One name, promise style everywhere.
export const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;

/** The Windows app on this computer. */
export const APP_ORIGIN = 'http://127.0.0.1:47821';

export const DEFAULTS = {
  apiBase: BRAND.origin,   // Empty until Sentinel has a server of its own: not connected to the app, nothing is asked
  enabled: true,
  liveMode: 'fast',        // Fast (lists and rules only) or delicate (also asks the domain registry about each site): a choice
  emailProtection: false,  // Off until turned on: the sender, subject and text of an email go to the scanner to be checked
  warnOnNavigate: true,
  marksLevel: 'all',       // Marks beside links: every link (a quiet tick on clean ones), risky links, or serious only
  warningsLevel: 'all',    // Pop-up warnings: always (orange and red), danger only, or never (masks.js warns)
  scanOverlay: true,       // the golden line and tint while results are being checked
  commandGuard: true,      // Stop pasted commands: a page cannot copy a command only a trick would ask you to paste
  motion: 'full',          // Full, Calm or Off: how much the companion's warnings, pills and lines move
  chatHints: true          // A quiet hint under a web-chat message that asks for a code, gift cards or crypto (read in the page)
};

export const COLORS = { yellow: '#f5c542', orange: '#f08a24', red: '#e5484d' };

/**
 * The companion's older settings in the words the Windows app uses, once. "Show masks from orange" or "red only" becomes
 * serious only (a warning mark is never hidden now); no ticks becomes risky links. "Red only" also meant no warning over
 * an orange page: danger only. Turning off desktop notifications did not stop that warning, so it stays: always.
 */
export function levelsFrom(old) {
  const strict = old.minimumBadge === 'orange' || old.minimumBadge === 'red';
  return {
    marksLevel: strict ? 'danger' : old.markSafe === false ? 'risky' : 'all',
    warningsLevel: old.minimumBadge === 'red' ? 'danger' : 'all'
  };
}
export const OLD_LEVEL_KEYS = ['minimumBadge', 'markSafe', 'notifications'];

/** Pop-up warnings: does a page at this severity get one? The rule of masks.js warns, which the Windows app uses. */
export function warns(level, badge) {
  if (level === 'quiet') return false;
  if (level === 'danger') return badge === 'red';
  return badge === 'red' || badge === 'orange';
}

/**
 * The server to ask, or the default when there is none. Up to 1.6.1 the default was an address on a domain Sentinel
 * does not own (BRAND.retired): saved here, or synced from a browser with an older add-on, it is never used.
 */
export function safeBase(base) {
  let host;
  try { host = new URL(base).hostname.replace(/\.$/, ''); } catch { return DEFAULTS.apiBase; }
  return BRAND.retired.some((name) => `.${host}`.endsWith(`.${name}`)) ? DEFAULTS.apiBase : base;
}

export async function getSettings() {
  const s = { ...DEFAULTS, ...(await globalThis.SentinelStore.get(DEFAULTS)) };
  // While Sentinel has no server of its own, a sign-in kept here can only have come from the Windows app: with no
  // address it may use, the add-on stays connected to that.
  return { ...s, apiBase: safeBase(s.apiBase) || ((await getToken()) ? APP_ORIGIN : '') };
}

async function getToken() {
  const { authToken } = await ext.storage.local.get('authToken');
  return authToken || null;
}

/**
 * Whether a fresh install should open the site's connect page. Not when the companion is paired by the time the first
 * sign-in attempt is over (the desktop app or the settings page handed it a token meanwhile): the tab would only ask a
 * signed-in person to sign in.
 */
export async function wantsConnectTab(reason, signedIn) {
  return reason === 'install' && !signedIn && !(await getToken());
}

export async function setToken(token) {
  if (token) await ext.storage.local.set({ authToken: token });
  else await ext.storage.local.remove('authToken');
}

export class ApiError extends Error {
  constructor(message, status, code, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || {};
  }
}

/** Whether the scanner answered the last time it was asked: `away` is when it did not, or 0. Every request goes through apiFetch, so this is always the latest. */
export const reach = { away: 0 };

/** Call the API with the stored bearer token (or the site session cookie as a fallback). */
export async function apiFetch(path, { method = 'GET', body, timeout = 20000 } = {}) {
  const { apiBase } = await getSettings();
  // Whatever asks: no address, page or email goes anywhere before the yes (store.js agreed). Signing in may.
  if (/^\/api\/v1\/(live|scan|report|sites)\b/.test(path) && !(await globalThis.SentinelStore.agreed())) throw new ApiError('Open Sentinel’s settings and say yes first', 403, 'not_agreed');
  if (!apiBase) throw new ApiError('Open the Sentinel app on this computer and connect this add-on to it first', 401, 'no_server');
  const token = await getToken();
  const headers = { 'X-Sentinel-Client': 'extension' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${apiBase}${path}`, {
      method,
      headers,
      credentials: token ? 'omit' : 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout)
    });
  } catch (err) {
    reach.away = Date.now();
    throw new ApiError('Sentinel is unreachable right now', 0, 'offline');
  }
  reach.away = 0;

  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const e = (data && data.error) || {};
    // A fault on Sentinel's side is said in a plain sentence; its own wording is kept for things the person can fix.
    const message = res.status >= 500 || !e.message ? 'Sentinel could not do that right now. Try again in a moment.' : e.message;
    throw new ApiError(message, res.status, e.code, e);
  }
  if (data && typeof data.lookRev === 'number') followLook(data.lookRev);
  return data;
}

/**
 * The look chosen on the person's other devices. Every live-scanning answer says when the account's look last
 * changed (lookRev); only when that moved is the look itself asked for. Nothing polls.
 */
let lookAsking = null;
async function followLook(revision) {
  if (lookAsking || !globalThis.SentinelLook) return;
  const { look } = await ext.storage.local.get('look').catch(() => ({}));
  if (look && look.rev === revision) return;
  lookAsking = apiFetch('/api/v1/account/look')
    .then((r) => keepLook(globalThis.SentinelLook.merge(look, r), revision))
    .catch(() => { /* asked again with the next answer */ })
    .finally(() => { lookAsking = null; });
}

/**
 * Keeps a look (a look.js record) for every part of the companion: the line and the marks on search pages read the
 * accent as light and the marks' metal from here. `rev` is the account's, when known. The same look again is not
 * written: every open page and search page hears a write (storage.onChanged).
 */
export async function keepLook(r, rev) {
  const L = globalThis.SentinelLook;
  const rec = L.record(r);
  const x = L.ramp(rec.accent, 'dark');
  const look = { ...rec, rev: rev || 0, live: { acc: x['--live'], hi: x['--live-hi'], lite: x['--live-lite'], rgb: x['--live-rgb'] }, metal: L.metal(rec.accent) };
  const { look: was } = await ext.storage.local.get('look').catch(() => ({}));
  if (JSON.stringify(was) !== JSON.stringify(look)) await ext.storage.local.set({ look });
  return rec;
}

/** A page of the Sentinel this add-on is connected to, or of the public website when there is none. */
export function siteUrl(apiBase, path) {
  return `${apiBase || BRAND.site}${path}`;
}

/**
 * The recovery guide with `happened` ticked. Behind a #, which no browser sends, except where the guide is the Windows
 * app's on this same computer: an app older than 1.25.3 reads only the ?, and there nothing leaves the computer.
 */
export function recoverUrl(apiBase, happened) {
  const guide = siteUrl(apiBase, '/recover');
  if (!happened) return guide;
  return `${guide}${['127.0.0.1', 'localhost'].includes(new URL(guide).hostname) ? '?' : '#'}happened=${happened}`;
}
