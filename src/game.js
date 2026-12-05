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
  bobAmp: 1.5,         // weapon bob, in ART PIXELS. DOOM bobs only the weapon;
                       // the camera itself never moves, so this stays small.
  gunKick: 5,           // art pixels the gun drops per shot, before decay
  gunScale: 8,          // screen px per art pixel of the gun sprite
  doorRange: 1.7,       // how close before a door notices you

  // terrain. Mud is a slowdown; lava is a burn you have to cross quickly.
  // Both are read from the ground grid, so a map author sets them per cell.
  mudScale: 0.55,       // fraction of walk speed while standing in mud
  lavaDps: 14,          // hit points per second of contact
  lavaStep: 0.4          // seconds between lava damage ticks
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

/* Per-theme surface palette. Every level carries a `theme` string; this is what
   makes it more than decoration -- it picks the floor and ceiling base colour
   and the tint of the light cells. The wall textures stay global, because a map
   chooses its walls by which chars it uses ('#' tech, '%' brick, '*' flesh,
   '=' grate) and that choice is already the theme's real expression.

   Add a theme here and a level can name it; an unlisted theme falls back to
   DULL, which is why a typo in a theme string degrades rather than breaks. */
var THEMES = {
  dull:  { floor: [72, 70, 78],  ceil: [40, 38, 46], glow: [1.9, 1.7, 1.2] },
  tech:  { floor: [62, 70, 80],  ceil: [30, 34, 44], glow: [1.2, 1.7, 2.0] },
  fire:  { floor: [80, 52, 44],  ceil: [44, 26, 22], glow: [2.0, 1.1, 0.5] },
  steel: { floor: [58, 64, 70],  ceil: [28, 32, 38], glow: [1.1, 1.5, 1.9] },
  flesh: { floor: [78, 46, 52],  ceil: [46, 24, 30], glow: [2.0, 0.9, 1.1] },
  hell:  { floor: [74, 40, 44],  ceil: [40, 18, 24], glow: [2.1, 0.7, 0.7] }
};

function themeOf(name) { return THEMES[name] || THEMES.dull; }

/* A void cell ('_') is a chasm: impassable, with no floor and no ceiling.

   It is given a solid id that no WALL_DEFS entry owns. buildLevel builds one
   instanced mesh per key of WALL_DEFS, so this id blocks collision everywhere
   isSolid() is consulted -- the flow field, LOS DDA, projectiles, player
   movement -- while emitting no geometry at all. That is the whole trick: the
   wall is invisible because it is absent, and the pit reads as the fog colour.
   Do not give it a texture without also adding a WALL_DEFS entry. */
var VOID_SOLID = 250;

var LEVELS = [
  {
    name: 'OUTPOST',
    theme: 'tech',
    fog: 0x0a0608,
    rows: [
      '########################################',
      '#p.....................................#',
      '#....i...#........#...i....#...........#',
      '#........#........#........#...........#',
      '#...D....#...D....#...D....#...........#',
      '#........#........#........#.....d.....#',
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
      '#....i...#...z....#........#...........#',
      '#........#........#........#...........#',
      '#...x....#...z.....#...D....z..........#',
      '########################################'
    ]
  },
  {
    name: 'FOUNDRY',
    theme: 'fire',
    fog: 0x140404,
    rows: [
      '########################################',
      '#p.....................................#',
      '#..l...%%%%....%%%%....%%%%....l.......#',
      '#......................................#',
      '#...b......h..........b............b...#',
      '#......................................#',
      '####.######.######.##.######.######.####',
      '#......................................#',
      '#..z.......d.........z.........d.......#',
      '#~~~.~~~~~~.~~~~~~.~~.~~~~~~.~~~~~~.~~~#',
      '#~~~.~~~~~~.~~~~~~.~~.~~~~~~.~~~~~~.~~~#',
      '#......................................#',
      '####.######.######.##.######.######.####',
      '#......................................#',
      '#...b......A..........2...........b....#',
      '#..l...%%%%....%%%%....%%%%....l.......#',
      '#......................................#',
      '#....x.................................#',
      '#......................................#',
      '########################################',
    ]
  },
  {
    name: 'VAULT',
    theme: 'steel',
    fog: 0x05080c,
    rows: [
      '########################################',
      '#p.....................................#',
      '#..l..====.....====..====.....====..l..#',
      '#......=.......=........=.......=......#',
      '#...D..=...h..=..........=..h...=..D...#',
      '#......=.......=........=.......=......#',
      '####.###.......###....###.......###.####',
      '#......................................#',
      '#..k..=...a...=..........=...a...=..k..#',
      '#......=.......=........=.......=......#',
      '#......=...A...=........=...A...=......#',
      '#......................................#',
      '####L##############################L####',
      '#......=.......=........=.......=......#',
      '#...D..=...r..=..........=..r...=..D...#',
      '#......=.......=........=.......=......#',
      '#..l..====.....====..====.....====..l..#',
      '#......................................#',
      '#.....................................x#',
      '########################################',
    ]
  },
  {
    name: 'HIVE',
    theme: 'flesh',
    fog: 0x100406,
    rows: [
      '########################################',
      '#p.....................................#',
      '#..d..*.....*.....*.....*....d.........#',
      '#,,,,,*,,,,,*,,,,,*,,,,,*,,,,,,,,,,,,,,#',
      '#..__.*.___.*..__.*.___.*__............#',
      '#,,,,,*,,,,,*,,,,,*,,,,,*,,,,,,,,,,,,,,#',
      '#..d..*.....*.....*.....*....d.........#',
      '#####.#####.########.#######.#####.#####',
      '#......................................#',
      '#..d..,,,,,,,,,,........,,,,,,,,,,..d..#',
      '#.....,,,,,,,,,,...____...,,,,,,,,,,...#',
      '#..d..,,,,,,,,,,........,,,,,,,,,,..d..#',
      '#####.#####.########.#######.#####.#####',
      '#......................................#',
      '#..__.*.___.*..__.*.___.*__............#',
      '#..d..*.....*.....*.....*....,.........#',
      '#,,,,,*,,,,,*,,,,,*,,,,,*,,,,,,,,,,,,,,#',
      '#....x.................................#',
      '#......................................#',
      '########################################',
    ]
  },
  {
    name: 'ENTER',
    theme: 'hell',
    fog: 0x140204,
    rows: [
      '########################################',
      '#p........#........#...................#',
      '#..l..%...#...=....#..*........l.......#',
      '#.....%...#...=....#..*................#',
      '#.....%D..#D..=....#..*D...............#',
      '#.....%...#...=....#..*................#',
      '#.........#........#...................#',
      '#####.####.........#...................#',
      '#....~....~~~~~~~~~~~~........c........#',
      '#....~....~~~~~~~~~~~~~~~~~~~~~~~~~~~~.#',
      '#....~....~~~~~~~~~~~~........c........#',
      '#.........#........#...................#',
      '#####.####.........#...................#',
      '#..h..#...#...a....#..R................#',
      '#.....#...#........#...................#',
      '#..l..#...D...=....#..*........l.......#',
      '#.....#...#...=....#..*................#',
      '#..x..#...#........#...................#',
      '#.....#...#........#...................#',
      '########################################',
    ]
  },

];

/* =====================================================================
   [06] PARSE
   ===================================================================== */

