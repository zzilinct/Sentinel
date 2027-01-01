'use strict';
// A brand's name that may be no brand at all (checklist.js, otherReading): made where two ordinary words meet, or an
// everyday word, place or surname. Alone it is a note, "Nothing conclusive", never an all-clear; beside any second sign
// it is the warning it always was. The names are made up in honest and in scam shapes, not taken from a list of sites.
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scanAddress, _test } = require('../server/lib/scan/offline');
const { runChecklist } = require('../server/lib/scan/checklist');
const { analyze, brandInfo, hostWords } = require('../server/lib/scan/url');
const plain = require('../server/lib/scan/plain');

const url = (a) => `https://${a}${a.includes('/') ? '' : '/'}`;
const u22 = (a) => _test.checksOf(url(a)).find((c) => c.id === 'U22');
const note = (a) => {
  const v = scanAddress(url(a));
  assert.equal(v.overall.label, 'Nothing conclusive', `${a}: ${v.overall.label}`);
  assert.equal(v.overall.badge, null, a);
  assert.equal(u22(a).status, 'warn', a);
  assert.ok(v.reasons.length, `${a} says why`);
};
const alarm = (a) => assert.ok(scanAddress(url(a)).overall.badge, `${a} is flagged`);

test('a brand made only where ordinary words meet is a note', () => {
  for (const a of ['phonedrive.com', 'phone-drive.com', 'cyclonedrive.net', 'rebuildingtalk.org', 'soundingtalk.com']) note(a);
});

test('a brand read first, or beside its own hyphen or word, is not a meeting of words', () => {
  for (const a of ['myonedrive.net', 'atonedrive.com', 'facebooksmarket.com', 'onedriveway.com', 'phone-onedrive.com', 'my-one-drive.com', 'splaystation.com', 'defacebook.net', 'unblockchainweb.com', 'embattlenet.org', 'chinstagrams.com', 'gemastercard.net']) {
    assert.equal(u22(a).status, 'fail', a);
    alarm(a);
  }
});

test('an everyday word, place or surname that is also a brand is a note', () => {
  for (const a of ['chase.photography', 'wise.kitchen', 'museosantander.es', 'visitasantander.es', 'universidadsantander.edu.co']) note(a);
});

test('any second sign keeps the warning', () => {
  for (const a of [
    'santanderacceslogin.com', 'santandertransferencia.com', 'applebilling.net', 'thestripepayments.com', 'santanderpagosverificar.com', 'santanderpagos.com', 'santanderclientes.es', 'santandersegura.net', 'wise.cash', 'steam.support',   // sign-in and payment words, in the name or its ending
    'chase.top', 'phonedrive.top', 'phonedrive-login.com',                // a cheap ending; bait on a join
    'app1e.org', 'stearn.org', 'zoorn.org', 'steam0.com',               // look-alike letters and digits
    'wise-kitchen.com', 'santanderxq.com', 'wwwsteam.com',                  // hyphens and stray letters, how copies are made
    'applenetflix.org', 'santanderpaypal.com',                          // a second brand
    'chase.photography/login', 'login.chase.photography', 'chase.photography/verify?card=1', 'phonedrive.com/setup.exe',
    'steamauthenticators.org', 'authenticatorapple.net'
  ]) alarm(a);
});

test('names that today mean the company are not everyday words, and no such name is an approval', () => {
  for (const a of ['amazon.kitchen', 'telegramovi.com', 'discord.photography', 'nike.kitchen', 'paypal.kitchen', 'laposte.kitchen', 'exodus.kitchen']) alarm(a);
});

test('what research finds counts as the second sign; a clean page does not', () => {
  const p = analyze('https://chase.photography/');
  const ctx = (days) => ({ p, brand: brandInfo(p), words: hostWords(p.host), hint: null, finalKnowledge: null,
    knowledge: { matches: [], known: false, trusted: false, userContent: false, wellKnown: false, reports: 0, reportCounts: { scam: 0, malware: 0 }, sources: [], feeds: null },
    compare: { skeletonMatches: [], tokenMatches: [], nearest: null, compared: 0, closest: [] }, contentCompare: { kits: [], similarPages: [], fingerprint: null },
    research: { registration: { available: true, registered: true, createdAt: Date.now() - days * 86400000 }, dns: { unavailable: true }, http: { ok: false, chain: [] } } });
  const status = (days) => runChecklist(ctx(days)).find((c) => c.id === 'U22');
  assert.equal(status(4000).status, 'warn');
  assert.equal(status(20).status, 'fail', 'registered three weeks ago');
  assert.ok(!('alone' in status(4000)) && !('alone' in status(20)));
});

