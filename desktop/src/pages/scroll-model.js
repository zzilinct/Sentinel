/*
 * Where the page is, and where it will be when the next frame of the marks shows. No page, no window, no clock of its own:
 * times are given (milliseconds, all on one clock), so recorded scrolls can be replayed through it (tests/scroll-model.test.js).
 *
 *   wheel(t, px)    a notch turned at t, worth px. The page follows on the browser's own curve, re-aimed at each notch.
 *   sample(t, y)    the page was seen on the screen at y, in a copy made at t. It is compared with what was expected for
 *                   THAT moment, never for now, and only the difference corrects the curve.
 *   grab(t, x, y)   with a mouse button held, the pointer was at x, y at t; the first is the press. release(t): let go.
 *                   A dragged scrollbar moves the page a fixed number of times as far as the pointer goes. How many, and
 *                   how much later, comes from the first copies of that drag; until they agree, and as soon as they no
 *                   longer do (selected text, a dragged window), the pointer counts for nothing.
 *   rest(y)         the page is known to stand at y.
 *   at(ts)          where to draw the marks in the frame of ts: where the page is when that frame reaches the screen.
 *
 * Nothing it draws turns back while the page goes on: a guess that ran ahead waits for the page.
 */
(function (root) {
  'use strict';
  // Chromium's wheel scroll (cc/animation/scroll_offset_animation_curve.cc): ease in and out; 200 ms for up to 120 px,
  // down to 100 ms from 480 px; a new notch re-aims it from where it is, at the speed it has.
  var X1 = 0.42, X2 = 0.58;
  function duration(px) { return Math.min(12, Math.max(6, 14 - Math.abs(px) / 60)) / 60 * 1000; }
  // Firefox's (layout/generic/ScrollAnimationBezierPhysics.cpp, with the preferences it comes with): it eases in, from rest
  // too, and goes slowly to its end; as long as twice the notches are apart, over the last three, 50 to 200 ms; a new notch
  // starts it afresh from where it is, at the speed it has.
  // late: how long after the wheel turned the page begins each curve, the first and those in a burst alike (one time
  // for all explains the recorded ones best). The copies say 62 of it, for the picture they show is up to one old, and single
  // ones 52 to 69: learned from each, it wandered as far, and the marks with it (3 px a ms in a burst). So it stays, unless
  // the average of the copies is `apart` from that: another computer, where what they say is taken. (Drawn off at
  // full speed from rest, as until 1.23.11, the marks ran ahead of its first pictures and were behind by its last.)
  var FIREFOX = { least: 50, most: 200, start: 0.25, end: 0.6, late: 56, said: 62, apart: 6 };
  function geckos(name) { return name === 'firefox' || name === 'librewolf'; }
  function bezier(X1, y1, X2, x) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var lo = 0, hi = 1, m;
    for (var i = 0; i < 24; i++) { m = (lo + hi) / 2; if (3 * (1 - m) * (1 - m) * m * X1 + 3 * (1 - m) * m * m * X2 + m * m * m < x) lo = m; else hi = m; }
    return 3 * (1 - m) * (1 - m) * m * y1 + 3 * (1 - m) * m * m + m * m * m;
  }
  function along(leg, t) { return leg.ms ? leg.from + (leg.to - leg.from) * bezier(leg.x1, leg.y1, leg.x2, (t - leg.t) / leg.ms) : t < leg.t ? leg.from : leg.to; }

  var LEAD = 30;          // a frame of the marks reaches the screen about this long after its time (calibration: at 25 they were 3 to 7 ms behind in every long scroll of runs 52027145400, 52029095870 and 52029110534, in Edge and in Firefox)
  var DELAY = 32;         // a notch shows on the page about this long after it turned; learned from the pixels as it goes
  var DELAY_MIN = 8, DELAY_MAX = 80;
  var REACH = 45;         // movement without a wheel is drawn on at its present speed for at most this long
  var REACH_PX = 16;      // and never further than this: a page can stop dead, and past half an email row (20 px) the mark would stand by another
  var FRESH = 70;         // no copy that shows movement for this long: the page has stopped
  var SEEN_BY = 120;      // the copies show where a curve ended at most this long after it did
  var FRAME = 16;
  var FIX_MS = 25;        // a correction of the curve eases in over about this long
  var EASE_MS = 60;       // the last pixels onto a page at rest
  var EASE_PX = 12;       // further off than this at rest, a mark is put right at once: sliding, it would pass other rows
  var LIKE = 3;           // this many copies of a moving page have to agree on what the pointer does to it
  var HEED = 70;          // a page that follows the pointer is seen to within this long
  var SOONER = 16;        // and it stood this much further on than its copies said, at every ratio: 15 to 22 ms in the six drags of runs 51677008167 and 51677020618 (measured there; why is not known)
  var ASTRAY = 100;       // further off to the side than this, Windows gives up the drag and puts the page back

  /** @param {{ jumps?: boolean, lead?: number, browser?: string }} [opts] jumps: the browser scrolls without animation */
  function ScrollModel(opts) {
    opts = opts || {};
    var lead = opts.lead === undefined ? LEAD : opts.lead;
    var firefox = geckos(opts.browser), delay = firefox ? FIREFOX.late : DELAY, jumps = Boolean(opts.jumps);
    var turns = null;   // when the last three notches of this scroll came, for Firefox's curve
    var said = FIREFOX.said, copies = 0;   // the average of what the copies say of it, and how many did
    var legs = [];        // the wheel's curve, in the time the notches turned
    var fix = 0, fixTo = 0;    // what the pixels add to the curve, and where that is going
    var seen = [];        // the last copies: [t, y]
    var goal = 0, drawn = 0, last = 0;
    var heading = 0;      // which way the page went between the last two copies
    var first = null;     // this scroll by wheel: { t, y, px, delay }
    var drag = null;      // a held button: { x, y (of the press), from (the page then), path: [[t, y]], seen: [[t, page]], by (page per pointer; 0: not known), off, end }
    var lag = DELAY;      // how long after the pointer the page follows, as last learned

    // Where the pointer was at t, from the press, in the page's own distance.
    function pulled(t) {
      var p = drag.path, i = p.length - 1; while (i > 0 && p[i][0] > t) i--;
      var a = p[i], b = p[i + 1];
      // Between two of its places, on the way from one to the other.
      return (t < a[0] ? a[1] : b ? a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0]) : a[1]) - drag.y;
    }
    // Is it a scrollbar? One ratio and one delay explain every copy of this drag, and the page goes against the pointer.
    // The delay is the one that fits the copies best together; of five or more, one may be far out (the page hung a moment).
    function match() {
      var best = null, n = drag.seen.length;
      for (var d = DELAY_MIN; d <= DELAY_MAX; d += 4) {
        var up = 0, down = 0, worst = 0, next = 0, sum = 0, i, s;
        for (i = 0; i < n; i++) { s = drag.seen[i]; var u = pulled(s[0] - d); up += u * (s[1] - drag.from); down += u * u; }
        var by = down ? up / down : 0;
        for (i = 0; i < n; i++) {
          s = drag.seen[i]; var e = Math.abs(by * pulled(s[0] - d) - (s[1] - drag.from)); sum += e;
          if (e > worst) { next = worst; worst = e; } else if (e > next) next = e;
        }
        var off = sum / n + Math.abs(d - lag) * 0.1;
        if (!best || off < best.off) best = { off: off, worst: n > 4 ? next : worst, by: by, d: d };
      }
      return best;
    }
    function dragged(t, y, was) {
      if (y === was && !drag.seen.length) return;
      if (y !== was) drag.moved = t;
      // The pointer went well on and the page stands: nothing is drawn ahead of it until it moves again, by the same ratio.
      // (Two or three pixels of the pointer are only a page that missed a frame.)
      if (y === was && drag.by && Math.abs(drag.by * (pulled(t - lag) - pulled(drag.moved - lag))) > Math.max(EASE_PX, 3 * Math.abs(drag.by))) drag.wait = true;
      drag.seen.push([t, y]); if (drag.seen.length > 12) drag.seen.shift();
      if (drag.seen.length < LIKE) return;
      var m = match(), far = 0;
      for (var i = 0; i < drag.seen.length; i++) far = Math.max(far, Math.abs(drag.seen[i][1] - drag.from));
      // The pointer is known to a whole pixel, and a copy shows a frame of the page: the ratio's own size, and a share of the way.
      if (m.by <= -1 && m.worst <= Math.max(Math.abs(m.by) * 1.5, far * 0.1)) {
        if (!drag.by) { fix = drawn - drag.from - m.by * pulled(t + lead + SOONER - m.d); }
        if (y !== was) drag.wait = false;
        drag.by = m.by; lag = m.d; drag.miss = 0; fixTo = 0;
      } else if (drag.by ? ++drag.miss > 1 : drag.seen.length === 12) {
        // Never a scrollbar: not asked again. One that no longer fits (the page hung) is learned anew, a few times.
        drag.off = !drag.by || ++drag.lost > 3; drag.by = drag.miss = 0; drag.seen = []; fix = fixTo = 0;
      }
    }

    function curve(t) {
      for (var i = legs.length - 1; i >= 0; i--) if (t >= legs[i].t || !i) return along(legs[i], t);
      return goal;
    }
    function rolling(t) { var l = legs[legs.length - 1]; return Boolean(l) && t < l.t + l.ms; }
    function drop() { legs = []; fix = fixTo = 0; first = null; }
    // Has the page been seen to finish the wheel's last curve? (Two copies alike, made after its end.)
    function finished() {
      var l = legs[legs.length - 1], n = seen.length;
      return n > 1 && !heading && seen[n - 1][0] - delay > l.t + l.ms;
    }
    // The speed in the last copies, px a millisecond; slowing down is carried on, speeding up is not.
    function speed(t) {
      var n = seen.length, b = seen[n - 1];
      if (n < 2 || t - b[0] > FRESH) return 0;
      var i = n - 2; while (i > 0 && b[0] - seen[i][0] < 24) i--;
      var a = seen[i], v = (b[1] - a[1]) / Math.max(8, b[0] - a[0]);
      if (b[0] - a[0] > 150) return 0;
      if (i > 0) { var c = seen[i - 1], u = (a[1] - c[1]) / Math.max(8, a[0] - c[0]); if (u * v > 0 && Math.abs(u) > Math.abs(v)) { v += v - u; if (v * u < 0) v = 0; } }
      return v;
    }

    // The page stands and the button is still held: what comes next is counted from here, by the same ratio.
    function stand() { var p = drag.path[drag.path.length - 1]; drag.from = goal; drag.y = p[1]; drag.path = [p]; drag.seen = []; fix = fixTo = 0; }

    // The browser's way from now to there: { ms, x1, y1, x2 }. v: the speed it has, px a millisecond.
    function path(t, px, v, on) {
      if (!firefox) {
        var ms = duration(px), y1 = 0;
        if (v * px > 0) { ms = Math.min(ms, Math.abs(px / v) * 2.5); y1 = X1 * v * ms / px; }
        return { ms: ms, x1: X1, y1: y1, x2: X2 };
      }
      var F = FIREFOX, gap = F.most / 2;
      if (!on || !turns) turns = [t - gap, t - 2 * gap, t - 3 * gap];
      var long = Math.min(F.most, Math.max(F.least, Math.floor((t - turns[2]) / 3) * 2)), slope = v * long / px, norm = Math.sqrt(1 + slope * slope);
      turns = [t, turns[0], turns[1]];
      return { ms: long, x1: F.start / norm, y1: F.start * slope / norm, x2: F.end };
    }

    var me = {
      /** Which browser is followed: its own curve, and what was learned of the last one is not its. */
      browser: function (name) {
        if (firefox === geckos(name)) return;
        firefox = !firefox; delay = firefox ? FIREFOX.late : DELAY; said = FIREFOX.said; copies = 0; jumps = Boolean(opts.jumps);
      },
      /** How long before its time a frame is drawn for: LEAD, when nothing else is said. */
      lead: function (ms) { lead = ms || LEAD; },
      wheel: function (t, px, within) {
        // The copies are behind the page: until they show it standing, it goes on from where the last notch sends it, not
        // from the last copy (a notch back the other way ends in a few frames, and the next came up 65 px short).
        drag = null;
        var now = curve(t), v = 0, l = legs[legs.length - 1], going = l && (rolling(t) || !finished() && t < l.t + l.ms + SEEN_BY);
        if (!going) { drop(); now = goal; first = { t: t, y: goal, px: 0, delay: delay }; } else v = curve(t) - curve(t - 1);
        // The browser stops at the end of the page, so its curve ends there too.
        var aim = (going ? l.to : now) + px, to = within ? within(aim) : aim;
        first.px += px; if (to !== aim) first.cut = true;
        if (to === now) { if (!going) drop(); return; }
        var w = path(t, to - now, v, rolling(t));
        // Firefox at the end of the page: a notch that sends it nowhere new does not hold it up.
        if (firefox && going && to === l.to && t + w.ms > l.t + l.ms) return;
        legs.push({ t: t, from: now, to: to, ms: jumps ? 0 : w.ms, full: w.ms, x1: w.x1, y1: w.y1, x2: w.x2 });
        if (legs.length > 12) legs.shift();
      },
      sample: function (t, y) {
        var was = seen.length ? seen[seen.length - 1][1] : goal;
        if (seen.length && t - seen[seen.length - 1][0] > 200) seen = [];
        heading = Math.sign(y - was);
        seen.push([t, y]); if (seen.length > 8) seen.shift();
        goal = y;
        if (drag && !drag.off) dragged(t, y, was);
        if (!legs.length) return;
        // A whole notch in its first copy: this browser does not animate its scrolling. Part of one: it does.
        if (legs.length === 1 && was !== y && was === first.y) {
          var share = (y - first.y) / (legs[0].to - legs[0].from), whole = share > 0.95;
          if (whole !== jumps && t - first.t < (whole ? 150 : 200)) { jumps = whole; legs[0].ms = whole ? 0 : legs[0].full; }
        }
        // Without animation a copy shows some notch's end place whole: which one says how long this browser takes, and
        // nothing is left to correct.
        if (jumps) for (var i = legs.length - 1; i >= 0; i--) if (Math.abs(legs[i].to - y) < 3) { if (y !== was) delay = said = Math.min(DELAY_MAX, Math.max(DELAY_MIN, t - legs[i].t)); fixTo = 0; return; }
        // How long after the wheel the page shows it: the delay that fits this copy best, near the one known so far.
        // Firefox's first copy of a scroll may be far from what was thought.
        var starts = firefox && was === first.y && y !== was, by = starts ? DELAY_MAX : 12, from = firefox ? said : delay, best = from, off = Infinity;
        for (var d = Math.max(DELAY_MIN, from - by); d <= Math.min(DELAY_MAX, from + by); d += 2) {
          var e = Math.abs(curve(t - d) + fixTo - y) + Math.abs(d - from) * 0.05;
          if (e < off) { off = e; best = d; }
        }
        if (firefox) { said += (best - said) * Math.max(0.15, 1 / (2.5 + copies++)); delay = Math.abs(said - FIREFOX.said) > FIREFOX.apart ? said : FIREFOX.late; }
        else delay += (best - delay) * 0.4;
        // What is left is the page's own difference, less what one frame of the screen explains (a copy shows a frame up to
        // that old): taking that for a distance made the marks overrun the end and come back.
        var u = t - delay, miss = y - curve(u), slack = Math.abs(curve(u + FRAME / 2) - curve(u - FRAME / 2));
        fixTo = Math.sign(miss) * Math.max(0, Math.abs(miss) - slack);
      },
      rest: function (y) {
        // A read made in the middle of a drag, of a place the page has just been at: the page does not rest, and the drag
        // still counts from its press. Counted anew from here, the page would stay one delay behind the pointer for good.
        if (drag && !drag.end && !drag.off && drag.seen.length && seen.length && seen[seen.length - 1][0] - drag.moved < HEED && seen.some(function (s) { return Math.abs(s[1] - y) <= 2; })) return;
        drop(); seen = []; heading = 0; goal = y; if (drag) stand();
      },
      grab: function (t, x, y) {
        if (!drag || drag.end) drag = { x: x, y: y, from: goal, path: [], seen: [], by: 0, miss: 0, lost: 0, off: legs.length > 0 || heading !== 0 };
        if (Math.abs(x - drag.x) > ASTRAY) { drag.off = true; drag.by = 0; }
        if (!drag.path.length || drag.path[drag.path.length - 1][1] !== y) drag.path.push([t, y]);
        if (drag.path.length > 250) drag.path.shift();
      },
      release: function (t) { if (drag) drag.end = t; if (drag && !drag.by) drag = null; },
      /** Put there at once (nothing was in view). */
      jump: function (y) { me.rest(y); drawn = y; },
      /** The wheel turned and the page did not move: back to where it is. */
      veto: function () { if (first) goal = first.y; drop(); seen = []; heading = 0; },
      /** While the wheel's curve runs, when it turned and what the page has done since; null otherwise. cut: not the whole way was seen
       *  (the page's end, or no copy from the last 100 ms of the curve: the reader stood still for 650 ms in one run, and 82 px a
       *  notch were learned where the page goes 100). */
      scroll: function () {
        var l = legs[legs.length - 1], n = seen.length;
        return first && { t: first.t, px: first.px, cut: Boolean(first.cut || l && n && seen[n - 1][0] - delay < l.t + l.ms - 100), moved: goal !== first.y, by: goal - first.y };
      },
      at: function (ts) {
        var step = Math.min(Math.max(ts - last, 0), 50), t = ts + lead, want, way;
        last = ts;
        if (drag && drag.end && ts > drag.end + lag + SEEN_BY) drag = null;
        if (drag && drag.by && !drag.wait) {
          // Nothing moved for a while: the page is where the copies have it, and the drag goes on from there.
          // The last copy shows the page standing and the pointer went on: no copy since means the page did not (its end,
          // or no longer this drag).
          var still = heading ? null : seen[seen.length - 1];
          if (still && ts - HEED > drag.moved && Math.abs(drag.by * (pulled(ts - lag - HEED) - pulled(still[0] - lag))) > Math.max(EASE_PX, 1.5 * Math.abs(drag.by))) { drag.wait = true; return drawn = goal; }
          var over = drag.path[drag.path.length - 1][0] + lag;
          if (!heading && (ts > over + SEEN_BY || seen.length && seen[seen.length - 1][0] > over + FRAME)) { stand(); return drawn = goal; }
          fix += (fixTo - fix) * (1 - Math.exp(-step / FIX_MS));
          return drawn = drag.from + drag.by * pulled(t + SOONER - lag) + fix;
        }
        if (legs.length) {
          var l = legs[legs.length - 1];
          fix += (fixTo - fix) * (1 - Math.exp(-step / FIX_MS));
          want = curve(t - delay) + fix; way = l.to - l.from;
          if ((want - l.to) * way > 0) want = l.to;   // no further than the wheel sent it
          // Unless the page has been seen further on already; a copy from before it turned back says nothing about that.
          if ((goal - want) * way > 0 && heading * way >= 0) want = goal;
          // Over, and the copies have caught up: the last of them says where the page stands.
          if (t - delay > l.t + l.ms + (finished() ? 0 : SEEN_BY)) { if (first.px && goal === first.y) goal = drawn; drop(); way = 0; }
        } else {
          // Where the last copy had the page, at once, and a little further at the speed it has.
          var ago = seen.length ? t - seen[seen.length - 1][0] : Infinity, on = speed(ts) * Math.min(REACH, ago);
          way = ago - lead < FRESH ? heading : 0;
          want = goal + Math.max(-REACH_PX, Math.min(REACH_PX, on));
        }
        if (way) { if ((want - drawn) * way > 0) drawn = want; }
        else { drawn += (goal - drawn) * (1 - Math.exp(-step / EASE_MS)); if (Math.abs(goal - drawn) < 0.4 || Math.abs(goal - drawn) > EASE_PX) drawn = goal; }
        return drawn;
      },
      /** How fast the wheel moves the page in the frame of ts, px a millisecond. Without animation a notch is one jump: over 100 ms. */
      pace: function (ts) { var t = ts + lead - delay, w = jumps ? 100 : FRAME; return legs.length ? Math.abs(curve(t + w / 2) - curve(t - w / 2)) / w : 0; },
      still: function (ts) { return !legs.length && !(drag && drag.by && !drag.wait && drag.seen.length) && drawn === goal && !(seen.length && heading && ts - seen[seen.length - 1][0] < FRESH); },
      goal: function () { return goal; },
      /** For the traces and the tests. */
      state: function () { return { delay: delay, jumps: jumps, fix: fixTo }; }
    };
    return me;
  }
  ScrollModel.duration = duration;
  if (typeof module === 'object' && module.exports) module.exports = ScrollModel; else root.SentinelScroll = ScrollModel;
})(typeof window === 'object' ? window : this);
