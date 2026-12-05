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

// Looked up here rather than in [11]: later top-level statements (input
// handlers) run during script evaluation, before [11] is reached.
var canvas = document.getElementById('gl');

/* =====================================================================
   [01] UTIL
   ===================================================================== */

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

/* =====================================================================
   [01b] CONFIG -- every magic number in one place, tunable live via
   __game.cfg from the console.
   ===================================================================== */

var CFG = {
  // movement: cells/second. 1 cell = 1 world unit.
  fwdSpeed: 4.2,
  strafeSpeed: 3.6,
  backSpeed: 2.8,
  friction: 0.82,          // per-60Hz-frame velocity retention
  playerRadius: 0.30,      // < 0.5 so 1-cell diagonal gaps are passable
  eyeHeight: 0.70,
  wallHeight: 1.60,

  // look
  sens: 0.0022,            // rad per pixel of mouse movement
  keyTurn: 2.6,            // rad/s for arrow-key turning
  pitchClamp: 1.5,

  // view
  hfov: 90 * Math.PI / 180,
  near: 0.05,
  far: 60,
  fogNear: 8,
  fogFar: 34,
  bobAmp: 0.0              // DOOM bobs only the weapon; view bob off by default
};

/* =====================================================================
   [05] MAPS -- ASCII rows. Lowercase = entity/spawn, uppercase = terrain.
   Each block has a column ruler so rows stay editable by hand.
   ===================================================================== */

var WALL_DEFS = {
  '#': { tex: 'tech',  rgb: [116, 108, 122] },
  '%': { tex: 'brick', rgb: [150, 72, 52] },
  '*': { tex: 'flesh', rgb: [138, 44, 62] },
  '=': { tex: 'grate', rgb: [78, 112, 112] }
};

var LEVELS = [
  {
    name: 'OUTPOST',
    theme: 'tech',
    fog: 0x0a0608,
    rows: [
      '########################################',
      '#p.....................................#',
      '#........#........#........#...........#',
      '#........#........#........#...........#',
      '#...D....#...D....#...D....#...........#',
      '#........#........#........#...........#',
      '#........#........#........#...........#',
      '####.#####.########.########.###########',
      '#......................................#',
      '#......................................#',
      '#####.############.############.########',
      '#......................................#',
      '#..h.........a.........r.........2.....#',
      '#......................................#',
      '#####.############.############.########',
      '#......................................#',
      '#........#........#........#...........#',
      '#........#........#........#...........#',
      '#...x....#...i.....#...D....z..........#',
      '########################################'
    ]
  }
];

/* =====================================================================
   [06] PARSE
   ===================================================================== */

var CHAR_LEGEND = {
  '#': 'wall', '%': 'wall', '*': 'wall', '=': 'wall',
  '.': 'floor', ',': 'mud', '~': 'lava', '_': 'void',
  'D': 'door', 'S': 'secret', 'L': 'locked',
  'p': 'start', 'x': 'exit', 'l': 'light',
  'z': 'enemy:grunt', 'i': 'enemy:imp', 'd': 'enemy:demon', 'c': 'enemy:boss',
  'h': 'item:health', 'H': 'item:healthbig',
  'a': 'item:shells', 'A': 'item:cells',
  'r': 'item:armor', 'R': 'item:armorbig',
  '2': 'weapon:shotgun', '3': 'weapon:chaingun', '4': 'weapon:plasma',
  'k': 'key:red', 'K': 'key:blue', 'b': 'barrel'
};

