#!/usr/bin/env python3
"""Write a contact sheet of every authored sprite, straight from the game.

The harness proves the pickups and enemies *work*; it says nothing about how
they look. Level geometry, camera framing and lighting all get in the way of
judging 16px art, so this asks the page for window.__game.debug.spriteSheet()
-- which composites the real textures through the real pipeline -- and saves
the result.

    tools/sheet.py                 # everything, -> tests/shots/sheet.png
    tools/sheet.py --scale 8
"""
from __future__ import annotations

import argparse
import base64
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from tests.test_game import FLAG_CACHE, SHOTS, open_page  # noqa: E402

from playwright.sync_api import sync_playwright  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scale", type=int, default=6)
    ap.add_argument("--out", default=str(SHOTS / "sheet.png"))
    args = ap.parse_args()

    flags = json.loads(FLAG_CACHE.read_text()) if FLAG_CACHE.exists() else []
    with sync_playwright() as pw:
        browser, ctx, page, errs = open_page(pw, flags)
        try:
            page.wait_for_function("window.__ready === true", timeout=15000)
            url = page.evaluate("s => window.__game.debug.spriteSheet(s)", args.scale)
            if not url.startswith("data:image/png"):
                print("spriteSheet returned nothing usable", file=sys.stderr)
                return 1
            out = Path(args.out)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(base64.b64decode(url.split(",", 1)[1]))
            print(f"wrote {out} ({out.stat().st_size:,} bytes)")
            if errs:
                print("console errors:", errs[:3], file=sys.stderr)
        finally:
            browser.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())