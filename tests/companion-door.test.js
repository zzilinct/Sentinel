'use strict';
/**
 * The companion's door (background.js) and its one voice (lib/say.js): a confirmed site is stopped by a browser rule,
 * nothing but a real verdict shows the block page, and the block page, popup and settings all say the same words.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'extension', 'src');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const flat = (f) => read(f).replace(/^import\s+[^;]+;\s*$/gm, '').replace(/^export\s+(?=(const|let|function|class|async)\b)/gm, '');
const Say = require('../extension/src/lib/say.js');

const RED = { url: 'http://bad.test/x', host: 'bad.test', threats: { scam: { badge: 'red' } }, reasons: [{ text: 'A fake sign-in' }, { text: 'Young address' }], overall: { badge: 'red', label: 'Confirmed scam' } };

/** The worker with a browser that keeps its rules, like the real one. */
function worker({ list = [], tabUrl = 'http://bad.test/x', fetchVerdict = null, pageRead = null, batchVerdict = null, incognito = false, signedOut = false, scannerDown = false, delicate = false, permissionEvents = null } = {}) {
  const FEATURES = delicate ? { liveFast: true, liveScanning: true, liveResearch: true } : { liveFast: true };
  const batches = [];
  const asked = [];
  const dynamic = [];
  const session = [];
  const on = {};
  const listener = (name) => ({ addListener: (f) => { on[name] = f; } });
  const noop = () => {};
  const scripts = [];
  const updates = [];
  const messages = [];
  const badges = [];
  const update = (rules) => async ({ removeRuleIds = [], addRules = [] }) => {
    for (const id of removeRuleIds) { const i = rules.findIndex((r) => r.id === id); if (i >= 0) rules.splice(i, 1); }
    for (const r of addRules) { assert.ok(!rules.some((x) => x.id === r.id), 'rule ids stay unique'); rules.push(JSON.parse(JSON.stringify(r))); }
  };
  const local = { agreed: 1, authToken: 't', account: signedOut ? { signedIn: false } : { signedIn: true, plan: { features: FEATURES }, usage: {} }, intel: { hosts: list.map((host) => ({ host, threat: 'scam' })), at: Date.now() } };
  const area = (store) => ({ get: async (k) => { const keys = typeof k === 'string' ? [k] : Array.isArray(k) ? k : Object.keys(k || {}); return Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, store[x]])); }, set: async (o) => { Object.assign(store, o); }, remove: async (k) => { delete store[k]; } });
  const ext = {
    runtime: { id: 'me', getURL: (p) => `chrome-extension://me/${p}`, getManifest: () => ({ content_scripts: [], version: '1' }), onMessage: listener('m'), onMessageExternal: listener('x'), onInstalled: listener('i'), onStartup: listener('s'), lastError: null },
    storage: { local: area(local), session: area({}), sync: { get: async () => (signedOut ? {} : { apiBase: 'http://127.0.0.1:47821', ...(delicate ? { liveMode: 'delicate' } : {}) }), set: async () => {} }, onChanged: listener('c') },
    tabs: { sendMessage: async (tabId, msg, opts) => { messages.push({ tabId, msg, opts }); return null; }, get: async () => ({ id: 7, url: tabUrl, incognito }), create: noop, query: async () => [], update: async (id, u) => { updates.push(u); }, onRemoved: listener('removed'), onActivated: listener('a') },
    action: { setBadgeText: ({ text }) => badges.push(text), setBadgeBackgroundColor: noop, setTitle: noop },
    alarms: { create: noop, onAlarm: listener('al') },
    contextMenus: { create: noop, onClicked: listener('cm') },
    notifications: { create: noop },
    webNavigation: { onBeforeNavigate: listener('before'), onErrorOccurred: listener('error'), onCommitted: listener('committed'), onCompleted: listener('done'), onHistoryStateUpdated: listener('h'), onReferenceFragmentUpdated: listener('f') },
    permissions: { contains: async () => true, ...(permissionEvents ? Object.fromEntries(['onAdded', 'onRemoved'].map((n) => [n, { addListener: (f) => { permissionEvents[n] = f; } }])) : {}) },
    scripting: { executeScript: async (o) => { scripts.push(o); return pageRead && /pagefacts/.test(String(o.files)) ? [{ result: pageRead }] : undefined; } },
    declarativeNetRequest: { getDynamicRules: async () => dynamic, updateDynamicRules: update(dynamic), getSessionRules: async () => session, updateSessionRules: update(session) }
  };
  const ctx = { chrome: ext, crypto: globalThis.crypto, TextEncoder, URL, btoa, atob, Uint8Array, AbortController, AbortSignal, setTimeout, clearTimeout, console, Promise,
    fetch: async (u, init) => {
      asked.push(String(u));
      if (signedOut && u.includes('/auth/me')) return { ok: false, status: 401, json: async () => ({}) };
      if (batchVerdict && u.includes('/live/batch')) { const body = JSON.parse(init.body); batches.push(body); return { ok: true, json: async () => ({ byUrl: { [body.urls[0]]: batchVerdict } }) }; }
      if (fetchVerdict && u.includes('/live/visit')) return { ok: true, json: async () => ({ verdict: fetchVerdict }) };
      if (u.includes('/auth/me') && !scannerDown) return { ok: true, json: async () => ({ user: {}, plan: { features: FEATURES }, usage: { liveMinutes: {} }, week: {} }) };
      throw new Error('offline');
    } };
  vm.createContext(ctx);
  vm.runInContext(`${[read('lib/store.js'), read('lib/say.js'), flat('lib/brand.js'), flat('lib/api.js'), flat('lib/engine.js'), flat('lib/device.js'), flat('lib/pwalarm.js'), flat('background.js')].join('\n')}\n;this.handlers = handlers; this.syncDoor = syncDoor; this.recalled = recalled; this.localVerdict = localVerdict; this.doorOnAddress = doorOnAddress; this.cacheSet = cacheSet; this.inTabOrder = inTabOrder; this.loadList = loadList; this.liveBatch = liveBatch; this.closeFlagged = closeFlagged;`, ctx);
  const blockTab = { id: 'me', url: 'chrome-extension://me/src/block.html', tab: { id: 7, active: true } };
  const call = async (type, msg = {}, sender = blockTab) => { await ctx.recalled; return JSON.parse(JSON.stringify(await ctx.handlers[type]({ type, ...msg }, sender))); };
  const settled = async () => { await ctx.inTabOrder('door', () => {}); };
  return { asked, ctx, dynamic, session, on, scripts, updates, messages, call, settled, blockTab, batches, badges };
}