var CHAR_LEGEND = {
  '#': 'wall', '%': 'wall', '*': 'wall', '=': 'wall',
  '.': 'floor', ',': 'mud', '~': 'lava', '_': 'void',
  'D': 'door', 'S': 'secret', 'L': 'locked',
  'p': 'start', 'x': 'exit', 'l': 'light',
  'z': 'enemy:grunt', 'i': 'enemy:imp', 'd': 'enemy:demon', 'c': 'enemy:baron',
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
        solid[i] = VOID_SOLID;             // impassable...
        ground[i] = 0;                     // ...and no floor, no ceiling
      } else if (ch === 'D' || ch === 'S' || ch === 'L') {
        // Doors are solid until opened, but the cell still needs a floor and a
        // ceiling: once the door panel has retracted there is nothing else in
        // the cell to draw, and a doorway with no floor is a hole in the world.
        ground[i] = 1;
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
        var ek = kind.slice(6);
        if (!ENEMY_DEFS[ek]) {
          throw new Error('map uses enemy kind "' + ek + '" at row ' + y + ' col ' + x +
                         ' which has no ENEMY_DEFS entry');
        }
        spawns.push({ cx: x, cy: y, kind: ek });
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

/* Can the player actually walk from the start to the exit?

   Doors count as passable: they open on approach, so a route through one is a
   real route. This is the check parseMap structurally cannot make -- every row
   can be the right length and every char legal, and the map still be unwinnable
   because a wall seals the exit off from the start. */
function mapReachesExit(L) {
  var w = L.w, h = L.h;
  var open = function (x, y) {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    return !L.solid[y * w + x];
  };
  var seen = new Uint8Array(w * h);
  // start is in world coordinates ({x: 1.5}), unlike exit which is a cell
  var q = [Math.floor(L.start.y) * w + Math.floor(L.start.x)];
  seen[q[0]] = 1;
  for (var head = 0; head < q.length; head++) {
    var cur = q[head];
    var cx = cur % w, cy = (cur - cx) / w;
    var nb = [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]];
    for (var k = 0; k < 4; k++) {
      var nx = nb[k][0], ny = nb[k][1];
      if (!open(nx, ny)) continue;
      var ni = ny * w + nx;
      if (seen[ni]) continue;
      seen[ni] = 1;
      q.push(ni);
    }
  }
  return !!seen[L.exit.cy * w + L.exit.cx];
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
  var pal = themeOf(level.theme);
  var floorGeo = new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  var floorTex = makeTex(64, function (g, s) { noiseFill(g, s, pal.floor, 0.7, 4242); });
  levelTextures.push(floorTex);
  var ceilTex = makeTex(64, function (g, s) { noiseFill(g, s, pal.ceil, 0.6, 777); });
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
  // 'l' cells are lit from above. They get no dynamic light -- four point
  // lights across a SwiftShader fragment shader is a frame-rate decision nobody
  // asked for -- so the glow is baked into the floor and ceiling instance
  // colour, the way Doom lit a room with a bright flat rather than a lamp.
  var litCells = new Uint8Array(level.w * level.h);
  for (var li = 0; li < level.lights.length; li++) {
    litCells[level.lights[li].cy * level.w + level.lights[li].cx] = 1;
  }

  var fi = 0, ci = 0;
  for (var gy = 0; gy < level.h; gy++) {
    for (var gx = 0; gx < level.w; gx++) {
      if (!level.ground[gy * level.w + gx]) continue;
      var lit = litCells[gy * level.w + gx];
      dummy.position.set(gx + 0.5, 0, gy + 0.5);
      dummy.updateMatrix();
      floorIM.setMatrixAt(fi, dummy.matrix);
      floorIM.setColorAt(fi, groundTint(level.ground[gy * level.w + gx], pal.glow, lit));
      fi++;
      dummy.position.set(gx + 0.5, CFG.wallHeight, gy + 0.5);
      dummy.updateMatrix();
      ceilIM.setMatrixAt(ci, dummy.matrix);
      ceilIM.setColorAt(ci, ceilTint(pal.glow, lit));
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
  // Enemy billboards live in levelGroup so they are torn down with it, but
  // their textures are page-lifetime cached art -- disposing those would make
  // every level load re-upload them.
  enemies.length = 0;
  items.length = 0;
  props.length = 0;
  exitBeam = null;
  // In-flight fireballs die with the level. The shared plane geometry is torn
  // down by the traverse below, so drop the reference rather than reuse a
  // disposed buffer -- rebuild it on the next level.
  projectiles.length = 0;
  PROJ_GEO = null;
  flowDist = null;
  flowT = 0;
  if (!levelGroup) return;
  levelGroup.traverse(function (o) {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map && !o.material.map.__cached) o.material.map.dispose();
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
  } else if (kind === 'grate') {
    // punched plate: dark holes on a lit grid, rivet at every intersection
    noiseFill(g, s, rgb, 0.4, 91);
    for (var gy = 0; gy < s; gy += 16) {
      for (var gx = 0; gx < s; gx += 16) {
        g.fillStyle = 'rgba(0,0,0,0.78)';
        g.beginPath(); g.arc(gx + 8, gy + 8, 5, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.16)';
        g.fillRect(gx + 1, gy + 1, 3, 3);
      }
    }
  } else if (kind === 'flesh') {
    // mottled organic base, then veins walked at random
    noiseFill(g, s, rgb, 0.9, 13);
    var rnd = mulberry32(555);
    g.lineWidth = 2;
    for (var v = 0; v < 14; v++) {
      var vx = rnd() * s, vy = rnd() * s;
      g.strokeStyle = 'rgba(30,4,10,0.5)';
      g.beginPath(); g.moveTo(vx, vy);
      for (var k = 0; k < 6; k++) {
        vx += (rnd() - 0.5) * 18; vy += (rnd() - 0.5) * 18;
        g.lineTo(vx, vy);
      }
      g.stroke();
    }
    for (var b = 0; b < 10; b++) {
      g.fillStyle = 'rgba(255,150,160,0.10)';
      g.beginPath();
      g.arc(rnd() * s, rnd() * s, 3 + rnd() * 6, 0, Math.PI * 2);
      g.fill();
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
  hp: 100, hpMax: 100,
  armor: 0, armorMax: 100,
  ammo: { pistol: 50, shotgun: 0, chaingun: 0, plasma: 0 },
  keys: { red: false, blue: false }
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

/* Ground type under a cell: 0 void, 1 floor, 2 mud, 3 lava. Outside the map
   reads as 0, so a position that has somehow escaped the grid is treated as a
   chasm rather than as floor. */
function groundAt(cx, cy) {
  if (!currentLevel) return 0;
  var L = currentLevel;
  if (cx < 0 || cy < 0 || cx >= L.w || cy >= L.h) return 0;
  return L.ground[cy * L.w + cx];
}

/* Instance tint for a ground cell. There is one floor texture and one floor
   material for the whole level, so terrain type is expressed entirely through
   this multiplier -- which is why lava can be over 1.0 per channel: the value
   multiplies the diffuse term and blows the hot channels out to white-hot. */
/* Multiply an [r,g,b] triple by the per-instance jitter and wrap it in a Color.
   Channels above 1.0 are fine: the value scales the diffuse term, which is how
   a lit cell blows out to white-hot without a second material. */
function tintOf(rgb, j) {
  return new T.Color(rgb[0] * j, rgb[1] * j, rgb[2] * j);
}

function groundTint(g, glow, lit) {
  var j = 0.9 + Math.random() * 0.2;      // repetition jitter, as before
  var rgb = g === 3 ? [1.7, 0.45, 0.12]
          : g === 2 ? [0.40, 0.46, 0.26]
          : [1, 1, 1];
  if (lit) rgb = rgb.map(function (v, k) { return v * glow[k]; });
  return tintOf(rgb, j);
}

/* The ceiling under a lit cell takes the glow directly: a lamp whose pool of
   light you can see is the cue that reads at a glance, and the floor is the
   surface you are standing on, so it should stay legible as terrain. */
function ceilTint(glow, lit) {
  return tintOf(lit ? glow : [1, 1, 1], 0.9 + Math.random() * 0.2);
}

function updatePlayer(dt) {
  // movement is yaw-only: pitch never affects velocity
  var fx = -Math.sin(P.yaw), fz = -Math.cos(P.yaw);
  var rx = Math.cos(P.yaw), rz = -Math.sin(P.yaw);

  var here = groundAt(Math.floor(P.x), Math.floor(P.y));
  var slow = here === 2 ? CFG.mudScale : 1;

  var wishX = 0, wishZ = 0, speed = 0;
  if (keys['KeyW'] || keys['ArrowUp']) { wishX += fx; wishZ += fz; speed = CFG.fwdSpeed; }
  if (keys['KeyS'] || keys['ArrowDown']) { wishX -= fx; wishZ -= fz; speed = CFG.backSpeed; }
  if (keys['KeyA']) { wishX -= rx; wishZ -= rz; speed = CFG.strafeSpeed; }
  if (keys['KeyD']) { wishX += rx; wishZ += rz; speed = CFG.strafeSpeed; }
  speed *= slow;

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

  updateViewmodel(dt, Math.hypot(P.vx, P.vy) * slow);
}

function updateCamera() {
  camera.position.set(P.x, CFG.eyeHeight, P.y);
  camera.rotation.set(P.pitch, P.yaw, 0);
}

/* Billboards turn about Y only, never about X. A full quaternion copy would
   roll the sprite with the player's pitch, which looks wrong the moment you
   look up; Doom's sprites stay upright and simply rotate to face you. */
function updateBillboards() {
  // Fireballs are flat planes, so they need the same yaw-only facing as the
  // enemy sprites or they vanish edge-on halfway across the room.
  for (var j = 0; j < projectiles.length; j++) {
    var pb = projectiles[j];
    pb.mesh.rotation.set(0, Math.atan2(P.x - pb.x, P.y - pb.y), 0);
  }
  for (var i = 0; i < enemies.length; i++) {
    var e = enemies[i];
    e.mesh.rotation.set(0, Math.atan2(P.x - e.x, P.y - e.y), 0);
    var m = e.mesh.material;
    // pain flash: brighten toward white, decayed in updateEnemies
    if (e.flash > 0) m.color.setScalar(1 + e.flash * 2.5);
    else if (m.color.r !== 1) m.color.setScalar(1);
  }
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
  // Escape and Tab both open the sector picker; Tab while it is open closes it
  // again, which is the only way back to a level without finishing one.
  if (e.code === 'Escape' || e.code === 'Tab') {
    e.preventDefault();
    if (LEVELS.length > 1) togglePicker();
    return;
  }
  // M is the only documented key that is not a movement key, and the header
  // comment at the top of this file has been promising it for five milestones.
  if (e.code === 'KeyM') { toggleMute(); return; }
  audioResume();
});
window.addEventListener('keyup', function (e) {
  keys[e.code] = false;
  if (e.code === 'Space' || e.code === 'ControlLeft') firing = false;
});
window.addEventListener('blur', function () {
  keys = Object.create(null);
  firing = false;
});

canvas.addEventListener('mousedown', function (e) {
  audioResume();
  if (e.button === 0) firing = true;
  try { canvas.requestPointerLock(); } catch (err) { /* denied; keyboard turning still works */ }
});
window.addEventListener('mouseup', function (e) { if (e.button === 0) firing = false; });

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
   [09] ENEMIES -- state machine + camera-facing billboards.

   Sprites are MeshBasicMaterial with alphaTest and transparent:false, so
   they render in the OPAQUE queue. The depth buffer then handles wall
   occlusion and sprite-vs-sprite ordering for free, with no sorting code
   and no transparency blowups.
   ===================================================================== */

/* One table drives every kind. A kind is melee-only, ranged-only, or both;
   `shot` names the projectile it throws, `null` for a brawler. Numbers are
   deliberately spread wide -- a fight where every enemy hits for the same
   amount and dies at the same rate is three enemies wearing one sprite. */
var ENEMY_DEFS = {
  grunt: {
    name: 'GRUNT', hp: 20, radius: 0.34, speed: 1.9,
    wakeRange: 16, meleeRange: 1.05, meleeDmg: [4, 9], atkCd: 1.1,
    windup: 0.28, painChance: 0.5, painStun: 0.2, painMax: 3,
    sprite: 'grunt', spriteH: 1.05
  },
  imp: {
    name: 'IMP', hp: 34, radius: 0.34, speed: 1.7,
    wakeRange: 18, meleeRange: 1.05, meleeDmg: [3, 8], atkCd: 1.4,
    windup: 0.35, painChance: 0.4, painStun: 0.18, painMax: 3,
    shot: { speed: 7.5, dmg: [6, 15], range: 11, cool: 1.8, radius: 0.22 },
    sprite: 'imp', spriteH: 1.0
  },
  demon: {
    name: 'DEMON', hp: 80, radius: 0.46, speed: 3.1,
    wakeRange: 14, meleeRange: 1.25, meleeDmg: [9, 18], atkCd: 0.85,
    windup: 0.22, painChance: 0.25, painStun: 0.14, painMax: 2,
    sprite: 'demon', spriteH: 1.15
  },
  baron: {
    name: 'BARON', hp: 420, radius: 0.55, speed: 1.35,
    wakeRange: 24, meleeRange: 1.6, meleeDmg: [14, 28], atkCd: 1.3,
    windup: 0.45, painChance: 0.1, painStun: 0.1, painMax: 1,
    shot: { speed: 6.0, dmg: [12, 26], range: 14, cool: 2.4, radius: 0.34 },
    sprite: 'baron', spriteH: 1.7
  }
};

var enemies = [];
var stats = { kills: 0, shots: 0, hits: 0, dmgDealt: 0, dmgTaken: 0 };

/* Monotonic, never reset by loadLevel. An enemy's id is the only way to follow
   one specific creature across frames from outside the engine -- identity by
   position is meaningless the moment it starts moving. */
var enemySeq = 1;

function makeEnemy(kind, wx, wz) {
  var def = ENEMY_DEFS[kind];
  if (!def) throw new Error('no enemy def "' + kind + '"');
  var e = {
    id: enemySeq++,
    kind: kind, def: def,
    x: wx, y: wz,                 // .y is the grid row == world z
    hp: def.hp, state: 'idle', t: 0,
    atkCd: 0, windup: 0, painT: 0, flash: 0, deadT: 0,
    painBurst: 0,
    mesh: null
  };
  var art = SPRITE_ART[def.sprite];
  var rows = art[0];
  var w = rows[0].length * 2, h = rows.length;
  var geo = new T.PlaneGeometry(def.spriteH * (w / h), def.spriteH);
  var mat = new T.MeshBasicMaterial({
    map: getSpriteTex(def.sprite, 0),
    alphaTest: 0.5, transparent: false, side: T.DoubleSide
  });
  var m = new T.Mesh(geo, mat);
  m.frustumCulled = false;         // moved every frame; culling buys nothing
  m.position.set(e.x, def.spriteH / 2, e.y);
  m.userData.enemy = e;
  e.mesh = m;
  levelGroup.add(m);
  enemies.push(e);
  return e;
}

function spawnMapEnemies(level) {
  for (var i = 0; i < level.spawns.length; i++) {
    var s = level.spawns[i];
    makeEnemy(s.kind, s.cx + 0.5, s.cy + 0.5);
  }
}

function liveEnemies() {
  var out = [];
  for (var i = 0; i < enemies.length; i++) if (enemies[i].state !== 'dead') out.push(enemies[i]);
  return out;
}

/* Amanatides & Woo grid traversal. Bresenham would miss corner grazes
   around pillars, which is exactly where LOS matters. Returns true when
   nothing solid blocks the segment. */
function losClear(x0, z0, x1, z1) {
  var dx = x1 - x0, dz = z1 - z0;
  var len = Math.hypot(dx, dz);
  if (len < 1e-6) return true;
  dx /= len; dz /= len;
  var cx = Math.floor(x0), cz = Math.floor(z0);
  var stepX = dx > 0 ? 1 : -1, stepZ = dz > 0 ? 1 : -1;
  var tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  var tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
  var tMaxX = dx !== 0 ? (dx > 0 ? (cx + 1 - x0) / dx : (cx - x0) / dx) : Infinity;
  var tMaxZ = dz !== 0 ? (dz > 0 ? (cz + 1 - z0) / dz : (cz - z0) / dz) : Infinity;
  for (var guard = 0; guard < 512; guard++) {
    if (isSolid(cx, cz)) return false;
    if (tMaxX < tMaxZ) { cx += stepX; if (tMaxX > len) return true; tMaxX += tDeltaX; }
    else { cz += stepZ; if (tMaxZ > len) return true; tMaxZ += tDeltaZ; }
  }
  return false;
}

function hurtEnemy(e, dmg) {
  if (e.state === 'dead') return;
  e.hp -= dmg;
  e.flash = 1;
  stats.dmgDealt += dmg;
  if (e.hp <= 0) { killEnemy(e); return; }
  // A hit always wakes the thing, and usually staggers it -- but only a few
  // times per burst, or a chaingun holds it frozen.
  e.state = 'chase';
  if (Math.random() < e.def.painChance && e.painBurst < e.def.painMax) {
    e.state = 'pain';
    e.painT = e.def.painStun;
    e.painBurst++;
  }
  sfx('hitFlesh', panOf(e.x, e.y));
}

function killEnemy(e) {
  e.state = 'dead';
  e.deadT = 0;
  e.hp = 0;
  stats.kills++;
  sfx('killPop', panOf(e.x, e.y));
  e.mesh.material.map = getSpriteTex(e.def.sprite, 1);
  e.mesh.material.needsUpdate = true;
}

/* --- flow field ------------------------------------------------------
   A BFS over the whole grid from the player's cell, 4 times a second.

   Direct seek is optimal while an enemy can see the player and useless
   when it cannot: it piles into whichever corner the wall makes. The field
   answers "which neighbour is one step closer to the player" for every
   cell, so an alerted enemy always has somewhere to go -- which is also
   what Doom does. Monsters know where you are once they wake up.

   8-connected, but a diagonal step is only taken when both orthogonal
   neighbours are open. Without that check the field would happily route
   enemies through a corner that collision (radius 0.30) does not allow,
   and they would grind against it forever. */
var FLOW_DX = [1, -1, 0, 0, 1, 1, -1, -1];
var FLOW_DZ = [0, 0, 1, -1, 1, -1, 1, -1];
var flowDist = null;
var flowQueue = null;
var flowT = 0;
var FLOW_INTERVAL = 0.25;

function recomputeFlow() {
  var L = currentLevel;
  if (!L) return;
  var w = L.w, h = L.h, n = w * h;
  if (!flowDist || flowDist.length !== n) {
    flowDist = new Int32Array(n);
    flowQueue = new Int32Array(n);
  }
  var dist = flowDist;
  dist.fill(-1);
  var sx = Math.floor(P.x), sz = Math.floor(P.y);
  if (sx < 0 || sz < 0 || sx >= w || sz >= h || isSolid(sx, sz)) return;
  var queue = flowQueue;
  var head = 0, tail = 0;
  dist[sz * w + sx] = 0;
  queue[tail++] = sz * w + sx;
  while (head < tail) {
    var cur = queue[head++];
    var cx = cur % w, cz = (cur - cx) / w;
    var d = dist[cur] + 1;
    for (var k = 0; k < 8; k++) {
      var nx = cx + FLOW_DX[k], nz = cz + FLOW_DZ[k];
      if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
      if (isSolid(nx, nz)) continue;
      if (FLOW_DX[k] && FLOW_DZ[k] && (isSolid(nx, cz) || isSolid(cx, nz))) continue;
      var ni = nz * w + nx;
      if (dist[ni] >= 0) continue;
      dist[ni] = d;
      queue[tail++] = ni;
    }
  }
}

/* Unit vector toward the player for an enemy that cannot see them, or null
   when the field has no better answer (unreachable cell, already home). */
function flowDir(e) {
  var L = currentLevel;
  if (!flowDist || !L) return null;
  var w = L.w;
  var cx = Math.floor(e.x), cz = Math.floor(e.y);
  if (cx < 0 || cz < 0 || cx >= w || cz >= L.h) return null;
  var here = flowDist[cz * w + cx];
  if (here < 0) return null;
  var best = here, bx = -1, bz = -1;
  for (var k = 0; k < 8; k++) {
    var nx = cx + FLOW_DX[k], nz = cz + FLOW_DZ[k];
    if (nx < 0 || nz < 0 || nx >= w || nz >= L.h) continue;
    var d = flowDist[nz * w + nx];
    if (d >= 0 && d < best) { best = d; bx = nx; bz = nz; }
  }
  if (bx < 0) return null;
  var tx = bx + 0.5 - e.x, tz = bz + 0.5 - e.y;
  var len = Math.sqrt(tx * tx + tz * tz);
  if (len < 1e-6) return null;
  return { x: tx / len, z: tz / len };
}

/* --- projectiles -------------------------------------------------------
   Enemy fireballs are NOT hitscan. A slow bolt you can strafe is the entire
   difference between an imp pack and a grunt pack, and it is what makes
   cover mean something. One shared geometry, one material per projectile
   look, alphaTest so they stay in the opaque queue like every other sprite. */
var projectiles = [];
var PROJ_GEO = null;

function glowTexture(size, stops) {
  var c = document.createElement('canvas');
  c.width = c.height = size;
  var g = c.getContext('2d');
  var grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (var i = 0; i < stops.length; i++) grad.addColorStop(stops[i][0], stops[i][1]);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  var tex = new T.CanvasTexture(c);
  tex.magFilter = T.NearestFilter;      // chunky, matches the rest of the art
  tex.minFilter = T.NearestFilter;
  tex.generateMipmaps = false;
  return tex;
}

function makeProjectile(e, tx, tz) {
  var shot = e.def.shot;
  if (!PROJ_GEO) PROJ_GEO = new T.PlaneGeometry(1, 1);
  var dx = tx - e.x, dz = tz - e.y;
  var len = Math.sqrt(dx * dx + dz * dz) || 1;
  // A little spread so a pack does not land in one perfect line.
  var a = (Math.random() - 0.5) * 0.14;
  var ca = Math.cos(a), sa = Math.sin(a);
  var ux = dx / len, uz = dz / len;
  var mat = new T.MeshBasicMaterial({
    map: glowTexture(32, [[0, '#fff6d8'], [0.45, '#ffd24a'], [0.8, '#e8631f'], [1, 'rgba(140,31,20,0)']]),
    alphaTest: 0.4, transparent: false, side: T.DoubleSide
  });
  var m = new T.Mesh(PROJ_GEO, mat);
  m.frustumCulled = false;
  var s = shot.radius * 2;
  m.scale.set(s, s, s);
  m.position.set(e.x, 0.55, e.y);
  levelGroup.add(m);
  projectiles.push({
    x: e.x, y: e.y, vx: (ux * ca - uz * sa) * shot.speed,
    vz: (ux * sa + uz * ca) * shot.speed,
    dmg: shot.dmg, r: shot.radius, life: 4, mesh: m
  });
}

function dropProjectile(i) {
  var p = projectiles[i];
  levelGroup.remove(p.mesh);
  p.mesh.material.dispose();             // each bolt owns its texture
  projectiles.splice(i, 1);
}

function updateProjectiles(dt) {
  for (var i = projectiles.length - 1; i >= 0; i--) {
    var p = projectiles[i];
    p.life -= dt;
    p.x += p.vx * dt;
    p.y += p.vz * dt;
    var hitPlayer = !playerDead &&
      (p.x - P.x) * (p.x - P.x) + (p.y - P.y) * (p.y - P.y) < (p.r + 0.3) * (p.r + 0.3);
    if (p.life <= 0 || hitPlayer || isSolid(Math.floor(p.x), Math.floor(p.y))) {
      if (hitPlayer && !playerDead) {
        hurtPlayer(p.dmg[0] + Math.floor(Math.random() * (p.dmg[1] - p.dmg[0] + 1)),
                   p.x, p.y);
        sfx('boom', panOf(p.x, p.y));
      }
      dropProjectile(i);
    }
  }
}

/* One attack, resolved at release time rather than at windup time: the player
   has had the whole windup to step aside, and a hit that lands anyway would
   feel arbitrary. Returns whether it connected. */
function releaseAttack(e, dist, sees) {
  var shot = e.def.shot;
  if (dist <= e.def.meleeRange && sees) {
    var lo = e.def.meleeDmg[0], hi = e.def.meleeDmg[1];
    hurtPlayer(lo + Math.floor(Math.random() * (hi - lo + 1)), e.x, e.y);
    sfx('claw', panOf(e.x, e.y));
    return true;
  }
  if (shot && sees && dist <= shot.range) {
    makeProjectile(e, P.x, P.y);
    sfx('fireball', panOf(e.x, e.y));
    return true;
  }
  return false;
}

/* Gunfire is audible through walls, and this is what makes the flow field
   load-bearing rather than decorative. An enemy woken by noise can never see
   the player, so direct seek would pile it into the nearest corner and grind;
   the field is the only thing that walks it across the map to reach you.
   Doom does the same, and it is why a shotgun shot is a commitment. */
function alertNoise(wx, wz, radius) {
  var r2 = radius * radius;
  for (var i = 0; i < enemies.length; i++) {
    var e = enemies[i];
    if (e.state !== 'idle') continue;
    var dx = e.x - wx, dz = e.y - wz;
    if (dx * dx + dz * dz > r2) continue;
    e.state = 'chase';
    sfx('sight', panOf(e.x, e.y));
  }
}

function updateEnemies(dt) {
  var px = P.x, pz = P.y;
  for (var i = enemies.length - 1; i >= 0; i--) {
    var e = enemies[i];
    e.t += dt;
    e.flash = Math.max(0, e.flash - dt * 6);

    // Corpses are not simulated: frame 1 of the sprite IS the corpse, and it
    // stays where it fell for the rest of the level, as Doom's do.
    if (e.state === 'dead') continue;

    var dx = px - e.x, dz = pz - e.y;
    var dist = Math.hypot(dx, dz);
    var sees = dist < e.def.wakeRange && losClear(e.x, e.y, px, pz);

    if (e.state === 'idle') {
      if (sees || dist < 4) {
        e.state = 'chase';
        // The wake-up cry is the player's warning that something is coming.
        // Hearing it is worth more than seeing it.
        sfx(dist > 12 ? 'growl' : 'sight', panOf(e.x, e.y));
      }
      continue;
    }
    if (e.state === 'pain') {
      e.painT -= dt;
      if (e.painT <= 0) e.state = 'chase';
      continue;
    }

    // Attack: wind up, then decide again at release. A ranged kind must be
    // allowed to start a windup from outside its own melee range, or an imp
    // would only ever throw fireballs at a player standing on its head.
    if (e.windup > 0) {
      e.windup -= dt;
      if (e.windup <= 0) {
        if (!releaseAttack(e, dist, sees)) e.atkCd = 0.3;   // whiffed: retry soon
      }
      continue;
    }

    e.atkCd -= dt;
    // Pain stagger is capped per burst: without a cap a fast-firing weapon
    // can hold an enemy in pain forever, which is not difficulty, it is a bug.
    e.painBurst = Math.max(0, e.painBurst - dt * 0.7);

    var shot = e.def.shot;
    var inReach = dist <= e.def.meleeRange;
    var inFire = !!shot && sees && dist <= shot.range;
    if (inReach || inFire) {
      if (e.atkCd <= 0) { e.windup = e.def.windup; e.atkCd = shot ? shot.cool : e.def.atkCd; }
      continue;
    }

    // Straight at the player when visible; follow the field when not. An
    // alerted enemy keeps coming even through walls -- that is Doom.
    var nx = dx / dist, nz = dz / dist;
    var dir = sees ? null : flowDir(e);
    if (!dir) dir = { x: nx, z: nz };
    var np = moveCircle(e.x, e.y, dir.x * e.def.speed * dt, dir.z * e.def.speed * dt, e.def.radius);
    e.x = np.x; e.y = np.y;
  }
}

/* =====================================================================
   [10] COMBAT -- hitscan raymarch, weapons, player damage
   ===================================================================== */

var WEAPONS = {
  pistol: { name: 'PISTOL', dmg: [6, 15], per: 1, cooldown: 0.36, spread: 0.014, range: 32, sfx: 'pistol' },
  shotgun: { name: 'SHOTGUN', dmg: [5, 10], pellets: 7, per: 1, cooldown: 0.85, spread: 0.055, range: 18, sfx: 'shotgun' },
  chaingun: { name: 'CHAINGUN', dmg: [4, 9], per: 1, cooldown: 0.1, spread: 0.03, range: 32, sfx: 'chaingun' },
  plasma: { name: 'PLASMA', dmg: [12, 20], per: 1, cooldown: 0.14, spread: 0.02, range: 40, sfx: 'plasma' }
};

var weapon = 'pistol';
var fireCooldown = 0;
var firing = false;
var playerDead = false;

function aimDir() {
  // Same convention as movement: forward is (-sin yaw, 0, -cos yaw).
  var cp = Math.cos(P.pitch);
  return { x: -Math.sin(P.yaw) * cp, y: Math.sin(P.pitch), z: -Math.cos(P.yaw) * cp };
}

/* March the ray in small steps; stop at the first wall or the first enemy
   whose vertical band and horizontal radius both contain the sample. */
function traceShot(ox, oz, dir) {
  var step = 0.06;
  var oy = CFG.eyeHeight;
  for (var d = step; d <= 40; d += step) {
    var x = ox + dir.x * d, z = oz + dir.z * d, y = oy + dir.y * d;
    if (y < 0 || y > CFG.wallHeight) return { kind: 'plane', d: d, x: x, z: z };
    if (isSolid(Math.floor(x), Math.floor(z))) return { kind: 'wall', d: d, x: x, z: z };
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      if (e.state === 'dead') continue;
      var ex = e.x - x, ez = e.y - z;
      var r = e.def.radius + 0.06;
      if (ex * ex + ez * ez < r * r && y >= 0 && y <= e.def.spriteH) {
        return { kind: 'enemy', enemy: e, d: d, x: x, z: z };
      }
    }
    // barrels sit in front of everything else at the same depth test
    for (var p = 0; p < props.length; p++) {
      var pr = props[p];
      var bx = pr.x - x, bz = pr.y - z;
      if (bx * bx + bz * bz < 0.32 * 0.32 && y >= 0 && y <= pr.def.h) {
        return { kind: 'prop', prop: pr, d: d, x: x, z: z };
      }
    }
  }
  return { kind: 'none', d: 40 };
}

function tryFire() {
  if (playerDead || fireCooldown > 0) return false;
  var w = WEAPONS[weapon];
  if (P.ammo[weapon] < w.per) { sfx('empty'); fireCooldown = 0.4; say('OUT OF AMMO'); return false; }
  P.ammo[weapon] -= w.per;
  fireCooldown = w.cooldown;
  stats.shots++;
  sfx(w.sfx);
  vm.kick = 1;
  vm.flash = 0.06;
  // A shot is heard, not just seen. The radius is the weapon's own reach, cut
  // off so the plasma rifle does not wake the entire map from across it.
  alertNoise(P.x, P.y, Math.min(w.range, 16));
  hudDirty = true;

  var base = aimDir();
  var shots = w.pellets || 1;
  var hitEnemy = false;
  for (var s = 0; s < shots; s++) {
    var dir = base;
    if (w.spread > 0) {
      // jitter yaw/pitch rather than the direction vector: keeps it normalised
      var oy = P.yaw + (Math.random() - 0.5) * w.spread * 2;
      var op = clamp(P.pitch + (Math.random() - 0.5) * w.spread * 2, -CFG.pitchClamp, CFG.pitchClamp);
      var cp = Math.cos(op);
      dir = { x: -Math.sin(oy) * cp, y: Math.sin(op), z: -Math.cos(oy) * cp };
    }
    var hit = traceShot(P.x, P.y, dir);
    if (hit.kind === 'enemy') {
      hitEnemy = true;
      stats.hits++;
      var lo = w.dmg[0], hi = w.dmg[1];
      hurtEnemy(hit.enemy, lo + Math.floor(Math.random() * (hi - lo + 1)));
    } else if (hit.kind === 'prop') {
      hitEnemy = true;
      stats.hits++;
      var lo2 = w.dmg[0], hi2 = w.dmg[1];
      hurtProp(hit.prop, lo2 + Math.floor(Math.random() * (hi2 - lo2 + 1)));
    }
  }
  if (hitEnemy) flashHit();
  return true;
}

/* Standing in lava burns; standing in mud does not. Deliberately asymmetric:
   a hazard the player must cross under fire is interesting, a hazard that
   merely slows them is scenery. */
var lavaT = 0;
function updateTerrain(dt) {
  if (groundAt(Math.floor(P.x), Math.floor(P.y)) !== 3) { lavaT = 0; return; }
  lavaT -= dt;
  if (lavaT > 0) return;
  lavaT = CFG.lavaStep;
  sfx('pain');
  hurtPlayer(CFG.lavaDps * CFG.lavaStep);
}

function hurtPlayer(dmg, fromX, fromY) {
  if (playerDead || dmg <= 0) return;
  glanceAt(fromX, fromY);
  // armor eats 50% until it runs out
  if (P.armor > 0) {
    var absorbed = Math.min(P.armor, Math.ceil(dmg / 2));
    P.armor -= absorbed;
    dmg -= absorbed;
  }
  P.hp -= dmg;
  stats.dmgTaken += dmg;
  sfx('pain');
  flashDamage();
  hudDirty = true;
  if (P.hp <= 0) { P.hp = 0; onPlayerDeath(); }
}

function onPlayerDeath() {
  playerDead = true;
  firing = false;
  P.vx = P.vy = 0;
  sfx('die');
  var o = document.getElementById('overlay');
  o.classList.remove('hidden');
  o.innerHTML = '<h1>YOU DIED</h1><h2>' + (currentLevel ? currentLevel.name : '') + '</h2>' +
    '<p>Kills: ' + stats.kills + '</p><div class="row"><button class="go" id="btn-retry">RETRY</button></div>';
  var b = document.getElementById('btn-retry');
  if (b) b.addEventListener('click', function () { revivePlayer(); });
}

function revivePlayer() {
  playerDead = false;
  P.hp = P.hpMax;
  P.armor = 0;
  document.getElementById('overlay').classList.add('hidden');
  loadLevel(levelIndex);
}

function flashDamage() {
  var el = document.getElementById('dmg');
  if (!el) return;
  el.style.opacity = '0.55';
  setTimeout(function () { el.style.opacity = '0'; }, 90);
}

/* A hit landed. The hit marker is drawn once at boot and only its opacity is
   toggled, so a chaingun at full rate still costs nothing per shot. */
var hitTimer = 0;
function flashHit() {
  var el = document.getElementById('xh');
  if (!el) return;
  el.style.opacity = '1';
  clearTimeout(hitTimer);
  hitTimer = setTimeout(function () { el.style.opacity = '0'; }, 70);
}

/* Four ticks radiating from a gap at the centre: the classic hit marker, and
   the only on-screen confirmation that a shot connected. */
function drawHitMarker() {
  var el = document.getElementById('xh');
  if (!el) return;
  var g = el.getContext('2d');
  var n = el.width, c = n / 2;
  var len = Math.max(2, Math.round(n / 8)), gap = Math.round(n / 5);
  g.clearRect(0, 0, n, n);
  g.fillStyle = '#ff5a3c';
  for (var i = 0; i < 4; i++) {
    var dx = (i & 1) ? 1 : -1, dy = (i & 2) ? 1 : -1;
    var x = c + dx * gap, y = c + dy * gap;
    g.fillRect(dx > 0 ? x : x - len, dy > 0 ? y : y - len, len, len);
  }
}

/* =====================================================================
   [13] ITEMS -- pickups, doors, exit, barrels.

   Pickups reuse the enemy char-map pipeline, so a new one is data: an
   ITEM_ART entry, an SPRITE_PAL entry and an ITEM_DEFS row. Doors and the
   exit beam are real geometry, not billboards.

   CENTRELINE RULE (see [03b]): in a mirrored half-row, half position 7 lands
   on BOTH centre columns. A row ending in a fill char there is solid; ending
   it in '.' opens a 2px gap that the outline pass paints black.
   ===================================================================== */

var ITEM_ART = {
  // white first-aid box with a red cross
  medkit: [
    '.wwwwwwr', '.wwwwwwr', '.wwwwwwr', 'rrrrrrrr',
    'rrrrrrrr', '.wwwwwwr', '.wwwwwwr', '.wwwwwwr'
  ],
  // same box, gold-trimmed: reads as "the big one" without new shapes
  medkitBig: [
    'yyyyyyyy', 'ywwwwwww', '.wwwwwwr', 'rrrrrrrr',
    'rrrrrrrr', '.wwwwwwr', 'ywwwwwww', 'yyyyyyyy'
  ],
  // ammunition box: dark case, bright belt across the middle
  shells: [
    '........', '.ddddddd', '.dddyyyy', '.dddyyyy',
    '.ddddddd', '.mmmmmmm', '.mmmmmmm', '........'
  ],
  cells: [
    '........', '.ddddddd', '.dddcccc', '.dddcccc',
    '.ddddddd', '.mmmmmmm', '.mmmmmmm', '........'
  ],
  // armour vest: light shoulder straps over a dark chest, dark hem
  armor: [
    '....llll', '..llllll', '.llldddd', '.llldddd',
    '.llldddd', '.lllllll', '..dddddd', '........'
  ],
  armorBig: [
    '....yyyy', '..yyyyyy', '.yyydddd', '.yyydddd',
    '.yyydddd', '.yyyyyyy', '..dddddd', '........'
  ],
  // Weapons read by silhouette height and hue, not by outline: mirroring makes
  // every sprite bilaterally symmetric, so a side-on gun is not available.
  // Half position 7 must be the BRIGHT colour on body rows -- a dark half[7]
  // draws a 2px seam down the middle and splits the sprite into two blocks.
  shotgun: [
    '........', '........', '..dddddd', '.dllllll',
    '.dllllll', '..dddddd', '........', '........'
  ],
  chaingun: [
    '........', '.ddddddd', '.dllllll', '.dmmmmmm',
    '.dmmmmmm', '.dllllll', '.ddddddd', '........'
  ],
  // energy cell: bright coil with two dark slots, so it never reads as a blob
  plasma: [
    '........', '....cccc', '..cccccc', '..ccddcc',
    '..ccddcc', '..cccccc', '....cccc', '........'
  ],
  keycard: [
    '........', '..mmmmmm', '.mmlllll', '.mmlllll',
    '.mmlllll', '..mmmmmm', '........', '........'
  ],
  // cylinder: dark rims top and bottom, body wider between them
  barrel: [
    '...ddddd', '..dmmmmm', '..dyyyyy', '..dyyyyy',
    '..dmmmmm', '..dmmmmm', '..dmmmmm', '...ddddd'
  ]
};

var SPRITE_PAL_ITEM = {
  d: '#241a1e', m: '#8c7a6a', l: '#c8bba8', y: '#ffd24a',
  w: '#efe4d2', r: '#d0342c', c: '#58c8ff'
};

var ITEM_DEFS = {
  'item:health':     { sprite: 'medkit',    h: 0.40, msg: '+10 HEALTH',  sfx: 'pickup',
                        apply: function () { P.hp = Math.min(P.hpMax, P.hp + 10); } },
  'item:healthbig':  { sprite: 'medkitBig', h: 0.62, msg: '+50 HEALTH',  sfx: 'pickup',
                        apply: function () { P.hp = Math.min(P.hpMax, P.hp + 50); } },
  'item:shells':     { sprite: 'shells',    h: 0.34, msg: '+8 SHELLS',   sfx: 'pickup',
                        apply: function () { P.ammo.shotgun += 8; } },
  'item:cells':      { sprite: 'cells',     h: 0.34, msg: '+20 CELLS',   sfx: 'pickup',
                        apply: function () { P.ammo.plasma += 20; } },
  'item:armor':      { sprite: 'armor',     h: 0.44, msg: '+25 ARMOR',   sfx: 'pickup',
                        apply: function () { P.armor = Math.min(P.armorMax, P.armor + 25); } },
  'item:armorbig':   { sprite: 'armorBig',  h: 0.66, msg: '+100 ARMOR', sfx: 'pickup',
                        apply: function () { P.armor = P.armorMax; } },

  'weapon:shotgun':  { sprite: 'shotgun',  h: 0.34, msg: 'YOU GOT A SHOTGUN', sfx: 'weaponUp', once: true,
                        apply: function () { P.ammo.shotgun += 12; setWeapon('shotgun'); } },
  'weapon:chaingun': { sprite: 'chaingun', h: 0.30, msg: 'YOU GOT A CHAINGUN', sfx: 'weaponUp', once: true,
                        apply: function () { P.ammo.chaingun += 40; setWeapon('chaingun'); } },
  'weapon:plasma':   { sprite: 'plasma',   h: 0.38, msg: 'YOU GOT THE PLASMA GUN', sfx: 'weaponUp', once: true,
                        apply: function () { P.ammo.plasma += 40; setWeapon('plasma'); } },

  'key:red':         { sprite: 'keycard',  h: 0.28, msg: 'RED KEYCARD',  sfx: 'pickup', once: true,
                        apply: function () { P.keys.red = true; } },
  'key:blue':        { sprite: 'keycard',  h: 0.28, msg: 'BLUE KEYCARD', sfx: 'pickup', once: true,
                        apply: function () { P.keys.blue = true; } },

  'barrel':          { sprite: 'barrel',   h: 0.52, msg: '', sfx: null, prop: true, hp: 20 }
};

/* Ammo is per-weapon, so a shells box means nothing until you hold the
   shotgun -- which is the point: weapon pickups become meaningful. */
var WEAPON_ORDER = ['pistol', 'shotgun', 'chaingun', 'plasma'];

function setWeapon(name) {
  if (!WEAPONS[name]) return;
  if (WEAPON_ORDER.indexOf(name) > WEAPON_ORDER.indexOf(weapon)) {
    weapon = name;
    fireCooldown = 0;
    hudDirty = true;
  }
}

var items = [];        // live pickups
var props = [];        // barrels (shootable, explode)
var exitBeam = null;
var levelDone = false;

function makeItem(kind, wx, wz) {
  var def = ITEM_DEFS[kind];
  if (!def) return null;
  var frame = 0;
  var mesh;
  if (def.prop) {
    mesh = makePropMesh(def);
  } else {
    var pal = Object.create(SPRITE_PAL_ITEM);
    var art = ITEM_ART[def.sprite];
    if (!art) throw new Error('ITEM_DEFS["' + kind + '"] names sprite "' + def.sprite + '" which has no ITEM_ART entry');
    var tex = getSpriteTex('_item_' + def.sprite, 0, art, pal);
    var geo = new T.PlaneGeometry(def.h * 2, def.h);
    var mat = new T.MeshBasicMaterial({
      map: tex, alphaTest: 0.5, transparent: false, side: T.DoubleSide
    });
    mesh = new T.Mesh(geo, mat);
    mesh.position.set(wx, def.h / 2 + 0.06, wz);
    levelGroup.add(mesh);
  }
  var rec = { kind: kind, def: def, x: wx, y: wz, mesh: mesh,
              taken: false, phase: Math.random() * Math.PI * 2,
              hp: def.hp || 0, bob: 0 };
  if (def.prop) { props.push(rec); } else { items.push(rec); }
  return rec;
}

/* Barrels are a cylinder, not a flat card -- a billboard barrel seen edge-on
   would vanish. Lambert so the level lights affect it like the walls do. */
function makePropMesh(def) {
  var geo = new T.CylinderGeometry(0.26, 0.26, def.h, 10);
  var mat = new T.MeshLambertMaterial({ color: 0x4a6a3a });
  var mesh = new T.Mesh(geo, mat);
  mesh.position.set(0, def.h / 2, 0);
  return mesh;
}

function spawnMapItems(level) {
  items.length = 0;
  props.length = 0;
  for (var i = 0; i < level.items.length; i++) {
    var it = level.items[i];
    makeItem(it.kind, it.cx + 0.5, it.cy + 0.5);
  }
}

function hasAnyKey() { return P.keys.red || P.keys.blue; }

/* Pickups bob and spin-free face the player; barrels do not move. */
function updateItems(dt, t) {
  var px = P.x, py = P.y;

  for (var i = items.length - 1; i >= 0; i--) {
    var it = items[i];
    it.bob = Math.sin(t * 2.2 + it.phase) * 0.05;
    it.mesh.position.y = it.def.h / 2 + 0.10 + it.bob;
    it.mesh.rotation.set(0, Math.atan2(px - it.x, py - it.y), 0);

    var dx = px - it.x, dy = py - it.y;
    if (dx * dx + dy * dy < 0.55 * 0.55) takeItem(it, i);
  }

  for (var p = props.length - 1; p >= 0; p--) {
    var pr = props[p];
    pr.mesh.rotation.set(0, Math.atan2(px - pr.x, py - pr.y), 0);
  }

  if (exitBeam) {
    exitBeam.rotation.y = t * 1.4;
    exitBeam.material.opacity = 0.28 + 0.14 * Math.sin(t * 3);
  }
}

function takeItem(it, index) {
  it.taken = true;
  levelGroup.remove(it.mesh);
  it.mesh.geometry.dispose();
  it.mesh.material.dispose();
  items.splice(index, 1);

  it.def.apply();
  hudDirty = true;
  if (it.def.sfx) sfx(it.def.sfx);
  if (it.def.msg) say(it.def.msg);
}

function hurtProp(pr, dmg) {
  pr.hp -= dmg;
  if (pr.hp > 0) { sfx('hitFlesh'); return true; }
  explodeProp(pr);
  return false;
}

/* Barrels are the classic area-damage prop: they hurt enemies AND the player,
   which is what makes placing them a decision rather than free score. */
function explodeProp(pr) {
  var idx = props.indexOf(pr);
  if (idx >= 0) props.splice(idx, 1);
  levelGroup.remove(pr.mesh);
  pr.mesh.geometry.dispose();
  pr.mesh.material.dispose();

  sfx('shotgun');
  var R = 2.4;
  for (var i = enemies.length - 1; i >= 0; i--) {
    var e = enemies[i];
    if (e.state === 'dead') continue;
    if (Math.hypot(e.x - pr.x, e.y - pr.y) < R) hurtEnemy(e, 30 + Math.floor(Math.random() * 25));
  }
  if (Math.hypot(P.x - pr.x, P.y - pr.y) < R) hurtPlayer(18, pr.x, pr.y);
}

/* --- doors ------------------------------------------------------------- */

/* A door cell is a full block that retracts into the floor. isSolid() already
   treats it as solid until open >= 0.9, so the collision and the visual are
   driven by the same number and cannot disagree. */
function buildDoors(level) {
  var tex = makeTex(64, function (g, s) { doorPattern(g, s); });
  levelTextures.push(tex);
  var mat = new T.MeshLambertMaterial({ map: tex });
  var geo = new T.BoxGeometry(0.98, 1, 0.98);

  for (var i = 0; i < level.doors.length; i++) {
    var d = level.doors[i];
    var mesh = new T.Mesh(geo, mat);
    mesh.position.set(d.cx + 0.5, CFG.wallHeight / 2, d.cy + 0.5);
    mesh.frustumCulled = false;
    levelGroup.add(mesh);
    d.mesh = mesh;
    d.open = 0;
    d.hold = 0;
  }
}

function doorPattern(g, s) {
  noiseFill(g, s, [92, 74, 46], 0.35, 1234);
  // hazard chevrons: unmistakably "this thing moves"
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(20,10,6,0.75)';
  for (var i = -s; i < s * 2; i += 20) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i + s, s); g.stroke();
  }
  g.fillStyle = 'rgba(255,180,0,0.18)';
  g.fillRect(0, 0, s, 6);
  g.fillRect(0, s - 6, s, 6);
}

function updateDoors(dt) {
  var L = currentLevel;
  if (!L || !L.doors.length) return;
  var RATE = 1 / 0.5;                 // fully open in half a second
  for (var i = 0; i < L.doors.length; i++) {
    var d = L.doors[i];
    if (d.open >= 1) { d.hold -= dt; }
    var near = Math.hypot(P.x - (d.cx + 0.5), P.y - (d.cy + 0.5)) < CFG.doorRange;
    if (d.ch === 'L') near = near && hasAnyKey();

    if (near) { d.hold = 2.5; d.open = Math.min(1, d.open + RATE * dt); }
    else if (d.hold > 0) { d.hold -= dt; }
    else { d.open = Math.max(0, d.open - RATE * dt); }

    if (d.open > 0.02 && d.open < 0.98 && !d.wasMoving) { d.wasMoving = true; sfx('doorOpen'); }
    if (d.open <= 0.02) d.wasMoving = false;

    // retract downward: the bottom stays pinned to the floor as it sinks
    var k = 1 - d.open;
    d.mesh.scale.y = Math.max(0.001, k);
    d.mesh.position.y = CFG.wallHeight * k / 2;
    d.mesh.visible = d.open < 0.999;
  }
}

/* --- exit ---------------------------------------------------------------- */

function buildExit(level) {
  var geo = new T.BoxGeometry(0.55, CFG.wallHeight, 0.55);
  var mat = new T.MeshBasicMaterial({
    color: 0xff3b1f, transparent: true, opacity: 0.34,
    blending: T.AdditiveBlending, depthWrite: false
  });
  exitBeam = new T.Mesh(geo, mat);
  exitBeam.position.set(level.exit.cx + 0.5, CFG.wallHeight / 2, level.exit.cy + 0.5);
  levelGroup.add(exitBeam);
}

function checkExit() {
  if (!currentLevel || levelDone || playerDead) return;
  var ex = currentLevel.exit;
  if (Math.abs(P.x - (ex.cx + 0.5)) < 0.45 && Math.abs(P.y - (ex.cy + 0.5)) < 0.45) {
    completeLevel();
  }
}

function completeLevel() {
  levelDone = true;
  firing = false;
  sfx('exit');
  var next = levelIndex + 1;
  var last = next >= LEVELS.length;
  if (next < LEVELS.length) markReached(next);
  var o = document.getElementById('overlay');
  o.classList.remove('hidden');
  o.innerHTML =
    '<h1>' + (last ? 'CAMPAIGN COMPLETE' : 'LEVEL COMPLETE') + '</h1>' +
    '<h2>' + (currentLevel ? currentLevel.name : '') + '</h2>' +
    '<p>Kills ' + stats.kills + ' &nbsp;/&nbsp; Shots ' + stats.shots +
    ' &nbsp;/&nbsp; Accuracy ' + (stats.shots ? Math.round(100 * stats.hits / stats.shots) : 0) + '%</p>' +
    '<div class="row"><button class="go" id="btn-next">' +
    (last ? 'PLAY AGAIN' : 'CONTINUE') + '</button>' +
    (LEVELS.length > 1 ? '<button class="go" id="btn-pick">SELECT SECTOR</button>' : '') +
    '</div>';
  var b = document.getElementById('btn-next');
  if (b) b.addEventListener('click', function () {
    o.classList.add('hidden');
    loadLevel(last ? 0 : next);
  });
  var pb = document.getElementById('btn-pick');
  if (pb) pb.addEventListener('click', function () { showPicker(); });
}

/* =====================================================================
   [13b] PICKER -- sector select with procedurally drawn thumbnails

   The ASCII map is already the picture, so a thumbnail is free: one fillRect
   per cell, coloured by the same legend the parser uses. No renderer round
   trip, no screenshot, no texture upload -- five 120x60 canvases cost less
   than one 64x64 texture and they stay crisp because they are not textured.
   ===================================================================== */

/* One colour per legend class. Wall chars keep their own identity here too, so
   the thumbnail of a brick map reads as brick before you have played it. */
var THUMB = {
  '#': '#5b5668', '%': '#8a3a26', '*': '#7a2438', '=': '#3d6060',
  '.': '#191519', ',': '#2c3320', '~': '#b8481a', '_': '#05040a',
  'D': '#8a6a20', 'S': '#8a6a20', 'L': '#b8902a',
  'p': '#7cf07c', 'x': '#ff3b1f', 'l': '#f0e0a0',
  'z': '#c05050', 'i': '#d07030', 'd': '#a03060', 'c': '#e04040',
  'h': '#60d060', 'H': '#60f060', 'a': '#d0c040', 'A': '#40c0d0',
  'r': '#4060d0', 'R': '#4080f0', 'k': '#f04040', 'K': '#4040f0',
  'b': '#6a7a30', '2': '#c0a060', '3': '#c0a060', '4': '#60a0c0'
};

function thumbOf(rows, fog, scale) {
  scale = scale || 3;
  var h = rows.length, w = rows[0].length;
  var cv = document.createElement('canvas');
  cv.width = w * scale; cv.height = h * scale;
  var g = cv.getContext('2d');
  // background is the level's own fog colour, so the picker previews the mood
  g.fillStyle = '#' + ('000000' + (fog >>> 0).toString(16)).slice(-6);
  g.fillRect(0, 0, cv.width, cv.height);
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var col = THUMB[rows[y][x]];
      if (col === undefined) continue;
      g.fillStyle = col;
      g.fillRect(x * scale, y * scale, scale, scale);
    }
  }
  return cv;
}

