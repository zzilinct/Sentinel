'use strict';
// The list of known harmful files: what is accepted, what is refused, and that no list is never "compared".
// Fingerprints of harmless text only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApp, client, sha256 } = require('./fixtures');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-known-'));
Object.assign(process.env, { NODE_ENV: 'test', DB_PATH: path.join(root, 'test.db'), RESEARCH_ENABLED: '0', FEED_REFRESH_HOURS: '0', SENTINEL_DEVICE_ACCOUNTS: '1' });
require('../desktop/scripts/sync-shared');
const downloads = require('../desktop/src/downloads');
const defense = require('../desktop/src/defense');

let app, feeds, engine, db, api;
const LISTED = 'MZ harmless stand-in';
const list = (n, more = [], said) => {
  const rows = [...Array.from({ length: n }, (_, i) => `${sha256(`made up ${i}`)} 2026-01-02 Test: made up`), ...more];
  return `# Sentinel\n# entries ${said ?? rows.length}\n${rows.join('\n')}\n`;
};
const entry = `${sha256(LISTED)} 2026-12-01 Test: stand-in`;

test.before(async () => {
  app = await startApp();
  ({ db } = require('../server/lib/db'));
  feeds = require('../server/lib/scan/feeds');
  engine = require('../server/lib/scan/engine');
  const c = client(app.base);
  const { token } = (await c.post('/api/v1/auth/device', {})).data;
  api = async (url, body) => (await c.post(url, body, { headers: { Authorization: 'Bearer ' + token, 'X-Sentinel-Client': 'desktop' } })).data;
});
test.after(async () => { await new Promise((r) => app.server.close(r)); db.close(); fs.rmSync(root, { recursive: true, force: true }); });
const put = (name, text) => { const f = path.join(root, name); fs.writeFileSync(f, text); return f; };
const assess = (f) => downloads.assess(f, fs.statSync(f), sha256(fs.readFileSync(f)), { api, embedded: true });

test('no list: nothing was compared, and every answer says so', async () => {
  assert.equal((await api('/api/v1/live/file-hash', { sha256: sha256('x') })).list, false);
  assert.equal((await api('/api/v1/live/running-hash', { sha256: sha256('x') })).list, false);
  assert.equal((await api('/api/v1/live/archive-hashes', { members: [sha256('x')] })).list, false);
  const r = await assess(put('notes.txt', 'milk, eggs'));
  assert.deepEqual([r.summary.label, r.summary.looked, r.asked], ['Partly checked', 'part', false]);
  assert.match(r.summary.reason, /has not been downloaded yet/);
  assert.equal(r.report.checks.find((c) => c.id === 'F01').status, 'skip');
  const up = engine.scanUpload(Buffer.from('milk, eggs'), 'notes.txt');
  assert.deepEqual([up.overall.label, up.coverage.complete], ['Partly checked', false]);
  assert.equal(up.checklist.items.find((c) => c.id === 'F01').status, 'skip');
  // A download that fails leaves it that way.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('gone', { status: 404 });
  try { assert.equal((await feeds._test.refreshFeed(feeds.FEEDS.find((f) => f.id === 'known_files'))).ok, false); } finally { globalThis.fetch = realFetch; }
  assert.equal(feeds.hasFiles(), false);
  // A row an operator wrote is not the list.
  db.prepare("INSERT INTO file_hashes (sha256, threat, name, source, added_at) VALUES (?, 'malware', 'Operator', 'operator', 1)").run(sha256('operator'));
  assert.equal(feeds.hasFiles(), false);
});

test('a broken, emptied, cut or suddenly different download is refused and the list from before stays', () => {
  const n = () => db.prepare("SELECT COUNT(*) AS n FROM file_hashes WHERE source = 'known_files'").get().n;
  for (const bad of ['', '<html>error</html>\n', list(0), list(20), list(600, [], 601), list(600).slice(0, -30), list(600, ['not an entry'])]) assert.throws(() => feeds.importFiles(bad));
  assert.equal(n(), 0);
  feeds.importFiles(list(1000, [entry]));
  assert.equal(n(), 1001);
  assert.throws(() => feeds.importFiles(list(2100)), /too much at once/);
  assert.throws(() => feeds.importFiles(list(500)), /too much at once/);
  assert.equal(n(), 1001);
  feeds.importFiles(list(1100, [entry]));
  assert.equal(n(), 1101);
  assert.ok(db.prepare("SELECT 1 FROM file_hashes WHERE source = 'operator'").get(), "an operator's rows stay");
  assert.equal(feeds.readiness().total, feeds.FEEDS.length - 1, 'a site check does not wait for the list of files');
});

