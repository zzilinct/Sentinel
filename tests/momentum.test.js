'use strict';
// Every scam wears a mask (web/assets/js/momentum.js and #masquerade in web/index.html): how the mask travels, and that
// the engine really finds what the page says it finds. A throwaway database; no pages, registries or feeds are contacted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(os.tmpdir(), `sentinel-momentum-${process.pid}.db`);
process.env.FEED_REFRESH_HOURS = '0';
process.env.RESEARCH_ENABLED = '0';
const M = require('../web/assets/js/momentum.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const html = read('web', 'index.html');
const section = html.slice(html.indexOf('<section class="section sec-momentum"'), html.indexOf('</section>', html.indexOf('<section class="section sec-momentum"')));
const plain = (s) => s.replace(/<[^>]+>/g, '').replace(/&rsquo;/g, '’').replace(/\s+/g, ' ').trim();
const part = (kind, id) => { const at = section.indexOf(`data-${kind}="${id}"`); const end = section.indexOf('<div class="mq__case', at); return section.slice(at, end < 0 ? undefined : end); };
const message = (id) => plain(/data-message>([^]*?)<\/p>/.exec(part('front', id))[1]);
const from = (id) => /\(\d{3}\) 555-01\d\d/.exec(part('front', id))[0];
const quotes = (id) => [...part('truth', id).matchAll(/<q>([^]*?)<\/q>/g)].map((m) => plain(m[1]));

/** The mask's journey, as [state] every 1/hz of a second. */
function travel(seconds, hz, target, s = { ...M.REST }) {
  const out = [];
  for (let i = 0; i < Math.round(seconds * hz); i++) { M.step(s, 1 / hz, target); out.push({ ...s }); }
  return out;
}

test('the mask starts gently, is fastest in the middle, slows into place, and is down in about a second', () => {
  const t = travel(2, 60, 1);
  const top = t.reduce((a, b) => (b.pv > a.pv ? b : a));
  assert.ok(top.p > 0.25 && top.p < 0.6, `fastest at ${top.p.toFixed(2)} of the way`);
  const near = (p) => t.find((s) => s.p >= p).pv;
  assert.ok(near(0.03) < top.pv * 0.6 && near(0.95) < top.pv * 0.3, 'slow at both ends');
  assert.ok(t.every((s) => s.p <= 1.0005), 'it does not run past its place');
  assert.ok(t[Math.round(0.9 * 60)].p > 0.97, 'there in 0.9 s');
  assert.ok(M.settled(t[t.length - 1], 1), 'and at rest within two');
});

test('it travels an arc, not a line: it rises above its place and comes down onto it, turning over once', () => {
  for (const [W, H, wide] of [[520, 470, true], [342, 560, false]]) {
    const end = M.place(W, H, wide);
    const way = Array.from({ length: 101 }, (_, i) => M.pose(i / 100, 0, end));
    const len = Math.hypot(end.x, end.y);
    const off = Math.max(...way.map((q) => Math.abs(q.x * end.y - q.y * end.x) / len));
    assert.ok(off > len * 0.12, `${W}: ${off.toFixed(0)} px off a line of ${len.toFixed(0)}`);
    assert.ok(Math.min(...way.map((q) => q.y)) < end.y - 20, `${W}: it is lowered into place`);
    assert.deepEqual([way[0].x, way[0].y, way[0].turn, way[0].k].map(Math.abs), [0, 0, 0, 1], 'on, it is the message');
    assert.ok(Math.abs(way[100].turn - 180) < 1e-9 && Math.abs(way[100].k - end.k) < 1e-9, 'off, it is the mask, at its own size');
  }
});

test('it leans into the way it goes and rocks once or twice to rest', () => {
  const t = travel(2, 60, 1);
  assert.ok(Math.min(...t.map((s) => s.w)) < -3, 'it trails behind while it travels');
  assert.ok(Math.max(...t.map((s) => s.w)) > 0.4, 'and swings past upright once');
  assert.ok(Math.max(...t.map((s) => Math.abs(s.w))) < 14);
});

test('a press in mid-air turns it round with no jump in place or speed, and the frame rate does not matter', () => {
  const s = { ...M.REST };
  const a = travel(0.35, 120, 1, s).pop();
  const b = travel(1 / 120, 120, 0, s).pop();
  assert.ok(a.p > 0.2 && a.p < 0.9 && a.pv > 0.5, 'caught in flight');
  assert.ok(Math.abs(b.p - a.p) < 0.03 && Math.abs(b.pv - a.pv) < 0.35, `speed ${a.pv.toFixed(2)} then ${b.pv.toFixed(2)}`);
  assert.ok(M.settled(travel(2, 120, 0, s).pop(), 0), 'and it goes back on');
  assert.ok(Math.abs(travel(0.4, 30, 1).pop().p - travel(0.4, 120, 1).pop().p) < 0.01);
});

test('one message at a time: three everyday examples, each with two or three signs quoted from the message itself', () => {
  assert.deepEqual([...section.matchAll(/type="radio" name="mq" value="(\w+)"/g)].map((m) => m[1]), ['parcel', 'bank', 'family']);
  assert.equal((section.match(/<button/g) || []).length, 1, 'one action');
  for (const id of ['parcel', 'bank', 'family']) {
    const q = quotes(id), front = plain(part('front', id));
    assert.ok(q.length >= 2 && q.length <= 3, `${id}: ${q.length} signs`);
    for (const words of q) assert.ok(front.includes(words), `${id}: "${words}" is in the message`);
  }
  assert.doesNotMatch(section, /—/);
});

test('every address ends in a reserved name and every number is one kept for fiction', () => {
  const found = plain(section).match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?![\w-])/g);
  assert.ok(found.length >= 3);
  for (const host of found) assert.match(host, /(\.example|\bexample\.com)$/, host);
  for (const n of plain(section).match(/\(\d{3}\) \d{3}-\d{4}/g)) assert.match(n, /555-01\d\d$/);
});

