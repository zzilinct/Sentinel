'use strict';
/**
 * A check may say it passed only when it had something to look at.
 *
 * Every other suite runs on fixtures, which is how the Windows app came to tick "no redirects" for pages it never opens
 * and "not reported" with nobody to report. This one starts the real server the way the app starts it (desktop/src/
 * server.js), on a fresh database with no list loaded, and finds out for itself what each check looks at: it watches
 * what a rule reads, and takes parts away from addresses and emails the rule is known to flag. A check that only ever
 * flags because of a part may not pass when that part is missing. No check is named here, so a new one is held to it too.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-honest-'));
const PORT = 44000 + Math.floor(Math.random() * 900);   // below the numbers Windows hands to every program
for (const k of ['SAFE_BROWSING_API_KEY', 'RESEND_API_KEY', 'GOOGLE_CLIENT_ID']) process.env[k] = '';
Object.assign(process.env, { NODE_ENV: 'production', DB_PATH: path.join(dir, 'sentinel.db'), SESSION_SECRET: 'honest-pass-test-secret-0000000000000000', PORT: String(PORT),
  HOST: '127.0.0.1', PUBLIC_ORIGIN: `http://127.0.0.1:${PORT}`, BILLING_MODE: 'demo', RESEARCH_ENABLED: '0', RESEARCH_LITE: '1', SENTINEL_DEVICE_ACCOUNTS: '1', SENTINEL_DEVICE_KEY: 'test-key', FEED_REFRESH_HOURS: '0' });

// Nothing leaves this computer: the registry and DNS are answered here, or not at all.
const net = { registry: null, dns: null };
const dns = require('dns').promises;
for (const m of ['resolve4', 'resolve6', 'resolveMx', 'resolveNs']) {
  dns[m] = async () => { if (net.dns && net.dns[m]) return net.dns[m]; throw Object.assign(new Error('no answer'), { code: net.dns ? 'ENODATA' : 'ETIMEOUT' }); };
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, how) => {
  if (String(url).startsWith(`http://127.0.0.1:${PORT}/`)) return realFetch(url, how);
  if (net.registry && /\/domain\//.test(String(url))) return new Response(JSON.stringify(net.registry), { status: 200 });
  throw new Error('no answer');
};

const test = require('node:test');
const assert = require('node:assert/strict');
// The app's server answers on both loopback addresses: both are closed at the end.
const http = require('http');
const servers = [];
const make = http.createServer;
http.createServer = (...a) => { const s = make(...a); servers.push(s); return s; };
require('../server/index').start();
const { db } = require('../server/lib/db');
const engine = require('../server/lib/scan/engine');
const feeds = require('../server/lib/scan/feeds');
const { ALL_CHECKS } = require('../server/lib/scan/checklist');
const { analyzeEmail } = require('../server/lib/scan/email');
const { analyze } = require('../server/lib/scan/url');
const { scanFile } = require('../server/lib/scan/filescan');
const { frozenSample, honestSets } = require('../scripts/evaluate-gate');
const MAIL = require('../scripts/evaluate-emails.json');

test.after(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  try { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the runner cleans up */ }
});

const THREATS = ['scam', 'virus', 'malware'];
const passes = (v) => v.checklist.items.filter((c) => c.status === 'pass' && c.points === 0);
const names = (list) => [...new Set(list.map((c) => `${c.id} "${c.title}": ${c.detail}`))].sort();
const fast = (url) => engine.scanUrl(url, { threats: THREATS, research: false });
const lite = (url) => engine.scanUrl(url, { threats: THREATS, research: true });

/** What each rule read during the last scan, as [path, value]. */
const reads = new Map();
const watch = (value, at, log) => (value && typeof value === 'object' && !(value instanceof Set) && !(value instanceof Map) && !(value instanceof RegExp)
  ? new Proxy(value, { get(t, k) {
    const v = Reflect.get(t, k);
    if (typeof k === 'symbol' || typeof v === 'function') return v;
    log.push([`${at}${k}`, v]);
    return watch(v, `${at}${k}.`, log);
  } }) : value);
