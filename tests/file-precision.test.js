'use strict';
// Isolated local files and a loopback test database. No samples execute, no
// real reputation service is used, and no system watchers or startup edits run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { startApp, applyFacts, client, sha256, knownBadSample, fakeStealerExe } = require('./fixtures');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-precision-'));
Object.assign(process.env, { NODE_ENV: 'test', DB_PATH: path.join(root, 'test.db'),
  RESEARCH_ENABLED: '0', FEED_REFRESH_HOURS: '0', SENTINEL_DEVICE_ACCOUNTS: '1' });
require('../desktop/scripts/sync-shared');
const downloads = require('../desktop/src/downloads');
const defense = require('../desktop/src/defense');
const { scanFile } = require('../server/lib/scan/filescan');
const { LIMITS } = require('../server/lib/scan/archive');
const cleanLookup = async () => ({ known: false });
const positive = { known: true, threat: 'malware', name: 'Inert test list match' };

let app, engine;
test.before(async () => {
  app = await startApp();
  applyFacts();
  engine = require('../server/lib/scan/engine');
});
test.after(async () => {
  if (app) await new Promise((resolve) => app.server.close(resolve));
  require('../server/lib/db').db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// Tiny stored or deflated archives with actual CRCs and offsets.
function zip(items) {
  let at = 0;
  const local = [], directory = [];
  for (const [name, content, method = 8, flags = 0] of items) {
    const data = Buffer.from(content);
    const bytes = method === 8 ? zlib.deflateRawSync(data) : data;
    const filename = Buffer.from(name);
    const a = Buffer.alloc(30), b = Buffer.alloc(46);
    a.writeUInt32LE(0x04034b50);
    b.writeUInt32LE(0x02014b50);
    b.writeUInt16LE(20, 4);
    a.writeUInt16LE(20, 4);
    a.writeUInt16LE(flags, 6);
    a.writeUInt16LE(method, 8);
    a.writeUInt32LE(zlib.crc32(data), 14);
    a.writeUInt32LE(bytes.length, 18);
    a.writeUInt32LE(data.length, 22);
    a.writeUInt16LE(filename.length, 26);
    a.copy(b, 6, 4);
    b.writeUInt32LE(at, 42);
    local.push(a, filename, bytes);
    directory.push(b, filename);
    at += a.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  const listing = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(listing.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, listing, end]);
}

function sample(name, data) {
  const file = path.join(root, name);
  fs.writeFileSync(file, data);
  return file;
}
function setup(t, api, extra = {}) {
  const notices = [];
  defense._test.configure({ downloads: root, dataDir: path.join(root, 'data'), quarantineDir: path.join(root, 'isolated'),
    api, enabled: () => true, onThreat: (item) => notices.push(item), ...extra });
  defense._test.setSigner(async () => null);
  t.after(() => defense._test.setSigner(null));
  return notices;
}

test('an already suspicious, signed startup file still gets an independent list check', async (t) => {
  let lookups = 0;
  const body = fakeStealerExe();
  const notices = setup(t, async (endpoint, { sha256: got }) => {
    assert.equal(endpoint, '/api/v1/live/file-hash');
    assert.equal(got, sha256(body));
    lookups++;
    return positive;
  });
  defense._test.setSigner(async () => 'Example publisher');
  const file = sample('Signed sample.exe', body);
  const item = await defense.inspect(file, 'startup entry fixture');
  assert.equal(lookups, 1);
  assert.equal(item.badge, 'red');
  assert.equal(item.reason, positive.name);
  assert.deepEqual(notices[0].actions.map((a) => a.did), ['left as it was']);
  assert.deepEqual(fs.readFileSync(file), body);
});

test('an offline, malformed or partial check cannot count as clean or suppress a retry', async (t) => {
  const replies = [null, {}, { known: true, threat: 'invalid' }, { known: false }];
  setup(t, async () => { const response = replies.shift(); if (!response) throw new Error('offline'); return response; });
  const file = sample('Retry.exe', 'MZ harmless example');
  const start = defense.status().cleanCount;
  for (let i = 0; i < 3; i++) {
    const result = await defense.inspect(file, 'startup entry fixture');
    assert.equal(result.looked, 'part');
    assert.equal(result.label, 'Partly checked');
    assert.equal(defense.status().cleanCount, start);
  }
  assert.equal((await defense.inspect(file, 'startup entry fixture')).looked, 'all');
  assert.equal(defense.status().cleanCount, start + 1);
  assert.equal(await defense.inspect(file, 'startup entry fixture'), null);
  assert.equal(replies.length, 0);
});

test('a replacement during lookup is not marked or moved, and it gets a fresh check', async (t) => {
  const file = sample('Replacement.zip', zip([['a.txt', 'old']]));
  let calls = 0;
  const notices = setup(t, async () => {
    if (++calls === 1) { fs.writeFileSync(file, 'new harmless contents'); return positive; }
    return { known: false };
  });
  assert.equal(await defense.inspect(file, 'arrived'), null);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new harmless contents');
  assert.equal((await defense.inspect(file, 'arrived')).badge, null);
  assert.equal(calls, 2);
  assert.deepEqual(notices, []);
});

test('an interrupted download check stays visible with no stale hash, warning or quarantine action', async () => {
  const file = sample('Interrupted.txt', 'first file');
  const alerts = [];
  let calls = 0;
  downloads._test.configure({ api: async () => {
    if (++calls === 1) { fs.writeFileSync(file, 'different file'); return positive; }
    return { known: false };
  }, onThreat: (item) => alerts.push(item) });
  await downloads._test.scan(file, fs.statSync(file));
  const first = downloads.recent()[0];
  assert.equal(first.looked, 'none');
  assert.equal(first.label, 'Not checked');
  assert.match(first.reason, /moved or changed/);
  assert.equal(first.sha256, null);
  assert.equal(first.read, 0);
  assert.deepEqual(alerts, []);
  await assert.rejects(downloads.quarantine(first.id), /Only flagged/);
  await downloads._test.scan(file, fs.statSync(file));
  assert.equal(calls, 2);
  assert.equal(downloads.recent()[0].looked, 'all');
  assert.equal(fs.readFileSync(file, 'utf8'), 'different file');
});

test('provider detection outranks a signature, provider policy and errors do not become detections', async (t) => {
  const statuses = ['unavailable', 'policy', 'inconclusive', 'detected'];
  const notices = setup(t, cleanLookup, { systemScan: async () => statuses.shift() });
  const file = sample('Provider.exe', 'MZ provider test text');
  defense._test.setSigner(async () => 'Fixture Publisher');
  for (let i = 0; i < 3; i++) {
    const item = await defense.inspect(file, 'startup entry fixture');
    assert.equal(item.looked, 'part');
    assert.equal(item.badge, null);
    assert.equal(notices.length, 0);
  }
  const item = await defense.inspect(file, 'startup entry fixture');
  assert.equal(item.badge, 'red');
  assert.match(item.reason, /Windows antimalware provider/);
  assert.equal(notices.length, 1);
  assert.ok(fs.existsSync(file));
});

test('documentation, decoders, catalogues and quoted fragments do not trigger quarantine', async (t) => {
  const notices = setup(t, cleanLookup);
  for (const [name, value] of [
    ['Manual.txt', 'Documentation on the readable label EICAR' + '-STANDARD-ANTIVIRUS-TEST-FILE!'],
    ['Reference.txt', 'DownloadFile and FromBase64String are documented APIs.'],
    ['Comment.ps1', '# DownloadFile and FromBase64String are documented APIs.'],
    ['Rules.js', 'const checks = [/DownloadString/i, /Invoke-Expression/i];'],
    ['Manual.js', '/**\n * A note about powershell.exe -EncodedCommand in a manual.\n */'],
    ['Catalogue.exe', 'MZ backup catalogue wallet.dat metamask'],
    ['Notes.txt', 'API glossary: DownloadString, Invoke-Expression, WScript.Shell.'],
    ['Decoder.ps1', 'Inert fixture mentioning DownloadFile and FromBase64String only']
  ]) {
    const file = sample(name, value);
    const item = await defense.inspect(file, 'arrived');
    assert.equal(item.badge, null, name);
    assert.equal(fs.readFileSync(file, 'utf8'), value);
    assert.equal(engine.scanUpload(Buffer.from(value), name).overall.badge, null);
  }
  assert.deepEqual(notices, []);
});

test('ordinary JavaScript rule tables stay quiet without hiding separate command indicators', () => {
  for (const file of ['filescan.js', 'clickfix.js']) {
    const text = fs.readFileSync(path.join(__dirname, '../server/lib/scan', file));
    assert.equal(engine.scanUpload(text, 'rules.js').overall.badge, null, file);
  }
  const table = 'const checks = [/DownloadString/i, /Invoke-Expression/i];';
  const marker = ' inert test text: WScript.Shell, then DownloadString, then Invoke-Expression';
  assert.equal(engine.scanUpload(Buffer.from(table + marker), 'rules.js').threats.malware.badge, 'orange');
});

test('ZIP scans find evidence in nested bytes, preserve the worst signal and never add up harmless siblings', () => {
  const contents = zip([['invoice.txt', knownBadSample(), 0]]);
  const outer = zip([['notes.txt', 'Notes'], ['March.zip', contents]]);
  const v = engine.scanUpload(outer, 'fixture.zip');
  assert.equal(v.overall.badge, 'red');
  assert.equal(v.coverage.complete, true);
  assert.equal(v.file.archive.checked, 3);
  assert.match(v.checklist.items.find((c) => c.id === 'F15').detail, /Test.KnownSample/);
  const suspect = engine.scanUpload(zip([['data.bin', fakeStealerExe()]]), 'report.zip');
  assert.equal(suspect.threats.malware.badge, 'orange');
  assert.equal(engine.scanUpload(zip([['config.json', '{ "a": 1 }'], ['data.bin', fakeStealerExe()]]), 'report.zip').threats.malware.badge, 'orange', 'a settings file beside it changes nothing');
  const many = engine.scanUpload(zip(Array.from({ length: 45 }, (_, n) => ['tool-' + n + '.dll', 'MZ inert'])), 'kit.zip');
  assert.equal(many.overall.badge, null);
  assert.equal(many.coverage.complete, true);
  assert.equal(engine.scanUpload(zip([]), 'empty.zip').coverage.complete, true);
});

test('unreadable, locked, unsupported and over-budget archives never claim a clean scan', () => {
  const one = zip([['one.txt', 'one', 0]]);
  const corrupt = Buffer.from(one);
  corrupt[37] ^= 1; // checksum mismatch
  const deep = zip([['a.zip', zip([['b.zip', one]])]]);
  const tooMany = zip(Array.from({ length: LIMITS.members + 2 }, (_, n) => [String(n), 'ok', 0]));
  const ratio = zip([['big.txt', Buffer.alloc(256 * 1024)]]);
  for (const data of [one.subarray(0, 2), one.subarray(0, 12), one.subarray(0, -1), corrupt, deep, tooMany, ratio,
    Buffer.from('unreadable'), zip([['nested.zip', 'PK']]),
    zip([['private.txt', 'x', 0, 1]]), zip([['s.txt', 'x', 99]]), zip([['locked.exe', 'MZ sample', 0, 1]])]) {
    const report = scanFile(data, 'sample.zip', { lookupHash: () => null });
    assert.equal(report.archive.complete, false);
    assert.ok(report.archive.checked <= LIMITS.members);
    assert.equal(downloads.summarize(report, null).looked, 'part');
    const result = engine.scanUpload(data, 'sample.zip');
    assert.equal(result.coverage.complete, false);
    assert.notEqual(result.overall.label, 'No threats found');
    assert.notEqual(result.overall.badge, 'red');
  }
});

test('live and pasted mail routes retain the attachment limit and any upstream omissions', async () => {
  const c = client(app.base);
  const session = await c.post('/api/v1/auth/device', {});
  assert.equal(session.status, 200);
  const headers = { Authorization: 'Bearer ' + session.data.token, 'X-Sentinel-Client': 'desktop' };
  const names = Array.from({ length: 256 }, (_, i) => i + '-agenda.pdf');
  const message = (key, attachments, extra = {}) => ({ key, subject: 'Agenda', preview: true, attachments, ...extra });
  const emails = [message('later', [...names.slice(0, 30), 'Agenda.pdf.exe']),
    message('limit', [...names, 'Agenda.pdf.exe']), message('long', ['a'.repeat(300) + '.pdf.ps1']),
    message('partial', names, { attachmentsTruncated: true }), message('short', ['x…z.pdf'], { attachmentNamesShortened: true })];
  const live = await c.post('/api/v1/live/email', { emails }, { headers });
  assert.equal(live.status, 200);
  const [later, limit, long, partial, short] = live.data.results.map((m) => m.verdict);
  assert.equal(later.overall.badge, 'orange');
  assert.equal(later.coverage.attachmentsChecked, 31);
  assert.equal(limit.coverage.attachmentsChecked, 256);
  assert.equal(limit.coverage.complete, false);
  assert.equal(limit.overall.label, 'Scan incomplete');
  assert.equal(long.coverage.attachmentNamesShortened, true);
  assert.equal(long.overall.badge, 'orange');
  assert.equal(partial.coverage.attachmentsTruncated, true);
  assert.equal(short.coverage.attachmentNamesShortened, true);
  // Only the temporary fixture account needs the pasted-email feature.
  require('../server/lib/plans').setPlan(session.data.user.id, 'max');
  const wide = names.slice(0, 255).map((a) => '文'.repeat(210) + a);
  const manual = await c.post('/api/v1/scan/email', message('paste', [...wide, 'Agenda.pdf.ps1', 'Extra.txt']), { headers });
  assert.equal(manual.status, 200);
  assert.equal(manual.data.verdict.overall.badge, 'orange');
  assert.equal(manual.data.verdict.coverage.attachmentsChecked, 256);
  assert.equal(manual.data.verdict.coverage.attachmentsTruncated, true);
});

test('a known threat that is running is recognised signed out, on Free and before new terms are accepted', async (t) => {
  const plans = require('../server/lib/plans');
  const A = require('../server/lib/auth');
  const config = require('../server/config');
  const c = client(app.base);
  const file = sample('Running.exe', knownBadSample());
  const as = (token) => async (url, body) => {
    const r = await c.post(url, body, { headers: { Authorization: 'Bearer ' + token, 'X-Sentinel-Client': 'desktop' } });
    if (r.status !== 200) throw Object.assign(new Error(String(r.status)), { status: r.status });
    return r.data;
  };
  // Nobody signed in: the app asks as this computer. It must hold on Free too, which that account becomes with billing.
  const device = (await c.post('/api/v1/auth/device', {})).data;
  plans.setPlan(device.user.id, 'free');
  // A person on Free who has not accepted the current terms.
  const free = await A.createUser({ email: 'free-runner@example.com', password: null, firstName: 'Free', lastName: null });
  assert.equal(plans.planFor(A.uq.byId.get(free.id)).id, 'free');
  const person = A.createSession(free.id, null, { kind: 'desktop' });
  try {
    for (const [who, token] of [['signed out', device.token], ['on Free', person.token]]) {
      setup(t, as(token), { embedded: true });
      const item = await defense.checkRunning(file);
      assert.deepEqual([item.badge, item.evidence, item.offline], ['red', true, undefined], who);
      const clean = await defense.checkRunning(sample('Fine.exe', 'MZ fine ' + who));
      assert.deepEqual([clean.badge, clean.offline], [null, undefined], `${who}: the list answered, so it is not asked about again`);
    }
    assert.equal((await c.post('/api/v1/live/running-hash', { sha256: sha256(knownBadSample()) })).status, 401);
    config.deviceAccounts = false;
    await assert.rejects(as(person.token)('/api/v1/live/running-hash', { sha256: sha256(knownBadSample()) }), { status: 404 }, 'not on the hosted service');
  } finally { config.deviceAccounts = true; plans.setPlan(device.user.id, 'pro'); }
});

test('on Free a new file, and a file inside a new archive, is compared with known threats; paid protections stay paid', async (t) => {
  const plans = require('../server/lib/plans');
  const A = require('../server/lib/auth');
  const c = client(app.base);
  const { id } = await A.createUser({ email: 'free-files@example.com', password: null, firstName: 'Free', lastName: null, ageConfirmed: true, termsAccepted: true });
  const user = A.uq.byId.get(id);
  assert.equal(plans.planFor(user).id, 'free');
  const headers = { Authorization: 'Bearer ' + A.createSession(id, null, { kind: 'desktop' }).token, 'X-Sentinel-Client': 'desktop' };
  const api = async (url, body) => {
    const r = body ? await c.post(url, body, { headers }) : await c.get(url, { headers });
    if (r.status !== 200) throw Object.assign(new Error(String(r.status)), { status: r.status, code: r.data.error.code });
    return r.data;
  };
  setup(t, api, { embedded: true });
  // Defense, which every plan has, on a file that just arrived.
  const bad = await defense.inspect(sample('Free arrival.exe', knownBadSample()), 'startup entry fixture');
  assert.deepEqual([bad.badge, bad.reason], ['red', 'Test.KnownSample']);
  const fine = await defense.inspect(sample('Free fine.exe', 'MZ fine on free'), 'startup entry fixture');
  assert.deepEqual([fine.badge, fine.looked, fine.label], [null, 'all', 'No threats found'], 'the list answered: fully checked');
  const archive = zip([['readme.txt', knownBadSample()]]);
  const file = sample('Free.zip', archive);
  assert.equal((await downloads.assess(file, fs.statSync(file), sha256(archive), { api, embedded: true })).summary.badge, 'red');
  // Still paid: marks on emails, the week's delicate scanning, and Download protection, when the app uses another server.
  await assert.rejects(api('/api/v1/live/email', { emails: [] }), { code: 'plan_required' });
  assert.throws(() => plans.consume(user, 'deepScans'), { code: 'plan_required' });
  assert.equal(plans.trackLive(user, 'delicate').fellBack, 'delicate_needs_pro');
  downloads.init({ api, enabled: () => true, getToken: () => 'free', folder: root });
  t.after(() => downloads.stop(null, true));
  for (let i = 0; i < 100 && !downloads.status().reason?.includes('Pro'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([downloads.status().active, downloads.status().reason], [false, 'Download protection is part of Pro, Max and Ultimate']);
});

test('on Free, and signed out on Free, the Downloads watch only compares: a match is told, nothing else is looked at, and the plan and the switch count at once', async (t) => {
  const plans = require('../server/lib/plans');
  const { db } = require('../server/lib/db');
  const c = client(app.base);
  const device = (await c.post('/api/v1/auth/device', {})).data;   // signed out, the app asks as this computer
  const headers = { Authorization: 'Bearer ' + device.token, 'X-Sentinel-Client': 'desktop' };
  plans.setPlan(device.user.id, 'free');
  const kept = db.prepare('SELECT * FROM file_hashes').all();
  const used = () => JSON.stringify(plans.usageSummary({ id: device.user.id, plan: 'free' }).usage);
  const before = used();
  const dir = path.join(root, 'free-watch');
  fs.mkdirSync(dir);
  let on = true, asked = [], windows = 0;
  const told = [];
  const api = async (url, body) => {
    asked.push(url);
    const r = body ? await c.post(url, body, { headers }) : await c.get(url, { headers });
    if (r.status !== 200) throw Object.assign(new Error(String(r.status)), { status: r.status });
    return r.data;
  };
  const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); return ok(); };
  const start = (over = {}) => downloads.init({ api, embedded: true, enabled: () => on, getToken: () => 'token', folder: dir, quarantineDir: path.join(root, 'isolated'),
    systemScan: async () => { windows++; return 'clear'; }, onThreat: (i) => told.push(i), ...over });
  t.after(() => {
    downloads.stop(null, true);
    plans.setPlan(device.user.id, 'pro');
    const put = db.prepare('INSERT OR REPLACE INTO file_hashes (sha256, threat, name, source, added_at) VALUES (?, ?, ?, ?, ?)');
    for (const r of kept) put.run(r.sha256, r.threat, r.name, r.source, r.added_at);
  });
  start();
  assert.ok(await until(() => downloads.status().noList === false), 'the list is there');
  assert.deepEqual([downloads.status().active, downloads.status().compareOnly], [true, true]);

  // A file that would be flagged for what is in it, and one that is on the list (of a kind Defense does not look at).
  asked = [];
  fs.writeFileSync(path.join(dir, 'Looks bad.exe'), fakeStealerExe());
  fs.writeFileSync(path.join(dir, 'listed.bin'), knownBadSample());
  assert.ok(await until(() => told.length), 'a match is told');
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(told.map((i) => [i.name, i.badge, i.reason]), [['listed.bin', 'red', 'Test.KnownSample']]);
  assert.deepEqual(downloads.recent().filter((i) => i.folder === dir).map((i) => i.name), ['listed.bin'], 'nothing is said about the other');
  assert.equal(windows, 0, 'Windows is not asked');
  assert.deepEqual([...new Set(asked)].sort(), ['/api/v1/auth/me', '/api/v1/live/running-hash'], 'only the plan and this computer\'s list');
  assert.equal(used(), before, 'no allowance is used');

  // No list: nothing is claimed.
  db.exec('DELETE FROM file_hashes');
  downloads.restart();
  assert.ok(await until(() => downloads.status().noList === true), 'without a list the app says it waits for one');

  // Pro, with no restart: the next file is looked inside. Free again: only compared.
  for (const r of kept) db.prepare('INSERT INTO file_hashes (sha256, threat, name, source, added_at) VALUES (?, ?, ?, ?, ?)').run(r.sha256, r.threat, r.name, r.source, r.added_at);
  plans.setPlan(device.user.id, 'pro');
  await downloads.checkPlan();
  assert.deepEqual([downloads.status().active, downloads.status().compareOnly], [true, undefined]);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'milk and eggs');
  assert.ok(await until(() => downloads.recent().some((i) => i.name === 'notes.txt')));
  assert.equal(windows, 1);
  plans.setPlan(device.user.id, 'free');
  fs.writeFileSync(path.join(dir, 'more notes.txt'), 'bread');
  assert.ok(await until(() => downloads.status().compareOnly), 'a plan changed elsewhere is noticed with the next file');

  // Off is off, also for a start that is under way.
  downloads.restart();
  on = false;
  downloads.stop('Turned off');
  told.length = 0;
  fs.writeFileSync(path.join(dir, 'listed again.bin'), knownBadSample());
  await new Promise((r) => setTimeout(r, 6000));
  assert.deepEqual([downloads.status().active, told.length], [false, 0]);

  // Another server would be sent each file's fingerprint: there it stays off.
  on = true;
  start({ embedded: false });
  assert.ok(await until(() => /part of Pro/.test(downloads.status().reason || '')));
  assert.equal(downloads.status().active, false);
});

test('file lookups have no hourly limit on a person\'s own computer, and keep it on the hosted service', async () => {
  const config = require('../server/config');
  const security = require('../server/lib/security');
  const c = client(app.base);
  const { token, user } = (await c.post('/api/v1/auth/device', {})).data;
  const headers = { Authorization: 'Bearer ' + token, 'X-Sentinel-Client': 'desktop' };
  const file = () => c.post('/api/v1/live/file-hash', { sha256: sha256('x') }, { headers });
  const members = () => c.post('/api/v1/live/archive-hashes', { members: [sha256('x')] }, { headers });
  // Both counters are used up, as after 300 lookups.
  for (const key of ['file-hash', 'archive-hashes']) for (let i = 0; i < 300; i++) security.rateLimit(`${key}:${user.id}`, 300, 60 * 60 * 1000);
  assert.deepEqual([(await file()).status, (await members()).status], [200, 200]);
  config.deviceAccounts = false;
  try { assert.deepEqual([(await file()).status, (await members()).status], [429, 404], 'hosted: limited, and archive members are not looked up there at all'); }
  finally { config.deviceAccounts = true; }
});

test('member evidence is local only, the result contains no member hashes, and the lookup is bounded', async (t) => {
  const c = client(app.base);
  const session = await c.post('/api/v1/auth/device', {});
  assert.equal(session.status, 200);
  const headers = { Authorization: 'Bearer ' + session.data.token, 'X-Sentinel-Client': 'desktop' };
  const endpoint = '/api/v1/live/archive-hashes';
  const calls = [];
  const api = async (url, body) => {
    calls.push(url);
    const response = await c.post(url, body, { headers });
    assert.equal(response.status, 200);
    return response.data;
  };
  const archive = zip([['readme.txt', knownBadSample()]]);
  const file = sample('Local.zip', archive);
  const stat = fs.statSync(file);
  const hosted = await downloads.assess(file, stat, sha256(archive), { api, embedded: false });
  assert.equal(hosted.summary.badge, null);
  assert.equal(hosted.summary.looked, 'part');
  assert.match(hosted.summary.reason, /local list/);
  assert.ok(!JSON.stringify(hosted).includes(sha256(knownBadSample())));
  assert.deepEqual(calls, ['/api/v1/live/file-hash']);
  const local = await downloads.assess(file, stat, sha256(archive), { api, embedded: true });
  assert.equal(local.summary.badge, 'red');
  assert.equal(local.summary.looked, 'all');
  assert.match(local.summary.reason, /Archive member/);
  assert.ok(!JSON.stringify(local).includes(sha256(knownBadSample())));
  assert.equal((await c.post(endpoint, { members: ['x'] }, { headers })).status, 400);
  assert.equal((await c.post(endpoint, { members: Array(LIMITS.members + 1).fill(sha256(archive)) }, { headers })).status, 400);
  assert.equal((await c.post(endpoint, { members: [sha256(archive)] })).status, 401);
  const config = require('../server/config');
  config.deviceAccounts = false;
  try {
    assert.equal((await c.post(endpoint, { members: [sha256(archive)] }, { headers })).status, 404);
  } finally { config.deviceAccounts = true; }

  const notices = setup(t, api, { embedded: true });
  for (let pass = 0; pass < 2; pass++) {
    if (pass) fs.writeFileSync(file, archive);
    const item = await defense.inspect(file, 'arrived');
    assert.equal(item.badge, 'red');
    assert.ok(item.quarantined && !fs.existsSync(file));
    assert.deepEqual(fs.readFileSync(item.quarantined), archive);
    assert.ok(notices[pass].actions.every((a) => a.did === 'quarantined'));
  }
  assert.equal(notices.length, 2);
});
