'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const G = require('../web/assets/js/momentum.js');
const Masks = require('../web/assets/js/masks.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const SIZES = [[1366, 700, 12], [1920, 760, 12], [1024, 620, 12], [360, 640, 8], [390, 700, 8]];

test('the masks rest apart from one another, whole inside the stage, on a computer and on a phone', () => {
  for (const [W, H, n] of SIZES) {
    const L = G.layout(W, H, n);
    assert.equal(L.homes.length, n);
    for (const h of L.homes) {
      assert.ok(h.x >= L.D / 2 && h.x <= W - L.D / 2 && h.y >= L.D / 2 && h.y <= H - L.D / 2, `${W}x${H}: a mask spills out of the stage`);
    }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      assert.ok(Math.hypot(L.homes[i].x - L.homes[j].x, L.homes[i].y - L.homes[j].y) >= 2 * L.r, `${W}x${H}: masks ${i} and ${j} overlap at rest`);
    }
    assert.ok(L.D >= (W < 640 ? 90 : 150), `${W}x${H}: masks of ${L.D} px are too small to read`);
  }
});

function run(w, seconds, ptr, calm) { for (let t = 0; t < seconds; t += 1 / 60) G.step(w, 1 / 60, ptr, calm); return w; }

test('the masks fly out of the tunnel to their places and come to rest, never overlapping or leaving the stage', () => {
  const w = G.world(1366, 700, 12);
  assert.ok(w.bodies.every((b) => b.sc === 0 && b.x === 683 && b.y === 350), 'they start at the far end');
  run(w, 14, null, true);
  for (const b of w.bodies) {
    assert.ok(b.sc === 1, 'fully arrived');
    assert.ok(Math.hypot(b.x - b.hx, b.y - b.hy) < 8, `mask ${b.i} is ${Math.hypot(b.x - b.hx, b.y - b.hy).toFixed(1)} px from its place`);
    assert.ok(Math.hypot(b.vx, b.vy) < 6, 'and at rest');
    assert.ok(b.x > 0 && b.x < w.W && b.y > 0 && b.y < w.H);
  }
  // Once they have arrived (and while they float), masks bump but never sit on one another.
  const f = G.world(1366, 700, 12);
  let worst = Infinity;
  for (let t = 0; t < 12; t += 1 / 60) {
    G.step(f, 1 / 60, null, false);
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) {
      const a = f.bodies[i], b = f.bodies[j];
      if (t < 3.5) continue;
      worst = Math.min(worst, Math.hypot(a.x - b.x, a.y - b.y) / (a.r + b.r));
    }
  }
  assert.ok(worst > 0.85, `masks came within ${worst.toFixed(2)} of each other's size`);
});

test('a click pushes masks away from it with momentum: the nearer the harder, none beyond reach, and the push does not stop at once', () => {
  const w = G.settle(G.world(1366, 700, 12));
  const b0 = w.bodies[4];
  const near = { x: b0.x - 60, y: b0.y }, far = w.bodies.find((b) => Math.hypot(b.x - near.x, b.y - near.y) > G.PHY.blast + 20);
  const before = w.bodies.map((b) => ({ vx: b.vx, vy: b.vy }));
  G.blast(w, near.x, near.y, null);
  assert.ok(b0.vx > 250, `the mask by the click was thrown away from it (${b0.vx.toFixed(0)} px/s)`);
  const mid = w.bodies.filter((b) => b !== b0 && Math.hypot(b.x - near.x, b.y - near.y) < G.PHY.blast).sort((a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y))[0];
  assert.ok(Math.hypot(b0.vx, b0.vy) > Math.hypot(mid.vx, mid.vy), 'nearer is harder');
  assert.equal(far.vx, before[far.i].vx, 'beyond reach nothing moves');
  const v0 = Math.hypot(b0.vx, b0.vy), x0 = b0.x;
  run(w, 0.2, null, true);
  assert.ok(Math.hypot(b0.vx, b0.vy) > v0 * 0.7, 'a fifth of a second on it is still moving');
  assert.ok(b0.x - x0 > 40, 'and has travelled');
  run(w, 14, null, true);
  assert.ok(Math.hypot(b0.x - b0.hx, b0.y - b0.hy) < 8, 'then eases back to its place');
});

