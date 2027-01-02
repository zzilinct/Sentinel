'use strict';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { payPage } = require('../server/lib/scan/paycheck');
const paypause = require('../desktop/src/paypause');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SAYS = 'No real company, government office or bank asks to be paid in gift cards or crypto.';

test('pages that sell gift cards are known by their address', () => {
  for (const u of ['https://www.amazon.com/gift-cards/b/?ie=UTF8&node=2238192011', 'https://www.target.com/c/gift-cards/-/N-5xsxu',
    'https://www.walmart.com/cp/gift-cards/96894', 'https://www.apple.com/shop/gift-cards', 'https://www.amazon.com/Amazon-eGift-Card-Logo/dp/B07PCMWTSG',
    'https://store.steampowered.com/digitalgiftcards/', 'https://www.giftcards.com/', 'https://www.cardcash.com/buy-gift-cards/',
    'https://www.raise.com/', 'https://shop.example/giftcard']) assert.equal(payPage(u), 'gift', u);
});

test('crypto send and withdraw pages and crypto ATM locators are known by their address', () => {
  for (const u of ['https://www.binance.com/en/my/wallet/account/main/withdrawal/crypto', 'https://www.coinbase.com/send',
    'https://pro.kraken.com/app/withdraw', 'https://coinatmradar.com/', 'https://bitcoindepot.com/locations/',
    'https://shop.example/bitcoin-atm/', 'https://maps.example/crypto-atms-near-me']) assert.equal(payPage(u), 'crypto', u);
});

test('ordinary pages, a send page off an exchange, and flagged pages are not pay pages', () => {
  for (const u of ['https://www.amazon.com/', 'https://shop.example/gifts', 'https://shop.example/regift-ideas', 'https://www.coinbase.com/price/bitcoin',
    'https://mail.example/send', 'https://news.example/bitcoin-price', 'http://127.0.0.1/gift-cards', 'not a url']) assert.equal(payPage(u), null, u);
  assert.equal(payPage('https://shop.example/gift-cards', { overall: { badge: 'red' } }), null, 'a flagged page has its own warning');
  assert.equal(payPage('https://shop.example/gift-cards', { overall: { badge: 'yellow' } }), 'gift');
});

test('pages about gift cards or crypto are not pay pages, by their address alone', () => {
  for (const u of ['https://consumer.ftc.gov/articles/avoiding-and-reporting-gift-card-scams', 'https://www.aarp.org/money/scams-fraud/info-2019/gift-card.html',
    'https://www.bbc.com/news/gift-card-scam-warning', 'https://www.target.com/guest/gift-card-balance', 'https://www.walmart.com/help/article/gift-card-scams/1',
    'https://help.coinbase.com/en/coinbase/trading-and-funding/sending-or-receiving-cryptocurrency/send-crypto', 'https://www.coinbase.com/learn/tips-and-tutorials/how-to-send-crypto',
    'https://www.example-bank.com/fraud/bitcoin-atm-scams', 'https://blog.example.com/gift-cards-for-teachers']) assert.equal(payPage(u, null, 'gift'), null, u);
  assert.equal(payPage('https://www.amazon.com/Best-Buy-Gift-Card/dp/B01N1M3K0P'), 'gift', 'a shop named Best is still a shop');
});

test('the pause speaks only after a sign in the last hour, the latest sign, once per site', () => {
  const t0 = 1_000_000_000;
  const p = paypause.create();
  assert.deepEqual(p.ask('giftshop.example', { at: t0 }), { sign: null, again: false }, 'never on its own');
  assert.deepEqual(p.ask('giftshop.example', { at: t0 }), { sign: null, again: false }, 'nothing shown, so nothing counted');
  p.sign('page', t0);
  p.sign('call', t0 + 1000);
  p.sign('nonsense', t0 + 2000);
  assert.deepEqual(p.ask('giftshop.example', { at: t0 + 5000 }), { sign: 'call', again: false });
  assert.deepEqual(p.ask('giftshop.example', { at: t0 + 6000 }), { sign: 'call', again: true }, 'once per site');
  assert.deepEqual(p.ask('coinatmradar.com', { at: t0 + paypause.HOUR + 2000 }), { sign: null, again: false }, 'an hour later the signs are old');
  assert.deepEqual(p.ask('coinatmradar.com', { at: t0 + paypause.HOUR + 2000, remoteNow: true }), { sign: 'remote', again: false }, 'a remote-control program running now');
  p.sign('chat', t0 + 2 * paypause.HOUR);
  assert.equal(p.ask('private', { at: t0 + 2 * paypause.HOUR }).sign, 'chat');
});

