'use strict';
// "Check something on screen": what was read in the box the person drew, judged (desktop/src/snip.js). The window and
// the screen copy need a real desktop: scripts/desktop-e2e.ps1 proves those.
const test = require('node:test');
const assert = require('node:assert/strict');

require('../desktop/scripts/sync-shared.js');
const snip = require('../desktop/src/snip.js');
const { judge } = snip;

const SCAM = 'USPS: Your package is on hold due to an unpaid redelivery fee of $1.99. Pay at https://usps-redeliver.top/pay\nQuestions? Call +1 (876) 555-0142';
const QR_LINK = 'https://paypa1-secure-login.com/account';
const red = (host, reason) => ({ ok: true, host, overall: { badge: 'red', label: 'Phishing' }, reasons: [{ text: reason }] });
const clean = (host, trusted) => ({ ok: true, host, overall: { badge: null, label: 'No threats found' }, reasons: [], knowledge: { trusted } });

test('a scam text with a link, a callback number and a QR code: every part is a finding', () => {
  const r = judge(SCAM, [QR_LINK]);
  assert.equal(r.level, 'danger');
  assert.equal(r.title, 'This looks like a scam');
  assert.deepEqual(r.links, ['https://usps-redeliver.top/pay', QR_LINK]);
  assert.equal(r.pending, true);
  const kinds = r.findings.map((f) => `${f.kind}:${f.level}`);
  assert.ok(kinds.includes('message:danger'), kinds.join());
  assert.ok(kinds.includes('phone:danger'), kinds.join());
  assert.ok(r.findings.find((f) => f.kind === 'phone').title.includes('876'));
  assert.equal(r.findings.filter((f) => f.kind === 'link' && f.level === 'pending').length, 2);
  assert.match(r.findings.find((f) => f.title.includes('paypa1')).title, /^The QR code leads to/);
  assert.ok(r.advice);

  const checked = judge(SCAM, [QR_LINK], { [QR_LINK]: red('paypa1-secure-login.com', 'Listed as phishing'), 'https://usps-redeliver.top/pay': clean('usps-redeliver.top', false) });
  assert.equal(checked.pending, false);
  const qr = checked.findings.find((f) => f.title.includes('paypa1'));
  assert.equal(qr.level, 'danger');
  assert.equal(qr.title, 'The QR code leads to a dangerous site: paypa1-secure-login.com');
  assert.equal(qr.detail, 'Listed as phishing');
});

test('words that match nothing get the Check page\'s own answer; a clean link or QR code alone keeps its own', () => {
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'web', 'assets', 'js', 'app', 'check.js'), 'utf8');
  const url = 'https://example.com/menu';
  const ok = { [url]: clean('example.com', false) };
  const words = judge('Are we still on for dinner on Friday?');
  assert.deepEqual([words.level, words.title], ['info', 'Sentinel cannot tell from this text']);
  for (const said of [words.title, words.advice, ...words.detail.split('. ')]) assert.ok(page.includes(said), said);
  const linked = judge(`The menu is at ${url}`, [], ok);
  assert.match(linked.detail, /knows, and its links are on no threat list\. That does not mean it is safe/);
  assert.ok(page.includes(', and its links are on no threat list'));
  // Not checked is not "on no list", and while a link is being checked nothing is said yet.
  assert.doesNotMatch(judge(`The menu is at ${url}`, [], {}, 'the scanner could not be reached').detail, /threat list/);
  assert.equal(judge(`The menu is at ${url}`).title, 'Checking...');
  for (const alone of [judge(url, [], ok), judge('', [url], ok)]) assert.deepEqual([alone.level, alone.title, alone.advice], ['safe', 'Nothing dangerous found', null]);
  // A link that could not be checked, by itself or as a QR code: said so, in the Check page's words.
  assert.ok(page.includes("'could not be checked just now'"));
  for (const r of [judge(url, [], {}, 'the scanner could not be reached'), judge('', [url], {}, 'the scanner could not be reached'), judge(url, [], { [url]: { ok: false } })]) {
    assert.deepEqual([r.level, r.title], ['info', 'This link could not be checked just now']);
    assert.doesNotMatch(JSON.stringify(r), /Nothing dangerous|nothing wrong/);
  }
  assert.equal(judge(url, ['https://example.org/'], ok, null).title, 'Checking...');
  assert.equal(judge(url, ['https://example.org/'], { ...ok, 'https://example.org/': { ok: false } }).title, 'Not every link could be checked just now');
  // No green on the card for it.
  assert.match(require('fs').readFileSync(require.resolve('../desktop/src/pages/snip-page.js'), 'utf8'), /info: '#8a857b'/);
});

test('nothing read: says so, and suggests a larger box', () => {
  assert.equal(judge('', []).level, 'empty');
  assert.equal(judge('  \n ', [null]).level, 'empty');
});

test('an ordinary message with a phone number is not a scam, and the number is only noted', () => {
  const r = judge('Dentist reminder: your appointment is tomorrow at 3pm. To change it, call 555-201-3344.', []);
  assert.equal(r.level, 'info');
  assert.equal(r.title, 'Sentinel cannot tell from this text');
  assert.deepEqual(r.findings.map((f) => `${f.kind}:${f.level}`), ['phone:info']);
});

