'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

require('../desktop/scripts/sync-shared.js');
const { judgeAddon, judgeSearch, judgePolicies } = require('../server/lib/scan/addons');
const checkup = require('../desktop/src/checkup.js');
const { readChromiumProfile, readGeckoProfile, patternOrigin, isManaged } = checkup._test;

const STORE = 'https://clients2.google.com/service/update2/crx';

test('add-ons people really use are left alone', () => {
  // An ad blocker or password manager: every site and strong rights, from the store.
  const blocker = judgeAddon({ name: 'uBlock Origin', source: 'store', fromStore: true, permissions: ['webRequest', 'webRequestBlocking', 'storage'], hosts: ['<all_urls>'] });
  assert.equal(blocker.badge, null);
  assert.ok(blocker.reasons.some((r) => r.id === 'A07'), 'what it can do is still said');
  const manager = judgeAddon({ name: 'Bitwarden Password Manager', source: 'store', fromStore: true, permissions: ['cookies', 'nativeMessaging', 'tabs'], hosts: ['https://*/*'] });
  assert.equal(manager.badge, null);
  // A developer's own add-on, loaded from a folder, that touches one site.
  assert.equal(judgeAddon({ name: 'My test', source: 'unpacked', permissions: ['storage'], hosts: ['https://example.com/*'] }).badge, null);
  // A store add-on that sets a known search engine is described, not flagged.
  const bing = judgeAddon({ name: 'Bing search', source: 'store', fromStore: true, searchUrl: 'https://www.bing.com/search?q={searchTerms}' });
  assert.equal(bing.badge, null);
  assert.deepEqual(bing.notes, ['Sets your search engine to Bing.']);
  // On a company computer, a policy add-on is the company's.
  assert.equal(judgeAddon({ name: 'Company SSO', source: 'policy', fromStore: false, hosts: ['<all_urls>'] }, { managed: true }).badge, null);
});

test('add-ons that unwanted software plants are flagged, and never red', () => {
  const cases = [
    ['outside the store', { name: 'PDF Converter Pro', source: 'outside', fromStore: false }, 'yellow'],
    ['outside the store, every site, cookies', { name: 'Coupon Helper', source: 'outside', fromStore: false, permissions: ['cookies'], hosts: ['<all_urls>'] }, 'orange'],
    ['forced in by a policy', { name: 'Search Tool', source: 'policy', fromStore: false }, 'orange'],
    ['loaded by a start command', { name: 'Helper', source: 'commandline', hosts: ['*://*/*'] }, 'orange'],
    ['changes search to an unknown engine', { name: 'Weather', source: 'store', fromStore: true, searchUrl: 'https://search.weathertabs-now.xyz/q?s={searchTerms}' }, 'yellow'],
    ['a bank\'s name, not from a store', { name: 'Chase Secure Login', source: 'external', fromStore: false }, 'orange'],
    ['unsigned Firefox add-on with every site', { name: 'Video Saver', source: 'outside', fromStore: false, signed: false, hosts: ['<all_urls>'] }, 'orange']
  ];
  for (const [what, addon, badge] of cases) {
    const v = judgeAddon(addon);
    assert.equal(v.badge, badge, `${what}: ${JSON.stringify(v.reasons)}`);
    assert.ok(v.reasons.every((r) => r.text && !/—/.test(r.text)), 'every reason explains itself, without em dashes');
  }
  const worst = judgeAddon({ name: 'PayPal Wallet', source: 'commandline', fromStore: false, signed: false, permissions: ['cookies', 'proxy', 'debugger'], hosts: ['<all_urls>'], searchUrl: 'http://findit.example/q={searchTerms}' });
  assert.equal(worst.badge, 'orange', 'no list of known bad add-ons, so no confirmed verdict');
  // An ordinary word that is also a brand ("Wise") is only weighed when the add-on is already outside the store.
  assert.equal(judgeAddon({ name: 'Wise Volume Booster', source: 'store', fromStore: true }).reasons.length, 0);
});

