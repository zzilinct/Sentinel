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
 *                                           round. It glides to p, and draws only while it is still catching up.
 *
 * The <img> inside stays until the model is drawn (and stays for good without WebGL or with Calm or Off motion: a
 * still render is the right answer there). window.SentinelMask3D.get(el) returns the mask's controls: tint(name),
 * blend(newTint, ms) for a smooth change of colour, and mix(a, b, t) for the colour reading. A mask with data-points also has
 * scatter(name) (the change of colour in which it falls to pieces and rises again), busy() and points(n).
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, PMREMGenerator, MeshPhysicalMaterial, Color, Group, Mesh, PlaneGeometry,
  MeshBasicMaterial, AdditiveBlending, CanvasTexture, SpriteMaterial, Sprite, SRGBColorSpace, AgXToneMapping, DoubleSide, Box3,
  Points, BufferGeometry, BufferAttribute, ShaderMaterial, Matrix4, Matrix3, Vector3, DataTexture, RGBAFormat, FloatType,
  HalfFloatType, DataUtils
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { GPUComputationRenderer } from 'three/examples/jsm/misc/GPUComputationRenderer.js';
import { CAMERA, POSES, halfView, drift, fallPose, fallDiameter } from './pose.js';
import { sample, bounds, schedule, CHANGE_LEN, SWITCH_LEN } from './particles.js';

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

/* ============================================================================ particles */

/*
 * A mask with data-points (the three threat plates) is a sculpture of grains: GRAINS tiny points spread over the
 * model's surface (scripts/mask3d/particles.js), each one lit as the solid mask is lit (the same studio reflected in
 * the same metal, its baked occlusion darkening the crevices, each grain rounded like a bead), sized by its depth, and
 * dense enough that the page does not show through. The model's own surface is never drawn. On screen it turns slowly
 * and floats; off screen, or in a hidden tab, nothing runs.
 *
 * The grains move on the graphics card: a position texture (each grain's offset from home) and a velocity texture
 * (its velocity, and its heat in the fourth channel), stepped each frame by two shaders that read each other
 * (GPUComputationRenderer, ping-pong). A mouse, a pen or a finger moving across the mask bursts the grains near its
 * path into separate specks: each takes its own share of the pointer's travel, a random cone of its own and a push out
 * along its normal (a fast swipe throws them farther), flies on curl noise, falls with gravity, burns near white and
 * cools, then comes home at its own moment, a little past its place and back. The reach is ragged grain by grain, so
 * the hole left behind has a grainy edge. On a change of colour (scatter) every grain falls to the floor at its own
 * moment, turns colour there from the floor up, and rises home (particles.js schedule). Calm or Off motion: drawn once,
 * still, and nothing moves it.
 *
 * How many: GRAINS (on a phone, fewer), all drawn while the measured frames keep within FRAME_MS; slower than that,
 * fewer are drawn (never fewer than GRAINS_MIN), each a little larger so the mask stays solid. Any first m grains are an
 * even m.
 */
const COARSE = matchMedia('(pointer: coarse)').matches;
const SIM = COARSE ? 224 : 320;             // the simulation textures' side: SIM * SIM grains
const GRAINS = SIM * SIM;
const GRAINS_MIN = COARSE ? 20000 : 25000;
const FRAME_MS = 14;                        // a frame (simulation and drawing, to the canvas) within this keeps 60 a second
const WATCH = 20;
const WARM_UP = 6;                          // the first frames build the shaders: not counted
const COVER = 2.4;                          // a grain's size, as a share of its even share of the surface: overlapping, solid
const SPIN_S = 24;                          // one full turn on screen, in seconds