/* Progress lives in localStorage, which a file:// origin may refuse outright, so
   every access is guarded and the fallback is a plain object that dies with the
   tab. Losing your progress is not a crash. */
var SAVE_KEY = 'hellgrid.progress';
var progress = (function () {
  try {
    var raw = window.localStorage.getItem(SAVE_KEY);
    var p = raw ? JSON.parse(raw) : null;
    if (p && typeof p.reached === 'number') return p;
  } catch (e) { /* opaque origin or private mode */ }
  return { reached: 0 };
})();

function markReached(index) {
  if (index <= progress.reached) return;
  progress.reached = index;
  try { window.localStorage.setItem(SAVE_KEY, JSON.stringify(progress)); }
  catch (e) { /* nothing to do: the in-memory value still works this session */ }
}

function pickerOpen() {
  var o = document.getElementById('overlay');
  return o && !o.classList.contains('hidden') && !!document.getElementById('lv-row');
}

function togglePicker() {
  if (pickerOpen()) document.getElementById('overlay').classList.add('hidden');
  else showPicker();
}

function showPicker() {
  var o = document.getElementById('overlay');
  o.classList.remove('hidden');
  o.innerHTML =
    '<h1>HELLGRID</h1><h2>SELECT SECTOR</h2>' +
    '<p>WASD or arrows to move, mouse or Q/E to turn, Space or Ctrl to fire. ' +
    'Locked sectors open as you clear the one before them.</p>' +
    '<div class="row" id="lv-row"></div>';
  var row = document.getElementById('lv-row');
  for (var i = 0; i < LEVELS.length; i++) {
    var def = LEVELS[i];
    var btn = document.createElement('button');
    btn.className = 'lv';
    // Locked sectors stay visible and disabled: a greyed-out map you cannot
    // read the shape of is more tempting than one that is simply absent.
    btn.disabled = i > progress.reached;
    var rows = def.rows;
    btn.appendChild(thumbOf(rows, def.fog, 3));
    var cap = document.createElement('span');
    cap.textContent = (i + 1) + '. ' + def.name;
    btn.appendChild(cap);
    btn.addEventListener('click', (function (idx) {
      return function () { o.classList.add('hidden'); loadLevel(idx); };
    })(i));
    row.appendChild(btn);
  }
}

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
   [03b] SPRITE ART -- char-map pixel art.

   Every frame is authored as a stack of 8-char left halves that get
   mirrored into a 16-wide sprite. Mirroring is not a shortcut: it is what
   makes a front-facing creature read as a creature, and it makes a ragged
   row impossible by construction. '.' is transparent.

   Art authors only the FILL. The black rim is generated by outlinePass(),
   which paints a dark pixel wherever a transparent pixel touches an opaque
   one. Hand-placing outline chars is a trap here: because the halves are
   mirrored, an outline char at half position 7 lands on BOTH centre columns
   and draws a black stripe straight down the creature's chest.
   ===================================================================== */