test('search engines: the known ones, and the rest', () => {
  assert.equal(judgeSearch('{google:baseURL}search?q={searchTerms}').engine, 'Google');
  assert.equal(judgeSearch('https://www.google.co.uk/search?q={searchTerms}').known, true);
  assert.equal(judgeSearch('https://duckduckgo.com/?q={searchTerms}').engine, 'DuckDuckGo');
  assert.equal(judgeSearch('https://uk.search.yahoo.com/search?p={searchTerms}').known, true);
  assert.deepEqual(judgeSearch('https://search.mytab-search.net/s?q={searchTerms}'), { host: 'search.mytab-search.net', known: false, engine: null });
  // A look-alike is not the engine.
  assert.equal(judgeSearch('https://google.search-results.example/q={searchTerms}').known, false);
  assert.equal(judgeSearch('').host, null);
});

test('policies: a hijack on a home computer, normal on a managed one', () => {
  assert.equal(judgePolicies([]), null);
  assert.equal(judgePolicies(['ExtensionInstallForcelist', 'DefaultSearchProviderSearchURL']).badge, 'orange');
  assert.equal(judgePolicies(['ExtensionInstallForcelist'], { managed: true }).badge, null);
  const quiet = judgePolicies(['MetricsReportingEnabled']);
  assert.equal(quiet.badge, null);
  assert.deepEqual(quiet.risky, []);
  assert.equal(isManaged({ USERDOMAIN: 'CONTOSO', COMPUTERNAME: 'LAPTOP-1' }), true);
  assert.equal(isManaged({ USERDOMAIN: 'LAPTOP-1', COMPUTERNAME: 'laptop-1' }), false);
});

test('notification permission patterns become origins', () => {
  assert.equal(patternOrigin('https://news.example.com:443,*'), 'https://news.example.com');
  assert.equal(patternOrigin('[*.]prize-alerts.example,*'), 'https://prize-alerts.example');
  assert.equal(patternOrigin('*,*'), null);
  assert.equal(patternOrigin('chrome-extension://abc,*'), null);
});

