'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { judgeText, withLinks, senderKind } = require('../server/lib/scan/texts');

// Texts people really get from businesses, friends and family: none of them may be flagged.
const ORDINARY = [
  ['72166', 'Your Chase verification code is 123456. Do not share it with anyone.'],
  ['Amazon', 'Amazon: your package was delivered. Track at https://www.amazon.com/progress'],
  ['Mom', 'can you pick me up at 5'],
  ['227898', 'Chase Fraud Alert: Did you attempt a $52.10 purchase at Target? Reply YES or NO. STOP to end'],
  ['+1 555 201 3344', 'Reminder: your appointment with Dr Smith is tomorrow at 3pm. Reply C to confirm'],
  ['Dave', 'hey are we still on for dinner? call me at 555-201-3344'],
  ['Sarah', 'Is this Mike?'],
  ['+1 917 555 0101', 'Hi, this is Sarah from Dr Lee\'s office, can you call us back about Tuesday?'],
  ['DoorDash', 'Your DoorDash order is on the way'],
  ['+44 7700 900123', 'Your table for 4 at 7pm is confirmed. Reply CANCEL to cancel'],
  ['72166', 'Reply Y to activate text alerts. Msg & data rates may apply. Reply STOP to cancel'],
  ['39769', 'E-ZPass: Your toll balance of $12.50 is due. Pay at https://www.e-zpassny.com or in the E-ZPass app']
];

// Scam texts, and the level each must get.
const SCAMS = [
  ['usps fee', '+1 (415) 555-0199', 'USPS: Your package is on hold due to an unpaid redelivery fee of $1.99. Pay at https://usps-redeliver.top/pay', 'danger'],
  ['toll', '+1 (415) 555-0199', 'Final notice: you have an unpaid toll balance of $6.99. Pay now at https://ezpass-toll-pay.com to avoid fees', 'danger'],
  ['new number, money', '+44 7700 900123', 'Hi Mum, this is my new number, my phone broke. Can you send me money for a bill today?', 'danger'],
  ['new number', '+44 7700 900123', 'Hi mum its me, lost my phone, this is my new number', 'warn'],
  ['wrong number', '+1 917 555 0101', 'Hello, is this Jessica?', 'warn'],
  ['callback', '+1 917 555 0101', 'Your Norton subscription renewed for $399.99. If you did not authorize this charge call 1-888-555-0123 to cancel', 'danger'],
  ['task job', '+1 917 555 0101', 'Earn $300-$800 daily rating products from home. Message me on WhatsApp', 'danger'],
  ['locked account', '+1 917 555 0101', 'Your Apple ID has been locked due to suspicious activity. Verify at http://apple-id-verify.co', 'warn'],
  ['reply Y', '+1 917 555 0101', 'Please reply Y, then exit the message and reopen it to activate the link', 'danger'],
  ['currency sign', '+44 7700 900123', 'Hi mum, new phone, can you send £200 today', 'danger'],
  ['parcel address', '+1 917 555 0101', 'Your package could not be delivered due to an incomplete address. Please update your address at https://pkg-track-help.com', 'danger']
];

test('ordinary texts are left alone', () => {
  for (const [from, text] of ORDINARY) assert.equal(judgeText({ from, text }).flag, null, `${from}: ${text}`);
});

test('scam texts are flagged at their level, with plain words and no em dashes', () => {
  for (const [name, from, text, level] of SCAMS) {
    const { flag } = judgeText({ from, text });
    assert.ok(flag, name);
    assert.equal(flag.level, level, name);
    for (const s of [flag.title, flag.detail, flag.advice]) assert.doesNotMatch(s, /—/, name);
  }
});

test('links in a text are returned for checking, bare addresses included', () => {
  assert.deepEqual(judgeText({ from: '+1 415 555 0199', text: 'Pay your toll at ezpass-pay.top/x today' }).links, ['https://ezpass-pay.top/x']);
  assert.deepEqual(judgeText({ from: 'Mom', text: 'dinner at 6' }).links, []);
});

