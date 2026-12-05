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
ROW = re.compile(r"'([.a-z]*)'")
KEY = re.compile(r"^  (\w+):", re.M)


def entries(block: str) -> list[tuple[str, str]]:
    """Top-level keys of a table object, each with the text that follows it.

    The two tables are laid out differently on purpose -- SPRITE_ART gives each
    frame its own multi-line array, ITEM_ART packs a whole sprite onto a couple
    of lines -- so the split is done by scanning for keys, not by matching the
    shape of an array. Anything that has to know the layout breaks this tool.
    """
    keys = [(m.group(1), m.end()) for m in KEY.finditer(block)]
    return [(k, block[a:(keys[i + 1][1] if i + 1 < len(keys) else len(block))])
            for i, (k, a) in enumerate(keys)]


def frames_of(text: str) -> list[list[str]]:
    """Split one entry's text into frames on comment boundaries.

    A comment-only line ends the frame being collected; consecutive comment
    lines are one boundary, not several. Rows may share a line.
    """
    frames: list[list[str]] = []
    cur: list[str] = []
    prev_blank = True
    for line in text.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("//"):
            if cur and not prev_blank:
                frames.append(cur)
                cur = []
            prev_blank = True
            continue
        rows = ROW.findall(s)
        if rows:
            cur.extend(rows)
            prev_blank = False
    if len(cur) >= 2:
        frames.append(cur)
    return frames


def mirror(half: str) -> str:
    return half + half[::-1]


def compose(frame: list[str]) -> list[str]:
    """Mirror, then generate the 1px rim -- same rules as spriteGrid()."""
    # Ragged rows are an authoring bug, not a crash: pad so the preview still
    # prints and the RAGGED flag in main() is the only signal.
    width = max(len(r) for r in frame)
    grid: list[list[str | None]] = [
        [c if c != "." else None for c in mirror(r.ljust(width, "."))]
        for r in frame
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


BLOCK_COMMENT = re.compile(r"/\*.*?\*/", re.S)


def strip_block_comments(src: str) -> str:
    """Remove /* ... */ prose before parsing.

    Explanatory comments live inside these tables, and a comment that quotes a
    single character ('b') is indistinguishable from a row of art to the row
    regex. Replacing the span with the same number of newlines keeps line
    numbers meaningful in anything that reports a position.
    """
    return BLOCK_COMMENT.sub(lambda m: "\n" * m.group(0).count("\n"), src)


TABLES = ("SPRITE_ART", "ITEM_ART")


def tables(src: str) -> list[tuple[str, str]]:
    """Pull each char-map table out of game.js as (table name, body)."""
    out = []
    for name in TABLES:
        start = src.find(f"var {name}")
        if start < 0:
            continue
        rest = src[start:]
        end = rest.find("\nvar ", 1)
        out.append((name, rest[: end if end > 0 else len(rest)]))
    return out


def main() -> int:
    want = set(sys.argv[1:]) or None
    src = strip_block_comments(SRC.read_text())
    found = 0
    for tname, block in tables(src):
        for kind, body in entries(block):
            if want and kind not in want:
                continue
            found += 1
            frames = frames_of(body)
            print(f"\n=== {tname}.{kind}: {len(frames)} frame(s) ===")
            for n, frame in enumerate(frames):
                widths = sorted({len(r) for r in frame})
                flag = "" if widths == [8] else f"   <-- RAGGED, half-widths {widths}, need 8"
                print(f"-- frame {n} ({len(frame[0]) * 2}x{len(frame)}){flag}")
                for row in compose(frame):
                    print("|" + row + "|")
    if not found:
        print("no sprites found -- is the art still shaped as expected?", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())