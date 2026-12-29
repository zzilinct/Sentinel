'use strict';
// Are the live-scanning marks glued to their links while the page scrolls? Judged from pictures of the screen alone
// (scripts/live-glue.ps1 records them on a GitHub desktop). Every row of the stand-in pages has a coloured block beside
// it that says which row it is and where; its mark stands on the same line, in a lane the page keeps empty. Both are
// read from the same picture, so the distance between them is the error a person sees, with no clock in it.
// Usage: node scripts/glue-check.js <folder of recordings> [folder for the results]
//        node scripts/glue-check.js --pictures <folder of a normal live run>   (marks over the real sites' bars)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// What "glued" means, in one place. Error: 4 px is what marks-at-rest.js allows a page at rest; 12 px is half a mark.
// bareMs: a row in full view once a scroll has ended. A read at rest comes 0.7 to 0.9 s after the last movement.
const LIMITS = { median: 1, p95: 4, worst: 12, missingMs: 50, arrivalMs: 250, bareMs: 1000 };
// The stand-in pages' columns, from the recording's left edge (scripts/e2e-inbox/search/index.html, mail/glue.html).
const PAGES = {
  results: { stripe: 555, blocks: 520, lane: [418, 512] },
  inbox: { stripe: 51, blocks: 20, lane: [526, 558] }
};
// Which message a row of the stand-in inbox shows (scripts/e2e-inbox/glue.js); `silent`: the scams only their sender's address
// gives away, beside which a tick would be a lie (scripts/e2e-inbox/mail/index.html).
const MESSAGES = new Function('return ' + /var mail = (\[[\s\S]*?\n  \]);/.exec(fs.readFileSync(path.join(__dirname, 'e2e-inbox', 'mail', 'index.html'), 'utf8'))[1])();
const glueMessage = new Function('return ' + /function glueMessage[\s\S]*?\n}/.exec(fs.readFileSync(path.join(__dirname, 'e2e-inbox', 'glue.js'), 'utf8'))[0])();
// The page with many scams (glue.html?scams=1): half of its 36 messages, none of them silent.
const DENSE = /many scams/, dense = 36;
const silent = (id) => MESSAGES[glueMessage(id, MESSAGES.length)][4] === 'by address';
const BLOCK_H = 22;
const CELLS = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 255, 255], [255, 0, 255], [255, 255, 0]];
const SEEN = 90;      // this far from white: a mark at least about half there
const TRACE = 40;     // this far from the bar's white: a mark's edge or fading mark over the bar (the bar's own line is 37)
const REACH = 400;    // marks further than this from their rows are not looked for
const AFTER_MS = 1000;
const ENDED_MS = 500;   // a page that stands this long has ended its scroll

/** What one picture shows: the bar's bottom edge, the rows, the marks, and how many mark pixels lie over the bar. */
function readFrame(px, w, h, page) {
  const at = (x, y) => (y * w + x) * 4;   // blue, green, red, unused
  const like = (i, c) => Math.abs(px[i + 2] - c[0]) < 40 && Math.abs(px[i + 1] - c[1]) < 40 && Math.abs(px[i] - c[2]) < 40;
  const ink = (i) => 255 - Math.min(px[i], px[i + 1], px[i + 2]);
  let foot = h;
  while (foot > 0 && like(at(page.stripe, foot - 1), CELLS[4])) foot--;
  if (foot === h) return null;            // something covers the page, or it is not the page
  let bar = 0;
  while (bar < foot && like(at(page.stripe, bar), CELLS[3])) bar++;

  const rows = [];
  const cell = (x, y) => CELLS.findIndex((c) => like(at(x, y), c));
  let run = null;
  for (let y = bar; y <= foot; y++) {
    const c = y < foot ? [4, 12, 20].map((d) => cell(page.blocks + d, y)) : [-1];
    const id = c.includes(-1) ? -1 : c[0] * 36 + c[1] * 6 + c[2];
    if (run && id !== run.id) {
      const tall = y - run.top;
      // One row short is a block between two screen pixels, not a hidden one.
      const full = tall >= BLOCK_H - 1, underBar = !full && run.top === bar;
      if (tall >= 3) rows.push({ id: run.id, full, underBar, y: full ? (run.top + y) / 2 : underBar ? y - BLOCK_H / 2 : run.top + BLOCK_H / 2 });
      run = null;
    }
    if (!run && id >= 0) run = { id, top: y };
  }

  let overBar = 0;
  for (let y = 0; y < bar; y++) for (let x = page.lane[0]; x < page.lane[1]; x++) if (ink(at(x, y)) > TRACE) overBar++;

  const marks = [];
  let m = null;
  for (let y = bar; y <= foot; y++) {
    let left = -1, right = -1, dark = 0, filled = 0;
    if (y < foot) for (let x = page.lane[0]; x < page.lane[1]; x++) {
      const i = at(x, y);
      if (ink(i) <= SEEN) continue;
      if (left < 0) left = x;
      right = x;
      if (Math.max(px[i], px[i + 1], px[i + 2]) < 90) dark++;
      if (px[i + 2] > 190 && px[i + 1] < 120) filled++;
    }
    if (left >= 0) {
      if (!m) m = { top: y, left, right, dark: 0 };
      m.left = Math.min(m.left, left); m.right = Math.max(m.right, right); m.dark += dark + filled;
    } else if (m) {
      const tall = y - m.top;
      // Half gone under the bar or below the page: its middle is not known.
      const cut = m.top === bar || y === foot;
      if (tall >= 3 || cut) marks.push({ y: (m.top + y) / 2, top: m.top, bottom: y, cut, cls: m.dark > 20 ? 'flagged' : tall <= 10 ? 'pending' : 'clear' });
      m = null;
    }
  }
  return { bar, foot, rows, marks, overBar };
}