test('a listed site becomes one browser rule, for main pages only, and the same check matches what the rule matches', async () => {
  const w = worker({ list: ['bad.test', 'www.other.test', 'nasty host!'] });
  await w.ctx.recalled;
  await w.ctx.syncDoor();
  assert.equal(w.dynamic.length, 1);
  const rule = w.dynamic[0];
  assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
  assert.deepEqual(rule.condition.requestDomains, ['bad.test', 'other.test'], 'bare hosts; one bad entry cannot sink the rule');
  assert.equal(rule.action.redirect.regexSubstitution, 'chrome-extension://me/src/block.html#\\0');
  // requestDomains matches every address under a site: localVerdict must agree, or the block page would wave it through.
  for (const u of ['http://bad.test/', 'http://a.b.bad.test/x', 'http://www.other.test/']) assert.ok(w.ctx.localVerdict(u), u);
  assert.equal(w.ctx.localVerdict('http://notbad.test/'), null);
  await w.ctx.syncDoor();
  assert.equal(w.dynamic.length, 1);
});

test('nothing but a real verdict shows the block page: a written address is let through, and the tab moves on', async () => {
  const w = worker({ list: ['bad.test'] });
  const honest = await w.call('block-info', { url: 'https://bank.example/' });
  assert.equal(honest.pass, true);
  assert.equal(honest.verdict, null);
  assert.equal((await w.call('block-info', { url: 'javascript:alert(1)' })).pass, false, 'never forwarded');
  const bad = await w.call('block-info', { url: 'http://bad.test/x' });
  assert.equal(bad.verdict.overall.badge, 'red');
  assert.ok(!bad.pass);
  await assert.rejects(w.ctx.handlers['block-info']({ url: 'http://bad.test/x' }, { id: 'me', url: 'http://evil.test/', tab: { id: 1 } }), /Not allowed/, 'web pages cannot ask');
});

test('a closed door the worker has forgotten stays closed when the scanner is away, and opens when the scanner clears it', async () => {
  const url = 'http://flagged.test/page';
  const away = worker();
  await away.ctx.recalled;
  away.ctx.doorOnAddress(url);
  await away.settled();
  const res = await away.call('block-info', { url });
  assert.equal(res.verdict.overall.level, 'earlier');
  assert.equal(Say.page(res.verdict, { stopped: true }).title, 'Sentinel flagged this page earlier');

  const cleared = worker({ fetchVerdict: { ok: true, overall: { badge: null }, threats: {}, reasons: [] } });
  await cleared.ctx.recalled;
  cleared.ctx.doorOnAddress(url);
  await cleared.settled();
  cleared.ctx.doorOnAddress('http://other.test/page');
  assert.equal((await cleared.call('block-info', { url })).pass, true);
  assert.deepEqual(cleared.session.map((r) => r.condition.urlFilter), ['|http://other.test/page|'], 'its own door opens, or the page would come straight back; no other does');
});

test('an address the block page moves on from is not allowed for good: flagged later in the same tab, it is closed or warned over', async () => {
  const url = 'http://guess.test/x';
  for (const badge of ['red', 'orange']) {
    const w = worker({ tabUrl: url });
    await w.ctx.recalled;
    assert.equal((await w.call('block-info', { url })).pass, true);
    assert.deepEqual(w.session, [], 'no rule is left behind');
    w.ctx.cacheSet('quick', url, { ...RED, url, host: 'guess.test', threats: { scam: { badge } }, overall: { badge, label: 'x' } });
    await w.settled();
    await w.on.committed({ frameId: 0, tabId: 7, url });
    assert.equal(w.scripts.length, badge === 'red' ? 1 : 0, badge);
    assert.equal(w.messages.some((m) => m.msg.type === 'sentinel:warn'), badge === 'orange', badge);
  }
});

test('"flagged earlier" is said only about a page this worker closed in that tab, whatever the address claims', async () => {
  const w = worker({ signedOut: true, tabUrl: 'http://private.test/x?a=1' });
  await w.ctx.recalled;
  assert.equal((await w.call('block-info', { url: 'https://honest.example/', seen: true })).pass, true, 'claimed, not closed here');
  // Closed here in a private window, which keeps no verdict: still said after the worker forgot why.
  await w.ctx.closeFlagged({ tabId: 7, url: 'http://private.test/x?a=1' });
  assert.equal((await w.call('block-info', { url: 'http://private.test/x?a=1', seen: true })).verdict.overall.level, 'earlier');
  assert.equal((await w.call('block-info', { url: 'https://honest.example/', seen: true })).pass, true);
  const other = { ...w.blockTab, tab: { id: 8, active: true } };
  assert.equal((await w.call('block-info', { url: 'http://private.test/x?a=1', seen: true }, other)).pass, true, 'not in another tab');
  assert.doesNotMatch(JSON.stringify(await w.ctx.chrome.storage.session.get(['closed:7'])), /private/, 'kept as a hash');
  await w.on.removed(7, {});
  assert.deepEqual(await w.ctx.chrome.storage.session.get(['closed:7']), {}, 'gone with the tab');
});

test('a page that will not go is taken to the block page by the browser; one that went is left alone', async () => {
  const late = [];
  for (const went of [false, true]) {
    const w = worker({ tabUrl: 'http://bad.test/x' });
    await w.ctx.recalled;
    w.ctx.setTimeout = (fn, ms) => { if (ms === 1500) late.push(fn); else setTimeout(fn, ms); };
    await w.ctx.closeFlagged({ tabId: 7, url: 'http://bad.test/x' });
    assert.equal(w.updates.length, 0, 'its own way first: Back must not return to the page');
    if (went) w.ctx.chrome.tabs.get = async () => ({ id: 7, url: 'chrome-extension://me/src/block.html?seen=1#http://bad.test/x' });
    await late.pop()();
    assert.deepEqual(w.updates.map((u) => u.url), went ? [] : ['chrome-extension://me/src/block.html?seen=1#http://bad.test/x']);
  }
});