test('the parcel text: the engine finds the link, the fee and the rush the page points at', () => {
  const { judgeText } = require('../server/lib/scan/texts');
  const { analyzeEmail } = require('../server/lib/scan/email');
  const text = message('parcel');
  const { flag } = judgeText({ from: from('parcel'), text });
  assert.equal(flag.level, 'danger');
  assert.match(flag.detail, /parcel could not be delivered and sends you to a link/);
  const raised = analyzeEmail({ fromName: 'Northway Courier', subject: text.slice(0, 160), body: text }).checks.filter((c) => c.status === 'warn' || c.status === 'fail').map((c) => c.id);
  assert.ok(raised.includes('E20'), `the fee: ${raised}`);
  assert.ok(raised.includes('E05'), `the rush: ${raised}`);
});

test('the family text: the engine finds the new number and the money', () => {
  const { flag } = require('../server/lib/scan/texts').judgeText({ from: from('family'), text: message('family') });
  assert.equal(flag.level, 'danger');
  assert.match(flag.detail, /family on a new number and asks for money/);
});

test('the bank page: the engine names the real owner of the address and the words in it, and rates it orange', async () => {
  require('../server/seed').run({ quiet: true });
  const { scanUrl } = require('../server/lib/scan/engine');
  const address = plain(/data-address>([^<]+)</.exec(part('front', 'bank'))[1]);
  const r = await scanUrl(`https://${address}`, { threats: ['scam'], research: false });
  assert.equal(r.overall.badge, 'orange', 'the colour the page shows');
  const why = r.reasons.map((x) => x.plain || x.text).join(' ');
  assert.match(why, /made to read like bank\.example\.com, but the real site is account-verify\.example/);
  assert.match(why, /words scammers like/);
  assert.equal((section.match(/m--orange/g) || []).length, 3);
});

test('the old mask field is gone: its pictures, its styles and its loop', () => {
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'web', 'assets', 'img', 'galaxy')), false);
  assert.doesNotMatch(read('web', 'assets', 'css', 'home.css'), /\.momentum|\.mb__/);
  assert.doesNotMatch(read('web', 'assets', 'js', 'momentum.js'), /setInterval|getContext|pointermove/);
});
