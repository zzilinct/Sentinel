/*
 * The face behind the mask. A painted portrait; under the pointer a soft liquid blob paints the mask of Sentinel's
 * first teaser over the face, and the mask carries a few holographic touches (a glint that follows the tilt, fine
 * scan lines, a lit edge) in the chosen accent.
 *
 *   Liquid      the pointer stamps a low-resolution field (Field, below): the stamp stretches along the way the
 *               pointer travels, and the field drains in about two seconds. A fragment shader thresholds it with a
 *               little noise, so the edge pinches like a liquid, and lenses the painting a few pixels along the edge.
 *   Holographic only where the mask is shown: a glint band that slides with the pointer's tilt, scan lines three
 *               pixels apart, and a lit rim on the mask's own edge. All of it is the accent colour (--gold-rgb).
 *   Touch       a drag paints, a tap stamps one blob; the vertical swipe still scrolls the page.
 *   Keyboard    the button paints the mask on (a brush pass from forehead to chin) and off again. It is the way
 *               in for a keyboard, a screen reader and calm motion, where it swaps the picture and nothing moves.
 *   Rest        no frame runs unless something moves: off screen, in a hidden tab, with the field drained and the
 *               tilt settled, the loop stops. Under Calm or Off (data-motion) there is no WebGL at all.
 *
 * WebGL 1, one quad, three textures and the field. The pure part (Field) is exported for tests/reveal.test.js.
 */
