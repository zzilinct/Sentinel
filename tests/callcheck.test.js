'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { RANG, ASKS, WHO, DID, judge } = require('../web/assets/js/callcheck.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// Every answer the page can give to one person: who called who, who they claim to be, and one thing asked or none.
const everyCall = () => [undefined, ...RANG.map((r) => r.id)].flatMap((rang) => [undefined, ...WHO.map((w) => w.id)].flatMap((who) =>
  [[], ...ASKS.map((a) => [a.id])].map((asks) => ({ rang, who, asks }))));

test('call check: open to anyone: a public page, no account, in the static site, and for someone signed in a page inside the app', () => {
  const page = read('web/call.html');
  assert.match(page, /<script src="\/assets\/js\/callcheck\.js"><\/script>/);
  assert.match(page, /No account needed/);
  assert.doesNotMatch(page, /app\.js|gsap|lenis/, 'a page for someone on a scam call carries nothing it does not need');
  assert.match(read('scripts/build-static.js'), /'\/call': 'call\.html'/);
  assert.match(read('web/partials/nav.html'), /href="\/call"/);
  assert.doesNotMatch(read('web/app.html'), /callcheck\.js/);
  assert.doesNotMatch(require('./fixtures').appScript(), /href="\/(call|number)"/, 'no link in the app leaves its frame');
  assert.doesNotMatch(read('web/app.html'), /href="\/(call|number)"/, 'no link in the app leaves its frame');
});

test('call check: choices are a few words, read in a panic', () => {
  for (const x of [...ASKS, ...WHO]) assert.ok(x.label.length <= 23 && x.label.split(' ').length <= 5, x.label);
  for (const x of DID) assert.ok(x.label.length <= 26 && x.label.split(' ').length <= 6, x.label);
});

test('call check: the page opens on a true answer, and nonsense changes nothing', () => {
  for (const r of [judge(), judge({}), judge({ rang: 'nonsense', who: 'nobody', asks: ['nonsense'] })]) {
    assert.equal(r.verdict, 'hold');
    assert.equal(r.big, 'Give them nothing yet.');
    assert.match(r.next, /allowed to hang up/);
  }
});

test('call check: no input of any kind ever says safe', () => {
  for (const c of everyCall()) {
    const r = judge(c);
    assert.ok(['hangup', 'callback', 'hold'].includes(r.verdict), JSON.stringify(c));
    assert.ok(!/\b(fine|safe to|is safe|real caller is|genuine|legit|no scam)\b/i.test(r.big + r.reason + r.next), JSON.stringify(r));
  }
  assert.ok(!/fine|--green/.test(read('web/assets/css/call.css')), 'no green in the call check');
});

test('call check: every ask on its own says hang up, with a reason', () => {
  for (const a of ASKS) {
    const r = judge({ asks: [a.id] });
    assert.equal(r.verdict, 'hangup', a.id);
    assert.equal(r.big, 'Hang up now.');
    assert.equal(r.reason, a.reason);
    if (a.next) { assert.equal(r.next, a.next); continue; }
    assert.match(r.next, /use another phone or wait 10 minutes/);
    assert.match(r.next, /^Say "I will call back" and hang up/, 'words to end the call with');
    assert.match(r.next, /number on your card, a bill or its own site/);
  }
});

test('call check: the bank, police, tax office, a company or family calling out of the blue is itself the warning', () => {
  for (const id of ['bank', 'police', 'tax', 'company', 'family']) {
    for (const rang of [undefined, 'them']) {
      const r = judge({ rang, who: id });
      assert.equal(r.verdict, 'callback', id);
      assert.equal(r.big, 'Hang up and call back.');
      assert.ok(r.next.includes(WHO.find((w) => w.id === id).call), 'what to do next is for who they claim to be');
      assert.match(r.next, /and hang up\. Then use another phone or wait 10 minutes/);
    }
  }
  assert.equal(judge({ who: 'microsoft' }).verdict, 'hangup', 'tech companies do not call at all');
  assert.equal(judge({ who: 'delivery' }).verdict, 'hold', 'a driver calling can be ordinary, and is not called a scam');
  assert.equal(judge({ who: 'clinic' }).verdict, 'hold', 'a clinic calling is ordinary too');
  assert.equal(judge({ who: 'other' }).verdict, 'hold');
  assert.equal(judge({ rang: 'them' }).verdict, 'hold');
});