function mirrorHalf(half) {
  var out = half;
  for (var i = half.length - 1; i >= 0; i--) out += half[i];
  return out;
}

var SPRITE_ART = {
  grunt: [
    // frame 0: standing. Read each row as a column profile.
    //
    // RULE: position 7 is the centreline. End a body row with a fill char
    // there to make it solid; end it with '.' to open a 2px gap (the outline
    // pass paints that gap black, which is what separates the legs).
    [
      '....f...',
      '...hhh..',
      '...hhhhh',
      '..hhhfff',
      '..fffyyf',
      '..hhffff',
      '..ssffff',
      '......ww',
      '......ss',
      '......ss',
      '.....hff',
      '.shhhhhh',
      '.shhhhhh',
      '.ss.ffff',
      '.ss.ffff',
      '.ss.ffff',
      '.ssfffff',
      '....sss.',
      '....sss.',
      '....sss.',
      '...sss..',
      '...sss..',
      '...sss..',
      '...sss..'
    ],
    // frame 1: corpse -- a flat lump in the bottom rows, eyes still open
    [
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '...ffff.',
      '.fffffff',
      'ffffffff',
      '.fffffff',
      '........'
    ]
  ],

  /* Imp: tan and brown, two horns, hunched. At 16px a face is not readable,
     so the horns carry the identity: they are the widest thing at the top of
     the silhouette and the only cue that survives being 40px tall on screen.
     Eyes sit at half-index 6 with half[7] empty -- mirroring then puts one
     eye at 6 and one at 9 with the generated outline between them. */
  imp: [
    [
      '...w....',
      '..ww....',
      '..wwhhhh',
      '...hhhhh',
      '...hhhy.',
      '...hhhhh',
      '...hhsss',
      '....hhhh',
      '.ddhhhhh',
      '.dbhhbbh',
      '.dbhhbbh',
      '..dhhhhh',
      '..bbbbbh',
      '..bbbbbh',
      '..dbbbbh',
      '....sss.',
      '....sss.',
      '....sss.',
      '....sss.',
      '....sss.',
      '...ssss.',
      '...ssss.',
      '...ssss.',
      '...ssss.'
    ],
    // frame 1: corpse
    [
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '...bbbb.',
      '.bbbbbbb',
      'dddddddd',
      '.ddddddd',
      '........'
    ]
  ],

  /* Demon: the one kind that fills its cell. Magenta-red bulk, horns swept
     straight out to the sprite edges rather than up, and a white tooth-line
     across the jaw -- the teeth are what make the lower half read as a mouth
     instead of a blob. */
  demon: [
    [
      '.w......',
      'www.....',
      '.wwbbbb.',
      '..wbbbb.',
      '..bbbbbb',
      '..bbbbyb',
      '..bbbwww',
      '..bbbbbb',
      '.dbbbbbd',
      'dbbbbbbd',
      'dbbbbbbd',
      'dbbbbbbd',
      'dbbbbbbd',
      '.dbbbbbd',
      '..dbbbbd',
      '..dbbbbd',
      '..dbbbbd',
      '..dbbbbd',
      '..dbbbbd',
      '..sss...',
      '..sss...',
      '..sss...',
      '.ssss...',
      '.ssss...'
    ],
    // frame 1: corpse
    [
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '..bbbb..',
      '.bbbbbbb',
      'dddddddd',
      '.ddddddd',
      '........'
    ]
  ],

  /* Baron: the boss, and the tallest thing in the level at spriteH 1.7.
     Green, because every other kind is warm -- hue, not shape, is what makes
     a boss read as a different tier. Broad shoulders that run to the sprite
     edges, a pinched waist, short dark legs. */
  baron: [
    [
      '.w......',
      '.ww.....',
      '.wwgggg.',
      '..gggggg',
      '..gggygg',
      '..gggggg',
      '..gggwww',
      '.lllllll',
      '.lllllll',
      '.lllllll',
      '..dggggd',
      '..dggggd',
      '..dggggd',
      '..dggggd',
      '..dggggd',
      '..dggggd',
      '..dggggd',
      '..dggggd',
      '..dggggd',
      '..ddd...',
      '..ddd...',
      '..ddd...',
      '.dddd...',
      '.dddd...'
    ],
    // frame 1: corpse
    [
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '..gggg..',
      '.ggggggg',
      'dddddddd',
      '.ddddddd',
      '........'
    ]
  ]
};