test('a page that keeps taking a warning away is closed and the block page says why, even where the scanner knows nothing of it', async () => {
  const url = 'https://quiet.example/login';
  const w = worker({ tabUrl: url });
  await w.ctx.recalled;
  const page = { id: 'me', url, frameId: 0, tab: { id: 7, url, active: true } };
  await w.call('warn-hidden', {}, { ...page, frameId: 3 });
  assert.equal(w.scripts.length, 0, 'the top page only');
  await w.call('warn-hidden', {}, page);
  assert.equal(w.scripts.length, 1);
  const { verdict } = await w.call('block-info', { url, seen: true });
  assert.equal(verdict.overall.badge, 'orange');
  assert.match(Say.page(verdict, { closed: true }).reason, /taking Sentinel's warning away/);
  for (const f of ['guard.js', 'pwalarm.js']) assert.match(read(`content/${f}`), /gone: \(\) => send\(\{ type: 'warn-hidden' \}\)/, f);
});

test('a red answer closes one address, never the site, and a private window leaves nothing', async () => {
  const w = worker();
  await w.ctx.recalled;
  w.ctx.cacheSet('quick', 'https://docs.example/forms/bad#frag', RED);
  w.ctx.cacheSet('quick', 'https://docs.example/other', { overall: { badge: 'orange' } });
  w.ctx.cacheSet('quick', 'https://docs.example/private', RED, true);
  w.ctx.cacheSet('quick', 'https://docs.example/forms/bad', RED);
  await w.settled();
  assert.equal(w.session.length, 1);
  assert.equal(w.session[0].condition.urlFilter, '|https://docs.example/forms/bad|');
  assert.equal(w.session[0].condition.requestDomains, undefined);
  assert.equal(w.session[0].action.redirect.url, 'chrome-extension://me/src/block.html#https://docs.example/forms/bad');
  w.ctx.handlers.refresh({}, w.blockTab);   // what report and "this is fine" do too: nothing the scanner said before still stands
  await new Promise((r) => setTimeout(r, 20));
  await w.settled();
  assert.equal(w.session.length, 0, 'a site reported as fine opens again');
});

test('Continue anyway lets one tab through until it closes, keeps no record elsewhere, and survives being pressed twice', async () => {
  const w = worker({ list: ['bad.test'] });
  await w.call('block-pass', { url: 'http://bad.test/x' });
  await w.call('block-pass', { url: 'http://bad.test/x' });
  await w.settled();
  assert.equal(w.session.length, 1);
  assert.equal(w.session[0].priority, 2, 'above the door');
  assert.deepEqual(w.session[0].condition.tabIds, [7]);
  w.on.removed(7, {});
  await w.settled();
  assert.equal(w.session.length, 0);
});

test('a flagged page that opened is replaced, not covered; a tab that moved on is left alone; once let through it stays', async () => {
  const commit = { frameId: 0, tabId: 7, url: 'http://bad.test/x' };
  const w = worker({ list: ['bad.test'] });
  await w.ctx.recalled;
  await w.on.committed(commit);
  assert.equal(w.scripts.length, 1);
  assert.deepEqual(w.scripts[0].args, ['chrome-extension://me/src/block.html?seen=1#http://bad.test/x']);
  assert.match(String(w.scripts[0].func), /location\.replace/, 'Back must not return to it');

  const moved = worker({ list: ['bad.test'], tabUrl: 'https://elsewhere.test/' });
  await moved.ctx.recalled;
  await moved.on.committed(commit);
  assert.equal(moved.scripts.length, 0);
  assert.equal(moved.updates.length, 0);

  const allowed = worker({ list: ['bad.test'] });
  await allowed.call('block-pass', { url: 'http://bad.test/x' });
  await allowed.settled();
  await allowed.on.committed(commit);
  assert.equal(allowed.scripts.length, 0);
});

test('Continue anyway goes to the address the person asked for: http when the browser switched it to https first; https stays https', async () => {
  const w = worker({ list: ['bad.test'] });
  await w.ctx.recalled;
  // The person asked for http; the browser switched it to https before the door saw it (Chrome 157, every public site).
  await w.on.before({ frameId: 0, tabId: 7, url: 'http://bad.test/x' });
  const passed = await w.call('block-pass', { url: 'https://bad.test/x' });
  assert.equal(passed.to, 'http://bad.test/x', 'to the http address asked for, which the browser then treats as any http address');
  const info = await w.call('block-info', { url: 'https://bad.test/x' });
  assert.equal(info.plain, true, 'the block page says the browser may warn once more');
  // Asked for on https: it stays https, and nothing says http.
  const sure = worker({ list: ['bad.test'] });
  await sure.ctx.recalled;
  assert.equal((await sure.call('block-pass', { url: 'https://bad.test/y' })).to, 'https://bad.test/y', 'never downgraded');
  // An http address asked for elsewhere on the site does not count for this one.
  await sure.on.before({ frameId: 0, tabId: 7, url: 'http://bad.test/other' });
  assert.equal((await sure.call('block-pass', { url: 'https://bad.test/y' })).to, 'https://bad.test/y');
  assert.equal((await sure.call('block-info', { url: 'https://bad.test/y' })).plain, false);
  // Nothing is left listening for navigation errors: the browser falls back from its own switch by itself.
  assert.equal(w.on.error, undefined);
});

test('1.22.0 page shape: a suspect page is read once loaded and only five facts go; an unremarkable page, a quiet address and a private window send nothing', async () => {
  const url = 'https://my-notes.pages.dev/';
  const suspect = { ok: true, url, host: 'my-notes.pages.dev', threats: { scam: { badge: null, score: 8 } }, reasons: [], overall: { badge: null } };
  const yellow = { ...suspect, threats: { scam: { badge: 'yellow', score: 40 } }, overall: { badge: 'yellow', label: 'Suspicious' } };
  const run = async (opts, first = suspect) => {
    const w = worker({ tabUrl: url, fetchVerdict: first, batchVerdict: yellow, ...opts });
    await w.ctx.recalled;
    await w.on.committed({ frameId: 0, tabId: 7, url });
    await w.on.done({ frameId: 0, tabId: 7, url });
    await w.settled();
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    return w;
  };
  const read = { password: true, crossForm: true, frame: false, brand: 'paypal', title: 'Sign in', text: 'never sent' };
  const w = await run({ pageRead: read });
  assert.ok(w.scripts.some((s) => String(s.files).includes('pagefacts')), 'the page was read');
  assert.equal(w.batches.length, 1);
  assert.deepEqual(w.batches[0].hints[w.batches[0].urls[0]], { facts: { password: true, crossForm: true, frame: false, brand: 'paypal', bareShop: false } }, 'five facts, no title, no text');
  assert.equal(w.batches[0].private, false);

  assert.equal((await run({ pageRead: { password: false, crossForm: false, frame: false, brand: null } })).batches.length, 0, 'nothing to say, nothing sent');
  assert.equal((await run({ pageRead: read, incognito: true })).scripts.some((s) => String(s.files).includes('pagefacts')), false, 'a private window is never read');
  const quiet = { ...suspect, threats: { scam: { badge: null, score: 2 } } };
  assert.equal((await run({ pageRead: read }, quiet)).scripts.some((s) => String(s.files).includes('pagefacts')), false, 'an address that is not suspect is never read');

  // 1.25.0: an address without mail servers is read too, and a shop nobody can reach is judged beside that, never in a fast check.
  const noMail = { ...quiet, research: { hasMail: false } };
  const shop = { password: false, crossForm: false, frame: false, brand: null, bareShop: true, text: 'never sent' };
  const s = await run({ pageRead: shop, delicate: true }, noMail);
  assert.equal(s.batches.length, 1);
  assert.equal(s.batches[0].mode, 'delicate');
  assert.equal(s.batches[0].quick, false, 'asked with the registry and DNS facts beside it');
  assert.deepEqual(s.batches[0].hints, { [url]: { facts: { password: false, crossForm: false, frame: false, brand: null, bareShop: true } } });
  assert.ok(s.badges.includes('?'), 'marked yellow on the badge');
  assert.equal((await run({ pageRead: shop, delicate: true }, { ...quiet, research: { hasMail: true } })).scripts.some((x) => String(x.files).includes('pagefacts')), false, 'an address that receives email is not read for this');
});

test('red after the page opened replaces it; orange warns over it and leaves it, with what was typed', async () => {
  const commit = { frameId: 0, tabId: 7, url: 'http://guess.test/x' };
  const orange = { ok: true, url: commit.url, host: 'guess.test', threats: { scam: { badge: 'orange' } }, reasons: [{ text: 'Young address' }], overall: { badge: 'orange', label: 'Likely scam' } };
  const w = worker({ tabUrl: commit.url, fetchVerdict: orange });
  await w.ctx.recalled;
  await w.on.committed(commit);
  assert.equal(w.scripts.length, 0, 'not replaced');
  const warn = w.messages.find((m) => m.msg.type === 'sentinel:warn');
  assert.ok(warn, 'warned in place');
  assert.equal(warn.opts.frameId, 0);
  assert.equal(warn.msg.said.title, 'This site looks like a scam', 'the same words as the block page');
  assert.equal(warn.msg.said.action.text, 'Take me back to safety');

  const red = worker({ tabUrl: commit.url, fetchVerdict: { ...orange, threats: { scam: { badge: 'red' } }, overall: { badge: 'red', label: 'Confirmed scam' } } });
  await red.ctx.recalled;
  await red.on.committed(commit);
  assert.equal(red.scripts.length, 1, 'replaced');
  assert.ok(!red.messages.some((m) => m.msg.type === 'sentinel:warn'));

  // Continue anyway on the in-place warning: the tab is let through, so a reload is not warned again.
  const page = { id: 'me', url: commit.url, frameId: 0, tab: { id: 7, url: commit.url } };
  await w.ctx.handlers['warn-pass']({}, page);
  await w.settled();
  const before = w.messages.length;
  await w.on.committed(commit);
  assert.equal(w.messages.filter((m) => m.msg.type === 'sentinel:warn').length, w.messages.slice(0, before).filter((m) => m.msg.type === 'sentinel:warn').length);
});

test('the overlay on a loaded page and the emoji mask are gone', () => {
  const bg = read('background.js');
  const guard = read('content/guard.js');
  assert.doesNotMatch(bg, /const warned/);
  assert.doesNotMatch(guard, /slice\(0, 4\)|steps: \(v\.reasons/, 'one reason, never the list');
  for (const f of ['options.html', 'options.js', 'lib/api.js', 'content/serp.js', 'content/sentinel.css']) assert.doesNotMatch(read(f), /badgeStyle|emoji|\u{1F3AD}/u, f);
  assert.doesNotMatch(read('popup.js'), /Scan this page/);
});

test('one voice: three surfaces, one source of words', () => {
  for (const f of ['block.html', 'popup.html', 'options.html']) assert.match(read(f), /lib\/say\.js/, f);
  for (const f of ['block.js', 'popup.js']) { assert.match(read(f), /SentinelSay/, f); assert.doesNotMatch(read(f), /confirmed scam site/, f); }
  assert.match(read('options.js'), /SentinelSay\.protection/);
  assert.doesNotMatch(read('lib/say.js'), /—/, 'no em dashes');

  const said = Say.page(RED, { stopped: true });
  assert.equal(said.title, 'This is a confirmed scam site');
  assert.equal(said.mask, 'scam-red');
  assert.equal(said.reason, 'A fake sign-in', 'one reason, not four');
  assert.deepEqual(said.action, { kind: 'back', text: 'Take me back to safety' });
  assert.equal(Say.page({ ...RED, realSite: { host: 'paypal.com' } }).action.text, 'Go to the real paypal.com');
  assert.match(Say.page(RED, { closed: true }).line, /recovery guide/, 'it was open: the page says so');
  assert.equal(Say.page({ overall: { badge: 'red', label: 'Virus detected' } }).title, 'Virus detected', 'no threat known: the label, never a guess');
});

test('never a green nobody earned', () => {
  for (const v of [null, undefined, {}]) {
    const said = Say.page(v);
    assert.equal(said.tone, 'none');
    assert.match(said.title, /Not checked/);
  }
  assert.match(Say.page(null, { off: true }).line, /off/);
  assert.match(Say.page(null, { paused: true }).line, /paused/);
  assert.equal(Say.page({ overall: { badge: null } }).title, 'No warning signs');
  const base = { ok: true, account: { signedIn: true, plan: {} }, settings: { enabled: true, warnOnNavigate: true }, live: { resetsAt: Date.now() }, siteAccess: true };
  assert.equal(Say.protection(base).word, 'On');
  assert.equal(Say.protection(null).word, 'Off');
  // Nowhere to sign in from this browser yet: the settings page says to open the app, not to sign in on a dead site.
  assert.match(Say.protection({ ok: true, account: { signedIn: false }, reachable: false }).line, /Sentinel app for Windows.*not live yet/);
  assert.equal(Say.protection({ ...base, settings: { enabled: false } }).word, 'Off');
  assert.equal(Say.protection({ ...base, siteAccess: false }).word, 'Off', 'a browser that has not allowed it is not protected');
  assert.equal(Say.protection({ ...base, locked: 'hours' }).word, 'Paused');
  assert.equal(Say.protection({ ...base, account: { signedIn: true, plan: { modelLocked: true } } }).word, 'Paused');
  // "Model" is the app's word for its versions; the companion says version, and that the confirmed list still works.
  assert.doesNotMatch(Say.protection({ ...base, account: { signedIn: true, plan: { modelLocked: true } } }).line, /model/i);
  assert.match(Say.protection({ ...base, settings: { enabled: true, warnOnNavigate: false } }).title, /will not stop/);
});

test('both browsers: Chrome shows the block page in a private window, Firefox has no split mode to ask for', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'manifest.json'), 'utf8'));
  assert.equal(manifest.incognito, 'split');
  assert.ok(manifest.permissions.includes('declarativeNetRequestWithHostAccess'), 'no new install warning: the sites are already granted');
  assert.deepEqual(manifest.web_accessible_resources[0].resources, ['src/block.html', 'src/masks/*.webp'], 'the block page, and the masks the warning over a page shows; nothing else a page can reach');
  assert.equal(require('../scripts/firefox-manifest').firefoxManifest(manifest).incognito, undefined);
  for (const f of ['scripts/build-extension.js', 'desktop/scripts/sync-shared.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /firefoxManifest\(manifest\)/, `${f}: the one Firefox manifest`);
  assert.match(read('block.js'), /window\.top !== window/, 'never inside a frame');
});

