'use strict';
// scripts/glue-check.js judges whether live-scanning marks are glued to their links from pictures of the screen. Here it
// judges made-up recordings whose truth is known: perfect marks must pass every rule, and each fault must fail its own.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { readFrame, learn, owing, silent, glueMessage, judge, verdicts, blocks, main, png, unpng, PAGES, CELLS, LIMITS } = require('../scripts/glue-check');

const W = 560, H = 500, BAR = 64, STEP = 16;
const page = PAGES.inbox;
const scam = (n) => n % 7 === 1 || n % 7 === 4;

/** One picture: a list of 40 px rows scrolled by `at`, its marks drawn by draw(n, y) -> y, or null for no mark. */
function picture(at, draw = (n, y) => y, { clip = true, tile = scam } = {}) {
  const px = Buffer.alloc(W * H * 4, 255);
  const box = (x, y0, w, h, c, top = 0) => { for (let y = Math.max(top, y0); y < Math.min(H, y0 + h); y++) for (let i = x; i < x + w; i++) { const o = (y * W + i) * 4; px[o] = c[2]; px[o + 1] = c[1]; px[o + 2] = c[0]; } };
  for (let n = 0; n < 200; n++) {
    const mid = BAR + n * 40 + 20 - at;
    if (mid < -100 || mid > H + 100) continue;
    [Math.floor(n / 36) % 6, Math.floor(n / 6) % 6, n % 6].forEach((c, k) => box(page.blocks + k * 8, mid - 11, 8, 22, CELLS[c], BAR));
    const y = draw(n, mid);
    if (y === null) continue;
    if (tile(n)) box(531, y - 11, 22, 22, [19, 22, 26], clip ? BAR : 0); else box(534, y - 8, 16, 16, [47, 143, 99], clip ? BAR : 0);
  }
  box(48, 0, 8, BAR, [0, 255, 255]); box(48, H - 4, 8, 4, [255, 0, 255]);
  return px;
}
/** A 600 px scroll in 40 steps, then rest; draw(n, y, i, at) says where a mark is drawn in picture i. */
const where = (i) => (i < 5 ? 0 : Math.min(600, (i - 4) * 15));
function record(draw, opts) {
  const pics = [];
  for (let i = 0; i < 60; i++) pics.push(picture(where(i), draw ? (n, y) => draw(n, y, i, where(i)) : undefined, opts));
  return pics;
}
function run(draw, opts) {
  const frames = record(draw, opts).map((px, i) => ({ i, t: i * STEP, f: readFrame(px, W, H, page) }));
  const { kinds, rest } = learn([readFrame(picture(0), W, H, page), readFrame(picture(600), W, H, page)]);
  // Rows between the two rests are told apart too, as they are when the page is seen at rest there in other recordings.
  for (let n = 0; n < 200; n++) kinds.set(n, scam(n) ? 'flagged' : 'clear');
  return judge(frames, 60 * STEP + 1000, kinds, rest);
}
const failed = (r) => verdicts([{ page: 'p', name: 'm', r }]).map((l, i) => (l.startsWith('FAIL') ? i : -1)).filter((i) => i >= 0);
const [, ERROR, AGAINST, WRONG, GONE, OVER, REMOVED, LATE, BARE] = [0, 1, 2, 3, 4, 5, 6, 7, 8];

test('a picture reads back as it was drawn', () => {
  const f = readFrame(picture(30), W, H, page);
  assert.equal(f.bar, BAR); assert.equal(f.foot, H - 4);
  assert.deepEqual(f.rows.slice(0, 3).map((r) => [r.id, r.y, r.full]), [[1, BAR + 60 - 30, true], [2, BAR + 100 - 30, true], [3, BAR + 140 - 30, true]]);
  assert.deepEqual(f.marks.slice(0, 5).map((m) => m.cls), ['flagged', 'clear', 'clear', 'flagged', 'clear']);
  const under = readFrame(picture(20), W, H, page).rows[0];
  assert.ok(under.underBar && under.id === 0 && under.y === BAR, 'half under the bar: its middle is still known');
  assert.equal(readFrame(Buffer.alloc(W * H * 4, 255), W, H, page), null, 'a covered page is not read');
});

test('perfect marks pass every rule', () => {
  const r = run();
  assert.deepEqual(failed(r), []);
  assert.equal(r.travelled, 600); assert.ok(Math.max(...r.errs) <= 0.5);
  assert.ok(r.arrivals.length > 10 && Math.max(...r.arrivals) === 0);
});

test('marks a few pixels off fail, while they move and on a page at rest', () => {
  const r = run((n, y, i) => (i > 5 && i < 45 ? y + 6 : y));
  assert.deepEqual(failed(r), [ERROR]);
  assert.equal(Math.max(...r.errs), 6);
  assert.ok(failed(run((n, y) => y + 5)).includes(ERROR), 'always off by 5 px is not taken for the drawing');
});

