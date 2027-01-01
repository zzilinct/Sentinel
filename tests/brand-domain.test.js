'use strict';
process.env.NODE_ENV = 'test';
// The planned domain in brand.json is not Sentinel's until launched is true, and anyone could register it. Until then
// nothing shipped trusts it, asks it anything or sends a person to it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const brand = require('../server/lib/brand');
const skip = brand.launched ? 'launched: the domain is Sentinel\'s' : false;
const NAME = brand.apexDomain;
// A name planned before and dropped: add-ons up to 1.6.1 trusted it, anyone may own it, so it is refused for good.
const FORMER = brand.former;
const NAMES = [NAME, ...FORMER];
const TEXT = /\.(js|json|html|css|txt|xml|webmanifest|ps1|nsh|svg)$/;
const files = (dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => `${dir}/${String(f).replace(/\\/g, '/')}`)
  .filter((f) => TEXT.test(f) && !/\/(node_modules|dist|bundle|companion-firefox)\//.test(f) && fs.statSync(path.join(ROOT, f)).isFile());

test('no shipped source names the domain, but for the add-on\'s one line that refuses it', { skip }, () => {
  const all = [...files('server'), ...files('extension'), ...files('desktop/src'), ...files('desktop/build')];
  assert.ok(all.length > 100, `only ${all.length} files looked at`);
  // Built from the others, and absent until a build has run.
  const found = all.filter((f) => !f.endsWith('background.firefox.js'))
    .flatMap((f) => read(f).split('\n').filter((l) => NAMES.some((n) => l.includes(n))).map((l) => `${f}: ${l.trim().slice(0, 160)}`));
  assert.deepEqual(found.map((l) => l.replace(/,$/, '')), NAMES.map((n) => `extension/src/lib/brand.js: "${n}"`));
  // Pages in web/ carry it only in addresses that are rewritten on the way out (the two tests below).
  for (const f of files('web').filter((x) => !/^web\/[^/]+\.(html|txt|xml)$|^web\/partials\//.test(x))) assert.ok(!read(f).includes(NAME), f);
});

test('the add-on gives the domain no permission, no content script, no way in and no link', { skip }, () => {
  const m = JSON.parse(read('extension/manifest.json'));
  assert.equal(m.homepage_url, `${brand.site}/`);
  assert.deepEqual(m.host_permissions, ['http://127.0.0.1:47821/*', '<all_urls>']);
  assert.deepEqual(m.externally_connectable.matches, ['http://127.0.0.1:47821/*']);
  assert.deepEqual(m.content_scripts.find((c) => c.js.includes('src/content/connect.js')).matches, ['http://127.0.0.1:47821/connect*']);
});

test('the app\'s own server does not trust it, serves no page that names it, and forgets it was ever verified', { skip }, () => {
  const security = require('../server/lib/security');
  assert.throws(() => security.assertSameOrigin({ method: 'POST', headers: { origin: brand.origin } }), /another site/);
  assert.deepEqual(security.corsHeaders({ headers: { origin: brand.origin } }), {});
  assert.ok(!require('../server/lib/scan/lists').DEFAULT_ALLOWLIST.some((h) => h.includes(NAME)));

  const { db } = require('../server/lib/db');
  for (const n of NAMES) db.prepare('INSERT OR IGNORE INTO allowlist (host, added_at) VALUES (?, 1)').run(n);
  require('../server/seed').run({ quiet: true });
  for (const n of NAMES) assert.equal(db.prepare('SELECT COUNT(*) AS n FROM allowlist WHERE host = ?').get(n).n, 0, n);
  assert.ok(!require('../server/lib/mailer').layout('t', 'b').includes(NAME));

  const { serveStatic } = require('../server/lib/http');
  for (const f of fs.readdirSync(path.join(ROOT, 'web')).filter((x) => /\.(html|txt|xml)$/.test(x))) {
    const res = { writeHead() {}, end(b) { this.body = String(b); } };
    serveStatic(path.join(ROOT, 'web'), `/${f}`, { headers: {}, method: 'GET' }, res);
    assert.ok(res.body.length > 100 && !res.body.includes(NAME), `/${f} names ${NAME}`);
  }
});

test('the built website names only the address it is built for', { skip }, () => {
  for (const [args, to] of [[[], brand.site], [['--origin', 'https://pages.example/Sentinel'], 'https://pages.example/Sentinel']]) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-domain-'));
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-static.js'), '--out', out, ...args], { cwd: ROOT, stdio: 'pipe' });
    const built = fs.readdirSync(out, { recursive: true }).map(String).filter((f) => TEXT.test(f));
    // Firefox's update file names the add-on by its id, companion@ the domain: a name, never an address asked.
    assert.doesNotMatch(fs.readFileSync(path.join(out, 'firefox-updates.json'), 'utf8').replaceAll(`companion@${NAME}`, ''), new RegExp(NAME));
    for (const f of built.filter((x) => x !== 'firefox-updates.json')) assert.ok(!fs.readFileSync(path.join(out, f), 'utf8').includes(NAME), `${f} names ${NAME}`);
    for (const f of built.filter((x) => /^[a-z]+\.html$/.test(x))) {
      for (const [, url] of fs.readFileSync(path.join(out, f), 'utf8').matchAll(/(?:rel="canonical" href|property="og:(?:url|image)" content)="([^"]*)"/g)) assert.ok(url.startsWith(to), `${f}: ${url}`);
    }
    assert.match(fs.readFileSync(path.join(out, 'llms.txt'), 'utf8'), new RegExp(`\\(${to}/recover\\)`));
    fs.rmSync(out, { recursive: true, force: true });
  }
});

/** The add-on's worker with these things saved; every address it asks for is kept. */
function worker({ sync = {}, local = {} }) {
  if (!('agreed' in local)) local.agreed = 1;   // the person said yes (lib/store.js); companion-consent.test.js covers the rest
  const asked = [], opened = [], on = {};
  const listener = (name) => ({ addListener: (f) => { on[name] = f; } });
  const area = (store) => ({
    get: async (k) => { const keys = k == null ? Object.keys(store) : typeof k === 'string' ? [k] : Array.isArray(k) ? k : Object.keys(k); return Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, store[x]])); },
    set: async (o) => { Object.assign(store, o); },
    remove: async (k) => { for (const x of [].concat(k)) delete store[x]; }
  });
  const noop = () => {};
  const ext = {
    runtime: { id: 'me', getURL: (p) => `chrome-extension://me/${p}`, getManifest: () => ({ content_scripts: [], version: '1' }), openOptionsPage: () => opened.push('options'), onMessage: listener('m'), onMessageExternal: listener('external'), onInstalled: listener('installed'), onStartup: listener('s') },
    storage: { local: area(local), session: area({}), sync: area(sync), onChanged: listener('c') },
    tabs: { sendMessage: async () => null, get: async () => ({ id: 7, url: 'https://plain.example/' }), create: async ({ url }) => opened.push(url), query: async () => [], update: async () => {}, onRemoved: listener('r'), onActivated: listener('a') },
    action: { setBadgeText: noop, setBadgeBackgroundColor: noop, setTitle: noop },
    alarms: { create: noop, onAlarm: listener('al') }, contextMenus: { create: noop, onClicked: listener('cm') }, notifications: { create: noop },
    webNavigation: Object.fromEntries(['onBeforeNavigate', 'onErrorOccurred', 'onCommitted', 'onCompleted', 'onHistoryStateUpdated', 'onReferenceFragmentUpdated'].map((n) => [n, listener(n)])),
    permissions: { contains: async () => true }, scripting: { executeScript: async () => undefined }
  };
  const flat = (f) => read(`extension/src/${f}`).replace(/^import\s+[^;]+;\s*$/gm, '').replace(/^export\s+(?=(const|let|function|class|async)\b)/gm, '');
  const ctx = { chrome: ext, crypto: globalThis.crypto, TextEncoder, URL, btoa, atob, Uint8Array, AbortController, AbortSignal, setTimeout, clearTimeout, console, Promise,
    fetch: async (u) => {
      asked.push(String(u));
      if (String(u).startsWith('http://127.0.0.1:47821/api/v1/auth/me') && local.authToken) return { ok: true, status: 200, json: async () => ({ user: {}, plan: { features: { liveFast: true } }, usage: { liveMinutes: {} }, week: {} }) };
      throw new Error('offline');
    } };
  vm.createContext(ctx);
  vm.runInContext(`${['lib/store.js', 'lib/look.js', 'lib/say.js', 'lib/brand.js', 'lib/api.js', 'lib/engine.js', 'lib/device.js', 'lib/pwalarm.js', 'background.js'].map(flat).join('\n')}\n;this.handlers = handlers; this.recalled = recalled; this.recoverUrl = recoverUrl; this.safeBase = safeBase;`, ctx);
  const page = { id: 'me', url: 'chrome-extension://me/src/popup.html' };
  return { asked, opened, on, ctx, sync, local, state: async () => { await ctx.recalled; return ctx.handlers.state({}, page); } };
}