function parseMap(def) {
  var rows = def.rows;
  var h = rows.length;
  if (!h) throw new Error('empty map');
  var w = rows[0].length;

  var solid = new Uint8Array(w * h);    // 0 empty, 1..n wall variant index
  var ground = new Uint8Array(w * h);  // 0 void, 1 floor, 2 mud, 3 lava
  var doors = [], spawns = [], lights = [], items = [];
  var start = null, exit = null;
  var wallIndexFor = {};

  function wallId(ch) {
    if (!(ch in wallIndexFor)) wallIndexFor[ch] = Object.keys(wallIndexFor).length + 1;
    return wallIndexFor[ch];
  }

  for (var y = 0; y < h; y++) {
    var row = rows[y];
    if (row.length !== w) {
      throw new Error('ragged row ' + y + ': expected ' + w + ' cols, got ' + row.length);
    }
    for (var x = 0; x < w; x++) {
      var ch = row[x];
      var kind = CHAR_LEGEND[ch];
      if (!kind) throw new Error('unknown char "' + ch + '" at row ' + y + ' col ' + x);
      var i = y * w + x;

      if (kind === 'wall') {
        solid[i] = wallId(ch);
      } else if (ch === '.') {
        ground[i] = 1;
      } else if (ch === ',') {
        ground[i] = 2;
      } else if (ch === '~') {
        ground[i] = 3;
      } else if (ch === '_') {
        ground[i] = 0;                    // void: no floor, no ceiling
      } else if (ch === 'D' || ch === 'S' || ch === 'L') {
        // doors are NOT solid until opened; ground is walkable
        doors.push({ cx: x, cy: y, ch: ch, open: 0, t: 0 });
      } else if (ch === 'p') {
        if (start) throw new Error('duplicate player start');
        start = { x: x + 0.5, y: y + 0.5 };
        ground[i] = 1;
      } else if (ch === 'x') {
        if (exit) throw new Error('duplicate exit');
        exit = { cx: x, cy: y };
        ground[i] = 1;
      } else if (ch === 'l') {
        lights.push({ cx: x, cy: y });
        ground[i] = 1;
      } else if (kind.indexOf('enemy:') === 0) {
        spawns.push({ cx: x, cy: y, kind: kind.slice(6) });
        ground[i] = 1;
      } else if (kind.indexOf('item:') === 0 || kind.indexOf('weapon:') === 0 ||
                 kind.indexOf('key:') === 0 || kind === 'barrel') {
        items.push({ cx: x, cy: y, kind: kind });
        ground[i] = 1;
      }
    }
  }

  if (!start) throw new Error('map has no player start (p)');
  if (!exit) throw new Error('map has no exit (x)');

  // border must be solid, or the player can walk into the void
  for (var bx = 0; bx < w; bx++) {
    if (!solid[bx] || !solid[(h - 1) * w + bx]) {
      throw new Error('non-solid border at col ' + bx);
    }
  }
  for (var by = 0; by < h; by++) {
    if (!solid[by * w] || !solid[by * w + w - 1]) {
      throw new Error('non-solid border at row ' + by);
    }
  }

  return {
    name: def.name, theme: def.theme, fog: def.fog,
    w: w, h: h,
    solid: solid, ground: ground,
    doors: doors, spawns: spawns, lights: lights, items: items,
    start: start, exit: exit
  };
}

/* =====================================================================
   [07] GEOM -- grid to InstancedMesh
   ===================================================================== */

var levelGroup = null;
var levelTextures = [];      // disposed with the level
var currentLevel = null;

function isSolid(cx, cy) {
  if (!currentLevel) return true;
  var L = currentLevel;
  if (cx < 0 || cy < 0 || cx >= L.w || cy >= L.h) return true;
  if (L.solid[cy * L.w + cx]) return true;
  for (var i = 0; i < L.doors.length; i++) {
    var d = L.doors[i];
    if (d.cx === cx && d.cy === cy && d.open < 0.9) return true;
  }
  return false;
}

function isGroundSolid(cx, cy) {
  if (!currentLevel) return false;
  var L = currentLevel;
  if (cx < 0 || cy < 0 || cx >= L.w || cy >= L.h) return true;
  return L.ground[cy * L.w + cx] === 0;
}

