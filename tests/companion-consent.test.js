'use strict';
// The companion asks before it reads anything (extension/src/options.html, lib/store.js agreed): until the yes it sends
// no address, search result or email, downloads nothing, holds no page and marks nothing; "Not now" keeps it so without
// asking again; an update does not switch protection off in silence; Firefox's own question counts only where Mozilla says
// it is shown. And a check the person asks for is as deep as the plan allows, but always fast from a private window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'extension', 'src');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const flat = (f) => read(f).replace(/^import\s+[^;]+;\s*$/gm, '').replace(/^export\s+(?=(const|let|function|class|async)\b)/gm, '');
const FILES = ['lib/store.js', 'lib/look.js', 'lib/say.js', 'lib/brand.js', 'lib/api.js', 'lib/engine.js', 'lib/device.js', 'lib/pwalarm.js', 'background.js'];
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function worker({ local = {}, sync = {}, firefox = null } = {}) {
  const asked = [], opened = [], badge = [], registered = [], rules = [], on = {};
  const listener = (name) => ({ addListener: (f) => { (on[name] = on[name] || []).push(f); } });
  const fire = async (name, ...a) => { for (const f of on[name] || []) await f(...a); };
  const area = (store, name) => ({
    get: async (k) => { const keys = k == null ? Object.keys(store) : typeof k === 'string' ? [k] : Array.isArray(k) ? k : Object.keys(k); return JSON.parse(JSON.stringify(Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, store[x]])))); },
    set: async (o) => { const c = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { oldValue: store[k], newValue: v }])); Object.assign(store, o); if (name) await fire('changed', c, name); },
    remove: async (k) => { for (const x of [].concat(k)) delete store[x]; }
  });
  const noop = () => {};
  const root = firefox ? 'moz-extension://me/' : 'chrome-extension://me/';
  const ext = {
    runtime: { id: 'me', getURL: (p) => root + p, getManifest: () => ({ content_scripts: [], version: '1' }), openOptionsPage: () => opened.push('options'),
      getBrowserInfo: async () => ({ name: firefox.name || 'Firefox', version: firefox.version || '140.0.2' }), getPlatformInfo: async () => ({ os: firefox.os || 'win' }),
      onMessage: listener('message'), onMessageExternal: listener('external'), onInstalled: listener('installed'), onStartup: listener('startup') },
    storage: { local: area(local, 'local'), session: area({}), sync: area(sync, 'sync'), onChanged: listener('changed') },
    tabs: { sendMessage: async () => null, get: async () => ({ id: 7, url: 'https://plain.example/' }), create: async ({ url }) => opened.push(url), query: async () => [], update: async () => {}, onRemoved: listener('removed'), onActivated: listener('activated') },
    action: { setBadgeText: async (o) => badge.push(o), setBadgeBackgroundColor: noop, setTitle: noop },
    alarms: { create: noop, onAlarm: listener('alarm') }, contextMenus: { create: noop, onClicked: listener('menu') }, notifications: { create: noop },
    webNavigation: Object.fromEntries(['onBeforeNavigate', 'onErrorOccurred', 'onCommitted', 'onCompleted', 'onHistoryStateUpdated', 'onReferenceFragmentUpdated'].map((n) => [n, listener(n)])),
    management: { getSelf: async () => ({ installType: (firefox && firefox.installType) || 'normal' }) },
    permissions: { contains: async () => true, getAll: async () => ({ data_collection: [] }) },
    scripting: { executeScript: async () => undefined, getRegisteredContentScripts: async () => registered, registerContentScripts: async (s) => { registered.push(...s); }, unregisterContentScripts: async () => { registered.length = 0; } },
    declarativeNetRequest: { getDynamicRules: async () => rules, updateDynamicRules: async ({ removeRuleIds = [], addRules = [] }) => { for (const id of removeRuleIds) { const i = rules.findIndex((r) => r.id === id); if (i >= 0) rules.splice(i, 1); } rules.push(...addRules); }, getSessionRules: async () => [], updateSessionRules: async () => {} }
  };
  const ctx = { chrome: ext, crypto: globalThis.crypto, TextEncoder, URL, btoa, atob, Uint8Array, AbortController, AbortSignal, setTimeout, clearTimeout, console, Promise,
    fetch: async (u, init = {}) => {
      asked.push([String(u), init.body || '']);
      if (/\/auth\/me$/.test(u) && local.authToken) return { ok: true, status: 200, json: async () => ({ user: {}, plan: { features: { liveFast: true } }, usage: { liveMinutes: {} }, week: {} }) };
      throw new Error('offline');
    } };
  vm.createContext(ctx);
  vm.runInContext(`${FILES.map(flat).join('\n')}\n;this.handlers = handlers; this.recalled = recalled;`, ctx);
  const own = { id: 'me', url: `${root}src/options.html` };
  const web = { id: 'me', url: 'https://plain.example/', frameId: 0, tab: { id: 7, url: 'https://plain.example/', incognito: false } };
  const call = async (type, msg = {}, from = own) => { await ctx.recalled; try { return await ctx.handlers[type]({ type, ...msg }, from); } catch (e) { return { error: e.message }; } };
  /** Everything a person's browsing sets off. */
  const browse = async () => {
    const url = 'https://plain.example/secret-page';
    const nav = { frameId: 0, tabId: 7, url };
    for (const n of ['onBeforeNavigate', 'onCommitted', 'onCompleted', 'onHistoryStateUpdated']) await fire(n, nav);
    await call('live-batch', { urls: [url] }, web);
    await call('live-batch', { urls: [url], phase: 'research' }, web);
    await call('hover-check', { url, text: 'secret words' }, web);
    await call('live-email', { emails: [{ key: 'a', subject: 'secret subject' }] }, web);
    await call('marks-drawn', { marks: { red: 1 }, level: 'all' }, web);
    await call('deep-scan', { url });
    await call('report', { url, category: 'scam' });
    await fire('menu', { menuItemId: 'sentinel-check-link', linkUrl: url }, { id: 7 });
    await fire('alarm', { name: 'sentinel:intel' });
    await wait();
  };
  return { asked, opened, badge, registered, rules, local, sync, call, browse, fire, ctx, own, about: () => asked.filter(([u, b]) => /live|scan|report|sites|threats\.bin/.test(u) || /secret/.test(u + b)) };
}
const signedIn = () => ({ authToken: 't', account: { signedIn: true, plan: { features: { liveFast: true, liveEmail: true } }, usage: {} }, intel: { hosts: [{ host: 'bad.test', threat: 'scam' }], at: 1 } });
const on = { apiBase: 'http://127.0.0.1:47821', enabled: true, emailProtection: true, commandGuard: true };

