/*
 * Where the companion's settings live: storage.sync, so they follow the person's browser sign-in, or storage.local
 * when sync will not answer (Firefox with sync switched off throws, a browser without it has none). One helper for
 * every reader and writer: the worker and the settings page (lib/api.js imports it), and the scripts on pages (the
 * manifest loads it before them).
 *
 * Each place also keeps when each setting was saved there (`settingsAt`, ms). A read asks both places and takes each
 * setting from whichever saved it last, so a choice made while sync was away is not undone by sync's older copy once
 * sync answers again. A setting saved before these times were kept counts as 0; a tie goes to sync.
 */
(function (root) {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
  const AT = 'settingsAt';
  const keysOf = (k) => (Array.isArray(k) ? k : typeof k === 'string' ? [k] : Object.keys(k || {}));
  // One place's settings and their times, or null when that place throws.
  async function read(name, keys) {
    try { return (await ext.storage[name].get([...keys, AT])) || {}; } catch { return null; }
  }
  // Firefox asks the person before an add-on may send what is in their email (the Firefox manifest's optional
  // personalCommunications, scripts/build-extension.js). Other browsers have no such question.
  const MAIL_DATA = 'personalCommunications';
  const asksForData = () => String(ext.runtime.getURL('')).startsWith('moz-extension:');
  // The person's yes to what Sentinel reads (options.html #data), kept in this browser only. Until it is there, and from
  // the moment it is taken back, these settings read as off everywhere, whatever is saved. Raise the number when Sentinel
  // starts to read or send something new: everybody is then asked again. Where Firefox asked by itself as it installed the
  // add-on, the worker writes the yes down (background.js firefoxAsked); in every other case this add-on's page asks.
  const AGREED = 1;
  const NEEDS_YES = ['enabled', 'emailProtection', 'commandGuard', 'chatHints'];
  let yes;   // the last answer read, for changed(), which cannot wait for one
  root.SentinelStore = {
    AGREED, asksForData,
    async agreed() {
      try { return (yes = (await ext.storage.local.get('agreed')).agreed === AGREED); } catch { return (yes = false); }
    },
    /** Asks for it, where the browser does. Only straight from a press, before anything is waited for. */
    askMail() {
      if (!asksForData()) return Promise.resolve(true);
      try { return ext.permissions.request({ data_collection: [MAIL_DATA] }).then(Boolean, () => false); } catch { return Promise.resolve(false); }
    },
    /** May email be sent to be checked? The person can take it back in Firefox's own add-on settings at any time. */
    async mayMail() {
      if (!asksForData()) return true;
      try { return ((await ext.permissions.getAll()).data_collection || []).includes(MAIL_DATA); } catch { return false; }
    },
    /** Like storage.get: `defaults` as an object (missing settings take its values) or a list of names. */
    async get(defaults) {
      const keys = keysOf(defaults);
      const [s, l] = await Promise.all([read('sync', keys), read('local', keys)]);
      const sAt = (s && s[AT]) || {}, lAt = (l && l[AT]) || {};
      const out = Array.isArray(defaults) || typeof defaults === 'string' ? {} : { ...defaults };
      for (const k of keys) {
        const fromLocal = l && k in l && !(s && k in s && (sAt[k] || 0) >= (lAt[k] || 0));
        const from = fromLocal ? l : s;
        if (from && k in from) out[k] = from[k];
      }
      if (NEEDS_YES.some((k) => k in out) && !(await this.agreed())) for (const k of NEEDS_YES) if (k in out) out[k] = false;
      return out;
    },
    /** Saved in sync, or in local when sync throws, with the time of the choice. Throws only when neither takes it. */
    async set(items) {
      const now = Date.now();
      for (const name of ['sync', 'local']) {
        try {
          const at = { ...(((await ext.storage[name].get(AT)) || {})[AT] || {}) };
          for (const k of Object.keys(items)) at[k] = now;
          await ext.storage[name].set({ ...items, [AT]: at });
          return;
        } catch (e) { if (name === 'local') throw e; }
      }
    },
    /** Gone from both places. */
    async remove(keys) {
      for (const name of ['sync', 'local']) { try { await ext.storage[name].remove(keys); } catch { /* that place is away */ } }
    },
    /** A storage change to any of `defaults`' keys, from either place, as { key: newValue }; null when none is a setting. */
    changed(changes, area, defaults) {
      if (area !== 'sync' && area !== 'local') return null;
      let out = null;
      for (const k of Object.keys(defaults)) if (k in changes) (out = out || {})[k] = changes[k].newValue;
      // Taken back: off at once on every open page. (A yes reaches pages opened from then on.) Without a yes here, a
      // switch turned on in another browser with the same sync stays off in this one.
      const answered = area === 'local' && changes.agreed;
      if (answered) yes = changes.agreed.newValue === AGREED;
      if (yes === false && (answered || out)) for (const k of NEEDS_YES) if (k in defaults && (answered || k in out)) (out = out || {})[k] = false;
      return out;
    }
  };
})(globalThis);