/* one InstancedMesh per wall texture variant -> a handful of draw calls */
function buildLevel(level) {
  disposeLevel();
  currentLevel = level;
  levelGroup = new T.Group();
  scene.add(levelGroup);

  var counts = {};
  for (var i = 0; i < level.solid.length; i++) {
    var id = level.solid[i];
    if (id) counts[id] = (counts[id] || 0) + 1;
  }

  var chToId = {};
  Object.keys(WALL_DEFS).forEach(function (ch, k) { chToId[ch] = k + 1; });

  var boxGeo = new T.BoxGeometry(1, CFG.wallHeight, 1);
  var dummy = new T.Object3D();

  Object.keys(chToId).forEach(function (ch) {
    var id = chToId[ch];
    var n = counts[id] || 0;
    if (!n) return;
    var def = WALL_DEFS[ch];
    var tex = makeTex(64, function (g, s) { wallPattern(g, s, def.tex, def.rgb); });
    levelTextures.push(tex);
    var mat = new T.MeshLambertMaterial({ map: tex });
    var im = new T.InstancedMesh(boxGeo, mat, n);
    // InstancedMesh derives its bounding sphere from the BASE geometry only,
    // so without this the whole wall set culls away once the origin leaves view.
    im.frustumCulled = false;
    var idx = 0;
    for (var y = 0; y < level.h; y++) {
      for (var x = 0; x < level.w; x++) {
        if (level.solid[y * level.w + x] !== id) continue;
        dummy.position.set(x + 0.5, CFG.wallHeight / 2, y + 0.5);
        dummy.updateMatrix();
        im.setMatrixAt(idx, dummy.matrix);
        // per-instance brightness jitter breaks the repetition
        var j = 0.92 + Math.random() * 0.16;
        im.setColorAt(idx, new T.Color(j, j, j));
        idx++;
      }
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    levelGroup.add(im);
  });

  // floor + ceiling: one instanced plane each, void cells emit nothing
  var floorGeo = new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  var floorTex = makeTex(64, function (g, s) { noiseFill(g, s, [72, 70, 78], 0.7, 4242); });
  levelTextures.push(floorTex);
  var ceilTex = makeTex(64, function (g, s) { noiseFill(g, s, [40, 38, 46], 0.6, 777); });
  levelTextures.push(ceilTex);

  var floorMat = new T.MeshLambertMaterial({ map: floorTex });
  var ceilMat = new T.MeshLambertMaterial({ map: ceilTex, side: T.BackSide });

  var floorCount = 0, ceilCount = 0;
  for (var gi = 0; gi < level.ground.length; gi++) {
    if (level.ground[gi] > 0) { floorCount++; ceilCount++; }
  }

  var floorIM = new T.InstancedMesh(floorGeo, floorMat, floorCount);
  var ceilIM = new T.InstancedMesh(floorGeo, ceilMat, ceilCount);
  floorIM.frustumCulled = false;
  ceilIM.frustumCulled = false;
  var fi = 0, ci = 0;
  for (var gy = 0; gy < level.h; gy++) {
    for (var gx = 0; gx < level.w; gx++) {
      if (!level.ground[gy * level.w + gx]) continue;
      dummy.position.set(gx + 0.5, 0, gy + 0.5);
      dummy.updateMatrix();
      floorIM.setMatrixAt(fi, dummy.matrix);
      var f = 0.9 + Math.random() * 0.2;
      floorIM.setColorAt(fi, new T.Color(f, f, f));
      fi++;
      dummy.position.set(gx + 0.5, CFG.wallHeight, gy + 0.5);
      dummy.updateMatrix();
      ceilIM.setMatrixAt(ci, dummy.matrix);
      ci++;
    }
  }
  floorIM.instanceMatrix.needsUpdate = true;
  ceilIM.instanceMatrix.needsUpdate = true;
  if (floorIM.instanceColor) floorIM.instanceColor.needsUpdate = true;
  levelGroup.add(floorIM);
  levelGroup.add(ceilIM);
}

function disposeLevel() {
  if (!levelGroup) return;
  levelGroup.traverse(function (o) {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
  });
  scene.remove(levelGroup);
  levelGroup = null;
  levelTextures.forEach(function (t) { t.dispose(); });
  levelTextures.length = 0;
  currentLevel = null;
}

function wallPattern(g, s, kind, rgb) {
  if (kind === 'brick') {
    noiseFill(g, s, rgb, 0.5, 31);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    for (var y = 0; y < s; y += 16) {
      g.fillRect(0, y, s, 2);
      var off = (y / 16) % 2 ? 8 : 0;
      for (var x = off; x < s; x += 16) g.fillRect(x, y, 2, 16);
    }
  } else {
    noiseFill(g, s, rgb, 0.8, 17);
    g.strokeStyle = 'rgba(0,0,0,0.5)';
    g.lineWidth = 1;
    for (var py = 0; py < s; py += 16) {
      g.beginPath(); g.moveTo(0, py); g.lineTo(s, py); g.stroke();
      g.beginPath(); g.moveTo(py % 32 ? 0 : 16, 0); g.lineTo(py % 32 ? s : 16, s); g.stroke();
    }
  }
  // baked bottom-edge darkening fakes ambient occlusion
  var grad = g.createLinearGradient(0, s * 0.6, 0, s);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = grad;
  g.fillRect(0, s * 0.6, s, s * 0.4);
}

/* =====================================================================
   [08] PLAYER -- movement, collision, camera
   ===================================================================== */

var P = {
  x: 0, y: 0, yaw: 0, pitch: 0,
  vx: 0, vy: 0,
  hp: 100, ammo: 50, armor: 0
};

/* circle-vs-grid, resolved per axis: that ordering is what gives wall
   sliding for free */
function hitsGrid(cx, cy, r) {
  var x0 = Math.floor(cx - r), x1 = Math.floor(cx + r);
  var y0 = Math.floor(cy - r), y1 = Math.floor(cy + r);
  for (var y = y0; y <= y1; y++) {
    for (var x = x0; x <= x1; x++) {
      if (!isSolid(x, y)) continue;
      var qx = clamp(cx, x, x + 1), qy = clamp(cy, y, y + 1);
      var dx = cx - qx, dy = cy - qy;
      if (dx * dx + dy * dy < r * r) return true;
    }
  }
  return false;
}

function moveCircle(px, py, dx, dy, r) {
  var nx = px + dx;
  if (!hitsGrid(nx, py, r)) px = nx;
  var ny = py + dy;
  if (!hitsGrid(px, ny, r)) py = ny;
  return { x: px, y: py };
}

function updatePlayer(dt) {
  // movement is yaw-only: pitch never affects velocity
  var fx = -Math.sin(P.yaw), fz = -Math.cos(P.yaw);
  var rx = Math.cos(P.yaw), rz = -Math.sin(P.yaw);

  var wishX = 0, wishZ = 0, speed = 0;
  if (keys['KeyW'] || keys['ArrowUp']) { wishX += fx; wishZ += fz; speed = CFG.fwdSpeed; }
  if (keys['KeyS'] || keys['ArrowDown']) { wishX -= fx; wishZ -= fz; speed = CFG.backSpeed; }
  if (keys['KeyA']) { wishX -= rx; wishZ -= rz; speed = CFG.strafeSpeed; }
  if (keys['KeyD']) { wishX += rx; wishZ += rz; speed = CFG.strafeSpeed; }

  var len = Math.hypot(wishX, wishZ);
  if (len > 0) {
    wishX = wishX / len * speed;
    wishZ = wishZ / len * speed;
    P.vx += (wishX - P.vx) * clamp(dt * 12, 0, 1);
    P.vy += (wishZ - P.vy) * clamp(dt * 12, 0, 1);
  } else {
    var f = Math.pow(CFG.friction, dt * 60);
    P.vx *= f; P.vy *= f;
    if (Math.abs(P.vx) < 0.01) P.vx = 0;
    if (Math.abs(P.vy) < 0.01) P.vy = 0;
  }

  // sub-step so nothing tunnels through a wall at speed
  var mag = Math.hypot(P.vx, P.vy) * dt;
  var steps = Math.max(1, Math.ceil(mag / 0.4));
  var sdt = dt / steps;
  for (var s = 0; s < steps; s++) {
    var np = moveCircle(P.x, P.y, P.vx * sdt, P.vy * sdt, CFG.playerRadius);
    P.x = np.x; P.y = np.y;
  }

  // arrow-key turning (also keeps the game playable without pointer lock)
  if (keys['ArrowLeft'] || keys['KeyQ']) P.yaw += CFG.keyTurn * dt;
  if (keys['ArrowRight'] || keys['KeyE']) P.yaw -= CFG.keyTurn * dt;
}

function updateCamera() {
  camera.position.set(P.x, CFG.eyeHeight, P.y);
  camera.rotation.set(P.pitch, P.yaw, 0);
}

/* =====================================================================
   [14] INPUT
   ===================================================================== */

var keys = Object.create(null);
var pointerLocked = false;
var swallowFirstMove = false;

window.addEventListener('keydown', function (e) {
  keys[e.code] = true;
  if (e.code === 'Space') { e.preventDefault(); }
  audioResume();
});
window.addEventListener('keyup', function (e) { keys[e.code] = false; });
window.addEventListener('blur', function () { keys = Object.create(null); });

canvas.addEventListener('mousedown', function () {
  audioResume();
  try { canvas.requestPointerLock(); } catch (err) { /* denied; keyboard turning still works */ }
});

document.addEventListener('pointerlockchange', function () {
  pointerLocked = document.pointerLockElement === canvas;
  if (pointerLocked) swallowFirstMove = true;   // first delta can be huge
});
document.addEventListener('pointerlockerror', function () { pointerLocked = false; });

document.addEventListener('mousemove', function (e) {
  if (!pointerLocked) return;
  if (swallowFirstMove) { swallowFirstMove = false; return; }
  P.yaw -= e.movementX * CFG.sens;
  P.pitch -= e.movementY * CFG.sens;
  P.pitch = clamp(P.pitch, -CFG.pitchClamp, CFG.pitchClamp);
});

/* =====================================================================
   [11] RENDER
   ===================================================================== */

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

/* =====================================================================
   [04] AUDIO -- WebAudio synthesis. Context starts suspended by the
   autoplay policy, so every sound is guarded and resumed on first gesture.
   ===================================================================== */

var actx = null;
var masterGain = null;
var noiseBuffer = null;
var muted = false;

function audioResume() {
  if (!actx) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      actx = new AC();
      masterGain = actx.createGain();
      masterGain.gain.value = 0.5;
      var comp = actx.createDynamicsCompressor();
      masterGain.connect(comp);
      comp.connect(actx.destination);
      // shared 1s white-noise buffer, reused by every noise-based sound
      noiseBuffer = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
      var d = noiseBuffer.getChannelData(0);
      for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) { actx = null; return; }
  }
  if (actx.state === 'suspended') { actx.resume().catch(function () {}); }
}