// Fixture profiles, written to a temporary folder: settings files only, as the browsers lay them out.
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function fixtureRoots() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-checkup-test-'));
  const local = path.join(tmp, 'Local');
  const roaming = path.join(tmp, 'Roaming');
  const chrome = path.join(local, 'Google', 'Chrome', 'User Data', 'Default');
  writeJson(path.join(chrome, 'Preferences'), {
    profile: { name: 'Person 1', content_settings: { exceptions: { notifications: {
      'https://news.example.com:443,*': { setting: 1 }, 'https://blocked.example:443,*': { setting: 2 }, '[*.]prize-alerts.example,*': { setting: 1 }
    } } } },
    session: { restore_on_startup: 4, startup_urls: ['https://start.example/', 'chrome://newtab/'] }
  });
  writeJson(path.join(chrome, 'Secure Preferences'), {
    extensions: { settings: {
      aaaa: { location: 1, path: 'aaaa/1.0_0' },
      bbbb: { location: 4, path: path.join(tmp, 'dev-addon') },
      cccc: { location: 9, path: 'cccc/2.1_0', disable_reasons: 0 },
      dddd: { location: 5, path: 'dddd/1' },
      eeee: { location: 1, path: 'eeee/1', was_installed_by_default: true }
    } },
    default_search_provider_data: { template_url_data: { short_name: 'MyTab', url: 'https://search.mytab-search.net/s?q={searchTerms}' } }
  });
  writeJson(path.join(chrome, 'Extensions', 'aaaa', '1.10_0', 'manifest.json'), { name: '__MSG_appName__', default_locale: 'en', version: '1.0', update_url: STORE, permissions: ['storage'] });
  writeJson(path.join(chrome, 'Extensions', 'aaaa', '1.10_0', '_locales', 'en', 'messages.json'), { appname: { message: 'Dark Reader' } });
  writeJson(path.join(chrome, 'Extensions', 'aaaa', '1.9_0', 'manifest.json'), { name: 'An older version', version: '1.9' });   // 1.10 is the newer folder
  writeJson(path.join(tmp, 'dev-addon', 'manifest.json'), { name: 'My dev add-on', version: '0.1', permissions: [] });
  writeJson(path.join(chrome, 'Extensions', 'cccc', '2.1_0', 'manifest.json'), {
    name: 'Search Defender', version: '2.1', update_url: 'https://updates.searchdefender.example/crx', permissions: ['cookies'], host_permissions: ['<all_urls>'],
    chrome_settings_overrides: { search_provider: { search_url: 'https://search.mytab-search.net/s?q={searchTerms}' } }
  });
  writeJson(path.join(chrome, 'Extensions', 'dddd', '1', 'manifest.json'), { name: 'Built in', version: '1' });
  // A second folder that is not a profile.
  writeJson(path.join(local, 'Google', 'Chrome', 'User Data', 'System Profile', 'Preferences'), {});

  const fox = path.join(roaming, 'Mozilla', 'Firefox', 'Profiles', 'abcd1234.default-release');
  writeJson(path.join(fox, 'extensions.json'), { addons: [
    { id: 'ublock@example', type: 'extension', location: 'app-profile', active: true, signedState: 2, sourceURI: 'https://addons.mozilla.org/firefox/downloads/file/1/x.xpi', defaultLocale: { name: 'uBlock Origin' }, userPermissions: { permissions: ['webRequest'], origins: ['<all_urls>'] } },
    { id: 'shop@example', type: 'extension', location: 'winreg-app-user', active: true, signedState: 0, defaultLocale: { name: 'Shopping Deals' }, userPermissions: { permissions: ['cookies'], origins: ['<all_urls>'] } },
    { id: 'screenshots@mozilla.org', type: 'extension', location: 'app-builtin', active: true },
    // As Firefox 156 writes its own add-ons (seen on CI): no signedState, no isBuiltin, only the location says so.
    { id: 'webcompat@mozilla.org', type: 'extension', location: 'app-builtin-addons', active: true, sourceURI: null, rootURI: 'resource://builtin-addons/webcompat/', defaultLocale: { name: 'Web Compatibility Interventions' }, userPermissions: { permissions: ['webRequestBlocking'], origins: ['<all_urls>'] } },
    { id: 'theme@example', type: 'theme', location: 'app-profile', active: true }
  ] });
  fs.writeFileSync(path.join(fox, 'prefs.js'), 'user_pref("browser.startup.homepage", "https://home.example/|about:home");\n');
  return { tmp, local, roaming, chrome, fox };
}

