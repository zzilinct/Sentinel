/*
 * Sentinel's masks in real 3D (built into web/assets/js/mask3d.js by scripts/mask3d/build.js; edit this file).
 *
 * The models are the Blender masks themselves (scripts/blender/masks.py --glb), lit here in real time with a studio
 * environment, so they stay sharp at any size and can turn for real. Each element with data-mask3d gets one:
 *
 *   data-mask3d="onyx|scam|virus|malware"   which mask, in which finish (onyx: the black lacquer one)
 *   data-tint="yellow|orange|red"           a severity colour instead of the mask's own metal
 *   data-pose="lay"                         tipped back and turned, as the hero lies across the name
 *   data-look="620"                         turns to watch the pointer when it comes within about this many pixels
 *   data-eyes                               glowing eyes, brighter while it watches (the hero only)
 *   data-rise="<performance.now()>"         a verdict's mask, from that moment: rises into place if the model is ready
 *                                           soon enough, then holds still (no drift, and no more frames drawn)
 *   data-points                             the mask is made of particles (the plates; see "particles" below)
 *   data-fall                               the colours section's mask: the element is the whole pinned screen, and the
 *                                           page drives the mask with get(el).fall(p), p = 0 to 1 through the section
 *                                           (pose.js fallPose): it falls, turns on several axes, changes colour half way
 *                                           round. It glides to p (pose.js GLIDE), and draws only while it is still catching up. Where it has
 *                                           got to is told to get(el).onfall(p), so the words and pictures move with it.
 *
 * The <img> inside stays until the model is drawn (and stays for good without WebGL or with Calm or Off motion: a
 * still render is the right answer there). window.SentinelMask3D.get(el) returns the mask's controls: tint(name),
 * blend(newTint, ms) for a smooth change of colour, and mix(a, b, t) for the colour reading. A mask with data-points also has
 * scatter(name) (the change of colour in which it falls to pieces and rises again), busy() and points(n).
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, PMREMGenerator, MeshPhysicalMaterial, Color, Group, Mesh,
  MeshBasicMaterial, AdditiveBlending, CanvasTexture, SpriteMaterial, Sprite, SRGBColorSpace, AgXToneMapping, DoubleSide, Box3,
  Points, BufferGeometry, BufferAttribute, DynamicDrawUsage, ShaderMaterial, Matrix4, Matrix3, Vector3, NeutralToneMapping,
  OrthographicCamera, WebGLRenderTarget, BoxGeometry, BackSide, HalfFloatType
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CAMERA, POSES, halfView, drift, spin, spring, GLIDE, SWING, fallPose, fallDiameter } from './pose.js';
import { sample, make, hit, release, step as stepParticles } from './particles.js';
import { again } from './again.js';
import LINING from './lining.json';

const BASE = (document.currentScript && document.currentScript.src) ? new URL('../models/', document.currentScript.src).href : '/assets/models/';
// Calm and Off (boot.js data-motion): a still render, posed, that neither drifts nor turns to the pointer. Asked each
// frame, so a change of Motion takes hold at once (each mask redraws on sentinel:motion, below).
const reduced = () => document.documentElement.dataset.motion !== 'full';
// How often a mask that is only drifting (breathing, swaying, its eyes flickering) is redrawn: slow motion needs few
// frames, and on a phone fewer still (the drift is the same, the phone stays cool).
const IDLE_MS = matchMedia('(pointer: coarse)').matches ? 66 : 33;
// Once nothing has happened for a while (no pointer, no scroll, no turn or colour change, the entrance done), the
// masks rest: they keep drifting, drawn up to fifteen times a second (ten on a phone), and the page's main thread and
// the battery get the rest. Any pointer move or scroll wakes them at once.
const SETTLE_MS = 2500;
const REST_MS = matchMedia('(pointer: coarse)').matches ? 100 : 66;
// A verdict's mask rises for this long, a small lift and a small turn, easing out. A model that took longer than
// RISE_LATE_MS to be ready (the first one on a page builds its shaders) just fades in over its picture.
const RISE_MS = 620;
const RISE_LATE_MS = 900;
const RISE_LIFT = 0.1;
const RISE_TURN = 0.42;

// Finishes, matching the Blender renders (masks.py LOOKS and TINTS). studio: which of Sentinel's studios the finish
// reflects (web/assets/models/studio-*.hdr, masks.py --env): the gold one, or the onyx one, with its key light and
// room turned down so the black lacquer stays black and only the softboxes and gold cards show in it.
const FINISH = {
  onyx: { color: '#0b0a09', metalness: 0, roughness: 0.25, clearcoat: 0.6, clearcoatRoughness: 0.03, studio: 'onyx' },
  scam: { color: '#f2b64b', metalness: 1, roughness: 0.16, clearcoat: 0.4, clearcoatRoughness: 0.03, studio: 'scam' },
  virus: { color: '#ff5a10', metalness: 1, roughness: 0.22, clearcoat: 0.7, clearcoatRoughness: 0.03, studio: 'scam' },
  malware: { color: '#a1040c', metalness: 0.85, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.03, studio: 'scam' },
  yellow: { color: '#ffbf1f', metalness: 1, roughness: 0.18, clearcoat: 0.5, clearcoatRoughness: 0.03, studio: 'scam' },
  orange: { color: '#ff5a0a', metalness: 1, roughness: 0.22, clearcoat: 0.7, clearcoatRoughness: 0.03, studio: 'scam' },
  red: { color: '#a3030b', metalness: 0.85, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.03, studio: 'scam' },
  // The colours section's falling mask: solid polished metal in each status colour, reflecting a white studio (the
  // 'room' below), not the gold one, so the paint keeps its own hue and the metal look comes from deep reflections and
  // white highlights. Under the gold studio orange and red had to be part paint to stay clear of copper, and read as
  // matte plastic. A thin lacquer only: a thick one greys the edges toward pastel.
  'fall-yellow': { color: '#ffbf1f', metalness: 1, roughness: 0.17, clearcoat: 0.25, clearcoatRoughness: 0.04, studio: 'room' },
  'fall-orange': { color: '#ff5a0a', metalness: 1, roughness: 0.19, clearcoat: 0.25, clearcoatRoughness: 0.04, studio: 'room' },
  'fall-red': { color: '#c8081a', metalness: 1, roughness: 0.2, clearcoat: 0.25, clearcoatRoughness: 0.04, studio: 'room' }
};
const FALL_LEVELS = ['fall-yellow', 'fall-orange', 'fall-red'];
const GEOMETRY = { onyx: 'scam', scam: 'scam', virus: 'virus', malware: 'malware' };

/* ------------------------------------------------------------- models */

// The model and the studios are asked for again when a request fails or does not answer (again.js).
const loader = new GLTFLoader();
const models = new Map();
const model = (name) => {
  if (!models.has(name)) models.set(name, again(() => loader.loadAsync(`${BASE}${name}.glb`)).then((g) => g.scene));
  return models.get(name);
};

