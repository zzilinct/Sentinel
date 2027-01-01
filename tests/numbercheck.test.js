'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { judge, answer, homeOf, CODES } = require('../web/assets/js/numbercheck.js');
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
  assert.match(check, /navigate\('\/app\/number'\)/);
  assert.doesNotMatch(check, /Sentinel cannot look a number up/);
  assert.match(read('web/assets/js/numbercheck.js'), /sessionStorage\.removeItem\(KEY\)/);
  assert.match(read('web/privacy.html'), /Check a phone number/);
  assert.match(read('docs/privacy-map.md'), /Check a phone number/);
});

// 1.22.5: the plans for more countries, each from the regulator's own document (named in numbercheck.js).
test('number check: the Isle of Man\'s 07624 is a mobile, not a pager (Ofcom plan, Part C5), and the rest of 076 stays a pager', () => {
  assert.equal(facts(judge(num('+44', '7624', '123456')))['Kind of line'], 'A mobile number from the Isle of Man');
  assert.equal(facts(judge(num('+44', '7623', '123456')))['Kind of line'], 'A pager number');
});

test('number check: every Ofcom drama range is called made up, not only 07700 900', () => {
  for (const raw of [num('+44', '1632', '960123'), num('+44', '113', '496', '0123'), num('+44', '161', '496', '0999'), num('+44', '191', '498', '0123'),
    num('+44', '20', '7946', '0123'), num('+44', '28', '9649', '6123'), num('+44', '29', '2018', '0123'), num('+44', '808', '157', '0123'),
    num('+44', '909', '879', '0123'), num('+44', '306', '999', '0123'), num('+44', '7700', '900123')]) {
    const r = judge(raw);
    assert.equal(r.verdict, 'hangup', raw);
    assert.match(r.reason, /kept for TV drama/, raw);
  }
  assert.equal(judge(num('+44', '113', '496', '1123')).verdict, 'hold', 'just outside a drama range is an ordinary number');
  assert.equal(judge(num('+44', '20', '7946', '1123')).verdict, 'hold');
});

test('number check: US territories under +1 are named and are not an international-rates warning (NANPA)', () => {
  for (const [area, place] of [['787', 'Puerto Rico'], ['939', 'Puerto Rico'], ['671', 'Guam'], ['670', 'the Northern Mariana Islands'], ['684', 'American Samoa'], ['340', 'the US Virgin Islands']]) {
    const r = judge(num('+1', area, '234', '5678'), { how: 'call' });
    assert.equal(facts(r).Country, `${place}, a US territory (+1 ${area})`);
    assert.equal(r.verdict, 'hold', area);
    assert.doesNotMatch(r.reason, /international/);
  }
});

test('number check: an extension at the end is not counted as part of the number', () => {
  for (const tail of ['ext 5', 'ext. 12', 'extension 340', 'x5', ' #3']) {
    const r = judge(`${num('+1', '202', '234', '5678')} ${tail}`);
    assert.equal(r.verdict, 'hold', tail);
    assert.doesNotMatch(r.reason, /length/, tail);
  }
});

test('number check: Arabic-Indic and Eastern Arabic-Indic digits are read as digits', () => {
  const arabic = (s) => s.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
  const eastern = (s) => s.replace(/\d/g, (d) => String.fromCharCode(0x06F0 + Number(d)));
  for (const f of [arabic, eastern]) {
    const r = judge(`+${f('447911123456')}`);
    assert.equal(facts(r).Country, 'the United Kingdom (+44)');
    assert.equal(facts(r)['Kind of line'], 'A mobile number');
    assert.equal(judge(`+${f('449061234567')}`).verdict, 'hangup');
  }
});