test('the Windows app and the companion say the one thing, calmly, with one way to close it', () => {
  const guard = (read('desktop/src/pages/guard.html') + read('desktop/src/pages/guard-page.js'));
  const note = read('extension/src/content/guard.js');
  for (const s of [guard, note]) {
    assert.ok(s.includes(SAYS));
    assert.ok(s.includes('I am buying this for myself'));
    assert.ok(s.includes('call your bank on the number on the back of your card'));
  }
  const pause = guard.slice(guard.indexOf('function pause()'), guard.indexOf("if (mode === 'escape')"));
  assert.ok(!/—/.test(pause) && !/—/.test(note.slice(note.indexOf('pauseNote'))), 'no em dashes');
  assert.match(pause, /buttons: \[\{ label: 'I am buying this for myself', primary: true, cancel: true, run: \(\) => act\('dismiss'\) \}\]/, 'one button, and it only closes');
  assert.match(note, /small: true,[\s\S]{0,80}title: 'A moment before you pay'/, 'a corner note, never a block');
});

test('the signs are wired: flagged pages, chat warnings, the shield, the call check; the log never says where', () => {
  const main = read('desktop/src/main.js');
  assert.match(main, /remote\.flaggedPage\(\);\s+pause\.sign\('page'\);/);
  assert.match(main, /if \(c\.flagged && !c\.mild\) \{ tally\('chat_flagged', c\.flagged\); pause\.sign\('chat'\)/);
  assert.match(main, /!alarms\.length\) return;\s+pause\.sign\('remote'\);/);
  assert.match(main, /handle\('sentinel:call-hangup', \(\) => \{ pause\.sign\('call'\);/);
  assert.match(main, /appLog\(`pay pause: \$\{what\}, /);
  assert.ok(!/appLog\(`pay pause:[^\n]*(page\.url|host)/.test(main), 'never the address');
  assert.match(read('web/assets/js/callcheck.js'), /r\.verdict === 'hangup' && was && was !== 'hangup' && window\.sentinelDesktop && window\.sentinelDesktop\.callHangUp\) window\.sentinelDesktop\.callHangUp\(\)/);
  const bg = read('extension/src/background.js');
  assert.match(bg, /if \(severe\) await sessionSet\('paySign', Date\.now\(\)\);\s+if \(severe && settings\.warnOnNavigate/);
});

/* ------------------------------------------------------ the question at a bank */

/**
 * main.js's own shield window and everything that opens, closes or waits for it here, with the real rules behind them. A
 * window that is closed goes on existing until `b.closed()`, as Windows may finish later. `b.up()` is what a person sees.
 */
function bank(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  const main = read('desktop/src/main.js').replace(/\r\n/g, '\n');
  const fn = (name) => { let at = main.indexOf(`function ${name}(`); if (at < 0) return ''; if (main.slice(at - 6, at) === 'async ') at -= 6; const line = main.slice(at, main.indexOf('\n', at)); return line.endsWith('}') ? line : main.slice(at, main.indexOf('\n}', at) + 2); };
  const handler = (name) => { const from = main.indexOf(`\n    ${name}: (`) + 1; return main.slice(from, main.indexOf('\n    },', from) + 7); };
  const inert = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : inert), apply: () => inert });
  const remoteguard = require('../desktop/src/remoteguard');
  const remote = remoteguard.create();
  remote.update([]);
  const closing = [];
  const windows = [];
  const cardWindow = () => {
    const w = { gone: false, going: false, on: {}, mode: null, isDestroyed: () => w.gone, isVisible: () => !w.going, close: () => { w.going = true; closing.push(w); } };
    const on = (ev, f) => { w.on[ev] = f; };
    windows.push(w);
    return new Proxy(w, { get: (o, k) => (k === 'on' ? on : k === 'loadFile' ? (_, { query }) => { w.mode = query.mode; } : k in o ? o[k] : inert) });
  };
  const state = { shield: true, trusted: [], full: false };
  const env = {
    URL, Boolean, Date, Map, String, Math, path, __dirname, analyze: require('../desktop/shared/url').analyze, remote, remoteguard, cardWindow, setTimeout, clearTimeout,
    pause: paypause.create(), bankNotes: paypause.notes(), payNotes: paypause.notes(), paypause, PAUSE_SIGNS: { call: 'the call check said hang up' },
    guardWin: null, guardMode: null, guardPid: 0, ranAsked: null, pauseFor: null, bankWarned: new Map(), badPage: null, pageInFront: null, pauseSkipped: null, quitting: false,
    lookQuery: () => ({}), remoteGuardOn: () => state.shield, trustedRemote: () => state.trusted, log: [], appLog: (l) => env.log.push(l),
    fullscreenInFront: async () => state.full, watch: { status: () => ({ window: null }), keepAbove() {} }
  };
  const scope = new Proxy(env, { has: () => true, get: (o, k) => (k === Symbol.unscopables ? undefined : k in o ? o[k] : inert) });
  const own = ['escapeKey', 'siteOf', 'showGuard', 'guardGone', 'closeGuard', 'guardAsking', 'checkMoneyPage', 'askBank', 'askPause', 'resumePause', 'askTyped', 'showTyped', 'askAboutRemote', 'guardAction'];
  const run = new Function('env', `with (env) { ${own.map(fn).join('\n')}\nreturn { ${handler('onPage')}\n${handler('onWindow')} showGuard, askPause, showTyped, askAboutRemote, guardAction }; }`)(scope);
  const b = {
    ...run, remote, state, log: env.log, pause: env.pause, wait: (ms) => t.mock.timers.tick(ms), settle: async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); },
    up: () => { const w = windows.filter((x) => !x.gone && !x.going).pop(); return w ? w.mode : ''; },
    closed: () => { for (const w of closing.splice(0)) { w.gone = true; if (w.on.closed) w.on.closed(); } },
    /** A page in front. Answers with the window that is new: 'money' is the question, 'bank' the remote-control warning. */
    open: (url, more = {}) => { const page = { url, private: false, search: false, ...more }; const was = env.log.length + windows.length; const mode = b.up(); run.onPage(page); b.closed(); return env.log.length + windows.length !== was || b.up() !== mode ? b.up() : ''; },
    no: () => { run.guardAction('dismiss', ''); b.closed(); },
    /** Windows closes the window in front itself (Alt+F4). */
    altF4: () => { const w = windows.filter((x) => !x.gone && !x.going).pop(); w.gone = true; w.on.closed(); },
    quit: () => { env.quitting = true; }
  };
  return b;
}
const BANK = 'https://www.chase.com/';

