'use strict';
// How long do marks wait when a page opens? Judged from pictures of the screen (scripts/live-glue.ps1, mode "open") and the
// app's own trace, on the test desktop only. Every mark is known from the last picture, when the page has been at rest for
// seconds: a picture has it once its own pixels are there, so the sweep's line and tint are never taken for a mark.
//   places    the app sent the overlay the marks' places (L in frames.txt)
//   verdicts  the last of them had its verdict
//   seen      the first picture with the mark
//   away      how long after "places" it could not be seen, all together; hidden: the part of it in which the overlay had
//             told all marks to step aside (H)
// Usage: node scripts/open-check.js <folder with glue/ and frames.txt>
const fs = require('fs');
const path = require('path');
const G = require('./glue-check.js');

const NEAR = 60;        // a pixel is the mark's own when no colour of it is further off than this
const THERE = 0.7;      // so much of the mark's ink has to be there
const FAR = 60;         // how far from its row a mark is looked for while the page scrolls
const ink = (px, i) => 255 - Math.min(px[i], px[i + 1], px[i + 2]);
const pct = (list, p) => { if (!list.length) return NaN; const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]; };

/** Each row's mark in a picture at rest: its pixels, as [x, y from the row's middle, blue, green, red]. */
function stencils(px, w, f, page) {
  const out = new Map();
  for (const r of f.rows) {
    if (!r.full) continue;
    const m = f.marks.find((o) => !o.cut && o.cls !== 'pending' && Math.abs(o.y - r.y) <= 6);
    if (!m) continue;
    const dots = [];
    for (let y = m.top; y < m.bottom; y++) for (let x = page.lane[0]; x < page.lane[1]; x++) { const i = (y * w + x) * 4; if (ink(px, i) > 90) dots.push([x, y - Math.round(r.y), px[i], px[i + 1], px[i + 2]]); }
    if (dots.length >= 12) out.set(r.id, { cls: m.cls, dots });
  }
  return out;
}
/** How much of a mark is in the picture with its row's middle at y. Pixels out of the page's part count as missing. */
function there(px, w, f, s, y) {
  let n = 0;
  for (const [x, dy, b, g, r] of s.dots) {
    const at = Math.round(y) + dy;
    if (at < f.bar || at >= f.foot) continue;
    const i = (at * w + x) * 4;
    if (Math.abs(px[i] - b) <= NEAR && Math.abs(px[i + 1] - g) <= NEAR && Math.abs(px[i + 2] - r) <= NEAR) n++;
  }
  return n / s.dots.length;
}
/** Pixels of the marks' own colours over the page's bar: the tick's green, the tiles' near-black (as in glue-check.js). */
function overBar(px, w, f, page) {
  let n = 0;
  for (let y = 0; y < f.bar - 1; y++) for (let x = page.lane[0]; x < page.lane[1]; x++) {
    const i = (y * w + x) * 4, b = px[i], g = px[i + 1], r = px[i + 2];
    if ((Math.abs(r - 47) < 3 && Math.abs(g - 143) < 3 && Math.abs(b - 99) < 3) || (r === 12 && g === 13 && b === 16) || (r === 19 && g === 22 && b === 26)) n++;
  }
  return n;
}
/** The app's words during one opening, in ms on the recording's clock. zero: the wall clock when the recording began. */
function told(lines, zero, end) {
  const out = { sweep: null, places: null, verdicts: null, hides: [], lone: 0 };
  let hid = null;
  for (const l of lines) {
    const m = /^([ZLHP]) (\d{12,})(.*)$/.exec(l);
    if (!m) continue;
    const t = m[2] - zero, rest = m[3].trim().split(' ');
    if (t < 0 || t > end) continue;
    if (m[1] === 'Z' && out.sweep === null) out.sweep = t;
    if (m[1] === 'P' && rest.includes('lone')) out.lone++;
    // A new page takes all marks away first (0 of them): what was said of the page before it does not count.
    if (m[1] === 'L' && Number(rest[0]) === 0) out.places = out.verdicts = null;
    if (m[1] === 'L' && Number(rest[0]) > 0) { if (out.places === null) out.places = t; if (Number(rest[1]) > 0) out.verdicts = null; else if (out.verdicts === null) out.verdicts = t; }
    // A page that opens starts again: what the overlay hid on the one before is not of this one.
    if (m[1] === 'H') { if (rest[0] === '1') hid ??= t; else if (hid !== null) { out.hides.push([hid, t]); hid = null; } }
  }
  if (hid !== null) out.hides.push([hid, end]);
  return out;
}
const overlap = (a, b, list) => list.reduce((n, [x, y]) => n + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);