test('the worker takes each question only from the pages that ask it: settings from its own pages, page questions from the script that asks them', async () => {
  const w = worker();
  w.ctx.chrome.runtime.getManifest = () => JSON.parse(read('../manifest.json'));
  await w.ctx.recalled;
  const page = (url) => ({ id: 'me', url, tab: { id: 3 }, frameId: 0 });
  const popup = { id: 'me', url: 'chrome-extension://me/src/popup.html' };
  const refused = (type, msg, sender) => assert.rejects(Promise.resolve().then(() => w.ctx.handlers[type]({ type, ...msg }, sender)), /Not allowed/, `${type} from ${sender.url}`);
  const taken = async (type, msg, sender) => {
    try { await w.ctx.handlers[type]({ type, ...msg }, sender); } catch (err) { assert.doesNotMatch(String(err.message), /Not allowed/, `${type} from ${sender.url}`); }
  };
  for (const type of ['state', 'connect', 'refresh', 'sign-out', 'deep-scan']) {
    await refused(type, { url: 'https://a.test/' }, page('https://evil.test/'));
    await taken(type, { url: 'https://a.test/' }, popup);
  }
  await refused('live-batch', { urls: ['https://a.test/'] }, page('https://evil.test/search?q=x'));
  await refused('live-batch', { urls: ['https://a.test/'] }, popup);
  await taken('live-batch', { urls: ['https://a.test/'] }, page('https://www.google.com/search?q=x'));
  await taken('live-batch', { urls: ['https://a.test/'] }, page('https://discord.com/channels/1'));
  await refused('live-email', { emails: [] }, page('https://evil.test/'));
  await taken('live-email', { emails: [] }, page('https://mail.google.com/mail/u/0/'));
  await refused('override', { url: 'https://bad.test/', action: 'allow' }, page('https://evil.test/'));
  await refused('override', { url: 'https://bad.test/', action: 'allow' }, page('https://www.google.com.evil.test/search?q=x'));
  await taken('override', { url: 'https://bad.test/', action: 'allow' }, page('https://www.google.com/search?q=x'));
  await refused('report', { url: 'https://someone-else.test/', category: 'phishing' }, page('https://evil.test/'));
  await taken('report', { url: 'https://evil.test/login', category: 'phishing' }, page('https://evil.test/'));
  await taken('report', { url: 'https://bad.test/', category: 'phishing' }, w.blockTab);
  await taken('report', { url: 'https://bad.test/', category: 'phishing' }, page('https://www.bing.com/search?q=x'));
});