const PAYPAL = 'https://www.paypal.com/';
const WELLS = 'https://www.wellsfargo.com/';

test('at a bank: asked within an hour of "Hang up", once per site an hour, and its log never says where', (t) => {
  const b = bank(t);
  b.pause.sign('call');
  assert.equal(b.open('https://shop.example/'), '', 'no bank');
  assert.equal(b.open(BANK), 'money');
  b.no();
  assert.equal(b.up(), '');
  assert.equal(b.open('https://secure.chase.com/login'), '', 'the same bank, its login page');
  assert.equal(b.open(PAYPAL), 'money', 'another site');
  b.no();
  b.wait(50 * 60 * 1000);
  b.pause.sign('call');
  assert.equal(b.open(BANK), '', 'a new sign, the same hour');
  b.wait(11 * 60 * 1000);
  assert.equal(b.open(BANK), 'money', 'an hour after the last time, the new sign still fresh');
  assert.deepEqual([...new Set(b.log)], ['pay pause: a bank page, after the call check said hang up; asked']);
});

test('at a bank: silent with no call sign, an old one, or the shield off', (t) => {
  const b = bank(t);
  assert.equal(b.open(BANK), '', 'no sign');
  for (const kind of ['page', 'chat', 'remote']) { b.pause.sign(kind); assert.equal(b.open(BANK), '', `only ${kind}`); }
  b.pause.sign('call');
  b.state.shield = false;
  assert.equal(b.open(BANK), '', 'the shield is off');
  b.state.shield = true;
  b.wait(paypause.HOUR);
  b.pause.sign('page');
  assert.equal(b.open(BANK), '', 'an hour later, whatever came since');
  assert.deepEqual(b.log, [], 'an ordinary bank visit leaves no line');
});

test('at a bank: asked after "Hang up" whatever came after it', (t) => {
  const b = bank(t);
  b.pause.sign('call');
  for (const [kind, url] of [['page', BANK], ['chat', PAYPAL], ['remote', WELLS]]) {
    b.wait(1000);
    b.pause.sign(kind);
    assert.equal(b.open(url), 'money', `the call, then ${kind}`);
    b.no();
  }
});