test('call check: a number the person chose is safer, never cleared, and what scammers want still says hang up', () => {
  for (const w of WHO) assert.equal(judge({ rang: 'self', who: w.id }).verdict, 'hold', w.id);
  const r = judge({ rang: 'self', who: 'bank' });
  assert.match(r.reason, /cannot see who is on the line/);
  for (const a of ASKS) {
    assert.equal(judge({ rang: 'self', asks: [a.id] }).verdict, a.yours ? 'hold' : 'hangup', a.id);
    assert.equal(judge({ rang: 'them', asks: [a.id] }).verdict, 'hangup', a.id);
  }
});

test('call check: a number from a message reaches whoever sent the message', () => {
  assert.equal(judge({ rang: 'link', who: 'microsoft' }).verdict, 'hangup', 'a number in a pop-up about the computer');
  for (const w of WHO.filter((x) => x.id !== 'microsoft')) {
    const r = judge({ rang: 'link', who: w.id });
    assert.equal(r.verdict, 'callback', w.id);
    assert.match(r.reason, /came from the message/);
  }
  assert.equal(judge({ rang: 'link', asks: ['card'] }).verdict, 'hangup');
});

test('call check: a number found online is never called the safer way, whoever they say they are', () => {
  for (const who of [undefined, ...WHO.map((w) => w.id)]) {
    const r = judge({ rang: 'online', who });
    assert.equal(r.verdict, 'callback', who);
    assert.doesNotMatch(r.reason, /safer/);
  }
  for (const a of ASKS) assert.equal(judge({ rang: 'online', asks: [a.id] }).verdict, 'hangup', a.id);
});

test('call check: the bank asking for a code gets the sharper reason, and the card number to call', () => {
  const r = judge({ who: 'bank', asks: ['code'] });
  assert.equal(r.verdict, 'hangup');
  assert.match(r.reason, /Your bank never asks for a code/);
  assert.match(r.next, /number on the back of your card/);
});

test('call check: the strongest ask decides, whatever order they were ticked in', () => {
  assert.equal(judge({ asks: ['secret', 'giftcards', 'remote'] }).reason, ASKS.find((a) => a.id === 'remote').reason);
});

test('call check: what was asked for leads to the matching parts of the recovery guide', () => {
  const { SITUATIONS } = require('../web/assets/js/recover.js');
  assert.deepEqual(judge({ asks: ['giftcards', 'safeaccount', 'refund', 'secret'] }).happened, ['bank', 'giftcard']);
  for (const x of [...ASKS, ...DID]) for (const id of (x.happened || '').split(',').filter(Boolean)) assert.ok(SITUATIONS.some((s) => s.id === id), id);
});

test('call check: calm house style, no em dashes, and words short enough to stay on a phone screen', () => {
  const words = [...RANG.map((r) => r.label), ...DID.map((d) => d.label), ...ASKS.flatMap((a) => [a.label, a.reason]), ...WHO.flatMap((w) => [w.label, w.doubt || '', w.next || ''])];
  const done = DID.flatMap((d) => [{}, { who: 'bank' }, { asks: ['giftcards'] }, { asks: ['crypto'] }].map((c) => ({ ...c, did: [d.id] })));
  for (const c of [...everyCall(), ...done]) { const r = judge(c); words.push(r.big, r.reason, r.next); assert.ok(r.reason.length + r.next.length <= 255, r.reason + r.next); }
  for (const w of words) assert.ok(!/—/.test(w), w);
});