/** One opening. Returns what each mark waited, and how the marks did in the pictures in which the page moved. */
function opening(rec, lines, zero) {
  const { w, geometry: page } = rec, good = rec.frames.filter((x) => x.f && x.f.rows.length), t = told(lines, zero, rec.end);
  const out = { page: rec.page, name: rec.name, told: t, marks: [], problem: '', moved: 0, errs: [], wrong: 0, bare: 0, bareMs: 0, overBar: 0 };
  if (!good.length || t.places === null) { out.problem = good.length ? 'the app sent no marks' : 'the page was never seen'; return out; }
  const last = good[good.length - 1], s = stencils(rec.picture(last.i), w, last.f, page);
  // The tab before shows the same page: this one is there from the first picture with it after the last without.
  const none = rec.frames.filter((x) => !x.f && x.t < t.places).pop();
  out.first = (good.find((x) => !none || x.t > none.t) || last).t; out.stencils = s;
  const steady = new Set([...s.keys()].filter((id) => good.filter((x) => x.t >= t.places).every((x) => { const r = x.f.rows.find((o) => o.id === id), z = last.f.rows.find((o) => o.id === id); return !r || !r.full || Math.abs(r.y - z.y) <= 1; })));
  for (const id of steady) {
    const y = last.f.rows.find((o) => o.id === id).y;
    let seen = null, away = 0, hidden = 0, checking = 0;
    good.forEach((x, k) => {
      const from = Math.max(x.t, t.places), till = k + 1 < good.length ? good[k + 1].t : rec.end;
      if (till <= t.places) return;
      if (there(rec.picture(x.i), w, x.f, s.get(id), y) >= THERE) { seen ??= from; return; }
      away += till - from; hidden += overlap(from, till, t.hides); checking += overlap(from, till, [[t.places, t.verdicts ?? rec.end]]);
    });
    out.marks.push({ id, cls: s.get(id).cls, seen: seen === null ? null : seen - t.places, away, hidden, checking });
  }
  return out;
}
/** The pictures of a page that scrolls while the sweep plays: how far marks are from their rows, and what is wrong. */
function scrolling(rec, o, kinds, drawings) {
  const { w, geometry: page } = rec, good = rec.frames.filter((x) => x.f && x.f.rows.length);
  let was = null, from = null;
  good.forEach((x, k) => {
    const next = k + 1 < good.length ? good[k + 1].t : rec.end;
    const px = rec.picture(x.i);
    if (overBar(px, w, x.f, page)) o.overBar++;
    if (was) { const y = new Map(was.f.rows.map((r) => [r.id, r.y])); if (x.f.rows.some((r) => y.has(r.id) && Math.abs(y.get(r.id) - r.y) > 1)) { o.moved++; from ??= x.t; o.stopped = x.t; } }
    was = x;
    if (from === null) return;
    let shown = 0, owed = 0;
    for (const r of x.f.rows) {
      const kind = kinds.get(r.id);
      if (!r.full || !kind) continue;
      const at = (cls, span) => { let best = null; for (let d = 0; d <= span; d++) for (const e of d ? [d, -d] : [0]) if (drawings[cls] && drawings[cls].some((s) => there(px, w, x.f, s, r.y + e) >= THERE) && best === null) best = e; return best; };
      if (kind === 'clear' && at('flagged', 14) !== null) o.wrong++;
      owed++;
      const e = at(kind, FAR);
      if (e !== null) { shown++; if (Math.abs(e) <= 34) o.errs.push(Math.abs(e)); }
    }
    if (owed && !shown) { o.bare++; o.bareMs += next - x.t; }
  });
}

function main(out) {
  const dir = path.join(out, 'glue'), trace = fs.readFileSync(path.join(out, 'frames.txt'), 'utf8').replace(/\0/g, '').split(/\r?\n/);
  const zero = {};
  // "# open <file> wall <ms> perf <ms>": the same moment on the wall clock and on the recordings' clock.
  for (const l of trace) { const m = /^# open (\S+) wall ([\d.]+) perf ([\d.]+)/.exec(l); if (m) zero[m[1]] = m[2] - m[3]; }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(), all = [], kinds = {}, drawings = {};
  for (const pass of [1, 2]) for (const file of files) {
    const name = file.replace('.json', '');
    if (!(name in zero)) continue;
    if (pass === 2 && !/scroll|Page Down/.test(all.find((a) => a.file === name).name)) continue;
    const rec = G.load(dir, file);
    if (pass === 1) {
      const o = opening(rec, trace, zero[name] + rec.began);
      o.file = name; all.push(o);
      if (o.stencils) for (const [id, s] of o.stencils) { (kinds[o.page] ||= new Map()).set(id, s.cls); const d = (drawings[o.page] ||= {}); (d[s.cls] ||= []); if (d[s.cls].length < 4) d[s.cls].push(s); }
      delete o.stencils;
    } else scrolling(rec, all.find((a) => a.file === name), kinds[rec.page] || new Map(), drawings[rec.page] || {});
  }
  const n = (v) => (Number.isFinite(v) ? String(Math.round(v)) : '-');
  console.log('page, opening: page drawn, sweep, places, verdicts (ms after the recording began) | marks: first seen after places, median/most; away in all, median/most (stepped aside, still checking) | scams the same');
  for (const o of all) {
    if (o.problem) { console.log(`${o.page}, ${o.name}: ${o.problem}`); continue; }
    const say = (l) => (l.length ? `${l.length}: seen ${n(pct(l.map((m) => m.seen ?? Infinity), 0.5))}/${n(Math.max(...l.map((m) => m.seen ?? Infinity)))}, away ${n(pct(l.map((m) => m.away), 0.5))}/${n(Math.max(...l.map((m) => m.away)))} (${n(pct(l.map((m) => m.hidden), 0.5))}, ${n(pct(l.map((m) => m.checking), 0.5))})` : 'none');
    console.log(`${o.page}, ${o.name}: ${n(o.first)} ${n(o.told.sweep ?? NaN)} ${n(o.told.places)} ${n(o.told.verdicts ?? NaN)} | ${say(o.marks)} | ${say(o.marks.filter((m) => m.cls === 'flagged'))} | stepped aside ${o.told.hides.map((h) => h.map(n).join('-')).join(' ') || 'never'}${o.moved ? ` | moved in ${o.moved} pictures, off ${n(pct(o.errs, 0.5))}/${n(pct(o.errs, 0.95))} px, scam beside honest ${o.wrong}, no mark ${n(o.bareMs)} ms` : ''} | over the bar ${o.overBar}`);
  }
  fs.writeFileSync(path.join(out, 'open.json'), JSON.stringify(all));
}

if (require.main === module) main(process.argv[2]);
module.exports = { told, opening, stencils, there };