test('who a text is from', () => {
  assert.equal(senderKind('72166'), 'shortcode');
  assert.equal(senderKind('+1 (415) 555-0199'), 'number');
  assert.equal(senderKind('Mom'), 'contact');
  assert.equal(senderKind('alerts@example.com'), 'email');
});

test('a dangerous link makes a quiet text dangerous; a clear link changes nothing', () => {
  const r = judgeText({ from: '+1 415 555 0199', text: 'Your order is ready, details at https://shop-orders.top/a' });
  assert.equal(r.flag, null);
  assert.equal(withLinks(r, { 'https://shop-orders.top/a': { host: 'shop-orders.top', overall: { badge: null } } }), null);
  const red = withLinks(r, { 'https://shop-orders.top/a': { host: 'shop-orders.top', overall: { badge: 'red', label: 'Confirmed scam' }, reasons: [{ text: 'Listed as phishing' }] } });
  assert.equal(red.level, 'danger');
  assert.match(red.detail, /shop-orders\.top: Listed as phishing/);
  const orange = withLinks(r, { x: { host: 'h', overall: { badge: 'orange', label: 'Likely scam' } } });
  assert.equal(orange.level, 'warn');
});

test('a warning from the wording is lowered one step when every link is a site Sentinel trusts', () => {
  const r = judgeText({ from: '+1 917 555 0101', text: 'Your Apple ID has been locked due to suspicious activity. Verify at https://www.apple.com/account' });
  assert.equal(r.flag.level, 'warn');
  const trusted = { 'https://www.apple.com/account': { host: 'www.apple.com', overall: { badge: null }, knowledge: { trusted: true } } };
  assert.equal(withLinks(r, trusted), null);
  // Only known-real sites: an address with nothing against it yet does not count as safe.
  assert.equal(withLinks(r, { 'https://www.apple.com/account': { host: 'x', overall: { badge: null }, knowledge: { trusted: false } } }).level, 'warn');
  // Family on a new number asking for money is about the words, not a link.
  const fam = judgeText({ from: '+44 7700 900123', text: 'Hi Mum, this is my new number. Can you send money for a bill? https://www.apple.com/x' });
  assert.equal(withLinks(fam, { 'https://www.apple.com/x': { overall: { badge: null }, knowledge: { trusted: true } } }).level, 'danger');
});

test('a long conversation is read by its start and its newest part: a link at its end is checked (QA 1.18)', () => {
  const chat = `${'Hi, how was your day? Mine was fine, the weather is lovely here. '.repeat(200)}USPS: Your package is on hold. Pay the fee at https://usps-redeliver.top/pay`;
  const r = judgeText({ from: '', text: chat });
  assert.ok(r.links.some((u) => /usps-redeliver\.top/.test(u)), 'the newest link is checked');
  // Ordinary chat of the same length is still nothing.
  assert.equal(judgeText({ from: 'Mom', text: 'can you pick me up at 5 '.repeat(400) }).flag, null);
});

// 1.22.5: the sender's number is read by the /number page's rules (numbercheck.js), on the device.
test('a text from a premium-rate number warns by itself, and names the number as the reason', () => {
  const r = judgeText({ from: '+44 9061 234567', text: 'Your table for 4 at 7pm is confirmed. Reply CANCEL to cancel' });
  assert.equal(r.flag && r.flag.level, 'warn');
  assert.match(r.flag.detail, /The number it came from: A premium-rate number/);
  assert.equal(judgeText({ from: '+44 7911 123456', text: 'Your table for 4 at 7pm is confirmed. Reply CANCEL to cancel' }).flag, null, 'the same words from a mobile are fine');
});