test('with the list, a listed file is caught, another is clean, and a signed program is left to the person', async (t) => {
  const other = await assess(put('other.txt', 'milk, eggs'));
  assert.deepEqual([other.summary.label, other.report.checks.find((c) => c.id === 'F01').status], ['No threats found', 'pass']);
  const signedOut = await downloads.assess(put('out.txt', 'milk'), fs.statSync(path.join(root, 'out.txt')), sha256('milk'), {});
  assert.equal(signedOut.report.checks.find((c) => c.id === 'F01').status, 'skip', 'signed out, nothing is compared');
  const f = put('Tool.exe', LISTED);
  const r = await assess(f);
  assert.deepEqual([r.summary.badge, r.summary.reason, r.summary.listOnly], ['red', 'Test: stand-in', true]);
  const told = [];
  defense._test.configure({ downloads: root, dataDir: path.join(root, 'data'), quarantineDir: path.join(root, 'isolated'), api, embedded: true, enabled: () => true, onThreat: (i) => told.push(i) });
  t.after(() => defense._test.setSigner(null));
  defense._test.setSigner(async () => 'Example Maker');
  const item = await defense.inspect(f, 'arrived');
  assert.deepEqual([item.badge, item.signedBy, told[0].actions.map((a) => a.did)], ['red', 'Example Maker', ['left as it was']]);
  assert.ok(fs.existsSync(f), 'signed: not moved');
  // Windows agrees: more than the list, so the signature does not hold anything back.
  const both = await downloads.assess(f, fs.statSync(f), sha256(LISTED), { api, embedded: true, systemScan: async () => 'detected' });
  assert.equal(both.summary.listOnly, undefined);
});

test('the right-click scan compares with the list signed out too, and asks only this computer', async () => {
  const { look } = require('../desktop/src/scanmenu');
  const f = put('Right click.exe', LISTED);
  const listed = await look(f, { signedIn: false, embedded: true, api });
  assert.deepEqual([listed.summary.badge, listed.summary.reason, listed.asked], ['red', 'Test: stand-in', true]);
  const clean = await look(put('Right click.txt', 'milk'), { signedIn: false, embedded: true, api });
  assert.deepEqual([clean.summary.label, clean.asked], ['No threats found', true]);
  // Another server is set and nobody is signed in: it is not asked.
  let asked = 0;
  const away = await look(f, { signedIn: false, embedded: false, api: async () => { asked++; } });
  assert.deepEqual([asked, away.asked, away.report.checks.find((c) => c.id === 'F01').status], [0, false, 'skip']);
  // No list yet.
  const kept = db.prepare("SELECT * FROM file_hashes WHERE source = 'known_files'").all();
  db.exec("DELETE FROM file_hashes WHERE source = 'known_files'");
  const none = await look(f, { signedIn: false, embedded: true, api });
  assert.deepEqual([none.summary.label, none.asked], ['Partly checked', false]);
  for (const r of kept) db.prepare('INSERT INTO file_hashes (sha256, threat, name, source, added_at) VALUES (?, ?, ?, ?, ?)').run(r.sha256, r.threat, r.name, r.source, r.added_at);
  const main = fs.readFileSync(path.join(__dirname, '../desktop/src/main.js'), 'utf8');
  assert.match(main, /scanmenu\.look\(file, \{ signedIn, embedded: embedded \|\| !ORIGIN, api: apiCall,/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../desktop/src/pages/filescan.html'), 'utf8'), /sign in/i);
});

test('the builder leaves out what its own source calls honest, addresses and longer strings', () => {
  const { hashesIn, SOURCES } = require('../scripts/build-known-files');
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(sha256);
  const got = hashesIn(SOURCES[2], 'iocs/hash-iocs.txt', `${a};Some family\n${b};vulnerable driver\nhttps://x.example/${c}\n${d}ff;x\n`);
  assert.deepEqual(got.map((h) => [h.sha256, h.honest, h.about]), [[a, false, 'Some family'], [b, true, 'vulnerable driver']]);
});
