'use strict';
/**
 * Where the marks are drawn while the page scrolls (desktop/src/pages/scroll-model.js), against a page that moves the way
 * Chromium moves one: the published wheel curve, re-aimed at each notch, shown a frame at a time and seen by the
 * follower 16 or 32 ms apart.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const ScrollModel = require('../desktop/src/pages/scroll-model.js');
const { chromium, FRAME } = require('./overlay-sandbox');

/** Runs a scroll; answers each frame's { t, drawn, page } with the page as it is when that frame shows. */
function scroll(m, page, { notches = [], px = -100, look = 16, end = 1500, from = 0, watched = true, within } = {}) {
  const shown = (t) => page(Math.floor(t / FRAME) * FRAME);
  const due = notches.map((n) => [n + 1, () => m.wheel(from + n, px, within)]);
  let last = 0, going = false;
  for (let t = 5; watched && t < end; t += look) { const y = shown(t); if (y !== last || going) due.push([t + 3, () => m.sample(from + t, y)]); going = y !== last; last = y; }
  due.sort((a, b) => a[0] - b[0]);
  const rows = [];
  for (let k = 0; k * FRAME < end; k++) { const t = k * FRAME; while (due.length && due[0][0] <= t) due.shift()[1](); rows.push({ t, drawn: m.at(from + t), page: shown(t + 25) }); }
  return rows;
}
const errors = (rows) => rows.map((r) => Math.abs(r.drawn - r.page)).filter((e, i) => e || rows[i].page !== (rows[i - 1] || rows[i]).page).sort((a, b) => a - b);
const middle = (a) => a[a.length >> 1] || 0;
const back = (rows, dir = -1) => rows.reduce((n, r, i) => n + (i && (r.drawn - rows[i - 1].drawn) * dir < -0.01 ? 1 : 0), 0);
const every = (n, gap) => Array.from({ length: n }, (_, i) => 10 + i * gap);

test('the browser\'s wheel curve: half way at half time, 200 ms for a notch, 100 ms from 480 px', () => {
  const m = ScrollModel({ lead: 0 });
  m.wheel(0, -100);
  const d = m.state().delay;
  assert.ok(Math.abs(m.at(d + 100) + 50) < 0.1);
  assert.equal(m.at(d + 200), -100);
  assert.deepEqual([100, 120, 300, 480, 2000].map((px) => Math.round(ScrollModel.duration(px))), [200, 200, 150, 100, 100]);
});

test('scrolling by wheel, the marks stay with the page and never turn back', () => {
  for (const look of [16, 32]) for (const late of [16, 32, 48]) for (const [name, notches, most] of [['one notch', [10], 4], ['four slow notches', every(4, 500), 4], ['four quick notches', every(4, 150), 4], ['fourteen fast notches', every(14, 45), 9]]) {
    const m = ScrollModel(), page = chromium(notches, -100, late), end = notches[notches.length - 1] + 900;
    // The first scroll teaches it how long this browser takes to show a notch.
    for (let i = 0; i < 3; i++) {
      m.jump(0);
      const rows = scroll(m, page, { notches, look, end, from: i * 1e5 }), what = `${name}, seen every ${look} ms, shown after ${late}, scroll ${i + 1}`;
      assert.equal(back(rows), 0, `${what}: turned back`);
      assert.equal(rows[rows.length - 1].drawn, -100 * notches.length, `${what}: the end`);
      if (i === 2) assert.ok(middle(errors(rows)) <= most, `${what}: ${middle(errors(rows)).toFixed(1)} px off in the middle case`);
    }
  }
});

test('a page that scrolls without animation, or moves another distance, is learned from its own pixels', () => {
  const m = ScrollModel();
  const step = (notches, px, late) => (t) => px * notches.filter((n) => n + late <= t).length;
  scroll(m, step(every(3, 400), -100, 30), { notches: every(3, 400), end: 2000 });
  assert.equal(m.state().jumps, true);
  m.jump(0);
  const rows = scroll(m, step([10], -100, 30), { notches: [10], from: 1e5 });
  assert.ok(rows.every((r) => r.drawn === 0 || r.drawn === -100), 'and then its marks jump with it, in one frame');
  // Google in run 51490622530: each notch shown whole, after 52, 11, 41 and 41 ms. No step is counted twice.
  const google = ScrollModel(), waits = [52, 11, 41, 41], turns = [5, 144, 305, 433];
  const shown = scroll(google, (t) => -100 * turns.filter((n, i) => n + waits[i] <= t).length, { notches: turns });
  assert.equal(back(shown), 0);
  assert.ok(shown.every((r) => r.drawn >= -100 * turns.filter((n) => n <= r.t + 25).length), 'never past the notches turned');
  // Firefox moves 53 px where 100 were expected.
  const other = ScrollModel(), seen = scroll(other, chromium([10], -53, 30), { notches: [10] });
  assert.equal(seen[seen.length - 1].drawn, -53);
});