test('a phone number in a message that looks like a scam: do not call it', () => {
  const r = judge('Your Norton subscription renewed for $399.99. If you did not authorize this charge call 1-888-555-0123 to cancel', []);
  assert.equal(r.level, 'danger');
  assert.equal(r.title, 'Check with the company first', 'a real renewal reads the same');
  assert.doesNotMatch(JSON.stringify(r), /looks like a scam|is likely part of it/);
  assert.equal(r.findings.find((f) => f.kind === 'phone').level, 'warn');
});

test('a bare run of digits is a phone number only next to phone words', () => {
  assert.deepEqual(snip._test.phoneNumbers('Order 2125550199 shipped'), []);
  assert.deepEqual(snip._test.phoneNumbers('Call 2125550199 now'), ['2125550199']);
});

test('QR codes that are not links are explained: a sign-in code is dangerous', () => {
  const r = judge('', ['https://discord.com/ra/abc123']);
  assert.equal(r.level, 'danger');
  assert.equal(r.findings[0].kind, 'qr');
  assert.match(r.findings[0].title, /Discord sign-in code/);
  assert.deepEqual(r.links, []);
});

test('plain words in a QR code were judged by no rule, and that is said', () => {
  assert.equal(judge('', ['Breakfast']).title, 'Sentinel cannot tell from this text');
});

test('a warning from the wording is lowered when every link is the real site', () => {
  const text = 'E-ZPass: you have an unpaid toll balance of $6.99. Pay now at https://www.e-zpassny.com/pay';
  const before = judge(text, []);
  assert.ok(before.level === 'danger' || before.level === 'warn', before.level);
  const after = judge(text, [], { 'https://www.e-zpassny.com/pay': clean('www.e-zpassny.com', true) });
  assert.ok(after.level === 'warn' || after.level === 'safe');
  assert.notEqual(after.findings.find((f) => f.kind === 'message')?.level, 'danger');
});

test('a suspicious link gets the words of the text check, and a number beside it is not called a scammer\'s', () => {
  const { here } = require('../server/lib/scan/texthere');
  const { scanAddress } = require('../server/lib/scan/offline');
  const url = 'https://royalmail-parcel-info.com/';
  const text = `Royal Mail: your parcel is ready. Details at ${url} or call 0345 774 0740`;
  const r = judge(text, [], { [url]: scanAddress(url) });
  const same = here({ text }).flag;
  assert.equal(same.title, 'Be careful with the link in this text');
  assert.deepEqual([r.level, r.title, r.advice], ['warn', 'Be careful with this', same.advice]);
  const said = r.findings.find((f) => f.kind === 'message');
  assert.deepEqual([said.level, said.title, said.detail], ['warn', same.title, same.detail]);
  assert.doesNotMatch(JSON.stringify(r), /looks like a scam|likely part of it/);
  // The same address in a QR code has no words around it: the code's own finding says it.
  const code = judge('', [url], { [url]: scanAddress(url) });
  assert.deepEqual([code.level, code.findings[0].level, code.findings[0].title], ['warn', 'warn', 'The QR code leads to a site to be careful with: royalmail-parcel-info.com']);
  // A link with nothing wrong, and every honest mail and text here, stays as calm as before.
  assert.equal(judge('The menu is at https://example.com/menu', [], { 'https://example.com/menu': clean('example.com', false) }).level, 'info');
  const sets = require('../scripts/evaluate-emails.json');
  const honest = ['honestTexts', 'legit', 'honestRows', 'freshHonest', 'freshRowHonest', 'practiceHonest', 'unseenRowHonest'].flatMap((k) => sets[k]);
  assert.ok(honest.length > 300);
  const warned = honest.filter((m) => {
    const t = m.text || `${m.from}: ${m.subject}. ${m.body}`;
    return judge(t, [], Object.fromEntries(judge(t).links.map((u) => [u, scanAddress(u)]))).findings.some((f) => /^Be careful with the link/.test(f.title));
  });
  assert.deepEqual(warned.map((m) => m.name), []);
});

test('links that could not be checked say why', () => {
  const r = judge('See https://example.com/a', [], {}, "Sentinel's scanner could not be reached");
  const f = r.findings.find((x) => x.kind === 'link');
  assert.equal(f.level, 'info');
  assert.match(f.detail, /^Not checked: Sentinel's scanner could not be reached\.$/);
  assert.equal(r.pending, false);
});

test('pixels for the QR reader are RGBA, whatever machine runs the test', () => {
  const image = { getSize: () => ({ width: 1, height: 1 }), toBitmap: () => Buffer.from([1, 2, 3, 255]) };
  assert.deepEqual([...snip._test.rgba(image, 'win32').data], [3, 2, 1, 255], 'Windows gives BGRA: swapped');
  assert.deepEqual([...snip._test.rgba(image, 'linux').data], [1, 2, 3, 255], 'elsewhere already RGBA');
});

test('the shortcut is not Ctrl+Shift+S by default, and every choice has words', () => {
  assert.notEqual(snip.DEFAULT_KEY, 'Control+Shift+S');
  assert.ok(snip.KEYS[snip.DEFAULT_KEY]);
  for (const label of Object.values(snip.KEYS)) assert.doesNotMatch(label, /—/);
});