for (const c of ALL_CHECKS) { const run = c.run; c.run = (ctx) => { const log = []; reads.set(c.id, log); return run(watch(ctx, '', log)); }; }
// Who the site is, asked first to leave a rule early, is a reason to stop looking. It is not something looked at.
const GATE = /^(p|brand|knowledge|research|compare|hint|contentCompare|research\.(registration|dns|http)|p\.(raw|isIp)|brand\.(owner|official)|knowledge\.(wellKnown|userContent|trusted)|research\.(lite|performed|checkedAt))$/;
// Worked out from the site's name, which is always there: "no brand in it" is an answer, not an empty field.
const DERIVED = /^(p\.(hasUserinfo|port|scheme)|brand\.\w+)$/;
const something = (v) => (Array.isArray(v) ? v.length > 0 : v instanceof Set || v instanceof Map ? v.size > 0 : Boolean(v) && v !== '/' && !(typeof v === 'object' && !Object.values(v).some(something)));
// The one rule that asks nothing but "is it a number?" was answered.
const asked = (log) => log.length > 0 && log.every(([at]) => at === 'p' || at === 'p.isIp');
const blind = (v) => passes(v).filter((c) => reads.has(c.id) && !asked(reads.get(c.id)) && !reads.get(c.id).some(([at, val]) => !GATE.test(at) && (DERIVED.test(at) || (at.startsWith('compare.') && v.comparison.compared > 0) || something(val))));

/* ------------------------------------------------------------ links */

const BARE = ['https://example-bakery.com/', 'https://example-bakery.co.uk/', 'https://xkqzjwpvtnbmrs.top/', 'http://203.0.113.9/', 'https://bakery-notes.netlify.app/', 'https://shop.example-bakery.com/'];

test('no check passes that read nothing but empty fields, in a fast scan or the app\'s delicate one', async () => {
  for (const answers of [null, { registry: { status: ['active'], events: [{ eventAction: 'registration', eventDate: '2010-01-01T00:00:00Z' }] }, dns: { resolve4: ['93.184.216.34'] } }]) {
    Object.assign(net, answers || { registry: null, dns: null });
    for (const url of BARE) for (const scan of [fast, lite]) {
      // Asked afresh: an answer kept from the scan before would show what the rules read then.
      engine.invalidate(analyze(url).host);
      const v = await scan(answers ? url.replace('example-', 'answered-') : url);
      assert.deepEqual(names(blind(v)), [], `${v.url} ${v.researched ? 'delicate' : 'fast'}`);
    }
  }
});

test('with no answer from the registry or DNS, no check of the site\'s records or its page passes', async () => {
  Object.assign(net, { registry: null, dns: null });
  const v = await lite('https://silent-bakery.com/menu/today.html?a=1');
  assert.equal(v.researched, true);
  assert.equal(v.pageOpened, false, 'the app never opens a page');
  assert.deepEqual(names(passes(v).filter((c) => c.research)), []);
});

test('a page left closed is named as not looked at, without taking the green away', async () => {
  Object.assign(net, { registry: { status: ['active'], events: [{ eventAction: 'registration', eventDate: '2010-01-01T00:00:00Z' }] }, dns: { resolve4: ['93.184.216.34'] } });
  const v = await lite('https://open-bakery.com/');
  assert.equal(v.pageOpened, false);
  assert.ok(v.coverage.missing.some((g) => g.what === 'page' && g.byDesign && /does not open/.test(g.text)), JSON.stringify(v.coverage));
  assert.equal(v.research.redirects, null, 'no number for something never seen');
  // Only the lists are missing here, as on any first start.
  assert.deepEqual(v.coverage.missing.filter((g) => !g.byDesign).map((g) => g.what), ['lists']);
});

const bareHost = (u) => { const p = analyze(u); return p && `${p.scheme}://${p.host}${p.port ? `:${p.port}` : ''}/`; };
const noFront = (u) => { const p = analyze(u); return p && !p.isIp && p.subdomains.length ? `${p.scheme}://${p.registrable}${p.port ? `:${p.port}` : ''}${p.path}${p.query}` : null; };
const flags = (v) => v.checklist.items.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => c.id);
// Made-up addresses for the rules the sample does not reach, and for those that also flag a site by its name alone.
const MORE = ['https://example-bakery.com/files/menu.exe', 'https://example-bakery.com/menu.docm', 'https://example-bakery.com/menu.zip', 'https://example-bakery.com/menu.pdf.exe',
  'https://example-bakery.com/go?url=https%3A%2F%2Fother-bakery.com%2F', 'http://203.0.113.9/bins/mips', 'https://verify-human-captcha.com/', 'https://a.b.c.d.example-bakery.com/', 'https://_dc-mx.example-bakery.com/',
  'https://example-bakery.com/~account/login/', `https://example-bakery.com/?q=${'%20'.repeat(14)}`, 'https://vmi3694604.contaboserver.net/', `https://example-bakery.com/?${'a'.repeat(200)}`, `https://${'long-bakery-name-'.repeat(3)}x.com/`, `https://${'bakery-menu-of-the-day.'.repeat(8)}example-bakery.com/`];