test('marks two pictures late fail by as much as the page moved meanwhile', () => {
  const r = run((n, y, i, at) => y + at - where(Math.max(0, i - 2)));
  assert.ok(failed(r).includes(ERROR));
  assert.equal(Math.max(...r.errs), 30);
});

test('a whole row late reads as 40 px off with scam marks beside honest rows, not as right', () => {
  const r = run((n, y, i) => (i > 10 && i < 30 ? y + 40 : y));
  assert.equal(Math.max(...r.errs), 40);
  assert.ok(failed(r).includes(WRONG));
});

test('marks that step aside while the page moves fail', () => {
  const r = run((n, y, i) => (i > 6 && i < 50 ? null : y));
  assert.ok(failed(r).includes(GONE));
  assert.equal(r.missingMs, 43 * STEP);
  assert.deepEqual(failed(run((n, y, i) => (i === 20 && n === 5 ? null : y))), [], 'one mark gone for one picture is not seen');
});

test('one mark over the bar fails, and only that rule', () => {
  assert.deepEqual(failed(run(null, { clip: false })), [OVER]);
});

test('a mark taken away once its row is half under the bar fails', () => {
  assert.deepEqual(failed(run((n, y) => (y < BAR + 11 ? null : y))), [REMOVED]);
});

test('a mark that jumps back while the page goes on fails', () => {
  assert.ok(failed(run((n, y, i) => (i === 20 ? y + 20 : y))).includes(AGAINST));
});

test('new rows without a mark for long fail, however the recording ends', () => {
  const late = LIMITS.arrivalMs + 100;
  const first = (n) => { for (let i = 0; i < 60; i++) if (BAR + n * 40 + 20 - where(i) < H - 14) return i; return 60; };
  assert.deepEqual(failed(run((n, y, i) => ((i - first(n)) * STEP < late && first(n) > 0 ? null : y))), [LATE, BARE], 'the last of them stay so on the recording\'s last picture');
  const never = run((n, y) => (n === 20 ? null : y));
  assert.deepEqual(failed(never), [LATE, BARE]);
  assert.equal(never.never, 1);
});

test('a row in full view without its mark for a second after a scroll has ended fails, a scam told apart', () => {
  assert.deepEqual(failed(run((n, y) => (n === 22 ? null : y))), [LATE, BARE]);
  const scams = run((n, y) => (n === 22 ? null : y)).bare, honest = run((n, y) => (n === 20 ? null : y)).bare;
  assert.deepEqual([scams.scams.some((ms) => ms > 1200), scams.rows.some(Boolean), honest.scams.some(Boolean), honest.rows.some((ms) => ms > 1200)], [true, false, false, true]);
  // Marked while the page moved, and let go when it stood.
  assert.deepEqual(failed(run((n, y, i) => (n === 18 && i >= 45 ? null : y))), [GONE, BARE]);
  assert.deepEqual([...run().bare.scams, ...run().bare.rows].filter(Boolean), []);
});

test('an inbox where only warnings are drawn is judged by its scams, and a tick beside a scam its list cannot tell fails', () => {
  const bad = (n) => [1, 4, 7, 11, 15, 20].includes(glueMessage(n, 25)), quiet = Array.from({ length: 25 }, (_, n) => n).find((n) => glueMessage(n, 25) === 24);
  const judged = (draw) => {
    const read = (i) => readFrame(picture(where(i), (n, y) => draw(n, y, i), { tile: bad }), W, H, page);
    const stills = [0, 200, 400, 600].map((at) => readFrame(picture(at, (n, y) => draw(n, y, 59), { tile: bad }), W, H, page));
    const { kinds, rest } = learn(stills), owed = owing(stills, kinds);
    return judge(Array.from({ length: 60 }, (_, i) => ({ i, t: i * STEP, f: read(i) })), 60 * STEP + 1000, kinds, rest, undefined, owed, silent);
  };
  const r = judged((n, y) => (bad(n) ? y : null));
  assert.deepEqual([r.missingMs <= LIMITS.missingMs, r.never, r.ticked, r.wrong], [true, 0, 0, 0], 'honest rows without a mark are not missing one');
  assert.ok(judged((n, y, i) => (bad(n) && !(i > 6 && i < 50) ? y : null)).missingMs > LIMITS.missingMs, 'a warning that goes away still is');
  assert.equal(silent(quiet), true);
  assert.ok(judged((n, y) => (bad(n) || n === quiet ? y : null)).ticked > 0);
});