test('a page that never moved gets its marks back, and one that moves by itself is followed by its speed', () => {
  const m = ScrollModel();
  m.wheel(0, -100); m.at(100);
  assert.equal(m.scroll().moved, false);
  m.veto();
  for (let t = 116; t < 800; t += 16) m.at(t);
  assert.equal(m.at(800), 0);
  // A finger lifted from a touchpad: no wheel, only the pixels.
  const glide = (t) => (t < 100 ? 0 : -Math.round(900 * (1 - Math.exp(-(t - 100) / 250))));
  const rows = scroll(ScrollModel(), glide, { end: 1500 });
  assert.ok(middle(errors(rows)) <= 3, `${middle(errors(rows))} px`);
  // A dragged scrollbar let go: what was drawn ahead comes back, and it is never far.
  const drag = scroll(ScrollModel(), (t) => (t < 100 ? 0 : -Math.round(Math.min(600, (t - 100) * 0.8))), { end: 1500 });
  assert.ok(Math.max(...drag.map((r) => r.page - r.drawn)) <= 16);
  assert.equal(drag[drag.length - 1].drawn, -600);
});

test('the marks stop where the page ends, on the browser\'s own way there', () => {
  const m = ScrollModel();
  const rows = scroll(m, chromium([10], -70, 32), { notches: [10, 60, 110], within: (y) => Math.max(-70, y) });
  assert.ok(Math.abs(Math.min(...rows.map((r) => r.drawn)) + 70) < 1);
  assert.equal(rows[rows.length - 1].drawn, -70);
});

test('down, then back up before the page has stopped: the marks end where the page does (run 51660024408: 65 px off, and a slide back)', () => {
  const m = new ScrollModel({});
  const down = [0, 45, 94, 141, 190, 238], up = [286, 336, 384, 431, 481];
  const wheel = [...down.map((t) => [t, -100]), ...up.map((t) => [t, 100])];
  // The page as recorded: 500 px down, then 400 up; each copy of it says where it was 30 ms before.
  const page = (t) => (t < 40 ? 0 : t < 400 ? -500 * Math.min(1, (t - 40) / 330) : -500 + 400 * Math.min(1, (t - 400) / 270));
  let drawn = 0;
  const late = [];
  for (let t = 0; t < 1100; t += 4) {
    for (const [at, px] of wheel) if (at >= t && at < t + 4) m.wheel(at, px);
    if (t % 32 === 0) m.sample(t, page(t));
    if (t % 16 === 0) { drawn = m.at(t); if (t > 760) late.push(Math.round(drawn + 100)); }
  }
  assert.ok(late.every((e) => Math.abs(e) <= 12), late.join(' '));
  assert.equal(late[late.length - 1], 0);
});

test('turning back: a copy made on the way down does not throw the marks up (runs 51662775406 and 51662786078: 61 px off for 100 ms)', () => {
  const m = new ScrollModel({});
  // The run's own notches and copies, one after the other; the page stood at -500 before it turned.
  const notch = [[0, -100], [46, -100], [92, -100], [138, -100], [185, -100], [234, -100], [281, 100], [328, 100]];
  const seen = [[40, -1], [72, -21], [104, -48], [136, -88], [169, -142], [200, -210], [232, -285], [265, -363], [296, -439], [345, -500]];
  const page = (t) => { let y = 0; for (const [at, v] of seen) if (at <= t) y = v; return y; };
  for (let t = 0; t <= 344; t += 8) {
    for (const [at, px] of notch) if (at > t - 8 && at <= t) m.wheel(at, px);
    for (const [at, y] of seen) if (at > t - 8 && at <= t) m.sample(at, y);
    if (t > 296 && t % 16 === 0) assert.ok(m.at(t) <= page(t) - 10, `${t} ms: ${m.at(t)}, ahead of the copy on the way down`);
    else if (t % 16 === 0) m.at(t);
  }
  assert.ok(m.at(344) <= -480, `the page stands at -500, the marks at ${m.at(344)}`);
});