/**
 * Which mark belongs to which row, and how far off it is. The marks share one movement, so the shift that puts the most
 * of them on rows of their own kind (kinds: row -> flagged/clear, learned at rest) is taken, the smallest when several
 * do as well. rest: how far each kind's ink stands from its row's middle on a page at rest (the drawing's own offset).
 */
function pair(f, kinds, rest = {}) {
  const whole = f.marks.filter((m) => !m.cut).map((m) => ({ ...m, y: m.y - (rest[m.cls] || 0) }));
  const suits = (m, r) => m.cls === 'pending' || !kinds.get(r.id) || kinds.get(r.id) === m.cls;
  const fit = (s) => {
    const used = new Set(), got = [];
    for (const m of whole) {
      const r = f.rows.find((o) => !used.has(o) && Math.abs(m.y - o.y - s) <= 3 && suits(m, o));
      if (r) { used.add(r); got.push({ id: r.id, err: m.y - r.y, y: m.y, cls: m.cls, m }); }
    }
    return got;
  };
  let best = fit(0), shift = 0;
  for (const m of whole) for (const r of f.rows) {
    const s = m.y - r.y;
    if (Math.abs(s) > REACH || !suits(m, r)) continue;
    const got = fit(s);
    if (got.length > best.length || (got.length === best.length && got.length && Math.abs(s) < Math.abs(shift))) { best = got; shift = s; }
  }
  // Marks off by themselves: each to the nearest row still without one; one with no row near is a stray, as far off as
  // the nearest row is.
  const free = f.rows.filter((r) => !best.some((p) => p.id === r.id));
  const strays = [];
  for (const m of whole) {
    if (best.some((p) => p.m === m)) continue;
    const near = f.rows.map((r) => ({ r, d: Math.abs(m.y - r.y) })).sort((a, b) => a.d - b.d)[0];
    const i = near ? free.indexOf(near.r) : -1;
    if (i >= 0 && near.d <= 20) { free.splice(i, 1); best.push({ id: near.r.id, err: m.y - near.r.y, y: m.y, cls: m.cls, m }); } else if (near) strays.push(near.d);
  }
  // A scam's mark beside an honest row, whoever it belongs to.
  const wrong = whole.filter((m) => m.cls === 'flagged' && f.rows.some((r) => Math.abs(m.y - r.y) <= 20 && kinds.get(r.id) === 'clear')).length;
  return { pairs: best, strays, wrong };
}

const pct = (list, p) => { if (!list.length) return null; const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };

/** Each row's kind and each kind's own offset, from pictures of the page at rest (the first and last of a recording). */
function learn(stills) {
  const votes = new Map(), offs = { clear: [], flagged: [] };
  for (const f of stills.filter(Boolean)) for (const r of f.rows.filter((o) => o.full)) {
    const m = f.marks.find((o) => !o.cut && o.cls !== 'pending' && Math.abs(o.y - r.y) <= 6);
    if (!m) continue;
    const v = votes.get(r.id) || { clear: 0, flagged: 0 };
    v[m.cls]++; votes.set(r.id, v);
    offs[m.cls].push(m.y - r.y);
  }
  const kinds = new Map();
  for (const [id, v] of votes) if (!v.clear || !v.flagged) kinds.set(id, v.clear ? 'clear' : 'flagged');
  const rest = {};
  // More than 3 px is not the drawing, it is a mark off its row: left in, as error.
  for (const [cls, l] of Object.entries(offs)) { const mid = pct(l, 0.5); rest[cls] = mid !== null && Math.abs(mid) <= 3 ? mid : 0; }
  return { kinds, rest };
}

