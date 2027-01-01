'use strict';
/**
 * The corner island (desktop/src/pages/overlay.html): its page script run against a small stand-in page. What is on
 * real screens (the spring, the pointer through a real window, Win+Alt+I, idle CPU) is proved on a GitHub Windows
 * runner (scripts/desktop-e2e.ps1, scripts/review-shots.js); this checks what it says and when it opens.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
const main = read('desktop/src/main.js');
const overlay = read('desktop/src/overlay.js');
const watchSrc = read('desktop/src/watch.js');
const COLORS = { red: '#e5484d', orange: '#f08a24', yellow: '#f5c542', clear: '#4cb782' };
const SEVERITY = { red: 'Danger', orange: 'Warning', yellow: 'Caution' };
require('../web/assets/js/masks.js');
const REAL = globalThis.SentinelMasks;

function island() {
  const code = read('desktop/src/pages/overlay-page.js');
  const el = (id) => {
    const classes = new Set();
    const e = {
      id, kids: [], hidden: false, text: '', get textContent() { return e.text; }, set textContent(t) { e.text = t; e.kids = []; },
      innerHTML: '', offsetWidth: 100, offsetHeight: 180, dataset: {},
      vars: {}, style: { setProperty(k, v) { e.vars[k] = v; }, removeProperty(k) { delete e.vars[k]; }, transform: '' },
      classList: { add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
      appendChild(k) { e.kids.push(k); e.lastChild = k; },
      remove() {}, querySelector: () => el(), getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
      getAnimations: () => [], focus() { focused.el = id; }, removeAttribute() {}, setAttribute() {},
      querySelectorAll: () => e.kids.filter((k) => !k.classList.contains('is-out'))
    };
    return e;
  };
  const focused = {};
  const els = {};
  const handlers = {};
  const listeners = {};
  const timers = new Map();
  let nextTimer = 1;
  let clock = 0;
  const calls = [];
  const ctx = {
    performance: { now: () => clock },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    getComputedStyle: () => ({ opacity: '1', scale: 'none' }),
    setTimeout: (f, ms) => { timers.set(nextTimer, { f, at: clock + (ms || 0) }); return nextTimer++; },
    clearTimeout: (t) => timers.delete(t),
    localStorage: { getItem: () => null, setItem() {} },
    location: { search: '' },
    Map, Set, Math, Number, String, Boolean, console, Promise,
    document: { getElementById: (id) => (els[id] = els[id] || el(id)), createElement: () => el(), createTextNode: (t) => ({ text: t }), body: el(), documentElement: { dataset: {} } }
  };
  ctx.window = Object.assign(ctx, {
    innerWidth: 1000, innerHeight: 700,
    addEventListener: (n, f) => { listeners[n] = f; },
    SentinelMasks: { COLORS, SEVERITY, svg: () => '', mark: () => '', tile: () => '', tick: () => '', setMetal() {}, shows: REAL.shows },
    SentinelLook: require('../web/assets/js/look.js'),
    SentinelScroll: require('../desktop/src/pages/scroll-model.js'),
    sentinelOverlay: { on: (n, f) => { handlers[n] = f; }, interact: (on) => calls.push(['interact', on]), act: (a) => calls.push(['act', a]) }
  });
  vm.runInNewContext(code, ctx);
  const tick = (ms) => {
    clock += ms;
    for (const [id, t] of [...timers]) if (t.at <= clock && timers.delete(id)) t.f();
  };
  const send = (name, p) => handlers[name](p);
  const label = els.cornerLabel;
  return {
    els, calls, focused, send, tick,
    words: () => { const k = label.kids.filter((x) => !x.classList.contains('is-out')); return k.length ? k[k.length - 1].innerHTML.replace(/<\/?b>/g, '') : ''; },
    pointer: (x, y) => handlers['overlay:pointer'](x === null ? null : { x, y }),   // as the reader says it
    mouseleave: () => listeners.mouseleave(),
    key: (key) => listeners.keydown({ key, preventDefault() {} }),
    tab: (ev) => listeners.keydown(ev),
    setActive: (id) => { ctx.document.activeElement = els[id]; },
    blur: () => listeners.blur(),
    isOpen: () => els.corner.classList.contains('is-open'),
    links: () => els.panelLinks.kids.map((li) => `${li.kids[0].textContent}${li.kids[1].text}`)
  };
}

const on = (o, p) => { o.send('overlay:watching', { private: false, fullscreen: false, key: 'Win+Alt+I' }); o.send('overlay:page', p); };
const marks = (...tiers) => ({ epoch: 1, marks: tiers.map((t, i) => ({ x: 0, y: i * 40, w: 100, h: 20, k: `k${i}`, ...(t === 'pending' ? { pending: true } : t === 'clear' ? {} : { badge: t, kind: 'scam', label: 'Phishing' }) })) });

test('at rest it says what is known in a few words, and nothing it does not know', () => {
  const o = island();
  on(o, { host: 'example.com' });
  assert.equal(o.words(), 'Checking');
  o.send('overlay:verdict', { badge: null });     // a new page has begun: not a verdict
  assert.equal(o.words(), 'Checking');
  o.send('overlay:verdict', { badge: null, label: 'No issues found', why: '' });
  assert.equal(o.words(), 'No issues found', 'the scanner\'s own words');
  on(o, { host: 'example.com' });
  o.send('overlay:verdict', { badge: null, unchecked: true });
  assert.equal(o.words(), 'Not checked', 'a failed check never stays "Checking"');
  o.send('overlay:page', null);
  assert.equal(o.words(), 'Watching', 'no page, no claim about one');
});

test('a results page shows its links: seen on this page, each once, worst first', () => {
  const o = island();
  on(o, { host: 'www.bing.com', search: true });
  o.send('overlay:verdict', { badge: null, label: 'Search results' });
  assert.equal(o.words(), 'Watching');
  o.send('overlay:marks', marks('pending', 'pending'));
  assert.equal(o.words(), 'Checking links');
  o.send('overlay:marks', marks('clear', 'clear'));
  assert.equal(o.words(), '2 links checked');
  // Scrolled: the first two left the screen, they still count, and a verdict replaces "pending" instead of adding.
  o.send('overlay:marks', { epoch: 2, marks: [{ x: 0, y: 0, w: 1, h: 1, k: 'k9', badge: 'orange', kind: 'scam', label: 'Phishing' }] });
  assert.equal(o.words(), '1 flagged');
  o.send('overlay:open');
  assert.deepEqual(o.links(), ['1 Warning', '2 No warning']);
  // A new page starts from nothing.
  o.key('Escape');
  on(o, { host: 'example.com' });
  o.send('overlay:open');
  assert.deepEqual(o.links(), []);
  assert.equal(o.els.panelLinks.hidden, true, 'no links seen: no row, not a zero');
});

test('marks beside links: fewer marks, the same count, and a change shows at once', () => {
  const o = island();
  on(o, { host: 'www.bing.com', search: true });
  o.send('overlay:marks', { ...marks('clear', 'yellow', 'orange', 'pending'), level: 'danger' });
  assert.equal(o.els.marks.kids.length, 1, 'serious only: the warning mark alone');
  assert.equal(o.words(), '2 flagged', 'the island still counts every link');
  o.send('overlay:open');
  assert.deepEqual(o.links(), ['1 Warning', '1 Caution', '1 No warning', '1 Being checked']);
  o.key('Escape');
  // A hidden safe link explains nothing under the pointer.
  o.pointer(118, 10);
  assert.equal(o.els.tip.classList.contains('is-on'), false);
  o.send('overlay:level', { marks: 'risky' });
  assert.equal(o.els.marks.kids.length, 2, 'risky links: the caution mark joins it, without a new read');
  o.send('overlay:level', { marks: 'all' });
  assert.equal(o.els.marks.kids.length, 4, 'every link: the tick and the waiting dot come back');
  // The companion draws the marks in the page itself (handover.js): none here, the island's count as before.
  o.send('overlay:level', { marks: 'page' });
  assert.equal(o.els.marks.querySelectorAll().length, 0);
  assert.equal(o.words(), '2 flagged');
  o.send('overlay:marks', { ...marks('clear', 'yellow', 'orange', 'pending'), level: 'page' });
  assert.equal(o.els.marks.querySelectorAll().length, 0);
  assert.equal(o.words(), '2 flagged');
});

test('a hovered link does not unsay the page\'s verdict', () => {
  const o = island();
  on(o, { host: 'example.com' });
  o.send('overlay:verdict', { badge: null, label: 'No issues found' });
  o.send('overlay:marks', marks('clear'));
  assert.equal(o.words(), 'No issues found');
});

test('the pointer: it stays out of the way, and only a resting pointer opens it', () => {
  const o = island();
  on(o, { host: 'example.com' });
  const overIsland = [950, 595];   // 1000x700 page: the pill ends 18 px in and 88 px up
  o.pointer(500, 300);
  assert.equal(o.els.corner.classList.contains('is-shy'), false);
  o.pointer(...overIsland);
  assert.equal(o.els.corner.classList.contains('is-shy'), true, 'fades so the page under it can be seen');
  o.tick(200);
  assert.equal(o.isOpen(), false);
  assert.deepEqual(o.calls, [], 'clicks still go to the page while the pointer is only passing');
  o.pointer(300, 300);   // moved on: no opening
  o.tick(600);
  assert.equal(o.isOpen(), false);
  o.pointer(...overIsland);
  o.pointer(overIsland[0] + 3, overIsland[1]);   // a tremor does not restart the wait
  o.tick(401);
  assert.equal(o.isOpen(), true);
  assert.deepEqual(o.calls, []);
  // Only now, and only while the pointer is on it, does the window take the pointer.
  o.pointer(...overIsland);
  assert.deepEqual(o.calls, [['interact', true]]);
  o.pointer(100, 100);
  assert.deepEqual(o.calls, [['interact', true], ['interact', false]], 'off the panel, clicks go to the page at once');
  assert.equal(o.isOpen(), true, 'a slip off it does not close it at once');
  o.pointer(...overIsland);
  o.tick(800);
  assert.equal(o.isOpen(), true);
  o.pointer(100, 100);
  o.tick(601);
  assert.equal(o.isOpen(), false, 'collapses by itself');
});

test('at rest it folds into its mask and leaves the corner to the page; a flagged page never folds; new trouble unfolds it', () => {
  const size = (o) => [o.els.corner.vars['--w'], o.els.corner.vars['--h']].join('x');
  const o = island();
  on(o, { host: 'www.bing.com', search: true });
  o.send('overlay:marks', marks('clear', 'clear'));
  assert.equal(size(o), '146x34', 'its words first');
  o.tick(4300);
  assert.equal(size(o), '28x28');
  // The words are kept for the pointer and the panel, and where the pill was, the pointer opens nothing now.
  assert.equal(o.words(), '2 links checked');
  o.pointer(900, 595);
  o.tick(500);
  assert.equal(o.isOpen(), false);
  o.send('overlay:marks', marks('clear', 'clear', 'clear'));
  assert.equal(size(o), '28x28', 'more of the same says nothing');
  o.send('overlay:marks', marks('clear', 'clear', 'red'));
  assert.equal(size(o), '146x34', 'a flagged link does');
  assert.equal(o.els.corner.vars['--c'], COLORS.red);
  o.tick(4300);
  assert.equal(size(o), '28x28');
  assert.equal(o.els.corner.vars['--c'], COLORS.red, 'folded, its mask still says so');
  o.send('overlay:verdict', { badge: 'red', kind: 'scam', label: 'Phishing' });
  o.tick(20000);
  assert.equal(size(o), '146x34', 'a dangerous page keeps its words');
  assert.equal(o.els.corner.classList.contains('is-danger'), true);
  o.send('overlay:open');
  assert.equal(o.els.panelDo.textContent, 'Leave this page. Do not enter anything on it.');
});

test('new trouble leaves it folded while its words would lie over a mark, and the mask takes the colour', () => {
  const size = (o) => [o.els.corner.vars['--w'], o.els.corner.vars['--h']].join('x');
  // The pill stands at the right, 88 px up in a window of 1000 by 700: its middle is at 595. An inbox row at that height, and one far above.
  const row = (k, y, badge) => ({ k, x: 0, y, w: 960, h: 40, row: true, badge, kind: badge ? 'scam' : null, label: badge ? 'Phishing' : '' });
  for (const [y, want] of [[575, '28x28'], [300, '146x34']]) {
    const o = island();
    on(o, { host: 'mail.google.com' });
    o.send('overlay:marks', { epoch: 1, marks: [row('a', 100), row('b', y)] });
    o.tick(4300);
    assert.equal(size(o), '28x28');
    o.send('overlay:marks', { epoch: 2, marks: [row('a', 100, 'red'), row('b', y)] });
    assert.equal(size(o), want, `a mark at ${y}`);
    assert.equal(o.els.corner.vars['--c'], COLORS.red);
  }
});

test('hidden for full-screen video, unless the page is dangerous', () => {
  assert.match(html, /\.corner\.is-on\.is-quiet:not\(\.is-flagged\) \{ opacity: 0; \}/);
  const o = island();
  on(o, { host: 'video.example' });
  o.send('overlay:watching', { fullscreen: true });
  o.pointer(950, 595);
  o.tick(500);
  assert.equal(o.isOpen(), false, 'a hidden island does not open under a game or a film');
  o.send('overlay:verdict', { badge: 'red', kind: 'scam', label: 'Phishing' });
  o.pointer(951, 595);
  o.tick(500);
  assert.equal(o.isOpen(), true);
});

test('the panel: verdict and reason, and the pause only for a site checked and found clean', () => {
  const o = island();
  on(o, { host: 'shop.example' });
  o.send('overlay:open');
  assert.equal(o.els.panelVerdict.textContent, 'Checking this site');
  assert.equal(o.els.panelPause.hidden, true, 'not before a verdict');
  assert.equal(o.els.panelWhy.hidden, true);
  o.send('overlay:verdict', { badge: null, label: 'No issues found', why: 'Listed by no threat feed.' });
  assert.equal(o.els.panelSite.textContent, 'shop.example');
  assert.equal(o.els.panelVerdict.textContent, 'No issues found');
  assert.equal(o.els.panelWhy.textContent, 'Listed by no threat feed.');
  assert.equal(o.els.panelPause.hidden, false);
  o.send('overlay:verdict', { badge: 'orange', kind: 'scam', label: 'Likely phishing', why: 'Pretends to be PayPal' });
  assert.equal(o.els.panelVerdict.textContent, 'Warning: Likely phishing');
  assert.equal(o.els.panelPause.hidden, true, 'a flagged page can never be paused from here');
  o.key('Escape');
  // A results page, a private window, a page the scanner could not check: nothing to pause.
  for (const p of [{ host: 'www.bing.com', search: true }, { host: null, private: true }]) {
    const q = island();
    on(q, p);
    q.send('overlay:verdict', { badge: null, label: 'No issues found', why: 'the reason' });
    q.send('overlay:open');
    assert.equal(q.els.panelPause.hidden, true, JSON.stringify(p));
    if (p.private) { assert.equal(q.els.panelSite.textContent, 'Private window'); assert.equal(q.els.panelWhy.hidden, true); }
  }
});

test('pause and resume go through the app, which decides; the page only reports', () => {
  const o = island();
  on(o, { host: 'shop.example' });
  o.send('overlay:verdict', { badge: null, label: 'No issues found' });
  o.send('overlay:open');
  o.els.panelPause.onclick();
  assert.deepEqual(o.calls.filter((c) => c[0] === 'act'), [['act', 'pause']]);
  assert.equal(o.els.panelVerdict.textContent, 'No issues found', 'not paused until the app says so');
  o.send('overlay:paused', { locked: true });
  assert.match(o.els.panelWhy.textContent, /Locked by a parent/);
  assert.equal(o.words(), 'No issues found');
  o.send('overlay:paused', { paused: true });
  assert.equal(o.words(), 'Paused here');
  assert.equal(o.els.panelPause.textContent, 'Check this site again');
  o.els.panelPause.onclick();
  assert.deepEqual(o.calls.filter((c) => c[0] === 'act').pop(), ['act', 'resume']);
  o.send('overlay:paused', { paused: false });
  assert.equal(o.words(), 'Checking');
});

test('a button answers the release alone (the window eats the press), and once when a click follows it', () => {
  const o = island();
  on(o, { host: 'shop.example' });
  o.send('overlay:verdict', { badge: null, label: 'No issues found' });
  o.send('overlay:open');
  const acts = () => o.calls.filter((c) => c[0] === 'act').length;
  o.els.panelPause.onmouseup({ button: 2 });
  assert.equal(acts(), 0, 'not the right button');
  o.els.panelPause.onmouseup({ button: 0 });
  assert.equal(acts(), 1);
  o.els.panelPause.onclick();
  assert.equal(acts(), 1, 'the click after that release does nothing more');
  o.tick(1);
  o.els.panelPause.onclick();
  assert.equal(acts(), 2, 'Enter or Space on its own is a click');
});

test('the app keeps the rule: one clean site, an hour, memory only, under the parent lock', () => {
  const body = main.slice(main.indexOf('function islandAction('), main.indexOf('const ISLAND_KEY'));
  assert.match(body, /!page\.host \|\| page\.host !== islandHost \|\| page\.badge\) return;/, 'never a flagged page, whatever the panel says');
  assert.match(body, /lock\.guard\(`live checks on \$\{page\.host\} off`, true\)/);
  assert.match(main, /const SITE_PAUSE_MS = 60 \* 60 \* 1000;/);
  assert.doesNotMatch(body, /store\.set/, 'a site\'s name is not written to disk');
  assert.match(main, /islandHost = page && !page\.private \? escapeKey\(page\) : null;/, 'never a private window\'s site');
  assert.match(main, /paused: \(host\) => sitePaused\(host\)/);
  for (const fn of ['async function onLinks(msg) {', 'async function onHover(h) {', 'async function onMail(msg) {']) {
    assert.match(watchSrc.slice(watchSrc.indexOf(fn)), /^[^\n]*\n\s*if \(sitePaused\(\)\) return;/, fn);
  }
  assert.match(watchSrc, /if \(sitePaused\(\)\) return;\r?\n\s*settleTimer = setTimeout/);
});

test('keyboard: its shortcut brings the keyboard in, Escape or leaving gives it back, and it never closes by a timer', () => {
  const o = island();
  on(o, { host: 'shop.example' });
  o.send('overlay:open');
  assert.equal(o.focused.el, 'panelOpen', 'no pause on offer yet: the first button there is');
  o.tick(60000);
  assert.equal(o.isOpen(), true, 'someone reading with a screen reader gets all the time they need');
  o.key('Escape');
  assert.equal(o.isOpen(), false);
  assert.deepEqual(o.calls.pop(), ['act', 'released']);
  o.send('overlay:verdict', { badge: null, label: 'No issues found' });
  o.send('overlay:open');
  assert.equal(o.focused.el, 'panelPause');
  o.blur();
  assert.equal(o.isOpen(), false);
  assert.deepEqual(o.calls.pop(), ['act', 'released']);
  // The shortcut is held only while a browser is in front.
  assert.match(main, /syncIslandKey\(Boolean\(rect\)\);\r?\n\s*overlay\.setWindow\(rect\);/);
  assert.match(main, /globalShortcut\.register\(ISLAND_KEY, \(\) => overlay\.keyboard\(watch\)\)/);
  // The reader goes on watching the browser while the panel has the keyboard, and the keyboard goes back to it.
  assert.match(watchSrc, /if \(\$overlayH -ne \[IntPtr\]::Zero -and \$h -eq \$overlayH\) \{ continue \}/);
  assert.match(overlay, /if \(giveBack\) giveBack\(\);/);
  assert.doesNotMatch(overlay, /win\.blur\(\)/, 'blur() handed the keyboard to Sentinel\'s own window on a real desktop');
  assert.ok(watchSrc.includes("if ($cmd -eq 'back' -and $overlayH -ne [IntPtr]::Zero -and $browserH -ne [IntPtr]::Zero -and [SW]::GetForegroundWindow() -eq $overlayH) { [SW]::Front($browserH) }"), 'never taken from wherever the person has gone');
});

test('Tab stays in the panel: one button or two, it never leaves the window', () => {
  const o = island();
  on(o, { host: 'shop.example' });
  o.send('overlay:verdict', { badge: null, label: 'No issues found' });
  o.send('overlay:open');
  const seen = [];
  const press = (shiftKey) => { let prevented = false; o.tab({ key: 'Tab', shiftKey, preventDefault() { prevented = true; } }); assert.ok(prevented); seen.push(o.focused.el); };
  o.setActive('panelPause'); press(false);
  o.setActive('panelOpen'); press(false);
  o.setActive('panelPause'); press(true);
  assert.deepEqual(seen, ['panelOpen', 'panelPause', 'panelOpen']);
  o.send('overlay:verdict', { badge: 'yellow', kind: 'scam', label: 'Suspicious' });
  o.setActive('panelOpen'); press(false);
  assert.equal(o.focused.el, 'panelOpen', 'the one button keeps the focus');
});

test('it is labelled, keeps out of the tab order closed, respects reduced motion, and rests without a frame', () => {
  assert.match(html, /id="corner" role="region" aria-label="Sentinel, this page"/);
  assert.match(html, /id="panel" tabindex="-1" aria-labelledby="panelSite panelVerdict" aria-describedby="panelWhy"/);
  assert.match(html, /\.panel \{[^}]*visibility: hidden;/);
  assert.match(html, /<button type="button" id="panelPause">/);
  assert.match(html, /\.isl__rim, \.isl__sheet, \.corner\.is-folding \.isl__rim, \.corner\.is-folding \.isl__sheet \{ transition: none; \}/);
  assert.match(html, /@media \(forced-colors: active\) \{ \.corner \{ forced-color-adjust: none; \} \}/);
  // Solid dark fill in every theme (a dynamic island), so it reads the same on light and dark pages; only the accent
  // follows the app (look.js dark()). Nothing scaled, nothing looping.
  assert.match(html, /\.isl__sheet \{[^}]*background: var\(--sheet\);/);
  assert.match(html, /:root \{ --sheet: #0c0d10;/);
  assert.doesNotMatch(html, /--sheet: #f6f1e7/, 'no light island');
  assert.match(html, /<script src="paint\.js" data-dark><\/script>/);
  assert.match(read('desktop/src/pages/paint.js'), /'dark' in document\.currentScript\.dataset \? L\.dark\(q\) : q/);
  const islandCss = html.slice(html.indexOf('.corner {'), html.indexOf('.mark {'));
  assert.doesNotMatch(islandCss, /infinite|scale\((?!\.97)/);
  assert.ok(!html.includes('—'), 'no em dash');
  assert.doesNotMatch(html, /will-change:[^;]*clip-path/);
});

test('the corner pill in the companion is the same shape, and no longer pulses for ever', () => {
  const serp = read('extension/src/content/serp.js');
  const chip = serp.slice(serp.indexOf('.chip{'), serp.indexOf('</style>', serp.indexOf('.chip{')));
  assert.match(chip, /right:18px;bottom:18px/);
  assert.match(chip, /clip-path:inset\(0 0 0 calc\(100% - 34px\) round 17px\)/);
  assert.doesNotMatch(chip, /infinite|pulse/);
  assert.equal(chip.match(/linear\([^)]*\)/)[0], html.match(/--spring: (linear\([^)]*\))/)[1]);
  assert.equal(read('extension/src/content/alarm.js'), read('extension/src/content/alarm.page.js'), 'the page world\'s copy');
  assert.match(read('extension/src/content/alarm.js'), /@keyframes isl\{from\{clip-path:inset\(calc\(100% - 34px\) 0 0 calc\(100% - 34px\) round 17px\)\}/);
});

test('the check of app and add-on together looks for no mark where the pill unfolds (it took the pill for a mark on an honest row)', () => {
  const read = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8');
  const both = read('scripts/live-both.js'), list = read('scripts/verify-web/72-handover.js');
  const edge = Number((/#box\{right:(\d+)px!important\}/.exec(both) || /#box\{[^}]*right:(\d+)px/.exec(list))[1]);
  const right = Number(/\.corner \{ position: absolute; right: (\d+)px/.exec(read('desktop/src/pages/overlay.html'))[1]);
  // From the window's right edge: a mark's place ends 62 px inside the list; the pill is its mask (34), 12 and its words ("99 flagged", under 90).
  assert.ok(edge + 62 > right + 34 + 12 + 90, `a mark ends ${edge + 62} px from the edge, the pill begins at ${right + 136}`);
});

test('the window\'s own "the pointer left" counts only while it takes the pointer; the reader\'s always does', () => {
  const open = () => { const o = island(); on(o, { host: 'example.com' }); o.pointer(950, 595); o.tick(401); o.pointer(950, 595); assert.deepEqual(o.calls, [['interact', true]]); return o; };
  let o = open();
  o.pointer(100, 100);      // off the panel: the pointer goes back to the browser, and the window hears that it left
  o.mouseleave();
  assert.equal(o.isOpen(), true, 'the panel waits its 600 ms for the pointer to come back');
  o.tick(601);
  assert.equal(o.isOpen(), false);
  o = open();
  o.mouseleave();           // straight off the page
  assert.equal(o.isOpen(), false);
  o = open();
  o.pointer(null);
  assert.equal(o.isOpen(), false);
  assert.deepEqual(o.calls[1], ['interact', false]);
});
