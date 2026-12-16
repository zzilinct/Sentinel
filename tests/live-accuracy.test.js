'use strict';
// Local address text and a throwaway database only. No pages, registries or feeds are contacted.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(os.tmpdir(), `sentinel-accuracy-${process.pid}.db`);
process.env.FEED_REFRESH_HOURS = '0';
process.env.RESEARCH_ENABLED = '0';
require('../server/seed').run({ quiet: true });
const { db } = require('../server/lib/db');
const { scanUrl, scanEmail, invalidate } = require('../server/lib/scan/engine');
const offline = require('../server/lib/scan/offline');
const { ALL_CHECKS } = require('../server/lib/scan/checklist');
const fast = (url) => scanUrl(url, { mode: 'live', research: false, threats: ['scam', 'malware', 'virus'] });

const signals = [
  ['U59', 'https://roblox.co.nz/users/38493654/profile'],
  ['U59', 'https://roblox.com.mx/games/34569048/test'],
  ['U59', 'https://steamcommunity.me/tradeoffer/new/?partner=1234'],
  ['U60', 'https://short.example/abc?facebook_secure_account%3Fid=1234'],
  ['U60', 'https://unrelated.example/notice?microsoft-verify-identity=1'],
  ['U61', 'http://member104.businesspartnernetwork.example/'],
  ['U61', 'http://id702.agencypartnerdesk.example/'],
  ['U62', 'https://mailing.example/out?next=https%253A%252F%252Fpaypa1.example%252Fsignin'],
  ['U62', 'https://mailing.example/go?url=https://account-microsoft.example/verify'],
  ['U63', 'https://files.example/download?filename=Letter.pdf.exe', 'virus'],
  ['U63', 'https://files.example/scan%E2%80%AEfdp.scr', 'virus'],
  ['U64', 'https://reading-room.pages.dev/sign-in/index.html#student%40school.example'],
  ['U64', 'https://summer-deck.pages.dev/verify-account#user=reader%40mail.example']
];

test('live and offline checks identify combinations of evidence and explain them, without confirming a guess', async () => {
  assert.equal(new Set(ALL_CHECKS.map((c) => c.id)).size, ALL_CHECKS.length);
  for (const [id, url, threat = 'scam'] of signals) {
    const v = await fast(url);
    const finding = v.checklist.items.find((c) => c.id === id);
    assert.equal(finding?.status, 'fail', id + ' ' + url);
    assert.ok(finding.plain && !/student|reader|38493654/.test(finding.plain + finding.detail), 'no personal values in reasons');
    assert.ok(['orange', 'yellow'].includes(v.threats[threat].badge), `${id} ${url} scored ${v.threats[threat].score}`);
    assert.equal(v.researched, false);
    assert.ok(offline.scanAddress(url).threats[threat].badge, url);
  }
});

test('real services, neighbouring address shapes, ordinary downloads and account flows stay clear', async () => {
  const urls = [
    'https://www.roblox.com/users/38493654/profile', 'https://www.roblox.com/games/34569048/test',
    'https://steamcommunity.com/tradeoffer/new/?partner=1234', 'https://chess-club.example/users/38493654/profile',
    'https://clubs.example/communities/12345/language', 'https://adidas.fr/', 'https://apple.co.jp/',
    'https://accounts.google.com/signin?continue=https%3A%2F%2Fgoogle.com', 'https://support.example/help?facebook_id=14',
    'https://dashboard.example/?provider=microsoft&action=verify&account=4', 'https://accounts.example/?secure_account_id=12',
    'https://member104.businesspartnernetwork.example/', 'http://member104.chessclub.example/',
    'https://id12.partner.example/', 'https://news.example/?url=https%3A%2F%2Fpaypal.com%2Fsignin',
    'https://mailing.example/?next=/verify', 'https://cdn.example/download?filename=manual.pdf',
    'https://files.example/download?filename=Windows.Data.Pdf.dll', 'https://docs.example/notes?text=Letter.pdf.exe',
    'https://summer-deck.pages.dev/about#student%40school.example', 'https://calendar.example/sign-in#friend%40campus.example',
    'https://calendar.example/help?next=https%3A%2F%2Fexample.org%ZZ'
  ];
  for (const url of urls) {
    const v = await fast(url);
    assert.equal(v.overall.badge, null, `${url} ${JSON.stringify(v.reasons)}`);
    assert.equal(offline.scanAddress(url).overall.badge, null, url);
  }
});

