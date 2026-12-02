/*
 * The mask field: every scam wears a mask. Sentinel's masks float in zero gravity in front of a hyperspace tunnel that
 * opens as the chapter arrives; a click pushes them with real momentum, and a click on one starts Sentinel checking a
 * made-up scam, built step by step on screen.
 *
 *   Arrival    the first time the chapter is seen, the tunnel rushes past (streaks and rings, with the scam pictures
 *              as its walls) and the masks fly out of its far end, slowing to rest. The tunnel then settles to a slow
 *              drift behind them. Scrolling gives it a short push.
 *   Masks      twelve (eight on a phone): scam, virus and malware masks, most in the colour of their rating, some
 *              silver or black with eyes lit in it. Each has a mass and a spin: they drift, bump, bounce off the
 *              walls and ease back to their places. The pointer pushes what it passes; a click sends a shock through
 *              the field and gives the mask under it a shove and a turn.
 *   Verdict    pointing at a mask (or tabbing to it) shows its rating and why, in a small tag beside it.
 *   The check  clicking a mask opens the check over the field. Three cursors build a text box and juggle pictures of
 *              made-up scams; clicking one catches it in the air, the text box is erased and the rest fall away. The
 *              cursors then build what Sentinel finds in it: frames round the most suspicious parts, the words for
 *              each, the link (defanged) and the verdict. A click anywhere in the check finishes it at once.
 *   Phones     eight masks, a tap does what a click does, and the check stacks the picture over its findings.
 *   Rest       it draws nothing off screen or in a hidden tab, nothing while the check is open, and under reduced
 *              motion it is one still arrangement whose check shows its findings at once.
 *
 * Canvas 2D: the masks are the site's own renders, cut to their edges; the glow of a lit pair of eyes is drawn behind
 * the mask, so it shows through the mask's eye openings. The pure parts (layout, physics, tunnel, juggling, typing)
 * are exported for tests/momentum.test.js.
 */
