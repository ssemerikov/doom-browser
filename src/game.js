/* HELLGRID -- a Doom-like FPS in one self-contained HTML file.
 *
 * Everything is procedural: textures are drawn with canvas 2D, sprites are
 * char-map pixel art, sound is WebAudio synthesis. No external files, no
 * network, no copyrighted content.
 *
 * Controls: WASD move, mouse look (click to capture), arrows/Q-E turn,
 *           click/space fire, 1-4 weapons, E use, Shift run, M mute,
 *           Esc pause, ` debug.
 */
(function () {
'use strict';

/* =====================================================================
   [00] BOOT GUARD
   ===================================================================== */

var bootErrors = [];

function fatal(msg) {
  bootErrors.push(String(msg));
  var o = document.getElementById('overlay');
  if (o) {
    o.classList.remove('hidden');
    o.innerHTML = '<h1>SIGNAL LOST</h1><h2>' + String(msg).replace(/[<>&]/g, '') +
      '</h2><p>three.js failed to initialise.</p>';
  }
  window.__ready = true;          // let the harness fail loudly, not hang
  window.__bootError = String(msg);
}

window.onerror = function (m) { bootErrors.push(String(m)); };
window.addEventListener('unhandledrejection', function (e) {
  bootErrors.push(String(e.reason));
});

if (!window.THREE) { fatal('THREE missing'); return; }
var T = window.THREE;

/* =====================================================================
   [01] UTIL
   ===================================================================== */

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

/* =====================================================================
   [11] RENDER  (M0 scaffold -- replaced by the real renderer in M1)
   ===================================================================== */

var canvas = document.getElementById('gl');
var renderer, scene, camera;

function initRenderer() {
  renderer = new T.WebGLRenderer({
    canvas: canvas,
    antialias: false,             // SwiftShader pays for every sample
    powerPreference: 'high-performance'
  });
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x0a0608, 1);
  renderer.outputEncoding = T.sRGBEncoding;

  scene = new T.Scene();
  scene.fog = new T.Fog(0x0a0608, 8, 34);

  camera = new T.PerspectiveCamera(64, 1, 0.05, 60);
  camera.rotation.order = 'YXZ';
  camera.position.set(0, 0.62, 3);

  scene.add(new T.AmbientLight(0x404050, 1.0));
  var key = new T.DirectionalLight(0xffddcc, 0.9);
  key.position.set(0.4, 1, 0.6);
  scene.add(key);
}

function onResize() {
  var w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // three's fov is VERTICAL; tune the horizontal FOV and derive it.
  var hfov = 90 * Math.PI / 180;
  camera.fov = 2 * Math.atan(Math.tan(hfov / 2) / camera.aspect) * 180 / Math.PI;
  camera.updateProjectionMatrix();
}

/* =====================================================================
   [03] TEXTURES
   ===================================================================== */

function makeTex(size, draw) {
  var c = document.createElement('canvas');
  c.width = c.height = size;
  var g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  draw(g, size);
  var t = new T.CanvasTexture(c);
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.magFilter = T.NearestFilter;                // pixel-crisp up close
  t.minFilter = T.LinearMipmapLinearFilter;      // kills distance shimmer
  t.generateMipmaps = true;
  t.encoding = T.sRGBEncoding;
  return t;
}

/* per-pixel seeded noise -- the base every wall texture is built on */
function noiseFill(g, size, rgb, amount, seed) {
  var img = g.createImageData(size, size);
  var rnd = mulberry32(seed);
  for (var i = 0; i < size * size; i++) {
    var n = 1 + (rnd() - 0.5) * amount;
    img.data[i * 4] = clamp(rgb[0] * n, 0, 255);
    img.data[i * 4 + 1] = clamp(rgb[1] * n, 0, 255);
    img.data[i * 4 + 2] = clamp(rgb[2] * n, 0, 255);
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

/* =====================================================================
   [02] RNG -- mulberry32, deterministic per level so maps reproduce
   ===================================================================== */

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* M0 proof-of-life: a lit, textured, rotating box + floor.
   Exercises CanvasTexture upload in SwiftShader. Deleted in M1. */
var probe;
function initProbe() {
  var tex = makeTex(64, function (g, s) {
    noiseFill(g, s, [180, 60, 40], 0.9, 1234);
    g.strokeStyle = 'rgba(0,0,0,0.6)';
    g.lineWidth = 2;
    for (var y = 0; y < s; y += 16) { g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke(); }
  });
  probe = new T.Mesh(
    new T.BoxGeometry(1, 1, 1),
    new T.MeshLambertMaterial({ map: tex })
  );
  probe.position.set(0, 0.62, 0);
  scene.add(probe);

  var floorTex = makeTex(64, function (g, s) { noiseFill(g, s, [70, 70, 80], 0.8, 99); });
  floorTex.repeat.set(20, 20);
  var floor = new T.Mesh(
    new T.PlaneGeometry(20, 20).rotateX(-Math.PI / 2),
    new T.MeshLambertMaterial({ map: floorTex })
  );
  floor.position.y = 0;
  scene.add(floor);
}

/* =====================================================================
   [15] LOOP
   ===================================================================== */

var frames = 0, firstFrameDone = false;

function frame(now) {
  requestAnimationFrame(frame);
  if (probe) { probe.rotation.y += 0.01; probe.rotation.x += 0.006; }
  renderer.render(scene, camera);
  frames++;
  if (!firstFrameDone) {
    firstFrameDone = true;
    window.__ready = true;        // set ONLY after a successful render
  }
}

/* =====================================================================
   [16] BOOT
   ===================================================================== */

function init() {
  try {
    initRenderer();
  } catch (e) {
    fatal('WebGL unavailable: ' + e.message);
    return;
  }
  onResize();
  initProbe();
  window.addEventListener('resize', onResize);
  requestAnimationFrame(frame);
}

init();

/* =====================================================================
   DEBUG HOOK -- always on. Turns every awkward test into a one-liner.
   ===================================================================== */

window.__game = {
  get ready() { return !!firstFrameDone; },
  get errors() { return bootErrors.slice(); },
  info: {
    get frames() { return frames; },
    get drawCalls() { return renderer ? renderer.info.render.calls : -1; },
    get geometries() { return renderer ? renderer.info.memory.geometries : -1; },
    get textures() { return renderer ? renderer.info.memory.textures : -1; }
  },
  debug: {
    grabPixels: function () {
      // render() + readPixels in the SAME synchronous task, so the drawing
      // buffer has not been swapped/cleared yet -- works without
      // preserveDrawingBuffer.
      renderer.render(scene, camera);
      var gl = renderer.getContext();
      var w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      var px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      var seen = {}, unique = 0, sum = 0, sumSq = 0, n = w * h;
      for (var i = 0; i < n; i++) {
        var r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
        seen[(r << 16) | (g << 8) | b] = 1;
        var lum = 0.299 * r + 0.587 * g + 0.114 * b;
        sum += lum; sumSq += lum * lum;
      }
      for (var k in seen) unique++;
      var mean = sum / n;
      return {
        w: w, h: h, unique: unique, mean: mean,
        stddev: Math.sqrt(Math.max(0, sumSq / n - mean * mean))
      };
    }
  }
};

})();