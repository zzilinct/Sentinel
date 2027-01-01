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
  assert.equal(clear.big, 'We cannot tell from this text.');
  assert.match(clear.reason, /does not mean it is safe/);
  assert.match(clear.next, /do not\. First ask/);
  assert.equal(clear.paid, '');
  assert.equal(say(here(TEXTS[1])).paid, 'bank');
});

test('text page: quiet words with a suspicious link are not "no signs of a scam", and honest texts stay calm', () => {
  for (const [text, host] of [['Royal Mail: your parcel is ready. Details at https://royalmail-parcel-info.com/', 'royalmail-parcel-info.com'], ['Your receipt is at https://paypal-receipt.info/', 'paypal-receipt.info']]) {
    const r = here({ text });
    assert.equal(r.links[0].badge, 'yellow', text);
    const a = say(r);
    assert.deepEqual([a.verdict, a.big], ['hold', 'Be careful with the link in this text.'], text);
    assert.ok(a.reason.startsWith(`${host}: Uses "`), a.reason);
    assert.match(a.next, /^Do not tap the link/);
  }
  // A shortened link gets no mark of its own, so it does not change the answer. Neither does any honest mail or text here.
  assert.equal(say(here({ text: 'The menu is here https://bit.ly/3abc' })).verdict, 'clear');
  const sets = require('../scripts/evaluate-emails.json');
  const honest = ['honestTexts', 'legit', 'honestRows', 'freshHonest', 'freshRowHonest', 'practiceHonest', 'unseenRowHonest'].flatMap((k) => sets[k]);
  assert.ok(honest.length > 300);
  const warned = honest.filter((m) => { const r = here({ from: '+1 212 736 5000', text: m.text || `${m.from}: ${m.subject}. ${m.body}` }); return r.flag && /^Be careful with the link/.test(r.flag.title); });
  assert.deepEqual(warned.map((m) => m.name), []);
});

test('text page: leaving it empties the form and the answer, so Back shows nothing of the message', () => {
  const on = {};
  const el = () => ({ dataset: {}, style: {}, value: '', textContent: '', setAttribute() {}, querySelector: () => el(), replaceChildren() {}, scrollIntoView() {} });
  const parts = {};
  const root = { innerHTML: '', querySelector: (s) => (parts[s] = parts[s] || el()), addEventListener: (t, f) => { on[t] = f; },
    reset: () => { parts['#text-in'].value = ''; parts['#text-from'].value = ''; on.reset(); } };
  const left = {};
  vm.runInNewContext(read('web/assets/js/textcheck.js'), { document: { querySelector: () => root, createElement: el }, window: { SentinelMasks: { mark: () => '', svg: () => '' } },
    sessionStorage: { getItem: () => null }, addEventListener: (t, f) => { left[t] = f; } });
  Object.assign(root.querySelector('#text-in'), { value: 'a private message' });
  Object.assign(root.querySelector('#text-from'), { value: 'Anna' });
  parts['.call__answer'].dataset.verdict = 'hangup';
  assert.ok(left.pagehide, 'it hears that the page is left');
  left.pagehide();
  assert.deepEqual([parts['#text-in'].value, parts['#text-from'].value, parts['.call__answer'].dataset.verdict], ['', '', 'idle']);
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
