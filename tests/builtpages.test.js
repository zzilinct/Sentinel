'use strict';
// E38: a mail from a sender nobody knows whose only links go to a page anyone can make, or are short links, is yellow when
// opened. Never more by this alone, and nothing for a shared document, a newsletter or a sender that is known.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dbFile = path.join(os.tmpdir(), `sentinel-builtpages-${process.pid}.db`);
Object.assign(process.env, { NODE_ENV: 'test', DB_PATH: dbFile, FEED_REFRESH_HOURS: '0' });
require('../server/seed').run({ quiet: true });
const engine = require('../server/lib/scan/engine');
test.after(() => { require('../server/lib/db').db.close(); for (const end of ['', '-wal', '-shm']) fs.rmSync(dbFile + end, { force: true }); });

const PAGE = 'https://meadow-notes.weebly.com/';
const scan = (links, more = {}, how = {}) => engine.scanEmail({ fromName: 'Robin Vale', fromAddress: 'robin@hollis-and-pike.example', subject: 'Your copy', body: 'Hello, here it is. Regards, Robin', links: links.map((href) => ({ href, text: 'Open' })), ...more },
  { research: false, mode: 'live', detail: 'compact', ...how });
const found = (v) => v.checklist.items.find((c) => c.id === 'E38');

test('a stranger or a free mailbox with only such a page, or only a short link, is yellow and says what to do', async () => {
  for (const fromAddress of ['robin@hollis-and-pike.example', 'robin.vale@gmail.com']) {
    for (const [links, says] of [[[PAGE], /a page anyone could have made, so do not type a password/], [['https://docs.google.com/forms/d/e/1abc/viewform'], /anyone could have made/],
      [['https://bit.ly/3abcde'], /a short link that hides where it goes, so ask the sender/], [[PAGE, 'https://www.wikipedia.org/'], /anyone could have made/]]) {
      const v = await scan(links, { fromAddress });
      assert.equal(v.overall.badge, 'yellow', `${fromAddress} ${links}`);
      assert.match(found(v).plain, says);
    }
  }
});

test('the address written in the text is read the same, and marked there', async () => {
  const body = `Hello, here it is: ${PAGE} Regards, Robin`;
  const v = await scan([], { body });
  assert.equal(v.overall.badge, 'yellow');
  const [{ field, start, end }] = found(v).marks;
  assert.equal(field, 'body');
  assert.equal(body.slice(start, end), PAGE);
});

test('behind a mail service\'s own link wrapper the page is still seen', async () => {
  assert.equal((await scan([`https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(PAGE)}&data=1`])).overall.badge, 'yellow');
});

test('nothing for a shared file, a click counter, another site, more than three links, or no link', async () => {
  for (const links of [['https://docs.google.com/document/d/1abc/edit'], ['https://drive.google.com/file/d/1abc/view'], ['https://1drv.ms/b/s!abc'], ['https://photos.app.goo.gl/AbCdEf'], ['https://hollis.sharepoint.com/:b:/s/team/abc'],
    ['https://u123.ct.sendgrid.net/ls/click?upn=abc'], ['https://hollis-and-pike.example/a'], [PAGE, 'https://some-other-place.example/'], [PAGE, 'https://hollis-and-pike.example/'],
    [PAGE, PAGE + 'a', PAGE + 'b', PAGE + 'c'], ['https://www.wikipedia.org/'], []]) {
    const v = await scan(links);
    assert.equal(found(v), undefined, String(links));
  }
});

test('nothing for a known sender, a row in the list, or a mail whose sender\'s address is not known', async () => {
  assert.equal(found(await scan([PAGE], { fromName: 'GitHub', fromAddress: 'noreply@github.com' })), undefined);
  assert.equal(found(await scan([PAGE], { body: PAGE }, { preview: true })), undefined);
  assert.equal(found(await scan([PAGE], { fromAddress: '' })), undefined);
});

test('it never makes a mail orange: beside other signs it adds only what is missing for yellow', async () => {
  const noted = { subject: 'Action required', body: 'Dear customer, your account will be closed.' };
  const v = await scan([PAGE], noted);
  assert.equal(v.overall.badge, 'yellow');
  assert.ok(found(v).points < 38);
  // Yellow already without it: the same colour and the same score with it.
  const gift = { subject: 'A favour', body: 'Please buy gift cards and send me the codes.' };
  const without = await scan([], gift), beside = await scan([PAGE], gift);
  assert.ok(without.overall.badge);
  assert.equal(beside.overall.badge, without.overall.badge);
  assert.equal(beside.threats.scam.score, without.threats.scam.score);
  // Nothing but words, and many of them: no mark without the link, and still only yellow with it.
  const wordy = { subject: 'Final notice, action required: your postal delivery', body: 'Dear customer, act now within 24 hours or your account will be suspended. Pay the redelivery fee of 1.99. Scan the QR code below.' };
  const words = await scan([], wordy), linked = await scan(['https://bit.ly/3abcde'], wordy);
  assert.equal(words.overall.badge, null);
  assert.equal(linked.overall.badge, 'yellow');
});