test('only established reporters can affect a community verdict and a verified site remains protected', async () => {
  const host = 'campus-bookclub.example';
  const stamp = Date.now();
  const create = db.prepare('INSERT INTO users(id,email,first_name,created_at,email_verified_at) VALUES (?,?,?,?,?)');
  const report = db.prepare('INSERT INTO reports(id,host,user_id,category,created_at) VALUES (?,?,?,?,?)');
  for (let i = 0; i < 3; i++) {
    const id = 'local-review-' + i;
    create.run(id, id + '@example.test', 'Fixture', stamp, null);
    for (const site of [host, 'google.com']) report.run(id + site, site, id, 'phishing', stamp);
  }
  const verdict = async (site) => { invalidate(site); return fast(`https://${site}/`); };
  assert.equal((await verdict(host)).overall.badge, null);
  db.prepare("UPDATE users SET email_verified_at = ? WHERE id LIKE 'local-review-%'").run(stamp);
  assert.equal((await verdict(host)).overall.badge, null, 'verified but new');
  db.prepare("UPDATE users SET created_at = ? WHERE id LIKE 'local-review-%'").run(stamp - 8 * 86400000);
  assert.equal((await verdict(host)).overall.badge, 'red');
  assert.equal((await verdict('google.com')).overall.badge, null, 'verified domain');
});

test('short previews distinguish explicit requests from safety advice and ordinary service notices', async () => {
  const check = (body, data = {}) => scanEmail({ fromName: 'Example', subject: 'Message', body, ...data },
    { preview: true, mode: 'live', detail: 'compact', research: false });
  for (const [id, message] of [
    ['E21', 'Your annual membership renewed for $309. To cancel please call our billing team.'],
    ['E22', 'Reply with your full name, card number and online banking password.'],
    ['E32', 'Please send me your six-digit code from the text.'],
    ['E32', 'Reply with your one-time verification code.'],
    ['E32', 'Never share your password. Please send us the recovery phrase.'],
    ['E33', 'To receive the refund, provide your card number online.'],
    ['E34', 'Your password expires today. Keep your current password here.']
  ]) {
    const verdict = await check(message);
    const finding = verdict.checklist.items.find((c) => c.id === id);
    assert.ok(finding?.marks?.length, id + ' highlights the actual request');
    assert.equal(finding.status, 'fail');
    assert.ok(verdict.overall.badge && verdict.overall.badge !== 'red', id + ' should be a warning');
  }
  for (const message of [
    'Never reply with your password.', 'We will never ask you to send us your password.',
    'Never send me a recovery phrase.', 'Do not pay with a gift card.',
    'We won’t ask you to reply with your verification code.',
    'Your one-time passcode is ready. Do not share your verification code.',
    'Your password expires tomorrow. Open the app to change it.',
    'Your subscription renews for $45 in June. Open Settings to cancel.',
    'Your refund went to the card you used to pay.',
    'Invoice.pdf.exe is an example of a misleading name.',
    'If you did not make this purchase, call the number on the back of your card.'
  ]) assert.equal((await check(message)).overall.badge, null, message);
  assert.ok((await check('Attached', { attachments: ['Report.pdf.exe'] })).overall.badge);
  assert.equal((await check('Attached', { attachments: ['Report.pdf'] })).overall.badge, null);
});