/* One hue family per enemy, warm-to-cool as the threat rises. Letters mean
   different things in each palette on purpose: the art is written against its
   own palette, so 'b' is a body tone for the imp and a body tone for the
   demon without the two having to agree on a colour. */
var SPRITE_PAL = {
  grunt: { s: '#5f1c1c', f: '#b23a2c', h: '#e8705a', y: '#ffd24a', w: '#efe4d2' },
  imp:   { s: '#2a1108', d: '#5a2c14', b: '#8a4a22', h: '#c8763c', y: '#ffd24a', w: '#e8dcc0' },
  demon: { s: '#2a0c14', d: '#5c1a28', b: '#a03448', y: '#ffe9a0', w: '#efe4d2' },
  baron: { s: '#141c0e', d: '#2c3c1a', g: '#5a7a3a', l: '#9ab86a', y: '#c8ff4a', w: '#efe4d2' }
};
var SPRITE_OUTLINE = '#08050a';

/* char rows -> colour grid, with a generated 1px dark rim. */
function gridFromChars(rows, pal) {
  var h = rows.length;
  var grid = [];
  for (var y = 0; y < h; y++) {
    var s = rows[y];
    var line = new Array(s.length);
    for (var x = 0; x < s.length; x++) line[x] = pal[s[x]] || null;
    grid.push(line);
  }
  var w = grid[0].length;
  var out = [];
  for (var oy = 0; oy < h; oy++) {
    var line2 = new Array(w);
    for (var ox = 0; ox < w; ox++) {
      if (grid[oy][ox]) { line2[ox] = grid[oy][ox]; continue; }
      // a transparent pixel touching opaque pixels belongs on the silhouette
      var touching =
        (oy > 0 && grid[oy - 1][ox]) || (oy < h - 1 && grid[oy + 1][ox]) ||
        (ox > 0 && grid[oy][ox - 1]) || (ox < w - 1 && grid[oy][ox + 1]);
      line2[ox] = touching ? SPRITE_OUTLINE : null;
    }
    out.push(line2);
  }
  return out;
}

/* Enemies and items are authored as 8- or 16-char halves and mirrored, which is
   why they are cheap to draw and why they are always bilaterally symmetric.
   View models do NOT go through here -- see gridFromChars(). */