test('a check that only flags an address for what follows, or stands in front of, the site\'s name does not pass without it', async () => {
  const sample = [...frozenSample(), ...MORE, ...Object.values(honestSets()).flat()];
  for (const [what, strip] of [['what follows the name', bareHost], ['what stands in front of it', noFront]]) {
    const full = new Set();
    const left = new Set();
    for (const u of sample) {
      flags(await fast(u)).forEach((id) => full.add(id));
      // Whatever still flags with the part gone looks at more than that part.
      const less = strip(u);
      if (less) flags(await fast(less)).forEach((id) => left.add(id));
    }
    // An address with nothing in front of its name to begin with shows the rule does not need it.
    if (strip === noFront) for (const u of sample) { const p = analyze(u); if (p && !p.subdomains.length) flags(await fast(u)).forEach((id) => left.add(id)); }
    const needs = new Set([...full].filter((id) => !left.has(id)));
    assert.ok(needs.size >= 2, `${what}: ${[...needs]}`);
    const bad = [];
    for (const u of BARE.slice(0, 4)) bad.push(...passes(await fast(u)).filter((c) => needs.has(c.id)));
    assert.deepEqual(names(bad), [], what);
  }
});

/* ------------------------------------------------------------ lists */

const KNOWN = (v) => names(passes(v).filter((c) => c.group === 'Known threats'));

test('an empty list has no record of anything: nothing passes for not being on it, until it has loaded', async () => {
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feed_hosts').get().n + db.prepare('SELECT COUNT(*) AS n FROM reports').get().n, 0, 'a fresh database');
  assert.deepEqual(KNOWN(await fast('https://listless-bakery.com/')), []);
  assert.deepEqual(KNOWN(await fast('https://www.wikipedia.org/')), [], 'nor on a verified site');
  // Each list in turn: only what the loaded ones cover may pass.
  const seen = new Set();
  for (const f of feeds.FEEDS) {
    await feeds.importLines(f, [f.kind === 'hosts' ? 'listed-one.example' : 'http://listed-one.example/a']);
    const v = await fast('https://listless-bakery.com/');
    seen.add(f.threat);
    for (const c of passes(v).filter((x) => /^No .* record$/.test(x.detail))) assert.ok(seen.has(c.threat === 'virus' ? 'malware' : c.threat), `${c.id} passed with only ${[...seen]} lists loaded`);
  }
  const v = await fast('https://listless-bakery.com/');
  assert.ok(KNOWN(v).length >= 3, 'with every list loaded they pass again');
  assert.equal(v.knowledge.feeds.ready, v.knowledge.feeds.total);
  // Reports never leave this computer, so nobody else's were looked at.
  assert.ok(!v.knowledge.sources.some((s) => /community|report/i.test(s)), v.knowledge.sources.join());
  assert.ok(!KNOWN(v).some((s) => /report/i.test(s)), KNOWN(v).join());
});

/* ------------------------------------------------------------ email */

