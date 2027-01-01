'use strict';
process.env.NODE_ENV = 'test';
// "Check a text message" (/text): the public website judges a text in the visitor's browser with the app's own rules.
// The file the website loads is run here as a browser would run it, and its answers are held to the app's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const { engineBundle } = require('../scripts/build-static');
const { here } = require('../server/lib/scan/textanswer');
const { say } = require('../web/assets/js/textcheck.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const plain = (o) => JSON.parse(JSON.stringify(o));
const SCAN = path.join(ROOT, 'server', 'lib', 'scan');
const DATA = { 'words.txt.gz': fs.readFileSync(path.join(SCAN, 'words.txt.gz')), 'wellknown.txt.gz': zlib.gzipSync(fs.readFileSync(path.join(SCAN, 'wellknown.txt'))) };

/** The website's engine in a page of its own. `asked`: everything it fetches. */
function page(asked = [], online = true) {
  const win = {};
  vm.runInNewContext(engineBundle(), {
    window: win, document: { currentScript: { src: 'https://example.github.io/Sentinel/assets/js/engine.js' } },
    fetch: async (...args) => {
      asked.push(args);
      if (!online) throw new TypeError('Failed to fetch');
      const b = DATA[args[0].split('/').pop()];
      return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
    },
    URL, Response, Blob, DecompressionStream, TextDecoder, console
  });
  return win.SentinelEngine;
}

const TEXTS = [
  { from: '+1 (415) 555-0199', text: 'USPS: Your package is on hold due to an unpaid redelivery fee of $1.99. Pay at https://usps-redeliver.top/pay' },
  { from: '', text: 'Hi Mum, this is my new number, my phone broke. Can you send me money for a bill today?' },
  { from: '+1 917 555 0101', text: 'Hello, is this Jessica?' },
  { from: '+1 917 555 0101', text: 'Your order is ready, details at https://paypa1-secure-login.com/' },
  { from: 'Mom', text: 'can you pick me up at 5' },
  { from: '72166', text: 'Your Chase verification code is 123456. Do not share it with anyone.' },
  { from: 'Amazon', text: 'Amazon: your package was delivered. Track at https://www.amazon.com/progress' },
  { from: '39769', text: 'E-ZPass: Your toll balance of $12.50 is due. Pay at https://www.e-zpassny.com or in the E-ZPass app' },
  { from: '', text: 'Hi, is this Linda?\nNo, wrong number\nI rarely use this app, add me on WhatsApp\nMy uncle taught me crypto trading, I made $4,000 profit last week on a trading platform' }
];

test('text page: the website\'s engine gives the app\'s own answer, scams and ordinary texts alike', async () => {
  const engine = page();
  for (const m of TEXTS) assert.deepEqual(plain(await engine.text(m)), plain(here(m)), m.text);
  const levels = TEXTS.map((m) => { const f = here(m).flag; return f && f.level; });
  assert.deepEqual(levels, ['danger', 'danger', 'warn', levels[3], null, null, null, null, 'danger']);
  assert.ok(levels[3], 'a bad link alone makes an ordinary sentence a warning');
});

test('text page: nothing of a message leaves the browser, only the two word lists are fetched, once', async () => {
  const asked = [];
  const engine = page(asked);
  for (const m of TEXTS) await engine.text(m);
  assert.deepEqual(plain(asked), [['https://example.github.io/Sentinel/assets/data/words.txt.gz'], ['https://example.github.io/Sentinel/assets/data/wellknown.txt.gz']]);
  const sends = /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|indexedDB|new Image|\.src\s*=|setItem|document\.cookie/;
  assert.doesNotMatch(read('web/assets/js/textcheck.js'), sends);
  assert.equal(engineBundle().match(/\bfetch\(/g).length, 1, 'one place in the engine fetches, and it is given the two lists');
  // Without the lists it still answers, and says what was missing.
  const off = await page([], false).text(TEXTS[0]);
  assert.equal(off.partial, true);
  assert.ok(say(off).facts.some(([k]) => k === 'Not every check ran'));
});

test('text page: a real site named by its own text lowers the alarm, as in the app', () => {
  // The same words, once with a stranger's link and once with the company's own.
  const words = 'Final notice: you have an unpaid toll balance of $6.99. Pay now at ';
  assert.equal(here({ text: `${words}https://ezpass-toll-pay.com` }).flag.level, 'danger');
  const real = here({ text: `${words}https://www.paypal.com` }).flag;
  assert.ok(!real || real.level === 'warn', JSON.stringify(real));
});

test('text page: a very long conversation is read by its start and its end, where the newest messages are', () => {
  const end = TEXTS[0].text;
  const r = here({ text: `${'We talked about the weather a lot. '.repeat(2000)}\n${end}` });
  assert.equal(r.cut, true);
  assert.equal(r.flag.level, 'danger');
});

test('text page: how serious it is decides the colour, and no answer says the text is safe', () => {
  const link = { url: 'https://a.example/', host: 'a.example', badge: 'red', label: 'Dangerous', reason: null };
  const flag = { level: 'danger', title: 'T', detail: 'D', advice: 'A' };
  assert.equal(say({ flag, links: [link] }).verdict, 'hangup');
  assert.equal(say({ flag, links: [] }).verdict, 'callback');
  assert.equal(say({ flag: { ...flag, level: 'warn' }, links: [] }).verdict, 'hold');
  const clear = say(here(TEXTS[4]));
  assert.equal(clear.verdict, 'clear');
  assert.match(clear.reason, /does not prove it is safe.*threat lists were not checked here/);
  assert.equal(clear.paid, '');
  assert.equal(say(here(TEXTS[1])).paid, 'bank');
});

test('text page: reached from the home page, the footer, the number check and the download page; a server sends it to its text scan', async () => {
  const home = read('web/index.html');
  assert.match(home.slice(home.indexOf('id="new"')), /<b>Text scan<\/b><p>[^\n]*<a href="\/text">/);
  for (const f of ['web/partials/footer.html', 'web/download.html']) assert.match(read(f), /href="\/text"/, f);
  assert.match(read('web/assets/js/numbercheck.js'), /\$\{here \? '\/text' : '\/app\/check'\}/);
  assert.match(read('web/text.html'), /never sent anywhere/);
  const { startApp } = require('./fixtures');
  const app = await startApp();
  try {
    for (const p of ['/text', '/text/', '/text.html']) {
      const r = await fetch(app.base + p, { redirect: 'manual' });
      assert.equal(r.status, 302, p);
      assert.equal(r.headers.get('location'), '/app/check');
    }
  } finally { app.server.close(); }
});