// Sentinel's studio, as the stills are lit (masks.py --env): the panorama of its softboxes and cards, prefiltered once
// for every roughness. The metal reflects what the stills' metal reflects, not three.js's grey room.
const studios = new Map();
// What each mask's build cost, step by step, in ms (for the site's checks, scripts/verify-web/64-points-ready.js).
const builds = [];
const since = (t) => Math.round((performance.now() - t) * 10) / 10;
/*
 * Prefiltering a studio (three.js's PMREMGenerator) builds shaders of its own. Built at their first use they held the page
 * still for up to 1.9 s on a computer drawing without a graphics card (verify-web points-ready, run 47409054804), so they
 * are built ahead and waited for without holding the page, as the masks' own are (KHR_parallel_shader_compile, see build).
 * One prefilterer per size, as a prefilterer remakes its shaders whenever the size changes, and the studios are two sizes
 * (the panoramas, 128 px wide, prefilter at 32; the room at 256). (three.js is pinned in build.js: the prefilterer's
 * _setSize, _allocateTargets and its materials are its own, unexported, and read here as 0.186.1 has them.)
 */
const prefilterers = new Map();
const FLAT = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
const CUBE = new PerspectiveCamera(90, 1, 0.1, 100);
async function prefilterer(size, scene) {
  if (!prefilterers.has(size)) {
    prefilterers.set(size, (async () => {
      const r = shared.r;
      const p = new PMREMGenerator(r);
      p._setSize(size);
      p._allocateTargets().dispose();
      if (!scene) p.compileEquirectangularShader();
      // (Prefiltering a scene draws a box behind it first: the prefilterer's own, as it would make it.)
      else p._backgroundBox = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: 'PMREM.Background', side: BackSide, depthWrite: false, depthTest: false }));
      const own = new Group();
      for (const m of [p._blurMaterial, p._ggxMaterial, p._equirectMaterial]) if (m) own.add(new Mesh(p._lodMeshes[1].geometry, m));
      // As the prefilterer draws them: into half-float targets of its own (no tone mapping, the working colour space), the
      // scene's with a depth buffer.
      const flat = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
      const deep = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
      const was = r.getRenderTarget();
      const into = (target, fn) => { r.setRenderTarget(target); fn(); r.setRenderTarget(was); };
      const jobs = [];
      into(flat, () => jobs.push(r.compileAsync(own, FLAT)));
      if (scene) into(deep, () => jobs.push(r.compileAsync(p._backgroundBox, CUBE), r.compileAsync(scene, CUBE)));
      await Promise.all(jobs);
      // Then each drawn once, tiny, and waited for: a shader's first draw makes the rest of its pipeline, which a computer
      // without a graphics card does at length (see fence).
      await fence();
      into(flat, () => r.render(own, FLAT));
      // (A scene's prefiltering also blurs and filters into its target with the depth buffer.)
      if (scene) into(deep, () => { r.render(p._backgroundBox, CUBE); r.render(scene, CUBE); r.render(own, FLAT); });
      await fence();
      flat.dispose();
      deep.dispose();
      return p;
    })());
  }
  return prefilterers.get(size);
}
const studio = (name) => {
  // 'room': three.js's white studio room (softbox panels over grey walls), built here, not fetched: the falling mask's.
  if (name === 'room' && !studios.has(name)) {
    const room = new RoomEnvironment();
    studios.set(name, prefilterer(256, room).then(async (p) => {
      const t = performance.now();
      const env = p.fromScene(room, 0.04).texture;
      const ms = since(t);
      await fence();
      builds.push({ studio: name, pmrem: ms, done: since(t) });
      room.dispose();
      return env;
    }));
  }
  if (!studios.has(name)) {
    studios.set(name, again(() => new HDRLoader().loadAsync(`${BASE}studio-${name}.hdr`)).then(async (tex) => {
      const p = await prefilterer(tex.image.width / 4);
      const t = performance.now();
      const env = p.fromEquirectangular(tex).texture;
      const ms = since(t);
      // (Ready once the card has done it: until then the masks hold their frames, see fence.)
      await fence();
      builds.push({ studio: name, pmrem: ms, done: since(t) });
      tex.dispose();
      return env;
    }));
  }
  return studios.get(name);
};

/* -------------------------------------------------------------- a glow */

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,240,170,1)');
  grad.addColorStop(0.25, 'rgba(255,205,70,.65)');
  grad.addColorStop(0.6, 'rgba(255,170,30,.16)');
  grad.addColorStop(1, 'rgba(255,150,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/* -------------------------------------------------------- the dark inside */

/*
 * The masks are open shells, and through the eyes and the mouth one saw the page: on the light theme, paper. Each opening
 * has a dark sheet, buried in the wall around it (scripts/mask3d/lining.js), so the mask is dark inside from every side.
 * In the hero the eyes' own two sheets are lit instead (glow): light that fills the eyes from every side, and only them.
 * fades: a mask of particles, whose sheets go while its grains fall.
 */
const DARK = 0x0a0806;
const sheets = new Map();
function lining(geom, fades, glow) {
  const name = LINING[geom] ? geom : 'scam';
  if (!sheets.has(name)) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(LINING[name].p.map((v) => v / 1000)), 3));
    // The eyes first (every opening above the middle), so that they can be drawn with their own material.
    const { p, i } = LINING[name], eye = [], rest = [];
    for (let k = 0; k < i.length; k += 3) (p[i[k] * 3 + 1] > 0 ? eye : rest).push(i[k], i[k + 1], i[k + 2]);
    g.setIndex(eye.concat(rest));
    g.addGroup(0, eye.length, 0);
    g.addGroup(eye.length, rest.length, 1);
    sheets.set(name, g);
  }
  const dark = new MeshBasicMaterial({ color: DARK, side: DoubleSide, toneMapped: false, depthWrite: false, transparent: fades });
  const mesh = new Mesh(sheets.get(name), glow ? [glow, dark] : dark);
  mesh.renderOrder = 1;
  return mesh;
}

/* ============================================================================ particles */

/*
 * A mask with data-points (the three threat plates) is not drawn as a surface: it is POINTS_MAX tiny points spread
 * over the model's surface (scripts/mask3d/particles.js), lit like the metal, each one a grain of it, with the
 * holographic touches of the reveal (web/assets/js/reveal.js): a glint band that slides with the pointer's tilt, fine
 * scan lines and a lit rim. Nothing is drawn under the grains (1.22.3: the owner did not want the mask showing
 * underneath); on screen the mask turns slowly (pose.js spin). A mouse, a pen or a finger over the mask
 * knocks the grains it passes away, bright, and they fall a little and spring home; on a change of colour (scatter)
 * the whole mask falls to the floor, turns there and rises as the new one. The physics runs on the CPU, but only for
 * the grains that are away from home (the active list), so a settled mask costs no more than the drawing of it, and
 * the points' positions are added in the vertex shader to the home positions, which never change.
 *
 * How many points: POINTS_MAX, turned down while the mask is on screen if a measured frame (the sim and the draw
 * together, to the canvas, as the page sees it) is slower than a modest PC should be (see watch). Any first m of the
 * points are an even m. A grain is the size it was in 1.22.2 at a count of POINTS_SIZED of POINTS_MAX: the third more
 * grains of 1.22.3 cover the mask more closely rather than each being smaller.
 */