const SIM_HEAD = `
  uniform sampler2D tHome;   // xyz: home, w: a random number of its own
  uniform sampler2D tNrm;    // xyz: normal, w: another
  uniform sampler2D tSw;     // the change of colour: falls at x, lies at height y, turns at z, rises at w
  uniform float uDt;
  uniform float uH;
  uniform float uSwT;        // seconds into a change of colour, or -1
  uniform float uFloor;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
`;
const SIM_VEL = SIM_HEAD + `
  uniform float uTime;
  uniform float uSwDt;
  uniform float uHit;
  uniform vec3 uA;           // the pointer's path this frame, at the mask's depth, from uA to uB
  uniform vec3 uB;
  uniform vec3 uDir;         // the direction it looks in
  uniform vec3 uVel;         // its own velocity
  uniform float uSp;         // its speed in heights a second
  uniform float uR;          // its reach
  // Curl noise: each part leans only on the other two axes, so the flow turns the grains about and never bunches them.
  vec3 curl(vec3 p, float t) {
    return vec3(cos(p.z + t) + sin(1.9 * p.y - 0.7 * t), cos(p.x + t) + sin(1.9 * p.z - 0.7 * t), cos(p.y + t) + sin(1.9 * p.x - 0.7 * t));
  }
  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 hm = texture2D(tHome, uv);
    vec4 nm = texture2D(tNrm, uv);
    vec3 off = texture2D(texturePosition, uv).xyz;
    vec4 vv = texture2D(textureVelocity, uv);
    vec3 v = vv.xyz;
    float heat = vv.w;
    float r1 = hm.w;
    float r2 = nm.w;
    float r3 = hash(uv * 1.7 + 3.1);
    float r4 = hash(uv * 2.3 + 7.7);
    vec3 p = hm.xyz + off;
    float dt = uDt;
    // The pointer's burst, if it reaches this grain: how far the grain is from the pointer's path, across the line of
    // sight; only what faces the pointer (or is already loose) is reached, and the reach is ragged grain by grain.
    bool struck = false;
    vec3 kick = vec3(0.0);
    if (uHit > 0.5 && heat < 0.55) {
      vec3 w = p - uA;
      vec3 ab = uB - uA;
      vec3 wp = w - uDir * dot(w, uDir);
      vec3 abp = ab - uDir * dot(ab, uDir);
      float t = clamp(dot(wp, abp) / max(dot(abp, abp), 1e-8), 0.0, 1.0);
      float d = length(wp - abp * t);
      bool facing = dot(nm.xyz, uDir) < 0.25 || length(off) > 0.02 * uH;
      float R = uR * (0.7 + 0.6 * r2);
      if (facing && d < R) {
        float f = 1.0 - d / R;
        vec3 cone = normalize(vec3(r3 - 0.5, r4 - 0.5, r1 - 0.5) + vec3(0.0, 0.0, 0.001));
        // A direction of its own (a share of the swipe's way, a random cone, out along its normal) and a speed of its
        // own, so the struck grains fan out apart instead of leaving together with the pointer.
        vec3 way = uVel / max(length(uVel), 1e-6);
        vec3 dir = normalize(way * (0.1 + 0.8 * fract(r1 * 13.7)) + cone + nm.xyz * 0.6 + vec3(0.0, 0.2, 0.0));
        float speed = uH * (0.6 + 2.0 * r4 * r4) * min(1.0, 0.35 + uSp * 0.12);
        kick = dir * speed * (0.6 + 0.4 * f);
        struck = true;
      }
    }
    if (uSwT >= 0.0) {
      // A change of colour: it waits, falls to the floor (where a pointer can still scatter it), and rises home.
      vec4 sw = texture2D(tSw, uv);
      if (uSwT < sw.x) {
        v = vec3(0.0);
      } else if (uSwT < sw.w) {
        if (uSwT - uSwDt < sw.x) v += vec3(r3 - 0.5, r4 * 0.85, r1 - 0.5) * 0.14 * uH;
        if (struck) { v = kick; heat = 1.0; }
        v.y -= uH * 5.5 * dt;
        if (p.y <= sw.y + 0.0005 * uH && v.y < 0.0) { v.y = v.y < -0.18 * uH ? -v.y * 0.22 : 0.0; v.xz *= 1.0 - min(1.0, 6.0 * dt); }
        heat = heat > 0.35 ? max(0.35, heat - dt) : 0.35;
      } else {
        v += (-70.0 * off - 15.0 * v) * dt;
        heat = max(0.0, heat - dt * 2.0);
      }
    } else {
      // Struck: the grain waits a moment of its own (heat over 1 counts it down, the kick held in v), so the edge erodes
      // grain by grain instead of leaving as one piece.
      if (struck) { v = kick; heat = 1.0 + 0.45 * r2; }
      if (heat > 1.0) {
        heat = max(1.0, heat - dt);
      } else if (heat > 0.0) {
        // Loose: it flies, swirls and falls; as it cools it is pulled home, each grain at its own moment.
        float life = 0.8 + 1.1 * r2;
        heat = max(0.0, heat - dt / life);
        vec3 a = curl(p * (6.0 / uH), uTime * 1.3) * uH * 1.2 * heat - vec3(0.0, uH * 2.2 * min(1.0, heat * 2.0), 0.0) - v * 1.4;
        float back = 1.0 - clamp(heat / 0.45, 0.0, 1.0);
        a += (-off * 16.0 - v * 2.0) * back;
        v += a * dt;
      } else {
        // Home: a spring, a little past its place and back.
        v += (-18.0 * off - 5.0 * v) * dt;
        if (length(off) < 0.0015 * uH && length(v) < 0.02 * uH) v = vec3(0.0);
      }
    }
    gl_FragColor = vec4(v, heat);
  }`;
