'use strict';
/**
 * Where the marks are drawn while the page scrolls (desktop/src/pages/scroll-model.js), against a page that moves the way
 * Chromium moves one: the published wheel curve, re-aimed at each notch, shown a frame at a time and seen by the
 * follower 16 or 32 ms apart.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const ScrollModel = require('../desktop/src/pages/scroll-model.js');
const overlaySandbox = require('./overlay-sandbox');
const { chromium, firefox, FRAME } = overlaySandbox;

// A frame of the marks is on the screen SHOWN after its time. The page it then lies on is LATER further than its last picture
// on this grid of 60 a second: the marks were that far behind in runs 52027145400, 52029095870 and 52029110534.
const SHOWN = 30, LATER = 5;
/** Runs a scroll; answers each frame's { t, drawn, page } with the page as it is when that frame shows. */
function scroll(m, page, { notches = [], px = -100, look = 16, end = 1500, from = 0, watched = true, within, frame: FRAME = 1000 / 60 } = {}) {
  const shown = (t, on = 0) => page(Math.floor((t - on) / FRAME) * FRAME + on);
  const due = notches.map((n) => [n + 1, () => m.wheel(from + n, px, within)]);
  let last = 0, going = false;
  for (let t = 5; watched && t < end; t += look) { const y = shown(t); if (y !== last || going) due.push([t + 3, () => m.sample(from + t, y)]); going = y !== last; last = y; }
  due.sort((a, b) => a[0] - b[0]);
  const rows = [];
  for (let k = 0; k * FRAME < end; k++) { const t = k * FRAME; while (due.length && due[0][0] <= t) due.shift()[1](); rows.push({ t, drawn: m.at(from + t), page: shown(t + SHOWN, LATER) }); }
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

test('Firefox has a curve of its own: the marks stay with its page at 60 and at 144 pictures a second', () => {
  const off = (browser, frame, notches, late) => {
    const m = ScrollModel({ browser }), page = firefox(notches, -114, late), end = notches[notches.length - 1] + 900;
    let rows;
    // How late the page follows is learned from the first scrolls.
    for (let i = 0; i < 3; i++) { m.jump(0); rows = scroll(m, page, { notches, px: -114, look: 32, end, from: i * 1e5, frame }); assert.equal(back(rows), 0, 'turned back'); }
    assert.equal(rows[rows.length - 1].drawn, -114 * notches.length);
    return middle(errors(rows));
  };
  for (const frame of [1000 / 60, 1000 / 144]) for (const [name, notches, most] of [['one notch', [10], 2], ['slow', every(4, 500), 2], ['quick', every(4, 150), 2.5], ['fast', every(14, 45), 8]]) {
    for (const late of [34, 66]) {
      const own = off('firefox', frame, notches, late);
      assert.ok(own <= most, `${name}, ${late} ms after the wheel, ${frame.toFixed(1)} ms a picture: ${own.toFixed(1)} px off in the middle case`);
    }
  }
});

test('Firefox shows the first notch of a scroll late: the marks do not leave before its page', () => {
  const m = ScrollModel({ browser: 'firefox' }), notches = every(3, 700);
  const rows = scroll(m, firefox(notches, -114, 66), { notches, px: -114, look: 32, end: 2600 });
  const ahead = Math.max(...rows.map((r) => r.page - r.drawn));
  assert.ok(ahead <= 16, `${ahead.toFixed(0)} px ahead (25 to 60 in runs 52034895320 and 52029110534)`);
});

// Scrolls of the real Firefox, as recorded on GitHub's desktop: when the wheel turned and how many notches, when the follower
// looked, when each picture was shown and how far the page was then. Every single notch of the first eight runs of a set of
// sixteen, and the slow notches and the scrolls after a rest of its first two.
const recorded = require('./firefox-scrolls.json');
const last = (r) => r.shown[r.shown.length - 1], notch = (r) => last(r)[1] / r.turns.reduce((n, t) => n + t[1], 0);
/** The marks of a freshly started app over a recorded scroll: how far ahead of the page they are in each of its pictures. */
function over(r, m = ScrollModel({ browser: 'firefox' }), from = 0, each = () => {}) {
  const page = (t) => (r.shown.filter((p) => p[0] <= t).pop() || [0, 0])[1], ahead = [];
  const due = [...r.turns.map(([t, n]) => [t + 3, () => m.wheel(from + t, n * notch(r))]), ...r.looks.map((t) => [t + 5, () => m.sample(from + t, page(t))])].sort((a, b) => a[0] - b[0]);
  for (let t = 0; t <= last(r)[0]; t += FRAME) {
    while (due.length && due[0][0] <= t) due.shift()[1]();
    const drawn = m.at(from + t); if (t > r.turns[0][0] + FRAME) each();
    for (const p of r.shown) if (p[0] >= t && p[0] < t + FRAME) ahead.push((drawn - p[1]) * Math.sign(r.turns[0][1]));
  }
  return ahead;
}
const ranked = (a) => a.sort((x, y) => x - y);

test('Firefox as recorded: the stand-in the other tests use scrolls as it does', () => {
  const off = recorded.map((r) => { const page = firefox(r.turns.map((t) => t[0]), notch(r) * r.turns[0][1], 36); return middle(ranked(r.shown.map((p) => Math.abs(page(p[0]) - p[1])))); });
  assert.ok(Math.max(...off) <= 3, `${off.join(' ')} px off in the middle case of each`);
});

test('Firefox as recorded: it eases in from rest too, and the marks stay with its page', () => {
  const off = middle(ranked(recorded.map((r) => middle(ranked(over(r).map(Math.abs))))));
  assert.ok(off <= 2.8, `${off.toFixed(1)} px off in the middle case`);
});

test('Firefox as recorded: the first scroll of all begins with the page, neither before it nor after', () => {
  const starts = recorded.filter((r) => r.name === 'one notch').map((r) => over(r).slice(0, 3).reduce((a, e) => a + e / 3, 0));
  const off = middle(ranked(starts));
  assert.ok(starts.length >= 20 && Math.abs(off) <= 3.2, `${off.toFixed(1)} px ahead in its first three pictures`);
});

test('Firefox as recorded: single copies do not move the time its page takes', () => {
  const app = ScrollModel({ browser: 'firefox' });   // one app over all of them, a minute apart
  const by = recorded.map((r, i) => { const seen = []; app.jump(0); over(r, app, i * 6e4, () => seen.push(app.state().delay)); return Math.max(...seen) - Math.min(...seen); });
  assert.ok(middle(ranked(by)) <= 5, `by ${middle(by).toFixed(0)} ms in the middle one of these scrolls`);
});

test('an inbox that Firefox scrolls too fast to say which row is which has no marks until it slows down', () => {
  const during = (browser, row, apart, n = 8) => {
    const o = overlaySandbox(), seen = [];
    o.send('overlay:watching', { browser });
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28, row }], ends: '11' });
    const turns = every(n, apart);
    o.run(turns[n - 1] + 500, (t) => { for (const x of turns) if (t >= x && t < x + 16) o.send('overlay:wheel', { delta: -120, t: x }); }, () => seen.push(o.tooFast()));
    assert.equal(seen.pop(), false, 'and they are back when it stands');
    return seen.includes(true);
  };
  assert.deepEqual([during('firefox', true, 40), during('firefox', true, 400), during('firefox', false, 40), during('msedge', true, 40)], [true, false, false, false]);
});

