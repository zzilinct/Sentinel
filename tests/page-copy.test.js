'use strict';
/** Two pages with the same words (scan/compare.js, verdict.js weighCopy): what is learned, and when a match counts. */
process.env.NODE_ENV = 'test';
process.env.RESEARCH_ALLOW_PRIVATE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { applyFacts } = require('./fixtures');
require('../server/seed').run({ quiet: true });
const engine = require('../server/lib/scan/engine');
const { db } = require('../server/lib/db');

const WORDS = 'Members sign in here to see their balance, pay a bill, move money between accounts, order a new card or write to a branch near home. Our branches open at nine on weekdays.';
const OTHER = 'Opening hours, directions and parking for visitors, the week in the garden, and how to book a table for a large group of friends on a summer evening.';
const LISTED = 'paypa1-secure-login.com', MOVED = 'usps-redelivery-fee.sbs', GONE = 'metamask-wallet-restore.cfd';
const page = (words) => `<!doctype html><html><head><title>Welcome</title></head><body><h1>Welcome</h1><p>${words}</p></body></html>`;

let server;
test.before(async () => {
  // Every address answers with the same honest words, except two listed ones: one sends visitors on, one is gone.
  server = http.createServer((req, res) => {
    const host = String(req.headers.host).split(':')[0];
    if (host === MOVED) { res.writeHead(302, { Location: 'https://quiet-garden-notes.example/' }); res.end(); return; }
    res.writeHead(host === GONE ? 404 : 200, { 'Content-Type': 'text/html' });
    res.end(page(host === GONE || host === 'quiet-garden-notes.example' ? OTHER : WORDS));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.RESEARCH_TEST_PORT = String(server.address().port);
  applyFacts();
});
test.after(() => server.close());

const scan = (url) => engine.scanUrl(url, { threats: ['scam', 'virus', 'malware'], research: true });
const learned = () => db.prepare('SELECT host FROM scam_fingerprints ORDER BY host').all().map((r) => r.host);
const marked = (v) => Boolean(v.threats.scam.badge);

test('the page of a listed site is learned; a page it sends visitors on to, or a "not found" page, is not', async () => {
  for (const host of [LISTED, MOVED, GONE]) assert.equal((await scan(`https://${host}/`)).threats.scam.level, 'confirmed', host);
  assert.deepEqual(learned(), [LISTED]);
});

test('an honest page with the same words as a learned one is not marked, and is not learned', async () => {
  const v = await scan('https://harbour-lane-members.org/');
  assert.equal(v.threats.scam.level, 'safe', JSON.stringify(v.threats.scam));
  assert.equal(v.checklist.items.find((c) => c.id === 'C05').status, 'pass');
  assert.deepEqual(learned(), [LISTED]);
});

test('the same words on a page that poses as a brand are a confirmed copy, and still teach nothing', async () => {
  const v = await scan('https://paypal-account-verify.com/');
  assert.equal(v.threats.scam.level, 'confirmed');
  assert.equal(v.threats.scam.evidence, 'Copy of a page already confirmed as a scam');
  assert.deepEqual(learned(), [LISTED]);
});

test('no honest site of the evaluate sets is marked because its words match a learned page', async () => {
  const sites = [...require('../scripts/evaluate-sites.json').map((h) => `https://${h}/`), ...require('../scripts/evaluate-freehost.json'),
    ...require('../scripts/evaluate-pages.json'), ...require('../scripts/evaluate-lookalikes.json').map((x) => x.url)];
  const rows = db.prepare('SELECT * FROM scam_fingerprints').all();
  const run = async () => { const out = []; for (const u of sites) { engine.invalidate(new URL(u).hostname); out.push(marked(await scan(u))); } return out; };
  const withMatch = await run();
  db.exec('DELETE FROM scam_fingerprints');
  const without = await run();
  for (const r of rows) db.prepare('INSERT INTO scam_fingerprints (simhash, host, threat, label, added_at) VALUES (?, ?, ?, ?, ?)').run(r.simhash, r.host, r.threat, r.label, r.added_at);
  assert.ok(sites.length > 300);
  assert.deepEqual(sites.filter((_, i) => withMatch[i] && !without[i]), []);
});