test('first run: the settings page asks, and until the yes nothing is sent, downloaded, held or registered', async () => {
  const w = worker();
  await w.fire('installed', { reason: 'install' });
  await w.browse();
  assert.deepEqual(w.opened, ['options']);
  assert.deepEqual(w.about(), []);
  assert.deepEqual([w.registered.length, w.rules.length], [0, 0]);
  assert.equal(w.badge.at(-1).text, 'Yes?');
  const s = await w.call('state');
  assert.equal(s.agreed, false);
  const said = w.ctx.SentinelSay.protection({ ok: true, ...s });
  assert.deepEqual([said.tone, said.title], ['off', 'Sentinel is off until you say yes']);
});

test('an update: a signed-in person with everything on is asked once, told that checking stopped, and nothing goes meanwhile', async () => {
  const w = worker({ local: signedIn(), sync: { ...on } });
  await w.fire('installed', { reason: 'update', previousVersion: '1.6.4' });
  await w.browse();
  assert.deepEqual(w.about(), []);
  assert.deepEqual([w.registered.length, w.rules.length], [0, 0]);
  assert.deepEqual(w.opened, ['options']);
  assert.match(w.ctx.SentinelSay.protection({ ok: true, ...(await w.call('state')) }).line, /has stopped checking pages/);
  // The yes: what was on is on again, with nothing to set up a second time.
  await w.call('agree', { yes: true });
  await wait();
  assert.equal(w.badge.at(-1).text, '');
  assert.equal(w.registered.length, 1);
  assert.equal(w.rules.length, 1);
  await w.browse();
  assert.ok(w.about().some(([u]) => u.includes('/live/visit')), 'pages are checked again');
  assert.ok(w.about().some(([u]) => u.includes('threats.bin')), 'and the list is downloaded');
  // Taken back: off again at once.
  await w.call('agree', { yes: false });
  await wait();
  const before = w.about().length;
  await w.browse();
  assert.equal(w.about().length, before);
  assert.deepEqual([w.registered.length, w.rules.length], [0, 0]);
});