test('the bench inbox looks like itself nowhere else in the list, so marks a whole number of rows off are seen', () => {
  for (const [size, scam] of [[25, (m) => [1, 4, 7, 11, 15, 20].includes(m)], [36, (m) => m % 2 === 1]]) {
    const rows = Array.from({ length: 200 }, (_, n) => glueMessage(n, size));
    assert.equal(new Set(rows.slice(0, size)).size, size, 'every message once a round');
    for (let by = 1; by < 60; by++) {
      let hidden = 0, all = 0;
      for (let n = 0; n + by + 14 <= 200; n++) {
        const seen = rows.slice(n, n + 14), other = rows.slice(n + by, n + by + 14);
        assert.ok(seen.filter((m, i) => m === other[i]).length < 8, `${by} rows on, row ${n} looks the same`);
        all++; if (!seen.some((m, i) => scam(m) && !scam(other[i]))) hidden++;
      }
      assert.ok(hidden / all < 0.1, `marks ${by} rows off are all beside scams in ${hidden} of ${all} places`);
    }
  }
});

test('a recording that proves nothing is a failure, not a pass', () => {
  assert.equal(judge([{ i: 0, t: 0, f: null }], 100, new Map(), {}).problem, 'the page was never seen');
  const still = [0, 1].map((i) => ({ i, t: i * STEP, f: readFrame(picture(0), W, H, page) }));
  assert.equal(judge(still, 100, new Map(), {}).problem, 'the page did not move');
  assert.deepEqual(failed(run(() => null)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 'no marks at all: nothing passes');
});

test('a browser that gives no answer for two seconds has a line of its own, and fails the run only for a bare scam', () => {
  const [b, ...more] = blocks('B slow 9000.0 follow 5000 ms\nB slow 11000.0 find 1500 ms\r\nB slow 12000.5 due 900 ms\nB slow 20000.0 find 1900 ms\n');
  assert.deepEqual([b.from, b.till, b.parts, more.length], [9500, 12000.5, ['find', 'due'], 0], 'waiting is not counted, nor a call of 1.9 s');
  const told = (r, page, began) => verdicts([{ page, name: 'm', r, began, end: 2000 }], [b]);
  const fails = (l) => l.filter((x) => x.startsWith('FAIL')).length;
  const late = run(), scamBare = run(), wrong = run();
  late.missingMs = 1500; late.bare.rows.push(1500);
  scamBare.bare.scams.push(1500); wrong.wrong = 1;
  assert.equal(fails(told(late, 'p', 10000)), 0);
  assert.match(told(late, 'p', 10000).pop(), /^BLOCKED .* no answer for 2\.5 s \(find, due\): p, m: .*longest 1500 ms/);
  assert.equal(fails(told(late, 'p', 13000)), 2, 'late marks with no block in the recording are faults as before');
  assert.match(told(late, 'p', 13000).pop(), /^BLOCKED .* between two recordings/);
  assert.match(told(scamBare, 'p', 10000).pop(), /^FAIL the browser gave/);
  assert.equal(fails(told(wrong, 'p', 10000)), 1, 'a mark in a wrong place is a fault all the same');
  const early = told(scamBare, 'results, first minute, Firefox', 10000).concat(told(wrong, 'results, first minute, Firefox', 13000));
  assert.ok(!fails(early) && early.some((l) => l.startsWith('REPORT')), 'the first minute only reports');
});

test('a recording on disk is judged end to end, with its contact sheet', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glue-'));
  const said = [];
  t.mock.method(console, 'log', (s) => said.push(String(s)));
  const code = process.exitCode;
  try {
    const save = (name, pics) => {
      fs.writeFileSync(path.join(dir, `${name}.json`), '\ufeff' + JSON.stringify({ page: 'inbox', name, w: W, h: H, seen: pics.map((_, i) => [i * STEP, i]).concat([[60 * STEP + 1000, 59]]) }));
      fs.writeFileSync(path.join(dir, `${name}.bgra.gz`), zlib.gzipSync(Buffer.concat(pics), { level: 1 }));
    };
    save('good', record((n, y) => (silent(n) ? null : y)));
    main(dir, dir);
    assert.ok(!said.join('\n').includes('FAIL'), said.join('\n'));
    save('bad', record((n, y, i) => (silent(n) ? null : i > 10 && i < 30 ? y + 9 : y)));
    process.exitCode = code;
    main(dir, dir);
    assert.equal(process.exitCode, 1);
    assert.match(said.join('\n'), /FAIL inbox: marks on their links .*: bad 0\/9\/9 px|FAIL inbox: marks on their links .*: bad 9\/9\/9 px/);
    const p = unpng(path.join(dir, 'worst-inbox.png'));
    assert.ok(p.w >= W && p.h >= H);
    const bytes = Buffer.from([1, 2, 3, 4, 5, 6]);
    fs.writeFileSync(path.join(dir, 'x.png'), png(bytes, 2, 1));
    assert.deepEqual(unpng(path.join(dir, 'x.png')).px, bytes);
  } finally { process.exitCode = code; fs.rmSync(dir, { recursive: true, force: true }); }
});