const SIM_POS = SIM_HEAD + `
  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec3 home = texture2D(tHome, uv).xyz;
    vec3 off = texture2D(texturePosition, uv).xyz;
    vec4 vv = texture2D(textureVelocity, uv);
    if (vv.w <= 1.0) off += vv.xyz * uDt;   // a struck grain still waiting holds its place
    if (uSwT >= 0.0) {
      vec4 sw = texture2D(tSw, uv);
      if (uSwT >= sw.x && uSwT < sw.w && home.y + off.y < sw.y) off.y = sw.y - home.y;
    } else {
      if (vv.w == 0.0 && dot(vv.xyz, vv.xyz) == 0.0 && length(off) < 0.0015 * uH) off = vec3(0.0);
    }
    gl_FragColor = vec4(off, 1.0);
  }`;

const GRAIN_VERT = `
  attribute vec2 ref;
  attribute vec2 auv;
  attribute float seed;
  uniform sampler2D tPos;
  uniform sampler2D tVel;
  uniform sampler2D tSw;
  uniform float uPx;
  uniform float uH;
  uniform float uSwT;
  uniform float uGlow;
  varying vec3 vNw;
  varying vec3 vWp;
  varying vec2 vUv;
  varying float vHeat;
  varying float vTone;
  varying float vSeed;
  void main() {
    vec3 off = texture2D(tPos, ref).xyz;
    vec4 vv = texture2D(tVel, ref);
    vec4 wp = modelMatrix * vec4(position + off, 1.0);
    vec4 mv = viewMatrix * wp;
    vec3 nw = normalize(mat3(modelMatrix) * normal);
    float facing = dot(nw, normalize(cameraPosition - wp.xyz));
    bool loose = vv.w > 0.02 || length(off) > 0.01 * uH;
    float hv = vv.w > 1.0 ? 0.0 : vv.w;   // a struck grain still waiting looks as it did
    vNw = nw; vWp = wp.xyz; vUv = auv; vHeat = hv; vSeed = seed;
    vTone = uSwT < 0.0 ? 1.0 : clamp((uSwT - texture2D(tSw, ref).z) / ${CHANGE_LEN.toFixed(2)}, 0.0, 1.0);
    // The glow pass draws only the hot grains, larger and soft; the grains pass draws all of them, the loose ones smaller.
    bool shown = uGlow > 0.5 ? hv > 0.05 : (facing > -0.15 || loose);
    float size = uGlow > 0.5 ? 2.5 * hv : 1.0 - 0.65 * clamp(hv * 1.5, 0.0, 1.0);
    gl_PointSize = max(1.0, uPx * size * ${CAMERA.z.toFixed(1)} / -mv.z);
    gl_Position = shown ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
  }`;
