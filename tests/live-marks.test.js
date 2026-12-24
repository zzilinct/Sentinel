'use strict';
// The live-scanning marks (masks.js mark() and tick()), drawn the same by the Windows overlay and the companion.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
require('../web/assets/js/masks.js');
const M = globalThis.SentinelMasks;
const HELMET = 'M32 11.6';

test('each severity reads without colour: its own seal shape and its own word', () => {
  const shapes = ['red', 'orange', 'yellow'].map((b) => M.mark('scam', b).replace(/#[0-9a-f]{6}/gi, ''));
  assert.equal(new Set(shapes).size, 3, 'red, orange and yellow differ by more than colour');
  assert.deepEqual(M.SEVERITY, { red: 'Danger', orange: 'Warning', yellow: 'Caution' });
});

test('a flagged mark is the threat\'s own mask in gold, vector and without document-wide ids', () => {
  for (const kind of ['scam', 'virus', 'malware']) {
    const svg = M.mark(kind, 'red');
    assert.ok(svg.includes(M.GLYPHS[kind]), `${kind} draws its own mask`);
    assert.equal(svg.split(M.GLYPHS[kind]).length - 1, 3, `${kind}: shadow, light and face`);
    assert.match(svg, /#d9b65f/i, 'gold face');
    assert.match(svg, /aria-hidden="true"/, 'decorative: the element holding it is named');
    // A gradient or clip id is shared by the whole host page, where it can clash or vanish with the first mark.
    assert.doesNotMatch(svg, /\sid=|url\(#/);
    assert.doesNotMatch(svg, /<image|data:/, 'no raster: sharp at any screen scale');
  }
  // An unknown severity still draws a seal, never nothing.
  assert.ok(M.mark('scam', 'purple').includes('<circle cx="50" cy="50"'));
});

test('danger in a live-scanning tile is a flat dark mask, unlike every other severity; the rest are mark()', () => {
  for (const kind of ['scam', 'virus', 'malware']) {
    const red = M.tile(kind, 'red');
    assert.equal(red.split(M.GLYPHS[kind]).length - 1, 1, `${kind}: one flat mask`);
    assert.match(red, /color:#0c0d10/);
    for (const b of ['orange', 'yellow']) assert.equal(M.tile(kind, b), M.mark(kind, b));
  }
  const css = read('desktop/src/pages/overlay.html'), ext = read('extension/src/content/sentinel.css');
  for (const s of [/\.mark\.is-red \{[^}]*background: var\(--c\);[^}]*clip-path: polygon/.exec(css), /\.sentinel-mask--red \{[^}]*background: currentColor !important;[^}]*clip-path: polygon/.exec(ext)]) assert.ok(s, 'filled, and cut like a stop sign');
});

/** desktop/src/overlay.js without Electron. */
function overlayModule() {
  const Module = require('module');
  const load = Module._load;
  Module._load = (req, ...rest) => (req === 'electron' ? {} : load(req, ...rest));
  try { return require('../desktop/src/overlay.js'); } finally { Module._load = load; }
}

test('a mark stands beside the title\'s words, not at the end of a link as wide as the column', () => {
  const { titleWidth } = overlayModule();
  // Titles measured on real pages (live-e2e pictures and links.jsonl): [name, box width, box height, drawn width].
  for (const [name, w, h, drawn] of [
    ['Login & Security | PayPal US', 628, 27, 263],
    ['PayPal', 628, 27, 64],
    ['Help Center - Personal Account PayPal https://securepayments.paypal.com \u203a cshelp \u203a personal', 333, 70, 277],
    ['Log in to your PayPal account PayPal https://www.paypal.com \u203a signin', 264, 71, 264]
  ]) {
    const got = titleWidth(name, w, h);
    assert.ok(got >= drawn && got <= drawn * 1.06 + 4, `${name}: ${got} for ${drawn}`);
  }
  // Bing draws the box around the words: the box is the answer. So it is for a card, a description, or no title.
  assert.equal(titleWidth('AirPods | Apple Official Site | Shop for the holidays', 533, 29), 0);
  assert.equal(titleWidth('Clearance AirPods Deals - Best Buy', 312, 24), 0);
  assert.equal(titleWidth('AirPods 5 Discover the magic of Active Noise Cancellation. Learn more', 251, 79), 0);
  assert.equal(titleWidth('Some page https://unrelated.example', 300, 70), 0, 'a site name that cannot be told from the title');
  assert.equal(titleWidth('', 300, 27), 0);
  // A long title in a column as wide as the other results' links (drawn 592 px): still beside its words.
  const long = 'Send Money, Pay Online or Set Up a Merchant Account - PayPal';
  assert.equal(titleWidth(long, 628, 27), 0);
  const got = titleWidth(long, 628, 27, true);
  assert.ok(got >= 588 && got <= 620, String(got));
});

test('where a mark goes: on the title\'s line, on whole screen pixels, its word only where there is room', () => {
  const src = read('desktop/src/pages/overlay-page.js').replace(/\r\n/g, '\n');
  const at = (dpr) => new Function('window', `${/var WORDED = [^\n]*\n/.exec(src)[0]}${/ {2}function snap\([^\n]*\n/.exec(src)[0]}${/function spot\([\s\S]*?\n {2}\}\n/.exec(src)[0]}; return spot;`)({ devicePixelRatio: dpr });
  const spot = at(1);
  const m = { x: 45, y: 283, w: 628, h: 27, tw: 269, badge: 'red' };
  assert.deepStrictEqual(spot(m, 1000, [m]), { x: 322, y: 286, w: 78, h: 22 });
  assert.equal(spot({ ...m, tw: 0 }, 1000, [m]).x, 681, 'no estimate: the end of the box');
  const beside = { x: 360, y: 280, w: 200, h: 27 };
  assert.equal(spot(m, 1000, [m, beside]).w, 22, 'another result in the way: the sign alone');
  assert.equal(spot(m, 380, [m]).w, 22, 'the page\'s edge in the way: the sign alone');
  assert.deepStrictEqual(spot({ x: 710, y: 75, w: 140, h: 200 }, 1000, []), { x: 826, y: 83, w: 16, h: 16 }, 'a picture card: inside its own corner');
  for (const dpr of [1.25, 1.5, 2]) for (const v of [{ ...m, x: 45.3, y: 283.1 }, { ...m, badge: null }]) {
    const p = at(dpr)(v, 1000, [v]);
    for (const k of ['x', 'y']) assert.ok(Math.abs(p[k] * dpr - Math.round(p[k] * dpr)) < 1e-6, `${dpr}: ${k} on a screen pixel`);
  }
});

test('the arrival never holds a mark back: its opacity starts at once, only its settling is staggered', () => {
  const css = read('desktop/src/pages/overlay.html'), ext = read('extension/src/content/sentinel.css');
  for (const at of ['.mark.is-in {', '.mark.is-red.is-in {']) {
    assert.match(css.slice(css.indexOf(at), css.indexOf('}', css.indexOf(at))), /animation: seen \.1s ease-out both, (pop|stamp) [^;]*var\(--d, 0ms\) both/);
  }
  assert.match(css, /@keyframes seen \{ from \{ opacity: 0; \} to \{ opacity: 1; \} \}/, 'and it ends seen: .mark alone is at 0');
  assert.match(css, /@keyframes pop \{ from \{ scale: \.8; \}/);
  assert.match(css, /@keyframes stamp \{ from \{ scale: 1\.22; \}/);
  assert.match(ext, /animation: sentinel-seen \.1s ease-out both, sentinel-in /);
  assert.match(ext, /animation-delay: 0ms, var\(--sentinel-delay, 0ms\);/);
  assert.doesNotMatch(/@keyframes sentinel-in \{[\s\S]*?\n\}/.exec(ext.replace(/\r/g, ''))[0], /opacity/);
});

test('a safe link gets a small tick, never a mask', () => {
  const t = M.tick();
  assert.doesNotMatch(t, new RegExp(HELMET));
  assert.equal((t.match(/<path /g) || []).length, 2, 'the shield and its tick');
  assert.match(t, /fill="currentColor"/, 'the clear colour comes from the element, never a threat colour');
});

test('the overlay and the companion draw the marks from masks.js, and the companion\'s copy is the same file', () => {
  assert.equal(read('extension/src/content/masks.js'), read('web/assets/js/masks.js'));
  const overlay = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  assert.match(overlay, /n\.innerHTML = m\.badge \? M\.tile\(m\.kind, m\.badge\) : M\.tick\(\);/);
  assert.doesNotMatch(overlay, /M\.svg\(m\.badge \? m\.kind : 'scam'\)/, 'no mask on a clear result');
  assert.match(overlay, /n\.setAttribute\('aria-label', 'Sentinel: '/);
  assert.match(overlay, /\.mark\.is-clear \{[^}]*background: none;[^}]*border: 0;/, 'the tick has no tile');
  assert.match(overlay, /@media \(forced-colors: active\) \{ \.mark \{ forced-color-adjust: none; \} \}/);
  const serp = read('extension/src/content/serp.js');
  assert.match(serp, /Masks\.tile\(threat, info\.badge\)/);
  assert.match(serp, /ok\.innerHTML = Masks\.tick\(\);/);
  assert.match(serp, /Masks\.SEVERITY\[info\.badge\]/);
  for (const f of ['mail.js', 'webchat.js']) {
    const code = read(`extension/src/content/${f}`);
    assert.match(code, /Masks\.tile\(t, verdict\.threats\[t\]\.badge\)/, f);
    assert.match(code, /Masks\.SEVERITY\[verdict\.threats\[t\]\.badge\]/, `${f} names the severity`);
  }
  const css = read('extension/src/content/sentinel.css');
  assert.match(css, /\.sentinel-mask \{[^}]*background: #0c0d10 !important;/, 'the same dark tile as the overlay');
  assert.doesNotMatch(css.slice(css.indexOf('.sentinel-mask--clear {')).split('}')[0], /opacity/, 'the tick is quiet by size, not faded below contrast');
  assert.match(css, /@media \(forced-colors: active\)/);
});

test('hover reasons: one plain sentence why a site is flagged, the same in the overlay, the companion\'s tip and its marks', () => {
  const { SENTENCES } = require('../server/lib/scan/plain');
  // Every sentence a reason can be, cut to the tip's length at a word, with no em dash.
  for (const [id, entry] of Object.entries(SENTENCES)) {
    for (let i = 1; i < entry.length; i += 2) {
      if (typeof entry[i] !== 'string') continue;
      const line = M.reasonLine([{ threat: 'scam', plain: entry[i], text: 'raw detail' }], 'scam');
      assert.ok(line.length > 0 && line.length <= 110, `${id}: ${line}`);
      assert.doesNotMatch(line, /\u2014/, id);
      if (entry[i].length <= 110) assert.equal(line, entry[i].replace(/\s+/g, ' ').trim(), id);
      else assert.match(line, /\S\u2026$/, `${id} is cut at a word`);
    }
  }
  // The reason about the threat the mark shows, then the strongest; an older server's detail; never empty.
  const reasons = [{ threat: 'virus', plain: 'A virus reason.' }, { threat: 'scam', plain: 'A scam reason.' }];
  assert.equal(M.reasonLine(reasons, 'scam'), 'A scam reason.');
  assert.equal(M.reasonLine(reasons, 'malware'), 'A virus reason.');
  assert.equal(M.reasonLine([{ threat: 'scam', text: 'Older server detail' }], 'scam'), 'Older server detail');
  assert.equal(M.reasonLine([], 'scam'), 'Open it with care.');
  assert.equal(M.reasonLine(undefined, 'scam'), 'Open it with care.');

  // The engine sends the plain sentence beside the detail.
  assert.match(read('server/lib/scan/engine.js'), /plain: plainFor\(\{ id: r\.id, detail: r\.text \}\) \|\| r\.text/);
  // The overlay's marks carry it when flagged, and for a note ("Nothing conclusive"), which must not read "Nothing found".
  assert.equal((read('desktop/src/watch.js').match(/reason: badge \|\| \(v\.overall && v\.overall\.level === 'caution'\) \? reasonLine\(v\.reasons, kind\) : ''/g) || []).length, 2);
  // The companion's search marks: no native title (it carried no reason, waited a second and never showed for the
  // keyboard), the reason in their name, and the shared tip on hover and focus.
  const serp = read('extension/src/content/serp.js');
  assert.doesNotMatch(serp, /\.title = |title=/, 'no native title on a mark');
  assert.match(serp, /aria-label', `Sentinel: \$\{Masks\.SEVERITY\[info\.badge\] \|\| 'Caution'\}, \$\{info\.label\}\. \$\{Masks\.reasonLine\(verdict\.reasons, threat\)\}`/);
  assert.match(serp, /'focusin'[^\n]*tipShow\(m, 0\)/);
  assert.match(serp, /'pointerover'[^\n]*tipShow\(m, 250\)/);
  const hover = read('extension/src/content/hover.js');
  assert.match(hover, /reason: Masks\.reasonLine\(verdict\.reasons, threat\)/);
  assert.match(hover, /el\.querySelector\('p'\)\.textContent = line\.reason/, 'set as text, never as HTML');
  assert.doesNotMatch(hover, /nowrap/, 'a reason wraps to a second line instead of being cut off');
  assert.match(hover, /reason: '', host \}/, 'a clear link gets no reason');
});

test('the overlay\'s digits tell a verdict only where its mark shows: Serious only never tints a safe link green', () => {
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  const src = /function digLinks\(\) \{[\s\S]*?\r?\n {2}\}\r?\n/.exec(html)[0];
  const current = [
    { x: 0, y: 0, w: 10, h: 10, pending: false, badge: null },
    { x: 0, y: 20, w: 10, h: 10, pending: false, badge: 'yellow' },
    { x: 0, y: 40, w: 10, h: 10, pending: false, badge: 'red' },
    { x: 0, y: 60, w: 10, h: 10, pending: true, badge: null }
  ];
  const colours = (level) => new Function('M', 'current', 'marksLevel', 'shiftX', 'shiftY', 'DIG_COLOR', `${src}; return digLinks();`)(
    M, current, level, 0, 0, { yellow: 'yellow', orange: 'orange', red: 'red' }).map((l) => l.color);
  assert.deepStrictEqual(colours('all'), ['green', 'yellow', 'red', null]);
  assert.deepStrictEqual(colours('risky'), [null, 'yellow', 'red', null]);
  assert.deepStrictEqual(colours('danger'), [null, null, 'red', null], 'Serious only: no green, no yellow');
});

test('a mark that is no longer wanted eases out, as the Motion setting allows, instead of vanishing', () => {
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js')).replace(/\r\n/g, '\n');
  assert.match(html, /if \(!seen\[key\]\) \{ dropMark\(n\); nodes\.delete\(key\); \}/, 'scrolled away or left out by Marks beside links');
  assert.match(html, /function dropMark\(n\) \{\n\s+if \(document\.documentElement\.dataset\.motion === 'off'\) \{ n\.remove\(\); return; \}/, 'Off: gone at once');
  assert.match(html, /n\.style\.opacity = cs\.opacity;/, 'from where it is, not from the hidden base style');
  assert.match(html, /\.mark\.is-out \{ animation: mark-out \.16s/, 'Full: a short shrink and fade');
  assert.match(html, /:root\[data-motion="calm"\] \.mark\.is-out \{ animation-name: mark-fade; \}/, 'Calm: a fade only');
  assert.ok(html.indexOf('.mark.is-out {') > html.indexOf('.mark.is-pending {') && html.indexOf('.mark.is-out {') > html.indexOf('.mark.is-in {'), 'leaving wins over arriving and waiting');
});

test('the overlay\'s tip never covers another mark: below, else above, else beside the mark', () => {
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js')).replace(/\r\n/g, '\n');
  const tipSpot = new Function(`${/function tipSpot\([\s\S]*?\n {2}\}\n/.exec(html)[0]}; return tipSpot;`)();
  // An inbox: a mark on every 40 px row, in one column (live-e2e: the tip below hid the next row's tick).
  const column = [43, 83, 163, 203, 243].map((y) => [911, y]);
  const inbox = tipSpot(911, 123, 300, 64, 1016, 636, column);
  assert.deepStrictEqual(inbox, { left: 587, top: 91 }, 'to the left of the column');
  assert.ok(!column.some(([x, y]) => x > inbox.left - 14 && x < inbox.left + 314 && y > inbox.top - 14 && y < inbox.top + 78));
  assert.deepStrictEqual(tipSpot(400, 200, 300, 64, 1016, 636, [[400, 330]]), { left: 250, top: 220 }, 'nothing below: below, as before');
  assert.deepStrictEqual(tipSpot(400, 200, 300, 64, 1016, 636, [[420, 250]]), { left: 250, top: 116 }, 'a mark just below: above');
  assert.deepStrictEqual(tipSpot(400, 600, 300, 64, 1016, 636, []), { left: 250, top: 516 }, 'at the bottom of the page: above');
  assert.match(html, /var at = tipSpot\(hit\._cx \+ shiftX, hit\._cy \+ shiftY, tip\.offsetWidth, tip\.offsetHeight/);
});

test('the first scroll after a rest: the key time is read against the first pixel report after it, and a missing one fails', () => {
  const { wake, WAKE_MS } = require('../scripts/marks-at-rest.js');
  const k = 1700000000000;
  const trace = [`# quiet key ${k}`, `P ${k + 300} 5 -30`, 'P 12.3 -30 0', `# quiet key ${k + 20000}`, `P ${k + 20000 + 1100} 5 -30`, `# quiet key ${k + 40000}`, 'P 99.9 -30 0'].join('\n');
  assert.deepStrictEqual(wake(trace).map((x) => x.ms), [300, 1100, null]);
  assert.ok(300 <= WAKE_MS && 1100 > WAKE_MS);
});

test('1.21.5: Page Down on a quiet page: a page jump the follower cannot line up is told to the marks at once, and a missing report fails', () => {
  const { wake, JUMP_MS } = require('../scripts/marks-at-rest.js');
  const k = 1700000000000;
  const trace = [`# quiet page-down ${k}`, `P ${k + 90} 5 0 lone`, `# quiet page-down ${k + 20000}`, `P ${k + 20000 + 700} 5 0 lone`, `# quiet page-down ${k + 40000}`, 'P 99.9 0 lone'].join('\n');
  assert.deepStrictEqual(wake(trace, 'quiet page-down').map((x) => x.ms), [90, 700, null]);
  assert.ok(90 <= JUMP_MS && 700 > JUMP_MS);
  // The reader: a changed band that no shift lines up, with a key or the mouse used within half a second, is reported (lone, dy 0).
  const s = read('desktop/src/watch.js');
  assert.match(s, /else if \(!sure && Changed\(prev, cur\) && SW\.IdleMs\(\) < 500\) \{\s*lone = true; Watch\(400\);\s*Console\.Out\.WriteLine\("\{\\"px\\":\{\\"dy\\":0,/);
  assert.match(s, /static bool Changed\(int\[\] a, int\[\] b\) \{[\s\S]*?< 40\) return false;[\s\S]*?return hi - lo >= 600;/, 'the same two tests Shift starts with: it changed, and the band has detail');
});
