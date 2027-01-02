'use strict';
/**
 * A text someone asks Sentinel to check: on Pro and up the domain registry is asked about the NAME of each site in it,
 * and nobody else about anything: no DNS, no page. Free, and every text or link Sentinel reads by itself, ask nobody. The registry
 * is answered here: nothing leaves this computer.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-textlookup-'));
Object.assign(process.env, { NODE_ENV: 'test', DB_PATH: path.join(dir, 'test.db'), FEED_REFRESH_HOURS: '0', SAFE_BROWSING_API_KEY: '' });

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns').promises;
const config = require('../server/config');
const netguard = require('../server/lib/scan/netguard');

const DAY = 86400000;
const asked = [];                    // everything that would have left, as it would have left
const net = { age: {}, registry: null };
const realFetch = globalThis.fetch;
let app;
mock.method(globalThis, 'fetch', async (url, how) => {
  if (app && String(url).startsWith(app.base)) return realFetch(url, how);
  asked.push(`${url} ${(how && how.body) || ''}`.trim());
  if (String(url) === 'https://data.iana.org/rdap/dns.json') return Response.json({ services: [[['com', 'net', 'top'], ['https://registry.example/']]] });
  if (net.registry) return net.registry(how);
  const days = net.age[decodeURIComponent(String(url).split('/').pop())];
  if (days === undefined) return new Response('', { status: 404 });
  const made = Date.now() - days * DAY;
  return Response.json({ status: ['active'], events: [{ eventAction: 'registration', eventDate: new Date(made).toISOString() }, { eventAction: 'expiration', eventDate: new Date(made + 365 * DAY).toISOString() }] });
});
for (const m of ['resolve4', 'resolve6', 'resolveMx', 'resolveNs']) {
  mock.method(dns, m, async (host) => {
    asked.push(`dns ${host}`);
    if (m === 'resolve4') return ['93.184.215.14'];
    throw Object.assign(new Error('none'), { code: 'ENODATA' });
  });
}
let opened = 0;
mock.method(netguard, 'safeFetch', async () => { opened++; throw new Error('a site was opened'); });
const { client, startApp } = require('./fixtures');
const { db } = require('../server/lib/db');
const snip = require('../desktop/src/snip');

test.before(async () => { app = await startApp(); app.server.keepAliveTimeout = 0; });   // a long test between two requests closes no connection in use
test.after(() => { config.isTest = true; app.server.closeAllConnections(); app.server.close(); mock.restoreAll(); try { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the runner cleans up */ } });
test.beforeEach(() => { asked.length = 0; net.registry = null; config.isTest = false; config.deviceAccounts = true; config.researchEnabled = false; config.researchLite = true; });
test.afterEach(() => { config.isTest = true; config.deviceAccounts = false; });

