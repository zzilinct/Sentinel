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
// It falls the length of the section, swings from the side one reading is not on to the other, and at each change
// (p = 1/3 and 2/3) turns once about its upright while tipping forward and rolling, so no two axes agree; the colour
// changes half way round (its back to us). Still (reduced motion): the same place at every reading, facing front.
// aspect: the screen's width over its height; the mask swings as far to either side as the screen is wide (a phone's
// keeps it near the middle, between its words).
const EDGE = 0.1;
const smooth = (u) => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };
function fallPose(p, still, aspect) {
  p = Math.min(1, Math.max(0, p));
  const a = smooth((p - (1 / 3 - EDGE)) / (2 * EDGE));
  const b = smooth((p - (2 / 3 - EDGE)) / (2 * EDGE));
  const level = (a > 0.5 ? 1 : 0) + (b > 0.5 ? 1 : 0);
  const wide = aspect >= 1;
  const reach = Math.min(0.45, Math.max(0.1, 0.3 * aspect));
  if (still) return { x: -reach, y: 0, rx: 0, ry: 0, rz: 0, level };
  const f = wide ? 0.37 + 0.26 * p : 0.44 + 0.12 * p;
  return {
    x: -reach * Math.cos(Math.PI * (3 * p - 0.5)),
    y: 1 - 2 * f,
    rx: 0.9 * (Math.sin(Math.PI * a) + Math.sin(Math.PI * b)) - 0.1,
    ry: 2 * Math.PI * (a + b),
    rz: 0.6 * (Math.sin(2 * Math.PI * a) - Math.sin(2 * Math.PI * b)) + 0.1 * Math.sin(9 * p),
    level
  };
}

// The falling mask's larger side in world units, given half the view's height and width there: over half the screen's
// height on a computer; on a phone about a quarter of it (its words take the rest) or seven tenths of its width.
const fallDiameter = (half, wide) => (wide ? 0.56 * half.y : Math.min(0.26 * half.y, 0.7 * half.x)) * 2;

module.exports = { CAMERA, POSES, halfView, drift, fallPose, fallDiameter };
