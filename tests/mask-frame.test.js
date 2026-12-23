'use strict';
// The live masks (scripts/mask3d/mask3d.src.js) are never cut off by their canvas: every model, in every place the
// site shows one, is turned through all the motion it can make (watching the pointer, breathing, swaying) with the
// camera of scripts/mask3d/pose.js, and every vertex must stay inside the view. Also the studio panoramas they reflect.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { CAMERA, POSES, halfView, drift, spin, spring, GLIDE } = require('../scripts/mask3d/pose.js');

const MODELS = path.join(__dirname, '..', 'web', 'assets', 'models');

// The model's vertices as the browser places them (KHR_mesh_quantization int16, then the node's scale and offset).
function vertices(name) {
  const buf = fs.readFileSync(path.join(MODELS, `${name}.glb`));
  const len = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + len));
  const bin = buf.subarray(20 + len + 8);
  const node = json.nodes.find((n) => n.mesh === 0);
  const acc = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
  assert.equal(acc.componentType, 5122, 'positions quantized to int16');
  const view = json.bufferViews[acc.bufferView];
  const stride = view.byteStride || 6;
  const out = [];
  for (let i = 0; i < acc.count; i += 2) {
    const o = (view.byteOffset || 0) + (acc.byteOffset || 0) + i * stride;
    out.push([0, 1, 2].map((k) => Math.max(-1, bin.readInt16LE(o + 2 * k) / 32767) * node.scale[k] + node.translation[k]));
  }
  return out;
}

const rot = (axis, a) => {
  const c = Math.cos(a), s = Math.sin(a);
  if (axis === 'x') return [[1, 0, 0], [0, c, -s], [0, s, c]];
  if (axis === 'y') return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
};
const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const apply = (M, v) => M.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

// The farthest any vertex gets from the middle of the view, as a share of the way to its edge (1 = on the edge).
function reach(verts, { pose, aspect, watches, sways }) {
  const { rest, frame, zoom } = POSES[pose];
  const half = halfView(aspect, zoom);
  const looks = [];
  for (const w of watches ? [0, 0.5, 1] : [0]) for (const x of [-w, 0, w]) for (const y of [-w, 0, w]) for (const vx of w ? [-9, 9] : [0]) looks.push({ x, y, w, vx });
  let worst = 0;
  for (const look of looks) {
    const face = look.w * 0.5;
    // three.js Euler orders: holder YZX, pivot XYZ.
    const H = mul(mul(rot('y', rest.y * (1 - face)), rot('z', rest.z * (1 - face))), rot('x', rest.x * (1 - face)));
    for (let t = 0; t < 41; t += sways ? 0.5 : 2.5) {
      const d = drift(t, look, sways, false);
      const M = mul(mul(mul(rot('x', d.x), rot('y', d.y)), rot('z', d.z)), H);
      for (const v of verts) {
        const p = apply(M, v.map((c) => c * frame.s));
        const depth = CAMERA.z - p[2];
        worst = Math.max(worst, Math.abs((p[0] + frame.x + d.side) / depth / half / aspect), Math.abs((p[1] + frame.y + d.lift) / depth / half));
      }
    }
  }
  return worst;
}

// Each place a live mask is shown (web/*.html data-mask3d), with its canvas's shape (the picture's, or the plate's).
const PLACES = [
  ['hero and lock art (onyx, lying)', 'scam', { pose: 'lay', aspect: 788 / 896, watches: true }],
  ['page heads (onyx, standing)', 'scam', { pose: 'stand', aspect: 788 / 896, watches: true }],
  ['manifesto (watching)', 'scam', { pose: 'stand', aspect: 0.7, watches: true }],
  ['call to action and pricing (swaying)', 'scam', { pose: 'stand', aspect: 0.7, sways: true }],
  ['plate: scam', 'scam', { pose: 'plate', aspect: 1, sways: true }],
  ['plate: virus', 'virus', { pose: 'plate', aspect: 1, sways: true }],
  ['plate: malware', 'malware', { pose: 'plate', aspect: 1, sways: true }]
];
const cache = {};
for (const [place, model, how] of PLACES) {
  test(`${place}: the ${model} mask stays inside its canvas however it turns`, () => {
    const r = reach(cache[model] || (cache[model] = vertices(model)), how);
    assert.ok(r < 0.98, `reaches ${(r * 100).toFixed(1)}% of the way to the canvas edge`);
  });
}