let n = 0;
async function user(plan) {
  config.isTest = true;              // signing up asks about the password: not what is tested here
  const c = client(app.base);
  const email = `lookup${++n}_${Date.now()}@example.com`;
  assert.equal((await c.post('/api/v1/auth/signup', { email, password: 'Correct-Horse-42', firstName: 'T', lastName: '', ageConfirmed: true, termsAccepted: true })).status, 201);
  assert.equal((await c.post('/api/v1/auth/login', { email, password: 'Correct-Horse-42' })).status, 200);
  if (plan) assert.equal((await c.post('/api/v1/billing/plan', { plan })).status, 200);
  config.isTest = false;
  return c;
}
const scan = async (c, text, from = '') => { const r = await c.post('/api/v1/scan/text', { from, text }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.text; };
const batch = async (c, urls, purpose, names) => { const r = await c.post('/api/v1/live/batch', { urls, names, private: true, mode: 'fast', purpose }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
// Youth alone is a note: with one small sign in the address itself (its ending), the two together are yellow.
const YOUNG = 'velmora-tasks.top';
net.age[YOUNG] = 3;
const SAYS = /created less than two weeks ago/;

test('only the registrable name of each site leaves, to the registry IANA lists: no DNS, no full host, and nothing opens the site', async () => {
  const c = await user('pro');
  for (const hosted of [false, true]) {       // Sentinel's own servers may open pages: not for a text
    asked.length = 0;
    config.researchEnabled = hosted;
    config.safeBrowsingKey = hosted ? 'key' : '';
    const host = `quiet-orders-${n}${hosted ? 'h' : 'a'}.com`;
    net.age[host] = 900;
    await scan(c, `Hello Margaret, see https://go.${host}/track/88?who=margaret&t=secret#frag and tell me`, '+1 (415) 555-0199');
    config.safeBrowsingKey = '';
    const left = asked.filter((a) => a !== 'https://data.iana.org/rdap/dns.json');
    assert.deepEqual([...new Set(left)].sort(), [`https://registry.example/domain/${host}`]);
  }
  assert.equal(opened, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM research_cache WHERE host LIKE '%quiet-orders%'").get().n, 0, 'the name of the site is not written to the disk');
});

test('an ending IANA lists no registry for is asked of no one else', async () => {
  const c = await user('pro');
  const r = await scan(c, 'See https://quiet-orders.zz-none.de/a and build.intranet.corp/x');
  assert.deepEqual(asked.filter((a) => !/iana/.test(a)), []);
  assert.equal(r.records, 'silent', 'and the answer does not say the age was looked up');
});

test('words of the message do not leave as if they were sites; a run-on sentence is cut off the name', async () => {
  const c = await user('pro');
  const hosts = async (text) => { asked.length = 0; const r = await scan(c, text); return [asked.filter((a) => !/iana/.test(a)).map((a) => a.replace('https://registry.example/domain/', '')).sort(), r.links.length]; };
  // Endings of these are real ones with a registry, so only the way they are written keeps them here.
  assert.deepEqual(await hosts('Ask Margaret.Com/John about Report.Top/Draft'), [[], 2], 'still checked here, as links');
  assert.deepEqual(await hosts('Go to https://shop.runon-orders.com.Top of the page'), [['runon-orders.com'], 1]);
  assert.deepEqual(await hosts('It is at written-orders.com/a or HTTPS://WWW.LOUD-ORDERS.COM/B'), [['loud-orders.com', 'written-orders.com'], 2]);
  assert.deepEqual(await hosts('See https://margaret.github.io/x'), [[], 1], 'a page on a free host');
  const { namesOf, judgeText } = require('../server/lib/scan/texts');
  const text = 'https://a.b:Secret.Name@user-orders.com:80/p';
  assert.deepEqual(Object.values(namesOf(text, judgeText({ text }).links)), ['user-orders.com']);
});

test('a host ends at a comma, a stroke or a long dash, and only a plain name is asked about', async () => {
  const c = await user('pro');
  const left = () => asked.filter((a) => !/iana/.test(a)).map((a) => a.replace('https://registry.example/domain/', ''));
  for (const [link, name] of [['https://margaret,example-e.com/', null], ['https://example-al.com\u2014margaret.com', 'example-al.com'], ['https://example-am.com,margaret.com/a', 'example-am.com'],
    ['https://example-an.com;margaret.com', 'example-an.com'], ['https://example-ao.com\u2026margaret.com', null], ['https://example-ap.com\u2013margaret.com', 'example-ap.com'], ['https://mar_garet$x.com/', null]]) {
    asked.length = 0;
    await scan(c, `See ${link}`);
    assert.deepEqual(left(), name ? [name] : [], link);
  }
  asked.length = 0;
  const { analyze } = require('../server/lib/scan/url');
  for (const url of ['https://margaret,example-e.com/', analyze('https://example-aq.com\u2014margaret.com/').url]) await batch(c, [url], 'screen', { [url]: analyze(url).registrable });
  assert.deepEqual(left(), []);
});

test('a link nobody was asked about counts: the answer never says every age was looked up', async () => {
  const c = await user('pro');
  net.age['counted-orders.com'] = 900;
  const own = 'https://counted-orders.com/a';
  assert.equal((await scan(c, `See ${own}`)).records, 'answered');
  for (const other of ['https://margaret.github.io/x', 'https://www.paypal.com/', 'http://93.184.215.14/a']) assert.equal((await scan(c, `See ${own} and ${other}`)).records, 'some', other);
});

test('the screen check is asked only about names that are the sites of its own links', async () => {
  const c = await user('pro');
  const url = 'https://go.screen-orders.com/a';
  for (const names of [undefined, { [url]: 'go.screen-orders.com' }, { [url]: 'Margaret Smith' }, { [url]: 'other.com' }, { 'https://x.com/': 'x.com' }]) await batch(c, [url], 'screen', names);
  assert.deepEqual(asked, []);
  await batch(c, [url], 'screen', { [url]: 'screen-orders.com' });
  assert.deepEqual(asked.filter((a) => !/iana/.test(a)), ['https://registry.example/domain/screen-orders.com']);
});

test('the lookup only ever adds: no link gets a lower mark than without it, however old its site is', async () => {
  const engine = require('../server/lib/scan/engine');
  const { setTestFacts } = require('../server/lib/scan/research');
  const { analyze } = require('../server/lib/scan/url');
  config.isTest = true;
  const names = ['chase.orders-today', 'paypal-maps', 'secure-login-velmora', 'verify-account-velmora', 'velmora', 'paypa1', 'amaz0n-support', 'login.netflix-billing', 'overdrive', 'neocities', 'usps.track-help', 'bank-alert-77', 'my-apple-id.verify', 'wallet-restore', 'free-gift-cards', 'acme-dental', 'xn--pypal-4ve', 'a-b-c-d-e', 'microsoft-teams.join', 'dhl-parcel-fee'];
  const ends = ['com', 'top', 'info', 'net', 'co.uk', 'xyz', 'shop'];
  const paths = ['/', '/login', '/verify/account?id=8', '/a.pdf.exe'];
  const facts = [3, 40, 100, 900, 4000, 9000].map((d) => ({ registered: true, createdAt: Date.now() - d * DAY, expiresAt: Date.now() + 400 * DAY, status: ['active'] })).concat({ registered: false }, { registered: true, createdAt: Date.now() - 4000 * DAY, status: ['client hold'] });
  const rank = { null: 0, yellow: 1, orange: 2, red: 3 };
  let links = 0; let raised = 0; let kept = 0; let i = 0;
  for (const n1 of names) for (const end of ends) for (const p of paths) {
    const url = `https://${n1}.${end}${p}`;
    const name = analyze(url).registrable;
    const was = await engine.scanUrl(url, {});
    for (const registration of [facts[i++ % facts.length], facts[4]]) {
      setTestFacts(name, { registration: { available: true, ...registration } });
      db.exec('DELETE FROM research_cache');
      engine.invalidate(name);
      const is = await engine.scanUrl(url, { research: true, askName: name });
      links++;
      assert.ok(is.researched || is.knowledge.trusted, url);
      for (const t of ['scam', 'virus', 'malware']) assert.ok(is.threats[t].score >= was.threats[t].score && rank[is.threats[t].badge] >= rank[was.threats[t].badge], `${url} ${t}: ${was.threats[t].score} ${was.threats[t].badge} became ${is.threats[t].score} ${is.threats[t].badge}`);
      if (rank[is.overall.badge] > rank[was.overall.badge]) raised++;
      if (was.overall.badge) kept++;
    }
  }
  assert.ok(links > 1000 && raised > 20 && kept > 100, `${links} looked up, ${raised} raised, ${kept} with a mark before`);
});

test('the yellow Free shows on an old site stays on a paid plan', async () => {
  for (const host of ['chase.orders-today.com', 'paypal-maps.com']) {
    net.age[host.split('.').slice(-2).join('.')] = 4000;
    const text = `Here are the details: https://${host}/`;
    const [free, paid] = [await scan(await user(), text), await scan(await user('pro'), text)];
    assert.ok(free.links[0].badge, host);
    assert.equal(paid.records, 'answered');
    assert.equal(paid.links[0].badge, free.links[0].badge, host);
    assert.equal(paid.flag.title, free.flag.title);
  }
});

test('a delicate scan at the same moment does not take over the text lookup\'s "no registry listed"', async () => {
  const { research, askRegistry } = require('../server/lib/scan/research');
  const { analyze } = require('../server/lib/scan/url');
  const host = 'both-orders.zz';
  net.age[host] = 900;
  const [text, delicate] = await Promise.all([askRegistry(host, 4500), research(analyze(`https://${host}/`), { lite: true })]);
  assert.equal(text.registration.available, false);
  assert.equal(delicate.registration.registered, true, 'it asks the redirector, as it always did');
});

test('words from outside the page wait for a press: an address, or a form sent to the share target', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'assets', 'js', 'app', 'check.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /if \(r\.kind === 'text'\) \{ state\.shared = \{ text: r\.text, wait: true \};/);
  assert.match(src, /if \(handed\.wait\) go\.focus\(\);\n\s+else form\.requestSubmit\(\);/);
  assert.match(src, /if \(\/\^\\\/scan\\\/\(link\|threat\)\$\/\.test\(pick\(\)\.path\) && .*form\.requestSubmit\(\);/);
});

test('a young site turns the answer yellow, with the reason in plain words; the same text on Free asks nobody and stays as it was', async () => {
  const text = `Here are the details we talked about: https://www.${YOUNG}/a`;
  const free = await scan(await user(), text);
  assert.deepEqual(asked, [], 'Free asks nobody');
  assert.equal(free.flag, null);
  assert.equal(free.records, null);
  const paid = await scan(await user('pro'), text);
  assert.equal(paid.flag.title, 'Be careful with the link in this text');
  assert.equal(paid.flag.level, 'warn');
  assert.match(paid.flag.detail, SAYS);
  assert.equal(paid.links[0].badge, 'yellow');
  assert.equal(paid.records, 'answered');
  // The address has a stronger sign of its own: the site's age is still named, after it.
  net.age['secure-login-velmora.com'] = 20;
  const both = await scan(await user('pro'), 'Here are the details: https://secure-login-velmora.com/a');
  assert.match(both.flag.detail, /uses words scammers like, such as secure, login\. This site was created only 20 days ago\./);
});

test('Check something on screen: looked up for the app on a paid plan, and the sheet names the reason', async () => {
  const url = `https://${YOUNG}/b`;
  const r = await batch(await user('pro'), [url], 'screen', { [url]: YOUNG });
  assert.equal(r.researched, true);
  const shown = snip.judge(`The details are at ${url}`, [], r.byUrl);
  const message = shown.findings.find((f) => f.kind === 'message');
  assert.equal(shown.level, 'warn');
  assert.equal(message.title, 'Be careful with the link in this text');
  assert.match(message.detail, SAYS);
  asked.length = 0;
  const free = await batch(await user(), [`https://${YOUNG}/c`], 'screen', { [`https://${YOUNG}/c`]: YOUNG });
  assert.equal(free.researched, false);
  assert.deepEqual(asked, []);
  const src = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'snip.js'), 'utf8');
  assert.match(src, /opts\.api\('\/api\/v1\/live\/batch', \{ urls: result\.links, names: texts\.namesOf\(\[words, code\]\.filter\(Boolean\)\.join\('\\n'\), result\.links\), private: true, mode: 'fast', purpose: 'screen' \}\)/);
});

test('what Sentinel reads by itself asks nobody, on any plan; nor does anyone but the app get to ask as the screen check', async () => {
  const c = await user('max');
  let i = 0;
  for (const purpose of ['texts', 'clipboard', 'download', 'checkup']) {
    const url = `https://${YOUNG}/auto-${++i}`;
    const r = await batch(c, [url], purpose, { [url]: YOUNG });
    assert.equal(r.researched, false, purpose);
    assert.equal(Object.values(r.byUrl)[0].overall.badge, null, purpose);
  }
  config.deviceAccounts = false;     // not the app's own server
  const screen = () => { const url = `https://${YOUNG}/auto-${++i}`; return batch(c, [url], 'screen', { [url]: YOUNG }); };
  assert.equal((await screen()).researched, false);
  config.deviceAccounts = true;      // a companion's session
  db.prepare("UPDATE sessions SET kind = 'extension' WHERE user_id = (SELECT user_id FROM sessions ORDER BY created_at DESC LIMIT 1)").run();
  assert.equal((await screen()).researched, false);
  assert.deepEqual(asked, []);
  // Only the screen check names itself so.
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'desktop', 'src')).filter((x) => x.endsWith('.js') && x !== 'snip.js')) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', f), 'utf8'), /purpose: 'screen'/, f);
  }
});