/* ----------------------------------------------------------- the engine on this device */

const { listFile } = require('../scripts/engine-bundle');
const THREAT_LIST = listFile([{ host: 'listed-only-here.test', threat: 'scam' }]);
const loadThreatList = (w) => w.ctx.loadList(THREAT_LIST.buffer.slice(THREAT_LIST.byteOffset, THREAT_LIST.byteOffset + THREAT_LIST.length));
const COPY = ['https://paypa', '1.com/login'].join('');

test('signed out, this device answers: a listed site is red, a copy of a brand is orange, the rest says it was only checked here, and nothing is sent', async () => {
  const w = worker({ signedOut: true });
  await w.ctx.recalled;
  loadThreatList(w);
  const honest = 'https://example.org/page';
  const { verdicts, device, locked } = await w.ctx.liveBatch(['https://listed-only-here.test/a', COPY, honest], 'quick');
  assert.equal(locked, undefined, 'not "locked": the device is checking');
  assert.equal(device, true);
  assert.equal(verdicts['https://listed-only-here.test/a'].overall.badge, 'red');
  assert.equal(verdicts[COPY].overall.badge, 'orange');
  assert.equal(verdicts[COPY].realSite.host, 'paypal.com');
  assert.equal(verdicts[honest].overall.badge, null);
  assert.equal(verdicts[honest].device, true, 'a clean answer says where it came from');
  assert.equal(verdicts[honest].overall.label, 'Checked on this device');
  assert.deepEqual(w.asked, [], 'not one request left the worker');
});