test('a Chromium profile is read for add-ons, notifications, search and startup pages, and nothing else', () => {
  const { tmp, chrome } = fixtureRoots();
  try {
    const p = readChromiumProfile(chrome);
    assert.equal(p.name, 'Person 1');
    const byId = Object.fromEntries(p.addons.map((a) => [a.id, a]));
    assert.deepEqual(Object.keys(byId).sort(), ['aaaa', 'bbbb', 'cccc'], 'built-in and default add-ons are the browser\'s own');
    assert.equal(byId.aaaa.name, 'Dark Reader', 'names are looked up in the add-on\'s translations');
    assert.equal(byId.aaaa.source, 'store');
    assert.equal(byId.bbbb.source, 'unpacked');
    assert.equal(byId.cccc.source, 'policy');
    assert.equal(byId.cccc.fromStore, false);
    assert.equal(byId.cccc.searchUrl, 'https://search.mytab-search.net/s?q={searchTerms}');
    assert.deepEqual(p.notifications.sort(), ['https://news.example.com', 'https://prize-alerts.example'], 'only sites that are allowed');
    assert.equal(p.search.url, 'https://search.mytab-search.net/s?q={searchTerms}');
    assert.deepEqual(p.startup, ['https://start.example/'], 'only web pages');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('a Firefox profile is read for its add-ons and home page', () => {
  const { tmp, fox } = fixtureRoots();
  try {
    const p = readGeckoProfile(fox);
    assert.equal(p.name, 'default-release');
    assert.deepEqual(p.addons.map((a) => a.id), ['ublock@example', 'shop@example']);
    assert.equal(p.addons[0].source, 'store');
    assert.equal(p.addons[1].source, 'external');
    assert.equal(p.addons[1].signed, false);
    assert.deepEqual(p.startup, ['https://home.example/']);
    assert.deepEqual(p.notifications, [], 'no permissions file: no notification sites');
    // Firefox keeps permissions in SQLite; it is read from a copy, and only notifications that are allowed count.
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(fox, 'permissions.sqlite'));
    db.exec('CREATE TABLE moz_perms (id INTEGER PRIMARY KEY, origin TEXT, type TEXT, permission INTEGER, expireType INTEGER, expireTime INTEGER, modificationTime INTEGER)');
    const put = db.prepare('INSERT INTO moz_perms (origin, type, permission) VALUES (?, ?, ?)');
    put.run('https://alerts.example', 'desktop-notification', 1);
    put.run('https://quiet.example', 'desktop-notification', 2);
    put.run('https://camera.example', 'camera', 1);
    db.close();
    const before = fs.readFileSync(path.join(fox, 'permissions.sqlite'));
    assert.deepEqual(readGeckoProfile(fox).notifications, ['https://alerts.example']);
    assert.ok(fs.readFileSync(path.join(fox, 'permissions.sqlite')).equals(before), 'the browser\'s own file is untouched');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the whole checkup: judged, addresses gathered for the fast scan, verdicts put back', async () => {
  const { tmp, local, roaming } = fixtureRoots();
  try {
    const policies = async (key) => (key === 'Google\\Chrome' ? ['ExtensionInstallForcelist'] : []);
    const result = await checkup.collect({ local, roaming, policies, managed: false, present: async () => [] });
    assert.deepEqual(result.browsers.map((b) => b.id), ['chrome', 'firefox']);
    const chrome = result.browsers[0];
    assert.equal(chrome.policies.badge, 'orange');
    assert.equal(chrome.places.addons, 'chrome://extensions');
    const p = chrome.profiles[0];
    assert.equal(p.addons.find((a) => a.id === 'cccc').badge, 'orange');
    assert.equal(p.addons.find((a) => a.id === 'aaaa').badge, null);
    assert.equal(p.search.badge, 'yellow');
    assert.equal(result.browsers[1].profiles[0].addons.find((a) => a.id === 'shop@example').badge, 'orange');

    const urls = checkup.addressesOf(result);
    assert.deepEqual(urls.sort(), ['https://home.example/', 'https://news.example.com/', 'https://prize-alerts.example/', 'https://search.mytab-search.net/', 'https://start.example/']);
    checkup.attach(result, {
      'https://prize-alerts.example/': { overall: { badge: 'orange', label: 'Likely scam' }, reasons: [{ text: 'Prize bait in the name' }] },
      'https://news.example.com/': { overall: { badge: null, label: 'No issues found' }, reasons: [] }
    });
    const prize = p.notifications.find((n) => n.origin === 'https://prize-alerts.example');
    assert.deepEqual(prize.verdict, { badge: 'orange', label: 'Likely scam', reason: 'Prize bait in the name' });
    assert.equal(p.notifications.find((n) => n.origin === 'https://news.example.com').verdict.badge, null);
    assert.equal(p.startup[0].verdict, null, 'not checked is not the same as clear');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the checkup only reads: no browser file is written, and it is wired read-only', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'checkup.js'), 'utf8');
  assert.doesNotMatch(src, /writeFile|appendFile|rename|unlink|\bspawn\(|reg', \['(add|delete)/, 'checkup.js writes nothing outside its own temporary copy');
  const main = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'main.js'), 'utf8');
  assert.match(main, /apiCall\('\/api\/v1\/live\/batch', \{ urls: urls\.slice\(i, i \+ 60\), private: true, mode: 'fast', purpose: 'checkup' \}\)/, 'sites are checked by address, kept out of history, without spending live-scanning minutes');
  assert.match(main, /checkup\.collectAside\(\)/, 'the files are read on a worker thread, not the app\'s main process');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'preload.js'), 'utf8'), /browserCheckup:/);
});

// Firefox keeps its search engine in a mozLz4 file: written here as one LZ4 block of literals, which is valid LZ4.
function mozLz4Literal(text) {
  const buf = Buffer.from(text, 'utf8');
  const head = Buffer.alloc(12);
  head.write('mozLz40\0', 'latin1');
  head.writeUInt32LE(buf.length, 8);
  const ext = [];
  if (buf.length >= 15) { let n = buf.length - 15; while (n >= 255) { ext.push(255); n -= 255; } ext.push(n); }
  return Buffer.concat([head, Buffer.from([Math.min(buf.length, 15) << 4, ...ext]), buf]);
}