/**
 * An inbox where only warnings are drawn (the app sees no sender address, so it ticks nothing, 1.23.9): the rows seen at
 * rest without a mark are honest, or silent, and owe none. The messages come round again, so one seen anywhere is known
 * everywhere (kinds is filled in). Returns the rows that owe a mark; where honest rows are ticked, all but the silent ones.
 */
function owing(stills, kinds, n = MESSAGES.length) {
  if ([...kinds.values()].includes('clear')) return new Set(Array.from({ length: 216 }, (_, id) => id).filter((id) => !silent(id)));
  const of = (id) => glueMessage(id, n), flagged = new Set([...kinds.keys()].map(of)), seen = new Set(flagged);
  for (const f of stills.filter(Boolean)) for (const r of f.rows) if (r.full) seen.add(of(r.id));
  const owed = new Set();
  for (let id = 0; id < 216; id++) if (flagged.has(of(id))) { kinds.set(id, 'flagged'); owed.add(id); } else if (seen.has(of(id))) kinds.set(id, 'clear');
  return owed;
}

/** Every time the page came to stand: how long, at most, each row in full view was without its mark there. scams: rows. */
function bareRows(good, end, scams, rest, owed) {
  const all = [], risky = [], last = good.map((x) => Boolean(x.dp)).lastIndexOf(true);
  for (let i = 0; i < good.length; i++) {
    if (!good[i].dp) continue;
    let to = i + 1;
    while (to < good.length && !good[to].dp) to++;
    const until = to < good.length ? good[to].t : end;
    if (until - good[i].t < ENDED_MS && i !== last) continue;
    const since = new Map(), worst = new Map();
    for (let k = i; k < to; k++) {
      const f = good[k].f, next = k + 1 < to ? good[k + 1].t : until;
      for (const r of f.rows) if (r.full && (!owed || owed.has(r.id))) {
        if (f.marks.some((m) => (m.cls === 'flagged' || !scams.has(r.id)) && Math.abs(m.y - (rest[m.cls] || 0) - r.y) <= LIMITS.worst)) { since.delete(r.id); if (!worst.has(r.id)) worst.set(r.id, 0); continue; }
        if (!since.has(r.id)) since.set(r.id, good[k].t);
        worst.set(r.id, Math.max(worst.get(r.id) || 0, next - since.get(r.id)));
      }
    }
    for (const [id, wait] of worst) (scams.has(id) ? risky : all).push(wait);
  }
  return { rows: all, scams: risky };
}