test('a link that is a bare IP address has no name: nobody is asked, and the answer does not say so', async () => {
  const r = await scan(await user('pro'), 'Here are the details: http://93.184.215.14/a');
  assert.deepEqual(asked, []);
  assert.equal(r.records, null);
});

test('a registry that refuses or fails changes nothing, and the answer does not say its age was looked up', async () => {
  const c = await user('pro');
  let i = 0;
  for (const registry of [() => new Response('', { status: 403 }), () => new Response('', { status: 429 }), () => { throw new Error('unreachable'); }, () => new Response('not json')]) {
    net.registry = registry;
    const r = await scan(c, `Here are the details: https://refused-${++i}-orders.com/a`);
    assert.equal(r.flag, null);
    assert.equal(r.links[0].badge, null);
    assert.equal(r.records, 'silent');
  }
});

test('a registry that never answers holds the answer up no longer than the budget, however many links there are', async () => {
  const c = await user('pro');
  net.registry = () => new Promise(() => {});
  const started = Date.now();
  const r = await Promise.race([scan(c, `Look: ${Array.from({ length: 8 }, (_, i) => `https://slow-${i}-orders.com/a`).join(' ')}`), new Promise((_, no) => setTimeout(() => no(new Error('no answer in 9 seconds')), 9000).unref())]);
  assert.ok(Date.now() - started < 9000);
  assert.ok(r.links.length > 1 && r.links.every((l) => l.label !== 'Not checked'), 'every link still has its own check');
  assert.equal(r.flag, null);
  assert.equal(r.records, 'silent');
});

test('the Check page says the links were looked up only when they were', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'assets', 'js', 'app', 'check.js'), 'utf8').replace(/\r\n/g, '\n');
  const linksNote = new Function(`${/  function linksNote\(r\) \{[\s\S]*?\n  \}\n/.exec(src)[0]}return linksNote;`)();
  const links = [{}];
  assert.match(linksNote({ links, records: null }), /by their address only/);
  assert.match(linksNote({ links, records: 'answered' }), /How old their sites are was looked up too\. $/);
  assert.match(linksNote({ links, records: 'silent' }), /could not be checked\. $/);
  assert.doesNotMatch(linksNote({ links, records: 'silent' }), /looked up/);
  assert.match(linksNote({ links, records: 'some' }), /looked up too, but not for all of them/);
  assert.equal(linksNote({ links: [], records: null }), '');
});
