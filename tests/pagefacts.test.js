'use strict';
// 1.22.0: the page's own shape, read in the browser for an address already suspect (server/lib/scan/pagefacts.js, checklist X03).
// Only yes-or-no facts and a protected brand's name may reach the scanner. Every page here is a made-up stub.
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.DB_PATH = path.join(os.tmpdir(), `sentinel-pagefacts-${process.pid}.db`);
Object.assign(process.env, { FEED_REFRESH_HOURS: '0', RESEARCH_ENABLED: '0', NODE_ENV: 'test' });
const test = require('node:test');
const assert = require('node:assert/strict');
require('../server/seed').run({ quiet: true });
const engine = require('../server/lib/scan/engine');
const { ALL_CHECKS } = require('../server/lib/scan/checklist');
const { analyze } = require('../server/lib/scan/url');
const facts = require('../server/lib/scan/pagefacts');

const TOKENS = ['paypal', 'onedrive'];
const el = (o = {}) => ({ querySelector: () => null, getBoundingClientRect: () => ({ width: 0, height: 0 }), ...o });
const page = ({ title = '', pw = false, forms = [], frames = [], host = 'site.pages.dev' } = {}) => ({
  title, location: { hostname: host, href: `https://${host}/` },
  querySelector: (s) => (pw && /password/.test(s) ? {} : null),
  querySelectorAll: (s) => (s === 'form' ? forms : s === 'iframe' ? frames : [])
});
const form = (action, hasPw = true) => el({ action, querySelector: () => (hasPw ? {} : null) });
const VIEW = { w: 1000, h: 800 };

test('the read gives five facts and nothing else: no title, no text, no field value', () => {
  const r = facts.read(page({ title: 'Sign in to PayPal secure', pw: true, forms: [form('https://elsewhere.example/post')] }), VIEW, TOKENS);
  assert.deepEqual(r, { password: true, crossForm: true, frame: false, brand: 'paypal', bareShop: false });
  assert.deepEqual(Object.keys(r).sort(), ['bareShop', 'brand', 'crossForm', 'frame', 'password']);
});

test('an honest page reads as nothing: own form, a title with no protected brand, a small frame', () => {
  const small = el({ getBoundingClientRect: () => ({ width: 300, height: 200 }) });
  const r = facts.read(page({ title: 'Acme dashboard', pw: true, forms: [form('/login'), form('https://sub.site.pages.dev/x'), form('https://other.example/search', false)], frames: [small] }), VIEW, TOKENS);
  assert.deepEqual(r, { password: true, crossForm: false, frame: false, brand: null, bareShop: false });
  assert.equal(facts.brandIn('One Drive for school', TOKENS), 'onedrive', 'neighbouring words join');
  assert.equal(facts.brandIn('Paypalish things', TOKENS), null);
});

test('a password form sent to the app\'s own auth host, a related name, or a known sign-in service is not "another site"; a stranger is', () => {
  const sends = (action, host = 'app.acme.co.uk') => facts.read(page({ pw: true, host, forms: [form(action)] }), VIEW, TOKENS).crossForm;
  assert.equal(sends('https://auth.acme.co.uk/session'), false, 'same registrable domain under a country ending');
  assert.equal(sends('https://login.acme.com/x', 'app.acme.com'), false);
  assert.equal(sends('https://accounts.google.com/signin', 'my.pages.dev'), false, 'an identity provider');
  assert.equal(sends('https://tenant.auth0.com/u/login', 'my.pages.dev'), false);
  assert.equal(sends('https://collect.example.net/post', 'app.acme.com'), true);
  assert.equal(sends('https://acme.co.uk.evil.example/p'), true, 'a lookalike tail is another site');
});

test('one window-sized frame is read; two frames, or a small one, are not', () => {
  const big = el({ getBoundingClientRect: () => ({ width: 980, height: 790 }) });
  assert.equal(facts.read(page({ frames: [big] }), VIEW, TOKENS).frame, true);
  assert.equal(facts.read(page({ frames: [big, big] }), VIEW, TOKENS).frame, false);
});