function sfx(name) {
  if (muted || !actx || actx.state !== 'running') return;
  try { SFX_RECIPES[name] && SFX_RECIPES[name](); } catch (e) { /* never let audio break a frame */ }
}

var SFX_RECIPES = {};   // filled in M3

/* =====================================================================
   [12] HUD
   ===================================================================== */

var hud = {
  health: document.getElementById('v-health'),
  ammo: document.getElementById('v-ammo'),
  armor: document.getElementById('v-armor'),
  keys: document.getElementById('v-keys'),
  msg: document.getElementById('v-msg')
};
var hudDirty = true;

function say(text) {
  hud.msg.textContent = text || ' ';
  hudDirty = true;
}

function flushHUD() {
  if (!hudDirty) return;
  hudDirty = false;
  hud.health.textContent = String(Math.max(0, Math.round(P.hp)));
  hud.ammo.textContent = String(P.ammo);
  hud.armor.textContent = String(P.armor);
}

/* =====================================================================
   [15] LOOP -- fixed-step logic, variable-rate render
   ===================================================================== */

var STEP = 1 / 60;
var acc = 0, last = 0;
var frames = 0, firstFrameDone = false;
var fpsSamples = [], fps = 0;

function update(dt) {
  updatePlayer(dt);
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!last) last = now;
  var dt = (now - last) / 1000;
  last = now;
  if (dt > 0.25) dt = 0.25;                 // tab-switch guard

  acc += dt;
  var n = 0;
  while (acc >= STEP && n < 5) { update(STEP); acc -= STEP; n++; }
  if (n === 5) acc = 0;                     // escape the death spiral

  updateCamera();
  renderer.render(scene, camera);
  frames++;

  fpsSamples.push(dt);
  if (fpsSamples.length > 60) fpsSamples.shift();
  if (fpsSamples.length === 60) {
    var sum = fpsSamples.reduce(function (a, b) { return a + b; }, 0);
    fps = 60 / sum;
  }
  if (!firstFrameDone) {
    firstFrameDone = true;
    window.__ready = true;        // set ONLY after a successful render
  }
}