test('how far a notch goes is learned for each page and browser, from its first scroll', () => {
  const o = overlaySandbox({ trace: true });
  let from = 0;
  const visit = (browser, host, px) => {
    o.send('overlay:watching', { browser });
    o.send('overlay:page', { host, search: true });
    o.send('overlay:marks', { epoch: from + 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends: '11' });
    const start = from += 2000, page = (t) => firefox([start], px, 34)(t);
    let last = 0;
    o.run(start + 1000, (t) => {
      if (t >= start && t < start + 16) o.send('overlay:wheel', { delta: -120, t: start });
      if (t > start && page(t) !== last) { o.send('overlay:px', { dy: page(t) - last, p: page(t), t }); last = page(t); }
    });
    return Number(o.log.filter((l) => l.startsWith('W ')).pop().split(' ')[3]);
  };
  assert.deepEqual([visit('firefox', 'a.example', -114), visit('firefox', 'a.example', -114)], [100, 114]);
  visit('firefox', 'b.example', -102); visit('msedge', 'a.example', -100);
  assert.deepEqual([visit('firefox', 'a.example', -114), visit('firefox', 'b.example', -102), visit('msedge', 'a.example', -100)], [114, 102, 100]);
  // One scroll that says something far off changes nothing; a wheel set to twice the lines is followed after two scrolls.
  assert.deepEqual([visit('firefox', 'a.example', -300), visit('firefox', 'a.example', -114), visit('firefox', 'a.example', -114)], [114, 114, 114]);
});

