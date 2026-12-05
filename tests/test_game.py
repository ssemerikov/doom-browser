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
            c_webgl(page)
            c_console(page, console_errors)
            c_pixels(page)
            c_movement(page)
            c_arrow_turn(page)
            c_collision(page)
            c_combat(page)
            c_content(page)
            page.wait_for_timeout(300)
            page.screenshot(path=str(SHOTS / "m1-graybox.png"))
        finally:
            browser.close()

    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    if failed:
        print("failed: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())