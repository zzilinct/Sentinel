'use strict';
/*
 * Where each live mask stands, how far it may move, and how wide its camera sees: shared by mask3d.src.js and
 * tests/mask-frame.test.js, which turns every model through all of this motion and checks that no part of it ever
 * leaves the camera's view (so no mask is ever cut off at its canvas's edge).
 */

// Camera: this far from the pivot, seeing this many degrees top to bottom; a box narrower than MIN_ASPECT widens it.
const CAMERA = { z: 7.6, fov: 20, minAspect: 0.72 };

// rest: the holder's resting turn (Blender's lay pose, x -24, y 28, z 16 degrees, carried into glTF's axes, as the
// renders were made). frame: offset and size, so the hero's model sits exactly where its still picture (onyx.webp)
// does and takes over without a jump. zoom: the camera sees this much wider and the canvas is drawn this much larger,
// so the mask stays the same size on the page but has room to turn: the hero, tipped and turned, reached past its
// canvas while it watched the pointer, and the virus mask's spores past a plate's while it swayed.
const POSES = {
  lay: { rest: { x: -0.42, y: 0.28, z: -0.49 }, frame: { x: -0.17, y: -0.19, s: 1.15 }, zoom: 1.3 },
  plate: { rest: { x: 0, y: 0, z: 0 }, frame: { x: 0, y: 0, s: 1 }, zoom: 1.08 },
  stand: { rest: { x: 0, y: -0.18, z: 0 }, frame: { x: 0, y: 0, s: 1 }, zoom: 1 },
  // The colours section's falling mask: one canvas over the whole pinned screen; fallPose places it in that.
  fall: { rest: { x: 0, y: 0, z: 0 }, frame: { x: 0, y: 0, s: 1 }, zoom: 1 }
};

// tan of half the vertical view for a canvas of this shape.
function halfView(aspect, zoom) {
  const fov = aspect < CAMERA.minAspect ? CAMERA.fov * (CAMERA.minAspect / aspect) : CAMERA.fov;
  return Math.tan((fov * Math.PI) / 360) * zoom;
}

// The pivot's turn and place at time t (seconds) while watching look.x, look.y (each -1 to 1) with weight look.w
// (0 to 1), turning at look.vx. sway: masks that do not watch turn slowly on their own, like a piece on a display stand.
// Nothing here goes along a straight line: the float is a shallow figure of eight (side to side at half the pace of up and
// down), and a look from one side to the other passes through a small bow (the chin is up at either side and dips as the
// face goes through the middle), the mask leaning into the turn and swinging upright as it arrives.
const LEAN = 0.09;   // the most a turn leans it, in radians
function drift(t, look, sway, reduced) {
  const breathe = reduced ? 0 : Math.sin(t * 1.1) * 0.035 * (1 - look.w);
  const s = sway && !reduced ? { y: Math.sin(t * 0.42) * 0.34, x: Math.sin(t * 0.31) * 0.06 } : { y: 0, x: 0 };
  const lean = Math.max(-LEAN, Math.min(LEAN, (look.vx || 0) * 0.03));
  return {
    x: look.y * 0.45 + breathe * 0.4 + s.x - look.x * look.x * 0.07,
    y: look.x * 0.6 + s.y + (reduced ? 0 : Math.sin(t * 0.55) * 0.05 * (1 - look.w)),
    z: -look.x * 0.05 - lean,
    lift: reduced ? 0 : Math.sin(t * 0.8) * 0.05,
    side: reduced ? 0 : Math.sin(t * 0.4) * 0.03
  };
}

// A mask of particles turns all the way round, once in SPIN_S seconds, but not like a motor: it lingers facing us and
// goes round the back about three times as fast.
const SPIN_S = 24;
const spin = (t) => { const a = (t / SPIN_S) * Math.PI * 2; return a - 0.5 * Math.sin(a); };