test('a wheel set to other lines is followed after two scrolls, one odd scroll never', () => {
  const o = overlaySandbox({ trace: true });
  let from = 0, end = 0;
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends: '11' });
  const turn = (px) => {
    const start = from += 2000, page = firefox([start], px, 34), at = end;
    let last = 0;
    o.run(start + 1000, (t) => {
      if (t >= start && t < start + 16) o.send('overlay:wheel', { delta: -120, t: start });
      if (t > start && page(t) !== last) { o.send('overlay:px', { dy: page(t) - last, p: at + page(t), t }); last = page(t); }
    });
    end += last;
    return Number(o.log.filter((l) => l.startsWith('W ')).pop().split(' ')[3]);
  };
  assert.deepEqual([-114, -114, -300, -114, -228, -228, -228].map(turn), [100, 114, 114, 114, 114, 114, 228]);
});

test('an inbox outside Firefox keeps its notch for other pages only once two scrolls agree', () => {
  const kept = {}, o = overlaySandbox({ kept }), key = 'sentinel.perNotch.msedge';
  o.send('overlay:watching', { browser: 'msedge' });
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28, row: true }], ends: '11' });
  let from = 0, end = 0;
  const after = (px) => {
    const start = from += 2000, page = firefox([start], px, 34), at = end;
    let last = 0;
    o.run(start + 1000, (t) => {
      if (t >= start && t < start + 16) o.send('overlay:wheel', { delta: -120, t: start });
      if (t > start && page(t) !== last) { o.send('overlay:px', { dy: page(t) - last, p: at + page(t), t }); last = page(t); }
    });
    end += last;
    return kept[key];
  };
  assert.deepEqual([-160, -100, -100, -160].map(after), [undefined, undefined, '100', '100']);
});

test('the overlay follows each browser on its own curve', () => {
  const at = (...browsers) => {
    const o = overlaySandbox(), last = browsers[browsers.length - 1] === 'msedge' ? 80 : 118;
    for (const browser of browsers) o.send('overlay:watching', { browser });
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends: '11' });
    return o.run(last, (t) => { if (t === 16) o.send('overlay:wheel', { delta: -120, t }); }).pop();
  };
  // As far into a notch of 100 px, which Firefox shows 38 ms later: it eases in less than Chromium.
  assert.ok(at('firefox') < at('msedge') - 10, `${at('firefox')} and ${at('msedge')}`);
  assert.equal(at('librewolf'), at('firefox'));
  assert.equal(at('firefox', 'msedge'), at('msedge'));
});

test('Firefox without smooth scrolling: the time to its first notch is learned, and single notches hide no inbox marks', () => {
  const m = ScrollModel({ browser: 'firefox' });
  const page = (notches) => (t) => -114 * notches.filter((n) => n + 30 <= t).length;
  const turns = every(4, 700);
  scroll(m, page(turns), { notches: turns, px: -114, end: 3200 });
  assert.equal(m.state().jumps, true);
  m.jump(0); m.wheel(1e5, -114);
  // 30 ms, and at most a picture and a look at it more.
  assert.ok(m.state().delay >= 30 && m.state().delay <= 58, `${m.state().delay} ms, 60 when nothing was learned`);
  const pace = (apart) => { const q = ScrollModel({ browser: 'firefox', jumps: true }); let most = 0; for (let t = 0; t < 1200; t += 16) { for (const n of every(5, apart)) if (n >= t && n < t + 16) q.wheel(n, -114); q.at(t); most = Math.max(most, q.pace(t)); } return most; };
  assert.ok(pace(200) < 1.5, `${pace(200)} px a ms`);
  assert.ok(pace(35) > 1.5, 'a fast burst is still fast');
});

