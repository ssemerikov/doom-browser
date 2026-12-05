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
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  -- {detail}" if detail else ""))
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
            page.screenshot(path=str(SHOTS / "m0-pipeline.png"))
        finally:
            browser.close()

    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    if failed:
        print("failed: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())