test('the pointer pushes the masks it passes, harder when it is moving, and masks it is far from do not feel it', () => {
  const w = G.settle(G.world(1366, 700, 12));
  const b = w.bodies[5];
  const still = G.settle(G.world(1366, 700, 12));
  const p = { x: b.x - b.r, y: b.y, vx: 0, vy: 0 };
  run(w, 0.3, p, true);
  assert.ok(w.bodies[5].x > b.hx + 3, 'pushed away from a pointer on its left');
  const q = { x: b.x - b.r, y: b.y, vx: 1400, vy: 0 };
  run(still, 0.3, q, true);
  assert.ok(still.bodies[5].x > w.bodies[5].x, 'a sweeping pointer pushes further');
  const far = G.settle(G.world(1366, 700, 12));
  run(far, 0.3, { x: -400, y: -400, vx: 0, vy: 0 }, true);
  assert.ok(far.bodies.every((m) => Math.hypot(m.x - m.hx, m.y - m.hy) < 0.01), 'out of reach: nothing moves');
});

test('the mask under the pointer is found by its shape, only once it has arrived', () => {
  const w = G.world(1366, 700, 12);
  assert.equal(G.pick(w, 683, 350), null, 'nothing is there before they arrive');
  G.settle(w);
  const b = w.bodies[3];
  assert.equal(G.pick(w, b.x, b.y), b);
  assert.equal(G.pick(w, b.x + b.r * 0.9, b.y), b);
  assert.equal(G.pick(w, b.x + b.r * 2.6, b.y + b.r * 2.6), null);
});

test('the tunnel rushes at the arrival and settles to a drift; a push from scrolling adds to it', () => {
  assert.ok(G.tunnelSpeed(0) > 2.5 && G.tunnelSpeed(0) > G.tunnelSpeed(1) && G.tunnelSpeed(1) > G.tunnelSpeed(3));
  assert.ok(Math.abs(G.tunnelSpeed(30) - G.TUN.cruise) < 0.002, 'it settles to the cruise');
  assert.ok(G.tunnelSpeed(30, 1) > G.tunnelSpeed(30));
  const rMax = 800;
  let last = 0;
  for (let u = 0; u <= 1; u += 0.05) { const p = G.project(0, u, rMax); assert.ok(p.rho >= last, 'rings grow towards the camera'); last = p.rho; }
  assert.ok(Math.abs(G.project(0, 1, rMax).rho - rMax) < 1e-9, 'at the camera a ring is the tube');
  assert.ok(G.project(1, 0, rMax).rho < rMax * 0.1, 'and far away it is a small bright circle');
  const a = G.project(0.3, 0.5, rMax), b = G.project(0.3 + Math.PI, 0.5, rMax);
  assert.ok(Math.abs(a.x + b.x) < 1e-6 && Math.abs(a.y + b.y) < 1e-6, 'opposite walls are opposite');
});

test('1.22.1: a juggled picture under the pointer eases to a stop within 150 ms and runs again, smoothly, when the pointer leaves', () => {
  let rate = 1;
  for (let ms = 0; ms < 150; ms += 16) rate = G.holdRate(rate, true, 0.016);
  assert.ok(rate < 0.05, `held: ${rate}`);
  let r2 = 1, prev = 1;
  for (let i = 0; i < 20; i++) { r2 = G.holdRate(r2, true, 0.016); assert.ok(r2 <= prev && r2 >= 0, 'only ever slows'); prev = r2; }
  let back = rate;
  for (let ms = 0; ms < 150; ms += 16) back = G.holdRate(back, false, 0.016);
  assert.ok(back > 0.9, `resumes: ${back}`);
  assert.equal(G.holdRate(1, false, 0.016), 1, 'a picture nothing is over keeps its rate');
});