(function (root) {
  'use strict';

  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };

  /** The liquid: a w x h grid of 0..1 values. Stamp it, let it drain, ask how much is left. */
  function Field(w, h, tau) {
    this.w = w; this.h = h; this.tau = tau; this.v = new Float32Array(w * h);
  }
  // One stamp at (x, y) in 0..1 of the picture's width and height; r is its radius as a fraction of the width, and
  // (sx, sy) stretches it along the pointer's way (cells in the unit of r), so a fast pointer smears.
  Field.prototype.stamp = function (x, y, r, dx, dy, k) {
    var w = this.w, h = this.h, v = this.v, cx = x * w, cy = y * h, rr = r * w;
    var sp = Math.hypot(dx, dy), ux = sp ? dx / sp : 1, uy = sp ? dy / sp : 0;
    var long = rr * (1 + clamp(sp * 14, 0, 1.1)), short = rr * (1 - clamp(sp * 6, 0, 0.3));
    var ext = Math.ceil(long) + 1;
    for (var j = Math.max(0, Math.floor(cy) - ext); j <= Math.min(h - 1, Math.floor(cy) + ext); j++) {
      for (var i = Math.max(0, Math.floor(cx) - ext); i <= Math.min(w - 1, Math.floor(cx) + ext); i++) {
        var px = i + 0.5 - cx, py = j + 0.5 - cy;
        var a = (px * ux + py * uy) / long, b = (-px * uy + py * ux) / short;
        var d = a * a + b * b;
        if (d >= 1) continue;
        var f = (1 - d); f *= f;
        var n = v[j * w + i] + f * k;
        v[j * w + i] = n > 1.3 ? 1.3 : n;
      }
    }
  };
  // The pointer moved from (x0, y0) to (x1, y1): stamps along the way, a little under a radius apart.
  Field.prototype.drag = function (x0, y0, x1, y1, r, k) {
    var len = Math.hypot((x1 - x0) * this.w, (y1 - y0) * this.h), n = Math.max(1, Math.ceil(len / (r * this.w * 0.5)));
    for (var s = 1; s <= n; s++) this.stamp(x0 + (x1 - x0) * s / n, y0 + (y1 - y0) * s / n, r, x1 - x0, y1 - y0, k * 0.55);
  };
  Field.prototype.drain = function (dt) {
    var f = Math.exp(-dt / this.tau), v = this.v, left = 0;
    for (var i = 0; i < v.length; i++) { var n = v[i] * f; if (n < 0.004) n = 0; v[i] = n; left += n; }
    return left;
  };
  Field.prototype.mass = function () { var s = 0; for (var i = 0; i < this.v.length; i++) s += this.v[i]; return s; };

  var api = { Field: Field };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  /* ------------------------------------------------------------------- page */

  var host = document.querySelector('[data-reveal-paint]');
  if (!host) return;
  var plane = host.querySelector('.reveal__plane');   // never tilted, so the pointer's place is true
  var frame = plane.querySelector('.reveal__frame');
  var canvas = frame.querySelector('canvas');
  var img = frame.querySelector('img');
  var btn = document.querySelector('[data-reveal-toggle]');
  var rootEl = document.documentElement;
  var base = img.getAttribute('src').replace(/[^/]*$/, '');
  var SRC = { a: base + 'painting.webp', b: base + 'painting-masked.webp', m: base + 'mask-alpha.webp' };
  var BOX = { x0: 0.36, x1: 0.52, y0: 0.25, y1: 0.44 };       // where the mask sits, in 0..1 of the picture
  var FW = 112, FH = 138;
  var field = new Field(FW, FH, 0.9);
  var reduced = rootEl.dataset.motion !== 'full';
  var held = false, sweep = 0, sweepTo = 0;                      // the button: 0 is bare, 1 is fully masked
  var seen = false, gl = null, prog = null, tex = {}, U = {}, loaded = false, started = false;
  var raf = 0, last = 0, clock = 0, frames = 0, drawn = 0;
  var ptr = null, prev = null, tilt = [0, 0], tiltTo = [0, 0], tiltCss = [0, 0];
  var sheenOn = 1, costs = [], gaps = [];
  var scale = 1, slow = 0, touched = false, tease = -1;
  var col = [0.82, 0.67, 0.39];

  function readColour() {
    var s = getComputedStyle(rootEl).getPropertyValue('--gold-rgb').trim().split(/\s+/).map(Number);
    if (s.length === 3 && s.every(isFinite)) col = [s[0] / 255, s[1] / 255, s[2] / 255];
  }

  /* --------------------------------------------------------------- WebGL */

  var VS = 'attribute vec2 p;varying vec2 uv;void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}';
  var FS = [
    'precision mediump float;varying vec2 uv;',
    'uniform sampler2D tA,tB,tM,tF;uniform vec2 e;uniform float uSw,uT,uH,uS;uniform vec3 uC;uniform vec2 uTilt;',
    'vec3 rot(vec3 c,float a){vec3 k=vec3(.57735);return c*cos(a)+cross(k,c)*sin(a)+k*dot(k,c)*(1.-cos(a));}',
    'float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}',
    'float nz(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}',
    'void main(){',
    ' vec2 st=vec2(uv.x,1.-uv.y);',
    ' float f=texture2D(tF,st).r;',
    ' vec2 g=vec2(texture2D(tF,st+vec2(e.x,0.)).r-texture2D(tF,st-vec2(e.x,0.)).r,texture2D(tF,st+vec2(0.,e.y)).r-texture2D(tF,st-vec2(0.,e.y)).r);',
    ' vec2 q=st-g*.012;',
    ' float n=nz(st*18.+uT*.35)-.5;',
    ' float v=f+n*.16*smoothstep(.1,.6,f);',
    ' float m=smoothstep(.36,.46,v);',
    // the brush pass of the button: from the forehead down, with a ragged front
    ' float s=(st.y-.24)/.2+n*.35;',
    ' m=max(m,smoothstep(0.,.18,uSw*1.45-s)*step(.02,uSw));',
    ' vec3 a=texture2D(tA,q).rgb,b=texture2D(tB,q).rgb;',
    ' vec3 c=mix(a,b,m);',
    ' float rim=smoothstep(.3,.4,v)*(1.-smoothstep(.42,.6,v));',
    ' c+=uC*rim*.26;',
    ' float ma=texture2D(tM,st).a*m;',
    ' vec2 ee=vec2(.0035,.0029);float ea=length(vec2(texture2D(tM,st+vec2(ee.x,0.)).a-texture2D(tM,st-vec2(ee.x,0.)).a,texture2D(tM,st+vec2(0.,ee.y)).a-texture2D(tM,st-vec2(0.,ee.y)).a));',
    // a thin sheen band that slides with the tilt, its hue turning a little (about 30 degrees) around the accent; mixed in, not
    // added, because added light vanishes on the white mask
    ' float ph=dot(st,vec2(.82,.57))/.019+uTilt.x*1.9+uTilt.y*1.2;',
    ' float d=abs(fract(ph/6.2832)-.5)*2.;',
    ' float band=1.-smoothstep(0.,.2,d),soft=1.-smoothstep(0.,.5,d);',
    ' vec3 cH=clamp(rot(uC,sin(ph*.5)*.22+uTilt.x*.12),0.,1.);',
    ' vec3 hot=mix(cH,vec3(1.),.12);',
    ' c=mix(c,hot,clamp(band*.5+soft*.12,0.,1.)*ma*uS);',
    // scan lines: one dark line in three pixels
    ' float lines=smoothstep(.55,.75,fract(st.y*uH/3.));',
    ' c*=1.-.2*lines*ma*uS;',
    ' c+=uC*ea*m*(.6+.2*sin(uT*1.3))*.55*uS;',
    ' gl_FragColor=vec4(c,1.);',
    '}'
  ].join('\n');

  function shader(type, src) {
    var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function texture(unit, source, linear) {
    var t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return t;
  }
  var bytes = new Uint8Array(FW * FH);

  function initGL() {
    try {
      gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
      if (!gl) return false;
      prog = gl.createProgram();
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);
      var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      ['tA', 'tB', 'tM', 'tF', 'e', 'uSw', 'uT', 'uH', 'uS', 'uC', 'uTilt'].forEach(function (k) { U[k] = gl.getUniformLocation(prog, k); });
      gl.uniform1i(U.tA, 0); gl.uniform1i(U.tB, 1); gl.uniform1i(U.tM, 2); gl.uniform1i(U.tF, 3);
      gl.uniform2f(U.e, 1 / FW, 1 / FH);
      canvas.addEventListener('webglcontextlost', function (ev) { ev.preventDefault(); gl = null; loaded = false; fallback(); });
      return true;
    } catch (err) { gl = null; return false; }
  }

  function load() {
    if (started) return;
    started = true;
    var left = 3, imgs = {};
    function done() {
      if (--left) return;
      if (!initGL()) { fallback(); return; }
      tex.a = texture(0, imgs.a, true); tex.b = texture(1, imgs.b, true); tex.m = texture(2, imgs.m, true);
      tex.f = texture(3, null, true);
      gl.activeTexture(gl.TEXTURE3); gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, FW, FH, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, bytes);
      loaded = true;
      readColour(); size();
      if (!reduced) { canvas.hidden = false; frame.classList.add('is-live'); }
      draw();
      if (!reduced && !touched) tease = 0;
      wake();
    }
    Object.keys(SRC).forEach(function (k) {
      var im = new Image(); im.decoding = 'async';
      im.onload = done; im.onerror = function () { left = 99; fallback(); };
      im.src = SRC[k]; imgs[k] = im;
    });
  }

  function size() {
    var r = plane.getBoundingClientRect(); if (!r.width) return;
    var s = Math.min(window.devicePixelRatio || 1, 1.5) * scale;
    var w = Math.round(r.width * s), h = Math.round(r.height * s);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl && gl.viewport(0, 0, w, h); }
  }

  function draw() {
    if (!gl || !loaded) return;
    for (var i = 0; i < bytes.length; i++) { var q = field.v[i] * 255; bytes[i] = q > 255 ? 255 : q; }
    gl.activeTexture(gl.TEXTURE3);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, FW, FH, gl.LUMINANCE, gl.UNSIGNED_BYTE, bytes);
    gl.uniform1f(U.uSw, sweep); gl.uniform1f(U.uT, clock); gl.uniform1f(U.uH, plane.clientHeight); gl.uniform1f(U.uS, sheenOn);
    gl.uniform3f(U.uC, col[0], col[1], col[2]); gl.uniform2f(U.uTilt, tilt[0], tilt[1]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    drawn++;
  }

  /* --------------------------------------------------------------- the loop */

  function running() { return seen && !document.hidden && !reduced && loaded; }
  function settled() { return tease < 0 && !field.mass() && sweep === sweepTo && Math.abs(tilt[0] - tiltTo[0]) + Math.abs(tilt[1] - tiltTo[1]) < 0.002; }

  function tick(now) {
    raf = 0;
    if (!running()) { last = 0; return; }
    var t0 = performance.now();
    var dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
    if (last) { gaps.push(now - last); if (gaps.length > 300) gaps.shift(); }
    last = now; clock += dt; frames++;
    // The governor: if the machine cannot hold 40 frames a second, the picture is drawn a third smaller, once.
    if (scale === 1 && frames > 20) { slow += dt > 0.025 ? 1 : -1; slow = clamp(slow, 0, 40); if (slow >= 40) { scale = 0.67; size(); } }
    if (tease >= 0) {                                              // one brush pass, the first time, for whoever has no pointer
      tease += dt;
      var u = tease / 2.4, px = 0.44 + 0.07 * Math.sin(u * 7.0), py = 0.2 + 0.26 * u;
      if (u >= 1) tease = -1;
      else { var p0 = prev || [px, py]; field.drag(p0[0], p0[1], px, py, 0.06, 0.9); prev = [px, py]; }
      if (tease < 0) prev = null;
    }
    field.drain(dt);
    sweep += (sweepTo - sweep) * (1 - Math.exp(-dt / 0.35)); if (Math.abs(sweepTo - sweep) < 0.002) sweep = sweepTo;
    tilt[0] += (tiltTo[0] - tilt[0]) * (1 - Math.exp(-dt / 0.18)); tilt[1] += (tiltTo[1] - tilt[1]) * (1 - Math.exp(-dt / 0.18));
    if (Math.abs(tilt[0] - tiltTo[0]) < 0.001) tilt[0] = tiltTo[0];
    if (Math.abs(tilt[1] - tiltTo[1]) < 0.001) tilt[1] = tiltTo[1];
    if (Math.abs(tiltCss[0] - tilt[0]) + Math.abs(tiltCss[1] - tilt[1]) > 0.002) {
      tiltCss = [tilt[0], tilt[1]];
      frame.style.transform = 'perspective(1100px) rotateX(' + (-tilt[1] * 2.2).toFixed(2) + 'deg) rotateY(' + (tilt[0] * 2.6).toFixed(2) + 'deg)';
    }
    draw();
    costs.push(performance.now() - t0); if (costs.length > 300) costs.shift();
    if (!settled()) raf = requestAnimationFrame(tick);
  }
  function wake() { if (!raf && running()) raf = requestAnimationFrame(tick); }

  /* ------------------------------------------------------------ the pointer */

  function at(ev) {
    var r = plane.getBoundingClientRect();
    return [clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)];
  }
  function aim(p) { tiltTo = [p[0] * 2 - 1, p[1] * 2 - 1]; }
  host.addEventListener('pointermove', function (ev) {
    if (reduced || !loaded) return;
    touched = true; tease = -1;
    var p = at(ev); aim(p);
    var from = ptr || p;
    field.drag(from[0], from[1], p[0], p[1], ev.pointerType === 'touch' ? 0.1 : 0.07, 1);
    ptr = p; wake();
  });
  host.addEventListener('pointerdown', function (ev) {
    if (reduced || !loaded) return;
    touched = true; tease = -1;
    var p = at(ev); aim(p); field.stamp(p[0], p[1], 0.11, 0, 0, 1.2); ptr = p; wake();
  });
  function leave() { ptr = null; prev = null; tiltTo = [0, 0]; wake(); }
  host.addEventListener('pointerleave', leave);
  host.addEventListener('pointercancel', leave);
  host.addEventListener('pointerup', function (ev) { if (ev.pointerType === 'touch') leave(); });

  /* ------------------------------------------------------- the button, calm */

  function fallback() {                                            // no WebGL, or calm motion: the picture swaps
    loaded = false; canvas.hidden = true; frame.classList.remove('is-live');
    img.src = held ? SRC.b : SRC.a;
  }
  function press() {
    held = !held;
    btn.setAttribute('aria-pressed', String(held));
    btn.textContent = held ? 'Take the mask off' : 'Show the mask';
    sweepTo = held ? 1 : 0; touched = true; tease = -1;
    if (reduced || !loaded) fallback(); else wake();
  }
  if (btn) btn.addEventListener('click', press);

  /* --------------------------------------------------------------- the rest */

  new IntersectionObserver(function (es) {
    seen = es[es.length - 1].isIntersecting;
    if (seen && !started && !reduced) load();
    if (seen) wake();
  }, { rootMargin: '600px 0px', threshold: 0 }).observe(host);
  document.addEventListener('visibilitychange', wake);
  new ResizeObserver(function () { size(); draw(); }).observe(plane);
  new MutationObserver(function () { readColour(); if (seen) draw(); }).observe(rootEl, { attributes: true, attributeFilter: ['data-accent', 'data-theme', 'style'] });
  document.addEventListener('sentinel:motion', function () {
    reduced = rootEl.dataset.motion !== 'full';
    if (reduced) { cancelAnimationFrame(raf); raf = 0; frame.style.transform = ''; fallback(); }
    else { img.src = SRC.a; started = false; loaded = false; load(); }
  });

  // What the checks look at: the numbers, and a read of the pixels over the mask (a fresh draw, so it can be read).
  root.SentinelReveal = {
    state: function () { return { reduced: reduced, live: loaded, frames: frames, drawn: drawn, running: Boolean(raf), mass: field.mass(), held: held, sweep: sweep, tease: tease, colour: col.map(function (c) { return Math.round(c * 255); }) }; },
    // plain: the same pixels without the sheen, scan lines and lit edge, to tell what the touches add
    probe: function (plain) {
      if (!gl || !loaded) return null;
      sheenOn = plain ? 0 : 1; draw(); 
      var W = canvas.width, H = canvas.height, out = [], px = new Uint8Array(4);
      for (var j = 0; j < 8; j++) for (var i = 0; i < 8; i++) {
        var x = Math.round((BOX.x0 + (BOX.x1 - BOX.x0) * (i + 0.5) / 8) * W), y = Math.round((1 - (BOX.y0 + (BOX.y1 - BOX.y0) * (j + 0.5) / 8)) * H);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); out.push(px[0], px[1], px[2]);
      }
      sheenOn = 1; draw();                                       // what is on screen is the full picture again
      return out;
    },
    // The cost of a frame (the loop's own work, in ms, the draw call included) and the gap between frames, since the last reset.
    cost: function (reset) {
      var q = function (a, p) { var b = a.slice().sort(function (x, y) { return x - y; }); return b.length ? +b[Math.min(b.length - 1, Math.floor(b.length * p))].toFixed(2) : 0; };
      var r = { n: costs.length, median: q(costs, 0.5), p95: q(costs, 0.95), gapMedian: q(gaps, 0.5), gapP95: q(gaps, 0.95) };
      if (reset) { costs = []; gaps = []; }
      return r;
    },
    // Where to point to stir the mask (page pixels), for the checks.
    face: function () { var r = plane.getBoundingClientRect(); return { x: r.left + r.width * (BOX.x0 + BOX.x1) / 2, y: r.top + r.height * (BOX.y0 + BOX.y1) / 2, w: r.width * (BOX.x1 - BOX.x0), h: r.height * (BOX.y1 - BOX.y0) }; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