// The calls official bodies warn about (the sources are numbered in callcheck.js), each told in words, then what a
// person on it would tick. The pass rule, written before anything was counted: the answer is the action officials give
// ("hang up" when a named sign is there, "hang up and call back" when it is only a claim), its reason names this very
// trick, and what to do next leads to the place officials name. All three, or the scenario fails.
const CARD = /number on the back of your card/, FOUND = /number on your card, a bill or its own site/, FAMILY = /number you already have/, BILL = /number on your bill/;
const SCAMS = [
  ['the bank says the account is under attack: move the money to a new one', { who: 'bank', asks: ['safeaccount'] }, 'hangup', /never asks you to move money/, CARD],
  ['the bank wants the code it just sent, to stop a payment', { who: 'bank', asks: ['code'] }, 'hangup', /never asks for a code/, CARD],
  ['the bank wants the PIN', { who: 'bank', asks: ['pin'] }, 'hangup', /never asks for your PIN/, CARD],
  ['the bank wants an app installed to secure the phone', { who: 'bank', asks: ['remote'] }, 'hangup', /onto your computer/, CARD],
  ['the bank is sending a courier for the card', { who: 'bank', asks: ['handover'] }, 'hangup', /never sends anyone/, /do not open the door/],
  ['the bank knows your name and says there is a problem', { rang: 'them', who: 'bank' }, 'callback', /fake its name and number/, CARD],
  ['the bank rings a few days after an odd delivery text', { rang: 'text', who: 'bank' }, 'callback', /text first/, CARD],
  ['the police need cash taken out as evidence', { who: 'police', asks: ['handover'] }, 'hangup', /never ask you to take out cash/, /do not open the door/],
  ['the police want gold bought and handed over, told to nobody', { who: 'police', asks: ['handover', 'secret'] }, 'hangup', /gold/, /do not open the door/],
  ['the police say there is a warrant unless you pay', { who: 'police', asks: ['arrest'] }, 'hangup', /threatening/, /non-emergency number/],
  ['an officer is only said to be calling', { rang: 'them', who: 'police' }, 'callback', /lets you check/, /non-emergency number/],
  ['the tax office threatens arrest', { who: 'tax', asks: ['arrest'] }, 'hangup', /writes to you first/, /website or a letter/],
  ['the tax office wants gift cards', { who: 'tax', asks: ['giftcards'] }, 'hangup', /No tax office takes gift cards/, /website or a letter/],
  ['a government office wants the Social Security number', { who: 'tax', asks: ['idnumber'] }, 'hangup', /out of the blue for your ID number/, /website or a letter/],
  ['a shop passes you to an "agent" who wants the savings moved', { who: 'tax', asks: ['safeaccount'] }, 'hangup', /no such thing/, /website or a letter/],
  ['tech support says the computer has a virus', { rang: 'them', who: 'microsoft' }, 'hangup', /never call you out of the blue/, /Do not install/],
  ['tech support wants to see the screen', { who: 'microsoft', asks: ['remote'] }, 'hangup', /Tech companies do not call/, /Do not install/],
  ['a full-screen warning gave a number to ring', { rang: 'link', who: 'microsoft' }, 'hangup', /never shows a phone number/, /Do not install/],
  ['a renewal message gave a number to cancel', { rang: 'link', who: 'company' }, 'callback', /came from the message/, BILL],
  ['a shop refunded too much through the screen and wants it back', { who: 'company', asks: ['refund'] }, 'hangup', /your own money/, BILL],
  ['a shop asks about an order you never made', { rang: 'them', who: 'company' }, 'callback', /fake its number/, BILL],
  ['the power goes off today unless you pay', { who: 'company', asks: ['arrest'] }, 'hangup', /cut you off the same day/, BILL],
  ['tech support was found in a search ad', { rang: 'online', who: 'microsoft' }, 'callback', /pay for ads/, /Do not install/],
  ['the bank\'s number came from a search', { rang: 'online', who: 'bank' }, 'callback', /may have reached them/, CARD],
  ['the bank says what to tell the cashier', { who: 'bank', asks: ['story'] }, 'hangup', /asks you to lie/, /Tell the staff/],
  ['an energy firm wants paying on this call', { who: 'company', asks: ['pay'] }, 'hangup', /before you can check/, BILL],
  ['a phone company wants a code dialled', { who: 'company', asks: ['divert'] }, 'hangup', /calls sent to them/, /turn off call forwarding/],
  ['an interviewer wants another call joined in', { asks: ['divert'] }, 'hangup', /listen in/, /turn off call forwarding/],
  ['a grandchild, in the right voice, needs money now', { who: 'family', asks: ['pay'] }, 'hangup', /voice can be copied/, FAMILY],
  ['a grandchild is in jail and someone will collect the bail', { who: 'family', asks: ['handover'] }, 'hangup', /bail/, /do not open the door/],
  ['a relative begs you not to tell the others', { who: 'family', asks: ['secret'] }, 'hangup', /checking with the family/, FAMILY],
  ['a relative on a new number, nothing asked yet', { rang: 'them', who: 'family' }, 'callback', /voice and a number can both be copied/, FAMILY],
  ['a parcel needs a small fee by card', { who: 'delivery', asks: ['card'] }, 'hangup', /card or bank details/, /own site or app/],
  ['a parcel needs a code read out', { who: 'delivery', asks: ['code'] }, 'hangup', /want the code/, /own site or app/],
  ['a prize needs its tax paid first', { asks: ['fee'] }, 'hangup', /prize, loan, job or refund/, FOUND],
  ['a loan needs a fee up front', { asks: ['fee'] }, 'hangup', /If you must pay to get it/, FOUND],
  ['a job needs a deposit before the pay', { rang: 'text', asks: ['fee'] }, 'hangup', /before you get a prize, loan, job/, FOUND],
  ['someone can win lost money back, for a fee', { asks: ['fee'] }, 'hangup', /refund/, FOUND],
  ['a friendly stranger from a wrong-number text knows a sure crypto profit', { rang: 'text', asks: ['crypto'] }, 'hangup', /want crypto/, FOUND],
  ['a stranger who texted by mistake now calls to chat', { rang: 'text', who: 'other' }, 'callback', /text first/, FOUND],
  ['send it to the cash machine for Bitcoin', { who: 'police', asks: ['crypto'] }, 'hangup', /want crypto/, /non-emergency number/],
  ['a health plan wants the ID number', { who: 'clinic', asks: ['idnumber'] }, 'hangup', /borrow in your name/, FOUND],
  ['a caller wants the card number to check it', { asks: ['card'] }, 'hangup', /call you started/, FOUND],
  ['a caller will not let you hang up', { asks: ['hurry'] }, 'hangup', /so you cannot check/, FOUND],
  // After the call, or still on it.
  ['they were let onto the computer', { did: ['remote'] }, 'hangup', /Turn off Wi-Fi/, /from another phone, call your bank/],
  ['they were let in and money went', { did: ['paid', 'remote'] }, 'hangup', /Turn off Wi-Fi/, /from another phone, call your bank/],
  ['a transfer was sent', { did: ['paid'] }, 'hangup', /ask them to stop the payment/, /Never pay anyone who says they can get it back/],
  ['gift card numbers were read out', { asks: ['giftcards'], did: ['paid'] }, 'hangup', /number on the gift card/, /Keep the card and the receipt/],
  ['crypto was sent', { asks: ['crypto'], did: ['paid'] }, 'hangup', /Tell the exchange/, /Send no more/],
  ['a courier took the cash or card', { did: ['handed'] }, 'hangup', /block your cards/, /police/],
  ['card details were given', { did: ['card'] }, 'hangup', /block it/, /latest payments/],
  ['the bank code was read out', { who: 'bank', did: ['secret'] }, 'hangup', /have your code or password/, /change that password/],
  ['a password was given', { did: ['secret'] }, 'hangup', /anywhere else you use the same one/, /Call your bank first/],
  ['the ID number was given', { did: ['idnumber'] }, 'hangup', /fraud alert or a credit freeze/, /in your country/]
];

