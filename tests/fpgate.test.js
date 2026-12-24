'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { compare, loadDomains, judge, trim, byRule } = require('../scripts/fpgate/gate');

const f = (badge) => ({ badge, threat: 'scam', rules: ['U00 test'] });

test('a domain flagged now and not by main is a new false alarm, with the rule that fired', () => {
  const { fresh } = compare({ 'honest.com': f('yellow') }, {}, {});
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].domain, 'honest.com');
  assert.deepEqual(fresh[0].rules, ['U00 test']);
});

test('the same flag as main, or one in the known baseline, is not new', () => {
  assert.equal(compare({ 'a.com': f('yellow') }, { 'a.com': f('yellow') }, {}).fresh.length, 0);
  assert.equal(compare({ 'a.com': f('orange') }, {}, { 'a.com': f('orange') }).fresh.length, 0);
  assert.equal(compare({ 'a.com': f('yellow') }, {}, { 'a.com': f('orange') }).fresh.length, 0);
});

test('a flag raised above what main gave is new', () => {
  const { fresh } = compare({ 'a.com': f('red') }, { 'a.com': f('yellow') }, {});
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].before, 'yellow');
});

test('baseline entries no longer flagged are reported as fixed', () => {
  assert.deepEqual(compare({}, {}, { 'gone.com': f('yellow') }).fixed, ['gone.com']);
});

test('the ratchet: a baseline entry no longer flagged, or flagged lower, is stale, and trimming drops or lowers it', () => {
  const baseline = { 'planted-stale.com': f('yellow'), 'lowered.com': f('orange'), 'kept.com': f('yellow') };
  const branch = { 'lowered.com': f('yellow'), 'kept.com': f('yellow') };
  const { fixed, lowered } = compare(branch, {}, baseline);
  assert.deepEqual(fixed, ['planted-stale.com']);
  assert.deepEqual(lowered, ['lowered.com']);
  assert.deepEqual(trim(baseline, branch), { 'kept.com': f('yellow'), 'lowered.com': f('yellow') });
  // Trimming never adds: a domain flagged now and missing from the baseline stays out of it.
  assert.deepEqual(Object.keys(trim(baseline, { ...branch, 'new.com': f('red') })).sort(), ['kept.com', 'lowered.com']);
});

test('the committed baseline is current: every entry is still flagged, at no lower level (the baseline only shrinks)', () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'fpgate', 'baseline.json'), 'utf8'));
  const now = judge(path.join(__dirname, '..'), Object.keys(baseline));
  const { fixed, lowered } = compare(now, {}, baseline);
  assert.deepEqual([...fixed, ...lowered], [], 'run node scripts/fpgate/gate.js --trim-baseline and commit the result');
  assert.deepEqual(byRule({ a: f('yellow'), b: { ...f('yellow'), rules: ['U22 x', 'U22 y', 'U10 z'] } }), [['U00', 1], ['U10', 1], ['U22', 1]]);
});

test('a brand\'s own sites on generic endings pass; the same names on endings it does not run still flag', () => {
  const offline = require('../server/lib/scan/offline');
  for (const d of ['stripe.dev', 'dropbox.design', 'netflix.shop', 'spotify.design', 'google.dev', 'robinhood.engineering', 'google.org', 'verizon.net', 'dropbox.tech', 'shopify.engineering', 'facebook.design', 'stripe.press', 'openai.fund']) {
    assert.equal(offline.scanAddress(`https://${d}/`).overall.badge, null, d);
  }
  for (const d of ['stripe.top', 'dropbox.live', 'shopify.support', 'spotify.shop', 'google.cfd', 'robinhood.icu']) {
    assert.ok(offline.scanAddress(`https://${d}/`).overall.badge, d);
  }
});