const POINTS_MAX = matchMedia('(pointer: coarse)').matches ? 24000 : 48000;
const POINTS_MIN = 6000;
const POINTS_SIZED = 0.75;   // 1.22.2 had 36000 (18000 on a phone) and at least 4000
// A frame of drawing alone, and one with a pointer or a change of colour moving the grains, should take no more than this
// to keep 60 frames a second with room to spare (a frame is 16.7 ms); the median of the last WATCH frames decides.
const FRAME_MS = 4;
const FRAME_LIVE_MS = 9;
const WATCH = 16;
const WARM_UP = 4;   // the first frames build the shaders: not counted

const POINT_VERT = `
  attribute vec3 off;
  attribute float heat;
  attribute float tone;
  attribute float seed;
  uniform float uPx;
  uniform vec3 uOld;
  uniform vec3 uNew;
  varying vec3 vColor;
  varying vec3 vBase;
  varying vec2 vScr;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position + off, 1.0);
    vec3 n = normalize(normalMatrix * normal);
    float facing = dot(n, normalize(-mv.xyz));
    // Home grains on the far side of the mask are hidden; a loose one (bright) shows from any side.
    bool shown = facing > -0.02 || heat > 0.05;
    vec3 base = mix(uOld, uNew, tone);
    float key = max(dot(n, normalize(vec3(-0.45, 0.65, 0.6))), 0.0);
    float rim = pow(1.0 - clamp(facing, 0.0, 1.0), 2.5);
    float glint = pow(max(dot(n, normalize(vec3(0.25, 0.5, 0.85))), 0.0), 22.0);
    float grain = 0.86 + 0.26 * fract(seed * 7.31) + step(0.97, fract(seed * 3.17)) * 0.4;
    vec3 c = base * (0.3 + 0.85 * key + 0.45 * rim) * grain + vec3(glint * 0.3);
    // The reveal's lit rim: the grains seen edge on glow in their own colour.
    c += base * rim * 0.55;
    vColor = mix(c, vec3(1.25, 1.1, 0.85), clamp(heat, 0.0, 1.0) * 0.8);
    vBase = base;
    gl_PointSize = max(1.5, uPx * ${CAMERA.z.toFixed(1)} / -mv.z);
    gl_Position = shown ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
    vScr = gl_Position.xy / gl_Position.w * 0.5 + 0.5;
  }`;
// The holographic touches are the reveal's (web/assets/js/reveal.js): a thin sheen band that slides with the tilt, its
// hue turning a little around the grain's own colour, mixed in rather than added; and a dark scan line in three pixels.
const POINT_FRAG = `
  uniform vec2 uTilt;
  varying vec3 vColor;
  varying vec3 vBase;
  varying vec2 vScr;
  vec3 rot(vec3 c, float a) { vec3 k = vec3(0.57735); return c * cos(a) + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - cos(a)); }
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    if (dot(d, d) > 0.25) discard;
    vec3 c = vColor;
    vec2 st = vec2(vScr.x, 1.0 - vScr.y);
    float ph = dot(st, vec2(0.82, 0.57)) / 0.019 + uTilt.x * 1.9 + uTilt.y * 1.2;
    float b = abs(fract(ph / 6.2832) - 0.5) * 2.0;
    float band = 1.0 - smoothstep(0.0, 0.2, b), soft = 1.0 - smoothstep(0.0, 0.5, b);
    vec3 hot = mix(clamp(rot(vBase, sin(ph * 0.5) * 0.22 + uTilt.x * 0.12), 0.0, 1.0), vec3(1.0), 0.12);
    c = mix(c, hot, clamp(band * 0.5 + soft * 0.12, 0.0, 1.0));
    c *= 1.0 - 0.2 * smoothstep(0.55, 0.75, fract(gl_FragCoord.y / 3.0));
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }`;

// A pointer, for the particles only: a mouse or a pen, or a finger while it presses, with its own speed in pixels a second.
const punch = { x: 0, y: 0, vx: 0, vy: 0, at: 0, on: false };
let punchHeard = false;
function hearPunch() {
  if (punchHeard) return;
  punchHeard = true;
  addEventListener('pointermove', (e) => {
    const t = performance.now();
    const dt = Math.max(8, t - punch.at) / 1000;
    // Smoothed, so one coarse event does not throw the grains.
    if (punch.on && t - punch.at < 200) { punch.vx = punch.vx * 0.6 + ((e.clientX - punch.x) / dt) * 0.4; punch.vy = punch.vy * 0.6 + ((e.clientY - punch.y) / dt) * 0.4; } else { punch.vx = 0; punch.vy = 0; }
    punch.x = e.clientX; punch.y = e.clientY; punch.at = t; punch.on = true;
    stir();
  }, { passive: true });
  const off = () => { punch.on = false; };
  addEventListener('pointerup', off, { passive: true });
  addEventListener('pointercancel', off, { passive: true });
  document.addEventListener('pointerleave', off);
}

// The model's one mesh, as arrays in the model's own space (its node's own turn and size baked in).
function bake(m) {
  m.updateMatrixWorld(true);
  const inv = new Matrix4().copy(m.matrixWorld).invert();
  let found = null;
  m.traverse((o) => {
    if (found || !o.isMesh || !o.geometry.attributes.normal) return;
    const g = o.geometry;
    const pa = g.attributes.position;
    const na = g.attributes.normal;
    const mat = new Matrix4().multiplyMatrices(inv, o.matrixWorld);
    const nm = new Matrix3().getNormalMatrix(mat);
    const pos = new Float32Array(pa.count * 3);
    const nrm = new Float32Array(pa.count * 3);
    const v = new Vector3();
    for (let i = 0; i < pa.count; i++) {
      v.fromBufferAttribute(pa, i).applyMatrix4(mat).toArray(pos, i * 3);
      v.fromBufferAttribute(na, i).applyMatrix3(nm).normalize().toArray(nrm, i * 3);
    }
    found = { mesh: o, pos, nrm, index: g.index.array };
  });
  return found;
}