test('an add-on updated with the old address saved drops it, asks it nothing, and works on this device', { skip }, async () => {
  for (const sync of [{}, { apiBase: brand.origin }, ...NAMES.flatMap((n) => [{ apiBase: `https://${n}` }, { apiBase: `https://www.${n}` }])]) {
    const w = worker({ sync });
    await w.on.installed({ reason: 'update' });
    await w.on.onCommitted({ frameId: 0, tabId: 7, url: 'https://plain.example/' });
    const s = await w.state();
    assert.deepEqual([w.sync.apiBase, s.settings.apiBase, s.reachable, s.account.signedIn, s.locked], [undefined, '', false, false, 'signed_out']);
    assert.match(require('../extension/src/lib/say.js').protection({ ok: true, ...s }).title, /on this device only/);
    assert.deepEqual(w.asked.filter((u) => NAMES.some((n) => u.includes(n))), []);
    assert.equal(w.ctx.recoverUrl(s.settings.apiBase, 'password'), `${brand.site}/recover#happened=password`);
    // The guide of an app on this computer: behind a ?, which an app older than 1.25.3 reads, and nothing leaves the computer.
    for (const own of ['http://127.0.0.1:47821', 'http://localhost:3000']) assert.equal(w.ctx.recoverUrl(own, 'file'), `${own}/recover?happened=file`);
    assert.equal(w.ctx.recoverUrl('https://127.0.0.1.example', 'file'), 'https://127.0.0.1.example/recover#happened=file');
    assert.equal(w.ctx.recoverUrl('', ''), `${brand.site}/recover`);
    // A page on that domain cannot sign the add-on in to a server of its own.
    const answer = await new Promise((done) => w.on.external({ type: 'sentinel:connect', token: 'x' }, { origin: brand.origin }, done));
    assert.equal(answer.ok, false);
    assert.equal(w.local.authToken, undefined);
  }
  const fresh = worker({});
  await fresh.on.installed({ reason: 'install' });
  assert.deepEqual(fresh.opened, ['options']);
});