function spriteGrid(art, pal) {
  var rows = [];
  for (var y = 0; y < art.length; y++) rows.push(mirrorHalf(art[y]));
  return gridFromChars(rows, pal);
}

/* Char-map -> CanvasTexture. One texture per frame, cached for the page
   lifetime: sprite art is static data, so it is built once and never
   regenerated per level (which keeps it out of the per-level leak story). */
var spriteTexCache = {};

/* `art`/`pal` default to the SPRITE_ART/SPRITE_PAL tables; callers that build
   art inline (items) pass their own. Cached by key either way. */
function getSpriteTex(kind, frame, art, pal) {
  var key = kind + ':' + frame;
  if (spriteTexCache[key]) return spriteTexCache[key];
  var grid = spriteGrid(art || SPRITE_ART[kind][frame], pal || SPRITE_PAL[kind]);
  var h = grid.length, w = grid[0].length;
  var c = document.createElement('canvas');
  c.width = w; c.height = h;
  var g = c.getContext('2d');
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var col = grid[y][x];
      if (!col) continue;
      g.fillStyle = col;
      g.fillRect(x, y, 1, 1);
    }
  }
  var t = new T.CanvasTexture(c);
  t.magFilter = T.NearestFilter;
  t.minFilter = T.NearestFilter;               // crisp pixels, no mip blur
  t.generateMipmaps = false;
  t.encoding = T.sRGBEncoding;
  t.__cached = true;                            // disposeLevel must skip these
  return (spriteTexCache[key] = t);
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

function sfx(name, pan) {
  if (muted || !actx || actx.state !== 'running') return;
  try { SFX_RECIPES[name] && SFX_RECIPES[name](pan || 0); } catch (e) { /* never let audio break a frame */ }
}

/* Stereo placement for something at a world position: project the offset onto
   the view's right vector. Forward is (-sin yaw, -cos yaw), so right is
   (cos yaw, -sin yaw). HRTF would be marginally nicer and costs more than it
   gives for a sound source that is always a flat sprite in a flat room. */
function panOf(wx, wz) {
  var dx = wx - P.x, dz = wz - P.y;
  var d = Math.sqrt(dx * dx + dz * dz);
  if (d < 1e-3) return 0;
  var rx = Math.cos(P.yaw), rz = -Math.sin(P.yaw);
  return clamp((dx * rx + dz * rz) / d, -1, 1) * 0.85;
}

/* --- synthesis primitives ------------------------------------------------
   Everything below is built from these two. A recipe is 2-6 lines, so an
   enemy kind or weapon can be added as data rather than as DSP code. */

function now() { return actx.currentTime; }

/* One filtered noise burst. The workhorse for impacts, explosions and
   mechanical clacks -- the character comes almost entirely from the filter. */
function noiseBurst(o) {
  o = o || {};
  // o.at places the burst on the audio clock instead of on "now". Sound effects
  // never set it; the music scheduler does, and that is the whole difference
  // between a scheduler and a timer that fires late.
  var t = o.at == null ? now() : o.at, dur = o.dur || 0.12;
  var src = actx.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = true;
  // random start offset so repeated shots are not bit-identical
  var off = Math.max(0, Math.random() * (noiseBuffer.duration - dur - 0.01));

  var filt = actx.createBiquadFilter();
  filt.type = o.type || 'bandpass';
  filt.frequency.value = o.freq || 1200;
  filt.Q.value = o.q == null ? 1 : o.q;
  if (o.freqEnd) {
    filt.frequency.setValueAtTime(o.freq, t);
    filt.frequency.exponentialRampToValueAtTime(Math.max(40, o.freqEnd), t + dur);
  }

  var g = actx.createGain();
  var peak = o.gain == null ? 0.5 : o.gain;
  // exponential ramps cannot reach 0, so go to a small floor then hard-set
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + (o.attack || 0.004));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

  src.connect(filt); filt.connect(g);
  outOf(g, o.pan || 0);
  src.start(t, off); src.stop(t + dur + 0.02);
}

/* One oscillator voice with an optional pitch slide and an exponential decay. */
function tone(o) {
  o = o || {};
  var t = o.at == null ? now() : o.at, dur = o.dur || 0.15;
  var osc = actx.createOscillator();
  osc.type = o.type || 'square';
  osc.frequency.setValueAtTime(o.freq || 220, t);
  if (o.freqEnd) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.freqEnd), t + dur);
  }

  var g = actx.createGain();
  var peak = o.gain == null ? 0.3 : o.gain;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + (o.attack || 0.006));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

  osc.connect(g);
  if (o.lp) {
    var f = actx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = o.lp;
    g.connect(f); outOf(f, o.pan || 0);
  } else {
    outOf(g, o.pan || 0);
  }
  osc.start(t); osc.stop(t + dur + 0.02);
}

/* Stereo placement from a -1..1 pan value. HRTF panning would cost more than
   it gives at this scale; a plain StereoPanner is enough and is cheap. */
function outOf(node, pan) {
  if (pan && actx.createStereoPanner) {
    var p = actx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    node.connect(p); p.connect(masterGain);
  } else {
    node.connect(masterGain);
  }
}

var SFX_RECIPES = {
  // --- player weapons ---
  pistol:   function (pan) { noiseBurst({ freq: 1800, freqEnd: 400, q: 0.8, dur: 0.09, gain: 0.45, pan: pan });
                              tone({ type: 'square', freq: 320, freqEnd: 90, dur: 0.07, gain: 0.22, pan: pan }); },
  shotgun:  function (pan) { noiseBurst({ type: 'lowpass', freq: 2600, freqEnd: 180, q: 0.6, dur: 0.28, gain: 0.6, pan: pan });
                              tone({ type: 'sawtooth', freq: 140, freqEnd: 45, dur: 0.22, gain: 0.3, pan: pan }); },
  chaingun: function (pan) { var d = 0.92 + Math.random() * 0.16;   // pitch jitter kills repetition fatigue
                              noiseBurst({ freq: 2200 * d, freqEnd: 700 * d, q: 1.2, dur: 0.06, gain: 0.34, pan: pan });
                              tone({ type: 'square', freq: 420 * d, freqEnd: 140, dur: 0.05, gain: 0.16, pan: pan }); },
  plasma:   function (pan) { tone({ type: 'sawtooth', freq: 900, freqEnd: 260, dur: 0.1, gain: 0.24, pan: pan });
                              noiseBurst({ type: 'highpass', freq: 3000, dur: 0.06, gain: 0.16, pan: pan }); },
  empty:    function ()    { tone({ type: 'square', freq: 1400, freqEnd: 900, dur: 0.04, gain: 0.12 }); },

  // --- damage ---
  pain:     function ()    { tone({ type: 'sawtooth', freq: 190, freqEnd: 70, dur: 0.22, gain: 0.34, lp: 900 });
                              noiseBurst({ type: 'lowpass', freq: 700, dur: 0.16, gain: 0.2 }); },
  die:      function ()    { tone({ type: 'sawtooth', freq: 240, freqEnd: 40, dur: 0.9, gain: 0.4, lp: 700 });
                              noiseBurst({ type: 'lowpass', freq: 900, freqEnd: 120, dur: 0.8, gain: 0.3 }); },
  hitFlesh: function (pan) { noiseBurst({ type: 'lowpass', freq: 1100, freqEnd: 300, dur: 0.08, gain: 0.3, pan: pan }); },
  killPop:  function (pan) { noiseBurst({ type: 'lowpass', freq: 1600, freqEnd: 90, dur: 0.3, gain: 0.4, pan: pan });
                              tone({ type: 'sawtooth', freq: 300, freqEnd: 50, dur: 0.26, gain: 0.24, pan: pan }); },

  // --- enemies --- a kind is told apart by pitch, not by a new algorithm:
  // the same two primitives at three octaves read as three creatures.
  sight:    function (pan) { tone({ type: 'sawtooth', freq: 150, freqEnd: 420, dur: 0.3, gain: 0.26, lp: 1200, pan: pan });
                              noiseBurst({ type: 'bandpass', freq: 600, freqEnd: 1600, q: 3, dur: 0.28, gain: 0.14, pan: pan }); },
  growl:    function (pan) { tone({ type: 'sawtooth', freq: 95, freqEnd: 60, dur: 0.42, gain: 0.3, lp: 700, pan: pan });
                              noiseBurst({ type: 'lowpass', freq: 500, freqEnd: 160, dur: 0.4, gain: 0.2, pan: pan }); },
  claw:     function (pan) { noiseBurst({ type: 'bandpass', freq: 2400, freqEnd: 400, q: 1.4, dur: 0.13, gain: 0.34, pan: pan });
                              tone({ type: 'square', freq: 220, freqEnd: 70, dur: 0.1, gain: 0.18, pan: pan }); },
  fireball: function (pan) { tone({ type: 'sawtooth', freq: 520, freqEnd: 120, dur: 0.24, gain: 0.28, lp: 2000, pan: pan });
                              noiseBurst({ type: 'bandpass', freq: 1400, freqEnd: 300, q: 1.2, dur: 0.22, gain: 0.2, pan: pan }); },
  boom:     function (pan) { noiseBurst({ type: 'lowpass', freq: 1800, freqEnd: 60, dur: 0.5, gain: 0.5, pan: pan });
                              tone({ type: 'sawtooth', freq: 110, freqEnd: 30, dur: 0.45, gain: 0.34, lp: 500, pan: pan }); },

  // --- world ---
  doorOpen: function (pan) { tone({ type: 'sawtooth', freq: 90, freqEnd: 260, dur: 0.5, gain: 0.22, lp: 1400, pan: pan });
                              noiseBurst({ type: 'bandpass', freq: 500, freqEnd: 1800, q: 2, dur: 0.5, gain: 0.14, pan: pan }); },
  pickup:   function ()    { tone({ type: 'square', freq: 660, freqEnd: 1320, dur: 0.1, gain: 0.2 });
                              tone({ type: 'square', freq: 990, freqEnd: 1980, dur: 0.09, gain: 0.12 }); },
  weaponUp: function ()    { tone({ type: 'sawtooth', freq: 330, freqEnd: 990, dur: 0.24, gain: 0.26, lp: 2400 }); },
  exit:     function ()    { tone({ type: 'square', freq: 440, dur: 0.14, gain: 0.22 });
                              tone({ type: 'square', freq: 660, dur: 0.14, gain: 0.22 });
                              tone({ type: 'square', freq: 880, dur: 0.3, gain: 0.22 }); }
};

/* --- music: a lookahead scheduler ---------------------------------------

   There is no timer here. musicTick() runs off the frame loop and puts the next
   ~160ms of 16th notes onto the audio clock; the browser plays them sample-
   accurately whenever it gets to them. Driving it from requestAnimationFrame
   rather than setInterval is the whole design: rAF stops when the tab is hidden,
   so the music stops with it, and there is no second clock to keep in step.

   The riff is data -- two 8-step phrases of semitones from the root, played
   alternately. The flat second and the tritone do most of the work; those two
   intervals are what separates "hell" from "moody", and no amount of reverb
   will substitute for them.

   Every voice below is a primitive from earlier in this section. Nothing here is
   new DSP, only arrangement, which is the point of having the primitives. */

var MUSIC = {
  tempo: 132,         // BPM. A 16th note is 60/tempo/4 seconds long.
  look: 0.16,         // seconds of audio scheduled ahead of the clock
  // Semitones from the root, one entry per 16th, null for a rest. 1 and 6 are
  // the flat second and the tritone; 3 is the minor third that lets the second
  // phrase land somewhere rather than nowhere.
  phrases: [
    [0, null, 0, 1, 0, null, 6, null],
    [0, null, 0, 1, 0, 3, 6, 1]
  ],
  // Root per map, MIDI note: each sits a step or two under the last, so the
  // campaign darkens as it goes without any map having to say so. 38 is D2.
  roots: [38, 36, 34, 33, 31]
};

var musStep = 0, musNext = 0, musRoot = 38, musTempo = MUSIC.tempo;

function hz(semi) { return 440 * Math.pow(2, (semi - 69) / 12); }

/* One 16th note, placed at audio time t. Step 0 of every phrase is the downbeat,
   so the bass, the sub and the kick all land together there and nowhere else.

   The gains are measured, not guessed: rendered offline through the same chain,
   the bed sits about 6dB under a steady stream of shotgun fire, which is loud
   enough to hear on laptop speakers and quiet enough to stay out of the way of
   the gunshot that is about to kill you. */
function musicNote(step, t) {
  var s = step & 7;
  var note = MUSIC.phrases[(step >> 3) % MUSIC.phrases.length][s];
  if (note != null) {
    tone({ type: 'sawtooth', freq: hz(musRoot + note), dur: 0.17, gain: 0.18,
           lp: 520, at: t });
    if (s === 0) tone({ type: 'square', freq: hz(musRoot - 12 + note),
                        dur: 0.3, gain: 0.13, lp: 300, at: t });
  }
  if (s === 0 || s === 4) {
    noiseBurst({ type: 'lowpass', freq: 200, freqEnd: 45, dur: 0.14, gain: 0.38, at: t });
  }
  if (s & 1) noiseBurst({ type: 'highpass', freq: 6000, dur: 0.03, gain: 0.07, at: t });
}

function musicTick() {
  if (muted || !actx || actx.state !== 'running') return;
  var t = actx.currentTime;
  // Unseeded, muted, or back from a hidden tab: the queue is behind the clock.
  // Reseeding is the correct response in all three -- scheduling the backlog
  // would fire every missed note at once.
  if (musNext < t) musNext = t + 0.05;
  var spb = 60 / musTempo / 4;
  while (musNext < t + MUSIC.look) {
    musicNote(musStep, musNext);
    musNext += spb;
    musStep++;
  }
}

function toggleMute() {
  muted = !muted;
  if (!muted) audioResume();
  say(muted ? 'SOUND OFF' : 'SOUND ON');
}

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
  hud.ammo.textContent = String(P.ammo[weapon] || 0);
  hud.armor.textContent = String(P.armor);
  hud.keys.textContent = (P.keys.red ? 'R' : '') + (P.keys.blue ? 'B' : '') || '--';
}