test('plates: the turn is slow facing us, quicker round the back, and never goes backwards', () => {
  const pace = (t) => spin(t + 0.05) - spin(t - 0.05);
  assert.ok(Math.abs(spin(24) - 2 * Math.PI) < 1e-9, 'one turn in 24 s');
  assert.ok(pace(0) > 0 && pace(12) > 2.5 * pace(0), `${pace(0)} facing us, ${pace(12)} round the back`);
});

// The studios (scripts/blender/masks.py --env): Radiance HDR panoramas, 2:1, small enough to fetch with the page.
for (const name of ['scam', 'onyx']) {
  test(`studio-${name}.hdr: a small 2:1 Radiance panorama`, () => {
    const buf = fs.readFileSync(path.join(MODELS, `studio-${name}.hdr`));
    const head = buf.toString('latin1', 0, 200);
    assert.match(head, /^#\?RADIANCE/);
    assert.match(head, /FORMAT=32-bit_rle_rgbe/);
    const [, h, w] = head.match(/-Y (\d+) \+X (\d+)/).map(Number);
    assert.equal(w, h * 2);
    assert.ok(buf.length <= 32 * 1024, `${buf.length} bytes`);
  });
}

// The colours section's falling mask (pose.js fallPose, mask3d.js data-fall): it falls the length of the section, turns
// on three axes, changes colour with its back to us, and stays inside the screen the whole way, on a computer and a phone.
const { fallPose, fallDiameter } = require('../scripts/mask3d/pose.js');
const STEPS = Array.from({ length: 101 }, (_, i) => i / 100);

test('fall: it falls with the scroll and turns on all three axes', () => {
  const poses = STEPS.map((p) => fallPose(p, false, 1.5));
  // It holds still for the first and last 2% (pose.js). Between, it falls, but for the small swoop up into a stop (1.23): at
  // most 0.03 of the screen's height each (0.06 of the half view), and nothing it has not first fallen.
  for (let i = 1; i < poses.length; i++) if (STEPS[i] <= 0.02 || STEPS[i] > 0.98) assert.ok(Math.abs(poses[i].y - poses[i - 1].y) < 1e-9, `still at ${STEPS[i]}`);
  let low = Infinity;
  for (const [i, q] of poses.entries()) { low = Math.min(low, q.y); assert.ok(q.y - low < 0.06, `it rises ${(q.y - low).toFixed(3)} at ${STEPS[i]}`); }
  assert.ok(poses[17].y > poses[50].y + 0.2 && poses[50].y > poses[83].y + 0.2, 'each stop is well below the one before');
  for (const axis of ['rx', 'ry', 'rz']) assert.ok(Math.max(...poses.map((q) => Math.abs(q[axis]))) > 0.5, `turns about ${axis}`);
  // Two full turns: toward the right as it goes right, and back toward the left as it goes left.
  const turn = (a, b) => fallPose(b, false, 1.5).ry - fallPose(a, false, 1.5).ry;
  assert.ok(turn(1 / 6, 0.5) > 2 * Math.PI - 0.01 && turn(0.5, 5 / 6) < -2 * Math.PI + 0.01, 'a full turn each way');
});

// The owner (1.23): "they work in a perfect line ... it should be more of a curved line", "move faster in the middle, slower
// at the edges".
for (const [name, aspect] of [['computer', 1366 / 900], ['phone', 360 / 740]]) {
  test(`fall: on a ${name} its way from stop to stop is a curve under the straight line, fast in the middle and slow at both ends`, () => {
    const at = (p) => { const q = fallPose(p, false, aspect); return [q.x * aspect, q.y]; };   // in half screen heights
    for (const [from, to] of [[1 / 6, 1 / 2], [1 / 2, 5 / 6]]) {
      const pts = Array.from({ length: 41 }, (_, i) => at(from + ((to - from) * i) / 40));
      const [a, b] = [pts[0], pts[40]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // How far below (or on the inside of) the straight line between the stops each point is, as a share of its length.
      const side = Math.sign(b[0] - a[0]);
      const off = pts.map((v) => (-side * ((b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0]))) / len / len);
      assert.ok(Math.max(...off) > 0.07 && Math.min(...off) > -0.035, `it bows ${(Math.max(...off) * 100).toFixed(1)}% of the way below the line, and ${(Math.min(...off) * 100).toFixed(1)}% at the least`);
      const step = pts.slice(1).map((v, i) => Math.hypot(v[0] - pts[i][0], v[1] - pts[i][1]));
      const mean = (s) => s.reduce((t, v) => t + v, 0) / s.length;
      const middle = Math.max(...step.slice(8, 29).map((_, i) => mean(step.slice(8 + i, 12 + i))));   // the quickest tenth of the middle part
      assert.ok(middle > 2.5 * mean(step.slice(0, 4)) && middle > 2.5 * mean(step.slice(-4)), `middle ${middle.toFixed(4)}, ends ${mean(step.slice(0, 4)).toFixed(4)} and ${mean(step.slice(-4)).toFixed(4)}`);
      // It leans the way it is going (clockwise to the right).
      assert.ok(fallPose((from + to) / 2, false, aspect).rz * side < -0.4, 'it leans into its direction');
    }
  });
}

test('fall: a step of the wheel is taken up from rest, quickest part way, and never overshot', () => {
  const s = { x: 0, v: 0 };
  const at = [0];
  for (let i = 0; i < 90; i++) at.push(spring(s, 0.1, GLIDE, 1 / 60));
  const pace = at.slice(1).map((v, i) => v - at[i]);
  const top = pace.indexOf(Math.max(...pace));
  assert.ok(top >= 4 && pace[0] < pace[top] / 3, `quickest at frame ${top}, the first ${(pace[0] / pace[top]).toFixed(2)} of that`);
  assert.ok(Math.max(...at) < 0.1005 && at[60] > 0.098, `at ${at[60].toFixed(4)} of 0.1 after a second, most ${Math.max(...at).toFixed(4)}`);
});

test('fall: the colour changes when it is turned away, and each reading faces front', () => {
  for (const [p, level] of [[1 / 6, 0], [0.5, 1], [5 / 6, 2]]) {
    const q = fallPose(p, false, 1.5);
    assert.equal(q.level, level);
    assert.ok(Math.abs(Math.cos(q.ry / 2)) > 0.99, `reading ${level} faces front`);
  }
  for (let i = 1; i < STEPS.length; i++) {
    const a = fallPose(STEPS[i - 1], false, 1.5);
    const b = fallPose(STEPS[i], false, 1.5);
    if (a.level !== b.level) assert.ok(Math.abs((b.ry % (2 * Math.PI)) - Math.PI) < 0.4, `changes colour at ry ${b.ry}`);
  }
});

test('fall: reduced motion keeps it still and facing front at every reading', () => {
  const a = fallPose(0.1, true, 1.5);
  const b = fallPose(0.9, true, 1.5);
  assert.deepEqual({ ...a, level: 0 }, { ...b, level: 0 });
  assert.equal(a.ry, 0);
});

test('fall: red ends upright and nearly front-on (1.22.5 lay 54 to 66 degrees back, 1.22.7 at first rolled onto its side)', () => {
  for (const aspect of [1366 / 900, 360 / 740]) for (const p of [0.96, 0.98, 1]) {
    const q = fallPose(p, false, aspect);
    // The face's normal after the pivot's turn is (.., .., cos rx cos ry): its angle from the camera's axis.
    const face = (Math.acos(Math.cos(q.rx) * Math.cos(q.ry)) * 180) / Math.PI;
    assert.ok(face < 30, `at ${aspect.toFixed(2)} its face is ${face.toFixed(0)} degrees from front-on at p ${p}`);
    // Its up axis on the screen: rz is applied last (mask3d.js 'ZXY'), so it is the roll as seen. At most 20 degrees.
    const roll = (q.rz * 180) / Math.PI;
    assert.ok(Math.abs(roll) <= 20, `at ${aspect.toFixed(2)}, p ${p} it is rolled ${roll.toFixed(0)} degrees from upright`);
  }
});

for (const [name, aspect] of [['computer', 1366 / 900], ['phone', 360 / 740]]) {
  test(`fall: on a ${name} the mask never leaves by any edge, and red settles whole on the screen at the end`, () => {
    const verts = vertices('scam');
    const lo = [0, 1, 2].map((k) => Math.min(...verts.map((v) => v[k])));
    const hi = [0, 1, 2].map((k) => Math.max(...verts.map((v) => v[k])));
    const mid = lo.map((l, k) => (l + hi[k]) / 2);
    const half = halfView(aspect, 1);
    const hy = half * CAMERA.z;
    const hx = hy * aspect;
    const k = fallDiameter({ x: hx, y: hy }, aspect >= 1) / Math.max(hi[0] - lo[0], hi[1] - lo[1]);   // as mask3d.js sizes it
    let worst = 0;
    let lowest = 0;
    let highest = -1;
    for (const p of STEPS) {
      const q = fallPose(p, false, aspect);
      const M = mul(mul(rot('z', q.rz), rot('x', q.rx)), rot('y', q.ry));   // three.js 'ZXY'
      for (const v of verts) {
        const r = apply(M, v.map((c, i) => (c - mid[i]) * k * q.s));
        const depth = CAMERA.z - r[2];
        const sy = (r[1] + q.y * hy) / depth / half;
        worst = Math.max(worst, Math.abs((r[0] + q.x * hx) / depth / half / aspect), Math.abs(sy));
        if (p === 1) lowest = Math.min(lowest, sy);
        highest = Math.max(highest, sy);
      }
    }
    assert.ok(worst < 0.98, `reaches ${(worst * 100).toFixed(1)}% of the way to the screen's edge`);
    // Never under the floating nav (lux.css: 14 px down, 64 px tall): 1.22.6's yellow started with its top 39 px under it.
    // 1.22.8: and clear of it, at least 24 px under it (1.22.7 started 4 px under it and read as touching it).
    if (aspect >= 1) assert.ok((1 - highest) / 2 * 900 >= 78 + 24, `its top reaches ${((1 - highest) / 2 * 900).toFixed(0)} px down a 900 px screen, wanted 24 px under the 78 px nav`);
    // Red settles with room under it, at least 24 px above the bottom edge (1.22.7 left 10 px).
    const H = aspect >= 1 ? 900 : 740;
    assert.ok((1 + lowest) / 2 * H >= 24, `at the end it is ${((1 + lowest) / 2 * H).toFixed(0)} px above the bottom edge, wanted 24 or more`);
    assert.equal(fallPose(1, false, aspect).level, 2, 'red at the end');
    // Settled low: the end of a fall, not a mask parked in the middle of the screen.
    assert.ok(lowest < -0.8, `at the end its lowest point is ${lowest.toFixed(2)} of the way down, wanted past 0.8`);
  });
}

test('fall: the swing to either side grows with the screen width, and the mask is the hero of a computer screen', () => {
  const swing = (aspect) => Math.abs(fallPose(1 / 6, false, aspect).x);
  assert.ok(swing(0.49) < swing(1) && swing(1) < swing(1.52), `${swing(0.49)} ${swing(1)} ${swing(1.52)}`);
  const half = halfView(1366 / 900, 1) * CAMERA.z;
  // About half the screen's height: large, with room left to fall (verify-web flip measures the travel it buys).
  assert.ok(fallDiameter({ x: half * 1.5, y: half }, true) / (2 * half) >= 0.47, 'about half the screen height on a computer');
});