test('call check: every kind of call officials warn about gets their advice, for its own reason', () => {
  for (const [words, said, verdict, reason, next] of SCAMS) {
    const r = judge(said);
    assert.equal(r.verdict, verdict, words);
    assert.match(r.reason, reason, words);
    assert.match(r.next, next, words);
  }
});

// Honest calls. The pass rule: never "Hang up now.", and "Hang up and call back." only for those whom officials say to
// call back whoever they are (bank, police, government, a company, family).
const HONEST = [
  ['your bank, about a payment', { rang: 'them', who: 'bank' }], ['your bank, rung on the card number', { rang: 'self', who: 'bank' }],
  ['your bank, rung by you, takes card details', { rang: 'self', who: 'bank', asks: ['card'] }], ['a clinic moves a visit', { rang: 'them', who: 'clinic' }],
  ['a clinic has a result', { who: 'clinic' }], ['a clinic you rang takes a payment now', { rang: 'self', who: 'clinic', asks: ['pay'] }],
  ['a driver cannot find the door', { rang: 'them', who: 'delivery' }], ['a driver gives a time', { who: 'delivery' }],
  ['a parcel firm you rang', { rang: 'self', who: 'delivery' }], ['a relative for a chat', { rang: 'them', who: 'family' }],
  ['a school', { rang: 'them', who: 'other' }], ['a hairdresser', { rang: 'them' }], ['a plumber rings back', { rang: 'them', who: 'other' }],
  ['a job you applied for', { rang: 'them', who: 'other' }], ['an energy firm about a meter', { rang: 'them', who: 'company' }],
  ['a hotel you rang takes a deposit', { rang: 'self', asks: ['fee', 'card'] }], ['your phone company, rung by you, has you dial a code', { rang: 'self', who: 'company', asks: ['divert'] }],
  ['the police about your report', { rang: 'them', who: 'police' }], ['the tax office, rung by you, needs your ID number', { rang: 'self', who: 'tax', asks: ['idnumber'] }],
  ['a wrong number', { rang: 'them', who: 'other' }]
];

