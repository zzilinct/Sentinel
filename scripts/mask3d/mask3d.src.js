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
 *   data-fall                               the colours section's mask: the element is the whole pinned screen, and the
 *                                           page drives the mask with get(el).fall(p), p = 0 to 1 through the section
 *                                           (pose.js fallPose): it falls, turns on several axes, changes colour half way
 *                                           round. It glides to p, and draws only while it is still catching up.
 *
 * The <img> inside stays until the model is drawn (and stays for good without WebGL or with Calm or Off motion: a
 * still render is the right answer there). window.SentinelMask3D.get(el) returns the mask's controls: tint(name),
 * blend(newTint, ms) for a smooth change of colour, and mix(a, b, t) for the colour reading.
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, PMREMGenerator, MeshPhysicalMaterial, Color, Group, Mesh, PlaneGeometry,
  MeshBasicMaterial, AdditiveBlending, CanvasTexture, SpriteMaterial, Sprite, SRGBColorSpace, AgXToneMapping, DoubleSide, Box3, Vector3
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { CAMERA, POSES, halfView, drift, fallPose, fallDiameter } from './pose.js';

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
  // The colours section's orange and red, tinted so the metal reads as the status colours (amber, then a clear red)
  // under the gold studio, which turns plain orange and red paint to copper: less metal, so more of the paint shows.
  'fall-orange': { color: '#ff7712', metalness: 0.5, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.03, studio: 'scam' },
  'fall-red': { color: '#c8081a', metalness: 0.4, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.03, studio: 'scam' }
};
const FALL_LEVELS = ['yellow', 'fall-orange', 'fall-red'];
const GEOMETRY = { onyx: 'scam', scam: 'scam', virus: 'virus', malware: 'malware' };

/* ------------------------------------------------------------- models */

const loader = new GLTFLoader();
const models = new Map();
const model = (name) => {
  if (!models.has(name)) models.set(name, loader.loadAsync(`${BASE}${name}.glb`).then((g) => g.scene));
  return models.get(name);
};

