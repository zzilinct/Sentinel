'use strict';
// The live-scanning overlay's own script (desktop/src/pages/overlay-page.js), run with a stand-in page: time, frames and
// every message are driven by the test. Not a test file itself.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pages = path.join(__dirname, '..', 'desktop', 'src', 'pages');

/** @param {{ code?: string, kept?: object }} [opts] code: another version of the overlay's script (a replay of an older one); kept: gets what it stores */
module.exports = function overlaySandbox(opts = {}) {
  const code = opts.code || fs.readFileSync(path.join(pages, 'overlay-page.js'), 'utf8');
  const classes = () => { const c = new Set(); return { add: (...k) => k.forEach((x) => c.add(x)), remove: (...k) => k.forEach((x) => c.delete(x)), toggle: (k, on) => ((on === undefined ? !c.has(k) : on) ? c.add(k) : c.delete(k)), contains: (k) => c.has(k) }; };
  const el = () => {
    const kids = [];
    const me = { style: { setProperty() {}, removeProperty() {}, transform: '' }, classList: classes(), dataset: {}, kids,
      appendChild(k) { kids.push(k); k.parent = me; }, remove() { if (me.parent) me.parent.kids.splice(me.parent.kids.indexOf(me), 1); },
      setAttribute() {}, removeAttribute() {}, querySelector: () => el(), querySelectorAll: () => [], getBoundingClientRect: () => ({ left: 0, top: 0 }), offsetWidth: 0, innerHTML: '' };
    return me;
  };
  const els = {};
  const vars = {};
  const handlers = {};
  const log = [];
  let now = 0;
  let queued = [];
  const ctx = {
    performance: { now: () => now },
    requestAnimationFrame: (f) => { queued.push(f); return queued.length; },
    cancelAnimationFrame: () => { queued = []; },
    setTimeout: () => 0, clearTimeout: () => {}, getComputedStyle: () => ({ opacity: '1', scale: 'none' }),
    localStorage: { getItem: () => null, setItem: (k, v) => { if (opts.kept) opts.kept[k] = v; } },
    matchMedia: () => ({ matches: Boolean(opts.jumps), addEventListener() {} }),
    location: { search: opts.trace ? '?trace=1' : '' },
    Map, Set, Math, Number, String, Boolean, console: { log: (line) => log.push(line) },
    document: { getElementById: (id) => (els[id] = els[id] || el()), createElement: el, createTextNode: () => el(), body: el(), documentElement: { dataset: {}, style: { setProperty(k, v) { vars[k] = v; } } } }
  };
  ctx.window = Object.assign(ctx, { innerWidth: 1000, innerHeight: 700, addEventListener() {}, screenX: 0, screenY: 0, devicePixelRatio: 1,
    SentinelMasks: { COLORS: {}, SEVERITY: {}, svg: () => '', tile: () => '', tick: () => '', setMetal() {}, shows: () => true },
    SentinelLook: require('../web/assets/js/look.js'), sentinelOverlay: { on: (n, f) => { handlers[n] = f; } } });
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(pages, 'scroll-model.js'), 'utf8'), Object.assign(ctx, { module: undefined }));
  vm.runInContext(code, ctx);
  const at = (t) => { const m = /,\s*(-?[\d.]+(?:e-?\d+)?)px,\s*0\)/.exec(t || ''); return m ? Number(m[1]) : 0; };
  const shift = () => at(els.marks.style.transform);
  return {
    log,
    clip: () => vars['--clip'],
    /** What the island says at rest. */
    words: () => { const k = els.cornerLabel.kids; return k.length ? k[k.length - 1].innerHTML : ''; },
    send: (name, p) => handlers[name](JSON.parse(JSON.stringify(p === undefined ? null : p))),
    stepAside: () => els.marks.classList.contains('is-moving'),
    tooFast: () => els.marks.classList.contains('is-fast'),
    /** Where every mark is drawn now: its top on the screen, and what it says. Leaving ones are left out. */
    marks: () => els.marks.kids.filter((n) => !n.classList.contains('is-out')).map((n) => ({ x: Number(/^(-?[\d.]+)px/.exec(n.style.translate)[1]), y: Number(/ (-?[\d.]+)px$/.exec(n.style.translate)[1]) + shift(), state: n.dataset.state })),
    /** How many marks are on their way out. */
    leaving: () => els.marks.kids.filter((n) => n.classList.contains('is-out')).length,
    // Runs 16 ms frames (or opts.frame) up to `until`, calling at(t) before each for the events due then.
    run(until, before, after) {
      const seen = [];
      for (; now <= until; now += opts.frame || 16) {
        if (before) before(now);
        const due = queued; queued = [];
        due.forEach((f) => f(now));
        seen.push(shift());
        if (after) after(now);
      }
      return seen;
    },
    /** For replays: put the clock at t, or draw the frame that is due. */
    clock: (t) => { now = Math.max(now, t); },
    draw: () => { const due = queued; queued = []; due.forEach((f) => f(now)); return shift(); }
  };
};