test('the juggled pictures are thrown from one cursor to the next in an arc and are caught where the next one is', () => {
  const box = { cx: 500, cy: 400, rx: 300, ry: 100 };
  const cur = (t) => [0, 1, 2].map((k) => G.cursorAt(k, 3, t, box));
  const t = 3;
  for (let j = 0; j < 5; j++) {
    const T = 2.2 + 0.23 * j;
    // At the end of a leg a picture is at the cursor that catches it; the next leg starts from there.
    const leg = Math.floor(t / T + j * 0.37) + 1;
    const clock = (leg - j * 0.37) * T;
    const end = G.juggle(j, clock - 1e-6, cur(clock), 2.2), start = G.juggle(j, clock + 1e-6, cur(clock), 2.2);
    assert.ok(Math.hypot(end.x - start.x, end.y - start.y) < 0.5, `picture ${j} jumps between legs`);
    const mid = G.juggle(j, (leg - 0.5 - j * 0.37) * T, cur((leg - 0.5 - j * 0.37) * T), 2.2);
    const a = cur((leg - 0.5 - j * 0.37) * T), A = a[(j + leg - 1) % 3], B = a[(j + leg) % 3];
    assert.ok(mid.y < (A.y + B.y) / 2 - 10, 'it arcs upward between them');
  }
  const ys = [];
  for (let s = 0; s < 3; s += 0.05) ys.push(G.juggle(0, s, cur(s), 2.2).y);
  assert.ok(Math.max(...ys) - Math.min(...ys) > 60, 'it travels');
});

test('typing and erasing follow the clock, and the spring arrives with one small overshoot', () => {
  assert.equal(G.typed('Sentinel', 0, 40), '');
  assert.equal(G.typed('Sentinel', 100, 40), 'Sent');
  assert.equal(G.typed('Sentinel', 5000, 40), 'Sentinel');
  assert.equal(G.typed('Sentinel', 100, 40, true), 'Sent', 'erasing 4 of 8 leaves 4');
  assert.equal(G.typed('Sentinel', 5000, 40, true), '');
  assert.equal(G.spring(0), 0);
  assert.equal(G.spring(1), 1);
  let peak = 0;
  for (let s = 0; s <= 1; s += 0.01) peak = Math.max(peak, G.spring(s));
  assert.ok(peak > 1.005 && peak < 1.12, `overshoot ${peak.toFixed(3)}`);
});

test('the check fits the stage: the picture and its findings never overlap or leave it, wide and on a phone', () => {
  for (const [W, H] of [[1366, 700], [1920, 760], [1024, 600], [360, 640], [390, 700]]) {
    const p = G.casePlan(W, H);
    for (const r of [p.shot, p.panel]) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H, `${W}x${H}: inside the stage`);
    const apart = p.shot.x + p.shot.w <= p.panel.x || p.shot.y + p.shot.h <= p.panel.y;
    assert.ok(apart, `${W}x${H}: the picture and the findings overlap`);
    assert.ok(p.shot.y >= 56, 'clear of the verdict chip and the close button');
    assert.ok(Math.abs(p.shot.w / p.shot.h - 16 / 9) < 0.01);
    assert.equal(p.wide, W >= 760);
    assert.ok(p.panel.h >= 150, `${W}x${H}: the findings have ${p.panel.h} px`);
  }
});

const LIST = (() => {
  const html = read('web', 'index.html');
  const from = html.indexOf('<ol class="momentum__list"');
  const ol = html.slice(from, html.indexOf('</ol>', from));
  return [...ol.matchAll(/<button type="button" data-id="(\w+)" data-img="([^"]+)" data-kind="(scam|virus|malware)" data-tint="(yellow|orange|red)" data-finish="(colour|silver|black)"( data-phone="no")? data-tag="([^"]+)" data-caption="([^"]+)">([^<]+)<\/button>/g)]
    .map(([, id, img, kind, tint, finish, no, tag, caption, label]) => ({ id, img, kind, tint, finish, phone: !no, tag, caption, label }));
})();