/** One recording judged. frames: [{ t, f }], each different picture and when it first showed; end: when recording stopped. */
function judge(frames, end, kinds, rest, scams = new Set([...kinds].filter(([, k]) => k === 'flagged').map(([id]) => id)), owed = null, lies = () => false) {
  const out = { ticked: 0, errs: [], curve: [], against: 0, missing: 0, missingMs: 0, overBar: 0, overBarPx: 0, removed: 0, wrong: 0, arrivals: [], never: 0, bare: { rows: [], scams: [] }, unread: 0, frames: 0, travelled: 0, marksAtStart: 0, problem: '', worst: [] };
  const good = frames.filter((x) => x.f);
  out.unread = frames.length - good.length;
  if (!good.length) { out.problem = 'the page was never seen'; return out; }
  // The page's own movement, from its blocks alone.
  good.forEach((x, i) => {
    x.dp = 0;
    if (!i) return;
    const was = new Map(good[i - 1].f.rows.map((r) => [r.id, r]));
    const d = x.f.rows.filter((r) => was.has(r.id) && r.full && was.get(r.id).full).map((r) => r.y - was.get(r.id).y);
    // No row in common: it jumped a screen or more.
    x.dp = d.length ? pct(d, 0.5) : x.f.rows.length && was.size ? Math.sign(was.keys().next().value - x.f.rows[0].id) * (x.f.foot - x.f.bar) : 0;
  });
  const moves = good.filter((x) => x.dp);
  out.marksAtStart = good[0].f.marks.length;
  if (!moves.length) { out.problem = 'the page did not move'; return out; }
  out.bare = bareRows(good, end, scams, rest, owed);
  if (!out.marksAtStart) out.problem = 'no marks on the page before it moved';
  const from = moves[0].t, till = moves[moves.length - 1].t + AFTER_MS;
  out.travelled = moves.reduce((a, x) => a + Math.abs(x.dp), 0);
  out.movedMs = moves[moves.length - 1].t - from;
  out.curve = moves.map((x) => [Math.round(x.t - from), x.dp]);

  const rows = new Map();   // id -> { since, marked, gone }
  let before = new Map(), dir = 0, bare = null;
  good.forEach((x, i) => {
    const next = i + 1 < good.length ? good[i + 1].t : end;
    const { pairs, strays, wrong } = pair(x.f, kinds, rest);
    const inScroll = x.t >= from && x.t <= till;
    const got = new Map(pairs.map((p) => [p.id, p]));
    let bad = 0, missing = 0, against = false, removed = false;
    if (x.dp) dir = Math.sign(x.dp);
    for (const [id, p] of got) { const o = before.get(id); if (o && dir && (p.y - o.y) * dir <= -2) against = true; }
    for (const id of [...rows.keys()]) if (!x.f.rows.some((r) => r.id === id && r.full)) {
      const r = rows.get(id);
      // Gone again before its mark came: it was without one for as long as it showed.
      if (!r.marked && r.late) out.arrivals.push(x.t - r.since);
      if (!x.f.rows.some((o) => o.id === id)) rows.delete(id); else { r.since = x.t; r.gone = null; }
    }
    // A tick beside a scam: the worst mark there is.
    if (x.f.marks.some((m) => m.cls === 'clear' && !m.cut && x.f.rows.some((r) => lies(r.id) && Math.abs(m.y - r.y) <= 12))) out.ticked++;
    for (const r of x.f.rows) {
      if (owed && !owed.has(r.id)) continue;
      if (r.underBar) {
        // A 16 px mark reaches 8 px below its row's middle: 4 px or more of it still show under the bar's edge.
        const seen = r.y + 8 - x.f.bar >= 4, was = rows.get(r.id);
        if (seen && was && was.marked && !x.f.marks.some((m) => m.top < r.y + 12 && m.bottom > x.f.bar && m.top <= x.f.bar + 4)) removed = true;
        continue;
      }
      if (!r.full) continue;
      const p = got.get(r.id);
      let s = rows.get(r.id);
      if (!s) { s = { since: x.t, late: i > 0, marked: false, gone: null }; rows.set(r.id, s); }
      if (p) {
        if (!s.marked && p.cls !== 'pending') { s.marked = true; if (s.late) out.arrivals.push(x.t - s.since); }
        s.gone = null;
      } else if (s.marked || !s.late) {
        missing++;
        if (s.gone === null) s.gone = x.t;
        if (inScroll || s.gone >= from) out.missingMs = Math.max(out.missingMs, next - s.gone);
      }
    }
    before = got;
    // Not one mark on a page of rows: that stretch counts whole, though the rows it began with have scrolled away.
    if (x.f.marks.length || !x.f.rows.some((r) => r.full && (!owed || owed.has(r.id)))) bare = null; else if (bare === null) bare = x.t;
    if (bare !== null && inScroll) { missing = Math.max(missing, 1); out.missingMs = Math.max(out.missingMs, next - bare); }
    if (!inScroll) return;
    out.frames++;
    const errs = [...pairs.map((p) => Math.abs(p.err)), ...strays];
    if (errs.length) { bad = Math.max(...errs); out.errs.push(bad); }
    if (against) out.against++;
    if (missing) out.missing++;
    if (removed) out.removed++;
    if (wrong) out.wrong++;
    if (x.f.overBar) { out.overBar++; out.overBarPx = Math.max(out.overBarPx, x.f.overBar); }
    out.worst.push({ i: x.i, t: Math.round(x.t - from), err: bad, missing, over: x.f.overBar, wrong });
  });
  for (const r of rows.values()) if (!r.marked && r.late) { out.arrivals.push(end - r.since); out.never++; }
  return out;
}