test('out of weekly minutes, or on a plan without live checks, this device answers as it does signed out, and the scanner is not asked', async () => {
  const signal = 'https://files.example/download?filename=Letter.pdf.exe';
  const states = { hours: "live = { paused: 'hours', resetsAt: Date.now() + 3600e3 }", plan: 'account.plan.features = {}', locked: 'account.plan.modelLocked = true' };
  for (const [name, set] of Object.entries(states)) {
    const w = worker({ tabUrl: COPY });
    await w.ctx.recalled;
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));   // the account check of the start is over
    loadThreatList(w);
    vm.runInContext(set, w.ctx);
    const { verdicts, device, locked } = await w.ctx.liveBatch([COPY, signal, 'https://listed-only-here.test/a', 'https://example.org/'], 'quick');
    assert.equal(locked, undefined, name);
    assert.equal(device, true, name);
    assert.deepEqual(Object.values(verdicts).map((v) => v.overall.badge).sort(), ['orange', 'red', 'yellow', null].sort(), name);
    await w.on.committed({ frameId: 0, tabId: 7, url: COPY });
    assert.ok(w.messages.some((m) => m.msg.type === 'sentinel:warn'), `${name}: the copy is warned over`);
    assert.equal(w.badges.at(-1), '?', name);
    assert.equal((await w.call('real-site', { url: COPY, tabId: 7 })).opened, true, `${name}: the button to the real site works`);
    await w.on.committed({ frameId: 0, tabId: 7, url: signal });
    await w.on.h({ frameId: 0, tabId: 7, url: signal });
    assert.equal(w.badges.at(-1), '?', name);
    assert.deepEqual(w.asked.filter((u) => u.includes('/live/')), [], `${name}: nothing was sent`);
  }
});

test('the minutes run out with the question itself: this device answers, and the second pass never replaces the scanner\'s first answer', async () => {
  const w = worker({ tabUrl: COPY });
  await w.ctx.recalled;
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  w.ctx.fetch = async () => ({ ok: false, status: 402, json: async () => ({ error: { code: 'live_hours_exhausted', message: 'x' } }) });
  const plain = 'https://example.org/a';
  const { verdicts, device } = await w.ctx.liveBatch([plain], 'quick');
  assert.equal(device, true);
  assert.equal(verdicts[plain].device, true);
  vm.runInContext("account.plan.features = { liveScanning: true, liveResearch: true, liveFast: true }", w.ctx);
  w.ctx.chrome.storage.sync.get = async () => ({ liveMode: 'delicate' });
  assert.deepEqual(Object.keys((await w.ctx.liveBatch([plain], 'research')).verdicts), []);
});

test('private link clues stay local, do not spill between shortened URLs and never override evidence', async () => {
  const plain = 'https://reading-room.pages.dev/sign-in/index.html';
  const target = plain + '#student%40school.example';
  const ordinary = plain + '#instructions';
  const blank = { ok: true, url: plain, overall: { badge: null }, reasons: [] };
  const w = worker({ batchVerdict: blank, incognito: true });
  await w.ctx.recalled;
  const { verdicts } = await w.ctx.liveBatch([target, ordinary], 'quick', true);
  assert.deepEqual(w.batches[0].urls, [plain]);
  assert.equal(verdicts[target].overall.badge, 'yellow');
  assert.equal(verdicts[target].reasons[0].id, 'U64');
  assert.equal(verdicts[ordinary].overall.badge, null);
  assert.doesNotMatch(JSON.stringify([w.batches, verdicts[target]]), /student|school|%40/);
  await w.ctx.liveBatch([target], 'quick', false);
  assert.equal(w.batches.length, 2, 'a private result must not seed the normal cache');
  await w.ctx.liveBatch([target], 'quick', true);
  assert.equal(w.batches.length, 3, 'a private request does not reuse a normal result');
  const listed = worker({ batchVerdict: { ...RED, ok: true } });
  await listed.ctx.recalled;
  assert.equal((await listed.ctx.liveBatch([target], 'quick')).verdicts[target].overall.badge, 'red');
  const local = worker({ signedOut: true });
  await local.ctx.recalled;
  await local.on.f({ frameId: 0, tabId: 7, url: target });
  await local.on.f({ frameId: 0, tabId: 7, url: ordinary });
  assert.deepEqual(local.badges, ['?', '']);
  // Account and public-list refreshes are part of starting the worker.
  assert.ok(local.asked.every((url) => /\/auth\/me$|\/threats\.bin$/.test(url)));
  assert.doesNotMatch(JSON.stringify(local.asked), /student|school|%40|reading-room/);
});

test('a local clue cannot override a personal or verified trust decision from the scanner', async () => {
  const url = 'https://files.example/download?filename=Letter.pdf.exe';
  for (const trust of [{ override: 'allow' }, { knowledge: { trusted: true } }, {}]) {
    const blank = { ok: true, url: url.split('?')[0], overall: { badge: null }, reasons: [], ...trust };
    const w = worker({ tabUrl: url, batchVerdict: blank, fetchVerdict: blank });
    await w.ctx.recalled;
    const expected = trust.override || trust.knowledge ? null : 'yellow';
    const { verdicts } = await w.ctx.liveBatch([url], 'quick', true);
    assert.equal(verdicts[url].overall.badge, expected);
    await w.on.committed({ frameId: 0, tabId: 7, url });
    assert.equal(w.badges.at(-1), expected ? '?' : '');
    assert.equal(w.session.length, 0);
  }
});