const notes = (n) => Array.from({ length: n }, (_, i) => 'Notes-' + i + '.txt');
test('attachment checks include later names, preserve the final type and disclose any skipped names', async () => {
  const check = (attachments, extra = {}) => scanEmail({ subject: 'Materials', attachments, ...extra }, { research: false });
  for (const n of [11, 30, 31, 256]) {
    const list = [...notes(n - 1), n === 31 ? 'Agenda.pdf.ps1' : 'Agenda.pdf.exe'];
    const verdict = await check(list);
    assert.equal(verdict.overall.badge, 'orange', 'name ' + n);
    assert.equal(verdict.coverage.attachmentsChecked, n);
    assert.equal(verdict.coverage.complete, true);
    assert.equal(verdict.coverage.attachmentLimit, 256);
    assert.equal(verdict.coverage.attachmentNameLimit, 255);
    const match = verdict.checklist.items.find((c) => c.id === 'E14');
    assert.equal(match.status, 'fail');
    assert.equal(match.marks[0].field, 'attachments');
    assert.equal(list.join(', ').slice(match.marks[0].start, match.marks[0].end), list.at(-1));
  }
  const clear = await check(notes(256));
  assert.equal(clear.coverage.complete, true);
  assert.equal(clear.overall.badge, null);
  for (const result of [await check([...notes(256), 'Agenda.pdf.exe']), await check(notes(256), { attachmentsTruncated: true })]) {
    assert.equal(result.coverage.complete, false);
    assert.equal(result.coverage.attachmentsChecked, 256);
    assert.equal(result.coverage.attachmentsTruncated, true);
    assert.equal(result.coverage.failed, 0);
    assert.equal(result.coverage.linksTruncated, false);
    assert.deepEqual(result.coverage.missing.map((m) => m.what), ['attachments']);
    assert.match(result.coverage.missing[0].text, /256/);
    assert.equal(result.overall.label, 'Scan incomplete');
    assert.equal(result.overall.badge, null);
  }
  const mixed = await check(['Agenda.pdf.exe', ...notes(256)]);
  assert.equal(mixed.overall.badge, 'orange');
  assert.equal(mixed.coverage.complete, false);
  const long = await check(['x'.repeat(300) + '.pdf.exe']);
  assert.equal(long.overall.badge, 'orange');
  assert.equal(long.coverage.attachmentNamesShortened, true);
  assert.equal(long.coverage.complete, false);
  assert.match(long.coverage.missing[0].text, /255/);
});

test('pasted email keeps the actual suffix after ten names and counts distinct non-link names', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '../web/assets/js/app/check.js'), 'utf8');
  const extract = require('node:vm').runInNewContext(src.slice(src.indexOf('  function printedAttachments('),
    src.indexOf('  /** Pull the useful')) + '\nprintedAttachments');
  const list = [...notes(30), 'Agenda.pdf.ps1', 'Agenda.pdf.exe'];
  const parsed = extract([...list, 'https://example.test/manual.js', 'www.example.test/other.js'].join('\n'));
  assert.deepEqual(Array.from(parsed.attachments), list);
  assert.equal(parsed.attachmentsTruncated, false);
  const adjacent = extract('Project brief.pdf.exe Meeting notes.txt, Budget.xlsx');
  assert.deepEqual(Array.from(adjacent.attachments), ['Project brief.pdf.exe', 'Meeting notes.txt', 'Budget.xlsx']);
  const long = extract('Budget-' + 'a'.repeat(300) + '.pdf.exe');
  assert.equal(long.attachmentNamesShortened, true);
  assert.equal(long.attachments[0].length, 255);
  assert.match(long.attachments[0], /^Budget-.+….+\.pdf\.exe$/);
  assert.equal(extract('Notes.pdf.exe.png').attachments[0], 'Notes.pdf.exe.png');
  assert.equal(extract([...notes(256), 'Notes-1.txt'].join('\n')).attachmentsTruncated, false);
  const overflow = extract(notes(257).join('\n'));
  assert.equal(overflow.attachments.length, 256);
  assert.equal(overflow.attachmentsTruncated, true);
});

test('mail corpus preserves full-message detection and keeps the three sets of ordinary mail clear', async () => {
  const { legit, scam } = require('../scripts/evaluate-emails.json');
  for (const [mode, minimum] of [['full', 54], ['gmail', 46], ['preview', 24]]) {
    const scan = (m) => {
      const from = mode === 'preview' ? m.from.replace(/<[^>]*>/, '').trim() : m.from;
      const preview = { from, subject: m.subject, body: m.body.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140) };
      return scanEmail(mode === 'full' ? m : preview, { mode: 'live', preview: mode !== 'full', research: false, detail: 'compact' });
    };
    for (const m of legit) assert.equal((await scan(m)).overall.badge, null, mode + ' ' + m.name);
    let flagged = 0;
    for (const m of scam) if ((await scan(m)).overall.badge) flagged++;
    assert.ok(flagged >= minimum, mode + ' identified ' + flagged + ' of ' + scam.length);
  }
});