const ms = (v) => (v === null ? '-' : `${Math.round(v)} ms`);
const px1 = (v) => (v === null ? '-' : `${Math.round(v * 10) / 10}`);
const RULES = [
  ['the recording can be judged', (r) => r.problem, (r) => r.problem],
  [`marks on their links (median ${LIMITS.median}, 95% ${LIMITS.p95}, worst ${LIMITS.worst} px)`,
    (r) => !r.errs.length || pct(r.errs, 0.5) > LIMITS.median || pct(r.errs, 0.95) > LIMITS.p95 || Math.max(...r.errs) > LIMITS.worst,
    (r) => (r.errs.length ? `${px1(pct(r.errs, 0.5))}/${px1(pct(r.errs, 0.95))}/${px1(Math.max(...r.errs))} px` : 'no marks at all')],
  ['no mark moves against the page', (r) => r.against, (r) => `${r.against} frames`],
  ['no scam mark beside an honest row', (r) => r.wrong, (r) => `${r.wrong} frames`],
  [`marks stay in view (gone at most ${LIMITS.missingMs} ms)`, (r) => r.missingMs > LIMITS.missingMs, (r) => `${r.missing} frames, longest ${ms(r.missingMs)}`],
  ['nothing over the bar', (r) => r.overBar, (r) => `${r.overBar} frames, up to ${r.overBarPx} px`],
  ['a mark half under the bar is cut, not removed', (r) => r.removed, (r) => `${r.removed} frames`],
  [`a new row has its mark within ${LIMITS.arrivalMs} ms`, (r) => r.arrivals.some((a) => a > LIMITS.arrivalMs), (r) => `slowest ${ms(Math.max(...r.arrivals))}`],
  [`a row in full view has its mark within ${LIMITS.bareMs} ms of the end of a scroll`, (r) => [...r.bare.rows, ...r.bare.scams].some((a) => a > LIMITS.bareMs), (r) => `slowest honest ${ms(Math.max(0, ...r.bare.rows))}, scam ${ms(Math.max(0, ...r.bare.scams))}`],
  ['no tick beside a scam', (r) => r.ticked, (r) => `${r.ticked} frames`]
];
/**
 * The times the reader got no answer from the browser for two seconds or more, from its own trace (frames.txt): its slow
 * calls, those that touch each other as one. In ms on the clock the recordings began on. Following waits by itself.
 */
const BLOCK_MS = 2000;
function blocks(trace) {
  const out = [];
  for (const [, at, part, took] of trace.matchAll(/^B slow ([\d.]+) (\w+) (\d+) ms/gm)) {
    if (part === 'follow') continue;
    const last = out[out.length - 1], from = at - took;
    if (last && from - last.till < 1500) { last.till = Number(at); last.parts.push(part); } else out.push({ from, till: Number(at), parts: [part] });
  }
  return out.filter((b) => b.till - b.from >= BLOCK_MS);
}
// What waits for the browser's answer. A mark in a wrong place is a fault whether it answers or not.
const WAITS = RULES.filter(([rule]) => /^(marks stay in view|a new row|a row in full view)/.test(rule));
const REPORTED = /first minute/;   // scrolled on purpose while Firefox still starts: told, never failed
/**
 * One line per page and rule: PASS, or FAIL with the movements that broke it. all: [{ page, name, r, began, end }].
 * Then one per block: how long, and what it did to the recording it fell in; FAIL only when a scam was bare in it.
 */
function verdicts(all, blocked = []) {
  const lines = [], hit = (a) => blocked.filter((b) => b.from < a.began + a.end && b.till > a.began);
  for (const page of new Set(all.map((a) => a.page))) for (const [rule, broke, say] of RULES) {
    const judged = all.filter((a) => a.page === page && (rule === RULES[0][0] || !a.r.problem));
    const late = (r) => WAITS.some(([w]) => w === rule) || /^no marks on the page/.test(rule === RULES[0][0] ? r.problem : '');
    const no = REPORTED.test(page) ? 'REPORT' : 'FAIL';
    // Nothing that could be judged is not a pass.
    if (!judged.length) { lines.push(`${no} ${page}: ${rule}: not judged`); continue; }
    const bad = judged.filter((a) => broke(a.r) && !(late(a.r) && hit(a).length));
    lines.push(`${bad.length ? no : 'PASS'} ${page}: ${rule}${bad.length ? ': ' + bad.map((b) => `${b.name} ${say(b.r)}`).join('; ') : ''}`);
  }
  for (const b of blocked) {
    const during = all.filter((a) => hit(a).includes(b)), bare = during.some((a) => a.r.bare.scams.some((t) => t > LIMITS.bareMs) && !REPORTED.test(a.page));
    const did = during.map((a) => `${a.page}, ${a.name}: ${WAITS.filter(([, broke]) => broke(a.r)).map(([rule, , say]) => `${rule}: ${say(a.r)}`).join('; ') || 'no mark was late'}`);
    lines.push(`${bare ? 'FAIL' : 'BLOCKED'} the browser gave the reader no answer for ${((b.till - b.from) / 1000).toFixed(1)} s (${b.parts.join(', ')}): ${did.join(' | ') || 'between two recordings'}`);
  }
  return lines;
}