test('mozLz4: literals and back-references are decoded, a broken file is refused', () => {
  const { mozLz4 } = checkup._test;
  const head = Buffer.alloc(12);
  head.write('mozLz40\0', 'latin1');
  head.writeUInt32LE(12, 8);
  // "abc", then 9 bytes copied from 3 back: the overlapping copy LZ4 uses for runs.
  assert.equal(mozLz4(Buffer.concat([head, Buffer.from([0x35, 0x61, 0x62, 0x63, 3, 0])])).toString(), 'abcabcabcabc');
  const long = JSON.stringify({ engines: Array.from({ length: 40 }, (_, i) => ({ _name: `e${i}` })) });
  assert.equal(mozLz4(mozLz4Literal(long)).toString(), long);
  assert.throws(() => mozLz4(Buffer.from('not a mozlz4 file')));
  assert.throws(() => mozLz4(Buffer.concat([head, Buffer.from([0x15, 0x61, 9, 0])])), /bad block/, 'a reference before the start');
});

test('Firefox: the search engine from search.json.mozlz4, only profiles in profiles.ini, sync add-ons from the store', async () => {
  const { tmp, local, roaming, fox } = fixtureRoots();
  try {
    const ffRoot = path.join(roaming, 'Mozilla', 'Firefox');
    fs.writeFileSync(path.join(ffRoot, 'profiles.ini'), '[Install308046B0AF4A39CB]\r\nDefault=Profiles/abcd1234.default-release\r\n\r\n[Profile0]\r\nName=Work\r\nIsRelative=1\r\nPath=Profiles/abcd1234.default-release\r\n\r\n[General]\r\nVersion=2\r\n');
    // A leftover folder profiles.ini no longer lists, with an add-on that would be flagged.
    const stale = path.join(ffRoot, 'Profiles', 'zzzz9999.old');
    writeJson(path.join(stale, 'extensions.json'), { addons: [{ id: 'old@example', type: 'extension', location: 'app-profile', active: true, signedState: 0, defaultLocale: { name: 'Old Toolbar' } }] });
    // Newer Firefox: the default named by id. A user engine nobody knows.
    fs.writeFileSync(path.join(fox, 'search.json.mozlz4'), mozLz4Literal(JSON.stringify({
      version: 10, metaData: { defaultEngineId: 'u1', defaultEngineIdHash: 'x' },
      engines: [{ id: 'google', _name: 'Google', _isAppProvided: true }, { id: 'u1', _name: 'Find It', _loadPath: '[user]', _urls: [{ template: 'https://find.it-search.example/q?s={searchTerms}', params: [] }] }]
    })));
    const data = JSON.parse(fs.readFileSync(path.join(fox, 'extensions.json'), 'utf8'));
    data.addons.push({ id: 'synced@example', type: 'extension', location: 'app-profile', active: true, signedState: 2, installTelemetryInfo: { source: 'sync' }, defaultLocale: { name: 'Synced' } });
    fs.writeFileSync(path.join(fox, 'extensions.json'), JSON.stringify(data));

    const result = await checkup.collect({ local, roaming, policies: async () => [], managed: false, present: async () => [{ name: 'DuckDuckGo' }, { name: 'Firefox', data: [{}] }] });
    const ff = result.browsers.find((b) => b.id === 'firefox');
    assert.deepEqual(ff.profiles.map((p) => p.name), ['Work'], 'the name from profiles.ini; the leftover folder is left out');
    const p = ff.profiles[0];
    assert.equal(p.search.name, 'Find It');
    assert.equal(p.search.host, 'find.it-search.example');
    assert.equal(p.search.badge, 'yellow');
    assert.equal(p.addons.find((a) => a.id === 'synced@example').source, 'store');
    assert.ok(checkup.addressesOf(result).includes('https://find.it-search.example/'));
    assert.deepEqual(result.unchecked, ['DuckDuckGo'], 'a browser it cannot read is named, not left out');
    assert.ok(result.looked.includes('Opera GX'));

    // Firefox's own engines are known by its list, whatever their address; older files name the default instead.
    fs.writeFileSync(path.join(fox, 'search.json.mozlz4'), mozLz4Literal(JSON.stringify({
      version: 6, metaData: { current: 'Amazon.com', hash: 'x' }, engines: [{ _name: 'Amazon.com', _loadPath: '[app]amazondotcom@search.mozilla.org', _urls: [{ template: 'https://www.amazon.com/s?k={searchTerms}' }] }]
    })));
    const again = await checkup.collect({ local, roaming, policies: async () => [], managed: false, present: async () => [] });
    const s = again.browsers.find((b) => b.id === 'firefox').profiles[0].search;
    assert.equal(s.name, 'Amazon.com');
    assert.equal(s.known, true);
    assert.equal(s.badge, null);
    // No choice made: the browser's own default, nothing to show.
    fs.writeFileSync(path.join(fox, 'search.json.mozlz4'), mozLz4Literal(JSON.stringify({ version: 10, metaData: {}, engines: [{ id: 'google', _name: 'Google', _isAppProvided: true }] })));
    assert.equal(checkup._test.geckoSearch(fox), null);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('an add-on the browser itself records as from its store is not called an outside one', async () => {
  const { tmp, local, roaming } = fixtureRoots();
  try {
    const root = path.join(roaming, 'Opera Software', 'Opera GX Stable', 'Default');
    const manifest = { name: 'A store add-on', version: '1' };   // Opera GX's own: no update_url (seen on CI, GX 154)
    writeJson(path.join(root, 'Preferences'), {});
    writeJson(path.join(root, 'Secure Preferences'), { extensions: { settings: { ssss: { location: 1, from_webstore: true, manifest }, nnnn: { location: 1, manifest } } } });
    const result = await checkup.collect({ local, roaming, policies: async () => [], managed: false, present: async () => [] });
    const addons = result.browsers.find((b) => b.id === 'operagx').profiles[0].addons;
    assert.deepEqual(addons.map((a) => [a.id, a.source, a.badge]), [['ssss', 'store', null], ['nnnn', 'outside', 'yellow']]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('Opera and Opera GX: one profile in the folder itself, read from the one browser list', async () => {
  const { tmp, local, roaming } = fixtureRoots();
  try {
    const { BROWSERS } = require('../desktop/src/browsers');
    assert.ok(BROWSERS.find((b) => b.id === 'opera').data.some((d) => d.name === 'Opera GX'));
    // Opera 137 keeps a Default folder and its add-ons under extensions.opsettings (seen on CI); older ones, neither.
    for (const [dir, ext, sub, key] of [['Opera Stable', 'oooo', '', 'settings'], ['Opera GX Stable', 'gggg', 'Default', 'opsettings']]) {
      const root = path.join(roaming, 'Opera Software', dir, sub);
      writeJson(path.join(root, 'Preferences'), { session: { restore_on_startup: 4, startup_urls: [`https://${ext}.example/`] } });
      writeJson(path.join(root, 'Secure Preferences'), { extensions: { [key]: { [ext]: { location: 4, path: path.join(tmp, `${ext}-addon`) } } } });
      writeJson(path.join(tmp, `${ext}-addon`, 'manifest.json'), { name: `Addon ${ext}`, version: '1', host_permissions: ['<all_urls>'] });
    }
    const result = await checkup.collect({ local, roaming, policies: async () => [], managed: false, present: async () => [] });
    const opera = result.browsers.find((b) => b.id === 'opera');
    const gx = result.browsers.find((b) => b.id === 'operagx');
    assert.equal(gx.name, 'Opera GX');
    assert.equal(gx.open, 'opera', '"Open" brings Opera forward, the one browser Windows knows');
    assert.equal(opera.places.addons, 'opera://extensions');
    assert.deepEqual(opera.profiles[0].addons.map((a) => [a.id, a.source, a.badge]), [['oooo', 'unpacked', 'yellow']]);
    assert.deepEqual(gx.profiles[0].startup, ['https://gggg.example/']);
    assert.deepEqual(gx.profiles[0].addons.map((a) => a.id), ['gggg']);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('collectAside reads on a worker thread and gives the same answer', async () => {
  const { tmp, local, roaming } = fixtureRoots();
  try {
    const result = await checkup.collectAside({ local, roaming, managed: false });
    const chrome = result.browsers.find((b) => b.id === 'chrome');
    assert.ok(chrome.profiles[0].addons.some((a) => a.id === 'cccc' && a.badge === 'orange'));
    assert.ok(result.browsers.some((b) => b.id === 'firefox'));
    assert.ok(Array.isArray(result.unchecked));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('Edge: its own Preferences layout, from a real Edge 153 profile (CI), is read for notifications and search', async () => {
  const { tmp, local, roaming } = fixtureRoots();
  try {
    const edge = path.join(local, 'Microsoft', 'Edge', 'User Data', 'Default');
    // As Edge 153 wrote it on CI with an add-on that sets the search engine: no template_url_data (the person never
    // chose), the engine in use mirrored, Edge's own change history beside it, and Edge's extra notification lists
    // next to Chromium's "notifications" (the allowed site is put in Chromium's own format, which Edge honours: CI).
    writeJson(path.join(edge, 'Preferences'), {
      default_search_provider: { reset_occurred: false },
      default_search_provider_data: { mirrored_template_url_data: {
        alternate_urls: [], favicon_url: 'https://find.weather-tab.test/favicon.ico', id: '0', input_encodings: ['UTF-8'], is_active: 1,
        keyword: 'wthr', prepopulate_id: 0, safe_for_autoreplace: false, short_name: 'Weather Search', suggestions_url: '',
        synced_guid: 'd90351a1-e1de-4757-8477-5a7ff0450fb7', url: 'https://find.weather-tab.test/q?s={searchTerms}', usage_count: 0
      } },
      edge: { default_search_provider: { change_history: [{ cause: 3, count: 1, from: { keyword: 'bing.com', prepopulateId: 1 }, material: true, source: 2, time: '13435879749437190', to: { keyword: 'wthr', prepopulateId: 0 }, version: '153.0.4234.48' }] } },
      profile: { content_settings: { exceptions: {
        abusive_notification_permissions: {}, disruptive_notification_permissions: {}, edge_notification_referrer_chain_blocked: {},
        notification_interactions: {}, notification_permission_review: {}, suspicious_notification_ids: {},
        notifications: { 'https://example-notify.test:443,*': { last_modified: '13435879749437190', setting: 1 }, 'https://blocked-notify.test:443,*': { last_modified: '13435879749437190', setting: 2 } }
      } } }
    });
    writeJson(path.join(edge, 'Secure Preferences'), { session: { restore_on_startup: 4, startup_urls: ['https://startup-page.test/'] } });
    const result = await checkup.collect({ local, roaming, policies: async () => [], managed: false, present: async () => [] });
    const p = result.browsers.find((b) => b.id === 'edge').profiles[0];
    assert.deepEqual(p.notifications, ['https://example-notify.test']);
    assert.equal(p.search.name, 'Weather Search');
    assert.equal(p.search.host, 'find.weather-tab.test');
    assert.equal(p.search.badge, 'yellow', 'an engine an add-on set, nobody knows');
    assert.deepEqual(p.startup, ['https://startup-page.test/']);

    // The person's own choice (template_url_data) wins over the mirror; one of the browser's own engines is known.
    writeJson(path.join(edge, 'Secure Preferences'), { default_search_provider_data: { template_url_data: { short_name: 'Sapo', keyword: 'pesquisa.sapo.pt', prepopulate_id: 47, url: 'https://pesquisa.sapo.pt/?q={searchTerms}' } } });
    const again = await checkup.collect({ local, roaming, policies: async () => [], managed: false, present: async () => [] });
    const s = again.browsers.find((b) => b.id === 'edge').profiles[0].search;
    assert.equal(s.name, 'Sapo');
    assert.equal(s.known, true, 'not on Sentinel\'s list, but one the browser ships');
    assert.equal(s.badge, null);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