test('an add-on connected to the app on this computer stays connected', { skip }, async () => {
  const app = 'http://127.0.0.1:47821';
  // The second: paired here, then the old address synced over it from another browser.
  // The third: the browser's sync lost the address, the sign-in is still here.
  for (const saved of [{ apiBase: app }, { apiBase: brand.origin }, {}]) {
    const w = worker({ sync: saved, local: { authToken: 'paired' } });
    await w.on.installed({ reason: 'update' });
    const s = await w.state();
    assert.deepEqual([w.sync.apiBase, s.settings.apiBase, s.account.signedIn, w.local.authToken], [saved.apiBase === app ? app : undefined, app, true, 'paired']);
    assert.deepEqual(w.asked.filter((u) => u.includes(NAME)), []);
  }
  const { safeBase } = worker({}).ctx;
  for (const good of [app, 'https://sentinel.example.org', `https://not${NAME}`]) assert.equal(safeBase(good), good);
  for (const bad of [...NAMES.flatMap((n) => [`https://a.b.${n}`, `https://${n}.`, `https://${n.toUpperCase()}`]), 'nonsense', '']) assert.equal(safeBase(bad), '');
});

test('a dropped name stays refused after launch, and is named on no page', () => {
  assert.ok(FORMER.includes('usesentinel.technology') && !FORMER.includes(NAME));
  assert.ok(FORMER.every((n) => brand.retired.includes(n)));
  for (const f of files('web')) for (const n of FORMER) assert.ok(!read(f).includes(n), `${f} names ${n}`);
});
