#!/usr/bin/env python3
"""Validate and preview the campaign maps straight out of src/game.js.

A 40x20 ASCII map is 800 characters of hand-typed alignment, and the failure
mode -- one row one character short -- is invisible until parseMap throws at
load time. This checks every map in the block in about a second, which is fast
enough to author against.

    tools/maps.py            # validate every map
    tools/maps.py FOUNDRY    # validate one, and print it
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parent.parent / "src" / "game.js"

# Mirrors CHAR_LEGEND in game.js. Kept here so a map typo is caught before a
# browser is launched; if the two ever disagree, the harness is the tiebreak.
LEGEND = set("#%*=.,~_DSLPpxlzidcHhAaRrkKb234")
WALK = set(".~,_xphHARrakKb234zidcDS")   # anything that is not a wall char
# Void is a chasm the player cannot cross, so reachability has to block on it.
# Treating it as floor here would call an unwinnable map winnable.
WALL = set("#%*_")


def extract(src: str) -> list[tuple[str, str, list[str]]]:
    """Return (name, theme, rows) for each level in the LEVELS block.

    Bounded to the array literal itself: ENEMY_DEFS and WEAPONS use the same
    `name: '...'` shape, and matching those reports nine phantom maps.
    """
    start = src.find("var LEVELS = [")
    if start < 0:
        raise SystemExit("no LEVELS block found in game.js")
    end = src.find("\n];", start)
    if end < 0:
        raise SystemExit("LEVELS block is not terminated by a line starting '];'")
    block = src[start:end]

    out: list[tuple[str, str, list[str]]] = []
    heads = [(m.group(1), m.start(), m.end()) for m in re.finditer(r"name:\s*'([^']+)'", block)]
    for i, (name, _s, e) in enumerate(heads):
        tail = block[e: heads[i + 1][1] if i + 1 < len(heads) else len(block)]
        rows = re.findall(r"^\s*'([^']*)',?\s*$", tail, re.M)
        theme = re.search(r"theme:\s*'([^']+)'", tail)
        out.append((name, theme.group(1) if theme else "?", rows))
    return out


def check(name: str, rows: list[str]) -> list[str]:
    problems: list[str] = []
    if not rows:
        return [f"{name}: no rows found -- is the block shaped as this tool expects?"]
    widths = {len(r) for r in rows}
    if len(widths) != 1:
        bad = [(i, len(r)) for i, r in enumerate(rows) if len(r) != max(widths)]
        problems.append(f"{name}: ragged rows, widths {sorted(widths)}, outliers {bad[:6]}")
    w = max(widths)
    for i, r in enumerate(rows):
        unknown = sorted(set(r) - LEGEND)
        if unknown:
            problems.append(f"{name} row {i}: chars not in the legend: {unknown}")
    if rows:
        for edge, label in ((0, "top"), (len(rows) - 1, "bottom")):
            if set(rows[edge]) - WALL:
                problems.append(f"{name}: {label} border row is not all wall")
        for i, r in enumerate(rows):
            for col in (0, len(r) - 1):
                if r[col] not in WALL:
                    problems.append(f"{name} row {i}: non-solid side border at col {col}")
                    break
    for ch, label in (("p", "player start"), ("x", "exit")):
        n = sum(r.count(ch) for r in rows)
        if n != 1:
            problems.append(f"{name}: {n} '{ch}' ({label}), expected exactly 1")

    problems += [_p for _p in connectivity(name, rows)]
    return problems


def connectivity(name: str, rows: list[str]) -> list[str]:
    """Is the exit reachable from the start? Doors count as passable."""
    if not rows or any(len(r) != len(rows[0]) for r in rows):
        return []
    h, w = len(rows), len(rows[0])
    start = exit_ = None
    for y, r in enumerate(rows):
        for x, ch in enumerate(r):
            if ch == "p":
                start = (x, y)
            elif ch == "x":
                exit_ = (x, y)
    if not start or not exit_:
        return []
    seen = {start}
    q = [start]
    while q:
        x, y = q.pop()
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if not (0 <= nx < w and 0 <= ny < h):
                continue
            if rows[ny][nx] in WALL:
                continue
            if (nx, ny) in seen:
                continue
            seen.add((nx, ny))
            q.append((nx, ny))
    if exit_ not in seen:
        return [f"{name}: exit at {exit_} is not reachable from start {start}"]
    return []


def preview(name: str, rows: list[str]) -> None:
    print(f"\n=== {name}: {len(rows)}x{len(rows[0]) if rows else 0} ===")
    for i, r in enumerate(rows):
        marks = []
        if "p" in r:
            marks.append("start")
        if "x" in r:
            marks.append("exit")
        note = f"   <- {', '.join(marks)}" if marks else ""
        print(f"{i:2d} {r}{note}")


def main() -> int:
    want = {a.upper() for a in sys.argv[1:]}
    src = SRC.read_text()
    maps = extract(src)
    if not maps:
        print("no maps found", file=sys.stderr)
        return 1
    problems: list[str] = []
    for name, theme, rows in maps:
        problems += check(name, rows)
        if want and name.upper() in want:
            preview(name, rows)
    if problems:
        for p in problems:
            print("PROBLEM  " + p, file=sys.stderr)
    print(f"{len(maps)} map(s): {', '.join(n for n, _, _ in maps)}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())