const FRAME = 1000 / 60;
// How Chromium scrolls a page by wheel, `late` ms after each notch. Written out apart from the model's own, as cubic polynomials solved by stepping, so a slip in one is not in both.
function chromium(notches, px, late) {
  const at = (s, t) => {
    if (t >= s.t + s.d) return s.to;
    let u = 0; const x = (t - s.t) / s.d;
    while (u < 1 && 1.26 * u * (1 - u) * (1 - u) + 1.74 * u * u * (1 - u) + u * u * u < x) u += 0.0005;
    return s.from + (s.to - s.from) * (3 * s.y1 * u * (1 - u) * (1 - u) + 3 * u * u * (1 - u) + u * u * u);
  };
  const legs = [];
  for (const n of notches) {
    const t = n + late, was = legs[legs.length - 1];
    if (!was || t >= was.t + was.d) { const from = was ? was.to : 0; legs.push({ t, from, to: from + px, d: 200, y1: 0 }); continue; }
    const from = at(was, t), v = at(was, t) - at(was, t - 1), to = was.to + px;
    let d = Math.min(200, Math.max(100, (14 - Math.abs(to - from) / 60) * FRAME));
    if (v) d = Math.min(d, Math.abs((to - from) / v) * 2.5);
    legs.push({ t, from, to, d, y1: 0.42 * v * d / (to - from) });
  }
  return (t) => { const s = legs.filter((l) => l.t <= t).pop(); return s ? Math.round(at(s, t)) : 0; };
}
// How Firefox does (ScrollAnimationBezierPhysics.cpp), written out apart from the model's own in the same way: speeds are
// the slope of the curve itself, and the picture is made `late` ms after the page's own time.
function firefox(notches, px, late) {
  const spot = (s, t) => {
    if (t >= s.t + s.d) return s.to;
    let u = 0; const x = (t - s.t) / s.d;
    while (u < 1 && 3 * s.x1 * u * (1 - u) * (1 - u) + 1.8 * u * u * (1 - u) + u * u * u < x) u += 0.0005;
    return s.from + (s.to - s.from) * (3 * s.y1 * u * (1 - u) * (1 - u) + 3 * u * u * (1 - u) + u * u * u);
  };
  const legs = []; let turns = [];
  for (const n of notches) {
    const t = n + late, was = legs[legs.length - 1], on = was && t < was.t + was.d;
    if (!on) turns = [t - 300, t - 200, t - 100];
    const d = Math.min(200, Math.max(50, 2 * Math.floor((t - turns[0]) / 3)));
    turns = [turns[1], turns[2], t];
    const from = on ? spot(was, t) : was ? was.to : 0, to = (was ? was.to : 0) + px;
    const v = on ? (spot(was, t + 0.5) - spot(was, t - 0.5)) : 0, slope = v * d / (to - from), size = Math.hypot(1, slope);
    legs.push({ t, from, to, d, x1: 0.25 / size, y1: 0.25 * slope / size });
  }
  return (t) => { const s = legs.filter((l) => l.t <= t).pop(); return s ? Math.round(spot(s, t)) : 0; };
}
module.exports.firefox = firefox;
module.exports.chromium = chromium;
module.exports.FRAME = FRAME;