test('an inbox outside Firefox takes half of each scroll into its notch, the first and a far one too (as in 1.23.5)', () => {
  const learned = (browser, row) => {
    const o = overlaySandbox({ trace: true });
    let from = 0, end = 0;
    o.send('overlay:watching', { browser });
    o.send('overlay:page', { host: 'a.example', search: !row });
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28, row }], ends: '11' });
    return [-120, -200, -200, -200].map((px) => {
      const start = from += 2000, page = chromium([start], px, 34), at = end;
      let last = 0;
      o.run(start + 1000, (t) => {
        if (t >= start && t < start + 16) o.send('overlay:wheel', { delta: -120, t: start });
        if (t > start && page(t) !== last) { o.send('overlay:px', { dy: page(t) - last, p: at + page(t), t }); last = page(t); }
      });
      end += last;
      return Number(o.log.filter((l) => l.startsWith('W ')).pop().split(' ')[3]);
    });
  };
  assert.deepEqual(learned('msedge', true), [100, 110, 155, 178]);
  assert.deepEqual(learned('msedge', false), [100, 120, 120, 200]);
});

test('a scroll whose end nobody saw teaches no notch', () => {
  const learned = (silent) => {
    const o = overlaySandbox({ trace: true });
    o.send('overlay:watching', { browser: 'msedge' });
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28, row: true }], ends: '11' });
    const turns = every(6, 60), page = chromium(turns, -100, 34);
    let last = 0;
    o.run(2500, (t) => {
      if (turns.some((n) => n >= t && n < t + 16) || t === 2000) o.send('overlay:wheel', { delta: -120, t });
      if ((!silent || t < 260) && t < 1900 && page(t) !== last) { o.send('overlay:px', { dy: page(t) - last, p: page(t), t }); last = page(t); }
    });
    return Number(o.log.filter((l) => l.startsWith('W ')).pop().split(' ')[3]);
  };
  assert.equal(learned(false), 100);
  // The reader stood still from the fifth notch on (650 ms in an end-to-end run): the way seen until then is not six notches'.
  assert.equal(learned(true), 100);
});

test('outside Firefox an inbox is drawn 5 ms less far ahead than results (as in 1.23.5)', () => {
  const at = (browser, row, until) => {
    const o = overlaySandbox();
    o.send('overlay:watching', { browser });
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28, row }], ends: '11' });
    return o.run(until, (t) => { if (t === 16) o.send('overlay:wheel', { delta: -480, t }); }).pop();
  };
  assert.ok(at('msedge', true, 96) > at('msedge', false, 96) + 5, `${at('msedge', true, 96)} and ${at('msedge', false, 96)}`);
  assert.equal(at('firefox', true, 96), at('firefox', false, 96));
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
  assert.ok(shown.every((r) => r.drawn >= -100 * turns.filter((n) => n <= r.t + SHOWN).length), 'never past the notches turned');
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