// The particles of the mask m (its model), coloured as material (the mask's live colour); null if it cannot be made.
function particles(m, material, camera, B, dark) {
  let t = performance.now();
  const baked = bake(m);
  if (!baked) return null;
  B.bake = since(t); t = performance.now();
  const smp = sample(baked.pos, baked.nrm, baked.index, POINTS_MAX);
  B.sample = since(t); t = performance.now();
  const s = make(smp.p, smp.q);
  const geo = new BufferGeometry();
  const seed = new Float32Array(s.n);
  for (let i = 0; i < s.n; i++) seed[i] = Math.random();
  const buf = (a, n, dynamic) => { const b = new BufferAttribute(a, n); if (dynamic) b.setUsage(DynamicDrawUsage); return b; };
  const offA = buf(s.off, 3, true);
  const heatA = buf(s.heat, 1, true);
  const toneA = buf(s.tone, 1, true);
  geo.setAttribute('position', buf(smp.p, 3));
  geo.setAttribute('normal', buf(smp.q, 3));
  geo.setAttribute('seed', buf(seed, 1));
  geo.setAttribute('off', offA);
  geo.setAttribute('heat', heatA);
  geo.setAttribute('tone', toneA);
  const uniforms = { uPx: { value: 2 }, uOld: { value: new Color().copy(material.color) }, uNew: { value: material.color }, uTilt: { value: { x: 0, y: 0 } } };
  const dots = new Points(geo, new ShaderMaterial({ uniforms, vertexShader: POINT_VERT, fragmentShader: POINT_FRAG }));
  dots.frustumCulled = false;
  m.add(dots);
  // (On the grains, so that its shader is built with theirs.)
  dots.add(dark);
  B.make = since(t);
  // Nothing under the grains: the model's own surface is not drawn, and the dark inside is in the openings only.
  baked.mesh.visible = false;
  let sw = false;
  let queued = null;
  let view = { h: 1, tan: 0.2 };
  const watch = [];
  let seen = 0;
  let cost = 0;
  let held = false;
  let back = null;

  const o = new Vector3();
  const d = new Vector3();
  const inv = new Matrix4();
  const pv = new Vector3();
  const api = {
    s,
    dots,
    // How many grains are drawn and moved; a grain grows with the fewer there are, so the mask stays covered.
    count(n) {
      const was = s.m;
      s.m = Math.max(1, Math.min(s.n, Math.round(n)));
      geo.setDrawRange(0, s.m);
      if (s.m < was) for (let i = s.m; i < was; i++) { const k = i * 3; s.off[k] = s.off[k + 1] = s.off[k + 2] = s.vel[k] = s.vel[k + 1] = s.vel[k + 2] = s.heat[i] = 0; }
      api.size();
    },
    // The size of a grain in pixels at the pivot's distance: 1.08 of a grain's share of the model, a little more.
    size() { uniforms.uPx.value = (1.08 * s.H / Math.sqrt(s.m * POINTS_SIZED)) * view.h / (2 * view.tan * CAMERA.z); },
    view(h, tan) { view = { h, tan }; api.size(); },
    busy: () => sw,
    // A count set from outside (the site's checks) is kept: the mask stops choosing its own.
    hold() { held = true; },
    // The change of colour: the grains fall, turn to the colour `change` sets, and rise.
    scatter(name, change) {
      if (sw) { queued = { name, change }; return; }
      sw = true;
      uniforms.uOld.value.copy(material.color);
      change(name);   // the mask's colour is the new one from now on: the grains turn to it from the floor up
      release(s);
      offA.needsUpdate = heatA.needsUpdate = toneA.needsUpdate = true;
    },
    // One step: the pointer's hits, then the grains. Returns whether anything is still moving.
    step(dt, still, el, canvas, now) {
      // The glint's tilt: where the pointer is on the page from the mask's middle, eased as the reveal eases it.
      const tilt = uniforms.uTilt.value;
      let tx = 0; let ty = 0;
      if (!still && punch.at) {
        const r = el.getBoundingClientRect();
        tx = Math.max(-1, Math.min(1, (punch.x - (r.left + r.width / 2)) / (innerWidth / 2)));
        ty = Math.max(-1, Math.min(1, (punch.y - (r.top + r.height / 2)) / (innerHeight / 2)));
      }
      const e = 1 - Math.exp(-dt / 0.18);
      tilt.x += (tx - tilt.x) * e; tilt.y += (ty - tilt.y) * e;
      if (!still && punch.on && now - punch.at < 120) {
        const r = el.getBoundingClientRect();
        const pad = r.width * 0.06;
        if (punch.x > r.left - pad && punch.x < r.right + pad && punch.y > r.top - pad && punch.y < r.bottom + pad) {
          const c = canvas.getBoundingClientRect();
          camera.updateMatrixWorld();
          d.set(((punch.x - c.left) / c.width) * 2 - 1, -(((punch.y - c.top) / c.height) * 2 - 1), 0.5).unproject(camera).sub(camera.position).normalize();
          o.copy(camera.position);
          dots.updateWorldMatrix(true, false);
          inv.copy(dots.matrixWorld).invert();
          o.applyMatrix4(inv);
          d.transformDirection(inv);
          // The pointer's speed in model units a second: pixels, to the camera's world, to the model's own space.
          const k = (2 * view.tan * CAMERA.z) / c.height;
          pv.set(punch.vx * k, -punch.vy * k, 0);
          const len = pv.length();
          pv.transformDirection(inv).multiplyScalar(len / dots.matrixWorld.getMaxScaleOnAxis());
          // A finger is wider than a pointer.
          hit(s, o.toArray(), d.toArray(), pv.toArray(), dt, s.R * (matchMedia('(pointer: coarse)').matches ? 1.5 : 1));
        }
      }
      if (s.na || s.sw) {
        stepParticles(s, dt);
        if (s.dirty) { offA.needsUpdate = true; heatA.needsUpdate = true; if (sw) toneA.needsUpdate = true; }
      }
      if (sw && s.ended) {
        s.ended = false;
        sw = false;
        toneA.needsUpdate = true;
      }
      // The dark inside goes as the grains start to fall, and is back once they are home.
      const shut = sw ? 0 : 1;
      dark.material.opacity += (shut - dark.material.opacity) * (1 - Math.exp(-dt / 0.09));
      if (!sw && queued) { const q = queued; queued = null; api.scatter(q.name, q.change); }
      return Boolean(s.na) || s.sw;
    },
    // Before a draw: the grains wear the mask's colour (a blend moves it), and the glint follows the pointer's tilt.
    sync() {
      if (!sw) uniforms.uOld.value.copy(material.color);
    },
    // After a draw: how long the frame took. A mask that is slower than a modest PC should be gets fewer grains.
    time(ms, live) {
      cost = ms;
      if (held || ++seen <= WARM_UP) return;
      watch.push(ms / (live ? FRAME_LIVE_MS : FRAME_MS));
      if (watch.length < WATCH) return;
      const sorted = watch.splice(0).sort((a, b) => a - b);
      const over = sorted[WATCH >> 1];
      // Fewer grains that did not make the frame any quicker (the time is the renderer's, not the grains'): back to
      // the count before, and the mask stops guessing.
      if (back) {
        const was = back;
        back = null;
        if (over > was.over * 0.85) { api.count(was.m); held = true; return; }
      }
      if (over > 1 && s.m > POINTS_MIN) { back = { m: s.m, over }; api.count(Math.max(POINTS_MIN, (s.m / over) * 0.9)); }
    },
    info: () => {
      let away = 0;
      let far = 0;   // the farthest grain from home, in model heights
      for (let i = 0; i < s.m; i++) {
        const o = Math.abs(s.off[i * 3]) + Math.abs(s.off[i * 3 + 1]) + Math.abs(s.off[i * 3 + 2]);
        if (o > 0.03 * s.H) away++;
        if (o > far) far = o;
      }
      return { n: s.m, far: Math.round((far / s.H) * 1000) / 1000, max: s.n, lastMs: Math.round(cost * 100) / 100, active: s.na, away, hits: s.hits, switching: sw, T: s.T, under: baked.mesh.visible, tilt: [uniforms.uTilt.value.x, uniforms.uTilt.value.y] };
    }
  };
  hearPunch();
  api.count(s.n);
  return api;
}