test('the page lists every mask for the keyboard, with a picture, a rating and a reason, and the colours mix', () => {
  assert.equal(LIST.length, 12);
  const img = path.join(__dirname, '..', 'web', 'assets', 'img');
  let bytes = 0;
  for (const m of LIST) {
    assert.ok(fs.existsSync(path.join(img, m.img)), m.img);
    bytes += fs.statSync(path.join(img, m.img)).size;
    assert.doesNotMatch(m.tag + m.caption + m.label, /—/, 'no em dashes');
    assert.ok(m.label.includes(m.tag), 'the button says why');
    assert.ok(m.label.toLowerCase().includes(m.tint) && m.label.includes({ scam: 'Scam', virus: 'Virus', malware: 'Malware' }[m.kind]), 'and which mask, in what colour');
  }
  assert.ok(bytes < 400 * 1024, `${bytes} bytes of pictures`);
  assert.deepEqual([...new Set(LIST.map((m) => m.kind))].sort(), ['malware', 'scam', 'virus']);
  assert.deepEqual([...new Set(LIST.map((m) => m.tint))].sort(), ['orange', 'red', 'yellow']);
  assert.deepEqual([...new Set(LIST.map((m) => m.finish))].sort(), ['black', 'colour', 'silver'], 'coloured, silver and black masks');
  assert.ok(LIST.filter((m) => m.finish !== 'colour').every((m) => m.tint), 'a silver or black mask still has a rating, shown in its eyes');
  const phone = LIST.filter((m) => m.phone);
  assert.equal(phone.length, 8);
  assert.deepEqual([...new Set(phone.map((m) => m.kind))].sort(), ['malware', 'scam', 'virus'], 'a phone still shows all three masks');
  assert.ok(phone.some((m) => m.finish === 'silver') && phone.some((m) => m.finish === 'black') && phone.some((m) => m.finish === 'colour'));
  assert.equal(LIST.filter((m) => m.finish === 'black').every((m) => m.kind === 'scam'), true, 'the black mask is the scam mask (the lacquer render is one model)');
});

test('every mask has findings: frames inside the picture, a reason for each, and a defanged link built from fragments', () => {
  for (const m of LIST) {
    const f = G.FOUND[m.id];
    assert.ok(f, `findings for ${m.id}`);
    assert.ok(f.flags.length >= 2 && f.flags.length <= 3, `${m.id}: two or three findings`);
    for (const [x, y, w, h, name, why] of f.flags) {
      assert.ok(x >= 0 && y >= 0 && w >= 40 && h >= 20 && x + w <= G.PIC_W && y + h <= G.PIC_H, `${m.id}: ${name} is inside the picture`);
      assert.ok(name.length > 3 && why.length > 20 && why.length < 110, `${m.id}: ${name}: a short reason`);
      assert.doesNotMatch(name + why, /—/);
    }
    const link = f.link[1].join('');
    assert.ok(Array.isArray(f.link[1]) && f.link[1].length >= (m.id === 'macro' ? 1 : 2), 'built from fragments');
    assert.doesNotMatch(link, /https?:|\.(com|top|info|co|shop|site|to|ru|example)\b/, `${m.id}: the link is defanged`);
    if (m.id !== 'macro') assert.match(link, /^(hxxps:\/\/|accounts@)/);
  }
  assert.equal(Object.keys(G.FOUND).length, LIST.length, 'no findings for a mask that is not there');
});

