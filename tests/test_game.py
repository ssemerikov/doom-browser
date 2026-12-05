#!/usr/bin/env python3
"""Playwright harness for HELLGRID.

The game is a single file:// HTML document, so this loads it by URI and drives
it through window.__game. Every check is sub-second; the whole suite should
stay fast enough to run after each edit.

Usage:
    tests/.venv ... or:  .venv/bin/python tests/test_game.py [--only NAME]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright, Error as PWError

ROOT = Path(__file__).resolve().parent.parent
GAME = ROOT / "index.html"
SHOTS = ROOT / "tests" / "shots"
FLAG_CACHE = ROOT / "tests" / ".working-flags.json"

# Chromium >= 137 gates software WebGL behind an explicit flag. Try in order and
# remember what worked. NEVER --disable-gpu: that kills WebGL outright.
BASE_ARGS = ["--no-sandbox", "--disable-dev-shm-usage"]
FLAGS_LADDER = [
    [],
    ["--enable-unsafe-swiftshader"],
    ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"],
    ["--use-gl=swiftshader", "--in-process-gpu"],
]

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    results.append((name, ok, detail))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  -- {detail}" if not ok and detail else ""))
    return ok


def open_page(pw, args: list[str]):
    browser = pw.chromium.launch(args=BASE_ARGS + args)
    ctx = browser.new_context(viewport={"width": 1024, "height": 640})
    page = ctx.new_page()
    console_errors: list[str] = []
    page.on("console", lambda m: console_errors.append(m.text)
            if m.type in ("error",) else None)
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    page.goto(GAME.as_uri())
    return browser, ctx, page, console_errors


def probe_flags(pw) -> list[str]:
    """Find the first flag set that yields a live WebGL context."""
    if FLAG_CACHE.exists():
        cached = json.loads(FLAG_CACHE.read_text())
        try:
            browser = pw.chromium.launch(args=BASE_ARGS + cached)
            page = browser.new_page()
            page.goto(GAME.as_uri())
            page.wait_for_function("window.__ready === true", timeout=15000)
            ok = page.evaluate("!window.__bootError")
            browser.close()
            if ok:
                print(f"[flags] reusing cached: {cached}")
                return cached
        except Exception:
            pass
    for args in FLAGS_LADDER:
        try:
            browser = pw.chromium.launch(args=BASE_ARGS + args)
            page = browser.new_page()
            page.goto(GAME.as_uri())
            page.wait_for_function("window.__ready === true", timeout=15000)
            ok = page.evaluate("!window.__bootError")
            browser.close()
            if ok:
                print(f"[flags] working: {args}")
                FLAG_CACHE.write_text(json.dumps(args))
                return args
        except Exception as e:
            print(f"[flags] failed {args}: {type(e).__name__}")
    raise SystemExit("no flag set produced a working WebGL context")


# ---------------------------------------------------------------- checks

def c_ready(page) -> None:
    try:
        page.wait_for_function("window.__ready === true", timeout=15000)
    except PWError:
        check("boots: window.__ready", False, "never became ready")
        return
    boot_err = page.evaluate("window.__bootError || null")
    check("boots: window.__ready", boot_err is None, boot_err or "")


def c_webgl(page) -> None:
    err = page.evaluate("window.__bootError || null")
    check("WebGL context alive", err is None, err or "")


def c_console(page, console_errors: list[str]) -> None:
    page.wait_for_timeout(400)
    inpage = page.evaluate("(window.__game && window.__game.errors) || []")
    allerrs = console_errors + list(inpage)
    check("zero console errors", not allerrs, "; ".join(allerrs[:3]))


def c_pixels(page) -> None:
    stats = page.evaluate("window.__game.debug.grabPixels()")
    ok = stats["unique"] > 50 and stats["stddev"] > 5
    check("canvas renders non-uniform pixels", ok,
          f"unique={stats['unique']} mean={stats['mean']:.1f} "
          f"stddev={stats['stddev']:.1f} {stats['w']}x{stats['h']}")


def c_picker(page) -> None:
    """The boot picker: one drawn thumbnail per map, unseen sectors locked.

    This runs before the gameplay checks and leaves the overlay dismissed, so
    everything after it drives a live world. That ordering is the whole test --
    if the picker fails to open, or fails to close on click, every gameplay
    check downstream fails for a reason that has nothing to do with gameplay.
    """
    state = page.evaluate("""() => {
        const o = document.getElementById('overlay');
        const row = document.getElementById('lv-row');
        const btns = row ? [...row.querySelectorAll('button.lv')] : [];
        return {
            visible: !o.classList.contains('hidden'),
            n: btns.length,
            enabled: btns.filter(b => !b.disabled).length,
            maps: (window.__game.debug.validateMaps() || []).length,
            canvases: btns.filter(b => b.querySelector('canvas')).length,
            drawn: btns.map(b => {
                const c = b.querySelector('canvas');
                if (!c) return -1;
                const g = c.getContext('2d');
                const d = g.getImageData(0, 0, c.width, c.height).data;
                const seen = new Set();
                for (let i = 0; i < d.length; i += 4) seen.add(d[i] << 16 | d[i+1] << 8 | d[i+2]);
                return seen.size;
            })
        };
    }""")
    check("the boot picker offers every map", state["visible"] and state["n"] == state["maps"] and state["n"] > 0,
          str(state))
    check("picker thumbnails are drawn", state["canvases"] == state["n"] and
          all(u > 1 for u in state["drawn"]), str(state["drawn"]))
    # Fresh progress means sector 1 only. A picker where everything is unlocked
    # is not a campaign, it is a map viewer.
    check("unseen sectors start locked", state["enabled"] == 1, f"enabled={state['enabled']}")

    page.click("#lv-row button.lv:not([disabled])")
    page.wait_for_timeout(120)
    gone = page.evaluate("document.getElementById('overlay').classList.contains('hidden')")
    check("picking a sector dismisses the picker", gone, "overlay still visible")


def c_movement(page) -> None:
    """WASD moves the player, and never inside geometry."""
    page.evaluate("window.__game.debug.clearKeys()")
    # Find a cell with open floor ahead in -Z (forward at yaw 0). Teleporting
    # somewhere that faces a wall would "pass" for the wrong reason.
    ok_spot = page.evaluate("""() => {
        const g = window.__game;
        for (let y = 2; y < 40; y++) for (let x = 2; x < 40; x++) {
            if (!g.isSolidAt(x, y) && !g.isSolidAt(x, y - 1) && !g.isSolidAt(x, y - 2)) {
                g.debug.teleport(x + 0.5, y + 0.5);
                return true;
            }
        }
        return false;
    }""")
    if not check("found open floor to walk on", ok_spot):
        return
    before = page.evaluate("window.__game.player")
    page.keyboard.down("w")
    page.wait_for_timeout(600)
    page.keyboard.up("w")
    page.wait_for_timeout(150)
    after = page.evaluate("window.__game.player")
    moved = ((after["x"] - before["x"]) ** 2 + (after["y"] - before["y"]) ** 2) ** 0.5
    inside = page.evaluate("window.__game.isSolidAt(window.__game.player.x, window.__game.player.y)")
    check("W moves player > 0.5 cells", moved > 0.5, f"moved={moved:.2f}")
    check("movement never enters geometry", not inside, "player is inside a solid cell")

    # strafe
    page.evaluate("window.__game.debug.teleport(2.5, 8.5)")
    s0 = page.evaluate("window.__game.player")
    page.keyboard.down("d")
    page.wait_for_timeout(400)
    page.keyboard.up("d")
    s1 = page.evaluate("window.__game.player")
    check("D strafes", abs(s1["x"] - s0["x"]) + abs(s1["y"] - s0["y"]) > 0.2,
          f"dx={s1['x']-s0['x']:.2f} dy={s1['y']-s0['y']:.2f}")


def c_arrow_turn(page) -> None:
    page.evaluate("window.__game.debug.clearKeys()")
    y0 = page.evaluate("window.__game.player.yaw")
    page.keyboard.down("ArrowRight")
    page.wait_for_timeout(400)
    page.keyboard.up("ArrowRight")
    y1 = page.evaluate("window.__game.player.yaw")
    check("ArrowRight turns the view", abs(y1 - y0) > 0.1, f"dyaw={y1-y0:.3f}")


def c_collision(page) -> None:
    """Walking into a wall must stop dead, not tunnel or NaN."""
    # find a solid cell adjacent to open floor and press into it for 1s
    page.evaluate("window.__game.debug.clearKeys()")
    found = page.evaluate("""() => {
        const g = window.__game;
        for (let y = 1; y < 40; y++) for (let x = 1; x < 40; x++) {
            if (g.isSolidAt(x, y) && !g.isSolidAt(x, y + 1) && !g.isSolidAt(x + 1, y)) {
                g.debug.teleport(x + 0.5, y + 1.5);
                return {x, y};
            }
        }
        return null;
    }""")
    if not check("found a wall to walk into", found is not None, str(found)):
        return
    page.evaluate("window.__game.cfg.fwdSpeed = 6")
    page.keyboard.down("w")
    page.wait_for_timeout(1000)
    page.keyboard.up("w")
    page.evaluate("window.__game.cfg.fwdSpeed = 4.2")
    p = page.evaluate("window.__game.player")
    finite = p["x"] == p["x"] and p["y"] == p["y"]
    inside = page.evaluate("window.__game.isSolidAt(window.__game.player.x, window.__game.player.y)")
    check("player position stays finite", finite, str(p))
    check("wall blocks the player", not inside, f"ended inside at {p['x']:.2f},{p['y']:.2f}")


def c_combat(page) -> None:
    """Shooting must cost ammo and must kill things."""
    page.evaluate("window.__game.debug.clearKeys()")
    page.evaluate("window.__game.debug.teleport(2.5, 8.5)")

    # 1. the real input path: holding Space fires
    a0 = page.evaluate("window.__game.player.ammo[window.__game.player.weapon]")
    page.keyboard.down(" ")
    page.wait_for_timeout(500)
    page.keyboard.up(" ")
    page.wait_for_timeout(100)
    a1 = page.evaluate("window.__game.player.ammo[window.__game.player.weapon]")
    check("Space fires the weapon", a1 < a0, f"ammo {a0} -> {a1}")

    # 2. a hit-scanned enemy dies and the kill counter moves.
    # Find a cell with two open cells ahead of it in -Z, so the shot lane is
    # genuinely clear -- aiming at a target behind a wall proves nothing.
    page.evaluate("window.__game.debug.clearKeys()")
    lane = page.evaluate("""() => {
        const g = window.__game;
        for (let y = 3; y < 39; y++) for (let x = 1; x < 39; x++) {
            if (!g.isSolidAt(x, y) && !g.isSolidAt(x, y - 1) && !g.isSolidAt(x, y - 2)) {
                g.debug.teleport(x + 0.5, y + 0.5);
                g.debug.spawnEnemy('grunt', x + 0.5, y - 1.5);
                return true;
            }
        }
        return false;
    }""")
    if not check("found a clear shot lane", lane):
        return
    page.wait_for_timeout(60)
    n0 = page.evaluate("window.__game.enemies")
    k0 = page.evaluate("window.__game.stats.kills")
    page.evaluate("window.__game.debug.aimAt(window.__game.player.x, window.__game.player.y - 2)")
    for _ in range(12):
        page.evaluate("window.__game.debug.fire()")
        page.wait_for_timeout(40)
    page.wait_for_timeout(200)
    n1 = page.evaluate("window.__game.enemies")
    k1 = page.evaluate("window.__game.stats.kills")
    check("shooting kills an enemy", k1 > k0, f"kills {k0} -> {k1}")
    check("dead enemy leaves the live set", n1 < n0, f"live {n0} -> {n1}")

    # 3. LOS agrees with geometry: a wall between two cells is never clear
    los = page.evaluate("""() => {
        const g = window.__game;
        let throughWall = 0, openPair = 0;
        for (let y = 1; y < 39; y++) for (let x = 1; x < 39; x++) {
            if (g.isSolidAt(x, y) && !g.isSolidAt(x - 1, y) && !g.isSolidAt(x + 1, y)) {
                if (g.losClear(x - 1.5, y + 0.5, x + 1.5, y + 0.5)) throughWall++;
            }
            if (!g.isSolidAt(x, y) && !g.isSolidAt(x + 1, y)) openPair++;
        }
        return {throughWall, openPair};
    }""")
    check("LOS is blocked by walls", los["throughWall"] == 0, str(los))
    check("LOS finds open pairs", los["openPair"] > 10, str(los))


def c_campaign(page) -> None:
    """M5: every map in the campaign parses, and its exit is reachable.

    parseMap only ever sees the map being loaded, so a ragged row in map 4 stays
    broken until the campaign reaches it. This parses all of them in one go.
    Reachability is the part parseMap structurally cannot check: a map can be
    perfectly well-formed and still be unwinnable.
    """
    maps = page.evaluate("window.__game.debug.validateMaps()")
    bad = [m for m in maps if m.get("error")]
    check("every campaign map parses", not bad,
          "; ".join(f"map {m['i']} {m['name']}: {m['error']}" for m in bad) or f"{len(maps)} maps")

    cut = [m for m in maps if not m.get("error") and not m.get("reachable")]
    check("every campaign exit is reachable from its start", not cut,
          "; ".join(f"map {m['i']} {m['name']}" for m in cut) or
          f"{len(maps)} maps")

    # A one-map campaign would pass both checks above and be a very quiet M5.
    check("the campaign has more than one map", len(maps) >= 3, f"{len(maps)} maps")

    # --- void pits are impassable, on every map that uses them -------------
    # A void cell has no floor, no ceiling and no geometry: the only thing that
    # makes it read as a pit is that collision says no. If isSolidAt ever stops
    # agreeing with the map validator's WALL set, maps get silently unwinnable.
    voids = page.evaluate("""() => {
        const g = window.__game;
        const n = g.debug.validateMaps().length;
        const restore = g.level.index;
        let cells = 0, blocked = 0, maps = 0;
        for (let i = 0; i < n; i++) {
            g.debug.setLevel(i);
            const L = g.level;
            let v = 0, b = 0;
            for (let y = 0; y < L.h; y++) {
                for (let x = 0; x < L.w; x++) {
                    if (g.isVoid(x, y)) { v++; if (g.isSolidAt(x + 0.5, y + 0.5)) b++; }
                }
            }
            if (v) { maps++; cells += v; blocked += b; }
        }
        // Leave the level we arrived on: the checks below assume a known map.
        g.debug.setLevel(restore);
        return {maps, cells, blocked};
    }""")
    check("void cells exist somewhere in the campaign", voids["cells"] > 0, str(voids))
    check("every void cell blocks the player", voids["cells"] == voids["blocked"], str(voids))


def c_dispose(page) -> None:
    """Walking the whole campaign must not creep.

    Every level generates its own canvas textures and geometry, so a level that
    forgets to dispose leaves GPU memory behind. Run each map twice and compare:
    a steady state means disposeLevel() is doing its job, a rising count means
    the campaign gets slower the further you get -- which is exactly the bug a
    player would notice on map 5 and never trace back to a load.
    """
    trace = page.evaluate("""async () => {
        const g = window.__game;
        const restore = g.level.index;
        const n = g.debug.validateMaps().length;
        const samples = [];
        const settle = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        for (let pass = 0; pass < 3; pass++) {
            for (let i = 0; i < n; i++) {
                g.debug.setLevel(i);
                await settle();
                samples.push({pass, i, tex: g.info.textures, geo: g.info.geometries});
            }
        }
        g.debug.setLevel(restore);
        return samples;
    }""")
    # Compare the two *settled* passes, not the first: the opening pass is cache
    # warm-up, where sprite art is being created and uploaded for the first time
    # and the counts are legitimately lower. What matters is that the campaign
    # reaches a steady state and stays there -- a leak is a count that rises on
    # every pass, which is precisely what this would miss by comparing pass 0.
    def of(pass_no, field):
        return [s[field] for s in trace if s["pass"] == pass_no]
    second, third = of(1, "tex"), of(2, "tex")
    second_g, third_g = of(1, "geo"), of(2, "geo")
    drift_tex = [b - a for a, b in zip(second, third)]
    drift_geo = [b - a for a, b in zip(second_g, third_g)]
    check("GPU memory holds steady across repeated passes of the campaign",
          max(drift_tex) <= 1 and max(drift_geo) <= 1,
          f"tex drift {drift_tex}, geo drift {drift_geo}")


# The plan budgets 40 draw calls per frame, hard cap 80. Draw calls are the one
# cost that scales with content rather than with resolution, so this is the check
# that stops the scene quietly growing one instanced mesh per feature.
DC_TARGET = 40
DC_CAP = 80


def c_drawcalls(page) -> None:
    """Draw calls per frame, measured on every map of the campaign.

    renderer.info.render.calls is reset per render() and counts the submits of
    the *last* frame, so it has to be sampled while the level is live. The worst
    map is what the budget is for: a level with four wall variants costs more
    than one with two, and the cap has to hold on the busiest map, not the
    emptiest one.
    """
    trace = page.evaluate("""async () => {
        const g = window.__game;
        const restore = g.level.index;
        const n = g.debug.validateMaps().length;
        const settle = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const out = [];
        for (let i = 0; i < n; i++) {
            g.debug.setLevel(i);
            await settle();
            // Three samples, worst kept: the first frame after a level load can
            // still be settling material state, and a single read is noise-prone.
            let worst = 0;
            for (let k = 0; k < 3; k++) {
                await settle();
                worst = Math.max(worst, g.info.drawCalls);
            }
            out.push({i, worst});
        }
        // Leave the campaign where we found it: later checks assume level 0.
        g.debug.setLevel(restore);
        await settle();
        return out;
    }""")
    counts = [s["worst"] for s in trace]
    worst_map = max(counts)
    check(f"draw calls stay within budget (worst map {worst_map}, target {DC_TARGET}, cap {DC_CAP})",
          worst_map <= DC_TARGET,
          f"per-map: {counts}; over the target of {DC_TARGET} on "
          f"{[s['i'] for s in trace if s['worst'] > DC_TARGET]}")


# The face is 20x20 and has four authored states. These are the health bands the
# game maps onto them; the test re-derives them so a silent change to the game's
# thresholds shows up as a failure here rather than as a face that never grimaces.
FACE_BANDS = [(100, "calm"), (70, "hurt"), (50, "rough"), (20, "gore")]


def c_face(page) -> None:
    """The status-bar face: drawn, tiered by health, and watching what hits you.

    Everything is read out of the canvas backing store, not a screenshot: the
    element is 64x64 and never rescaled, so getImageData sees exactly the pixels
    the game painted, whatever CSS does to them on screen.
    """
    # A stable fingerprint of the drawn frame. Any change -- blood, a mouth, eyes
    # slid two pixels -- moves it; an unchanged frame returns the same value.
    probe = """(() => {
        const c = document.getElementById('face');
        if (!c) return null;
        const g = c.getContext('2d');
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let h = 0x811c9dc5, opaque = 0;
        const colors = new Set();
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 0) continue;
            opaque++;
            colors.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
            h = (h ^ d[i]) * 16777619 >>> 0;
            h = (h ^ d[i + 1]) * 16777619 >>> 0;
            h = (h ^ d[i + 2]) * 16777619 >>> 0;
        }
        return { hash: h.toString(16), opaque, colors: colors.size,
                 w: c.width, h: c.height };
    })()"""

    wired = page.evaluate(
        """() => {
            const c = document.getElementById('face');
            const bar = document.getElementById('hud');
            return !!c && !!bar && c.parentElement === bar;
        }"""
    )
    check("the face is a slot in the status bar", wired)

    page.evaluate("window.__game.debug.setHp(100)")
    page.wait_for_timeout(120)
    first = page.evaluate(probe)
    if not check("the face paints pixels", first and first["opaque"] > 200,
                 f"{first}"):
        return
    check("the face uses more than one colour", first["colors"] >= 5,
          f"{first['colors']} distinct colours")

    # --- tiers ----------------------------------------------------------
    sigs = {}
    for hp, name in FACE_BANDS:
        page.evaluate(f"window.__game.debug.setHp({hp})")
        page.wait_for_timeout(80)
        sigs[name] = page.evaluate(probe)["hash"]
    distinct = len(set(sigs.values()))
    check("each health band draws its own face", distinct == len(FACE_BANDS),
          f"{distinct} distinct frames across {list(sigs)}: {sigs}")

    # --- gaze -----------------------------------------------------------
    # Facing north (aimAt solves yaw for it), a hit from the east is on the right
    # and a hit from the west on the left. Both must move the eyes, and both must
    # snap back to centre once the glance expires.
    page.evaluate("window.__game.debug.setHp(100)")
    page.evaluate("window.__game.debug.clearKeys()")
    pos = page.evaluate("() => [window.__game.player.x, window.__game.player.y]")
    page.evaluate(f"window.__game.debug.aimAt({pos[0]}, {pos[1]} - 10)")
    page.wait_for_timeout(60)
    centre = page.evaluate(probe)["hash"]

    page.evaluate(f"window.__game.debug.hurtPlayer(1, {pos[0]} + 6, {pos[1]})")
    page.wait_for_timeout(60)
    right = page.evaluate(probe)["hash"]
    page.evaluate(f"window.__game.debug.hurtPlayer(1, {pos[0]} - 6, {pos[1]})")
    page.wait_for_timeout(60)
    left = page.evaluate(probe)["hash"]
    check("the face glances toward the side it was hit from",
          len({centre, right, left}) == 3,
          f"centre/right/left: {centre} {right} {left}")

    page.wait_for_timeout(1100)          # the glance holds for 0.9s
    page.evaluate("window.__game.debug.setHp(100)")
    page.wait_for_timeout(80)
    back = page.evaluate(probe)["hash"]
    check("the glance snaps back to centre", back == centre,
          f"{back} vs {centre}")


def c_audio(page) -> None:
    """The music scheduler: it keeps time, M silences it, and each map retunes it.

    Nothing in a headless run can hear any of this, so the observable is the
    scheduler's own step counter. That is enough to catch the two failure modes
    that matter: a clock that stops, and a clock that runs at the wrong rate.
    """
    page.evaluate("window.__game.debug.clearKeys()")
    page.keyboard.press("Shift")           # any gesture satisfies the autoplay policy
    page.wait_for_timeout(150)
    state = page.evaluate("window.__game.debug.audio()")["state"]
    if not check("the audio context runs after a gesture", state == "running",
                 f"state={state}"):
        return

    def steps(ms: int) -> tuple[int, int]:
        a = page.evaluate("window.__game.debug.audio()")["step"]
        page.wait_for_timeout(ms)
        return a, page.evaluate("window.__game.debug.audio()")["step"]

    # A 16th note at 132bpm is 0.114s, so ~8.8 per second. The window is wide
    # on purpose: this measures the scheduler, not the sound card's clock.
    a, b = steps(1000)
    rate = b - a
    check("the music scheduler keeps time", 4 <= rate <= 16,
          f"{rate} sixteenths in 1s, expected ~8.8")

    page.keyboard.press("m")
    page.wait_for_timeout(80)
    check("M reports the mute", page.evaluate("window.__game.debug.audio()")["muted"])
    a, b = steps(400)
    check("M silences the music", a == b, f"{a} -> {b}")

    page.keyboard.press("m")
    page.wait_for_timeout(80)
    a, b = steps(400)
    check("M brings it back", b > a, f"{a} -> {b}")

    # The roots and tempo are data; a table that drifted out of range would show
    # up here as an undefined root rather than as a wrong note nobody can hear.
    page.evaluate("window.__game.debug.setLevel(0)")
    page.wait_for_timeout(120)
    slow = page.evaluate("window.__game.debug.audio()")
    page.evaluate("window.__game.debug.setLevel(4)")
    page.wait_for_timeout(120)
    fast = page.evaluate("window.__game.debug.audio()")
    check("each map tunes the riff darker and faster",
          fast["root"] < slow["root"] and fast["tempo"] > slow["tempo"],
          f"map0 {slow['root']}/{slow['tempo']} -> map4 {fast['root']}/{fast['tempo']}")

    page.evaluate("window.__game.debug.setLevel(0)")


def c_perf(page) -> None:
    """The frame rate under software rasterisation, over a few seconds of play."""
    page.evaluate("window.__game.debug.setLevel(0)")
    page.wait_for_timeout(500)
    before = page.evaluate("window.__game.info.frames")
    page.wait_for_timeout(3000)
    after = page.evaluate("window.__game.info.frames")
    fps_actual = (after - before) / 3.0
    check(f"holds a playable frame rate ({fps_actual:.0f} fps)", fps_actual > 20,
          f"{fps_actual:.1f} fps over 3s")


def c_content(page) -> None:
    """M3: doors open, pickups apply, reaching the exit completes the level."""
    page.evaluate("window.__game.debug.clearKeys()")

    # --- doors: solid while shut, passable once open -----------------------
    door = page.evaluate("""() => {
        const g = window.__game;
        const d = g.doors;
        if (!d.length) return null;
        return d[0];
    }""")
    if not check("map has doors", door is not None, str(door)):
        return
    shut = page.evaluate("window.__game.isSolidAt(...)".replace("...", f"{door['x']}, {door['y']}"))
    check("a shut door is solid", shut, f"door at {door['x']},{door['y']} not solid")

    page.evaluate(f"window.__game.debug.teleport({door['x']} + 0.5, {door['y']} + 1.5)")
    page.wait_for_timeout(900)          # doors open in 0.5s, then we check
    opened = page.evaluate(f"window.__game.doors.filter(d => d.x === {door['x']} && d.y === {door['y']})[0].open")
    passable = page.evaluate(f"!window.__game.isSolidAt({door['x']}, {door['y']})")
    check("standing at a door opens it", opened > 0.9, f"open={opened}")
    check("an open door is passable", passable, "still solid at full open")

    # --- pickups: walking over health raises hp ----------------------------
    # Ask the game where the pickups actually are. Guessing map coordinates has
    # burned this suite twice; a wrong guess passes for the wrong reason.
    page.evaluate("window.__game.debug.hurtPlayer(40)")
    hurt = page.evaluate("window.__game.player.hp")
    heal = page.evaluate("""() => {
        const g = window.__game;
        const it = g.debug.itemPositions().find(i => i.kind === 'item:health');
        if (!it) return null;
        g.debug.teleport(it.x, it.y);
        return g.items;
    }""")
    if not check("map has a health pickup", heal is not None, str(heal)):
        return
    page.wait_for_timeout(250)
    hp = page.evaluate("window.__game.player.hp")
    left = page.evaluate("window.__game.items")
    check("walking over a pickup heals", hp > hurt, f"hp {hurt} -> {hp}")
    check("the pickup is consumed", left < heal, f"items {heal} -> {left}")

    # a weapon pickup switches weapon and brings its own ammo
    swap = page.evaluate("""() => {
        const g = window.__game;
        const it = g.debug.itemPositions().find(i => i.kind === 'weapon:shotgun');
        if (!it) return null;
        g.debug.teleport(it.x, it.y);
        return g.player;
    }""")
    if check("map has a shotgun pickup", swap is not None):
        page.wait_for_timeout(250)
        after = page.evaluate("window.__game.player")
        check("picking up a weapon equips it", after["weapon"] == "shotgun", after["weapon"])
        check("the weapon brings ammo", after["ammo"]["shotgun"] > 0, str(after["ammo"]))

    # --- exit: reaching it completes the level ----------------------------
    ex = page.evaluate("window.__game.debug.exitCell()")
    page.evaluate(f"window.__game.debug.teleport({ex['x']} + 0.5, {ex['y']} + 0.5)")
    page.wait_for_timeout(300)
    overlay = page.evaluate("""() => {
        const o = document.getElementById('overlay');
        return {hidden: o.classList.contains('hidden'), text: o.textContent.slice(0, 40)};
    }""")
    check("reaching the exit completes the level", not overlay["hidden"], str(overlay))
    check("the exit overlay offers a way on", "CONTINUE" in overlay["text"] or "COMPLETE" in overlay["text"],
          overlay["text"])

    # --- progression: clearing a sector unlocks the next one ----------------
    page.click("#overlay #btn-next")
    page.wait_for_timeout(200)
    idx = page.evaluate("window.__game.level.index")
    check("continue advances to the next sector", idx == 1, f"index={idx}")
    page.keyboard.press("Tab")
    page.wait_for_timeout(120)
    unlocked = page.evaluate("""() => {
        const b = [...document.querySelectorAll('#lv-row button.lv')];
        return b.map(x => !x.disabled);
    }""")
    check("clearing a sector unlocks the next", unlocked[:2] == [True, True] and
          all(u is (i < 2) for i, u in enumerate(unlocked)), str(unlocked))
    page.keyboard.press("Tab")   # back into the world for the AI checks
    page.wait_for_timeout(80)


def c_ai(page) -> None:
    """M4: every kind exists, the flow field routes a blind enemy, fireballs bite."""
    page.evaluate("window.__game.debug.clearKeys()")

    # --- every enemy kind spawns, and dies --------------------------------
    # makeEnemy throws on an unknown kind, so a missing SPRITE_ART entry or a
    # legend/def mismatch surfaces here rather than as a black rectangle.
    kinds = page.evaluate("""() => {
        const g = window.__game;
        const L = g.level;
        let spot = null;
        for (let y = 1; y < L.h - 1 && !spot; y++)
            for (let x = 1; x < L.w - 1 && !spot; x++)
                if (!g.isSolidAt(x, y) && !g.isSolidAt(x, y - 1)) spot = {x, y};
        const out = {};
        for (const k of ['grunt', 'imp', 'demon', 'baron']) {
            try {
                g.debug.spawnEnemy(k, spot.x + 0.5, spot.y + 0.5);
            } catch (e) { out[k] = 'threw: ' + e.message; continue; }
            const found = g.debug.enemyPositions().filter(e => e.kind === k);
            out[k] = found.length ? {n: found.length, hp: found[0].hp} : 'did not spawn';
        }
        return out;
    }""")
    for k in ("grunt", "imp", "demon", "baron"):
        check(f"enemy kind '{k}' spawns", isinstance(kinds.get(k), dict), str(kinds.get(k)))
    check("enemy kinds have distinct hit points",
          len({v["hp"] for v in kinds.values() if isinstance(v, dict)}) == len(kinds),
          str(kinds))

    # --- the flow field routes an enemy that cannot see the player ----------
    # This is the whole point of the field. Find a spot where the enemy is
    # close enough to wake but a wall blocks line of sight, then confirm it
    # still closes distance. A greedy seeker would stall against that wall.
    routed = page.evaluate("""() => {
        const g = window.__game;
        const L = g.level;
        const solid = (x, y) => g.isSolidAt(x, y);
        // reachable open cells, flood filled from the player start
        let start = null;
        for (let y = 1; y < L.h - 1 && !start; y++)
            for (let x = 1; x < L.w - 1 && !start; x++)
                if (!solid(x, y)) start = [x, y];
        if (!start) return null;
        const seen = new Set([start[1] * L.w + start[0]]);
        const q = [start];
        for (let i = 0; i < q.length; i++) {
            const [x, y] = q[i];
            for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= L.w || ny >= L.h) continue;
                if (solid(nx, ny)) continue;
                const key = ny * L.w + nx;
                if (seen.has(key)) continue;
                seen.add(key); q.push([nx, ny]);
            }
        }
        // the player's own cell: pick one whose distance to every candidate is
        // inside wake range but not line-of-sight visible
        const px = start[0] + 0.5, py = start[1] + 0.5;
        g.debug.teleport(px, py);
        let best = null;
        for (const key of seen) {
            const x = key % L.w, y = (key - x) / L.w;
            const d = Math.hypot(x + 0.5 - px, y + 0.5 - py);
            if (d < 4 || d > 14) continue;
            if (g.losClear(x + 0.5, y + 0.5, px, py)) continue;
            if (!best || d > best.d) best = {x: x + 0.5, y: y + 0.5, d};
        }
        if (!best) return null;
        // Spawn before the noise. alertNoise() wakes whoever is already alive,
        // so alerting first leaves the creature we care about sitting in 'idle'
        // while some map-spawned bystander does the walking -- and the check
        // then measures whichever grunt happens to be nearest, which is often
        // one already stuck in melee range and therefore never moving.
        const id = g.debug.spawnEnemy('grunt', best.x, best.y);
        g.debug.alertNoise(best.x, best.y, 16);
        return {id: id, start: Math.hypot(best.x - px, best.y - py)};
    }""")
    if not check("found a blind-but-reachable cell to route from", routed is not None, str(routed)):
        return
    # Follow the one enemy we placed, by id, and measure it the way the field
    # measures it: by its own BFS distance to the player. Straight-line distance
    # is the wrong ruler here -- level 1's rooms are separated by dividing walls,
    # so the route out of the enemy's room detours, and Euclidean distance can
    # rise for a second or two while the enemy is making real progress toward
    # you. The field distance falling is the actual claim being tested.
    def field_dist():
        return page.evaluate("""(id) => {
            const g = window.__game, L = g.level;
            const f = g.debug.flowField();
            if (!f) return null;
            for (const e of g.debug.enemyPositions()) {
                if (e.id !== id) continue;
                return {d: f[Math.floor(e.y) * L.w + Math.floor(e.x)], state: e.state};
            }
            return null;
        }""", routed["id"])
    a = None
    # The field is repainted at 4 Hz, so the first read after teleporting the
    # player still describes the OLD source cell -- the previous check left the
    # player on the exit tile, which is three steps from where this one spawns
    # the grunt. Let it repaint before taking the baseline, or the comparison is
    # stale-field-against-fresh-field and measures the repaint, not the routing.
    page.wait_for_timeout(400)
    a = field_dist()
    page.wait_for_timeout(1500)
    b = field_dist()
    check("the flow field walks a blind enemy toward the player",
          a is not None and b is not None and b["state"] == "chase" and b["d"] < a["d"],
          f"field distance {a and a['d']} -> {b and b['d']} (state {b and b['state']})")

    # --- fireballs -------------------------------------------------------
    # An imp at range with line of sight must eventually put a bolt in the
    # player. Nothing about this is guaranteed by the melee path, so it is
    # checked on its own.
    page.evaluate("window.__game.debug.clearKeys()")
    fired = page.evaluate("""() => {
        const g = window.__game;
        const imp = g.debug.enemyDef('imp');
        if (!imp || !imp.shot) return null;
        // hurtPlayer() returns early on a corpse, so a player who died to the
        // melee check above would fail this one for an unrelated reason.
        g.debug.revive();
        const p = g.player;
        const R = imp.shot.range;
        for (let y = 1; y < g.level.h - 1; y++) {
            for (let x = 1; x < g.level.w - 1; x++) {
                const ix = x + 0.5, iy = y + 0.5;
                const d = Math.hypot(ix - p.x, iy - p.y);
                // 2 cells clear of melee reach, so nothing that lands here can
                // be a claw -- and inside shot range, or the imp never shoots.
                if (d < 2 || d > R - 1) continue;
                if (g.isSolidAt(ix, iy)) continue;
                // LOS from where the imp will actually stand, not from a cell
                // next to it: an imp that cannot see the player stays 'idle'
                // forever and the check measures a silence it did not cause.
                if (!g.losClear(ix, iy, p.x, p.y)) continue;
                g.debug.spawnEnemy('imp', ix, iy);
                return {at: [ix, iy], d: +d.toFixed(2), taken: g.stats.dmgTaken};
            }
        }
        return null;
    }""")
    if check("found a firing lane for an imp", fired is not None, str(fired)):
        page.wait_for_timeout(4000)
        taken1 = page.evaluate("window.__game.stats.dmgTaken")
        check("an imp's fireball damages the player", taken1 > fired["taken"],
              f"damage taken {fired['taken']} -> {taken1}")

    # bolts do not survive the level: this is the dispose/leak story for the
    # projectile system, and the only place it can be observed
    bolts = page.evaluate("window.__game.debug.projectilePositions().length")
    page.evaluate("window.__game.debug.setLevel(0)")
    page.wait_for_timeout(300)
    bolts2 = page.evaluate("window.__game.debug.projectilePositions().length")
    check("reloading a level clears in-flight fireballs", bolts2 == 0, f"{bolts} -> {bolts2}")


def capture_shots(page) -> None:
    """Archive the campaign: the boot screen, one frame per map, the death screen.

    Every behavioural check can pass on a map that looks wrong -- a texture that
    reads as static, a corridor with no ceiling, a room lit flat. Nothing else in
    the suite looks at a picture, so this is where a human gets to. The frames are
    overwritten on every run, which is the point: a stale frame in shots/ is a
    lie, and the only archive worth keeping is the one the suite just made.
    """
    page.evaluate("window.__game.debug.clearKeys()")
    page.evaluate("window.__game.debug.revive()")
    page.evaluate("document.getElementById('overlay').classList.add('hidden')")

    n = page.evaluate("window.__game.debug.validateMaps().length")
    for i in range(n):
        page.evaluate(f"window.__game.debug.setLevel({i})")
        page.wait_for_timeout(450)         # let a frame render, and the eye adapt
        name = page.evaluate("window.__game.level.name").lower()
        page.screenshot(path=str(SHOTS / f"map-{i}-{name}.png"))

    page.evaluate("window.__game.debug.hurtPlayer(9999)")
    page.wait_for_timeout(350)
    page.screenshot(path=str(SHOTS / "99-death.png"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="substring filter on check name")
    args = ap.parse_args()

    if not GAME.exists():
        print(f"FATAL: {GAME} missing -- run assemble.py", file=sys.stderr)
        return 1
    SHOTS.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as pw:
        flags = probe_flags(pw)
        browser, ctx, page, console_errors = open_page(pw, flags)
        try:
            c_ready(page)
            # The boot screen is the only frame that shows the controls to a human,
            # and c_picker dismisses it a few lines later.
            page.screenshot(path=str(SHOTS / "00-boot.png"))
            c_webgl(page)
            c_console(page, console_errors)
            c_pixels(page)
            c_picker(page)
            c_face(page)
            c_audio(page)
            c_movement(page)
            c_arrow_turn(page)
            c_collision(page)
            c_combat(page)
            c_campaign(page)
            c_dispose(page)
            c_drawcalls(page)
            c_content(page)
            c_ai(page)
            c_perf(page)
            page.wait_for_timeout(300)
            capture_shots(page)
        finally:
            browser.close()

    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    if failed:
        print("failed: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())