test('the six new signals work on this device even without an account and never add a blocking rule', async () => {
  const offline = worker({ signedOut: true });
  await offline.ctx.recalled;
  const examples = {
    U59: 'https://roblox.co.nz/users/38493654/profile',
    U60: 'https://short.example/abc?facebook_secure_account%3Fid=1234',
    U61: 'http://id702.agencypartnerdesk.example/',
    U62: 'https://mailing.example/out?next=https%253A%252F%252Fpaypa1.example%252Fsignin',
    U63: 'https://files.example/download?filename=Letter.pdf.exe',
    U64: 'https://reading-room.pages.dev/sign-in/#student%40school.example'
  };
  const { verdicts } = await offline.ctx.liveBatch(Object.values(examples), 'quick');
  for (const [id, u] of Object.entries(examples)) {
    assert.equal(verdicts[u].overall.badge, 'yellow', id);
    assert.equal(verdicts[u].reasons[0].id, id);
    assert.doesNotMatch(JSON.stringify(verdicts[u].reasons), /student|38493654|Letter/);
  }
  assert.deepEqual(offline.session, []);
  assert.deepEqual(offline.asked, []);
});

test('signed in with the scanner away: the same answers, said to be from this device, and never kept as a scanner answer', async () => {
  const w = worker();   // its fetch refuses everything but the account
  await w.ctx.recalled;
  const { verdicts, device } = await w.ctx.liveBatch(['https://example.org/a'], 'quick');
  assert.equal(device, true);
  assert.equal(verdicts['https://example.org/a'].device, true);
  assert.equal((await w.ctx.liveBatch(['https://example.org/a'], 'quick')).device, true, 'asked again, not remembered as an answer');
  assert.ok(w.asked.some((u) => u.includes('/live/batch')), 'the scanner was asked when it could be');
});

test('the words say it when Sentinel is not checking everything: paused, never "on", no emoji, no dash', () => {
  const base = { ok: true, settings: { enabled: true, warnOnNavigate: true }, device: { count: 5 } };
  const out = Say.protection({ ...base, account: { signedIn: false } });
  assert.equal(out.tone, 'paused');
  assert.match(out.title, /on this device only/);
  assert.match(out.line, /no address goes to a scanner/);
  assert.match(out.line, /can still get your browser.s request/);
  assert.match(Say.protection({ ...base, device: null, account: { signedIn: false } }).line, /has not been downloaded yet/);
  const away = Say.protection({ ...base, account: { signedIn: true, plan: {} }, away: true });
  assert.equal(away.tone, 'paused');
  assert.match(away.title, /cannot reach its scanner/);
  assert.equal(Say.protection({ ...base, account: { signedIn: true, plan: {} }, away: false }).tone, 'on');
  for (const s of [out, away]) assert.doesNotMatch(`${s.title} ${s.line}`, /[—–]|[\u{1F300}-\u{1FAFF}]/u);
});

test('the block page for a listed site, or for a copy of a brand, asks no scanner: signed out there is none, and a listed address is not sent', async () => {
  const out = worker({ signedOut: true });
  await out.ctx.recalled;
  loadThreatList(out);
  assert.equal((await out.call('block-real', { url: 'https://listed-only-here.test/a' })).realSite, null);
  assert.equal((await out.call('block-real', { url: COPY })).realSite.host, 'paypal.com', 'the real site comes from the same rule, on the device');
  const inn = worker();
  await inn.ctx.recalled;
  loadThreatList(inn);
  await inn.call('block-real', { url: 'https://listed-only-here.test/a' });
  assert.deepEqual(inn.asked.filter((u) => u.includes('/live/')), [], 'a listed address is not sent to the scanner either');
});

test('signed in, the scanner stops answering: the worker says so in its state, and says it again once the scanner is back', async () => {
  const w = worker({ scannerDown: true });
  await w.ctx.recalled;
  assert.equal((await w.call('state')).away, true, 'the account check that failed is enough');
  const { device } = await w.ctx.liveBatch(['https://example.org/a'], 'quick');
  assert.equal(device, true);
  const up = worker();
  await up.ctx.recalled;
  assert.equal((await up.call('state')).away, false, 'a scanner that answers is not away');
});