/* ---------------------------------------------------------------- pictures */

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function png(rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const chunk = (type, data) => {
    const b = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
    b.writeUInt32BE(data.length, 0);
    let c = 0xffffffff;
    for (let i = 4; i < b.length - 4; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
    b.writeUInt32BE((c ^ 0xffffffff) >>> 0, b.length - 4);
    return b;
  };
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** The PNGs System.Drawing writes (8 bits, RGB or RGBA, not interlaced). */
function unpng(file) {
  const b = fs.readFileSync(file), parts = [];
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), n = { 2: 3, 6: 4 }[b[25]];
  if (b[24] !== 8 || !n || b[28]) throw new Error(`${file}: not a picture this reads`);
  for (let p = 8; p < b.length;) { const len = b.readUInt32BE(p); if (b.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(b.subarray(p + 8, p + 8 + len)); p += len + 12; }
  const raw = zlib.inflateSync(Buffer.concat(parts)), line = w * n, px = Buffer.alloc(line * h);
  for (let y = 0; y < h; y++) {
    const kind = raw[y * (line + 1)];
    for (let x = 0; x < line; x++) {
      const o = y * line + x, a = x >= n ? px[o - n] : 0, u = y ? px[o - line] : 0, c = x >= n && y ? px[o - line - n] : 0;
      const pa = Math.abs(u - c), pb = Math.abs(a - c), pc = Math.abs(a + u - 2 * c);
      px[o] = raw[y * (line + 1) + 1 + x] + [0, a, u, (a + u) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][kind];
    }
  }
  return { w, h, n, px };
}
/**
 * Marks over the bar of the real Google and Bing, in the pictures a normal live run takes. The bar is there when the top
 * of the page looks the same as in another picture of that site whose page below it does not.
 * ponytail: the bars' heights are measured from run 51490622530, and DuckDuckGo showed none; when a site changes its
 * bar this finds no bar in any picture and says so, and the number has to be measured again.
 */
const TOP = 80, SITE_BARS = { google: 73, bing: 63 };
function pictures(dir) {
  const lines = [];
  for (const [site, tall] of Object.entries(SITE_BARS)) {
    const shots = fs.readdirSync(dir).filter((f) => new RegExp(`^\\d+-(${site}-(wheel|settled|page\\d|page-settled|end|top|long|still)|${site === 'google' ? 'quiet-' : '-'}).*\\.png$`).test(f)).map((name) => ({ name, ...unpng(path.join(dir, name)) }));
    const differ = (a, b, y0, y1) => { let d = 0, all = 0; for (let y = y0; y < y1; y++) for (let x = 76; x < a.w - 30; x += 2) { all++; const i = (y * a.w + x) * a.n; if (Math.abs(a.px[i] - b.px[i]) + Math.abs(a.px[i + 1] - b.px[i + 1]) + Math.abs(a.px[i + 2] - b.px[i + 2]) > 60) d++; } return d / all; };
    let withBar = 0;
    const bad = [];
    for (const s of shots) {
      if (!shots.some((o) => o !== s && o.w === s.w && differ(s, o, TOP, TOP + tall) < 0.02 && differ(s, o, TOP + tall + 4, TOP + 400) > 0.03)) continue;
      withBar++;
      let n = 0;
      for (let y = TOP; y < TOP + tall - 1; y++) for (let x = 8; x < s.w; x++) {
        const i = (y * s.w + x) * s.n, r = s.px[i], g = s.px[i + 1], b = s.px[i + 2];
        // The tick's green (#2f8f63), or the flagged tiles' own near-black (#0c0d10, #13161a).
        if ((Math.abs(r - 47) < 3 && Math.abs(g - 143) < 3 && Math.abs(b - 99) < 3) || (r === 12 && g === 13 && b === 16) || (r === 19 && g === 22 && b === 26)) n++;
      }
      if (n >= 6) bad.push(`${s.name} ${n} px`);
    }
    lines.push(!withBar ? `UNKNOWN real ${site}: no picture shows its bar (${shots.length} looked at)` : `${bad.length ? 'FAIL' : 'PASS'} real ${site}: nothing over the bar, ${withBar} pictures with one${bad.length ? ': ' + bad.join('; ') : ''}`);
  }
  return lines;
}

// Tile numbers on the contact sheet: 3x5 digits, drawn 4 times larger.
const DIGITS = ['75557', '26227', '71747', '71717', '55711', '74717', '74757', '71111', '75757', '75717'];
/** The worst pictures side by side at full size, numbered; a red line marks each row's middle at the edge of the lane. */
function sheet(tiles, page) {
  const x0 = page.stripe < 100 ? 0 : 60, w = 560 - x0, h = Math.max(...tiles.map((t) => t.h)), across = Math.min(4, tiles.length), W = across * (w + 8), H = Math.ceil(tiles.length / across) * (h + 8);
  const rgb = Buffer.alloc(W * H * 3, 128);
  const dot = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) { const o = (y * W + x) * 3; rgb[o] = c[0]; rgb[o + 1] = c[1]; rgb[o + 2] = c[2]; } };
  tiles.forEach((t, k) => {
    const ox = (k % across) * (w + 8), oy = Math.floor(k / across) * (h + 8);
    for (let y = 0; y < t.h; y++) for (let x = 0; x < w; x++) { const i = (y * t.w + x + x0) * 4; dot(ox + x, oy + y, [t.px[i + 2], t.px[i + 1], t.px[i]]); }
    for (const r of (t.f ? t.f.rows : [])) for (let d = 0; d < 8; d++) { dot(ox + page.lane[0] - x0 - 9 + d, oy + Math.round(r.y), [230, 0, 0]); }
    String(k + 1).split('').forEach((n, j) => { for (let y = 0; y < 24; y++) for (let x = 0; x < 16; x++) dot(ox + 4 + j * 16 + x, oy + 4 + y, y > 1 && y < 22 && x > 1 && x < 14 && (Number(DIGITS[n][Math.floor((y - 2) / 4)]) >> (2 - Math.floor((x - 2) / 4))) & 1 ? [255, 255, 255] : [200, 0, 0]); });
  });
  return png(rgb, W, H);
}