test('number check: New Zealand, Ireland, India and Nigeria have kinds of line and lengths from their plans', () => {
  const kind = (raw) => facts(judge(raw))['Kind of line'];
  assert.equal(kind(num('+64', '9', '345', '6789')), 'A landline');
  assert.equal(kind(num('+64', '21', '234', '5678')), 'A mobile number');
  assert.equal(judge(num('+64', '900', '12345')).verdict, 'hangup');
  assert.match(judge(num('+64', '9', '345', '678')).reason, /length/, 'a NZ landline is 8 digits');
  assert.equal(kind(num('+353', '85', '123', '4567')), 'A mobile number');
  assert.equal(kind(num('+353', '1', '234', '5678')), 'A landline');
  assert.equal(judge(num('+353', '1520', '123456')).verdict, 'hangup');
  assert.match(judge(num('+353', '85', '123', '456')).reason, /length/, 'an Irish mobile is 9 digits');
  assert.match(judge(num('+353', '76', '123', '4567')).reason, /switched off every 076/);
  assert.equal(kind(num('+91', '98765', '43210')), 'A mobile number');
  assert.equal(judge(num('+91', '98765', '43210')).verdict, 'hold');
  assert.match(judge(num('+91', '9876', '5432')).reason, /length/, 'India is 10 digits');
  assert.equal(kind(num('+234', '803', '123', '4567')), 'A mobile number');
  assert.equal(kind(num('+234', '201', '234', '5678')), 'A landline');
  assert.match(judge(num('+234', '803', '123', '456')).reason, /length/, 'Nigeria is 10 digits');
  assert.equal(judge(num('+234', '0803', '123', '4567')).verdict, 'hold', 'the trunk 0 typed after the code');
  assert.equal(facts(judge('098765 43210', { home: '91' })).Country, 'India (+91)', 'a number written the Indian way, with an Indian browser');
  assert.equal(facts(judge('98765 43210', { home: '91' })).Country, 'India (+91)', 'ten digits are not read as American with an Indian browser');
  assert.equal(homeOf('en-NZ'), '64');
  assert.equal(homeOf('en-IE'), '353');
  assert.equal(homeOf('hi-IN'), '91');
  assert.equal(homeOf('en-NG'), '234');
});

// 1.22.7: line types for New Zealand, India and the Philippines (sources named in numbercheck.js).
test('number check: New Zealand 02 is mobile, 0800 and 0508 freephone, 0900 premium, by the MBIE plan and the NAD register', () => {
  const kind = (raw) => facts(judge(raw))['Kind of line'];
  for (const p of ['20', '21', '22', '27', '28', '29']) assert.equal(kind(num('+64', p, '234', '5678')), 'A mobile number', p);
  assert.equal(kind(num('+64', '26', '123', '456')), 'A mobile or pager number (026)');
  assert.equal(kind(num('+64', '4', '234', '5678')), 'A landline');
  assert.equal(kind(num('+64', '48', '234', '567')), 'A landline', '048 and 049 are geographic too');
  assert.equal(kind(num('+64', '69', '234', '567')), 'A landline', '068 and 069 are geographic too');
  assert.equal(kind(num('+64', '800', '123', '456')), 'A freephone number (0800 or 0508)');
  assert.equal(kind(num('+64', '508', '123', '456')), 'A freephone number (0800 or 0508)');
  assert.equal(judge(num('+64', '800', '123', '456')).verdict, 'hold');
  const prem = judge(num('+64', '900', '123', '456'));
  assert.equal(prem.verdict, 'hangup');
  assert.match(prem.reason, /premium-rate/);
  assert.equal(judge(num('+64', '70', '123', '4567')).verdict, 'callback', 'a 9-digit 070 is not held to the 8-digit landline length');
  assert.doesNotMatch(judge(num('+64', '70', '123', '4567')).reason, /length/);
  assert.match(judge(num('+64', '21', '234', '56780', '1')).reason, /length/, 'a NZ mobile is at most 10 digits');
  assert.match(judge(num('+64', '800', '123', '45')).reason, /length/, '0800 is 9 digits after the 0');
  assert.equal(kind('021 234 5678'), undefined, 'no country code and no home: asked for the code');
  assert.equal(facts(judge('021 234 5678', { home: '64' }))['Kind of line'], 'A mobile number');
});

