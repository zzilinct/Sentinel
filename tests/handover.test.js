'use strict';
/**
 * The companion's marks and the Windows app's: while the companion says its marks are in the page in front, the app
 * draws none of its own there (desktop/src/handover.js). In a real browser: scripts/verify-web/72-handover.js.
 */
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { create, pageHash, TTL_MS } = require('../desktop/src/handover');
const Masks = require('../web/assets/js/masks.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const URL_A = 'https://www.google.com/search?q=paypal+login';
const front = (over) => ({ url: URL_A, browser: 'chrome', private: false, ...over });
const said = (over) => ({ page: pageHash(URL_A), browser: 'chrome', private: false, marks: { red: 1, orange: 0, yellow: 0 }, level: 'all', ...over });

function setup(level = 'all') {
  const s = { t: 0, level, seen: [] };
  s.h = create({ level: () => s.level, levels: Masks.LEVELS.marks, onChange: (b) => s.seen.push(b), now: () => s.t });
  return s;
}

test('handover: the app stands back for the page the companion marked, whichever of the two is heard first', () => {
  const a = setup();
  a.h.page(front()); a.h.drawn(said());
  assert.deepEqual(a.seen, [true]);
  const b = setup();
  b.h.drawn(said()); b.h.page(front({ url: `${URL_A}#results` }));
  assert.deepEqual(b.seen, [true], 'what follows # is the page\'s own business');
  b.h.drawn(said());
  assert.deepEqual(b.seen, [true], 'said again, nothing is drawn again');
});

test('handover: another address, browser, private window or tab keeps the app\'s marks', () => {
  for (const other of [{ url: 'https://www.google.com/search?q=other' }, { browser: 'msedge' }, { private: true }, { url: 'not an address' }]) {
    const s = setup();
    s.h.drawn(said()); s.h.page(front(other));
    assert.deepEqual(s.seen, [], JSON.stringify(other));
  }
  const s = setup();
  s.h.page(front()); s.h.drawn(said()); s.h.page(front({ url: 'https://example.com/' })); s.h.page(null);
  assert.deepEqual(s.seen, [true, false], 'left for another page, the marks are back at once');
});

test('handover: two profiles, one address: once another window is in front only that window\'s companion can speak', () => {
  const s = setup();
  s.h.page(front()); s.h.drawn(said());
  s.h.window();   // the other profile's window, same browser and address: watch.js says the window, not a new page
  assert.deepEqual(s.seen, [true, false], 'nobody knows what is drawn there, so the app keeps its marks');
  s.h.drawn(said());
  assert.deepEqual(s.seen, [true, false, true], 'its own companion spoke');
  assert.match(read('desktop/src/main.js'), /onWindow: \(rect\) => \{\n\s+syncIslandKey\(Boolean\(rect\)\);\n\s+overlay\.setWindow\(rect\);\n\s+handover\.window\(\);/);
  assert.match(read('extension/src/background.js'), /ext\.windows\.get\(sender\.tab\.windowId\)\)\.focused\) return \{\};/);
});

test('handover: a companion that falls silent gives the marks back within seconds, with nobody touching anything', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup();
  const pass = (ms) => { s.t += ms; t.mock.timers.tick(ms); };
  s.h.page(front()); s.h.drawn(said());
  pass(2500); s.h.drawn(said()); pass(TTL_MS - 1);
  assert.deepEqual(s.seen, [true], 'one word every 2.5 s keeps it, and one lost word does not flicker');
  pass(1);
  assert.deepEqual(s.seen, [true, false]);
  assert.ok(TTL_MS <= 6000);
  s.h.drawn(said());
  assert.deepEqual(s.seen, [true, false, true], 'heard again');
});

test('handover: never at the cost of a warning, or of marks the person asked the app for', () => {
  const s = setup();
  s.h.page(front()); s.h.drawn(said());
  s.h.marks([{ badge: 'red' }, { badge: null }, { pending: true }]);
  assert.deepEqual(s.seen, [true]);
  s.h.marks([{ badge: 'red' }, { badge: 'orange' }]);
  assert.deepEqual(s.seen, [true, false], 'the app flags a result the companion calls clean: its marks show');
  s.h.marks([{ badge: 'orange' }]);
  assert.deepEqual(s.seen, [true, false, true], 'the companion saying worse is enough');
  const quiet = setup();
  quiet.h.page(front()); quiet.h.drawn(said({ level: 'danger' }));
  assert.deepEqual(quiet.seen, [], 'a companion told to leave ticks out does not take away the app\'s');
  quiet.level = 'danger'; quiet.h.update();
  assert.deepEqual(quiet.seen, [true]);
});

test('handover: a flagged result only read ahead of the view does not bring the app\'s marks back', () => {
  const s = setup();
  s.h.page(front()); s.h.drawn(said());
  s.h.marks([{ badge: 'red' }, { badge: 'red', ahead: true }]);
  assert.deepEqual(s.seen, [true], 'nobody sees it, and the companion may not have looked at it yet');
});