const score = async (url, f) => engine.scanUrl(url, { threats: ['scam'], research: false, hint: f ? { facts: f } : null });
const OFF = { password: false, crossForm: false, frame: false, brand: null };

test('the same free-host address is marked with the page facts and not without them', async () => {
  const url = 'https://my-notes.pages.dev/';
  assert.equal((await score(url)).overall.badge, null);
  assert.equal((await score(url, OFF)).overall.badge, null, 'facts that say nothing change nothing');
  assert.ok((await score(url, { ...OFF, password: true, crossForm: true })).overall.badge, 'a password sent to another site');
  assert.ok((await score(url, { ...OFF, password: true, brand: 'paypal' })).overall.badge, 'a password box under a protected brand title');
  const brandOnly = await score(url, { ...OFF, brand: 'paypal' });
  assert.ok(['yellow', null].includes(brandOnly.overall.badge) && brandOnly.overall.badge !== 'orange', 'a title alone is never orange');
});

test('an honest sign-in on a free host passes: its own form, its own name, no protected brand', async () => {
  assert.equal((await score('https://acme-app.vercel.app/', { ...OFF, password: true })).overall.badge, null);
});

test('the brand\'s own site is not marked for saying its own name', () => {
  const x03 = ALL_CHECKS.find((c) => c.id === 'X03');
  const hint = { facts: { ...OFF, password: true, brand: 'paypal' } };
  assert.equal(x03.run({ p: analyze('https://www.paypal.com/signin'), hint }).status, 'pass');
  assert.equal(x03.run({ p: analyze('https://paypal.example.pages.dev/'), hint }).status, 'fail');
  assert.equal(x03.run({ p: analyze('https://x.pages.dev/'), hint: null }).status, 'skip', 'no page read: skipped');
});

test('the scanner takes only booleans and a protected brand: anything else sent is dropped', async () => {
  const dirty = { password: 'yes', crossForm: 1, frame: true, brand: 'not-a-brand', title: 'Sign in', text: 'secret', value: 'hunter2' };
  // Through the same cleaning the route and engine use: an unknown brand is null, a non-true flag is false.
  const v = await engine.scanUrl('https://my-notes.pages.dev/', { threats: ['scam'], research: false, hint: { facts: dirty } });
  const x03 = v.checklist.items.find((c) => c.id === 'X03');
  assert.match(x03.detail, /window-sized frame/, 'only the frame, a real true, counted: "yes" and 1 are not passwords');
  assert.doesNotMatch(JSON.stringify(v), /hunter2|secret|not-a-brand/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'scan.routes.js'), 'utf8'), /facts: h\.facts/);
});

// 1.25.0: a shop that shows no way to reach it, on an address without mail servers (checklist X04).
const CART = '<a href="/cart">Cart</a>';
test('a bare shop sells things and shows no phone number, email address, chat or social page; any one of them is enough', () => {
  const bare = (text, html = '') => facts.bareShop(text, CART + html);
  assert.equal(bare('Boots $30.00 Shoes $12.00'), true);
  assert.equal(bare('Stiefel 30,00 € Schuhe 12,00 €'), true);
  assert.equal(bare('Boots 300 kr Shoes 120 kr', '<a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>'), true, 'a share button is not the shop\'s page');
  assert.equal(facts.bareShop('Boots $30.00 Shoes $12.00', '<p>A list of prices</p>'), false, 'no cart: not a shop');
  assert.equal(bare('Our story'), false, 'no prices: not a shop page');
  for (const t of ['Call us: (020) 7000 0000', 'Tel. 030 0000000', '+44 20 7000 0000', 'hello@little-shop.example']) assert.equal(bare(`Boots $30.00 Shoes $12.00 ${t}`), false, t);
  for (const h of ['<a href="tel:0200000">Ring</a>', '<a href="mailto:a@b.example">Write</a>', '<a href="https://www.instagram.com/littleshop">Instagram</a>', '<a href="https://wa.me/440000">Chat</a>', '<script type="application/ld+json">{"@type":"PostalAddress"}</script>']) assert.equal(bare('Boots $30.00 Shoes $12.00', h), false, h);
});