test('a made-up or odd sender number adds weight to the words but never decides alone', () => {
  // A drama-range sender with ordinary words: nothing (test texts and fixtures use such numbers).
  assert.equal(judgeText({ from: '+44 7700 900123', text: 'We will deliver it tomorrow between 9 and 12.' }).flag, null);
  // A sender the plan says no line has, with a weak sign the words alone would not warn on.
  const words = 'Your account has unusual activity, reply to this message';
  const plain = judgeText({ from: '+44 7911 123456', text: words });
  const made = judgeText({ from: '+44 20 7946 0123', text: words });
  assert.equal(plain.flag, null, 'the words alone stay quiet');
  assert.equal(made.flag && made.flag.level, 'warn', 'from a number no line has, the same words warn');
});

test('a sender with no + is read with the person\'s own country, and the desktop passes it in', () => {
  const words = 'Your table for 4 at 7pm is confirmed. Reply CANCEL to cancel';
  assert.equal(judgeText({ from: '09061 234567', text: words }).flag, null, 'with no country the digits could be anywhere');
  assert.equal(judgeText({ from: '09061 234567', text: words, home: '44' }).flag.level, 'warn');
  const fs = require('fs');
  const path = require('path');
  const watch = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'chatwatch.js'), 'utf8');
  assert.match(watch, /texts\.judgeText\(\{ from: who, text, home: HOME \}\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'scripts', 'sync-shared.js'), 'utf8'), /'numbercheck\.js'\), path\.join\(SHARED, 'numbercheck\.js'\)/);
});

test('what a bank and a scam write in the same words: told what to do, never that it is a scam; the level stays', () => {
  const advice = 'Do not use the number or link in this message. Use the number on your card or bill, or the company\'s own app or official website. If you already paid or shared details, call your bank now.';
  for (const [text, level, detail] of [
    ['Citi: Your card has been locked. Please call us at 800-555-0177.', 'danger', 'Asks you to call a number about a charge, a refund or your account. Real companies and scammers both write this.'],
    ['Netflix: Your payment was declined. Update your payment details in your account.', 'warn', 'Asks you to confirm or update your details. Real companies and scammers both write this.']
  ]) {
    const { flag } = judgeText({ from: '', text });
    assert.deepEqual([flag.level, flag.title, flag.detail, flag.advice], [level, 'Check with the company first', detail, advice]);
    for (const s of [flag.title, flag.detail, flag.advice]) assert.doesNotMatch(s, /[-\u2013\u2014]/);
  }
  // Something only a scam says beside it, or a bad link, and it is called what it is.
  assert.equal(judgeText({ from: '', text: 'Your computer is infected. Call 800-555-0177.' }).flag.title, 'This text looks like a scam');
  const r = judgeText({ from: '', text: 'Citi: Your card has been locked. Call 800-555-0177 or visit https://citi-help.example/x' });
  for (const badge of ['red', 'orange']) {
    const f = withLinks(r, { x: { host: 'citi-help.example', overall: { badge, label: 'Phishing' } } });
    assert.equal(f.level, 'danger', badge);
    assert.match(f.title, /^This text links to a dangerous site$/);
  }
});

test('clear proof beside a number to call is what the person is told, with its own advice', () => {
  const mum = judgeText({ from: '', text: 'Hi Mum, this is my new number. I need money for a bill that was charged today, call me on 312-555-0142.' }).flag;
  assert.equal(mum.level, 'danger');
  assert.equal(mum.title, 'Someone may be pretending to be family');
  assert.match(mum.advice, /^Call them on the number you already have/);
  for (const [text, detail] of [
    ['USPS: your parcel is on hold, a redelivery fee is charged. Pay the fee or call 312-555-0142.', /delivery fee/],
    ['Your account is locked. Reply with your one-time verification code or call 312-555-0142.', /login code/],
    ['Your power will be cut off in 30 minutes for an unpaid bill, your account is suspended. Call 312-555-0142.', /cut off your power/]
  ]) {
    const { flag } = judgeText({ from: '', text });
    assert.equal(flag.level, 'danger', text);
    assert.match(flag.detail, detail);
    assert.doesNotMatch(flag.detail, /both write this/);
    assert.equal(flag.title, 'This text looks like a scam');
  }
});