test('handover: the companion\'s marks go only once the app\'s are back, and at once where there is no app', async (t) => {
  const vm = require('vm');
  const src = read('extension/src/content/handover.js');
  for (const how of ['switched off', 'taken out', 'no app']) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const said = [], runtime = { id: 'x', sendMessage: async (m) => { said.push(m); return how === 'no app' ? { ok: true, app: false } : { ok: true }; } };
    const ctx = { setTimeout, setInterval, clearTimeout, clearInterval, chrome: { runtime }, document: { visibilityState: 'visible', addEventListener() {} }, window: { addEventListener() {} } };
    ctx.globalThis = ctx;
    vm.runInNewContext(src, ctx);
    const settle = () => new Promise((r) => setImmediate(r));
    let gone = 0;
    ctx.SentinelHandover.drawn(() => ({ marks: {}, level: 'all' }), () => { gone++; });
    t.mock.timers.tick(200); await settle();
    assert.equal(said.length, 1, how);
    if (how !== 'no app') { t.mock.timers.tick(1000); await settle(); assert.equal(said.length, 2, 'once more for an app that was still finding the page'); }
    if (how === 'taken out') { delete runtime.id; t.mock.timers.tick(2500); await settle(); } else ctx.SentinelHandover.stop(() => { gone++; });
    if (how === 'no app') { assert.equal(gone, 1, 'nobody else draws any'); t.mock.timers.reset(); continue; }
    t.mock.timers.tick(TTL_MS); await settle();
    assert.equal(gone, 0, `${how}: the app may still be standing back`);
    t.mock.timers.tick(600); await settle();
    assert.equal(gone, 1, how);
    assert.equal(said.length, 2, `${how}: nothing more is said`);
    t.mock.timers.reset();
  }
  assert.ok(src.includes(`const TTL_MS = ${TTL_MS};`), 'the two sides wait alike');
});

test('handover: the overlay leaves every mark out while the island goes on counting', () => {
  for (const b of ['red', 'orange', 'yellow', null]) assert.equal(Masks.shows('page', b), false);
  assert.ok(!Masks.LEVELS.marks.includes('page'), 'not a choice in Settings');
  assert.equal(Masks.shows('nonsense', 'red'), true);
  const page = read('desktop/src/pages/overlay-page.js');
  const place = page.slice(page.indexOf('function place(list'));
  assert.ok(place.indexOf('seenLinks.set(') < place.indexOf('M.shows(marksLevel'), 'counted before a mark is left out');
  assert.match(page, /if \(p && p\.level\) marksLevel = p\.level;/, 'the overlay takes the level as it comes');
});

test('handover: both sides hash an address alike', async () => {
  const bg = read('extension/src/background.js');
  const at = bg.indexOf('async function pageHash');
  const theirs = new Function(`${bg.slice(at, bg.indexOf('\n}\n', at) + 3)}; return pageHash;`)();
  for (const u of [URL_A, `${URL_A}#x`, 'https://www.bing.com/search?q=caf\u00e9 au lait', 'https://duckduckgo.com?q=a']) assert.equal(await theirs(u), pageHash(u));
});

test('POST /api/v1/live/drawn: only a companion\'s token, only the app\'s own server; a page cannot say it', async (t) => {
  const { startApp, client } = require('./fixtures');
  const config = require('../server/config');
  const app = await startApp();
  const heard = [];
  t.after(() => { config.deviceAccounts = false; delete process.parentPort; app.server.close(); });
  const c = client(app.base);
  const who = { email: `handover_${Math.random().toString(36).slice(2)}@example.com`, password: 'Correct-Horse-42' };
  assert.equal((await c.post('/api/v1/auth/signup', { ...who, firstName: 'Han', ageConfirmed: true, termsAccepted: true })).status, 201);
  assert.equal((await c.post('/api/v1/auth/login', who)).status, 200);
  const tokenFor = async (kind) => (await c.post('/api/v1/auth/client-token', { client: kind })).data.token;
  const token = await tokenFor('extension');
  const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const say = async (body, headers) => (await fetch(`${app.base}/api/v1/live/drawn`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })).status;
  const good = { ...said(), url: URL_A };

  assert.equal(await say(good, { Authorization: `Bearer ${token}`, Origin: EXT }), 404, 'a hosted server does not offer it');
  config.deviceAccounts = true;
  process.parentPort = { postMessage: (m) => heard.push(m) };

  assert.equal(await say(good, { Origin: 'https://www.google.com' }), 403, 'a web page');
  assert.equal(await say(good, { Origin: EXT }), 401, 'any other extension');
  assert.equal(await say(good, { Origin: app.base, Cookie: c.cookie }), 403, 'the sign-in cookie');
  assert.equal(await say(good, { Authorization: `Bearer ${await tokenFor('desktop')}` }), 403, 'a token that is not a companion\'s');
  assert.equal(await say(good, { Authorization: 'Bearer made-up-by-a-page-0000000000', Origin: 'https://www.google.com' }), 401, 'a made-up token');
  for (const bad of [{ page: URL_A }, { browser: 'explorer' }, { level: 'page' }, { marks: null }, { marks: { red: -1, orange: 0, yellow: 0 } }, { marks: { red: '9', orange: 0, yellow: 0 } }]) {
    assert.equal(await say({ ...good, ...bad }, { Authorization: `Bearer ${token}` }), 400, JSON.stringify(bad));
  }
  assert.deepEqual(heard, []);

  assert.equal(await say(good, { Authorization: `Bearer ${token}`, Origin: EXT }), 200);
  assert.deepEqual(heard, [{ type: 'drawn', ...said() }], 'what the app needs and nothing else: no address');
});

test('handover: the companion tells only the app on this computer, and takes the address from the browser', () => {
  const bg = read('extension/src/background.js');
  const at = bg.indexOf("async 'marks-drawn'");
  const handler = bg.slice(at, bg.indexOf('\n  },\n', at));
  assert.match(handler, /^async 'marks-drawn'\(\{ marks, level \}, sender\) \{\n {4}fromScript\(sender, 'serp\.js', 'mail\.js'\);/);
  assert.match(handler, /pageHash\(sender\.tab\.url\)/);
  const own = new RegExp(/if \(!\/(.+)\/\.test\(apiBase\)\) return \{ app: false \}/.exec(handler)[1]);
  assert.ok(own.test('http://127.0.0.1:47821') && !own.test('https://www.usesentinel.net') && !own.test('https://www.usesentinel.technology') && !own.test('http://127.0.0.1:47821.evil.example'));
});