test('no complete address exists in the mask field or its check: links are fragments, defanged', () => {
  for (const file of [['web', 'assets', 'js', 'momentum.js'], ['scripts', 'verify-web', '27-momentum.js']]) {
    if (!fs.existsSync(path.join(__dirname, '..', ...file))) continue;
    assert.doesNotMatch(read(...file), /\bhttps?:\/\//i, file.join('/'));
  }
});

test('the status colours are the site\'s own and the same in every accent; the eyes and tags take them, not the accent', () => {
  const src = read('web', 'assets', 'js', 'momentum.js');
  assert.match(src, /var STATUS = \{ yellow: '#f5c542', orange: '#f08a24', red: '#e5484d' \}/);
  assert.deepEqual(['yellow', 'orange', 'red'].map((k) => Masks.COLORS[k]), ['#f5c542', '#f08a24', '#e5484d']);
  assert.match(src, /var col = STATUS\[it\.tint\]/, 'an eye is lit in its rating');
  assert.match(src, /attributeFilter: \['data-theme', 'data-accent'\]/, 'the tunnel is drawn again when the colour changes');
  assert.match(src, /getPropertyValue\('--momentum-line'\)/, 'the tunnel takes the accent from the stylesheet');
});

test('the eye openings lie inside each mask render, and the cut keeps them', () => {
  for (const [k, a] of Object.entries(G.ART)) {
    assert.ok(a.box[0] < a.box[2] && a.box[1] < a.box[3]);
    for (const [x, y, r] of a.eyes) assert.ok(x > a.box[0] && x < a.box[2] && y > a.box[1] && y < a.box[3] && r > 0.02 && r < 0.15, `${k}: an eye is inside the mask`);
  }
});

test('it draws nothing off screen, in a hidden tab, or while the check is open, and nothing runs while at rest', () => {
  const src = read('web', 'assets', 'js', 'momentum.js');
  assert.match(src, /function running\(\) \{ return seen && arrived && !document\.hidden && !reduced && !frozen; \}/);
  assert.match(src, /if \(moving \|\| b\.phase === 'juggle'\) b\.raf = requestAnimationFrame\(buildFrame\)/, 'the check loops only while something in it moves');
  assert.doesNotMatch(src, /setInterval/, 'no timers');
  assert.match(src, /if \(lastDraw && now - lastDraw < IDLE_MS - 4 && !busy\(now\)\) return;/, 'a quiet field is drawn at half rate');
  assert.match(src, /tagEl\.classList\.remove\('is-on'\)/);
});

test('the old spiral is gone: its script, check and pictures that nothing shows', () => {
  for (const gone of [['web', 'assets', 'js', 'galaxy.js'], ['tests', 'galaxy.test.js'], ['scripts', 'verify-web', '24-galaxy.js']]) assert.equal(fs.existsSync(path.join(__dirname, '..', ...gone)), false, gone.join('/'));
  const shown = new Set(LIST.map((m) => path.basename(m.img)));
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'web', 'assets', 'img', 'galaxy'))) assert.ok(shown.has(f), `${f} is not on the page`);
  assert.doesNotMatch(read('web', 'assets', 'css', 'home.css'), /\.galaxy/);
  assert.doesNotMatch(read('web', 'index.html'), /galaxy\.js|data-galaxy/);
});

