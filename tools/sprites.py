#!/usr/bin/env python3
"""Preview the char-map sprite art in a terminal, without launching a browser.

The sprite data lives in src/game.js; this parses it out, applies the same
mirror + auto-outline the game applies, and prints it as blocks. Editing art
is far faster in a terminal than through a screenshot loop, so this is the
tool to use during a content pass.

    tools/sprites.py            # every sprite, every frame
    tools/sprites.py grunt      # one sprite
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parent.parent / "src" / "game.js"
OUTLINE = "#"          # the generated rim
EMPTY = " "
ROW = re.compile(r"'([.a-z]*)',?$")


def frames_of(body: str) -> list[list[str]]:
    """Split one sprite's body into frames on comment boundaries."""
    frames: list[list[str]] = []
    cur: list[str] = []
    for line in body.splitlines():
        s = line.strip()
        if s.startswith("//"):
            if len(cur) >= 2:
                frames.append(cur)
                cur = []
            continue
        m = ROW.fullmatch(s)
        if m:
            cur.append(m.group(1))
    if len(cur) >= 2:
        frames.append(cur)
    return frames


def mirror(half: str) -> str:
    return half + half[::-1]


def compose(frame: list[str]) -> list[str]:
    """Mirror, then generate the 1px rim -- same rules as spriteGrid()."""
    grid: list[list[str | None]] = [
        [c if c != "." else None for c in mirror(r)] for r in frame
    ]
    h, w = len(grid), len(grid[0])
    out: list[list[str | None]] = [[None] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            if grid[y][x]:
                out[y][x] = grid[y][x]
            elif ((y and grid[y - 1][x]) or (y < h - 1 and grid[y + 1][x]) or
                  (x and grid[y][x - 1]) or (x < w - 1 and grid[y][x + 1])):
                out[y][x] = OUTLINE
    return ["".join(c or EMPTY for c in row) for row in out]


def main() -> int:
    want = sys.argv[1] if len(sys.argv) > 1 else None
    src = SRC.read_text()
    block = src[src.index("var SPRITE_ART"):src.index("var SPRITE_PAL")]
    found = 0
    for m in re.finditer(r"^\s{2}(\w+):\s*\[$(.*?)^\s{2}\]", block, re.S | re.M):
        kind, body = m.group(1), m.group(2)
        if want and want != kind:
            continue
        found += 1
        frames = frames_of(body)
        print(f"\n=== {kind}: {len(frames)} frame(s) ===")
        for n, frame in enumerate(frames):
            print(f"-- frame {n} ({len(frame[0]) * 2}x{len(frame)})")
            for row in compose(frame):
                print("|" + row + "|")
    if not found:
        print("no sprites found -- is SPRITE_ART still shaped as expected?", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())