// Sentinel's studio, as the stills are lit (masks.py --env): the panorama of its softboxes and cards, prefiltered once
// for every roughness. The metal reflects what the stills' metal reflects, not three.js's grey room.
const studios = new Map();
const studio = (name) => {
  if (!studios.has(name)) {
    studios.set(name, new HDRLoader().loadAsync(`${BASE}studio-${name}.hdr`).then((tex) => {
      const env = shared.pmrem.fromEquirectangular(tex).texture;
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
    shared = { r, pmrem: new PMREMGenerator(r), w: 0, h: 0, lost: false };
    // A phone short of memory can take the context away: every mask goes back to its still picture.
    r.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      shared.lost = true;
      for (const m of all) m.el.classList.remove('mask3d--ready');
    });
  } catch { shared = null; }
  return shared;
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
function tick(now) {
  raf = 0;
  if (document.hidden || (shared && shared.lost)) return;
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
  let fallSize = 1;   // data-fall: the model's larger side, in its own units
  try {
    const [src, env] = await Promise.all([model(geom), studio(f.studio)]);
    scene.environment = env;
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
    holder.add(m);
    if (fall) {
      // Turns about its own middle, and is sized from its own box (fitFall, on every resize).
      const box = new Box3().setFromObject(m);
      m.position.sub(box.getCenter(new Vector3()));
      fallSize = Math.max(...box.getSize(new Vector3()).toArray().slice(0, 2));
    }
    if (el.hasAttribute('data-eyes')) {
      // Light inside the mask, seen through its eyes; and a glow over each eye, always lit and brighter as it watches.
      // The light is drawn last and over the metal's inside, so the eyes read clearly against a bright finish.
      const glowMat = new MeshBasicMaterial({ color: 0xffc83a, side: DoubleSide, toneMapped: false });
      const inner = new Mesh(new PlaneGeometry(1.25, 0.34), glowMat);
      inner.position.set(0, 0.2, 0.2);
      holder.add(inner);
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
  new IntersectionObserver((e) => { visible = e[0].isIntersecting; if (visible) { mask.last = performance.now(); stir(); } }, { rootMargin: '80px' }).observe(el);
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

  const draw = () => {
    fit(w, h);
    const r = S.r;
    r.setViewport(0, 0, w, h);
    r.setScissor(0, 0, w, h);
    r.setScissorTest(true);
    r.clear();
    r.render(scene, camera);
    ctx.clearRect(0, 0, w, h);
    // WebGL counts rows from the bottom: this mask's picture is the bottom-left w x h of the shared surface.
    ctx.drawImage(r.domElement, 0, S.h - h, w, h, 0, 0, w, h);
    mask.draws++;
    if (!shown) { shown = true; requestAnimationFrame(() => el.classList.add('mask3d--ready')); }
  };

  const mask = {
    el,
    last: performance.now(),
    draws: 0,
    onScreen: () => visible,
    // data-fall: what it is showing now (for the site's checks, scripts/verify-web/63-flip.js).
    pose: fall ? () => ({ p: fallP, to: fallTo, level: fallShown, rx: pivot.rotation.x, ry: pivot.rotation.y, rz: pivot.rotation.z, x: pivot.position.x / fallHalf.x, y: pivot.position.y / fallHalf.y }) : null,
    // One frame of this mask: 2 while it is moving (every frame wanted), 1 while it only drifts, 0 when it is still.
    step(now, resting) {
      if (!visible) return 0;
      const dt = Math.min(0.05, Math.max(0, (now - mask.last) / 1000));
      mask.last = now;
      target();
      // A spring stiff enough to follow, damped so it settles without a swing, and soft enough that it turns rather
      // than snaps (a stiffer one whipped the mask round, worst of all at a phone's low frame rate).
      const k = 30;
      const c = 11;
      // Small steps, so a slow frame cannot throw the spring off.
      for (let left = dt; left > 0; left -= 1 / 120) {
        const s = Math.min(left, 1 / 120);
        look.vx += ((tx - look.x) * k - look.vx * c) * s; look.x += look.vx * s;
        look.vy += ((ty - look.y) * k - look.vy * c) * s; look.y += look.vy * s;
        look.vw += ((tw - look.w) * k * 0.6 - look.vw * c) * s; look.w += look.vw * s;
      }
      const t = (now - t0) / 1000;
      if (fall) {
        /* data-fall: glide to the page's p (a damped catch-up, the same either way the page scrolls), then pose it. */
        fallP += (fallTo - fallP) * (reduced() ? 1 : 1 - Math.exp(-dt * 7));
        if (Math.abs(fallTo - fallP) < 0.0005) fallP = fallTo;
        const q = fallPose(fallP, reduced(), w / h);
        pivot.rotation.set(q.rx, q.ry, q.rz);
        pivot.position.set(q.x * fallHalf.x, q.y * fallHalf.y, 0);
        if (fallShown !== q.level) {
          fallShown = q.level;
          if (reduced()) api.blend(FALL_LEVELS[q.level], 500); else api.tint(FALL_LEVELS[q.level]);
        }
      } else {
      // Watching: the mask lifts part way out of its resting pose to face the pointer, and turns with it.
      const face = look.w * 0.5;
      holder.rotation.set(rest.x * (1 - face), rest.y * (1 - face), rest.z * (1 - face));
      // Breathing, and for masks that do not watch a slow sway, like a piece turning on a display stand.
      const d = drift(t, look, !reach, reduced() || still);
      pivot.rotation.set(d.x, d.y, d.z);
      pivot.position.y = frame.y + d.lift;
      }
      if (riseFrom) {
        const u = Math.min(1, (now - riseFrom) / RISE_MS);
        const left = Math.pow(1 - u, 3);
        pivot.rotation.y += RISE_TURN * left;
        pivot.position.y -= RISE_LIFT * left;
        if (u >= 1) riseFrom = 0;
      }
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
      const idle = !moving && !anim && !riseFrom && fallP === fallTo;
      const scrolling = now < scrollingUntil;
      const every = resting ? REST_MS - 8 : IDLE_MS;
      const fixed = reduced() || still || fall;
      if (dirty || !idle || (!fixed && !scrolling && now - drawnAt > every)) { draw(); drawnAt = now; dirty = false; }
      return !idle ? 2 : (!fixed || eyes) ? 1 : 0;
    }
  };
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
    // Into or out of onyx: that finish's studio (fetched once, the first time any mask needs it).
    studio(fin.studio).then((env) => { if (current === name) { scene.environment = env; dirty = true; stir(); } }, () => {});
  };
  const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const api = {
    el,
    // Straight to a finish (no transition).
    tint(name) { anim = null; setFinish(name); dirty = true; stir(); },
    // data-fall: the page's place in the colours section, 0 to 1. Opened part way down, the mask starts there.
    fall(p) {
      if (fallShown < 0 && !fallTo) fallP = p;
      fallTo = p; dirty = true; stir();
    },
    // A smooth change of colour, for the colour reading and the plates' quieter steps.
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
  state: (el) => ({ resting: performance.now() > awakeUntil, masks: [...all].filter((m) => !el || m.el === el).map((m) => ({ kind: m.el.dataset.mask3d, draws: m.draws, onScreen: m.onScreen(), pose: m.pose && m.pose() })) })
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