test('the frozen sample names its source, licence and date', { skip: !fs.existsSync(path.join(__dirname, '..', 'scripts', 'fpgate', 'domains.txt')) }, () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'fpgate', 'domains.txt'), 'utf8');
  assert.match(text, /^# Source: .+majestic/im);
  assert.match(text, /^# Licence: /m);
  assert.match(text, /^# List date: /m);
  const domains = loadDomains();
  assert.ok(domains.length > 0);
  assert.equal(new Set(domains).size, domains.length, 'no domain twice');
});

/* The second sample (scripts/fpgate/fresh.js): never tuned on, so its names must not leak into a log. */
const { drawSecond, loadSecond, SECOND_FILE } = require('../scripts/fpgate/sample');
const fresh = require('../scripts/fpgate/fresh');

test('the second draw shares no name with the first, and its random half keeps the share of brand names the list has', () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ rank: i + 1, domain: `${i % 4 ? 'plain' : 'brand'}${i}.com` }));
  const like = (d) => d.startsWith('brand');
  // The first sample took most brand names, so an even draw from what is left would hold far too few.
  const first = rows.filter((r, i) => like(r.domain) && i % 3).map((r) => r.domain);
  const options = { seed: 1, bands: [[1, 1000, 100], [1001, 2000, 100]], brand: 50 };
  const out = drawSecond(rows, first, like, options);
  assert.equal(new Set([...first, ...out.map((r) => r.domain)]).size, first.length + 250);
  for (const band of ['1-1000', '1001-2000']) assert.equal(out.filter((r) => r.band === band && like(r.domain)).length, 25);
  assert.ok(out.filter((r) => r.group === 'brand').every((r) => like(r.domain)));
  assert.deepEqual(drawSecond(rows, first, like, options), out, 'the same seed gives the same sample');
  assert.throws(() => drawSecond(rows, first, like, { ...options, brand: 5000 }), /names left/);
});

test('the report counts a branch beside main, the two groups apart, and names no site', () => {
  const sample = [['random', '1-10', 'secret-one.com'], ['random', '11-20', 'secret-two.com'], ['brand', 'all', 'secret-three.com']]
    .map(([group, band, domain]) => ({ group, band, domain }));
  const flag = (badge, lists = []) => ({ badge, level: badge, label: '', rules: ['U22 38 looks like secret-one.com'], lists });
  const base = { sample: 'x', entries: 1, status: [{ source: 'openphish', ok: false, error: 'HTTP 500' }] };
  const main = { ...base, rules: { 'secret-one.com': flag('yellow') }, lists: { 'secret-one.com': flag('yellow'), 'secret-three.com': flag('red', ['spam404 (confirmed)']) } };
  const branch = { ...base, rules: {}, lists: { 'secret-two.com': flag('orange'), 'secret-three.com': flag('red', ['spam404 (confirmed)']) } };
  const { text, detail } = fresh.report(sample, main, branch);
  assert.doesNotMatch(text, /secret/);
  assert.match(text, /Popular does not mean honest/);
  assert.match(text, /openphish FAILED/);
  assert.match(text, /spam404 \(confirmed\) 1/);
  assert.equal(detail.random.rules.cleared.length, 1);
  assert.equal(detail.random.lists['newly flagged'][0].domain, 'secret-two.com');
  assert.equal(detail.brand.lists.cleared.length, 0);
  assert.deepEqual(Object.values(fresh.changes(sample, { 'secret-one.com': flag('yellow') }, { 'secret-one.com': flag('red') })).map((l) => l.length), [0, 0, 1, 0]);
});

test('both checkouts read the same downloaded lists, a failed one included', async () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sentinel-replay-'));
  let asked = 0;
  const real = async (url) => { asked++; if (url.endsWith('down')) throw new Error('no answer'); return new Response(`answer ${asked}`); };
  for (let i = 0; i < 2; i++) {
    const get = fresh.replaying(dir, real, 0);
    assert.equal(await (await get('https://list.test/a')).text(), 'answer 1');
    assert.equal((await get('https://list.test/down')).status, 599);
  }
  assert.equal(asked, 4, 'one download, and three tries at the list that is down');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the committed second sample is whole and shares no name with the first', { skip: !fs.existsSync(SECOND_FILE) }, () => {
  const second = loadSecond();
  const first = new Set(loadDomains());
  assert.equal(second.filter((s) => s.group === 'random').length, 10000);
  assert.equal(second.filter((s) => s.group === 'brand').length, 10000);
  assert.equal(new Set(second.map((s) => s.domain)).size, 20000);
  assert.equal(second.filter((s) => first.has(s.domain)).length, 0);
});
