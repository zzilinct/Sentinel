'use strict';
// The live-scanning overlay's own script (desktop/src/pages/overlay-page.js), run with a stand-in page: time, frames and
// every message are driven by the test. Not a test file itself.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pages = path.join(__dirname, '..', 'desktop', 'src', 'pages');

/** @param {{ code?: string }} [opts] code: another version of the overlay's script (a replay of an older one) */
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
  const handlers = {};
  const log = [];
  let now = 0;
  let queued = [];
  const ctx = {
    performance: { now: () => now },
    requestAnimationFrame: (f) => { queued.push(f); return queued.length; },
    cancelAnimationFrame: () => { queued = []; },
    setTimeout: () => 0, clearTimeout: () => {}, getComputedStyle: () => ({ opacity: '1', scale: 'none' }),
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: Boolean(opts.jumps), addEventListener() {} }),
    location: { search: opts.trace ? '?trace=1' : '' },
    Map, Set, Math, Number, String, Boolean, console: { log: (line) => log.push(line) },
    document: { getElementById: (id) => (els[id] = els[id] || el()), createElement: el, createTextNode: () => el(), body: el(), documentElement: { dataset: {}, style: { setProperty() {} } } }
  };
  ctx.window = Object.assign(ctx, { innerWidth: 1000, innerHeight: 700, addEventListener() {}, screenX: 0, screenY: 0, devicePixelRatio: 1,
    SentinelMasks: { COLORS: {}, SEVERITY: {}, svg: () => '', tile: () => '', tick: () => '', setMetal() {}, shows: () => true },
    SentinelLook: require('../web/assets/js/look.js'), sentinelOverlay: { on: (n, f) => { handlers[n] = f; } } });
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const at = (t) => { const m = /,\s*(-?[\d.]+(?:e-?\d+)?)px,\s*0\)/.exec(t || ''); return m ? Number(m[1]) : 0; };
  const shift = () => at(els.marks.style.transform);
  return {
    log,
    clip: () => (els.clip ? els.clip.style : {}),
    send: (name, p) => handlers[name](JSON.parse(JSON.stringify(p === undefined ? null : p))),
    stepAside: () => els.marks.classList.contains('is-moving'),
    /** Where every mark is drawn now: its top on the screen, and what it says. Leaving ones are left out. */
    marks: () => els.marks.kids.filter((n) => !n.classList.contains('is-out')).map((n) => ({ y: Number(/ (-?[\d.]+)px$/.exec(n.style.translate)[1]) + shift(), state: n.dataset.state })),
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
