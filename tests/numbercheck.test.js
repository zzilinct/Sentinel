'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { judge, homeOf, CODES } = require('../web/assets/js/numbercheck.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
// Samples are put together here from harmless pieces: invented numbers, none of them a real caller's.
const num = (...parts) => parts.join(' ');
const facts = (r) => Object.fromEntries(r.facts);

test('number check: a public page on this device, no account, nothing sent, and in the static site and the app', () => {
  const page = read('web/number.html');
  assert.match(page, /<script src="\/assets\/js\/numbercheck\.js"><\/script>/);
  assert.match(page, /No account needed/);
  assert.doesNotMatch(page, /app\.js|gsap|lenis/);
  const code = read('web/assets/js/numbercheck.js');
  assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|new Image|\.src\s*=/, 'the number never leaves the page');
  assert.match(read('scripts/build-static.js'), /'\/number': 'number\.html'/);
  assert.match(read('web/app.html'), /numbercheck\.js/);
  assert.match(read('web/partials/footer.html'), /href="\/number"/);
});

test('number check: no input of any kind says safe, and every answer has a reason and a next step', () => {
  const inputs = ['', 'x', 'ROYALMAIL', 'a@b.co', '12345', '123', num('+44', '7911', '123456'), num('+1', '415', '234', '5678'), num('+61', '412', '345', '678'),
    num('+1', '876', '234', '5678'), '07911 123456', '+999 123456789', num('+44', '9061', '234567'), '+4407911123456'];
  for (const raw of inputs) for (const how of [undefined, 'call', 'text', 'missed']) for (const home of [undefined, '44', '1', '61']) {
    const r = judge(raw, { how, home });
    assert.ok(['hangup', 'callback', 'hold'].includes(r.verdict), raw);
    assert.ok(r.big && r.reason && r.next, raw);
    assert.ok(!/\b(is safe|safe to|trusted|genuine|legit|real caller is|no scam)\b/i.test(r.big + r.reason + r.next), `${raw}: ${r.big} ${r.reason}`);
    assert.ok(!/—/.test(r.big + r.reason + r.next));
  }
});

test('number check: an ordinary mobile is "cannot tell", never a clean bill, and says what cannot be known', () => {
  const r = judge(num('+44', '7911', '123456'));
  assert.equal(r.verdict, 'hold');
  assert.equal(r.big, 'Cannot tell from the number.');
  assert.match(r.reason, /does not make the caller safe/);
  assert.equal(facts(r).Country, 'the United Kingdom (+44)');
  assert.equal(facts(r)['Kind of line'], 'A mobile number');
  assert.match(facts(r)['Who has it'], /Cannot be known/);
});

test('number check: countries are read from the calling code, and +1 is split into its countries', () => {
  assert.equal(facts(judge(num('+61', '412', '345', '678'))).Country, 'Australia (+61)');
  assert.equal(facts(judge(num('+234', '803', '123', '4567'))).Country, 'Nigeria (+234)');
  assert.equal(facts(judge(num('+1', '416', '234', '5678'))).Country, 'Canada (+1)');
  assert.equal(facts(judge(num('+1', '415', '234', '5678'))).Country, 'the United States (+1)');
  assert.equal(facts(judge(num('+1', '876', '234', '5678'))).Country, 'Jamaica (+1 876)');
  assert.equal(facts(judge('0044 7911 123456')).Country, 'the United Kingdom (+44)', '00 is a +');
  assert.equal(facts(judge('+44 (0) 7911 123456'))['Kind of line'], 'A mobile number', 'the trunk 0 typed after the code');
  assert.ok(Object.keys(CODES).length > 150);
});

test('number check: premium-rate numbers say do not call back, in each country\'s own plan', () => {
  for (const raw of [num('+44', '9061', '234567'), num('+1', '900', '234', '5678'), num('+61', '1902', '345', '678'), num('+979', '123', '456', '780')]) {
    const r = judge(raw);
    assert.equal(r.verdict, 'hangup', raw);
    assert.equal(r.big, 'Do not call it back.');
    assert.match(r.reason, /premium-rate/);
  }
});

