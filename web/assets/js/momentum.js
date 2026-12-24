/*
 * Every scam wears a mask. A familiar message lies on the page; one button takes its mask off. The message lifts, swings
 * up and over in an arc, turns, and is set down at the corner: its other side is the scam mask. Where it lay are the
 * signs Sentinel found in it, and the button then leads to the next message. The words are in index.html, and tests/momentum.test.js runs the engine on them.
 *
 * One number, p, is how far off the mask is (0 on, 1 off). It follows its target through two critically damped springs,
 * one after the other: it starts gently, is fastest in the middle and settles, and because its speed carries over, a
 * press in mid-air turns it round with no jump. The swing is a looser spring that leans against the travel and rocks to
 * rest. Nothing runs at rest; under Calm or Off the mask is simply on or off.
 */
(function (root) {
  'use strict';

  var REST = { a: 0, av: 0, p: 0, pv: 0, w: 0, wv: 0 };

  /** Moves the state s on by dt seconds towards target (0 or 1), in steps so small that the frame rate does not matter. */
  function step(s, dt, target) {
    var n = Math.max(1, Math.ceil(dt * 240)), h = dt / n, k = target ? 11 : 14;   // back on is quicker than off
    while (n--) {
      s.av += (k * k * (target - s.a) - 2 * k * s.av) * h; s.a += s.av * h;
      s.pv += (k * k * (s.a - s.p) - 2 * k * s.pv) * h; s.p += s.pv * h;
      s.wv += (121 * (-4.5 * s.pv - s.w) - 7.7 * s.wv) * h; s.w += s.wv * h;      // degrees
    }
    return s;
  }
  function settled(s, target) {
    return Math.abs(target - s.a) + Math.abs(target - s.p) < 0.001 && Math.abs(s.pv) < 0.01 && Math.abs(s.w) < 0.05 && Math.abs(s.wv) < 0.5;
  }

  /** Where the mask is set down beside a card of W by H: its middle, from the card's, and its size against the card's. */
  function place(W, H, wide) {
    return wide ? { x: W / 2 + 76, y: 100 - H / 2, k: 320 / H } : { x: W / 2 - 46, y: 32 - H / 2, k: 170 / H };
  }

  /** The mask at p on its way to end: over a curve that rises first, then crosses, then comes down onto its place. */
  function pose(p, w, end) {
    var up = 2 * p * (1 - p), there = p * p;
    return {
      x: end.x * (0.15 * up + there),
      y: end.y * (1.8 * up + there),
      turn: 180 * p,
      tilt: -1.2 + 9.2 * p + w,
      k: (1 + (end.k - 1) * p) * (1 + 0.1 * Math.sin(Math.PI * Math.min(1, Math.max(0, p))))
    };
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { REST: REST, step: step, settled: settled, place: place, pose: pose }; return; }

  var host = document.querySelector('[data-unmask]');
  if (!host) return;
  var mask = host.querySelector('.mq__mask'), btn = host.querySelector('[data-unmask-toggle]');
  var picks = Array.from(host.querySelectorAll('input[name="mq"]'));
  var wide = root.matchMedia('(min-width: 900px)');
  var s = Object.assign({}, REST), target = 0, raf = 0, last = 0;

  function draw() {
    var W = mask.offsetWidth, H = mask.offsetHeight, q = pose(s.p, s.w, place(W, H, wide.matches));
    mask.style.transform = 'translate(' + q.x.toFixed(2) + 'px,' + q.y.toFixed(2) + 'px) perspective(1400px) rotate(' + q.tilt.toFixed(2) +
      'deg) rotateY(' + q.turn.toFixed(2) + 'deg) scale(' + q.k.toFixed(4) + ')';
    host.classList.toggle('is-bare', target === 1 || s.p > 0.001);   // the signs exist only while something of them can be seen
  }
  function land() { Object.assign(s, REST, { a: target, p: target }); last = 0; draw(); }
  function tick(now) {
    step(s, last ? Math.min(0.05, (now - last) / 1000) : 1 / 60, target);
    last = now;
    if (settled(s, target)) { raf = 0; land(); return; }
    draw();
    raf = requestAnimationFrame(tick);
  }
  function following() { return picks[(picks.findIndex(function (r) { return r.checked; }) + 1) % picks.length]; }
  function turn(to, still) {
    target = to;
    btn.textContent = to ? 'Next: ' + following().parentNode.textContent.trim() : 'Take off its mask';
    mask.setAttribute('aria-hidden', String(Boolean(to)));
    if (still || document.documentElement.dataset.motion !== 'full') { cancelAnimationFrame(raf); raf = 0; land(); } else if (!raf) raf = requestAnimationFrame(tick);
  }
  function show(pick) {
    pick.checked = true;
    host.dataset.unmask = pick.value;
    turn(0, true);                          // another message always arrives with its mask on, at once
    if (document.documentElement.dataset.motion === 'full') mask.animate({ opacity: [0, 1] }, { duration: 320, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  }

  btn.addEventListener('click', function (ev) {
    if (!target) turn(1);
    else if (ev.detail < 2) show(following());   // the second half of a double press never skips the signs
  });
  // The mask itself goes off and back on: people press the link in the message, and that takes its mask off too.
  mask.addEventListener('click', function () { turn(target ? 0 : 1); });
  host.addEventListener('change', function (ev) { show(ev.target); });
  new ResizeObserver(draw).observe(mask);

  root.SentinelUnmask = { state: function () { return { p: s.p, v: s.pv, target: target, moving: Boolean(raf) }; } };
  // A browser that restores a form can bring back another choice than the page was written with.
  host.dataset.unmask = host.querySelector('input:checked').value;
  draw();
})(typeof window !== 'undefined' ? window : globalThis);