/* =====================================================================
   [16] BOOT
   ===================================================================== */

var levelIndex = 0;

function loadLevel(index) {
  levelIndex = index;
  var level = parseMap(LEVELS[index]);
  buildLevel(level);
  P.x = level.start.x;
  P.y = level.start.y;
  P.vx = P.vy = 0;
  scene.fog.color.setHex(level.fog);
  renderer.setClearColor(level.fog, 1);
  say(level.name);
  return level;
}

function init() {
  try {
    initRenderer();
  } catch (e) {
    fatal('WebGL unavailable: ' + e.message);
    return;
  }
  onResize();
  loadLevel(0);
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
  get player() {
    return { x: P.x, y: P.y, yaw: P.yaw, pitch: P.pitch,
             hp: P.hp, ammo: P.ammo, armor: P.armor };
  },
  get level() {
    return currentLevel
      ? { index: levelIndex, name: currentLevel.name, w: currentLevel.w, h: currentLevel.h }
      : null;
  },
  get cfg() { return CFG; },
  info: {
    get frames() { return frames; },
    get fps() { return fps; },
    get drawCalls() { return renderer ? renderer.info.render.calls : -1; },
    get geometries() { return renderer ? renderer.info.memory.geometries : -1; },
    get textures() { return renderer ? renderer.info.memory.textures : -1; }
  },
  isSolidAt: function (x, y) { return isSolid(Math.floor(x), Math.floor(y)); },
  debug: {
    teleport: function (x, y) { P.x = x; P.y = y; P.vx = P.vy = 0; },
    setLevel: function (i) { return loadLevel(i); },
    clearKeys: function () { keys = Object.create(null); },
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