(function (root) {
  'use strict';

  var TAU = Math.PI * 2;
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var frac = function (v) { return v - Math.floor(v); };
  var smooth = function (a, b, v) { var t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  var ease = function (dt, tau) { return 1 - Math.exp(-dt / tau); };

  /* ------------------------------------------------------------ the words */

  var RATING = { yellow: 'Look closer', orange: 'Probably dangerous', red: 'Sentinel has proof' };
  var KIND = { scam: 'Scam', virus: 'Virus', malware: 'Malware' };
  var STATUS = { yellow: '#f5c542', orange: '#f08a24', red: '#e5484d' };   // the status colours: never from the accent
  var PIC_W = 960, PIC_H = 540;

  /*
   * What the check finds in each made-up scam (scripts/galaxy/scenes.js draws them), as it reads the picture: frames
   * [x, y, w, h] in the 960 x 540 picture, with a name and the plain reason. Links are defanged and built from
   * fragments, so no complete address exists in any file; the picture shows what the check points at.
   */
  var FOUND = {
    signin: { title: 'A fake sign-in page', link: ['Link', ['hxxps://', 'rnicrosoft-account-verify', '[.]', 'com', '/login']], flags: [
      [178, 54, 436, 32, 'The address', 'It starts with “rn”, which reads as an “m”. This is not the real sign-in address.'],
      [350, 314, 260, 48, 'The password box', 'A password is asked for on an address that only looks like the real one.']] },
    toll: { title: 'An unpaid toll text', link: ['Link', ['hxxps://', 'tolls-pay-now', '[.]', 'top', '/us']], flags: [
      [380, 270, 186, 32, 'The link', 'A “.top” address that is not any toll road’s own.'],
      [380, 222, 172, 54, 'The hurry', 'A $4.15 toll turns into a $50 fee unless it is paid today.']] },
    parcel: { title: 'A parcel fee text', link: ['Link', ['hxxps://', 'parcel-redeliver', '[.]', 'info', '/p']], flags: [
      [380, 270, 210, 32, 'The link', 'A redelivery link on a “.info” address, not a carrier’s own.'],
      [380, 196, 206, 54, 'The fee', 'A $1.99 fee within 24 hours: small and urgent, so a card number is handed over.']] },
    bankalert: { title: 'A text about a blocked bank card', link: ['Link', ['hxxps://', 'secure-bank-verify', '[.]', 'co', '/id']], flags: [
      [380, 168, 214, 28, 'The alert', 'A $984.00 payment you may not have made, meant to rush you.'],
      [380, 270, 230, 32, 'The link', 'A “verify” link on a “.co” address, not the bank’s own.']] },
    shop: { title: 'A fake shop checkout', link: ['Link', ['hxxps://', 'outlet-sneakers-sale', '[.]', 'shop', '/checkout']], flags: [
      [178, 54, 424, 32, 'The address', 'It says “outlet” and “sale” instead of being a shop’s name.'],
      [356, 186, 250, 82, 'The price', '$189.00 cut to $18.90: 90 percent off.'],
      [356, 290, 248, 60, 'The payment', 'A bank transfer for 10% off. A transfer is hard to take back.']] },
    fakeupdate: { title: 'A fake browser update', link: ['Link', ['hxxps://', 'news-today-daily', '[.]', 'site', '/article']], flags: [
      [300, 294, 360, 36, 'The claim', 'Browsers update themselves. A page does not tell you yours is out of date.'],
      [348, 378, 264, 56, 'The button', 'It downloads a program to run, not an update.']] },
    player: { title: 'A stream that needs a player installed', link: ['Link', ['hxxps://', 'watch-free-movies-hd', '[.]', 'to', '/stream']], flags: [
      [258, 338, 444, 84, 'The demand', 'A film will not play until a “player” is installed.'],
      [378, 384, 208, 28, 'The file', 'It ends in .exe: a program, not a video.']] },
    extension: { title: 'A browser add-on that wants to read every site', link: ['Link', ['hxxps://', 'addons-store', '[.]', 'example', '/coupon-saver']], flags: [
      [216, 274, 412, 32, 'The first right', 'It can read and change the data on every site you visit.'],
      [216, 310, 252, 32, 'The second right', 'It can read your browsing history.']] },
    doubleext: { title: 'A program named like a PDF', link: ['From', ['accounts@', 'statement-ready-portal', '[.]', 'top']], flags: [
      [304, 68, 504, 32, 'The sender', 'A “.top” address, not the company’s own.'],
      [306, 278, 396, 72, 'The attachment', 'Statement.pdf.exe ends in .exe: a program wearing a PDF’s name.']] },
    nitro: { title: 'A free Discord Nitro gift', link: ['Link', ['hxxps://', 'discorcl-gift', '[.]', 'com', '/nitro/claim']], flags: [
      [154, 228, 308, 34, 'The link', '“discorcl” has a c and an l where the d of Discord should be.'],
      [154, 140, 388, 34, 'The message', 'Free Nitro for everyone, “claim fast”: a gift and a hurry.']] },
    crack: { title: 'A cracked game download', link: ['Link', ['hxxps://', 'games-free-full', '[.]', 'ru', '/download']], flags: [
      [396, 264, 262, 30, 'The password', 'A password on the archive keeps scanners from looking inside.'],
      [396, 420, 320, 30, 'The file', 'A zip, not a game installer, from a site that gives away paid games.']] },
    macro: { title: 'A document asking to enable content', link: ['Asks you to', ['click Enable Content']], flags: [
      [722, 56, 144, 40, 'The button', 'Enable Content switches on macros, small programs hidden in the file.'],
      [238, 218, 484, 136, 'The cover note', 'It says the document is protected, so you will switch the macros on.']] }
  };
  var ASK = 'Pick one to see what Sentinel sees.';

  /* The mask renders: the part of the picture the mask fills, and where its eye openings are (all as fractions of the
     picture; r is an opening's radius as a share of its width). Found from the transparent holes in the renders. */
  var ART = {
    scam: { box: [0.04, 0.031, 0.957, 0.969], aspect: 700 / 1000, eyes: [[0.617, 0.413, 0.114], [0.157, 0.421, 0.06]] },
    virus: { box: [0.031, 0.159, 0.967, 0.84], aspect: 700 / 1000, eyes: [[0.574, 0.446, 0.07], [0.291, 0.451, 0.033]] },
    malware: { box: [0.033, 0.088, 0.967, 0.912], aspect: 700 / 1000, eyes: [[0.486, 0.497, 0.083], [0.139, 0.5, 0.042]] },
    onyx: { box: [0.019, 0.002, 0.981, 0.996], aspect: 788 / 896, eyes: [[0.39, 0.317, 0.07], [0.799, 0.506, 0.029]] }
  };

  /* ------------------------------------------------------------- the pure parts */

  var PHY = { drag: 0.9, spin: 1.1, spring: 0.55, push: 3000, reach: 150, swipe: 3.2, restitution: 0.72, wall: 0.55, shove: 560, blast: 480, bob: 14, bobHz: 0.33, hit: 0.42 };

  /** Where each of n masks rests, and their size (the longest side), for a stage W x H: rows of an even count, a little off the grid. */
  function layout(W, H, n) {
    var cols = Math.ceil(Math.sqrt(n * W / H));
    var rows = Math.ceil(n / cols);
    var cellW = W / cols, cellH = H / rows;
    var D = Math.min(cellW * 0.92, cellH * 0.8, 200);
    var homes = [];
    var k = 0;
    for (var r = 0; r < rows; r++) {
      var count = Math.floor(n / rows) + (r < n % rows ? 1 : 0);
      var span = W / count;
      for (var c = 0; c < count; c++, k++) {
        var jx = (frac(k * 0.618034) - 0.5) * Math.min(span - D, 90) * 0.9 + (r % 2 ? 0.1 : -0.1) * Math.min(span - D, 90);
        var jy = (frac(k * 0.754877 + 0.3) - 0.5) * Math.max(0, cellH - D) * 0.9;
        homes.push({ x: clamp((c + 0.5) * span + jx, D * 0.535 + 16, W - D * 0.535 - 16), y: clamp((r + 0.5) * cellH + jy, D * 0.535 + 16, H - D * 0.535 - 16) });
      }
    }
    return { D: D, r: D * PHY.hit, rows: rows, cols: cols, homes: homes };
  }

  /** A world of masks, all at the tunnel's far end (the middle), each to fly out to its place after its delay (s). */
  function world(W, H, n) {
    var L = layout(W, H, n);
    var cx = W / 2, cy = H / 2;
    var bodies = L.homes.map(function (h, i) {
      return { i: i, x: cx, y: cy, vx: 0, vy: 0, a: 0, av: 0, hx: h.x, hy: h.y, r: L.r, sc: 0, t: -(0.15 + 0.11 * i), hv: 0, phase: i * 2.399 };
    });
    return { W: W, H: H, D: L.D, r: L.r, bodies: bodies, time: 0, cx: cx, cy: cy, energy: 99 };
  }

  /** The masks as they are when everything has settled (a still arrangement). */
  function settle(w) {
    w.bodies.forEach(function (b) { b.x = b.hx; b.y = b.hy; b.vx = b.vy = 0; b.a = b.av = 0; b.sc = 1; b.t = 5; });
    return w;
  }

  /** One step of the field: launch, drift, the pointer's push, collisions, walls. ptr: { x, y, vx, vy } or null. */
  function step(w, dt, ptr, calm) {
    w.time += dt;
    var B = w.bodies;
    var i, j, b;
    for (i = 0; i < B.length; i++) {
      b = B[i];
      if (b.t < 0) { b.t += dt; if (b.t >= 0) { var d = Math.hypot(b.hx - w.cx, b.hy - w.cy) || 1; b.vx = (b.hx - w.cx) * PHY.drag * 1.05; b.vy = (b.hy - w.cy) * PHY.drag * 1.05; b.av = (i % 2 ? 1 : -1) * (0.8 + 0.2 * (d / w.W)) * 2.4; } else continue; }
      b.t += dt;
      b.sc = smooth(0, 1.1, b.t);
      var k = PHY.spring * smooth(0.2, 1.2, b.t);
      var ax = (b.hx - b.x) * k, ay = (b.hy - b.y) * k;
      if (!calm) { ax += PHY.bob * Math.sin(TAU * PHY.bobHz * w.time + b.phase); ay += PHY.bob * Math.cos(TAU * PHY.bobHz * 0.77 * w.time + b.phase * 1.3); }
      if (ptr) {
        var dx = b.x - ptr.x, dy = b.y - ptr.y, dd = Math.hypot(dx, dy);
        var reach = PHY.reach + b.r;
        if (dd < reach && dd > 0.5) {
          var f = Math.pow(1 - dd / reach, 2);
          ax += dx / dd * PHY.push * f + ptr.vx * PHY.swipe * f;
          ay += dy / dd * PHY.push * f + ptr.vy * PHY.swipe * f;
          b.av += (dx * ptr.vy - dy * ptr.vx) / (dd * dd + 900) * 0.04 * f * 60 * dt;
        }
      }
      b.vx = (b.vx + ax * dt) * Math.exp(-PHY.drag * dt);
      b.vy = (b.vy + ay * dt) * Math.exp(-PHY.drag * dt);
      b.av = (b.av - b.a * 0.9 * dt) * Math.exp(-PHY.spin * dt);
      b.x += b.vx * dt; b.y += b.vy * dt; b.a += b.av * dt;
    }
    // Collisions: equal masses, a little bounce, and a spin from the glancing part.
    for (i = 0; i < B.length; i++) {
      for (j = i + 1; j < B.length; j++) {
        var p = B[i], q = B[j];
        if (p.t < 0.45 || q.t < 0.45) continue;
        var ex = q.x - p.x, ey = q.y - p.y, dist = Math.hypot(ex, ey) || 0.01, gap = (p.r + q.r) * Math.min(p.sc, q.sc) - dist;
        if (gap <= 0) continue;
        var nx = ex / dist, ny = ey / dist;
        var push = Math.min(gap, 12) / 2;
        p.x -= nx * push; p.y -= ny * push; q.x += nx * push; q.y += ny * push;
        var vn = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny;
        if (vn < 0) {
          var jn = -(1 + PHY.restitution) * vn / 2;
          p.vx -= jn * nx; p.vy -= jn * ny; q.vx += jn * nx; q.vy += jn * ny;
          var vt = (q.vx - p.vx) * -ny + (q.vy - p.vy) * nx;
          p.av -= vt * 0.004; q.av -= vt * 0.004;
        }
      }
    }
    for (i = 0; i < B.length; i++) {
      b = B[i];
      if (b.t < 0.2) continue;
      // The wall meets what is drawn: the mask's own picture, turned as it is, at the size it is drawn (hover swell included).
      var k = (0.35 + 0.65 * b.sc) * (1 + 0.07 * b.hv), ca = Math.abs(Math.cos(b.a)), sa = Math.abs(Math.sin(b.a)), sw = b.sw || w.D, sh = b.sh || w.D;
      var mx = b.ex = (sw * ca + sh * sa) / 2 * k + 2, my = b.ey = (sw * sa + sh * ca) / 2 * k + 2;
      if (b.x < mx) { b.x = mx; b.vx = Math.abs(b.vx) * PHY.wall; } else if (b.x > w.W - mx) { b.x = w.W - mx; b.vx = -Math.abs(b.vx) * PHY.wall; }
      if (b.y < my) { b.y = my; b.vy = Math.abs(b.vy) * PHY.wall; } else if (b.y > w.H - my) { b.y = w.H - my; b.vy = -Math.abs(b.vy) * PHY.wall; }
    }
    w.energy = B.reduce(function (e, q) { return Math.max(e, Math.abs(q.vx) + Math.abs(q.vy), q.t < 0 ? 99 : 0); }, 0);
    return w;
  }

  /** A click's shock: every mask within reach is pushed from the point, the nearer the harder; `hit` (a body) gets a shove and a turn. */
  function blast(w, x, y, hit) {
    w.bodies.forEach(function (b) {
      if (b.t < 0.4) return;
      var dx = b.x - x, dy = b.y - y, d = Math.hypot(dx, dy) || 1;
      var f = Math.pow(clamp(1 - d / PHY.blast, 0, 1), 1.4);
      b.vx += dx / d * PHY.shove * f; b.vy += dy / d * PHY.shove * f;
      b.av += (b.i % 2 ? 1 : -1) * 3.2 * f;
    });
    if (hit) { hit.vx *= 1.25; hit.vy *= 1.25; hit.av += (hit.vx >= 0 ? 1 : -1) * 4; }
  }

  /** The mask under (x, y), the nearest to the pointer within its reach, or null. */
  function pick(w, x, y) {
    var best = null, bd = Infinity;
    w.bodies.forEach(function (b) {
      if (b.sc < 0.7) return;
      var d = Math.hypot(b.x - x, b.y - y);
      if (d <= b.r * b.sc && d < bd) { best = b; bd = d; }
    });
    return best;
  }

  /* The tunnel: rings of pictures down a tube, as seen from inside. u (0 far, 1 at the camera) moves at `speed` a second. */
  var TUN = { lanes: 14, rings: 6, streaks: 70, zNear: 0.08, cruise: 0.075, boost: 2.6, tau: 1.25 };
  function tunnelSpeed(t, kick) { return TUN.cruise + TUN.boost * Math.exp(-Math.max(0, t) / TUN.tau) + (kick || 0); }
  /** How far the tunnel has travelled t seconds after the arrival with no push: the integral of tunnelSpeed. It follows the clock, not the frame count. */
  function tunnelTravel(t) { t = Math.max(0, t); return TUN.cruise * t + TUN.boost * TUN.tau * (1 - Math.exp(-t / TUN.tau)); }
  /** A point down the tube: angle th, depth u. rMax is the tube's radius at the camera. */
  function project(th, u, rMax) {
    var z = 1 + (TUN.zNear - 1) * u;
    var rho = rMax * TUN.zNear / z;
    return { x: Math.cos(th) * rho, y: Math.sin(th) * rho, rho: rho, z: z };
  }

  /* The pictures juggled: three cursors on an ellipse, each picture thrown from one to the next in an arc. */
  function cursorAt(k, K, t, o) {
    var a = k * TAU / K + t * 0.32;
    return { x: o.cx + Math.cos(a) * o.rx, y: o.cy + Math.sin(a) * o.ry };
  }
  function juggle(j, t, cur, period) {
    var K = cur.length;
    var u = t / (period + 0.23 * j) + j * 0.37;
    var leg = Math.floor(u), s = u - leg;
    var a = cur[(j + leg) % K], b = cur[(j + leg + 1) % K];
    var k = smooth(0.14, 0.86, s);
    var dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    return { x: a.x + dx * k, y: a.y + dy * k - (0.3 * d + 36) * 4 * k * (1 - k), rot: (j % 2 ? 1 : -1) * 0.45 * (k - 0.5) * Math.min(1, d / 300), s: s };
  }

  /** `text` as typed for `ms` at `cps` characters a second (or, with `back`, erased for that long). */
  function typed(text, ms, cps, back) {
    var n = clamp(Math.floor(Math.max(0, ms) * cps / 1000), 0, text.length);
    return back ? text.slice(0, text.length - n) : text.slice(0, n);
  }

  /** The rate a juggled picture runs at: eased toward a stop while the pointer is on it (almost still within 150 ms), and back to 1 on leave. */
  function holdRate(rate, hot, dt) { return rate + ((hot ? 0 : 1) - rate) * (1 - Math.exp(-dt / 0.04)); }

  /** A spring that arrives with one small overshoot: 0 to 1 over s in 0..1. */
  function spring(s) { return s >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.exp(-7 * s) * Math.cos(9 * s); }

  /** The check's layout over a stage W x H: the picture, and the findings beside it (a wide stage) or under it (a phone). */
  function casePlan(W, H) {
    if (W >= 760) {
      var pw = Math.min(W * 0.5, 560), ph = pw * PIC_H / PIC_W;
      var panelW = Math.min(380, W - pw - 96);
      var x0 = Math.round((W - (pw + 32 + panelW)) / 2);
      var top = Math.max(70, Math.round((H - 440) / 2));
      return { wide: true, shot: { x: x0, y: top, w: pw, h: ph }, panel: { x: x0 + pw + 32, y: top, w: panelW, h: H - top - 16 } };
    }
    var w = Math.min(W - 32, 440), h = w * PIC_H / PIC_W;
    return { wide: false, shot: { x: Math.round((W - w) / 2), y: 60, w: w, h: h }, panel: { x: 16, y: 60 + h + 14, w: W - 32, h: H - (60 + h + 14) - 12 } };
  }

  var api = { PHY: PHY, TUN: TUN, FOUND: FOUND, RATING: RATING, ART: ART, ASK: ASK, PIC_W: PIC_W, PIC_H: PIC_H, layout: layout, world: world, settle: settle, step: step, blast: blast, pick: pick,
    tunnelSpeed: tunnelSpeed, tunnelTravel: tunnelTravel, project: project, cursorAt: cursorAt, juggle: juggle, holdRate: holdRate, typed: typed, spring: spring, casePlan: casePlan };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  /* ----------------------------------------------------------------- the page */

  var host = document.querySelector('[data-momentum]');
  if (!host) return;
  var canvas = host.querySelector('.momentum__canvas');
  var ctx = canvas.getContext('2d');
  var tagEl = host.querySelector('.momentum__tag');
  var listEl = host.querySelector('.momentum__list');
  var rootEl = document.documentElement;
  var M = root.SentinelMasks;
  var script = document.currentScript;
  var imgBase = script ? new URL('../img/', script.src).href : '/assets/img/';
  // Calm and Off (boot.js data-motion): one still arrangement, and a check that shows its findings at once.
  var reduced = rootEl.dataset.motion !== 'full';
  document.addEventListener('sentinel:motion', function () {
    reduced = rootEl.dataset.motion !== 'full';
    if (reduced) { freezeStill(); } else wake();
  });
  var coarse = matchMedia('(pointer: coarse)').matches;
  // A quiet field only drifts (the masks float, the tunnel creeps), so it is drawn fifteen times a second (ten on a phone) and the
  // page's main thread and the battery get the rest; a pointer, a click, a scroll or the arrival draws every frame the browser offers.
  var IDLE_MS = coarse ? 100 : 66;

  var items = Array.prototype.map.call(listEl.querySelectorAll('button'), function (b, i) {
    var kind = b.dataset.kind, tint = b.dataset.tint, finish = b.dataset.finish;
    var art = finish === 'black' ? 'onyx' : kind;
    var file = finish === 'black' ? 'masks/onyx.webp' : 'masks/' + kind + '-' + (finish === 'silver' ? 'yellow' : tint) + '.webp';
    return { i: i, b: b, id: b.dataset.id, kind: kind, tint: tint, finish: finish, art: art, maskSrc: imgBase + file, picSrc: imgBase + b.dataset.img, tag: b.dataset.tag, caption: b.dataset.caption,
      label: b.textContent.trim(), phone: b.dataset.phone !== 'no', mask: null, pic: null, tile: null, sprite: null, spriteD: 0 };
  });
  var shown = items;           // the items on the stage now (a phone drops four)

  var W = 0, H = 0, dpr = 1, wd = null, bodies = [];
  var ink = { line: '210 172 99', dark: true };
  var seen = false, arrived = false, started = 0, raf = 0, last = 0, lastDraw = 0, frames = 0, drawn = 0;
  var ptr = null, client = null, ptrPrev = null;
  var held = null, focused = false, lastClick = -1e9;
  var ticks = 0;   // animation callbacks run, drawn or not (for the checks: a resting field runs none)
  var kick = 0, ph = 0.37, phT = 0, lite = false, frozen = false, work = 0;   // work: ms spent in the frames drawn (script and canvas commands)
  var near = false;

  /* -------------------------------------------------------------- pictures */

  // One request per file: silver masks and coloured ones share the renders they are cut from.
  var loading = {};
  function loadImg(src, done) {
    var e = loading[src];
    if (e) { if (e.im) done(e.im); else e.cbs.push(done); return; }
    e = loading[src] = { im: null, cbs: [done] };
    var im = new Image();
    im.decoding = 'async';
    im.onload = function () { e.im = im; e.cbs.forEach(function (f) { f(im); }); e.cbs = []; };
    im.src = src;
  }
  function fetchAll() {
    items.forEach(function (it) {
      if (!it.mask && !it.maskLoading) { it.maskLoading = true; loadImg(it.maskSrc, function (im) { it.mask = im; it.sprite = null; wake(); if (reduced) freezeStill(); }); }
      if (!it.pic && !it.picLoading) {
        it.picLoading = true;
        loadImg(it.picSrc, function (im) {
          it.pic = im;
          var t = document.createElement('canvas');
          t.width = 160; t.height = 90;
          t.getContext('2d').drawImage(im, 0, 0, 160, 90);
          it.tile = t;
          if (reduced) freezeStill();
        });
      }
    });
  }

  /* A mask's sprite at the size it is drawn: cut to its edges; silver is the yellow render stripped of colour. */
  function sprite(it) {
    var D = wd.D;
    if (it.sprite && it.spriteD === D && it.spriteDpr === dpr) return it.sprite;
    var a = ART[it.art], im = it.mask;
    var sx = a.box[0] * im.naturalWidth, sy = a.box[1] * im.naturalHeight, sw = (a.box[2] - a.box[0]) * im.naturalWidth, sh = (a.box[3] - a.box[1]) * im.naturalHeight;
    var asp = sw / sh;
    var w = asp >= 1 ? D : D * asp, h = asp >= 1 ? D / asp : D;
    var c = document.createElement('canvas');
    c.width = Math.max(2, Math.round(w * dpr)); c.height = Math.max(2, Math.round(h * dpr));
    var g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(im, sx, sy, sw, sh, 0, 0, c.width, c.height);
    if (it.finish === 'silver') {
      g.globalCompositeOperation = 'saturation';
      g.fillStyle = '#808080';
      g.fillRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(im, sx, sy, sw, sh, 0, 0, c.width, c.height);
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = 'rgba(214, 224, 238, 0.22)';
      g.fillRect(0, 0, c.width, c.height);
    }
    var eyes = a.eyes.map(function (e) { return { x: ((e[0] - a.box[0]) / (a.box[2] - a.box[0]) - 0.5) * w, y: ((e[1] - a.box[1]) / (a.box[3] - a.box[1]) - 0.5) * h, r: e[2] * im.naturalWidth / sw * w };});
    it.sprite = { c: c, w: w, h: h, eyes: eyes };
    it.spriteD = D; it.spriteDpr = dpr;
    return it.sprite;
  }

  /* ------------------------------------------------------------------ build */

  function readInk() {
    var cs = getComputedStyle(host);
    ink.line = cs.getPropertyValue('--momentum-line').trim() || '210 172 99';
    ink.dark = cs.getPropertyValue('--momentum-dark').trim() !== '0';
  }

  function resize() {
    var r = host.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    var mob = W < 640;
    shown = items.filter(function (it) { return !mob || it.phone; });
    items.forEach(function (it) { it.b.parentNode.hidden = shown.indexOf(it) < 0; });
    var fresh = !wd || wd.bodies.length !== shown.length;
    var next = world(W, H, shown.length);
    if (fresh) { var had = Boolean(wd); wd = next; if (had) settle(wd); } else {
      // The same masks in a stage of another size: they keep where they are and ease to their new places.
      wd.W = W; wd.H = H; wd.D = next.D; wd.r = next.r; wd.cx = next.cx; wd.cy = next.cy;
      wd.bodies.forEach(function (b, i) { b.hx = next.bodies[i].hx; b.hy = next.bodies[i].hy; b.r = next.r; });
    }
    bodies = wd.bodies;
    items.forEach(function (it) { it.sprite = null; });
    if (built) layoutCase();
  }

  /* ----------------------------------------------------------------- drawing */

  var tunnel = { streaks: [], gen: [] };
  (function seed() {
    for (var i = 0; i < TUN.streaks; i++) tunnel.streaks.push({ th: frac(i * 0.618034 + 0.13) * TAU, u: frac(i * 0.381966 + 0.07), jit: 0.6 + frac(i * 0.7548) * 0.8 });
    for (var m = 0; m < TUN.rings; m++) tunnel.gen.push(0);
  })();
  var prevRing = [];

  function drawTunnel(t, amt, dt, speed) {
    var cx = W / 2, cy = H / 2, rMax = Math.hypot(W, H) / 2 * 1.05;
    var col = 'rgb(' + ink.line + ' / ';
    var roll = ph * 0.045;
    var rings = lite ? 3 : TUN.rings, lanes = lite ? 10 : TUN.lanes;
    ctx.lineWidth = 1;
    // Streaks: the faster, the longer.
    var tail = Math.min(0.2, speed * 0.05);
    ctx.beginPath();
    for (var i = 0; i < (lite ? TUN.streaks / 2 : TUN.streaks); i++) {
      var s = tunnel.streaks[i];
      var u = frac(s.u + ph * s.jit);
      var p1 = project(s.th + roll, u, rMax), p0 = project(s.th + roll, Math.max(0, u - tail * s.jit), rMax);
      ctx.moveTo(cx + p0.x, cy + p0.y); ctx.lineTo(cx + p1.x, cy + p1.y);
    }
    ctx.strokeStyle = col + (0.5 * amt) + ')';
    ctx.stroke();
    // Rings: the tube's walls, a polygon at each depth, and the pictures between its ribs.
    for (var m = 0; m < rings; m++) {
      var um = frac(ph + m / rings);
      if (prevRing[m] !== undefined && um < prevRing[m]) tunnel.gen[m]++;
      prevRing[m] = um;
      var fade = smooth(0, 0.16, um) * (1 - smooth(0.5, 0.86, um)) * amt;
      if (fade < 0.01) continue;
      var pr = project(0, um, rMax);
      ctx.beginPath();
      for (var l = 0; l <= lanes; l++) {
        var th = (l + (m % 2) * 0.5) / lanes * TAU + roll;
        var q = project(th, um, rMax);
        if (l) ctx.lineTo(cx + q.x, cy + q.y); else ctx.moveTo(cx + q.x, cy + q.y);
      }
      ctx.strokeStyle = col + (0.34 * fade) + ')';
      ctx.stroke();
      var wT = pr.rho * TAU / lanes * 0.74, hT = wT * PIC_H / PIC_W;
      for (var k = 0; k < lanes; k++) {
        var tt = (k + (m % 2) * 0.5 + 0.5) / lanes * TAU + roll;
        var c = project(tt, um, rMax);
        var it = shown[(k * 5 + m * 7 + tunnel.gen[m] * 3) % shown.length];
        ctx.setTransform(dpr * Math.cos(tt - Math.PI / 2), dpr * Math.sin(tt - Math.PI / 2), -dpr * Math.sin(tt - Math.PI / 2), dpr * Math.cos(tt - Math.PI / 2), (cx + c.x) * dpr, (cy + c.y) * dpr);
        ctx.globalAlpha = fade * 0.8;
        if (it.tile && !lite) ctx.drawImage(it.tile, -wT / 2, -hT / 2, wT, hT);
        else { ctx.fillStyle = col + '0.12)'; ctx.fillRect(-wT / 2, -hT / 2, wT, hT); }
        ctx.globalAlpha = fade * 0.5;
        ctx.strokeStyle = col + '0.7)';
        ctx.strokeRect(-wT / 2, -hT / 2, wT, hT);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
    }
    // The far end: a light the masks fly out of, brightest at the arrival.
    var flash = 0.22 + 0.7 * Math.exp(-t / 1.1) * (arrived ? 1 : 0);
    var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.min(W, H) * (0.16 + 0.1 * flash));
    g.addColorStop(0, col + (0.5 * flash) + ')'); g.addColorStop(1, col + '0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  function eyeGlow(it, a, s, now) {
    var col = STATUS[it.tint];
    var pulse = 0.86 + 0.14 * Math.sin(now / 420 + it.i);
    for (var i = 0; i < s.eyes.length; i++) {
      var e = s.eyes[i], r = e.r * 1.7;
      var g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, r);
      g.addColorStop(0, col); g.addColorStop(0.55, col); g.addColorStop(1, col + '00');
      ctx.globalAlpha = a * pulse;
      ctx.fillStyle = g;
      ctx.fillRect(e.x - r, e.y - r, r * 2, r * 2);
    }
    ctx.globalAlpha = a;
  }

  function drawMasks(now) {
    var order = bodies.slice().sort(function (p, q) { return (p === held) - (q === held) || p.sc - q.sc; });
    for (var i = 0; i < order.length; i++) {
      var b = order[i];
      if (b.sc < 0.02) continue;
      var it = shown[b.i];
      if (!it.mask) continue;
      var s = sprite(it);
      var sc = (0.35 + 0.65 * b.sc) * (1 + 0.07 * b.hv);
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.a);
      ctx.scale(sc, sc);
      ctx.globalAlpha = clamp(b.sc * 1.4, 0, 1);
      if (it.finish !== 'colour') eyeGlow(it, ctx.globalAlpha, s, now);
      ctx.drawImage(s.c, -s.w / 2, -s.h / 2, s.w, s.h);
      if (it.finish !== 'colour' && ink.dark) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha *= 0.2;
        var col = STATUS[it.tint];
        for (var e = 0; e < s.eyes.length; e++) {
          var ey = s.eyes[e], gr = ctx.createRadialGradient(ey.x, ey.y, 0, ey.x, ey.y, ey.r * 2.4);
          gr.addColorStop(0, col); gr.addColorStop(1, col + '00');
          ctx.fillStyle = gr;
          ctx.fillRect(ey.x - ey.r * 2.4, ey.y - ey.r * 2.4, ey.r * 4.8, ey.r * 4.8);
        }
      }
      ctx.restore();
      if (b === held && b.hv > 0.05) {
        ctx.save();
        ctx.globalAlpha = 0.55 * b.hv;
        ctx.lineWidth = focused ? 2 : 1.2;
        ctx.strokeStyle = 'rgb(' + ink.line + ')';
        ctx.setLineDash(focused ? [] : [3, 6]);
        ctx.beginPath(); ctx.arc(b.x, b.y, b.r * sc * 1.18, 0, TAU); ctx.stroke();
        ctx.restore();
      }
    }
  }

  function draw(now, t, speed, dt) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var amt = reduced ? 0.7 : 0.62 + 0.38 * smooth(0, 1, speed / 1.2);
    drawTunnel(t, amt, dt, speed);
    drawMasks(now);
    drawn++;
    label();
  }

  /* The verdict tag beside the held mask. */
  var tagFor = null, tagSize = [0, 0];
  function label() {
    var b = held && held.sc > 0.7 ? held : null;
    if (b !== tagFor) {
      tagFor = b;
      if (b) {
        var it = shown[b.i];
        var m = tagEl.querySelector('.m');
        m.className = 'm is-on m--' + it.tint;
        m.innerHTML = M ? M.svg(it.kind) : '';
        tagEl.querySelector('b').textContent = RATING[it.tint];
        tagEl.querySelector('i').textContent = KIND[it.kind] + ' mask: ' + it.tag;
        tagSize = [tagEl.offsetWidth, tagEl.offsetHeight];
      }
      tagEl.classList.toggle('is-on', Boolean(b));
    }
    canvas.style.cursor = b ? 'pointer' : '';
    if (b) {
      var x = clamp(b.x - tagSize[0] / 2, 8, W - tagSize[0] - 8), y = clamp(b.y - b.r * b.sc - tagSize[1] - 10, 8, H - tagSize[1] - 8);
      tagEl.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
    }
  }

  /* ------------------------------------------------------------------- loop */

  function running() { return seen && arrived && !document.hidden && !reduced && !frozen; }
  // Busy: the arrival, a pointer that moved lately, a verdict still easing in or out, a push or scroll still dying away, masks still
  // moving. A pointer resting over the stage, or a mask held by it, does not keep the full rate.
  var lastMove = -1e9, heldSeen = null, heldAt = -1e9;
  // The reasons it is busy, as bits (for the checks: which one keeps a field from resting).
  var WHY = ['arrival', 'pointer', 'held', 'push', 'click', 'moving'];
  function busyBits(now) {
    return (now - started < 4200 ? 1 : 0) | (now - lastMove < 1500 ? 2 : 0) | (now - heldAt < 700 ? 4 : 0) | (kick > 0.02 ? 8 : 0) | (now - lastClick < 2500 ? 16 : 0) | (wd.energy > 60 ? 32 : 0);
  }
  function busy(now) {
    if (held !== heldSeen) { heldSeen = held; heldAt = now; }
    return busyBits(now) !== 0;
  }
  var QUIET_MS = 3000, lastActive = 0, resting = false;
  var govAcc = 0, govN = 0, govSlow = 0;
  function frame(now) {
    raf = 0;
    ticks++;
    if (!running()) { last = lastDraw = 0; return; }
    var gdt = last ? (now - last) / 1000 : 0;
    last = now;
    if (!started) started = now;
    if (gdt > 0 && gdt < 0.5 && now - started > 2500) {
      govAcc += gdt; govN++;
      if (govAcc >= 1) { if (govN / govAcc < 30) { if (++govSlow >= 2) lite = true; } else govSlow = 0; govAcc = 0; govN = 0; }
    }
    // Nothing has touched it for a while and everything has settled: the loop stops outright (the picture stays), and any touch of
    // the page over it wakes it with a small push.
    if (busy(now)) lastActive = now;
    else if (now - lastActive > QUIET_MS) { resting = true; last = lastDraw = 0; return; }
    raf = requestAnimationFrame(frame);
    if (lastDraw && now - lastDraw < IDLE_MS - 4 && !busy(now)) return;
    var dt = lastDraw ? Math.min(0.1, (now - lastDraw) / 1000) : 1 / 60;
    // The clock's time since the last frame: the physics takes a short step (a long one would throw masks through each other), but a
    // push dies away and the tunnel travels by the clock. Else a machine drawing under ten frames a second keeps a push alive for
    // longer than it lasts (a scroll's lasts 3.5 s), and the field does not rest when it should.
    var clock = lastDraw ? Math.min(1, (now - lastDraw) / 1000) : 1 / 60;
    lastDraw = now;
    var w0 = performance.now();
    var t = (now - started) / 1000;
    kick *= Math.exp(-clock / 0.7);
    var speed = tunnelSpeed(t, kick);
    ph += speed * clock;
    phT = t;
    var p = null;
    if (ptr) {
      p = { x: ptr.x, y: ptr.y, vx: ptrPrev ? clamp((ptr.x - ptrPrev.x) / dt, -1800, 1800) : 0, vy: ptrPrev ? clamp((ptr.y - ptrPrev.y) / dt, -1800, 1800) : 0 };
      ptrPrev = { x: ptr.x, y: ptr.y };
      hover();
    } else ptrPrev = null;
    step(wd, dt, p, false);
    bodies.forEach(function (b) { b.hv += (((b === held) ? 1 : 0) - b.hv) * ease(dt, 0.12); var sp = shown[b.i].sprite; if (sp) { b.sw = sp.w; b.sh = sp.h; } });
    draw(now, t, speed, dt);
    frames++;
    work += performance.now() - w0;
  }
  // Every call is a reason to run: a touch of the page over the field, a scroll, a click, a new picture, a change of colour or size.
  function wake() {
    if (!running()) return;
    lastActive = performance.now();
    if (resting) {
      resting = false;
      wd.bodies.forEach(function (b) { if (b.t >= 0) { b.vx += Math.cos(b.phase) * 22; b.vy += Math.sin(b.phase * 1.3) * 22; } });
    }
    if (!raf) raf = requestAnimationFrame(frame);
  }

  // Reduced motion: one still arrangement, drawn again only when something changes.
  var stillQueued = false;
  function freezeStill() {
    if (!reduced || !seen || !wd || stillQueued) return;
    stillQueued = true;
    requestAnimationFrame(function () {
      stillQueued = false;
      if (!started) started = performance.now();
      arrived = true;
      settle(wd);
      bodies.forEach(function (b) { b.hv = b === held ? 1 : 0; });
      draw(started, 99, 0, 0);
    });
  }

  /* ------------------------------------------------------------ interaction */

  function hover() { if (!focused) held = pick(wd, ptr.x, ptr.y); }

  var scrollY0 = window.scrollY || 0;
  addEventListener('scroll', function () {
    var y = window.scrollY || 0;
    if (seen && !reduced) kick = Math.min(3, kick + Math.abs(y - scrollY0) * 0.004);
    scrollY0 = y;
    if (client) locate();
    wake();
  }, { passive: true });
  function locate() {
    var was = ptr;
    ptr = null;
    if (client) {
      var r = host.getBoundingClientRect();
      var x = client.x - r.left, y = client.y - r.top;
      if (x >= 0 && y >= 0 && x <= r.width && y <= r.height) ptr = { x: x, y: y };
    }
    if (was && !ptr && !focused) held = null;
    if (reduced && ptr) { held = pick(wd, ptr.x, ptr.y); freezeStill(); }
    if (reduced && !ptr && was) freezeStill();
    if (ptr || was) wake();
  }
  addEventListener('pointermove', function (e) {
    if (e.pointerType !== 'mouse') return;
    client = { x: e.clientX, y: e.clientY };
    lastMove = performance.now();
    locate();
  }, { passive: true });
  rootEl.addEventListener('pointerleave', function () { client = null; locate(); });

  host.addEventListener('click', function (e) {
    if (e.target.closest('.momentum__build, .momentum__list') || !wd || !arrived) return;
    var r = host.getBoundingClientRect();
    var x = e.clientX - r.left, y = e.clientY - r.top;
    var b = pick(wd, x, y);
    press(b, x, y);
  });
  function press(b, x, y) {
    lastClick = performance.now();
    if (!reduced) { blast(wd, x, y, b); kick = Math.min(3, kick + 1.4); wake(); }
    if (b) { held = b; openBuild(b); }
  }

  // The list: tabbing to a mask holds it (its verdict shows); Enter or Space opens its check.
  listEl.addEventListener('focusin', function (e) {
    var bt = e.target.closest('button');
    if (!bt || !wd) return;
    var i = shown.findIndex(function (it) { return it.b === bt; });
    if (i < 0) return;
    focused = true; held = bodies[i];
    if (reduced) freezeStill(); else wake();
  });
  listEl.addEventListener('focusout', function () { focused = false; held = null; if (reduced) freezeStill(); });
  listEl.addEventListener('click', function (e) {
    var bt = e.target.closest('button');
    var i = bt ? shown.findIndex(function (it) { return it.b === bt; }) : -1;
    if (i < 0) return;
    var b = bodies[i];
    press(b, b.x, b.y + b.r);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && built && built.open) closeBuild(); });

  /* ------------------------------------------------------------- the check */

  var built = null;        // the check's elements, made when it is first opened
  function el(tag, cls, html) { var n = document.createElement(tag); if (cls) n.className = cls; if (html) n.innerHTML = html; return n; }

  function make() {
    var root_ = el('div', 'mb');
    root_.hidden = true;
    root_.setAttribute('role', 'dialog');
    root_.setAttribute('aria-label', 'Sentinel checking a scam');
    root_.innerHTML =
      '<div class="mb__chip"><span class="m is-on"></span><span class="mb__chiptext"><b></b><i></i></span></div>' +
      '<button type="button" class="mb__close" aria-label="Close this check"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>' +
      '<div class="mb__ask" aria-hidden="true"><i class="mb__dim"></i><span class="mb__typed"></span></div>' +
      '<div class="mb__pics"></div>' +
      '<div class="mb__shot"><img alt=""><div class="mb__flags"></div></div>' +
      '<div class="mb__panel" aria-live="polite" aria-busy="true"><h3 class="mb__title"></h3><ol class="mb__rows"></ol><p class="mb__link"><b></b><code></code></p><p class="mb__verdict"></p><p class="mb__note">A made-up example, drawn for this page.</p></div>' +
      '<div class="mb__cursors"></div>';
    host.appendChild(root_);
    var q = function (s) { return root_.querySelector(s); };
    var b = { root: root_, chip: q('.mb__chip'), close: q('.mb__close'), ask: q('.mb__ask'), askTyped: q('.mb__typed'), askDim: q('.mb__dim'), pics: q('.mb__pics'), shot: q('.mb__shot'), shotImg: q('.mb__shot img'),
      flags: q('.mb__flags'), panel: q('.mb__panel'), title: q('.mb__title'), rows: q('.mb__rows'), link: q('.mb__link'), verdict: q('.mb__verdict'), note: q('.mb__note'), cursors: q('.mb__cursors'),
      open: false, phase: 'closed', it: null, picked: null, cur: [], pic: [], fall: [], typers: [], steps: [], t0: 0, raf: 0, last: 0 };
    ['Look', 'Link', 'Words'].forEach(function (name, k) {
      var c = el('div', 'mb__cur mb__cur--' + k, '<svg viewBox="0 0 16 20" aria-hidden="true"><path d="M1 1l13 7.2-5.6 1.6L6 16.6z" fill="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg><span>' + name + '</span>');
      b.cursors.appendChild(c);
      b.cur.push({ el: c, x: 0, y: 0 });
    });
    b.close.addEventListener('click', closeBuild);
    root_.addEventListener('click', function (e) {
      if (e.target.closest('.mb__pic') || e.target.closest('.mb__close')) return;
      if (b.phase === 'building') finishNow();
      else if (b.phase === 'done' && !e.target.closest('.mb__shot, .mb__panel, .mb__chip')) closeBuild();
    });
    return b;
  }

  var plan = null, stagePics = [], cursorBox = null;
  function layoutCase() {
    if (!built) return;
    plan = casePlan(W, H);
    var s = plan.shot, p = plan.panel;
    built.shot.style.cssText = 'left:' + s.x + 'px;top:' + s.y + 'px;width:' + s.w + 'px;height:' + s.h + 'px';
    built.panel.style.cssText = 'left:' + p.x + 'px;top:' + p.y + 'px;width:' + p.w + 'px;max-height:' + Math.max(120, p.h) + 'px';
    var askW = Math.min(W - 32, 560);
    var askTop = W < 640 ? 88 : 64;
    built.ask.style.cssText = 'left:' + Math.round((W - askW) / 2) + 'px;top:' + askTop + 'px;width:' + askW + 'px';
    built.askDim.textContent = Math.round(askW) + ' × 56';
    // Each finding keeps the room its words will need, so nothing below it shifts while they are typed.
    var lines = built.rows.querySelectorAll('.mb__line').length ? Array.prototype.slice.call(built.rows.querySelectorAll('.mb__line')) : [];
    var fi = built.it ? FOUND[built.it.id] : null;
    if (fi) {
      lines.forEach(function (ln, i) { reserve(ln, fi.flags[i][5]); });
      reserve(built.link.lastChild, fi.link[1].join(''));
    }
    var area = { top: askTop + 56 + 24, bottom: H - 24 };
    cursorBox = { cx: W / 2, cy: (area.top + area.bottom) / 2 + 10, rx: Math.min(W * 0.34, 440), ry: Math.max(40, Math.min((area.bottom - area.top) * 0.34, 150)) };
    if (built.pic.length) { var pw = picSize(); built.pic.forEach(function (p_) { p_.el.style.width = pw.w + 'px'; p_.el.style.height = pw.h + 'px'; p_.w = pw.w; p_.h = pw.h; }); }
    // The frames' sizes, as drawn, read as the tags on them.
    var k = s.w / PIC_W;
    Array.prototype.forEach.call(built.flags.children, function (f, i) {
      var fl = built.it && FOUND[built.it.id] ? FOUND[built.it.id].flags[i] : null;
      if (fl) f.querySelector('em').textContent = Math.round(fl[2] * k) + ' × ' + Math.round(fl[3] * k);
    });
  }
  function reserve(node, full) {
    var keep = node.textContent;
    node.style.minHeight = '';
    node.textContent = full;
    var h = node.offsetHeight;
    node.textContent = keep;
    if (h) node.style.minHeight = h + 'px';
  }
  function picSize() { var w = coarse || W < 640 ? Math.min(W * 0.4, 150) : clamp(W * 0.17, 130, 190); return { w: Math.round(w), h: Math.round(w * PIC_H / PIC_W) }; }

  function openBuild(body) {
    var it = shown[body.i];
    if (!built) built = make();
    var b = built;
    if (b.open) return;
    b.open = true; b.it = it; b.origin = it; b.picked = null; b.phase = 'ask';
    b.root.hidden = false;
    b.root.classList.remove('is-done', 'is-building', 'is-picked', 'is-final', 'is-out');
    // The verdict chip.
    var m = b.chip.querySelector('.m');
    m.className = 'm is-on m--' + it.tint;
    m.innerHTML = M ? M.svg(it.kind) : '';
    b.chip.querySelector('b').textContent = KIND[it.kind] + ' mask, ' + it.tint + ': ' + RATING[it.tint];
    b.chip.querySelector('i').textContent = it.tag;
    tagEl.classList.remove('is-on'); tagFor = null;
    // The case for the mask's own scam is filled in now, so a picture caught later fills the same places.
    fillCase(it);
    layoutCase();
    host.classList.add('is-checking');
    inView();
    var instant = reduced;
    if (instant) { b.root.classList.add('is-open', 'is-final'); finalState(); b.close.focus({ preventScroll: true }); wakeBuild(); return; }
    // The field has a moment to take the shove, then the check comes over it.
    b.phase = 'ask';
    setTimeout(function () {
      if (!b.open) return;
      b.root.classList.add('is-open', 'is-building');
      b.t0 = performance.now();
      b.askTyped.textContent = '';
      makePics(it);
      b.steps = [{ at: 0.1, run: function () { b.ask.classList.add('is-in'); curTo(0, b.ask.offsetLeft + 12, b.ask.offsetTop + 12); } },
        { at: 0.55, run: function () { b.typers.push({ el: b.askTyped, text: ASK, start: now() , cps: 38 }); b.phase = 'juggle'; b.root.classList.add('is-juggle'); } },
        { at: 12.5, run: function () { if (b.phase === 'juggle') pickPic(autoPic()); } }];
      b.close.focus({ preventScroll: true });
      wakeBuild();
    }, 420);
    setTimeout(function () { if (b.open) { frozen = true; } }, 1000);
  }
  function now() { return performance.now(); }
  // The check is built to fill the stage: if the page's own bar covers its top (or the viewport cuts its bottom), the page eases to it.
  function inView() {
    var r = host.getBoundingClientRect(), bar = 84;
    var by = r.top < bar ? r.top - bar : r.bottom > innerHeight && r.height <= innerHeight - bar ? r.bottom - innerHeight : 0;
    if (by) scrollBy({ top: by, behavior: reduced ? 'instant' : 'smooth' });
  }

  function fillCase(it) {
    var b = built, f = FOUND[it.id];
    b.shotImg.src = it.picSrc;
    b.shotImg.alt = it.label + ' (a made-up example)';
    b.title.textContent = f.title;
    b.flags.textContent = ''; b.rows.textContent = '';
    f.flags.forEach(function (fl, i) {
      var box = el('span', 'mb__flag', '<b>' + (i + 1) + '</b><em></em>');
      box.style.cssText = 'left:' + fl[0] / PIC_W * 100 + '%;top:' + fl[1] / PIC_H * 100 + '%;width:' + fl[2] / PIC_W * 100 + '%;height:' + fl[3] / PIC_H * 100 + '%';
      b.flags.appendChild(box);
      var row = el('li', 'mb__row', '<b>' + (i + 1) + '. ' + fl[4] + '</b><span class="mb__line"></span>');
      b.rows.appendChild(row);
    });
    b.link.firstChild.textContent = f.link[0];
    b.link.lastChild.textContent = '';
    b.verdict.innerHTML = '<span class="m is-on m--' + it.tint + '">' + (M ? M.svg(it.kind) : '') + '</span><span><b>' + RATING[it.tint] + '.</b> ' + it.caption + '</span>';
    b.panel.setAttribute('aria-busy', 'true');
  }

  /* The pictures juggled: five of the twelve, the mask's own among them. */
  function makePics(it) {
    var b = built;
    b.pics.textContent = ''; b.pic = [];
    var others = shown.filter(function (o) { return o !== it; });
    var pickN = shown.length >= 10 ? 4 : 3;
    var chosen = [it];
    for (var i = 0; i < pickN; i++) chosen.push(others[(i * 3 + it.i) % others.length]);
    chosen = chosen.filter(function (v, i, a) { return a.indexOf(v) === i; });
    var pw = picSize();
    chosen.forEach(function (c, j) {
      var bt = el('button', 'mb__pic');
      bt.type = 'button';
      bt.setAttribute('aria-label', 'Check this one: ' + c.label.replace(/\. (Scam|Virus|Malware) mask.*$/, ''));
      var im = new Image(); im.alt = ''; im.src = c.picSrc; im.draggable = false;
      bt.appendChild(im);
      bt.style.width = pw.w + 'px'; bt.style.height = pw.h + 'px';
      bt.style.transform = 'translate3d(' + Math.round(W / 2 - pw.w / 2) + 'px,' + Math.round(H / 2 - pw.h / 2) + 'px,0)';   // its place till the first frame moves it (never the stage's corner)
      b.pics.appendChild(bt);
      var o = { el: bt, it: c, j: j, w: pw.w, h: pw.h, clock: j * 0.7, x: W / 2, y: H / 2, px: W / 2, py: H / 2, rot: 0, hot: false, rate: 1 };
      bt.addEventListener('pointerenter', function () { o.hot = true; });
      bt.addEventListener('pointerleave', function () { o.hot = false; });
      bt.addEventListener('click', function () { if (b.phase === 'juggle') pickPic(o); });
      b.pic.push(o);
    });
  }
  function autoPic() { return built.pic[0]; }

  /* A picture caught: it hangs in the air where its findings will be, the box is erased, the rest fall. */
  function pickPic(o) {
    var b = built;
    if (b.phase !== 'juggle' || !o) return;
    b.phase = 'picked';
    b.picked = o;
    b.it = o.it;
    b.root.classList.remove('is-juggle');
    b.root.classList.add('is-picked');
    fillCase(o.it);
    layoutCase();
    var t = now();
    b.typers = b.typers.filter(function (ty) { return ty.el !== b.askTyped; });
    b.typers.push({ el: b.askTyped, text: ASK, start: t, cps: 80, back: true });
    var chip = b.chip;
    chip.querySelector('b').textContent = KIND[o.it.kind] + ' mask, ' + o.it.tint + ': ' + RATING[o.it.tint];
    var m = chip.querySelector('.m'); m.className = 'm is-on m--' + o.it.tint; m.innerHTML = M ? M.svg(o.it.kind) : '';
    chip.querySelector('i').textContent = o.it.tag;
    b.pic.forEach(function (p) {
      if (p === o) return;
      p.fall = { vx: (p.x - p.px) * 40 + (p.j % 2 ? 90 : -90), vy: (p.y - p.py) * 40 - 260, rv: (p.j % 2 ? 1 : -1) * (1.2 + p.j * 0.3) };
      b.fall.push(p);
      p.el.disabled = true;
    });
    b.pic = [o];
    b.fromPic = { x: o.x, y: o.y, rot: o.rot, w: o.w };
    b.landAt = t;
    var s = plan.shot, pn = plan.panel;
    var after = function (at, fn) { b.steps.push({ at: (t - b.t0) / 1000 + at, run: fn }); };
    after(0.35, function () { curTo(0, s.x + 8, s.y + 8); curTo(1, pn.x + pn.w - 60, pn.y + 90); curTo(2, pn.x + pn.w - 60, pn.y + 40); b.ask.classList.add('is-out'); });
    after(0.85, function () { o.el.hidden = true; b.shot.classList.add('is-in'); b.panel.classList.add('is-in'); b.phase = 'building'; typeTitle(); });
    var f = FOUND[o.it.id];
    var at = 1.0;
    f.flags.forEach(function (fl, i) {
      var k = plan.shot.w / PIC_W;
      after(at, function () { curTo(0, plan.shot.x + (fl[0] + fl[2]) * k + 4, plan.shot.y + fl[1] * k - 2); });
      after(at + 0.4, function () { b.flags.children[i].classList.add('is-in'); });
      after(at + 0.55, function () {
        var row = b.rows.children[i]; row.classList.add('is-in');
        var rect = row.getBoundingClientRect(), hr = host.getBoundingClientRect();
        curTo(2, Math.min(rect.right - hr.left + 6, W - 70), rect.top - hr.top + 4);
        b.typers.push({ el: row.querySelector('.mb__line'), text: fl[5], start: now(), cps: 70 });
      });
      at += 1.05;
    });
    after(at + 0.2, function () {
      var rect = b.link.getBoundingClientRect(), hr = host.getBoundingClientRect();
      b.link.classList.add('is-in');
      curTo(1, Math.min(rect.right - hr.left + 6, W - 70), rect.top - hr.top + 8);
      b.typers.push({ el: b.link.lastChild, text: f.link[1].join(''), start: now(), cps: 60 });
    });
    after(at + 1.5, function () { b.verdict.classList.add('is-in'); b.note.classList.add('is-in'); });
    after(at + 2.1, function () { finishCase(); });
    wakeBuild();
  }
  function typeTitle() { var b = built; b.title.classList.add('is-in'); }

  function curTo(k, x, y) {
    var c = built.cur[k];
    c.x = x; c.y = y;
    // A cursor that is not yet shown appears where it is going (it would else glide in from the stage's top left corner, where it rests).
    if (!c.el.classList.contains('is-on')) {
      c.el.style.transition = 'none';
      c.el.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
      void c.el.offsetWidth;
      c.el.style.transition = '';
    }
    c.el.classList.add('is-on');
    c.el.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
  }

  function finishCase() {
    var b = built;
    if (b.phase === 'done') return;
    b.phase = 'done';
    b.root.classList.remove('is-building'); b.root.classList.add('is-done');
    b.panel.setAttribute('aria-busy', 'false');
    b.cur.forEach(function (c) { c.el.classList.remove('is-on'); });
  }

  /* Everything at once: the findings in full, no cursors. */
  function finalState() {
    var b = built;
    var f = FOUND[b.it.id];
    b.typers = []; b.steps = []; b.fall.forEach(function (p) { p.el.hidden = true; }); b.fall = [];
    b.pics.textContent = ''; b.pic = [];
    b.root.classList.add('is-final', 'is-picked', 'is-open');
    b.ask.classList.add('is-out');
    b.shot.classList.add('is-in'); b.panel.classList.add('is-in'); b.title.classList.add('is-in');
    Array.prototype.forEach.call(b.flags.children, function (x) { x.classList.add('is-in'); });
    Array.prototype.forEach.call(b.rows.children, function (row, i) { row.classList.add('is-in'); row.querySelector('.mb__line').textContent = f.flags[i][5]; });
    b.link.classList.add('is-in'); b.link.lastChild.textContent = f.link[1].join('');
    b.verdict.classList.add('is-in'); b.note.classList.add('is-in');
    b.phase = 'done';
    b.root.classList.remove('is-building'); b.root.classList.add('is-done');
    b.panel.setAttribute('aria-busy', 'false');
    b.cur.forEach(function (c) { c.el.classList.remove('is-on'); });
  }
  function finishNow() {
    var b = built;
    if (b.phase === 'juggle') { pickPic(autoPic()); }
    if (b.phase === 'picked' || b.phase === 'building') {
      b.fall.forEach(function (p) { p.el.hidden = true; }); b.fall = [];
      if (b.picked) b.picked.el.hidden = true;
      finalState();
    }
  }

  function closeBuild() {
    var b = built;
    if (!b || !b.open) return;
    b.open = false; b.phase = 'closed';
    b.steps = []; b.typers = [];
    b.root.classList.remove('is-open');
    // What was built is cleared once the check has faded, so the next one starts from nothing.
    var clear = function () {
      if (b.open) return;
      b.root.hidden = true;
      b.pics.textContent = ''; b.pic = []; b.fall = [];
      b.root.classList.remove('is-done', 'is-building', 'is-picked', 'is-final', 'is-juggle');
      [b.ask, b.shot, b.panel, b.title, b.link, b.verdict, b.note].forEach(function (n) { n.classList.remove('is-in', 'is-out'); });
      b.cur.forEach(function (c) { c.el.classList.remove('is-on'); });
    };
    if (reduced) clear(); else setTimeout(clear, 260);
    host.classList.remove('is-checking');
    frozen = false;
    held = null;
    if (b.root.contains(document.activeElement)) {
      var home = lastWasKey ? b.origin.b : null;
      if (home) home.focus({ preventScroll: true }); else document.activeElement.blur();
    }
    if (reduced) freezeStill(); else { last = lastDraw = 0; wake(); }
  }
  var lastWasKey = false;
  addEventListener('keydown', function () { lastWasKey = true; }, true);
  addEventListener('pointerdown', function () { lastWasKey = false; }, true);

  /* The check's own loop: it runs only while something in it moves. */
  function wakeBuild() { var b = built; if (b && !b.raf && !reduced) b.raf = requestAnimationFrame(buildFrame); }
  function buildFrame(tNow) {
    var b = built;
    b.raf = 0;
    if (!b.open || document.hidden || !seen) { b.last = 0; return; }
    var dt = b.last ? Math.min(0.05, (tNow - b.last) / 1000) : 1 / 60;
    b.last = tNow;
    var tt = (tNow - b.t0) / 1000;
    var moving = false;
    // Steps.
    b.steps.sort(function (p, q) { return p.at - q.at; });
    while (b.steps.length && b.steps[0].at <= tt) b.steps.shift().run();
    if (b.steps.length) moving = true;
    // Typing.
    for (var i = b.typers.length - 1; i >= 0; i--) {
      var ty = b.typers[i], ms = tNow - ty.start;
      ty.el.textContent = typed(ty.text, ms, ty.cps, ty.back);
      var finished = ms * ty.cps / 1000 >= ty.text.length;
      ty.el.classList.toggle('is-typing', !finished);
      if (finished) b.typers.splice(i, 1);
    }
    if (b.typers.length) moving = true;
    // The juggling.
    if (b.phase === 'juggle' && b.pic.length) {
      var cur = [0, 1, 2].map(function (k) { return cursorAt(k, 3, tt, cursorBox); });
      cur.forEach(function (c, k) { var cc = b.cur[k]; cc.x = c.x; cc.y = c.y; cc.el.classList.add('is-on'); cc.el.style.transform = 'translate3d(' + Math.round(c.x) + 'px,' + Math.round(c.y) + 'px,0)'; });
      b.pic.forEach(function (p) {
        // Under the pointer a picture stops where it is (the cursors keep circling, so its place is held, not only its clock) and goes on from there.
        if (p.hot && !p.wasHot) p.held = { x: p.x, y: p.y, rot: p.rot };
        p.wasHot = p.hot;
        p.rate = holdRate(p.rate, p.hot, dt);
        p.clock += dt * p.rate;
        var q = juggle(p.j, p.clock, cur, coarse ? 3.1 : 2.2);
        p.px = p.x; p.py = p.y;
        if (p.held) {
          p.x = p.held.x + (q.x - p.held.x) * p.rate; p.y = p.held.y + (q.y - p.held.y) * p.rate; p.rot = p.held.rot + (q.rot - p.held.rot) * p.rate;
          if (!p.hot && p.rate > 0.995) p.held = null;
        } else { p.x = q.x; p.y = q.y; p.rot = q.rot; }
        p.el.style.transform = 'translate3d(' + Math.round(p.x - p.w / 2) + 'px,' + Math.round(p.y - p.h / 2) + 'px,0) rotate(' + p.rot.toFixed(3) + 'rad)';
        p.el.classList.add('is-placed');
      });
      moving = true;
    }
    // The caught one rises to its place; the others fall.
    if (b.picked && b.landAt && b.phase !== 'done' && !b.picked.el.hidden) {
      var s = clamp((tNow - b.landAt) / 760, 0, 1), k = spring(s);
      var sh = plan.shot, fp = b.fromPic;
      var cx = fp.x + (sh.x + sh.w / 2 - fp.x) * k, cy = fp.y + (sh.y + sh.h / 2 - fp.y) * k, w = fp.w + (sh.w - fp.w) * k;
      var h = w * PIC_H / PIC_W;
      b.picked.el.style.width = w + 'px'; b.picked.el.style.height = h + 'px';
      b.picked.el.style.transform = 'translate3d(' + Math.round(cx - w / 2) + 'px,' + Math.round(cy - h / 2) + 'px,0) rotate(' + (fp.rot * (1 - k)).toFixed(3) + 'rad)';
      if (s < 1) moving = true;
    }
    for (var f = b.fall.length - 1; f >= 0; f--) {
      var p = b.fall[f], fl = p.fall;
      fl.vy += 1900 * dt;
      p.x += fl.vx * dt; p.y += fl.vy * dt; p.rot += fl.rv * dt;
      p.el.style.transform = 'translate3d(' + Math.round(p.x - p.w / 2) + 'px,' + Math.round(p.y - p.h / 2) + 'px,0) rotate(' + p.rot.toFixed(3) + 'rad)';
      if (p.y - p.h > H) { p.el.hidden = true; b.fall.splice(f, 1); } else moving = true;
    }
    if (moving || b.phase === 'juggle') b.raf = requestAnimationFrame(buildFrame);
  }

  /* ------------------------------------------------------------- lifecycle */

  resize();
  readInk();
  if (window.ResizeObserver) new ResizeObserver(function () { resize(); if (reduced) freezeStill(); }).observe(host);
  new MutationObserver(function () { readInk(); if (reduced) freezeStill(); }).observe(rootEl, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', function () { readInk(); if (reduced) freezeStill(); });
  // The pictures are fetched once the chapter is near; the arrival starts once a good part of it is on screen.
  var nearby = new IntersectionObserver(function (es) {
    if (!es.some(function (e) { return e.isIntersecting; })) return;
    nearby.disconnect();
    near = true;
    fetchAll();
  }, { rootMargin: '600px 0px' });
  nearby.observe(host);
  new IntersectionObserver(function (es) {
    var e = es[es.length - 1];
    seen = e.isIntersecting;
    rootEl.classList.toggle('momentum-in-view', seen);
    if (seen && e.intersectionRatio >= 0.25) arrived = true;
    if (reduced) freezeStill(); else wake();
    if (built && built.open) wakeBuild();
  }, { threshold: [0, 0.25] }).observe(host);
  document.addEventListener('visibilitychange', function () { wake(); wakeBuild(); });

  // For the website checks (scripts/verify-web/27-momentum.js): what the field and the check are doing.
  root.SentinelMomentum = {
    // Where the first eye of mask i is on the stage now (it turns and swells with the mask): for the checks to read the colour there.
    eye: function (i) {
      var m = bodies[i], it = shown[i];
      if (!m || !it.mask || it.finish === 'colour') return null;
      var e = sprite(it).eyes[0], sc = (0.35 + 0.65 * m.sc) * (1 + 0.07 * m.hv), c = Math.cos(m.a), s = Math.sin(m.a);
      return { x: m.x + (e.x * c - e.y * s) * sc, y: m.y + (e.x * s + e.y * c) * sc };
    },
    state: function () {
      var r = host.getBoundingClientRect();
      var b = built;
      return {
        running: Boolean(raf) || running(), seen: seen, arrived: arrived, reduced: reduced, frames: frames, drawn: drawn, ticks: ticks, work: work, energy: wd.energy, mobile: W < 640, n: bodies.length, lite: lite,
        loaded: items.filter(function (i) { return i.mask; }).length, pics: items.filter(function (i) { return i.pic; }).length,
        stage: { left: r.left, top: r.top, width: W, height: H }, pointer: ptr, held: held ? held.i : null, speed: tunnelSpeed(started ? (performance.now() - started) / 1000 : 0, kick), ph: ph, travelled: ph - 0.37, owed: tunnelTravel(phT), kick: kick, why: WHY.filter(function (n, i) { return wd && busyBits(performance.now()) & (1 << i); }),
        tag: tagEl.classList.contains('is-on') ? tagEl.textContent : '', status: STATUS, line: ink.line,
        masks: bodies.map(function (m) { var it = shown[m.i]; return { i: m.i, id: it.id, kind: it.kind, tint: it.tint, finish: it.finish, x: m.x, y: m.y, r: m.r * m.sc, sc: m.sc, vx: m.vx, vy: m.vy, a: m.a, eyes: it.finish === 'colour' ? null : STATUS[it.tint], ready: Boolean(it.mask), ex: m.ex, ey: m.ey }; }),
        check: b ? { open: b.open, phase: b.phase, id: b.it && b.it.id, pics: b.pic.map(function (p) { var q = p.el.getBoundingClientRect(); return { id: p.it.id, x: q.left - r.left + q.width / 2, y: q.top - r.top + q.height / 2, w: q.width, h: q.height, hot: p.hot, rate: p.rate }; }),
          falling: b.fall.length, ask: b.askTyped.textContent, rows: Array.prototype.map.call(b.rows.children, function (x) { return x.querySelector('.mb__line').textContent; }), link: b.link.lastChild.textContent,
          flags: Array.prototype.filter.call(b.flags.children, function (x) { return x.classList.contains('is-in'); }).length, verdict: b.verdict.textContent, busy: b.panel.getAttribute('aria-busy'),
          shot: (function () { var q = b.shot.getBoundingClientRect(); return { x: q.left - r.left, y: q.top - r.top, w: q.width, h: q.height }; })(),
          panel: (function () { var q = b.panel.getBoundingClientRect(); return { x: q.left - r.left, y: q.top - r.top, w: q.width, h: q.height }; })(), cursors: b.cur.filter(function (c) { return c.el.classList.contains('is-on'); }).length } : null
      };
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