/* ------------------------------------------------------- one renderer for all */

/*
 * Every mask on the page is drawn by one WebGL renderer, into its own plain canvas: one drawing context, one studio
 * light, each shader built once. A context per mask cost each of them all of that again (seven on the home page),
 * and a phone that ran out of contexts dropped the oldest mid-scroll.
 */
let shared;
function renderer() {
  if (shared !== undefined) return shared;
  try {
    const r = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
    r.setPixelRatio(1);   // sizes below are in device pixels already
    r.toneMapping = AgXToneMapping;
    // As Blender's camera: AgX at exposure 0. The light is all in the studio's panorama, as bright as it is there.
    r.toneMappingExposure = 1;
    // Reading each shader's log after it is built made the browser finish every build there and then, in one long
    // pause (getProgramInfoLog, 0.85 s on a CI runner); the shaders are fixed and known to build.
    r.debug.checkShaderErrors = false;
    r.outputColorSpace = SRGBColorSpace;
    r.setClearColor(0x000000, 0);
    r.autoClear = false;
    shared = { r, w: 0, h: 0, lost: false, parallel: r.extensions.has('KHR_parallel_shader_compile') };
    // A phone short of memory can take the context away: every mask goes back to its still picture.
    r.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      shared.lost = true;
      for (const m of all) m.el.classList.remove('mask3d--ready');
    });
  } catch { shared = null; }
  return shared;
}
/*
 * The graphics card's queue. A computer drawing without a graphics card (or with a slow one) can be far behind the page,
 * and anything that waits for it (a mask's frame copied out to its canvas, a new shader's first use) waits for all the work
 * queued before it: a studio's prefiltering or a mask's first frame (which builds its pipeline) held the page still for up
 * to 2 s in one frame (verify-web points-ready, run 47409054804). Work like that is followed by a fence, and until the card
 * has passed it no mask copies a frame out: the masks hold their last frame for a moment instead of the page holding still.
 * (WebGL 2's fences are asked without waiting; a WebGL 1 context has none and goes on as before.)
 */
const fences = [];
function fence() {
  const gl = shared.r.getContext();
  if (!gl.fenceSync) return Promise.resolve();
  const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  return new Promise((resolve) => { fences.push({ f, resolve }); wake(); });
}
// Whether the card has done everything fenced (and the fences it has passed let go).
function caughtUp() {
  if (!fences.length) return true;
  const gl = shared.r.getContext();
  for (let i = fences.length - 1; i >= 0; i--) {
    const x = fences[i];
    if (gl.getSyncParameter(x.f, gl.SYNC_STATUS) === gl.SIGNALED) { gl.deleteSync(x.f); fences.splice(i, 1); x.resolve(); }
  }
  return !fences.length;
}
// The drawing surface only grows (to the largest mask), so changing between masks never reallocates it.
function fit(w, h) {
  if (w <= shared.w && h <= shared.h) return;
  shared.w = Math.max(shared.w, w);
  shared.h = Math.max(shared.h, h);
  shared.r.setSize(shared.w, shared.h, false);
}

/* -------------------------------------------- one clock, paused while scrolling */

const all = new Set();
let raf = 0;
// While the page scrolls, the idle drifting (breathing, swaying) waits: frames go to the scroll, and nothing is lost
// by a mask holding still for the moment it moves past. Anything that is happening (a turn, a change of colour) goes on.
let scrollingUntil = 0;
let awakeUntil = 0;
let rest = 0;
addEventListener('scroll', () => { scrollingUntil = performance.now() + 160; stir(); }, { passive: true, capture: true });
function wake() {
  if (rest) { clearTimeout(rest); rest = 0; }
  if (!raf) raf = requestAnimationFrame(tick);
}
// Something happened: full motion for a while.
function stir() { awakeUntil = performance.now() + SETTLE_MS; wake(); }
let ticks = 0;   // frames the masks ran (for the site's checks)
function tick(now) {
  raf = 0;
  ticks++;
  if (document.hidden || (shared && shared.lost)) return;
  // The card is still busy with fenced work: no mask draws (see fence), and the next frame asks again.
  if (shared && !caughtUp()) { wake(); return; }
  const resting = now > awakeUntil;
  const t = performance.now();
  let busy = false;
  let drift = false;
  for (const m of all) {
    const s = m.step(now, resting);
    if (s === 2) busy = true; else if (s) drift = true;
  }
  // At rest, nothing asks for the next frame: a timer does, a few times a second, and further apart where drawing is
  // slow (a computer drawing 3D without a graphics card), so resting masks never take more than a quarter of the time.
  if (busy || (drift && !resting)) wake();
  else if (drift) rest = setTimeout(wake, Math.max(REST_MS, (performance.now() - t) * 3));
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { for (const m of all) m.last = performance.now(); stir(); } });

/* --------------------------------------------------------------- a mask */

const masks = new WeakMap();
// Only a mouse or a pen points: a finger touching the screen is not hovering, and following it made the hero whip
// round to face every tap.
let pointer = null;
addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.pointerType === 'pen') { pointer = { x: e.clientX, y: e.clientY }; stir(); } }, { passive: true });
document.addEventListener('pointerleave', () => { pointer = null; stir(); });

const mounting = new WeakMap();
function mount(el) {
  if (!mounting.has(el)) mounting.set(el, build(el));
  return mounting.get(el);
}