/* ------------------------------------------------------------------- main */

/** A recording: name.json (page, name, w, h, seen: [ms, picture] for every copy taken) and name.bgra.gz (the pictures). */
function load(dir, file) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\ufeff/, ''));
  const all = zlib.gunzipSync(fs.readFileSync(path.join(dir, file.replace(/\.json$/, '.bgra.gz'))));
  const size = j.w * j.h * 4;
  const page = PAGES[j.page.startsWith('inbox') ? 'inbox' : 'results'];
  const first = new Map();
  for (const [t, i] of j.seen) if (!first.has(i)) first.set(i, t);
  const frames = [...first].map(([i, t]) => ({ i, t, f: readFrame(all.subarray(i * size, (i + 1) * size), j.w, j.h, page) }));
  return { ...j, geometry: page, frames, end: j.seen[j.seen.length - 1][0], picture: (i) => all.subarray(i * size, (i + 1) * size) };
}

function main(dir, out) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && fs.existsSync(path.join(dir, f.replace(/\.json$/, '.bgra.gz')))).sort();
  if (!files.length) { console.log('FAIL nothing was recorded'); process.exitCode = 1; return; }
  // Each page's rows and their kinds are learned from all its recordings first, then each recording is judged.
  const stills = {};
  const slim = files.map((f) => { const r = load(dir, f); const g = r.frames; (stills[r.page] ||= []).push(g[0] && g[0].f, g[g.length - 1] && g[g.length - 1].f); return { file: f, page: r.page, name: r.name, frames: r.frames, end: r.end, began: r.began }; });
  // Which rows are scams is the same in every browser: one whose mark never came in this one is known from the others.
  const kin = (page) => (DENSE.test(page) ? 'dense' : /^\w+/.exec(page)[0]), scams = {};
  for (const page of Object.keys(stills)) for (const [id, k] of learn(stills[page]).kinds) if (k === 'flagged') (scams[kin(page)] ||= new Set()).add(id);
  const all = [], tiles = {}, curves = [];
  console.log('page, movement: moved px in ms | new pictures/s | error px median/95%/worst | against | scam beside honest | missing frames, longest | over bar | removed under bar | new rows: median, slowest, never');
  for (const s of slim) {
    const { kinds, rest } = learn(stills[s.page]);
    const inbox = kin(s.page) === 'inbox', many = DENSE.test(s.page), owed = inbox || many ? owing(stills[s.page], kinds, many ? dense : undefined) : null;
    const known = new Set([...(scams[kin(s.page)] || []), ...[...kinds].filter(([, k]) => k === 'flagged').map(([id]) => id)]);
    const r = judge(s.frames, s.end, kinds, rest, known, owed, inbox ? silent : undefined);
    all.push({ page: s.page, name: s.name, r, began: s.began, end: s.end });
    console.log(`${s.page}, ${s.name}: ${Math.round(r.travelled)} in ${Math.round(r.movedMs || 0)} | ${r.movedMs ? Math.round(1000 * r.curve.length / Math.max(16, r.movedMs)) : 0} | ${px1(pct(r.errs, 0.5))}/${px1(pct(r.errs, 0.95))}/${px1(r.errs.length ? Math.max(...r.errs) : null)} | ${r.against} | ${r.wrong} | ${r.missing} of ${r.frames}, ${ms(r.missingMs)} | ${r.overBar} | ${r.removed} | ${r.arrivals.length}: ${ms(pct(r.arrivals, 0.5))}, ${ms(r.arrivals.length ? Math.max(...r.arrivals) : null)}, ${r.never}${r.problem ? ` | ${r.problem}` : ''}${r.unread ? ` | ${r.unread} pictures without the page` : ''}`);
    if (/notch/.test(s.name)) curves.push(`curve ${s.page}, ${s.name} (ms:px): ${r.curve.map((c) => c.join(':')).join(' ')}`);
    // The worst picture of each fault in this recording, for the sheet.
    const pick = (score) => r.worst.filter((x) => score(x) > 0).sort((a, b) => score(b) - score(a))[0];
    for (const [why, x] of [['off', pick((o) => (o.err > LIMITS.p95 ? o.err : 0))], ['over the bar', pick((o) => o.over)], ['missing', pick((o) => o.missing)], ['scam beside honest', pick((o) => o.wrong)]]) {
      if (x) (tiles[s.page] ||= []).push({ ...x, why, file: s.file, name: s.name });
    }
  }
  console.log(curves.join('\n'));
  fs.mkdirSync(out, { recursive: true });
  for (const [page, list] of Object.entries(tiles)) {
    const worst = list.sort((a, b) => (b.err + 40 * b.missing + b.over) - (a.err + 40 * a.missing + a.over));
    // A few of each fault, not twelve of one.
    const chosen = ['off', 'over the bar', 'missing', 'scam beside honest'].flatMap((why) => worst.filter((t) => t.why === why).slice(0, 3));
    for (const file of new Set(chosen.map((t) => t.file))) { const r = load(dir, file); for (const t of chosen.filter((c) => c.file === file)) Object.assign(t, { w: r.w, h: r.h, px: Buffer.from(r.picture(t.i)), f: r.frames.find((x) => x.i === t.i).f, geometry: r.geometry }); }
    fs.writeFileSync(path.join(out, `worst-${page.replace(/\W+/g, '-')}.png`), sheet(chosen, chosen[0].geometry));
    console.log(`worst-${page.replace(/\W+/g, '-')}.png: ` + chosen.map((t, i) => `${i + 1} ${t.name} at ${t.t} ms, ${t.why} (${px1(t.err)} px off, ${t.missing} missing, ${t.over} px over the bar)`).join('; '));
  }
  const trace = path.join(out, 'frames.txt');
  const lines = verdicts(all, fs.existsSync(trace) ? blocks(fs.readFileSync(trace, 'utf8')) : []);
  console.log(lines.join('\n'));
  fs.writeFileSync(path.join(out, 'glue.json'), JSON.stringify(all.map(({ page, name, r }) => ({ page, name, ...r })), null, 1));
  if (lines.some((l) => l.startsWith('FAIL'))) process.exitCode = 1;
}

if (require.main === module) {
  if (process.argv[2] === '--pictures') { const l = pictures(process.argv[3]); console.log(l.join('\n')); if (l.some((x) => !x.startsWith('PASS'))) process.exitCode = 1; } else main(process.argv[2], process.argv[3] || process.argv[2]);
}
module.exports = { readFrame, pair, learn, owing, silent, glueMessage, MESSAGES, judge, verdicts, blocks, load, main, png, unpng, pictures, PAGES, CELLS, BLOCK_H, LIMITS };