/* =====================================================================
   [12b] VIEWMODEL -- the gun in your hands, and the hit tick.

   These live on DOM canvases layered over the WebGL viewport rather than in
   the scene: nothing clips them at the near plane, fog cannot tint them, and
   the FOV cannot stretch them when it changes. They go through the same
   char-map pipeline as the enemies, via gridFromChars() -- which does NOT
   mirror, unlike the spriteGrid() the enemies use.

   GUN_ART below is GENERATED. tools/guns.py holds the runs it came from
   (an absolute column span, a material and an optional slot per scanline) and
   rewrites this block with `tools/guns.py --write`; edit that, not here.
   Rows are full 32-column width precisely so a gun can sit off-centre, which
   is most of what separates a view model from a lump.
   ===================================================================== */

var GUN_PAL = {
  k: '#0a0a0e',   // bore / shadow
  d: '#232128',   // dark metal, and the dark flank of every gun
  m: '#4e4c5a',   // mid metal
  l: '#9a98ac',   // light metal -- the centreline tone
  o: '#7a4a22',   // wood
  O: '#a8703a',   // lit wood: the left flank of every wood run
  y: '#ffd24a',   // amber: vents, brass, plasma coils
  c: '#58c8ff'    // plasma
};

var GUN_ART = {
  pistol: [
    '                   lmkkmd       ',
    '                   lmkkmd       ',
    '                   lmkkmd       ',
    '                   lmmmmd       ',
    '                   lmmmmd       ',
    '                   lmmmmd       ',
    '                 lmmmmmmmmd     ',
    '                 lmmmmmmmmd     ',
    '                 lmmmmmmmmd     ',
    '                 lmmmmmmmmd     ',
    '                   lmmmmd       ',
    '                   lmmmmd       ',
    '                Oooooooooood    ',
    '                Oooooooooood    ',
    '                Oooooooooood    ',
    '                Oooooooooood    ',
    '                Oooooooooood    ',
    '                dddddddddddd    ',
    '                dddddddddddd    ',
    '                kkkkkkkkkkkd    ',
  ],
  shotgun: [
    '                     lmkkmd     ',
    '                     lmkkmd     ',
    '                     lmkkmd     ',
    '                     lmkkmd     ',
    '                     lmmmmd     ',
    '                     lmmmmd     ',
    '                     lmmmmd     ',
    '                     lmmmmd     ',
    '                   lmmmmmmmmd   ',
    '                   lmmmmmmmmd   ',
    '                   lmmmmmmmmd   ',
    '                   lmmmmmmmmd   ',
    '                Oooooooooooood  ',
    '                Oooooooooooood  ',
    '                Oooooooooooood  ',
    '                Oooooooooooood  ',
    '                Oooooooooooood  ',
    '                Oooooooooooood  ',
    '                dddddddddddddd  ',
    '                kkkkkkkkkkkkkd  ',
  ],
  chaingun: [
    '             lkkkkd             ',
    '             lkkkkd             ',
    '          lmmmmmmmmmmd          ',
    '          lmmmmmmmmmmd          ',
    '          lmmmmmmmmmmd          ',
    '      lmmmmmyyyyyyyymmmmmd      ',
    '      lmmmmmmmmmmmmmmmmmmd      ',
    '      lmmmmmyyyyyyyymmmmmd      ',
    '      lmmmmmmmmmmmmmmmmmmd      ',
    '      lmmmmmyyyyyyyymmmmmd      ',
    '      lmmmmmmmmmmmmmmmmmmd      ',
    '      lmmmmmyyyyyyyymmmmmd      ',
    '      lmmmmmmmmmmmmmmmmmmd      ',
    '      lmmmmmyyyyyyyymmmmmd      ',
    '      lmmmmmmmmmmmmmmmmmmd      ',
    '      lmmmmmyyyyyyyymmmmmd      ',
    '      lmmmmmmmmmmmmmmmmmmd      ',
    '      dddddddddddddddddddd      ',
    '      dddddddddddddddddddd      ',
    '      kkkkkkkkkkkkkkkkkkkd      ',
  ],
  plasma: [
    '              lkkd              ',
    '              lkkd              ',
    '              lkkd              ',
    '           lccyyyyccd           ',
    '           lccyyyyccd           ',
    '           lccyyyyccd           ',
    '        lccccccccccccccd        ',
    '        lccccccccccccccd        ',
    '          lcyyyyyyyycd          ',
    '          lcyyyyyyyycd          ',
    '          lcyyyyyyyycd          ',
    '        lccccccccccccccd        ',
    '        lccccccccccccccd        ',
    '          lcyyyyyyyycd          ',
    '          lcyyyyyyyycd          ',
    '          lcyyyyyyyycd          ',
    '        lccccccccccccccd        ',
    '      lccccccccccccccccccd      ',
    '      dddddddddddddddddddd      ',
    '      kkkkkkkkkkkkkkkkkkkd      ',
  ],
};

/* View-model state. Everything here is in ART PIXELS, not screen pixels: the
   gun is blitted at an integer scale, so a bob amplitude of 1.5 means 1.5 art
   pixels however large the canvas ends up on screen. */
var vm = {
  gun: null,
  bob: 0,          // walk phase, radians; advanced by ground speed
  amp: 0,          // smoothed amplitude, eases to 0 when the player stops
  kick: 0,          // 0..1 recoil, decayed in update()
  flash: 0,         // seconds of muzzle flash left
  key: ''           // identity of the last painted frame, to skip no-ops
};

var gunGridCache = {};
function gunGrid(name) {
  // gridFromChars, not spriteGrid: view-model rows are authored full width so
  // they can sit off-centre. Mirroring them would force every gun symmetric.
  if (!gunGridCache[name]) gunGridCache[name] = gridFromChars(GUN_ART[name], GUN_PAL);
  return gunGridCache[name];
}

function paintGrid(g, grid, scale, ox, oy) {
  for (var y = 0; y < grid.length; y++) {
    var row = grid[y];
    for (var x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      g.fillStyle = row[x];
      g.fillRect(ox + x * scale, oy + y * scale, scale, scale);
    }
  }
}

/* Additive bloom over the muzzle. A second authored frame per gun would double
   the art for one 60ms effect; compositing a gradient is free, and it scales
   with the gun instead of being baked at one resolution. */
function muzzleFlash(g, cx, cy, scale) {
  var r = 8 * scale;
  var grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, 'rgba(255,244,204,0.95)');
  grad.addColorStop(0.35, 'rgba(255,150,40,0.5)');
  grad.addColorStop(1, 'rgba(255,60,10,0)');
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = grad;
  g.fillRect(cx - r, cy - r, r * 2, r * 2);
  g.globalCompositeOperation = 'source-over';
}

/* Doom bobs the weapon and nothing else -- no view bob, no camera roll. The
   phase is driven by ground speed rather than by a clock so that stopping
   stops it, and the amplitude eases instead of snapping. */
function updateViewmodel(dt, speed) {
  vm.bob += dt * (5 + speed * 2.4);
  var want = speed > 0.25 ? CFG.bobAmp : 0;
  vm.amp += (want - vm.amp) * clamp(dt * 9, 0, 1);
  if (vm.kick > 0) vm.kick = Math.max(0, vm.kick - dt * 7);
  if (vm.flash > 0) vm.flash -= dt;
}

function drawGun() {
  var c = vm.gun;
  if (!c) return;
  // A figure-eight, which is what Doom's weapon does: sideways at the walk
  // frequency, dipping twice per stride. Rounded to whole art pixels so the
  // sprite never straddles a fractional boundary and shimmers.
  var ox = Math.round(Math.sin(vm.bob) * vm.amp);
  var oy = Math.round(-Math.abs(Math.cos(vm.bob)) * vm.amp * 0.6 + vm.kick * CFG.gunKick);
  var flashed = vm.flash > 0;
  var key = weapon + '|' + ox + '|' + oy + '|' + flashed;
  if (key === vm.key) return;
  vm.key = key;

  var g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  var grid = gunGrid(weapon);
  var scale = Math.max(1, Math.round(CFG.gunScale));
  var px = Math.round((c.width - grid[0].length * scale) / 2) + ox * scale;
  // Two rows are parked below the bottom edge on purpose: the status bar starts
  // there, and clipping the gun against it is the point of the layout.
  var py = c.height - (grid.length - 2) * scale + oy * scale;
  paintGrid(g, grid, scale, px, py);
  if (flashed) muzzleFlash(g, px + grid[0].length * scale / 2, py + scale, scale);
}

/* =====================================================================
   [12c] STATUS FACE -- the head in the bar.

   Four authored states (calm / hurt / rough / gore) plus a gaze that is NOT
   art: the pupils are painted over the sockets at draw time, so one head
   covers every direction the player has been shot from. tools/faces.py
   generates FACE_ART below; edit that file, not this block.
   ===================================================================== */

var FACE_PAL = {
  h: '#2b1a12',   // hair
  s: '#c08a63',   // skin
  d: '#7d5238',   // skin shadow
  w: '#ded6c4',   // eye white
  b: '#2f5f9e',   // iris
  m: '#40161a',   // mouth
  t: '#d8cfbc',   // teeth
  r: '#9c1410',   // blood
  k: '#0a0a0e',   // nostril
  v: '#4a4450'    // shoulder plate
};

var FACE_ART = {
  calm: [
    '     hhhhhhhhhh     ',
    '    hhhhhhhhhhhh    ',
    '   hhsssssssssshh   ',
    '   hhhsssssssshhh   ',
    '   hsdddssssdddsh   ',
    '   hsswbssssbwssh   ',
    '   hssddssssddssh   ',
    '   hdssssssssssdh   ',
    '   hdssssddssssdh   ',
    '   hdssssddssssdh   ',
    '   hdsssskkssssdh   ',
    '   hdsssmmmmsssdh   ',
    '   hdssssssssssdh   ',
    '     dssssssssd     ',
    '      dssssssd      ',
    '       ssssss       ',
    '   vvvvvvvvvvvvvv   ',
    '  vvvvvvvvvvvvvvvv  ',
    '  vvmmmmmmmmmmmmvv  ',
    '  vvvvvvvvvvvvvvvv  ',
  ],
  hurt: [
    '     hhhhhhhhhh     ',
    '    hhhhhhhhhhhh    ',
    '   hhsssssssssshh   ',
    '   hhhsssssssshhh   ',
    '   hsdddssssdddsh   ',
    '   hsswbssssbwssh   ',
    '   hssddssssddssh   ',
    '   hdssssssssssdh   ',
    '   hdsrssddssssdh   ',
    '   hdssssddssrsdh   ',
    '   hdsssskkssssdh   ',
    '   hssttttttttssh   ',
    '   hdssssssssssdh   ',
    '     dssssssssd     ',
    '      dssssssd      ',
    '       ssssss       ',
    '   vvvvvvvvvvvvvv   ',
    '  vvvvvvvvvvvvvvvv  ',
    '  vvmmmmmmmmmmmmvv  ',
    '  vvvvvvvvvvvvvvvv  ',
  ],
  rough: [
    '     hhhhhhhhhh     ',
    '    hhhhhhhhhhhh    ',
    '   hhsssssssssshh   ',
    '   hhhsssssssshhh   ',
    '   hsdddssssdddsh   ',
    '   hsswbssssbwssh   ',
    '   hssddssssddssh   ',
    '   hdssssssssssdh   ',
    '   hdssssddsssrdh   ',
    '   hdrsssddssssdh   ',
    '   hdsrsskkssssdh   ',
    '   hsmtttttttrmsh   ',
    '   hssssmmmmssssh   ',
    '     dssssssssd     ',
    '      dssssssd      ',
    '       ssssss       ',
    '   vvvvvvvvvvvvvv   ',
    '  vvvvvvvvvvvvvvvv  ',
    '  vvmmmmmmmmmmmmvv  ',
    '  vvvvvvvvvvvvvvvv  ',
  ],
  gore: [
    '     hhhhhhhhhh     ',
    '    hhhhhhhhhhhh    ',
    '   hhsssssssssshh   ',
    '   hhhsssrrssshhh   ',
    '   hsdddssssdddsh   ',
    '   hsswbssssbwssh   ',
    '   hssddssssddssh   ',
    '   hrssssssssssdh   ',
    '   hdrsssddssssdh   ',
    '   hdssssddsssrdh   ',
    '   hdsssskkssrsdh   ',
    '   hssmmttttmmssh   ',
    '   hssmkkkkkkmssh   ',
    '     dssssssssd     ',
    '      dssssssd      ',
    '       ssssss       ',
    '   vvvvvvvvvvvvvv   ',
    '  vvvvvvvvvvvvvvvv  ',
    '  vvmmmmmmmmmmmmvv  ',
    '  vvvvvvvvvvvvvvvv  ',
  ],
};

/* Authored socket columns per eye, and the pixel order within each: the left
   eye is white-then-iris, the right iris-then-white, so the pair reads as one
   face looking forward rather than as two blue dots. */
var FACE_EYE_ROW = 5;
var FACE_EYES = [[6, 7], [12, 13]];

function faceTier(hp) {
  if (hp >= 80) return 'calm';
  if (hp >= 60) return 'hurt';
  if (hp >= 40) return 'rough';
  return 'gore';
}

var face = { el: null, gx: 0, hold: 0, key: '' };

/* Where the last damage came from, in screen terms. The angle is taken against
   the view direction rather than the world axes: the face should glance at what
   hit you relative to where you are looking, which is all the player can read. */
function glanceAt(fromX, fromY) {
  if (fromX === undefined || fromX === null) return;
  var dx = fromX - P.x, dz = fromY - P.y;
  if (dx * dx + dz * dz < 0.04) return;         // same cell: no direction
  var fwd = dx * -Math.sin(P.yaw) + dz * -Math.cos(P.yaw);
  var side = dx * Math.cos(P.yaw) + dz * -Math.sin(P.yaw);
  var rel = Math.atan2(side, fwd);              // 0 ahead, positive to the right
  face.gx = clamp(Math.round(rel / (Math.PI / 3)), -1, 1);
  face.hold = 0.9;
}

