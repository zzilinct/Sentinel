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

// The pivot's turn and lift at time t (seconds) while watching look.x, look.y (each -1 to 1) with weight look.w
// (0 to 1). sway: masks that do not watch turn slowly on their own, like a piece on a display stand.
function drift(t, look, sway, reduced) {
  const breathe = reduced ? 0 : Math.sin(t * 1.1) * 0.035 * (1 - look.w);
  const s = sway && !reduced ? { y: Math.sin(t * 0.42) * 0.34, x: Math.sin(t * 0.31) * 0.06 } : { y: 0, x: 0 };
  return {
    x: look.y * 0.45 + breathe * 0.4 + s.x,
    y: look.x * 0.6 + s.y + (reduced ? 0 : Math.sin(t * 0.55) * 0.05 * (1 - look.w)),
    z: -look.x * 0.05,
    lift: reduced ? 0 : Math.sin(t * 0.9) * 0.05
  };
}

// The falling mask (the colours section), p = how far through the section (0 to 1). x and y are shares of the half
// view (-1 to 1, y up); rx, ry, rz are its turns in radians; level is the colour it wears (0 yellow, 1 orange, 2 red).
// Like the can in the reel it travels down the whole screen with the scroll, from near the top to near the bottom
// edge, and tumbles all the way: at each change (p = 1/3 and 2/3) it turns once about its upright while tipping
// over (forward at the first, back at the second) and rolling, between the changes it keeps rocking on every axis, and
// at the end its rocking dies away and it tips back only a little, so red settles low on the screen upright and
// nearly front-on (its face no more than about 30 degrees from us: lying far back it was foreshortened; 1.22.7 at
// first rolled it onto its side, which no longer read as a face), whole (the owner called a red mask cut off by the
// bottom edge wrong; tests/mask-frame.test.js keeps every vertex inside the screen). On a computer it settles a little
// further from us (s: its size, 0.96 at the end), so it sinks lower. The colour changes half
// way round (its back to us); each reading's middle (p = 1/6, 1/2, 5/6) faces front. On a computer it starts with its
// top clear of the floating nav, not behind it (1.22.6 hid its top 39 px under the nav), tipped back a little so it
// stands no taller than it must (it straightens soon after), which keeps its middle high and its fall long. It does
// not sink for the first and last 2% of the section (the screen pinning, red settled), so the whole fall happens while
// the section scrolls; it keeps turning and swinging there. On a computer it swings to the side its reading is not on; a phone's words take the top of the
// screen, so there it falls through the rest. Still (reduced motion): the same place at every reading, facing front.
// aspect: the screen's width over its height.
const EDGE = 0.1;
const smooth = (u) => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };
// 1.22.8: clear room at both ends (63-flip.js ROOM): on a computer its top starts about 28 px under the nav and red ends
// about 28 px above the bottom edge (1.22.7: 4 and 10 px, it read as touching both); a phone's red about 30 px.
const FALL_Y = { wide: [0.275, -0.511], narrow: [0.05, -0.62] };   // y at p = 0 and p = 1
function fallPose(p, still, aspect) {
  p = Math.min(1, Math.max(0, p));
  const u = Math.min(1, Math.max(0, (p - 0.02) / 0.96));   // the fall itself: held for the first and last 2%
  const a = smooth((p - (1 / 3 - EDGE)) / (2 * EDGE));
  const b = smooth((p - (2 / 3 - EDGE)) / (2 * EDGE));
  const end = smooth((u - 0.78) / 0.22);   // red's settling, tip and recede: done by p 0.98 like its sinking
  const level = (a > 0.5 ? 1 : 0) + (b > 0.5 ? 1 : 0);
  const wide = aspect >= 1;
  const reach = Math.min(0.45, Math.max(0.1, 0.3 * aspect));
  if (still) return { x: -reach, y: 0, rx: 0, ry: 0, rz: 0, s: 1, level };
  const [y0, y1] = wide ? FALL_Y.wide : FALL_Y.narrow;
  const TAU = 2 * Math.PI;
  return {
    x: -reach * Math.cos(Math.PI * (3 * p - 0.5)),
    // Steadily down, a little quicker as it settles at the end.
    y: y0 + (y1 - y0) * (0.7 * u + 0.3 * end),
    rx: (1.05 * Math.sin(Math.PI * a) - 1.05 * Math.sin(Math.PI * b) + 0.22 * Math.sin(TAU * 2 * p)) * (1 - end) - 0.45 * end - 0.4 * (1 - smooth(p / 0.05)),
    // The rocking about its upright is still at each reading's middle and at each change (sin 6 pi p is 0 there).
    ry: TAU * (a + b) + 0.32 * Math.sin(TAU * 3 * p) * (1 - end),
    // The rocking dies away as red settles, so it ends upright and facing us (rz 0 as seen; 63-flip.js END.roll).
    rz: (0.7 * (Math.sin(TAU * a) - Math.sin(TAU * b)) + 0.24 * Math.sin(TAU * 1.5 * p + 0.3)) * (1 - end),
    s: wide ? 1 - 0.04 * end : 1,
    level
  };
}

// The falling mask's larger side in world units, given half the view's height and width there: about half the screen's
// height on a computer (like the reel's can, it leaves room to fall: larger, it could only travel half the screen); on
// a phone under a third of it (its words take the top) or seven tenths of its width. 1.22.8 took the computer's from 0.48
// to 0.47 of the screen's height, to give back some of the fall the room at both ends cost.
const fallDiameter = (half, wide) => (wide ? 0.47 * half.y : Math.min(0.3 * half.y, 0.7 * half.x)) * 2;

module.exports = { CAMERA, POSES, halfView, drift, fallPose, fallDiameter };