async function build(el) {
  const kind = el.dataset.mask3d;
  const geom = GEOMETRY[kind] || 'scam';
  const S = renderer();
  if (!S) return null;   // no WebGL: the still render stays
  const B = { kind, points: el.hasAttribute('data-points'), t0: performance.now() };
  builds.push(B);
  // Sharp on a high-density screen without drawing every physical pixel of it.
  const dpr = Math.min(devicePixelRatio || 1, 1.5);
  const lay = el.dataset.pose === 'lay';
  const fall = el.hasAttribute('data-fall');
  const { rest, frame, zoom } = fall ? POSES.fall : lay ? POSES.lay : el.classList.contains('plate__art') ? POSES.plate : POSES.stand;
  const canvas = document.createElement('canvas');
  canvas.className = 'mask3d__canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');

  const scene = new Scene();
  const camera = new PerspectiveCamera(CAMERA.fov, 1, 0.1, 50);
  camera.position.set(0, 0, CAMERA.z);

  const finishName = el.dataset.tint || kind;
  const f = FINISH[finishName] || FINISH.scam;
  const material = new MeshPhysicalMaterial({
    color: new Color(f.color), metalness: f.metalness, roughness: f.roughness, clearcoat: f.clearcoat,
    clearcoatRoughness: f.clearcoatRoughness
  });

  // pivot: where the mask looks; holder: its resting pose.
  const pivot = new Group();
  const holder = new Group();
  pivot.add(holder);
  scene.add(pivot);
  // Blender's XYZ turn (masks.py --pose lay), carried into glTF's Y-up axes: the same order becomes YZX.
  holder.rotation.order = 'YZX';
  holder.rotation.set(rest.x, rest.y, rest.z);
  holder.scale.setScalar(frame.s);
  pivot.position.x = frame.x;

  let eyes = null;
  const points = el.hasAttribute('data-points');
  let pts = null;   // the particles of a mask with data-points
  let fallSize = 1;   // data-fall: the model's larger side, in its own units
  try {
    // A mask of particles is lit by its own shader, not by the studio: it does not wait for one to be made (the studio's
    // prefiltering was a long frame of its own, and the first plate on the page was the one that paid for it).
    const [src, env] = await Promise.all([model(geom), points ? null : studio(f.studio)]);
    if (env) scene.environment = env;
    const m = src.clone(true);
    // The model's own maps, baked in Blender from the detailed mask (masks.py --glb): the normal map carries the
    // bevels, rims and ridges smaller than a triangle, under the lacquer too; the occlusion map darkens the eyes'
    // depth. The finish (colour, metal, lacquer) stays the site's.
    m.traverse((o) => {
      if (!o.isMesh) return;
      const baked = o.material;
      if (baked && baked.normalMap && !material.normalMap) {
        material.normalMap = baked.normalMap;
        material.normalScale.copy(baked.normalScale);
        material.clearcoatNormalMap = baked.normalMap;
        material.clearcoatNormalScale.copy(baked.normalScale);
      }
      if (baked && baked.aoMap && !material.aoMap) material.aoMap = baked.aoMap;
      o.material = material;
    });
    // Light inside the hero, seen through its eyes and always lit, brighter as it watches.
    const glowMat = el.hasAttribute('data-eyes') ? new MeshBasicMaterial({ color: 0xffc83a, side: DoubleSide, toneMapped: false, depthWrite: false }) : null;
    const dark = lining(geom, points, glowMat);
    if (!points) m.add(dark);
    holder.add(m);
    B.load = since(B.t0);
    if (points) { try { pts = particles(m, material, camera, B, dark); } catch { pts = null; } }
    // Without particles (a graphics card that cannot run them) a plate keeps its still picture rather than show a plain model.
    if (points && !pts) return null;
    if (fall) {
      // Turns about its own middle, and is sized from its own box (fitFall, on every resize).
      const box = new Box3().setFromObject(m);
      m.position.sub(box.getCenter(new Vector3()));
      fallSize = Math.max(...box.getSize(new Vector3()).toArray().slice(0, 2));
    }
    if (glowMat) {
      // And a glow over each eye.
      const tex = glowTexture();
      const halos = [-0.36, 0.36].map((x) => {
        const s = new Sprite(new SpriteMaterial({ map: tex, blending: AdditiveBlending, depthWrite: false, depthTest: false, transparent: true, opacity: 0, toneMapped: false }));
        // Drawn over the metal: the eyes glow from any angle, not only when the mask faces the camera.
        s.renderOrder = 2;
        s.position.set(x, 0.2, 0.64);
        s.scale.set(0.7, 0.46, 1);
        holder.add(s);
        return s;
      });
      eyes = { glowMat, halos, level: 0.7 };
    }
    // The shaders are built before the first frame and waited for without holding the page (KHR_parallel_shader_compile
    // lets the browser build them on another thread and say when they are done). Built at the first draw instead, the page
    // stood still until they were (1.22.3). A mask of particles builds only its grains' shader (its hidden surface is never
    // drawn), shared by every plate. The falling mask draws with its own tone mapping, so it builds with it.
    const t = performance.now();
    const tone = S.r.toneMapping;
    if (fall) S.r.toneMapping = NeutralToneMapping;
    const compiled = S.r.compileAsync(pts ? pts.dots : scene, camera, scene);
    S.r.toneMapping = tone;
    await compiled;
    B.compile = since(t);
  } catch {
    return null;
  }

  el.appendChild(canvas);
  el.classList.add('mask3d');
  // Room to turn (pose.js zoom): the canvas is shown larger and the camera sees as much wider.
  if (zoom !== 1) canvas.style.scale = String(zoom);

  /* -------- sizing, visibility */

  let w = 1;
  let h = 1;
  let dirty = true;
  let fallTo = 0;      // data-fall: where the page says it is (0 to 1), where the mask has glided to, the colour it wears
  let fallP = 0;
  let fallShown = -1;
  let fallTold = -1;   // the place last told to api.onfall
  let fallX = null;    // where across the screen it was last frame
  const glide = { x: 0, v: 0 };
  const swing = { x: 0, v: 0 };
  const fallHalf = { x: 1, y: 1 };   // data-fall: half the view's width and height, in world units, at the mask
  const resize = () => {
    // Drawn at the size the canvas is shown (sentinel.css --m3w/--m3h, a little larger than the box, times the zoom),
    // pixel for pixel: drawn at the box's size and stretched over the larger canvas, it was soft.
    w = Math.max(1, Math.round(canvas.offsetWidth * zoom * dpr));
    h = Math.max(1, Math.round(canvas.offsetHeight * zoom * dpr));
    canvas.width = w;
    canvas.height = h;
    camera.aspect = w / h;
    // The whole mask in frame whatever the box's shape and however it turns (tests/mask-frame.test.js).
    camera.fov = (Math.atan(halfView(w / h, zoom)) * 360) / Math.PI;
    camera.updateProjectionMatrix();
    if (pts) pts.view(h, halfView(w / h, zoom));
    if (fall) {
      // data-fall: the mask is over half the screen's height; on a narrow one about a quarter of it (the words take the rest), or
      // seven tenths of its width.
      fallHalf.y = Math.tan((camera.fov * Math.PI) / 360) * CAMERA.z;
      fallHalf.x = fallHalf.y * camera.aspect;
      holder.scale.setScalar(fallDiameter(fallHalf, w >= h) / fallSize);
    }
    dirty = true;
    stir();
  };
  let visible = false;
  new ResizeObserver(resize).observe(el);
  document.addEventListener('sentinel:motion', () => { dirty = true; stir(); });
  new IntersectionObserver((e) => { visible = e[0].isIntersecting; floatV = 0; if (visible) { mask.last = performance.now(); stir(); } }, { rootMargin: '80px' }).observe(el);
  resize();

  /* -------- motion: a calm spring toward where it should look */

  const reach = Number(el.dataset.look) || 0;
  const look = { x: 0, y: 0, vx: 0, vy: 0, w: 0, vw: 0 };
  let tx = 0;
  let ty = 0;
  let tw = 0;
  let drawnAt = 0;
  let shown = false;
  const t0 = performance.now();
  let anim = null;   // a running colour change
  const still = el.dataset.rise !== undefined;
  let riseFrom = still && !reduced() && performance.now() - Number(el.dataset.rise) < RISE_LATE_MS ? performance.now() : 0;
  const colorFrom = new Color();
  const colorTo = new Color();

  const target = () => {
    tx = 0; ty = 0; tw = 0;
    if (!reach || !pointer || reduced()) return;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height * 0.42;
    const dx = pointer.x - cx;
    const dy = pointer.y - cy;
    const d = Math.hypot(dx, dy);
    // Watching only when the pointer is near: full within reach, letting go by twice that.
    const near = 1 - Math.min(1, Math.max(0, (d - reach) / reach));
    tw = near * near * (3 - 2 * near);
    tx = Math.max(-1, Math.min(1, dx / reach)) * tw;
    ty = Math.max(-1, Math.min(1, dy / reach)) * tw;
  };

  let stepAt = 0;
  let live = false;
  let moved = false;   // the grains moved this frame (not only the spin)
  let floatT = 0;   // a mask of particles: how long it has floated
  let floatV = 0;   // and how fast that clock runs: it starts from still and eases up to 1 as the mask comes on screen
  // The mask drawn into this mask's corner of the shared surface.
  const paint = () => {
    fit(w, h);
    if (pts) pts.sync();
    const r = S.r;
    r.setViewport(0, 0, w, h);
    r.setScissor(0, 0, w, h);
    r.setScissorTest(true);
    r.clear();
    // data-fall: Khronos PBR Neutral, which keeps a product's colour as painted, not AgX, which drew the orange and red
    // toward pastel. Its own material, so its shader is built once for this and never rebuilt.
    const tone = r.toneMapping;
    if (fall) r.toneMapping = NeutralToneMapping;
    r.render(scene, camera);
    r.toneMapping = tone;
  };
  const draw = () => {
    const r = S.r;
    const t = performance.now();
    paint();
    const t1 = performance.now();
    ctx.clearRect(0, 0, w, h);
    // WebGL counts rows from the bottom: this mask's picture is the bottom-left w x h of the shared surface.
    ctx.drawImage(r.domElement, 0, S.h - h, w, h, 0, 0, w, h);
    if (!shown) { B.render = since(t); B.copy = since(t1); B.drawn = since(B.t0); }
    mask.draws++;
    if (pts) pts.time(performance.now() - stepAt, moved);
    if (!shown) { shown = true; requestAnimationFrame(() => el.classList.add('mask3d--ready')); }
  };

  const mask = {
    el,
    last: performance.now(),
    draws: 0,
    onScreen: () => visible,
    points: () => (pts ? pts.info() : null),
    // data-fall: what it is showing now (for the site's checks, scripts/verify-web/63-flip.js).
    pose: fall ? () => ({ p: fallP, to: fallTo, level: fallShown, rx: pivot.rotation.x, ry: pivot.rotation.y, rz: pivot.rotation.z, x: pivot.position.x / fallHalf.x, y: pivot.position.y / fallHalf.y }) : pts ? () => ({ ry: pivot.rotation.y, rx: pivot.rotation.x }) : null,
    // One frame of this mask: 2 while it is moving (every frame wanted), 1 while it only drifts, 0 when it is still.
    step(now, resting) {
      if (!visible) return 0;
      stepAt = performance.now();
      const dt = Math.min(0.05, Math.max(0, (now - mask.last) / 1000));
      mask.last = now;
      // A mask of particles turns and floats all the while it is on screen (not with Calm or Off motion), on a clock of its
      // own that stops while it is off screen, so it picks up where it stopped, without a jump.
      const spinning = Boolean(pts) && !reduced();
      if (spinning) { floatV += (1 - floatV) * (1 - Math.exp(-dt / 0.6)); floatT += dt * floatV; }
      target();
      // A heavy head on a spring: slow to start, a little under damped (0.8), so it goes just past where the pointer is and
      // comes back to it, and soft enough that it turns rather than snaps (a stiffer one whipped the mask round, worst of
      // all at a phone's low frame rate).
      const k = 24;
      const c = 7.8;
      // Small steps, so a slow frame cannot throw the spring off.
      for (let left = dt; left > 0; left -= 1 / 120) {
        const s = Math.min(left, 1 / 120);
        look.vx += ((tx - look.x) * k - look.vx * c) * s; look.x += look.vx * s;
        look.vy += ((ty - look.y) * k - look.vy * c) * s; look.y += look.vy * s;
        look.vw += ((tw - look.w) * k * 0.6 - look.vw * c) * s; look.w += look.vw * s;
      }
      const t = pts ? floatT : (now - t0) / 1000;
      if (fall) {
        /* data-fall: glide to the page's p (from rest to rest, the same either way the page scrolls), then pose it. */
        if (reduced()) { glide.x = fallTo; glide.v = 0; } else spring(glide, fallTo, GLIDE, dt);
        if (Math.abs(fallTo - glide.x) < 0.0005 && Math.abs(glide.v) < 0.003) { glide.x = fallTo; glide.v = 0; }
        fallP = glide.x;
        if (fallP !== fallTold) { fallTold = fallP; if (api.onfall) api.onfall(fallP); }
        const q = fallPose(fallP, reduced(), w / h);
        // Its weight: thrown a little by its own speed across, against the lean, and rocking once as it stops.
        const vx = fallX === null || !dt || reduced() ? 0 : (q.x - fallX) / dt;
        fallX = q.x;
        spring(swing, Math.max(-SWING.most, Math.min(SWING.most, -vx * SWING.by)), SWING, dt);
        if (reduced() || (!vx && Math.abs(swing.x) < 0.002 && Math.abs(swing.v) < 0.01)) swing.x = swing.v = 0;
        pivot.rotation.set(q.rx, q.ry, q.rz + swing.x, 'ZXY');
        pivot.position.set(q.x * fallHalf.x, q.y * fallHalf.y, 0);
        pivot.scale.setScalar(q.s);
        if (fallShown !== q.level) {
          fallShown = q.level;
          if (reduced()) api.blend(FALL_LEVELS[q.level], 500); else api.tint(FALL_LEVELS[q.level]);
        }
      } else {
      // Watching: the mask lifts part way out of its resting pose to face the pointer, and turns with it.
      const face = look.w * 0.5;
      holder.rotation.set(rest.x * (1 - face), rest.y * (1 - face), rest.z * (1 - face));
      // Breathing, and for masks that do not watch a slow sway, like a piece turning on a display stand.
      const d = drift(t, look, !reach && !pts, reduced() || still);
      pivot.rotation.set(d.x, d.y + (spinning ? spin(floatT) : 0), d.z);
      pivot.position.set(frame.x + d.side, frame.y + d.lift, 0);
      }
      if (riseFrom) {
        const u = Math.min(1, (now - riseFrom) / RISE_MS);
        const left = Math.pow(1 - u, 3);
        pivot.rotation.y += RISE_TURN * left;
        pivot.position.y -= RISE_LIFT * left;
        if (u >= 1) riseFrom = 0;
      }
      moved = pts ? pts.step(dt, reduced(), el, canvas, now) : false;
      // (A spinning mask wants every frame while it is on screen.)
      live = moved || spinning;
      if (eyes) {
        const want = 0.7 + 0.5 * look.w;
        eyes.level += (want - eyes.level) * Math.min(1, dt * 6);
        const flicker = 0.93 + 0.07 * Math.sin(t * 13) * Math.sin(t * 7.3);
        eyes.glowMat.color.setRGB(1.9 * eyes.level * flicker, 1.35 * eyes.level * flicker, 0.3 * eyes.level);
        for (const s of eyes.halos) s.material.opacity = Math.min(1, Math.max(0, (eyes.level - 0.15) * 1.25)) * flicker;
      }
      if (anim && anim(now) === false) anim = null;
      const moving = Math.abs(tx - look.x) + Math.abs(ty - look.y) + Math.abs(tw - look.w) + Math.abs(look.vx) + Math.abs(look.vy) > 0.0005;
      // Only drifting (breathing, swaying, the eyes' flicker): half the frames are plenty, fewer at rest, and none
      // while scrolling. (At rest the timer is a little late or early: a frame's slack.)
      const idle = !moving && !anim && !riseFrom && !live && fallP === fallTo && !swing.x && !swing.v;
      const scrolling = now < scrollingUntil;
      const every = resting ? REST_MS - 8 : IDLE_MS;
      const fixed = reduced() || still || fall;
      if (dirty || !idle || (!fixed && !scrolling && now - drawnAt > every)) { draw(); drawnAt = now; dirty = false; }
      return !idle ? 2 : (!fixed || eyes) ? 1 : 0;
    }
  };
  // The first frame drawn ahead, not copied out, and waited for (see fence): it builds the mask's pipeline, at length on a
  // computer without a graphics card, while the page goes on. The mask is shown from its next frame.
  await fence();
  const tw0 = performance.now();
  paint();
  await fence();
  B.warm = since(tw0);
  all.add(mask);
  stir();

  /* -------- controls */

  let current = finishName;
  const setFinish = (name) => {
    current = name;
    const fin = FINISH[name] || FINISH.scam;
    material.color.set(fin.color);
    material.metalness = fin.metalness;
    material.roughness = fin.roughness;
    material.clearcoat = fin.clearcoat;
    // Into or out of onyx: that finish's studio (fetched once, the first time any mask needs it). Particles need none.
    if (!pts) studio(fin.studio).then((env) => { if (current === name) { scene.environment = env; dirty = true; stir(); } }, () => {});
  };
  const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const api = {
    el,
    // Straight to a finish (no transition).
    tint(name) { anim = null; setFinish(name); dirty = true; stir(); },
    // data-fall: the page's place in the colours section, 0 to 1. Opened part way down, the mask starts there.
    fall(p) {
      if (fallShown < 0 && !fallTo) glide.x = fallP = p;
      fallTo = p; dirty = true; stir();
    },
    // A smooth change of colour, for the colour reading and the plates' quieter steps.
    // A change of colour that breaks the mask into its grains, which fall, turn and rise (a mask with data-points; the
    // others, and a still one, blend).
    scatter(name) {
      if (pts && visible && !reduced()) { anim = null; pts.scatter(name, setFinish); stir(); } else api.blend(name, 500);
    },
    busy: () => Boolean(pts) && pts.busy(),
    // How many grains are drawn (for the site's checks; the mask picks its own).
    points(n) { if (pts) { pts.hold(); pts.count(n); dirty = true; stir(); } },
    blend(name, ms = 900) {
      const fin = FINISH[name] || FINISH.scam;
      colorFrom.copy(material.color);
      colorTo.set(fin.color);
      const start = performance.now();
      anim = (now) => {
        const u = Math.min(1, (now - start) / ms);
        material.color.copy(colorFrom).lerp(colorTo, ease(u));
        if (u >= 1) { setFinish(name); return false; }
        return true;
      };
      stir();
    }
  };
  masks.set(el, api);
  return api;
}