test('1.22.1: the findings are unseen and out of the way until built, so the juggled pictures can be caught anywhere; a resting pointer does not keep the full rate', () => {
  // The unseen picture frame and findings (opacity 0) used to sit over the pictures and take their clicks: on a phone, nearly everywhere.
  const css = read('web', 'assets', 'css', 'home.css');
  assert.match(css, /\.mb__shot, \.mb__panel \{ pointer-events: none; \}/);
  assert.match(css, /\.mb__shot\.is-in, \.mb__panel\.is-in \{ pointer-events: auto; \}/);
  const src = read('web', 'assets', 'js', 'momentum.js');
  assert.match(src, /now - lastMove < 1500/, 'a pointer that has stopped is not busy');
  assert.doesNotMatch(src, /function busy\(now\) \{ return ptr \|\|/);
  assert.match(src, /wd\.energy > 60/, 'masks still moving are');
});

test('1.22.1: the walls meet what is drawn (the picture, turned, at its drawn size), so a mask is never cut at the edge', () => {
  const w = G.settle(G.world(1366, 700, 12));
  w.bodies.forEach((b, i) => { b.sw = 120; b.sh = 190; b.a = 0.6; b.vx = (i % 2 ? 1 : -1) * 900; b.vy = (i % 3 ? 1 : -1) * 700; });
  for (let t = 0; t < 3; t += 1 / 60) {
    G.step(w, 1 / 60, null, true);
    for (const b of w.bodies) {
      const k = (0.35 + 0.65 * b.sc) * (1 + 0.07 * b.hv);
      const ex = (120 * Math.abs(Math.cos(b.a)) + 190 * Math.abs(Math.sin(b.a))) / 2 * k, ey = (120 * Math.abs(Math.sin(b.a)) + 190 * Math.abs(Math.cos(b.a))) / 2 * k;
      assert.ok(b.x - ex >= -0.5 && b.x + ex <= w.W + 0.5 && b.y - ey >= -0.5 && b.y + ey <= w.H + 0.5, `mask ${b.i} is cut at the edge`);
    }
  }
});

test('1.22.1: left alone for three seconds with nothing moving, the loop stops outright; a touch of the page over it wakes it with a push', () => {
  const src = read('web', 'assets', 'js', 'momentum.js');
  assert.match(src, /else if \(now - lastActive > QUIET_MS\) \{ resting = true; last = lastDraw = 0; return; \}/);
  assert.match(src, /QUIET_MS = 3000/);
  assert.match(src, /if \(resting\) \{\s*resting = false;[\s\S]*b\.vx \+= Math\.cos\(b\.phase\) \* 22/);
  assert.match(src, /if \(ptr \|\| was\) wake\(\);/, 'a pointer elsewhere on the page does not wake it');
  const w = G.settle(G.world(1366, 700, 12));
  run(w, 3, null, false);
  assert.ok(w.energy < 60, 'a settled field is quiet, so the loop may stop');
});

test('1.22.2: a push dies away and the tunnel travels by the clock, not by the frame, so a slow machine rests and rushes like a fast one', () => {
  // tunnelTravel is the sum of tunnelSpeed over time.
  let sum = 0;
  for (let t = 0; t < 2; t += 0.001) sum += G.tunnelSpeed(t + 0.0005, 0) * 0.001;
  assert.ok(Math.abs(sum - G.tunnelTravel(2)) < 0.005, `${sum} against ${G.tunnelTravel(2)}`);
  const src = read('web', 'assets', 'js', 'momentum.js');
  assert.match(src, /var clock = lastDraw \? Math\.min\(1, \(now - lastDraw\) \/ 1000\) : 1 \/ 60;/);
  assert.match(src, /kick \*= Math\.exp\(-clock \/ 0\.7\);/, 'a push fades with the clock');
  assert.match(src, /ph \+= speed \* clock;/, 'the tunnel travels with the clock');
  assert.doesNotMatch(src, /kick \*= Math\.exp\(-dt/, 'not with the physics step, which is cut short at a tenth of a second');
});

test('1.22.2: a juggled picture has a place from the moment it is made and is unseen until the first frame places it, so none sits at the stage\'s top left corner', () => {
  const src = read('web', 'assets', 'js', 'momentum.js');
  assert.match(src, /bt\.style\.transform = 'translate3d\(' \+ Math\.round\(W \/ 2 - pw\.w \/ 2\)/, 'a place at creation');
  assert.match(src, /p\.el\.classList\.add\('is-placed'\)/, 'seen once placed');
  const css = read('web', 'assets', 'css', 'home.css');
  assert.match(css, /\.mb__pic:not\(\.is-placed\) \{ visibility: hidden; \}/);
  assert.match(css, /\.mb__pic\.is-placed \{ animation: mb-fade/);
  assert.doesNotMatch(css, /^\.mb__pic \{ animation/m, 'the fade is not on a picture that has no place yet');
});

test('1.22.2: a cursor of the check that is not yet shown appears where it is going, not gliding in from the stage\'s top left corner', () => {
  const src = read('web', 'assets', 'js', 'momentum.js');
  assert.match(src, /if \(!c\.el\.classList\.contains\('is-on'\)\) \{\s*c\.el\.style\.transition = 'none';/);
});