function drawFace() {
  var c = face.el;
  if (!c || !FACE_ART.calm) return;
  var tier = faceTier(P.hp);
  var key = tier + '|' + face.gx;
  if (key === face.key) return;
  face.key = key;

  var g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  var grid = gridFromChars(FACE_ART[tier], FACE_PAL);
  var row = grid[FACE_EYE_ROW];

  // Slide the eyes: blank every authored eye pixel in the face window, then put
  // the white-and-iris pair down at the glanced position. Without the blanking
  // pass a slid eye leaves its original pixel behind and reads as a smear.
  for (var x = 0; x < row.length; x++) {
    if (row[x] === FACE_PAL.w || row[x] === FACE_PAL.b) row[x] = FACE_PAL.s;
  }
  for (var e = 0; e < 2; e++) {
    var order = e ? ['b', 'w'] : ['w', 'b'];
    row[FACE_EYES[e][0] + face.gx] = FACE_PAL[order[0]];
    row[FACE_EYES[e][1] + face.gx] = FACE_PAL[order[1]];
  }

  var scale = Math.floor(Math.min(c.width, c.height) / 20);
  paintGrid(g, grid, scale, Math.floor((c.width - 20 * scale) / 2),
            Math.floor((c.height - 20 * scale) / 2));
}

/* =====================================================================
   [15] LOOP -- fixed-step logic, variable-rate render
   ===================================================================== */

var STEP = 1 / 60;
var acc = 0, last = 0, clock = 0;
var frames = 0, firstFrameDone = false;
var fpsSamples = [], fps = 0;

function update(dt) {
  if (pickerOpen()) return;      // the world is frozen while a menu is up
  clock += dt;
  if (!playerDead) updatePlayer(dt);
  if (!playerDead) updateTerrain(dt);
  // The field is repainted before the enemies read it, so nobody chases last
  // tick's geometry. 4 Hz is plenty: the player crosses a cell in ~0.2s.
  flowT -= dt;
  if (flowT <= 0) { flowT = FLOW_INTERVAL; recomputeFlow(); }
  updateEnemies(dt);
  updateProjectiles(dt);
  updateItems(dt, clock);
  updateDoors(dt);
  if (!playerDead) checkExit();
  if (fireCooldown > 0) fireCooldown -= dt;
  // The glance holds for a moment after the last hit, then snaps back to centre.
  // Snapping is right: easing reads as the head turning, and at 20px there is no
  // head to turn.
  if (face.hold > 0) {
    face.hold -= dt;
    if (face.hold <= 0) face.gx = 0;
  }
  if (!playerDead && (firing || keys['Space'] || keys['ControlLeft'])) tryFire();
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
  musicTick();                                // schedule the next 16th notes

  updateCamera();
  updateBillboards();
  drawGun();
  drawFace();
  flushHUD();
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
  buildDoors(level);
  buildExit(level);
  spawnMapEnemies(level);
  spawnMapItems(level);
  P.x = level.start.x;
  P.y = level.start.y;
  P.yaw = openYaw(level);
  P.pitch = 0;
  P.vx = P.vy = 0;
  playerDead = false;
  levelDone = false;
  firing = false;
  fireCooldown = 0;
  exitBeam = null;
  // The campaign gets a step darker and a couple of BPM faster per map. Phase is
  // left running rather than reset: a map change should not restart the bar.
  musRoot = MUSIC.roots[index % MUSIC.roots.length];
  musTempo = MUSIC.tempo + index * 4;
  scene.fog.color.setHex(level.fog);
  renderer.setClearColor(level.fog, 1);
  say(level.name);
  hudDirty = true;
  return level;
}

/* Which way should the player be facing at spawn?

   Every map puts the start in the top-left corner, so yaw 0 -- which is "north",
   into row 0 -- points every player at a wall on frame one. Instead, look down
   each of the four cardinal rays from the start cell and face the longest one.
   Forward is (-sin yaw, -cos yaw), so the yaw for each direction falls out. */
var YAW_FOR = [Math.PI / 2, -Math.PI / 2, 0, Math.PI];   // -x, +x, -z, +z
var RAY_DX = [-1, 1, 0, 0], RAY_DZ = [0, 0, -1, 1];

function openYaw(level) {
  var cx = Math.floor(level.start.x), cy = Math.floor(level.start.y);
  var best = 0, bestLen = -1;
  for (var k = 0; k < 4; k++) {
    var len = 0, x = cx, z = cy;
    while (!isSolid(x, z) && len < level.w) { x += RAY_DX[k]; z += RAY_DZ[k]; len++; }
    if (len > bestLen) { bestLen = len; best = k; }
  }
  return YAW_FOR[best];
}

function init() {
  try {
    initRenderer();
  } catch (e) {
    fatal('WebGL unavailable: ' + e.message);
    return;
  }
  onResize();
  vm.gun = document.getElementById('gun');
  face.el = document.getElementById('face');
  drawHitMarker();
  loadLevel(0);
  window.addEventListener('resize', onResize);
  requestAnimationFrame(frame);
  // The world is already rendering behind this, so the first frame the player
  // picks is a live one rather than a fade-in from black.
  if (LEVELS.length > 1) showPicker();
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
             hp: P.hp, ammo: P.ammo, armor: P.armor, dead: playerDead,
             weapon: weapon, keys: { red: P.keys.red, blue: P.keys.blue } };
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
  get stats() {
    return { kills: stats.kills, shots: stats.shots, hits: stats.hits,
             dmgDealt: stats.dmgDealt, dmgTaken: stats.dmgTaken };
  },
  get enemies() { return liveEnemies().length; },
  get items() { return items.length; },
  get props() { return props.length; },
  get doors() {
    return currentLevel ? currentLevel.doors.map(function (d) {
      return { x: d.cx, y: d.cy, ch: d.ch, open: d.open };
    }) : [];
  },
  isSolidAt: function (x, y) { return isSolid(Math.floor(x), Math.floor(y)); },
  // Void is impassable but draws nothing, so a test that wants to find one has
  // to ask the grid rather than look at the screen. This asks the solidity
  // sentinel specifically, not "has no ground": a shut door has no ground of
  // its own and is not a pit.
  isVoid: function (x, y) {
    if (!currentLevel) return false;
    var L = currentLevel;
    if (x < 0 || y < 0 || x >= L.w || y >= L.h) return false;
    return L.solid[y * L.w + x] === VOID_SOLID;
  },
  losClear: function (x0, y0, x1, y1) { return losClear(x0, y0, x1, y1); },
  debug: {
    teleport: function (x, y) { P.x = x; P.y = y; P.vx = P.vy = 0; },
    setLevel: function (i) { return loadLevel(i); },
    completeLevel: function () { completeLevel(); },
    giveItem: function (kind, wx, wz) {
      if (!ITEM_DEFS[kind]) return false;
      return !!makeItem(kind, wx == null ? P.x : wx, wz == null ? P.y : wz);
    },
    exitCell: function () { return currentLevel ? { x: currentLevel.exit.cx, y: currentLevel.exit.cy } : null; },
    clearKeys: function () { keys = Object.create(null); },
    fire: function () { fireCooldown = 0; return tryFire(); },
    // yaw-only aim: forward is (-sin yaw, -cos yaw), so invert to solve
    aimAt: function (x, y) {
      P.yaw = Math.atan2(-(x - P.x), -(y - P.y));
      P.pitch = 0;
    },
    spawnEnemy: function (kind, x, y) {
      var e = makeEnemy(kind, x, y);
      return e ? e.id : null;
    },
    // The balance table, so a check can reason about real reach instead of
    // hard-coding a number that silently drifts out of sync with the game.
    enemyDef: function (kind) {
      var d = ENEMY_DEFS[kind];
      if (!d) return null;
      return { hp: d.hp, wakeRange: d.wakeRange, meleeRange: d.meleeRange, shot: d.shot };
    },
    // let tests find things instead of guessing map coordinates
    itemPositions: function () {
      return items.map(function (it) { return { kind: it.kind, x: it.x, y: it.y }; });
    },
    propPositions: function () {
      return props.map(function (p) { return { kind: p.kind, x: p.x, y: p.y, hp: p.hp }; });
    },
    // Forwarded whole, including the source cell: the status face glances at
    // whatever hurt you, and a hook that dropped the coordinates could not test it.
    hurtPlayer: function (n, fromX, fromY) { hurtPlayer(n, fromX, fromY); },
    // Pins health exactly. Armor absorbs a variable share of damage, so a check
    // that wants a specific tier sets it rather than trying to shoot its way there.
    setHp: function (n) { P.hp = clamp(Math.round(n), 0, P.hpMax); hudDirty = true; },
    revive: function () { revivePlayer(); },
    // Music is the one system whose output a headless run cannot hear, so the
    // scheduler's own counter is the observable: it climbs while audio is
    // running and freezes the moment M is pressed.
    audio: function () {
      return { muted: muted, step: musStep, tempo: musTempo, root: musRoot,
               state: actx ? actx.state : 'none' };
    },
    enemyPositions: function () {
      return liveEnemies().map(function (e) {
        return { id: e.id, kind: e.kind, x: e.x, y: e.y, hp: e.hp, state: e.state };
      });
    },
    projectilePositions: function () {
      return projectiles.map(function (p) { return { x: p.x, y: p.y }; });
    },
    // The BFS field as a flat row-major array; -1 is unreachable. Tests assert
    // routing through it without having to know how it is stored.
    flowField: function () {
      if (!flowDist || !currentLevel) return null;
      return Array.prototype.slice.call(flowDist);
    },
    alertNoise: function (x, y, r) { alertNoise(x, y, r == null ? 16 : r); },
    /* Parse every campaign map without loading any of them.

       parseMap throws on a ragged row, an unknown char or a missing start/exit,
       but it only ever sees the one map being loaded -- so a typo in map 4 would
       sit there until the campaign reached it. This checks all of them at once,
       and adds the one thing parseMap cannot see: whether the exit is actually
       reachable from the start. A walled-off exit is a map that cannot be won. */
    validateMaps: function () {
      var out = [];
      for (var i = 0; i < LEVELS.length; i++) {
        var rec = { i: i, name: LEVELS[i].name, theme: LEVELS[i].theme };
        try {
          var L = parseMap(LEVELS[i]);
          rec.w = L.w; rec.h = L.h;
          rec.enemies = L.spawns.length;
          rec.items = L.items.length;
          rec.reachable = mapReachesExit(L);
        } catch (e) {
          rec.error = String(e.message || e);
          if (e.stack) rec.stack = String(e.stack).split('\n').slice(1, 3).join(' | ');
        }
        out.push(rec);
      }
      return out;
    },
    // Contact sheet of every authored sprite, drawn through the real
    // getSpriteTex pipeline at an integer scale. Level geometry, camera and
    // lighting all get in the way of judging 16px art; this does not.
    spriteSheet: function (scale) {
      scale = scale || 6;
      var cells = [], name, i;
      for (name in ITEM_ART) cells.push([name, ITEM_ART[name], SPRITE_PAL_ITEM]);
      for (name in SPRITE_ART) {
        for (i = 0; i < SPRITE_ART[name].length; i++) {
          cells.push([name + ' [' + i + ']', SPRITE_ART[name][i], SPRITE_PAL[name]]);
        }
      }
      var LABEL = 14, W = 16 * scale, H = 8;
      for (i = 0; i < cells.length; i++) H += cells[i][1].length * scale + LABEL + 6;
      var c = document.createElement('canvas');
      c.width = W + 16; c.height = H;
      var g2 = c.getContext('2d');
      g2.fillStyle = '#14121a'; g2.fillRect(0, 0, c.width, c.height);
      g2.imageSmoothingEnabled = false;
      g2.font = '11px monospace'; g2.textBaseline = 'top';
      var y = 4;
      for (i = 0; i < cells.length; i++) {
        var tex = getSpriteTex('_sheet_' + cells[i][0], 0, cells[i][1], cells[i][2]);
        g2.fillStyle = '#8c7a6a';
        g2.fillText(cells[i][0], 4, y);
        y += LABEL;
        g2.drawImage(tex.image, 8, y, W, cells[i][1].length * scale);
        y += cells[i][1].length * scale + 6;
      }
      return c.toDataURL('image/png');
    },
    /* Contact sheet of the four view models, side by side at an integer scale.

       Judging weapon art from a live screenshot is bad: the level behind it sets
       the contrast, the HUD crops the base, and the bob offsets it. This puts all
       four on one flat mid-grey field so the silhouettes can be compared. */
    gunSheet: function (scale) {
      scale = scale || 6;
      var names = WEAPON_ORDER, GAP = 24, LABEL = 14, PAD = 8;
      var W = 32 * scale, cells = [];
      var H = LABEL;
      for (var i = 0; i < names.length; i++) H += gunGrid(names[i]).length * scale + GAP;
      var c = document.createElement('canvas');
      c.width = PAD * 2 + W * names.length + GAP * (names.length - 1);
      c.height = H;
      var g2 = c.getContext('2d');
      g2.fillStyle = '#14121a'; g2.fillRect(0, 0, c.width, c.height);
      g2.imageSmoothingEnabled = false;
      g2.font = '11px monospace'; g2.textBaseline = 'top';
      for (i = 0; i < names.length; i++) {
        var x0 = PAD + i * (W + GAP), grid = gunGrid(names[i]);
        g2.fillStyle = '#8c7a6a';
        g2.fillText(names[i], x0, 4);
        // mid-grey field, not the level: the silhouette has to stand on its own
        g2.fillStyle = '#4a4650';
        g2.fillRect(x0, LABEL + 4, W, grid.length * scale);
        for (var y = 0; y < grid.length; y++) {
          for (var x = 0; x < grid[y].length; x++) {
            if (!grid[y][x]) continue;
            g2.fillStyle = grid[y][x];
            g2.fillRect(x0 + x * scale, LABEL + 4 + y * scale, scale, scale);
          }
        }
      }
      return c.toDataURL('image/png');
    },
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