test('the connect page says what the popup says: on, paused or off, never more', async () => {
  const site = 'http://127.0.0.1:47821';
  const pair = async (before) => {
    const w = worker();
    w.ctx.chrome.runtime.getManifest = () => ({ version: '1', content_scripts: [{ js: ['src/content/connect.js'], matches: [`${site}/*`] }] });
    await w.ctx.recalled;
    before(w);
    const { said } = await w.call('set-token', { token: 't' }, { id: 'me', url: `${site}/connect`, tab: { id: 7, url: `${site}/connect` } });
    // The page, with the add-on's own script in it.
    const els = {};
    const listeners = [];
    const html = { dataset: {} };
    const ctx = { document: { documentElement: html }, location: { origin: site }, setTimeout: () => 1, clearTimeout() {}, addEventListener: (t, f) => listeners.push(f), removeEventListener() {} };
    ctx.window = Object.assign(ctx, { postMessage: (data) => listeners.slice().forEach((f) => f({ source: vm.runInContext('window', ctx), origin: site, data })),
      UI: { api: async () => ({ token: 't' }), esc: (x) => x, $: (q) => (els[q] = els[q] || {}) } });
    ctx.chrome = { runtime: { sendMessage: async () => ({ ok: true, account: { signedIn: true, plan: { name: 'Free' } }, said }) } };
    vm.createContext(ctx);
    vm.runInContext(read('content/connect.js'), ctx);
    vm.runInContext(fs.readFileSync(path.join(SRC, '..', '..', 'web', 'assets', 'js', 'connect.js'), 'utf8'), ctx);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    return { title: els['[data-title]'].innerHTML, body: els['[data-body]'].textContent };
  };
  const me = (plan, used) => (w) => { const was = w.ctx.fetch; w.ctx.fetch = async (u, i) => (String(u).includes('/auth/me') ? { ok: true, json: async () => ({ user: {}, plan: { features: { liveFast: true }, ...plan }, usage: { liveMinutes: { used: 0, limit: 0 }, fastMinutes: { used, limit: 15 } }, week: { resetsAt: Date.now() + 864e5 } }) } : was(u, i)); };
  assert.equal((await pair(me({}, 0))).title, 'Sentinel is on in this browser');
  const spent = await pair(me({}, 15));
  assert.equal(spent.title, 'Live checks are paused');
  assert.match(spent.body, /^This browser is connected\. This week's live time is used up.*copies of well-known brands are still caught on this device/);
  assert.equal((await pair(me({ modelLocked: true }, 0))).title, 'Live checks are paused');
  const off = await pair((w) => { me({}, 0)(w); w.ctx.chrome.storage.sync.get = async () => ({ enabled: false, apiBase: site }); });
  assert.equal(off.title, 'Live scanning is off');
  assert.doesNotMatch(fs.readFileSync(path.join(SRC, '..', '..', 'web', 'assets', 'js', 'connect.js'), 'utf8'), /protected/i);
});

test('the settings sub-line never prints "undefined", whatever the account holds', () => {
  assert.equal(Say.who({ user: { email: 'a@b.test' }, plan: { name: 'Pro' } }), 'a@b.test · Pro plan');
  assert.equal(Say.who({ user: { email: 'a@b.test' }, plan: {} }), 'a@b.test');
  assert.equal(Say.who({ user: { name: 'Test' }, plan: { id: 'free' } }), 'Signed in');
  assert.equal(Say.who({ plan: { name: 'Free' } }), 'Free plan');
  assert.equal(Say.who(null), 'Signed in');
});

test('no email leaves Firefox before the person allowed it there, whatever the synced setting says', async () => {
  for (const [scheme, data, want] of [['moz-extension', [], false], ['moz-extension', ['personalCommunications'], true], ['chrome-extension', undefined, true]]) {
    const w = worker();
    await w.ctx.recalled;
    const ext = w.ctx.chrome;
    ext.runtime.getURL = (p) => `${scheme}://me/${p}`;
    ext.runtime.getManifest = () => ({ version: '1', content_scripts: [{ js: ['src/content/mail.js'], matches: ['https://mail.google.com/*'] }] });
    ext.permissions.getAll = async () => ({ origins: [], permissions: [], data_collection: data });
    const get = ext.storage.sync.get;
    ext.storage.sync.get = async (k) => ({ ...(await get(k)), emailProtection: true });
    vm.runInContext('account.plan.features.emailLive = true', w.ctx);
    const res = await w.ctx.handlers['live-email']({ emails: [{ key: 'a', subject: 'Hello' }] }, { id: 'me', url: 'https://mail.google.com/mail/u/0/', tab: { id: 7, active: true, url: 'https://mail.google.com/mail/u/0/' } });
    assert.equal(w.asked.some((u) => u.includes('/live/email')), want, `${scheme} ${data}: ${JSON.stringify(res)}`);
    if (!want) assert.equal(res.locked, 'disabled');
  }
});

test('a link in an email goes to no scanner before email may be sent; this device answers, and other pages are as before', async () => {
  const url = 'https://parcels.example/track';
  for (const [name, page, on, scheme, data, want] of [
    ['email protection off', 'https://mail.google.com/mail/u/0/', false, 'chrome-extension', undefined, false],
    ['on, Firefox not asked', 'https://mail.google.com/mail/u/0/', true, 'moz-extension', [], false],
    ['on, allowed in Firefox', 'https://mail.google.com/mail/u/0/', true, 'moz-extension', ['personalCommunications'], true],
    ['on, a browser that does not ask', 'https://mail.google.com/mail/u/0/', true, 'chrome-extension', undefined, true],
    ['not a mail page', 'https://forum.example/thread', false, 'moz-extension', [], true]
  ]) {
    const w = worker({ batchVerdict: { ok: true, url, host: 'parcels.example', threats: {}, reasons: [], overall: { badge: null, label: 'x' } } });
    await w.ctx.recalled;
    const ext = w.ctx.chrome;
    ext.runtime.getURL = (p) => `${scheme}://me/${p}`;
    ext.runtime.getManifest = () => ({ version: '1', content_scripts: [{ js: ['src/content/mail.js'], matches: ['https://mail.google.com/*'] }] });
    ext.permissions.getAll = async () => ({ origins: [], permissions: [], data_collection: data });
    const get = ext.storage.sync.get;
    ext.storage.sync.get = async (k) => ({ ...(await get(k)), emailProtection: on });
    const sender = { id: 'me', url: page, tab: { id: 7, active: true, url: page } };
    const { verdict } = await w.ctx.handlers['hover-check']({ url, text: 'Track my parcel' }, sender);
    assert.equal(w.batches.length, want ? 1 : 0, name);
    assert.equal(Boolean(verdict && verdict.device), !want, `${name}: ${JSON.stringify(verdict)}`);
    if (page.includes('mail')) assert.equal((await w.ctx.handlers['may-mail']({}, sender)).may, want, name);
    else await assert.rejects(async () => w.ctx.handlers['may-mail']({}, sender), /Not allowed/);
  }
});

test('the browser\'s permission given or taken back is written down, which open mail pages hear', async () => {
  const listeners = {};
  const w = worker({ permissionEvents: listeners });
  await w.ctx.recalled;
  const wrote = [];
  const set = w.ctx.chrome.storage.local.set;
  w.ctx.chrome.storage.local.set = async (o) => { wrote.push(...Object.keys(o)); return set(o); };
  for (const change of ['onAdded', 'onRemoved']) {
    wrote.length = 0;
    assert.ok(listeners[change], `${change} is listened to`);
    listeners[change]({ data_collection: ['personalCommunications'] });
    assert.deepEqual(wrote, ['permissionsAt'], change);
  }
});