const nameOnly = (from) => ((/^\s*"?([^"<]*?)"?\s*<[^>]*>\s*$/.exec(from) || [])[1] ?? (from.includes('@') ? '' : from));
const noLinks = (t) => String(t || '').replace(/https?:\/\/\S+/g, '');
// Each way of taking one part of a message away. The text moves rather than goes when only its place is in question.
const PARTS = {
  'the sender\'s address': (m) => ({ ...m, from: nameOnly(m.from), replyTo: '' }),
  'its links': (m) => ({ ...m, body: noLinks(m.body), links: [] }),
  'its attachments': (m) => ({ ...m, attachments: [] }),
  'a subject': (m) => ({ ...m, subject: '', body: `${m.subject}\n${m.body}` }),
  'its text': (m) => ({ ...m, subject: `${m.subject} ${m.body}`, body: '' }),
  'any words': (m) => ({ ...m, subject: '', body: '' })
};
const EXTRA = [
  { from: 'Anna <anna@example-bakery.com>', subject: 'Menu', body: 'Attached.', attachments: ['menu.docm', 'menu.html', 'menu.pdf.exe', 'menu.exe'] },
  { from: 'Anna <anna@bakery-menu-list.com>', subject: 'Menu', body: 'www.example-bakery.com <https://other-bakery.net/x> and https://bit.ly/abc', attachments: [] },
  { from: 'Post desk <anna@example-bakery.com>', subject: 'Invoice', body: 'The password: menu12345', attachments: ['menu.zip'] }
];
const mailFlags = (m) => analyzeEmail(m).checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => c.id);

test('an email check does not pass when the part of the message it looks at is not there', () => {
  const all = [...MAIL.scam, ...MAIL.legit, ...EXTRA].map((m) => ({ attachments: [], ...m }));
  const learned = {};
  for (const [part, without] of Object.entries(PARTS)) {
    const full = new Set(all.flatMap(mailFlags));
    const left = new Set(all.flatMap((m) => mailFlags(without(m))));
    const needs = learned[part] = [...full].filter((id) => !left.has(id));
    const bad = all.flatMap((m) => analyzeEmail(without(m)).checks.filter((c) => c.status === 'pass' && needs.includes(c.id)));
    assert.deepEqual(names(bad), [], `without ${part}`);
  }
  for (const part of ['the sender\'s address', 'its links', 'its attachments', 'any words']) assert.ok(learned[part].length, `nothing learned about ${part}`);
  // An inbox row: a name, a subject and a line of text.
  const rowOnly = new Set(['the sender\'s address', 'its links', 'its attachments'].flatMap((p) => learned[p]));
  for (const m of all) {
    const row = analyzeEmail({ from: nameOnly(m.from), subject: m.subject, body: noLinks(m.body).slice(0, 140) }, { preview: true });
    assert.deepEqual(names(row.checks.filter((c) => c.status === 'pass' && rowOnly.has(c.id))), []);
  }
  assert.deepEqual(names(analyzeEmail({}).checks.filter((c) => c.status === 'pass')), [], 'an email with nothing in it');
});

test('the server\'s own answer for an inbox row counts only what was there, and says nothing of links it never had', async () => {
  const post = async (to, body, token) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/v1${to}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${PORT}`, 'X-Sentinel-Device': 'test-key', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, `${to}: ${await r.clone().text()}`);
    return r.json();
  };
  const { token } = await post('/auth/device', {});
  const row = { key: 'a', from: 'Anna Baker', subject: 'Lunch on Friday', body: 'Shall we say noon at the usual place?' };
  const { results: [{ verdict }] } = await post('/live/email', { emails: [row], preview: true }, token);
  assert.equal(verdict.overall.badge, null);
  const full = await engine.scanEmail(row, { research: false, mode: 'live', preview: true });
  assert.equal(verdict.checklist.passed, full.checklist.passed);
  assert.deepEqual(names(full.checklist.items.filter((c) => c.status === 'pass' && c.group === 'Email links')), []);
  const link = (await post('/scan/link', { url: 'https://desk-bakery.com/', mode: 'delicate' }, token)).verdict;
  assert.equal(link.pageOpened, false);
});

/* ------------------------------------------------------------ files */

test('a file with nothing in it, no ending or no readable contents passes nothing that needed them', () => {
  const ok = (buf, name) => scanFile(buf, name).checks.filter((c) => c.status === 'pass');
  // F01 asks a list about the file's fingerprint, which an empty file has too.
  assert.deepEqual(names(ok(Buffer.alloc(0), 'menu').filter((c) => c.id !== 'F01')), []);
  const emptyZip = Buffer.concat([Buffer.from('504b0506', 'hex'), Buffer.alloc(18)]);
  const cutZip = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(200)]);
  const about = /archive|macro|shortcut|hidden code/i;
  for (const [buf, name] of [[emptyZip, 'menu.zip'], [cutZip, 'menu.zip'], [Buffer.from('just words'), 'menu.txt']]) assert.deepEqual(names(ok(buf, name).filter((c) => about.test(c.title))), [], name);
});
