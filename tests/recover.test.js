'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { SITUATIONS, STEPS, REPORT, plan, countryFor, happenedFrom } = require('../web/assets/js/recover.js');

test('recovery guide: nothing ticked, no steps', () => {
  assert.deepEqual(plan([]), []);
  assert.deepEqual(plan(), []);
});

test('recovery guide: steps are for what happened, most urgent first, each once', () => {
  const ids = plan(['card']).map((s) => s.id);
  assert.equal(ids[0], 'stop');
  assert.ok(ids.includes('card'));
  assert.ok(!ids.includes('remote-off'), 'nothing about remote access when nobody connected');
  assert.ok(ids.includes('report') && ids.includes('talk'), 'everyone gets the reporting and support steps');

  const both = plan(['password', 'code']);
  assert.equal(both.filter((s) => s.id === 'password').length, 1, 'a step shared by two situations shows once');

  for (const picked of [['remote'], ['crypto', 'identity'], SITUATIONS.map((s) => s.id)]) {
    const whens = plan(picked).map((s) => s.when);
    assert.deepEqual(whens, [...whens].sort((a, b) => a - b), `${picked} is not in order of urgency`);
  }
  // Someone connected to the computer: get it offline before anything else on it.
  const remote = plan(['remote']).map((s) => s.id);
  assert.ok(remote.indexOf('offline') < remote.indexOf('scan'));
});

test('recovery guide: lost money means the bank first and the official report right after, both right now', () => {
  for (const [picked, call] of [['bank', 'bank'], ['card', 'card'], ['cash', 'cash'], ['machine', 'machine'], ['giftcard', 'giftcard'], ['crypto', 'crypto-sent']]) {
    const ids = plan([picked]).map((s) => s.id).filter((id) => id !== 'crypto-move');   // a wallet they hold is emptied first
    assert.deepEqual(ids.slice(0, 3), ['stop', call, 'report'], picked);
    assert.equal(plan([picked]).find((s) => s.id === 'report').when, 0, picked);
  }
  assert.equal(plan(['virus']).find((s) => s.id === 'report').when, 2, 'nothing was paid: the report can wait');
  assert.equal(STEPS.find((s) => s.id === 'report').when, 2, 'the list itself is not changed');
  // Someone still connected is cut off first; a phone they were on is not the one to call the bank with.
  const both = plan(['bank', 'remote']).map((s) => s.id);
  assert.deepEqual(both.slice(0, 5), ['stop', 'offline', 'phone', 'bank', 'report']);
  assert.match(STEPS.find((s) => s.id === 'phone').text, /different phone to call your bank/);
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const f of ['web/recover.html', 'web/assets/js/recover.js']) assert.doesNotMatch(read(f), /actionfraud\.police\.uk/, `${f}: replaced by Report Fraud`);
});

test('recovery guide: Print is there once there is something to print', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('web/recover.html'), /data-recover-print hidden>/);
  assert.match(read('web/assets/js/recover.js'), /\[data-recover-print\]'\)\.hidden = !steps\.length/);
});

test('recovery guide: every situation leads to a step of its own, and every step is reachable', () => {
  const known = new Set(SITUATIONS.map((s) => s.id));
  for (const s of SITUATIONS) assert.ok(STEPS.some((st) => st.for && st.for.includes(s.id)), `${s.id} has no step`);
  for (const st of STEPS) for (const id of st.for || []) assert.ok(known.has(id), `${st.id} names unknown ${id}`);
});

test('recovery guide: country from the browser language', () => {
  assert.equal(countryFor('en-GB'), 'uk');
  assert.equal(countryFor('en-US'), 'us');
  assert.equal(countryFor('fr-CA'), 'ca');
  assert.equal(countryFor('en-AU'), 'au');
  assert.equal(countryFor('de-DE'), 'other');
  assert.equal(countryFor('en'), 'us');
  assert.equal(countryFor('ja'), 'other');
  assert.equal(countryFor(''), 'other');
});

test('recovery guide: plain words, official https places, no em dashes', () => {
  const text = [...SITUATIONS.map((s) => s.label), ...STEPS.map((s) => s.text), ...Object.values(REPORT).flatMap((c) => c.places.map(([l]) => l))].join('\n');
  assert.ok(!text.includes('—'), 'no em dashes');
  for (const c of Object.values(REPORT)) for (const [, url] of c.places) if (url) assert.match(url, /^https:\/\/[a-z0-9.-]+\//);
  const page = fs.readFileSync(path.join(__dirname, '..', 'web', 'recover.html'), 'utf8');
  assert.ok(!page.includes('—') && !page.includes('&mdash;'), 'no em dashes on the page');
  assert.match(page, /<script src="\/assets\/js\/recover\.js"><\/script>/);
});

test('recovery guide: a link from a warning ticks what it was about, and nothing the page does not know', () => {
  assert.deepEqual(happenedFrom('?happened=password'), ['password']);
  assert.deepEqual(happenedFrom('?happened=remote,card,remote'), ['remote', 'card']);
  assert.deepEqual(happenedFrom('?happened=<script>,bank'), ['bank']);
  assert.deepEqual(happenedFrom(''), []);
  assert.deepEqual(happenedFrom('?other=1'), []);
  // What was ticked stands behind the #, which no browser sends to a server; links written before that still work.
  assert.deepEqual(happenedFrom('#happened=card,password'), ['card', 'password']);
  assert.deepEqual(happenedFrom('?intro=1#happened=code'), ['code']);
  const web = path.join(__dirname, '..', 'web');
  const pages = fs.readdirSync(web, { recursive: true }).map(String).filter((f) => /\.(js|html)$/.test(f) && !/vendor|mask3d|privacy/.test(f));
  assert.ok(pages.length > 30);
  assert.deepEqual(pages.filter((f) => fs.readFileSync(path.join(web, f), 'utf8').includes('?happened=')), [], 'no page sends what happened to the web server');
  const addon = path.join(__dirname, '..', 'extension', 'src');
  const sends = fs.readdirSync(addon, { recursive: true }).map(String).filter((f) => /\.(js|html)$/.test(f) && !/firefox/.test(f) && fs.readFileSync(path.join(addon, f), 'utf8').includes('?happened='));
  assert.deepEqual(sends, [], 'and neither does the add-on');
  for (const f of ['recover.js', 'app/checkup.js']) assert.match(fs.readFileSync(path.join(web, 'assets', 'js', f), 'utf8'), /mount\([^;]*location\.search \+ location\.hash\)/, f);
  // Every place that links here asks only for situations the guide has.
  const ids = new Set(SITUATIONS.map((s) => s.id));
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const file of ['web/assets/js/ui.js', 'web/assets/js/app/settings.js']) {
    const map = /HAPPENED = \{([^}]*)\}/.exec(read(file));
    assert.ok(map, `${file} has its HAPPENED map`);
    for (const m of map[1].matchAll(/: '([a-z]+)'/g)) assert.ok(ids.has(m[1]), `${file}: ${m[1]}`);
  }
});