// The falling mask (the colours section), p = how far through the section (0 to 1). x and y are shares of the half
// view (-1 to 1, y up); rx, ry, rz are its turns in radians, applied in the order y, x, z (mask3d.js 'ZXY'), so rz is its
// lean as seen on the screen whichever way it faces; level is the colour it wears (0 yellow, 1 orange, 2 red).
//
// 1.23: it falls as a heavy leaf or a plate does (Andersen, Pesavento and Wang, "Unsteady aerodynamics of fluttering and
// tumbling plates", J. Fluid Mech. 541, 2005), not down a line. It hangs at a stop on one side of the screen, one for
// each reading (p = 1/6, 1/2, 5/6), drops off it, sweeps across below the straight line between the two stops, and swoops
// up a little into the next. Down and across are on different curves: down leads (gravity first), across follows, both
// slow at the stops and quick between them. While it crosses it leans into its direction, tips over (forward at the first
// crossing, back at the second) and turns once about its upright, toward where it is going: right at the first, left at
// the second. The colour changes half way round, its back to us, and each stop faces front.
//
// At the end the swing dies away: red comes part of the way back to the middle, sinks the last of the way and tips back a
// little, so it settles low on the screen, upright and nearly front-on, and whole (the owner called a red mask cut off by
// the bottom edge wrong; tests/mask-frame.test.js keeps every vertex inside the screen). On a computer it settles a little
// further from us (s: its size, 0.96 at the end), so it sinks lower, and it starts with its top clear of the floating nav,
// tipped back a little so it stands no taller than it must. It does not sink for the first and last 2% of the section (the
// screen pinning, red settled). A phone's words take the top of the screen, so there it falls through the rest.
// Still (reduced motion): the same place at every reading, facing front. aspect: the screen's width over its height.
const EDGE = 0.113;
const TAU = 2 * Math.PI;
const smooth = (u) => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };
// 1.22.8: clear room at both ends (63-flip.js ROOM): on a computer its top starts about 28 px under the nav and red ends
// about 28 px above the bottom edge (1.22.7: 4 and 10 px, it read as touching both); a phone's red about 30 px.
const FALL_Y = { wide: [0.275, -0.511], narrow: [0.05, -0.62] };   // y at p = 0 and p = 1
const STOPS = [1 / 6, 1 / 2, 5 / 6];
const HANG = [0.07, 0.45, 0.83];   // how much of the fall is behind it at each stop
const SWOOP = 0.075;               // how far under the next stop it dips before it swoops up to it, as a share of the fall
// How far down it is on leaving a stop, d after it in p (the next is 1/3 on): it starts to sink just before the stop, so it
// rounds it rather than turning on a point, and is down well before it is across. Then the dip and the swoop up out of it.
const drop = (d) => smooth((d + 0.012) / 0.21);
const swoop = (d) => (d <= 0.08 || d >= 0.3 ? 0 : Math.sin((Math.PI * (d - 0.08)) / 0.22) ** 2);
function fallPose(p, still, aspect) {
  p = Math.min(1, Math.max(0, p));
  const a = smooth((p - (1 / 3 - EDGE)) / (2 * EDGE));
  const b = smooth((p - (2 / 3 - EDGE)) / (2 * EDGE));
  const level = (a > 0.5 ? 1 : 0) + (b > 0.5 ? 1 : 0);
  const wide = aspect >= 1;
  const reach = Math.min(0.45, Math.max(0.26, 0.3 * aspect));
  if (still) return { x: -reach, y: 0, rx: 0, ry: 0, rz: 0, s: 1, level };
  const [y0, y1] = wide ? FALL_Y.wide : FALL_Y.narrow;
  const lead = smooth((p - 0.02) * 6.8);     // off its first place, to the first stop
  const u1 = Math.min(1, Math.max(0, 3 * p - 0.5));   // the two crossings
  const u2 = Math.min(1, Math.max(0, 3 * p - 1.5));
  const end = smooth((p - 5 / 6) / (0.98 - 5 / 6));   // red's settling
  const across = (u) => (1 - Math.cos(Math.PI * u)) / 2;
  const down = HANG[0] * lead + (HANG[1] - HANG[0]) * drop(p - STOPS[0]) + (HANG[2] - HANG[1]) * drop(p - STOPS[1])
    + (1 - HANG[2]) * smooth((p - 0.8) / 0.14) + SWOOP * (swoop(p - STOPS[0]) + swoop(p - STOPS[1]));
  return {
    x: reach * (-0.4 - 0.6 * lead + 2 * across(u1) - 2 * across(u2) + (wide ? 0.35 : 0.7) * end),
    y: y0 + (y1 - y0) * down,
    rx: 1.05 * Math.sin(Math.PI * a) - 1.05 * Math.sin(Math.PI * b) + 0.15 * Math.sin(TAU * 2 * p) * (1 - end) - 0.45 * end - 0.4 * (1 - smooth(p / 0.05)),
    // Still at each stop and at each change (sin 6 pi p is 0 there).
    ry: TAU * (a - b) + 0.2 * Math.sin(TAU * 3 * p) * (1 - end),
    // The lean: into the crossing's direction (clockwise to the right), most where it is quickest.
    rz: -0.55 * Math.sin(Math.PI * u1) ** 2 + 0.55 * Math.sin(Math.PI * u2) ** 2 + 0.1 * (1 - lead),
    s: wide ? 1 - 0.04 * end : 1,
    level
  };
}

/*
 * One step of a spring: s = { x, v } toward `to`, with stiffness k and drag c, in steps small enough for any frame.
 * The falling mask follows the scroll on GLIDE: critically damped, so a wheel's step is taken up from rest and never
 * overshot (a plain chase, 1.22, started each step at its fastest, and every notch of the wheel showed). It is as long as a
 * one second GSAP scrub. SWING is the weight in it: thrown by its own speed across the screen, a little under damped, so it
 * rocks once and settles after it has arrived.
 */
const GLIDE = { k: 42, c: 13 };
const SWING = { k: 60, c: 7, most: 0.14, by: 0.09 };
function spring(s, to, { k, c }, dt) {
  for (let left = dt; left > 1e-6; left -= 1 / 120) {
    const h = Math.min(left, 1 / 120);
    s.v += ((to - s.x) * k - s.v * c) * h;
    s.x += s.v * h;
  }
  return s.x;
}

// The falling mask's larger side in world units, given half the view's height and width there: about half the screen's
// height on a computer (like the reel's can, it leaves room to fall: larger, it could only travel half the screen); on
// a phone under a third of it (its words take the top) or seven tenths of its width. 1.22.8 took the computer's from 0.48
// to 0.47 of the screen's height, to give back some of the fall the room at both ends cost.
const fallDiameter = (half, wide) => (wide ? 0.47 * half.y : Math.min(0.3 * half.y, 0.7 * half.x)) * 2;

module.exports = { CAMERA, POSES, halfView, drift, spin, spring, GLIDE, SWING, fallPose, fallDiameter };