test('number check: India, 9 is a mobile, 6, 7 and 8 can be either, 2, 3 and 4 are landlines (TRAI, 2020)', () => {
  const kind = (raw) => facts(judge(raw))['Kind of line'];
  for (const p of ['90', '95', '98']) assert.equal(kind(num('+91', `${p}765`, '43210')), 'A mobile number', p);
  for (const p of ['6', '7', '8']) {
    assert.equal(kind(num('+91', `${p}0123`, '45678')), 'A mobile or a landline. India gives numbers starting 6, 7 and 8 to both', p);
    assert.equal(judge(num('+91', `${p}0123`, '45678')).verdict, 'hold', p);
  }
  assert.equal(kind(num('+91', '22', '2345', '6789')), 'A landline');
  assert.equal(kind(num('+91', '11', '2345', '6789')), undefined, 'level 1 is not named: no current official source');
  assert.match(judge(num('+91', '70123', '4567')).reason, /length/, 'a 9-digit Indian number');
  assert.match(judge(num('+91', '98765', '432100')).reason, /length/, 'an 11-digit Indian number');
  assert.equal(facts(judge('70123 45678', { home: '91' })).Country, 'India (+91)', 'a 7-series number with an Indian browser');
});

test('number check: the Philippines, 9 is a mobile (ITU), 8 to 10 digits, and the trunk 0 is read', () => {
  const kind = (raw) => facts(judge(raw))['Kind of line'];
  const r = judge(num('+63', '917', '123', '4567'));
  assert.equal(facts(r).Country, 'the Philippines (+63)');
  assert.equal(kind(num('+63', '917', '123', '4567')), 'A mobile number');
  assert.equal(r.verdict, 'hold');
  assert.equal(kind(num('+63', '0917', '123', '4567')), 'A mobile number', 'the trunk 0 typed after the code');
  assert.equal(facts(judge('0917 123 4567', { home: '63' })).Country, 'the Philippines (+63)');
  assert.equal(homeOf('fil-PH'), '63');
  assert.equal(kind(num('+63', '2', '8123', '4567')), undefined, 'landlines are not named: the NTC plan could not be read');
  assert.match(judge(num('+63', '917', '123', '45678')).reason, /length/, 'more than 10 digits');
  assert.match(judge(num('+63', '917', '1234')).reason, /length/, 'fewer than 8 digits');
});

test('number check: report lines for more countries, official bodies only, and where the person is comes first', () => {
  assert.match(judge(num('+64', '21', '234', '5678')).report, /7726.*Department of Internal Affairs/);
  assert.match(judge(num('+353', '85', '123', '4567')).report, /Garda/);
  assert.doesNotMatch(judge(num('+353', '85', '123', '4567')).report, /7726/, 'Ireland has no text-forwarding code');
  assert.match(judge(num('+91', '98765', '43210')).report, /sancharsaathi\.gov\.in.*1930/);
  assert.match(judge(num('+234', '803', '123', '4567')).report, /622/);
  assert.match(judge(num('+63', '917', '123', '4567')).report, /1326/);
  assert.match(judge(num('+1', '416', '234', '5678')).report, /Canadian Anti-Fraud Centre at antifraudcentre\.ca/);
  assert.match(judge(num('+234', '803', '123', '4567'), { home: '44' }).report, /7726/, 'a person in the UK reports to the UK');
});

test('number check: someone who already called back, talked or gave something gets the next steps, which leave the verdict on the number alone', () => {
  const n = num('+44', '9061', '234567');
  assert.equal(judge(n).after, '');
  assert.match(judge(n, { did: 'called' }).after, /phone bill/);
  assert.match(judge(n, { did: 'talked' }).after, /hang up/i);
  for (const did of ['called', 'talked']) {
    assert.equal(judge(n, { did }).verdict, judge(n).verdict);
    assert.ok(!/\u2014/.test(judge(n, { did }).after));
  }
  assert.match(read('web/assets/js/numbercheck.js'), /name="did"/);
});

