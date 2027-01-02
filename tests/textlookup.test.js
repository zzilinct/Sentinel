'use strict';
/**
 * A text someone asks Sentinel to check: on Pro and up the domain registry and DNS are asked about the NAME of each site
 * in it, and nobody else about anything. Free, and every text or link Sentinel reads by itself, ask nobody. The registry
 * and DNS are answered here: nothing leaves this computer.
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
const net = { age: {}, registry: null, dns: null };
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
    if (net.dns) return net.dns();
    if (m === 'resolve4') return ['93.184.215.14'];
    throw Object.assign(new Error('none'), { code: 'ENODATA' });
  });
}
let opened = 0;
mock.method(netguard, 'safeFetch', async () => { opened++; throw new Error('a site was opened'); });
const { client, startApp } = require('./fixtures');
const { db } = require('../server/lib/db');
const snip = require('../desktop/src/snip');

test.before(async () => { app = await startApp(); });
test.after(() => { config.isTest = true; app.server.closeAllConnections(); app.server.close(); mock.restoreAll(); try { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the runner cleans up */ } });
test.beforeEach(() => { asked.length = 0; net.registry = null; net.dns = null; config.isTest = false; config.deviceAccounts = true; config.researchEnabled = false; config.researchLite = true; });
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
const batch = async (c, urls, purpose) => { const r = await c.post('/api/v1/live/batch', { urls, private: true, mode: 'fast', purpose }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
// Youth alone is a note: with one small sign in the address itself (its ending), the two together are yellow.
const YOUNG = 'velmora-tasks.top';
net.age[YOUNG] = 3;
const SAYS = /created less than two weeks ago/;

test('only the name of each site leaves, to the registry IANA lists and to DNS, and nothing opens the site', async () => {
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
    assert.deepEqual([...new Set(left)].sort(), [`dns ${host}`, `dns go.${host}`, `https://registry.example/domain/${host}`].sort());
  }
  assert.equal(opened, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM research_cache WHERE host LIKE '%quiet-orders%'").get().n, 0, 'the name of the site is not written to the disk');
});

test('an ending IANA lists no registry for is asked of no one else', async () => {
  const c = await user('pro');
  await scan(c, 'See https://quiet-orders.zz-none.de/a');
  assert.ok(asked.some((a) => a.startsWith('dns ')));
  assert.deepEqual(asked.filter((a) => /^http/.test(a) && !/iana/.test(a)), []);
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
  const r = await batch(await user('pro'), [url], 'screen');
  assert.equal(r.researched, true);
  const shown = snip.judge(`The details are at ${url}`, [], r.byUrl);
  const message = shown.findings.find((f) => f.kind === 'message');
  assert.equal(shown.level, 'warn');
  assert.equal(message.title, 'Be careful with the link in this text');
  assert.match(message.detail, SAYS);
  asked.length = 0;
  const free = await batch(await user(), [`https://${YOUNG}/c`], 'screen');
  assert.equal(free.researched, false);
  assert.deepEqual(asked, []);
  const src = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'snip.js'), 'utf8');
  assert.match(src, /opts\.api\('\/api\/v1\/live\/batch', \{ urls: result\.links, private: true, mode: 'fast', purpose: 'screen' \}\)/);
});

test('what Sentinel reads by itself asks nobody, on any plan; nor does anyone but the app get to ask as the screen check', async () => {
  const c = await user('max');
  let i = 0;
  for (const purpose of ['texts', 'clipboard', 'download', 'checkup']) {
    const r = await batch(c, [`https://${YOUNG}/auto-${++i}`], purpose);
    assert.equal(r.researched, false, purpose);
    assert.equal(Object.values(r.byUrl)[0].overall.badge, null, purpose);
  }
  config.deviceAccounts = false;     // not the app's own server
  assert.equal((await batch(c, [`https://${YOUNG}/auto-${++i}`], 'screen')).researched, false);
  config.deviceAccounts = true;      // a companion's session
  db.prepare("UPDATE sessions SET kind = 'extension' WHERE user_id = (SELECT user_id FROM sessions ORDER BY created_at DESC LIMIT 1)").run();
  assert.equal((await batch(c, [`https://${YOUNG}/auto-${++i}`], 'screen')).researched, false);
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

test('a registry that refuses or fails changes nothing, and the answer does not say the site was looked up', async () => {
  const c = await user('pro');
  net.dns = () => { throw Object.assign(new Error('no'), { code: 'ESERVFAIL' }); };
  let i = 0;
  for (const registry of [() => new Response('', { status: 403 }), () => new Response('', { status: 429 }), () => { throw new Error('unreachable'); }, () => new Response('not json')]) {
    net.registry = registry;
    const r = await scan(c, `Here are the details: https://refused-${++i}-orders.com/a`);
    assert.equal(r.flag, null);
    assert.equal(r.links[0].badge, null);
    assert.equal(r.records, 'silent');
  }
});

test('directories that never answer hold the answer up no longer than the budget, however many links there are', async () => {
  const c = await user('pro');
  net.dns = () => new Promise(() => {});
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
  assert.match(linksNote({ links, records: 'answered' }), /also looked up in public internet directories/);
  assert.match(linksNote({ links, records: 'silent' }), /did not answer/);
  assert.equal(linksNote({ links: [], records: null }), '');
});