test('the plain sentence claims no borrowing', () => {
  for (const [a, says] of [['phonedrive.com', /reads as other, ordinary words/], ['chase.photography', /may just be a different name/]]) {
    assert.match(plain.plainFor({ id: 'U22', detail: u22(a).detail }), says);
  }
});

test('a note is never shown as "nothing found": the companion and the overlay say what stood out', () => {
  const Say = require('../extension/src/lib/say.js');
  const v = scanAddress('https://chase.photography/');
  const said = Say.page(v);
  assert.equal(said.title, 'Nothing conclusive');
  assert.ok(said.reason);
  assert.equal(Say.page({ overall: { level: 'safe', badge: null }, reasons: [] }).title, 'No warning signs');
  assert.equal(Say.page({ overall: { level: 'caution', badge: null }, reasons: [{ text: 'Kit-style file name x', plain: 'In plain words.' }] }).reason, 'In plain words.');
  const read = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8');
  assert.match(read('extension/src/content/hover.js'), /level === 'caution'[^\n]*head: verdict\.overall\.label, reason:/);
  assert.match(read('extension/src/content/serp.js'), /level === 'caution' \? 'nothing conclusive' : 'no warning signs found'/);
  assert.match(read('desktop/src/pages/overlay-page.js'), /: hit\.reason \? hit\.label : 'Nothing found'/);
});

test('a payment or bank name glued to a word for moving money or signing in is Suspicious, and no more than that', () => {
  for (const a of ['stripepayouts.com', 'chasepaymentdesk.com', 'wisetransfers.com', 'paypalpayments.com', 'payoutpaypal.com', 'zellepaymentdesk.com', 'cashappcashout.com',
    'capitalonehotline.com', 'hsbcsignon.com', 'mystripepayouts.com', 'getwisepaymentdesk.com', 'revolutwithdrawal.com', 'chasecenterpayments.com']) {
    assert.equal(scanAddress(url(a)).overall.badge, 'yellow', a);
  }
});

test('the same words with no payment brand in them, or beside a guide, a fan or a lender, stay unflagged', () => {
  for (const a of [
    'purchasepayments.com', 'chaserpayments.com', 'pinstripepayouts.com', 'pinstripepayments.com', 'interactpayments.com', 'interactivepayments.com', 'stripedpayments.com', // part of a longer word
    'purchase.com', 'pinstripe.com', 'stripes.com', 'clockwisetransfer.com', 'likewisepayments.com', 'steeplechasetransfers.com',
    'paymentwise.com', 'moneywise.com', 'paymentchase.com', 'ewisepayments.com',                       // the everyday word behind
    'wiseloan.com', 'wisemoney.com', 'stripedeveloper.com', 'learnstripe.com', 'chasecenter.com', 'wellsfargosettlement.com',
    'stripe.com', 'chase.com', 'zellepay.com', 'transferwise.com', 'squareup.com', 'cash.app'           // the brands' own
  ]) assert.equal(scanAddress(url(a)).overall.badge, null, a);
  alarm('interactivecoinbase.com');                                                                   // a second brand in it
});

test('the first letters of a longer word or of a well-known name are not a misspelled company; the misspelling itself still is', () => {
  const { analyze, brandInfo } = require('../server/lib/scan/url');
  const near = (host) => (brandInfo(analyze(`https://${host}/`)).lookalike || {}).token || null;
  for (const host of ['via.intercom-mail-500.com', 'intercom-mail-200.com', 'interface-500.com', 'corrosion-control24.com', 'evolution-gym24.com', 'telegraaf-mail-500.nl', 'openstack-mail-500.com', 'finance-mail-500.com']) assert.equal(near(host), null, host);
  for (const [host, token] of [['interrac-deposit500.com', 'interac'], ['interacc-mail-500.com', 'interac'], ['intrac-mail-500.com', 'interac'], ['wallmart-mail-500.com', 'walmart'], ['coinbse-mail-500.com', 'coinbase'], ['telegran-mail-500.com', 'telegram'], ['revollut-mail-500.com', 'revolut'], ['netfliix-mail-500.com', 'netflix'], ['binanse-mail-500.com', 'binance']]) assert.equal(near(host), token, host);
});