/* ------------------------------------------------------- start them all */

function start() {
  if (!('IntersectionObserver' in window) || !('ResizeObserver' in window)) return;
  const els = [...document.querySelectorAll('[data-mask3d]')];
  // The models every mask on the page needs, fetched now (they are cached), so a mask is ready before it is reached.
  for (const el of els) model(GEOMETRY[el.dataset.mask3d] || 'scam');
  // Each is built a screen or so before it is reached, in a quiet moment rather than in the middle of a scroll, so a
  // page with many masks does not start them all at once and none appears late.
  const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 60));
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const el = e.target;
      idle(() => mount(el).then((api) => { if (api) el.dispatchEvent(new CustomEvent('mask3d:ready', { detail: api })); }));
    }
  }, { rootMargin: '900px 0px' });
  els.forEach((el) => io.observe(el));
}

window.SentinelMask3D = {
  mount, get: (el) => masks.get(el) || null, scan: start, FINISH: Object.keys(FINISH),
  // For the site's checks (scripts/verify-web/45-mask-rest.js): whether the masks rest, and how often each (or el's) was
  // drawn.
  state: (el) => ({ resting: performance.now() > awakeUntil, ticks, parallel: Boolean(shared && shared.parallel), builds: builds.map((b) => ({ ...b, t0: Math.round(b.t0) })), masks: [...all].filter((m) => !el || m.el === el).map((m) => ({ kind: m.el.dataset.mask3d, draws: m.draws, onScreen: m.onScreen(), points: m.points(), pose: m.pose && m.pose() })) })
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