test('call check: twenty honest calls are never called a scam', () => {
  assert.equal(HONEST.length, 20);
  for (const [words, said] of HONEST) {
    const r = judge(said);
    assert.notEqual(r.verdict, 'hangup', words);
    if (r.verdict === 'callback') assert.ok(['bank', 'police', 'tax', 'company', 'family'].includes(said.who), words);
  }
});

test('call check: what was already done comes before everything else, whoever called', () => {
  for (const d of DID) for (const rang of [undefined, 'self']) {
    const r = judge({ rang, who: 'delivery', asks: ['hurry'], did: [d.id] });
    assert.equal(r.big, d.big);
    assert.deepEqual(r.happened, d.happened.split(','));
  }
  assert.deepEqual(judge({ asks: ['giftcards', 'pin'], did: ['paid'] }).happened, ['giftcard'], 'only what was done is ticked in the guide');
  assert.equal(judge({ did: ['nonsense'] }).verdict, 'hold');
});

test('call check: what they want comes first on the page, and the way for someone who already paid is in the answer', () => {
  const src = read('web/assets/js/callcheck.js');
  const at = ["'ask', 'checkbox'", "'who', 'radio'", "'rang', 'radio'", "'did', 'checkbox'"].map((s) => src.indexOf(s));
  assert.ok(at.every((n, i) => n > 0 && (!i || n > at[i - 1])), at.join());
  assert.match(src, /data-jump><button type="button">Already paid, or let them in\?/);
});