test('at a bank in a private window: asked once, and which bank is not remembered', (t) => {
  const b = bank(t);
  b.pause.sign('call');
  assert.equal(b.open(BANK, { private: true }), 'money');
  b.no();
  assert.equal(b.open(PAYPAL, { private: true }), '', 'every private window is the same one');
  assert.equal(b.open(BANK), 'money', 'an ordinary window does not know what a private one was asked');
});

test('at a bank: a running remote-control program gets its warning instead, and nothing is counted as asked', (t) => {
  const b = bank(t);
  b.pause.sign('call');
  b.remote.update(['quickassist']);
  assert.equal(b.open(BANK), 'bank');
  assert.equal(b.open(BANK), '', 'the warning was given: still no question while the program runs');
  b.no();
  assert.deepEqual(b.log, []);
  b.remote.update([]);
  assert.equal(b.open(BANK), 'money', 'the program is gone: now the question');
  b.no();
  b.remote.update(['anydesk']);
  b.state.trusted = ['anydesk'];
  assert.equal(b.open(PAYPAL), 'money', 'a program the person uses themselves does not hold the question back');
  b.no();
  b.showGuard('ran');
  assert.equal(b.open(WELLS), '', 'never over anything else the shield shows');
  b.no();
  assert.equal(b.open(WELLS), 'money', 'and it was not counted');
});

test('at a bank: a question that went with its page before 3 seconds, or was replaced, is asked again; one that stood is not', (t) => {
  const b = bank(t);
  b.pause.sign('call');
  assert.equal(b.open(BANK), 'money');
  b.wait(2900);
  b.open('https://news.example/');
  assert.equal(b.up(), '', 'it goes with its page');
  b.wait(10000);
  assert.equal(b.open(BANK), 'money', 'gone before 3 seconds: not counted');
  b.showGuard('ran');
  b.wait(10000);
  b.no();
  assert.equal(b.open(BANK), 'money', 'replaced before 3 seconds: not counted');
  b.wait(3000);
  b.open('https://news.example/');
  assert.equal(b.open(BANK), '', 'it stood 3 seconds');
  assert.equal(b.open(PAYPAL), 'money');
  b.no();
  assert.equal(b.open(PAYPAL), '', 'answered at once: counted');
});

test('the shield\'s window: what comes next is never lost in a window that is still closing', (t) => {
  const b = bank(t);
  const page = (url) => b.onPage({ url, private: false, search: false });
  b.pause.sign('call');
  page(BANK);
  page(PAYPAL);          // the first question closes with its page, and Windows has not finished yet
  assert.equal(b.up(), 'money', 'the next bank gets its question');
  b.closed();
  assert.equal(b.up(), 'money', 'and the old window ending does not end it');
  page(WELLS);
  assert.equal(b.up(), 'money');
  b.closed();
  b.no();
  assert.equal(b.up(), '', 'its own buttons still close it');
  b.remote.update(['anydesk']);
  page(BANK);
  page(WELLS);
  b.closed();
  assert.equal(b.up(), 'bank', 'nor the remote-control warning');
});

test('at a bank: the question and its answer keep their place; the pay pause and "did you type anything" wait, uncounted', async (t) => {
  const b = bank(t);
  b.pause.sign('call');
  for (const yes of [false, true]) {
    const url = yes ? PAYPAL : BANK;
    assert.equal(b.open(url), 'money');
    if (yes) await b.guardAction('pause-yes', '');
    b.askPause({ page: { url, private: false }, kind: 'gift' });
    b.showTyped({ happened: 'password' }, Date.now());
    await b.settle();
    assert.equal(b.up(), 'money', yes ? 'after Yes' : 'a site that is a bank and sells gift cards');
    if (yes) { b.open('https://shop.example/'); assert.equal(b.up(), 'money', 'another page: what to do stays'); }
    b.no();
    if (yes) {
      assert.equal(b.up(), '', 'not on another page');
      b.askPause({ page: { url, private: false }, kind: 'gift' });
    }
    assert.equal(b.up(), 'pause', 'not counted as shown');
    b.no();
    assert.equal(b.up(), '', 'and shown once');
  }
  b.open(WELLS);
  await b.guardAction('pause-yes', '');
  b.showGuard('ran-ask');
  assert.equal(b.up(), 'ran-ask', 'a program held by the run guard must be asked about');
});