const GRAIN_FRAG = `
  uniform vec3 uOld;
  uniform vec3 uNew;
  uniform float uMetal;
  uniform float uRough;
  uniform float uAo;
  uniform float uTime;
  uniform sampler2D envMap;
  uniform sampler2D aoMap;
  varying vec3 vNw;
  varying vec3 vWp;
  varying vec2 vUv;
  varying float vHeat;
  varying float vTone;
  varying float vSeed;
  #include <common>
  #include <cube_uv_reflection_fragment>
  void main() {
    vec2 pc = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(pc, pc);
    if (r2 > 1.0) discard;
    vec3 V = normalize(cameraPosition - vWp);
    // Each grain is a small bead: its normal leans toward its own round, on top of the surface's.
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 N = normalize(normalize(vNw) + (right * pc.x - up * pc.y) * 0.55 + V * sqrt(1.0 - r2) * 0.3);
    if (dot(N, V) < 0.0) N = -N;
    vec3 base = mix(uOld, uNew, vTone);
    float ao = mix(1.0, texture2D(aoMap, vUv).r, uAo);
    vec3 spec = textureCubeUV(envMap, reflect(-V, N), uRough).rgb;
    vec3 irr = textureCubeUV(envMap, N, 1.0).rgb;
    float fres = pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 f0 = mix(vec3(0.04), base, uMetal);
    vec3 col = (irr * base * (1.0 - uMetal) + spec * (f0 + (1.0 - f0) * fres)) * ao + spec * fres * 0.2;
    col *= 0.72 + 0.28 * sqrt(1.0 - r2);
    // A loose grain burns near white and fades as it cools, some of them twinkling on a beat of their own.
    float tw = step(0.6, fract(vSeed * 17.3 + uTime * (3.0 + 5.0 * fract(vSeed * 7.1))));
    float flash = 0.2 + 0.8 * step(0.6, fract(vSeed * 7.77));
    float burn = clamp(vHeat * vHeat * vHeat * flash * (0.6 + 0.4 * tw), 0.0, 1.0);
    col = mix(col * (1.0 + 1.5 * vHeat), vec3(2.4, 2.25, 2.0), burn * 0.9);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;
// The spray's glow, added on top: soft, near white, as hot as the grain.
const GLOW_FRAG = `
  uniform float uTime;
  varying float vHeat;
  varying float vSeed;
  void main() {
    vec2 pc = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(pc, pc);
    if (r2 > 1.0) discard;
    float tw = 0.5 + 0.5 * step(0.5, fract(vSeed * 23.1 + uTime * (4.0 + 4.0 * fract(vSeed * 3.7))));
    float a = exp(-r2 * 3.5) * vHeat * tw * 0.55;
    gl_FragColor = vec4(vec3(1.0, 0.97, 0.9), a);
  }`;

// A pointer, for the particles only: a mouse or a pen, or a finger while it presses, with its own speed in pixels a second.
// (A mouse button let go does not take it away: only leaving the page, or a finger lifted, does.)
// fx, fy: where the path not yet taken by a mask starts (every move since the last frame is one stretch of path).
const punch = { x: 0, y: 0, fx: 0, fy: 0, vx: 0, vy: 0, at: 0, on: false };
let punchHeard = false;
function hearPunch() {
  if (punchHeard) return;
  punchHeard = true;
  addEventListener('pointermove', (e) => {
    const t = performance.now();
    const dt = Math.max(8, t - punch.at) / 1000;
    // Smoothed, so one coarse event does not throw the grains.
    if (punch.on && t - punch.at < 200) { punch.vx = punch.vx * 0.6 + ((e.clientX - punch.x) / dt) * 0.4; punch.vy = punch.vy * 0.6 + ((e.clientY - punch.y) / dt) * 0.4; } else { punch.vx = 0; punch.vy = 0; }
    if (!punch.on || t - punch.at > 150) { punch.fx = e.clientX; punch.fy = e.clientY; }
    punch.x = e.clientX; punch.y = e.clientY; punch.at = t; punch.on = true;
    stir();
  }, { passive: true });
  const off = (e) => { if (!e || e.pointerType !== 'mouse') { punch.on = false; stir(); } };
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
    const ua = g.attributes.uv;
    const mat = new Matrix4().multiplyMatrices(inv, o.matrixWorld);
    const nm = new Matrix3().getNormalMatrix(mat);
    const pos = new Float32Array(pa.count * 3);
    const nrm = new Float32Array(pa.count * 3);
    const uv = ua ? new Float32Array(pa.count * 2) : null;
    const v = new Vector3();
    for (let i = 0; i < pa.count; i++) {
      v.fromBufferAttribute(pa, i).applyMatrix4(mat).toArray(pos, i * 3);
      v.fromBufferAttribute(na, i).applyMatrix3(nm).normalize().toArray(nrm, i * 3);
      if (uv) { uv[i * 2] = ua.getX(i); uv[i * 2 + 1] = ua.getY(i); }
    }
    found = { pos, nrm, uv, index: g.index.array };
  });
  return found;
}

// A float texture of SIM * SIM texels, four numbers each.
function simTexture(data) {
  const t = new DataTexture(data, SIM, SIM, RGBAFormat, FloatType);
  t.needsUpdate = true;
  return t;
}

// The particles of the mask m (its model), coloured as material (the mask's live colour) and lit by env (its studio);
// null if the graphics card cannot run them (then the mask is drawn by build as it is).
function particles(m, material, camera, env) {
  const baked = bake(m);
  if (!baked || !env) return null;
  const r = shared.r;
  const smp = sample(baked.pos, baked.nrm, baked.uv, baked.index, GRAINS);
  const b = bounds(smp.p);
  const plan = schedule(smp.p, b);
  const home = new Float32Array(GRAINS * 4);
  const nrm = new Float32Array(GRAINS * 4);
  const seed = new Float32Array(GRAINS);
  const ref = new Float32Array(GRAINS * 2);
  for (let i = 0; i < GRAINS; i++) {
    home.set(smp.p.subarray(i * 3, i * 3 + 3), i * 4); home[i * 4 + 3] = Math.random();
    nrm.set(smp.q.subarray(i * 3, i * 3 + 3), i * 4); nrm[i * 4 + 3] = Math.random();
    seed[i] = Math.random();
    ref[i * 2] = ((i % SIM) + 0.5) / SIM;
    ref[i * 2 + 1] = (Math.floor(i / SIM) + 0.5) / SIM;
  }

  /* -------- the simulation */
  const gpu = new GPUComputationRenderer(SIM, SIM, r);
  if (!r.extensions.has('EXT_color_buffer_float')) gpu.setDataType(HalfFloatType);
  const velVar = gpu.addVariable('textureVelocity', SIM_VEL, gpu.createTexture());
  const posVar = gpu.addVariable('texturePosition', SIM_POS, gpu.createTexture());
  gpu.setVariableDependencies(velVar, [velVar, posVar]);
  gpu.setVariableDependencies(posVar, [velVar, posVar]);
  const tHome = simTexture(home);
  const tNrm = simTexture(nrm);
  const tSw = simTexture(plan);
  const vu = velVar.material.uniforms;
  const pu = posVar.material.uniforms;
  for (const u of [vu, pu]) Object.assign(u, { tHome: { value: tHome }, tNrm: { value: tNrm }, tSw: { value: tSw }, uDt: { value: 0 }, uH: { value: b.H }, uSwT: { value: -1 }, uFloor: { value: b.floor } });
  Object.assign(vu, { uTime: { value: 0 }, uSwDt: { value: 0 }, uHit: { value: 0 }, uA: { value: new Vector3() }, uB: { value: new Vector3() }, uDir: { value: new Vector3() }, uVel: { value: new Vector3() }, uSp: { value: 0 }, uR: { value: b.H * 0.11 } });
  if (gpu.init() !== null) return null;

  /* -------- the drawing: the grains, and the spray's glow over them */
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(smp.p, 3));
  geo.setAttribute('normal', new BufferAttribute(smp.q, 3));
  geo.setAttribute('ref', new BufferAttribute(ref, 2));
  geo.setAttribute('auv', new BufferAttribute(smp.uv, 2));
  geo.setAttribute('seed', new BufferAttribute(seed, 1));
  const mip = Math.log2(env.image.height) - 2;
  const defines = {
    ENVMAP_TYPE_CUBE_UV: '',
    CUBEUV_TEXEL_WIDTH: String(1 / (3 * Math.max(Math.pow(2, mip), 7 * 16))),
    CUBEUV_TEXEL_HEIGHT: String(1 / env.image.height),
    CUBEUV_MAX_MIP: `${mip}.0`
  };
  const uniforms = {
    tPos: { value: null }, tVel: { value: null }, tSw: { value: tSw }, uPx: { value: 2 }, uH: { value: b.H }, uSwT: { value: -1 }, uGlow: { value: 0 },
    uOld: { value: new Color().copy(material.color) }, uNew: { value: material.color }, uMetal: { value: material.metalness }, uRough: { value: material.roughness },
    uAo: { value: material.aoMap ? 1 : 0 }, uTime: { value: 0 }, envMap: { value: env }, aoMap: { value: material.aoMap }
  };
  const dots = new Points(geo, new ShaderMaterial({ uniforms, defines, vertexShader: GRAIN_VERT, fragmentShader: GRAIN_FRAG }));
  const glowUniforms = { ...uniforms, uGlow: { value: 1 } };
  const glow = new Points(geo, new ShaderMaterial({ uniforms: glowUniforms, vertexShader: GRAIN_VERT, fragmentShader: GLOW_FRAG, blending: AdditiveBlending, transparent: true, depthWrite: false }));
  dots.frustumCulled = glow.frustumCulled = false;
  glow.renderOrder = 1;
  // The model's surface is never drawn: only its grains are.
  m.traverse((x) => { if (x.isMesh) x.visible = false; });
  m.add(dots, glow);

  let m0 = GRAINS;     // how many are drawn
  let sw = false;      // a change of colour is running
  let swT = -1;
  let queued = null;
  let clock = 0;
  let hits = 0;
  let view = { h: 1, tan: 0.2 };
  const watch = [];
  let seen = 0;
  let cost = 0;
  let held = false;
  const o = new Vector3();
  const d = new Vector3();
  const inv = new Matrix4();
  const pv = new Vector3();
  const c3 = new Vector3(...b.c);
  // A point on the pointer's ray at (px, py), at the mask's depth, in the model's own space; d is left as the ray.
  const at = (px, py, rect, out) => {
    d.set(((px - rect.left) / rect.width) * 2 - 1, -(((py - rect.top) / rect.height) * 2 - 1), 0.5).unproject(camera).sub(camera.position).normalize();
    o.copy(camera.position).applyMatrix4(inv);
    d.transformDirection(inv);
    return out.copy(d).multiplyScalar(pv.copy(c3).sub(o).dot(d)).add(o);
  };
  const api = {
    // How many grains are drawn; a grain grows with the fewer there are, so the mask stays solid.
    count(n) { m0 = Math.max(1, Math.min(GRAINS, Math.round(n))); geo.setDrawRange(0, m0); api.size(); },
    size() { uniforms.uPx.value = (COVER * b.H / Math.sqrt(m0)) * view.h / (2 * view.tan * CAMERA.z); },
    view(h, tan) { view = { h, tan }; api.size(); },
    busy: () => sw,
    // A count set from outside (the site's checks) is kept: the mask stops choosing its own.
    hold() { held = true; },
    // Whether the pointer (a mouse or pen anywhere on the page, a finger while it presses) is over the mask.
    near(el) {
      if (!punch.on) return false;
      const rr = el.getBoundingClientRect();
      const pad = rr.width * 0.06;
      return punch.x > rr.left - pad && punch.x < rr.right + pad && punch.y > rr.top - pad && punch.y < rr.bottom + pad;
    },
    // The change of colour: the grains fall, turn to the colour `change` sets, and rise.
    scatter(name, change) {
      if (sw) { queued = { name, change }; return; }
      sw = true;
      swT = 0;
      uniforms.uOld.value.copy(material.color);
      change(name);   // the mask's colour is the new one from now on: the grains turn to it from the floor up
    },
    // One step of the simulation (none while still). Returns whether it is moving.
    step(dt, still, el, canvas, now) {
      if (still) return false;
      clock += dt;
      if (sw) swT += dt;
      if (sw && swT > SWITCH_LEN) { sw = false; swT = -1; uniforms.uOld.value.copy(material.color); }
      vu.uHit.value = 0;
      // Every move since the last frame, as one stretch of path, so a fast swipe (or a slow frame) misses nothing.
      if ((punch.fx !== punch.x || punch.fy !== punch.y || now - punch.at < 40) && api.near(el)) {
        const rect = canvas.getBoundingClientRect();
        camera.updateMatrixWorld();
        dots.updateWorldMatrix(true, false);
        inv.copy(dots.matrixWorld).invert();
        const scale = dots.matrixWorld.getMaxScaleOnAxis();
        const k = (2 * view.tan * CAMERA.z) / rect.height;   // pixels to the camera's world at the mask
        const from = { x: punch.fx, y: punch.fy };
        at(from.x, from.y, rect, vu.uA.value);
        at(punch.x, punch.y, rect, vu.uB.value);
        vu.uDir.value.copy(d);
        pv.set(punch.vx * k, -punch.vy * k, 0);
        const len = pv.length();
        pv.transformDirection(inv).multiplyScalar(len / scale);
        vu.uVel.value.copy(pv);
        vu.uSp.value = len / scale / b.H;
        // A finger is wider than a pointer.
        vu.uR.value = b.H * 0.11 * (COARSE ? 1.5 : 1);
        vu.uHit.value = 1;
        hits++;
        punch.fx = punch.x; punch.fy = punch.y;
      }
      for (const u of [vu, pu]) { u.uDt.value = dt; u.uSwT.value = swT; }
      vu.uTime.value = clock;
      vu.uSwDt.value = dt;
      gpu.compute();
      if (!sw && queued) { const q = queued; queued = null; api.scatter(q.name, q.change); }
      return true;
    },
    // Before a draw: the grains read the simulation's latest textures, and wear the mask's colour and finish.
    sync() {
      uniforms.tPos.value = gpu.getCurrentRenderTarget(posVar).texture;
      uniforms.tVel.value = gpu.getCurrentRenderTarget(velVar).texture;
      uniforms.uSwT.value = swT;
      uniforms.uTime.value = clock;
      uniforms.uMetal.value = material.metalness;
      uniforms.uRough.value = material.roughness;
      if (!sw) uniforms.uOld.value.copy(material.color);
    },
    // After a draw: how long the frame took. A mask that is slower than a modest PC should be draws fewer grains.
    time(ms) {
      cost = ms;
      if (held || ++seen <= WARM_UP) return;
      watch.push(ms);
      if (watch.length < WATCH) return;
      const over = watch.splice(0).sort((x, y) => x - y)[WATCH >> 1] / FRAME_MS;
      if (over > 1 && m0 > GRAINS_MIN) api.count(Math.max(GRAINS_MIN, (m0 / over) * 0.9));
    },
    // For the site's checks: the grains read back from the graphics card (slow; never on a frame of its own).
    info() {
      let away = 0;
      let active = 0;
      let hot = 0;   // just struck by the pointer (its heat near 1 or waiting above it)
      try {
        const read = (v) => {
          const rt = gpu.getCurrentRenderTarget(v);
          const half = rt.texture.type === HalfFloatType;
          const buf = half ? new Uint16Array(GRAINS * 4) : new Float32Array(GRAINS * 4);
          r.readRenderTargetPixels(rt, 0, 0, SIM, SIM, buf);
          return half ? Float32Array.from(buf, (x) => DataUtils.fromHalfFloat(x)) : buf;
        };
        const p = read(posVar);
        const v = read(velVar);
        for (let i = 0; i < m0; i++) {
          const dd = Math.hypot(p[i * 4], p[i * 4 + 1], p[i * 4 + 2]);
          if (dd > 0.03 * b.H) away++;
          if (dd > 0 || v[i * 4 + 3] > 0 || v[i * 4] || v[i * 4 + 1] || v[i * 4 + 2]) active++;
          if (v[i * 4 + 3] > 0.8) hot++;
        }
      } catch { away = active = hot = null; }
      return { n: m0, max: GRAINS, lastMs: Math.round(cost * 100) / 100, active, away, hot, hits, switching: sw, T: Math.max(0, swT) };
    }
  };
  hearPunch();
  api.count(GRAINS);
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
let ticks = 0;   // frames the masks ran (for the site's checks)
function tick(now) {
  raf = 0;
  ticks++;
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
  let pts = null;   // the particles of a mask with data-points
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
    if (el.hasAttribute('data-points')) { try { pts = particles(m, material, camera, env); } catch { pts = null; } }
    // Without particles (a graphics card that cannot run them) a plate keeps its still picture rather than show a plain model.
    if (el.hasAttribute('data-points') && !pts) return null;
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

  let stepAt = 0;
  let live = false;
  let floatT = 0;   // a mask of particles: how long it has floated
  const draw = () => {
    fit(w, h);
    if (pts) pts.sync();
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
    if (pts) pts.time(performance.now() - stepAt);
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
      if (spinning) floatT += dt;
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
      const t = pts ? floatT : (now - t0) / 1000;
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
      pivot.rotation.set(d.x, d.y + (spinning ? (floatT / SPIN_S) * Math.PI * 2 : 0), d.z);
      pivot.position.y = frame.y + d.lift;
      }
      if (riseFrom) {
        const u = Math.min(1, (now - riseFrom) / RISE_MS);
        const left = Math.pow(1 - u, 3);
        pivot.rotation.y += RISE_TURN * left;
        pivot.position.y -= RISE_LIFT * left;
        if (u >= 1) riseFrom = 0;
      }
      live = pts ? pts.step(dt, reduced(), el, canvas, now) : false;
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
      const idle = !moving && !anim && !riseFrom && !live && fallP === fallTo;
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
  state: (el) => ({ resting: performance.now() > awakeUntil, ticks, masks: [...all].filter((m) => !el || m.el === el).map((m) => ({ kind: m.el.dataset.mask3d, draws: m.draws, onScreen: m.onScreen(), points: m.points(), pose: m.pose && m.pose() })) })
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