test('"Not now" stays off, takes the badge away and never opens the question by itself again', async () => {
  const w = worker({ local: signedIn(), sync: { ...on } });
  await w.call('agree', { yes: false });
  await wait();
  assert.equal(w.badge.at(-1).text, '');
  await w.fire('installed', { reason: 'update' });
  await w.browse();
  assert.deepEqual([w.opened, w.about()], [[], []]);
  assert.equal((await w.call('state')).agreed, false, 'the popup still says so, with the way back');
});

test('Firefox asked by itself at an ordinary install: no second question, and it works at once', async () => {
  for (const firefox of [{}, { version: '142.0', os: 'android' }]) {
    const w = worker({ local: signedIn(), sync: { ...on }, firefox });
    await w.fire('installed', { reason: 'install', temporary: false });
    await w.browse();
    assert.deepEqual(w.opened, []);
    assert.notEqual((w.badge.at(-1) || {}).text, 'Yes?');
    assert.equal((await w.call('state')).agreed, true);
    assert.ok(w.about().some(([u]) => u.includes('/live/visit')));
  }
});

test('Firefox where its own question is not known to be shown: ours is, and nothing goes before it', async () => {
  const cases = { 'loaded by hand': [{}, { reason: 'install', temporary: true }], 'not said whether by hand': [{}, { reason: 'install' }], 'an update': [{}, { reason: 'update', temporary: false }],
    'before 140': [{ version: '139.0' }, { reason: 'install', temporary: false }], 'Android before 142': [{ version: '141.0', os: 'android' }, { reason: 'install', temporary: false }],
    'put there by a policy': [{ installType: 'admin' }, { reason: 'install', temporary: false }], 'another browser made from it': [{ name: 'LibreWolf' }, { reason: 'install', temporary: false }] };
  for (const [name, [firefox, details]] of Object.entries(cases)) {
    const w = worker({ local: signedIn(), sync: { ...on }, firefox });
    await w.fire('installed', details);
    await w.browse();
    assert.deepEqual([w.opened, w.about(), w.local.agreed], [['options'], [], undefined], name);
  }
});

test('a check the person asks for: no mode named in an ordinary window, always fast from a private one', async () => {
  const w = worker({ local: { ...signedIn(), agreed: 1 }, sync: { ...on } });
  const url = 'https://plain.example/a?token=secret';
  const sent = async (go) => { w.asked.length = 0; await go(); return w.asked.filter(([u]) => u.endsWith('/scan/link')).map(([, b]) => JSON.parse(b)); };
  const menu = (tab) => sent(() => w.fire('menu', { menuItemId: 'sentinel-check-link', linkUrl: url }, tab));
  const quiet = [{ url: 'https://plain.example/a', mode: 'fast', private: true }];
  assert.deepEqual(await menu({ id: 7, incognito: false }), [{ url }]);
  assert.deepEqual(await menu({ id: 7, incognito: true }), quiet);
  assert.deepEqual(await menu(undefined), quiet, 'no tab to tell by: as private');
  assert.deepEqual(await sent(() => w.call('deep-scan', { url, private: false })), [{ url }]);
  assert.deepEqual(await sent(() => w.call('deep-scan', { url, private: true })), quiet);
  assert.deepEqual(await sent(() => w.call('deep-scan', { url })), quiet);
  assert.match(read('popup.js'), /type: 'deep-scan', url, private: tab\.incognito/);
});

test('only the settings page can answer, and a switch synced from another browser does not count as a yes', async () => {
  const w = worker({ local: signedIn(), sync: { ...on } });
  assert.match((await w.call('agree', { yes: true }, { id: 'me', url: 'https://evil.example/', tab: { id: 1 } })).error, /Not allowed/);
  assert.equal(w.local.agreed, undefined);
  const S = w.ctx.SentinelStore;
  await S.get({ enabled: true });
  assert.deepEqual({ ...S.changed({ enabled: { newValue: true } }, 'sync', { enabled: true }) }, { enabled: false });
  assert.deepEqual({ ...S.changed({ agreed: { newValue: 0 } }, 'local', { enabled: true, chatHints: true, motion: 'full' }) }, { enabled: false, chatHints: false });
});