test('the pay pause that gave way comes once the card is answered or closed, only while its page is in front', async (t) => {
  const b = bank(t);
  b.pause.sign('call');
  const gaveWay = (url, kind = 'crypto') => { assert.equal(b.open(url), 'money'); b.askPause({ page: { url, private: false }, kind }); assert.equal(b.up(), 'money'); };
  gaveWay(BANK);
  b.onWindow(null);
  b.no();
  assert.equal(b.up(), '', 'the browser was left');
  b.onWindow({ x: 0, y: 0, w: 800, h: 600 });
  b.no();
  assert.equal(b.up(), '', 'and it is not kept for later: the page is reported again when the browser comes back');
  gaveWay(PAYPAL);
  await b.guardAction('pause-yes', '');
  b.onPage(null);
  b.no();
  assert.equal(b.up(), '', 'a tab without a page');
  gaveWay(WELLS);
  await b.guardAction('pause-yes', '');
  b.no();
  assert.equal(b.up(), 'pause', '"Got it" on the page that sends crypto');
  b.no();
  b.wait(paypause.HOUR);
  b.pause.sign('call');
  gaveWay(BANK);
  b.altF4();
  assert.equal(b.up(), 'pause', 'closed without an answer');
  b.no();
  gaveWay(PAYPAL);
  b.quit();
  b.altF4();
  assert.equal(b.up(), '', 'no new window while Sentinel is quitting');
});

test('Quick Assist: a question that waited behind a full-screen program is dropped once the call is an hour old', async (t) => {
  const b = bank(t);
  const ask = async () => { b.askAboutRemote({ tool: { id: 'quickassist', name: 'Quick Assist' }, reason: 'call' }, Date.now()); await b.settle(); };
  b.remote.update(['quickassist']);
  b.pause.sign('call');
  b.wait(59 * 60 * 1000);
  b.state.full = true;
  await ask();
  assert.equal(b.up(), '', 'it waits');
  b.state.full = false;
  for (let i = 0; i < 3; i++) { b.wait(20000); await b.settle(); }
  assert.equal(b.up(), 'remote', 'shown within the hour');
  b.no();
  b.state.full = true;
  await ask();
  b.wait(60 * 1000);
  b.state.full = false;
  for (let i = 0; i < 3; i++) { b.wait(20000); await b.settle(); }
  assert.equal(b.up(), '');
});