test('number check: a code, card or password given away is answered as loudly as on the call check, whatever the number', () => {
  const call = require('../web/assets/js/callcheck.js').judge;
  const same = call({ did: ['card', 'secret'] });
  assert.equal(same.big, 'Call your bank now.');
  assert.match(same.next, /change that password/);
  for (const raw of ['', 'x', 'ROYALMAIL', 'a@b.co', num('+44', '7911', '123456'), num('+44', '9061', '234567'), num('+1', '876', '234', '5678')]) {
    for (const how of [undefined, 'call', 'text', 'missed', 'bank']) {
      const r = answer(raw, { how, did: 'gave' }, call);
      assert.deepEqual([r.verdict, r.big, r.next, r.happened], ['hangup', same.big, same.next, same.happened], `${raw} ${how}`);
      assert.equal(r.reason, how === 'text' || how === 'missed' ? same.reason.replace('Hang up. ', '') : same.reason);
      const own = judge(raw, { how });
      if (own.kind !== 'empty') assert.deepEqual([r.own, r.facts[0][1]], [own.big, own.reason], 'the number\'s own answer stays, below');
    }
  }
  assert.deepEqual(answer('x', { did: 'called' }, call), judge('x', { did: 'called' }));
  // The page and the app's own view load the call check's words before they can be asked for.
  const page = read('web/number.html');
  assert.ok(page.indexOf('/assets/js/callcheck.js') > 0 && page.indexOf('/assets/js/callcheck.js') < page.indexOf('/assets/js/numbercheck.js'));
  assert.match(read('web/assets/js/app.js'), /call: \['\/assets\/css\/call\.css', '\/assets\/js\/callcheck\.js'\]/);
  assert.doesNotMatch(read('web/assets/js/numbercheck.js'), /gave: '/, 'the words stand in one place');
});

test('number check: reachable from the home page, the app\'s Check page (the desktop app shows the same page) and the call page', () => {
  const home = read('web/index.html');
  const fresh = home.slice(home.indexOf('id="new"'), home.indexOf('<!-- ============================================================ product flip'));
  assert.ok((fresh.match(/href="\/number"/g) || []).length >= 2, 'the "Help for the moments that go wrong" section links to /number');
  assert.match(read('web/assets/js/app/check.js'), /class="ask__call">[^\n]*href="\/app\/number"/);
  assert.match(read('web/call.html'), /href="\/number"/);
  assert.match(read('desktop/src/main.js'), /showWindow\('\/number'\)/);
});

test('number check: a call that showed the bank\'s own number is always hang up and call the number on the card', () => {
  for (const raw of ['', 'x', num('+44', '7911', '123456'), num('+1', '415', '234', '5678'), num('+44', '9061', '234567')]) {
    const r = judge(raw, { how: 'bank' });
    assert.equal(r.verdict, 'hangup', raw);
    assert.match(r.big, /^Hang up and call your bank yourself/);
    assert.match(r.reason, /can copy any number exactly/);
    assert.match(r.next, /number from your card/);
  }
  assert.equal(judge('', { how: 'bank', did: 'called' }).after, '', 'never told not to call the number on the card');
    assert.match(answer(raw, { how: 'bank', did: 'gave' }, require('../web/assets/js/callcheck.js').judge).big, /Call your bank now/);
  assert.equal(judge(num('+44', '7911', '123456'), { how: 'call' }).big, 'Cannot tell from the number.', 'other answers stay as they were');
  assert.match(read('web/assets/js/numbercheck.js'), /\['bank', 'It called with my bank/, 'the page offers the choice');
});

test('number check: a +1 area code of no known country is "North America", never the United States and never called fake for it', () => {
  for (const area of ['883', '555', '888']) {
    const r = judge(num('+1', area, '234', '5678'), { how: 'call' });
    assert.equal(facts(r).Country, 'North America (+1)', area);
    assert.equal(r.verdict, 'hold');
    assert.doesNotMatch(r.reason, /No real line|made up/);
  }
  for (const area of ['212', '274', '989']) assert.equal(facts(judge(num('+1', area, '234', '5678'))).Country, 'the United States (+1)', area);
  assert.equal(facts(judge(num('+1', '428', '234', '5678'))).Country, 'Canada (+1)', 'New Brunswick\'s newer code');
});