test('number check: a number that looks American but is in the Caribbean costs international rates, and a single ring makes it worse', () => {
  const call = judge(num('+1', '876', '234', '5678'), { how: 'call' });
  assert.equal(call.verdict, 'callback');
  assert.match(call.reason, /looks like an American number but it is in Jamaica/);
  const ring = judge(num('+1', '876', '234', '5678'), { how: 'missed' });
  assert.equal(ring.verdict, 'hangup');
  assert.match(ring.reason, /"one ring" scams/);
  assert.match(ring.next, /Do not call it back/);
});

test('number check: a single ring from any ordinary number is care and not calling back, never nothing', () => {
  const r = judge(num('+44', '7911', '123456'), { how: 'missed' });
  assert.equal(r.verdict, 'callback');
  assert.match(r.next, /Do not call it back/);
  assert.equal(judge(num('+44', '7911', '123456'), { how: 'call' }).verdict, 'hold');
});

test('number check: a number no real line can have is called made up, and its reason names the rule', () => {
  const made = (raw) => judge(raw);
  assert.match(made(num('+1', '000', '234', '5678')).reason, /no area code in North America starts with 0 or 1/);
  assert.match(made(num('+1', '415', '555', '0132')).reason, /kept for films and TV/);
  assert.match(made(num('+44', '7700', '900123')).reason, /kept for TV drama/);
  assert.match(made(num('+44', '7911', '111111', '1')).reason, /every digit is the same|length/);
  assert.equal(made(num('+1', '000', '234', '5678')).verdict, 'hangup');
});

test('number check: the browser language only reads a number typed without a +, and never makes an alarm of where a call is from', () => {
  for (const home of [undefined, '1', '44', '61']) assert.equal(judge(num('+44', '7911', '123456'), { home }).verdict, 'hold', String(home));
  assert.equal(homeOf('en-GB'), '44');
  assert.equal(homeOf('en-US'), '1');
  assert.equal(homeOf('de'), undefined);
});

test('number check: a number with no country code is asked for the code, unless the language says which country', () => {
  assert.equal(judge('07911 123456').big, 'Add the country code.');
  assert.equal(facts(judge('07911 123456', { home: '44' })).Country, 'the United Kingdom (+44)');
  assert.equal(judge('+500 123456').big, 'A country code Sentinel does not know.');
});

test('number check: names, short codes and emails are told apart from numbers', () => {
  assert.equal(judge('ROYALMAIL').big, 'A name, not a number.');
  assert.equal(judge('12345').big, 'A short code.');
  assert.equal(judge('a@b.co').big, 'That is an email address.');
  assert.equal(judge('').big, 'Paste the number.');
  assert.equal(judge('12').big, 'That is too short.');
});

test('number check: the advice depends on how it reached the person, and names the right place to report', () => {
  const n = num('+1', '415', '234', '5678');
  assert.match(judge(n, { how: 'text' }).next, /Do not tap a link or reply/);
  assert.match(judge(n, { how: 'text' }).report, /ReportFraud\.ftc\.gov/);
  assert.match(judge(num('+44', '7911', '123456'), { how: 'text' }).report, /7726/);
  assert.match(judge(num('+61', '412', '345', '678'), { how: 'call' }).report, /scamwatch\.gov\.au/);
  assert.match(judge(n, { how: 'call' }).next, /let it ring out/i);
});

test('number check: the Check page hands a number over, takes it back, and the privacy pages say it is read on the device', () => {
  const check = read('web/assets/js/app/check.js');
  assert.match(check, /sessionStorage\.setItem\('sentinel:number'/);
  assert.match(check, /location\.assign\('\/number'\)/);
  assert.doesNotMatch(check, /Sentinel cannot look a number up/);
  assert.match(read('web/assets/js/numbercheck.js'), /sessionStorage\.removeItem\(KEY\)/);
  assert.match(read('web/privacy.html'), /Check a phone number/);
  assert.match(read('docs/privacy-map.md'), /Check a phone number/);
});