test('a page built to be slow to read is read quickly', () => {
  const t = Date.now();
  for (const s of ['1'.repeat(60000), '+1 '.repeat(20000), 'a'.repeat(60000), 'tel '.repeat(15000), '$'.repeat(60000), 'href     ='.repeat(90000)]) facts.bareShop(`$1 $2 ${s}`, CART + s);
  assert.ok(Date.now() - t < 1500);
});

test('the shop check needs both halves, stays yellow, and leaves old names and shops that receive email alone', async () => {
  const research = require('../server/lib/scan/research');
  const config = require('../server/config');
  const was = [config.researchEnabled, config.researchLite];
  Object.assign(config, { researchEnabled: false, researchLite: true });
  const DAY = 86400000;
  let n = 0;
  const scan = async ({ days = 400, mx = false, bareShop = true, registration } = {}) => {
    const host = `quiet-meadow-${++n}.com`;
    research.setTestFacts(host, { registration: registration || { available: true, registered: true, createdAt: Date.now() - days * DAY, expiresAt: Date.now() + 500 * DAY, status: [] }, dns: { resolves: true, addresses: ['203.0.113.10'], privateAddress: false, mx, nameservers: [] } });
    return engine.scanUrl(`https://${host}/`, { threats: ['scam'], research: true, hint: { facts: { ...OFF, bareShop } } });
  };
  try {
    const v = await scan();
    assert.equal(v.overall.badge, 'yellow');
    assert.match(v.clues[0].text, /shows no way to contact it and cannot receive email.*before you pay/);
    assert.equal((await scan({ registration: { available: false } })).overall.badge, 'yellow', 'an age nobody knows does not hide it');
    for (const days of [3, 30, 90, 300, 1200]) assert.equal((await scan({ days })).overall.badge, 'yellow', `${days} days old: yellow, never orange by this`);
    assert.equal((await scan({ days: 2500 })).overall.badge, null, 'a name held for more than five years');
    assert.equal((await scan({ mx: true })).overall.badge, null, 'its address receives email');
    assert.equal((await scan({ mx: null })).overall.badge, null, 'nobody knows whether it does');
    assert.equal((await scan({ bareShop: false })).overall.badge, null, 'the page shows a way to reach it');
    assert.equal((await scan({ bareShop: 'yes' })).overall.badge, null, 'only a real true counts');
  } finally { [config.researchEnabled, config.researchLite] = was; }
  assert.equal((await engine.scanUrl('https://quiet-meadow.com/', { threats: ['scam'], research: false, hint: { facts: { ...OFF, bareShop: true } } })).overall.badge, null, 'a fast check asks nobody about mail, so it says nothing');
});

test('on a page the hosted service opened itself, missing contact pages and a bare shop are one sign, not two', () => {
  const pg = require('../server/lib/scan/content').parse('<title>Meadow</title><a href="/cart">Cart</a> Boots $30.00 Shoes $12.00 Add to cart', 'https://quiet-meadow.com/');
  assert.equal(pg.bareShop, true);
  const run = (id, mx) => ALL_CHECKS.find((c) => c.id === id).run({ p: analyze('https://quiet-meadow.com/'), brand: {}, research: { registration: {}, dns: { mx }, http: { page: pg } } });
  assert.equal(run('X04', false).points, 46);
  assert.equal(run('P23', false).status, 'skip');
  assert.equal(run('X04', true).status, 'pass');
  assert.equal(run('P23', true).status, 'warn', 'with email it is still said, and weighs as it did');
});

test('the companion\'s copy is the server\'s file, and its brand names are the protected ones of five letters or more', () => {
  const ext = path.join(__dirname, '..', 'extension', 'src', 'content');
  assert.equal(fs.readFileSync(path.join(ext, 'pagefacts.js'), 'utf8'), fs.readFileSync(path.join(__dirname, '..', 'server', 'lib', 'scan', 'pagefacts.js'), 'utf8'));
  const tokens = require('vm').runInNewContext(`${fs.readFileSync(path.join(ext, 'brandtokens.js'), 'utf8')};SentinelBrandTokens`, {});
  assert.deepEqual([...tokens], require('../server/lib/scan/brands').BRANDS.map((b) => b.token).filter((t) => t.length >= 5));
});