test('at a bank: the words, the one screen after Yes, and No', () => {
  const page = read('desktop/src/pages/guard-page.js').replace(/\r\n/g, '\n');
  const words = page.slice(page.indexOf('function bankCall()'), page.indexOf('// Ransomware guard (ransomguard.js)'));
  for (const s of ['Did someone on the phone tell you to move money?', 'Your bank never asks you to move money to keep it safe.', 'It never asks you to lie to its staff.', 'Hang up the phone now.', 'call your bank on the number on your card']) assert.ok(words.includes(s), s);
  assert.match(words, /\{ label: 'No', cancel: true, run: \(\) => act\('dismiss'\) \}/);
  assert.ok(!/[\u2013\u2014]|\p{Extended_Pictographic}/u.test(words), 'no dashes, no emoji');
  assert.ok(!/\bonce\b/.test(words), 'another bank asks again');
  const main = read('desktop/src/main.js').replace(/\r\n/g, '\n');
  assert.match(main, /if \(action === 'pause-yes'\) \{[\s\S]{0,500}guardMode = 'hangup';/);
  assert.ok(!/appLog/.test(main.slice(main.indexOf("if (action === 'pause-yes')"), main.indexOf("if (action === 'dismiss')"))), 'the answer is not logged');
});

/* ------------------------------------------------------ before you pay, in the Windows app */

/** watch.js with a reader that is never started, its answers going through main.js's own onPage, onWindow, onPay and onPayPage. */
async function app(t) {
  const cp = require('child_process');
  const { EventEmitter } = require('events');
  t.mock.method(fs, 'writeFileSync', () => {});
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  t.mock.method(globalThis, 'setInterval', () => ({ unref() {} }));
  t.mock.method(globalThis, 'clearInterval', () => {});
  const reader = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { write() {} }), kill() {} });
  t.mock.method(cp, 'spawn', () => reader);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  delete require.cache[require.resolve('../desktop/src/watch')];
  const watch = require('../desktop/src/watch');
  Object.defineProperty(process, 'platform', platform);

  const main = read('desktop/src/main.js').replace(/\r\n/g, '\n');
  const fn = (name) => { const at = main.indexOf(`function ${name}(`); return main.slice(at, main.indexOf('\n}', at) + 2); };
  const handler = (name) => { const at = main.indexOf(`\n    ${name}: (`) + 1; const line = main.slice(at, main.indexOf('\n', at)); return line.endsWith('{') ? main.slice(at, main.indexOf('\n    },', at) + 7) : line; };
  const seen = { card: null, cards: 0, pauses: [], log: [] };
  const inert = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : inert), apply: () => inert });
  const pause = paypause.create();
  const known = {
    URL, Boolean, Date, PAUSE_SIGNS: {}, pause, payNotes: paypause.notes && paypause.notes(), guardWin: null, guardMode: null, pageInFront: null,
    overlay: new Proxy({ setPay: (x) => { seen.card = x; if (x) seen.cards++; } }, { get: (o, k) => o[k] || inert }),
    remoteGuardOn: () => false, showGuard: (mode) => seen.pauses.push(mode), appLog: (l) => seen.log.push(l)
  };
  const env = new Proxy(known, { has: () => true, get: (o, k) => (k === Symbol.unscopables ? undefined : k in o ? o[k] : inert) });
  const wired = new Function('env', `with (env) { ${fn('escapeKey')}\n${fn('siteOf')}\n${main.match(/^function guardAsking.*$/m)[0]}\n${fn('askPause')}\nreturn { ${['onPage', 'onWindow', 'onPay', 'onPayPage'].map(handler).join('\n')} }; }`)(env);
  watch.init({
    ...wired, origin: 'http://127.0.0.1:1', enabled: () => true, getToken: () => 'x', mode: () => 'fast', onLog: (l) => seen.log.push(l),
    api: async (route, body) => (route.endsWith('/visit') ? {
      verdict: { overall: { badge: null, label: 'No issues found' }, threats: {}, reasons: [] }, mode: 'fast',
      ...(body.checkout ? { pay: { text: 'words', young: true } } : {}), ...(body.paykind ? { paypage: body.paykind } : {})
    } : { plan: { features: { liveFast: true } }, usage: {} })
  });
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const say = (m) => reader.stdout.emit('data', Buffer.from(`${JSON.stringify(m)}\n`));
  await settle();
  say({ ready: true });
  t.after(() => watch.stop(null, true));
  return {
    seen, pause, wait: (ms) => t.mock.timers.tick(ms), leave: () => { say({ win: null }); seen.card = null; },
    /** Opens a checkout page; was the card shown on it? */
    open: async (url, more = {}) => { say({ browser: 'firefox', url, private: false, search: false, pay: true, ...more }); t.mock.timers.tick(400); await settle(); return Boolean(seen.card); }
  };
}

test('before you pay in the app: once per shop an hour, counted after 3 seconds, private windows apart, the shop never in the log', async (t) => {
  const { seen, open, wait, leave } = await app(t);
  const shop = 'https://shop.example/checkout/';
  assert.equal(await open(`${shop}address`), true);
  wait(2900);
  assert.equal(await open(`${shop}delivery`), true, 'gone before 3 seconds: not counted');
  wait(1000); leave(); wait(5000);
  assert.equal(await open(`${shop}delivery`), true, 'the browser was left before 3 seconds: not counted');
  wait(3000);
  assert.equal(seen.card, 'words', 'it stays while the page does');
  assert.equal(await open(`${shop}payment`), false);
  assert.equal(await open(`${shop}payment?again`), false);
  assert.equal(await open('https://other.example/checkout'), true, 'another shop');
  assert.equal(await open(`${shop}private`, { private: true }), true, 'a private window does not know what an ordinary one was told');
  wait(3000);
  assert.equal(await open(`${shop}private2`, { private: true }), false);
  wait(paypause.HOUR);
  assert.equal(await open(`${shop}address`), true, 'an hour later');
  assert.equal(seen.log.filter((l) => /^before you pay: shown/.test(l)).length, seen.cards, 'the log counts the cards that were shown');
  assert.ok(!seen.log.some((l) => /shop\.example|other\.example/.test(l)), 'never where');
});

test('the scam pause is never held back by the card: gift cards and crypto at a shop that had it', async (t) => {
  for (const kind of ['gift', 'crypto']) {
    await t.test(kind, async (t2) => {
      const { seen, pause, open, wait } = await app(t2);
      assert.equal(await open('https://shop.example/checkout'), true);
      wait(3000);
      assert.deepEqual(seen.pauses, []);
      pause.sign('call');
      assert.equal(await open('https://shop.example/checkout/pay', { paykind: kind }), false, 'the calm card was said');
      assert.deepEqual(seen.pauses, ['pause'], 'the stronger one comes');
    });
  }
});