// A page 60 times a second that follows a pointer `late` ms after it, looked at every 31 ms; each copy is `old` ms behind
// the screen, as measured in the drags of runs 51677008167 and 51677020618 (15 to 22 ms). pull(t): where the pointer is; page(y): where that puts the page.
function pullAlong(m, pull, page, { end, held = end, late = 30, old = 16, x = () => 0 }) {
  const events = [], rows = [], at = (t) => Math.round(page(pull(t - late), t)), shown = (t, on = 0) => at(Math.floor((t - on) / FRAME) * FRAME + on);
  for (let t = 0; t <= held; t += 8) events.push([t + 1, () => m.grab(t, x(t), Math.round(pull(t)))]);
  events.push([held + 2, () => m.release(held)]);
  let last = 0, going = false;
  for (let t = 5; t < end + 500; t += 31) { const y = shown(t - old); if (y !== last || going) events.push([t + 3, () => m.sample(t, y)]); going = y !== last; last = y; }
  events.sort((a, b) => a[0] - b[0]);
  for (let t = 0; t < end + 500; t += FRAME) { while (events.length && events[0][0] <= t) events.shift()[1](); rows.push({ t, drawn: m.at(t), page: shown(t + SHOWN, LATER) }); }
  return rows;
}
const hand = (t) => (t < 0 ? 0 : t > 1200 ? 120 : 60 * (1 - Math.cos(t / 1200 * Math.PI)));

test('a dragged scrollbar: the marks follow the pointer once its first copies say how far it moves the page', () => {
  const rows = pullAlong(ScrollModel(), hand, (y) => -15 * Math.round(y), { end: 1200 });
  const going = rows.filter((r) => r.t > 350 && r.t < 1200).map((r) => Math.abs(r.drawn - r.page)).sort((a, b) => a - b);
  assert.ok(middle(going) <= 10, `${middle(going)} px off in the middle case (44 px in runs 51667679367 and 51667690883)`);
  assert.ok(rows.filter((r) => r.t > 1400).every((r) => r.drawn === -1800), 'and it ends where the page does');
});

test('a dragged scrollbar: a read in the middle, and a page that hangs for a moment, do not lose the pointer (runs 51671347713 and 51671358068)', () => {
  // The marks were drawn 16 px past the last copy for the rest of the drag: the pointer no longer counted.
  const off = (page, opts, read) => {
    const m = ScrollModel(), sample = m.sample;
    m.sample = (t, y) => { sample(t, y); if (read && t > read) { read = 0; m.rest(y); } };
    const rows = pullAlong(m, hand, page, { end: 1200, ...opts });
    return middle(rows.filter((r) => r.t > 500 && r.t < 1200).map((r) => Math.abs(r.drawn - r.page)).sort((a, b) => a - b));
  };
  const along = (y) => -15 * Math.round(y);
  assert.ok(off(along, {}, 200) <= 12, `read at 200 ms: ${off(along, {}, 200)}`);
  const hangs = (y, t) => along(t < 300 || t > 380 ? y : hand(270));
  assert.ok(off(hangs, {}) <= 12, `hung at 300 ms: ${off(hangs, {})}`);
  assert.ok(off(hangs, { late: 26 }) <= 12, `and where the ratio stopped fitting for a while: ${off(hangs, { late: 26 })}`);
});

test('a held button that is no scrollbar moves nothing: selected text, a pointer that strays, a page at its end', () => {
  // Selecting text down to the edge of the page, which then scrolls at its own pace: drawn as without the pointer.
  const alone = (page, pull, opts) => { const m = ScrollModel(); m.grab = m.release = () => {}; return pullAlong(m, pull, page, opts).map((r) => r.drawn); };
  const select = (y, t) => (t < 600 ? 0 : -(t - 600) * 0.4);
  const steady = (t) => Math.max(0, t) * 0.4;
  assert.deepEqual(pullAlong(ScrollModel(), steady, select, { end: 1200 }).map((r) => r.drawn), alone(select, steady, { end: 1200 }));
  // Too far to the side: Windows puts the page back where it was.
  const back = (y, t) => (t < 632 ? -15 * Math.round(y) : 0);
  assert.equal(pullAlong(ScrollModel(), hand, back, { end: 1200, x: (t) => (t > 600 ? 150 : 0) }).filter((r) => r.t > 720).every((r) => r.drawn === 0), true);
  // The page is at its end and the pointer goes on.
  const ends = pullAlong(ScrollModel(), hand, (y) => Math.max(-600, -15 * Math.round(y)), { end: 1200 });
  assert.ok(ends.filter((r) => r.page === -600 && Math.abs(r.drawn + 600) > 20).length <= 6);
  assert.ok(ends.filter((r) => r.t > 800).every((r) => r.drawn === -600));
});
