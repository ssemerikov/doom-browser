#!/usr/bin/env python3
"""Assemble the single-file deliverable: index.html.

Dev sources live in src/ and vendor/ so they stay editable and diffable.
This script stitches them into ONE self-contained index.html that runs from
file:// with no server and no network.

Nothing here formats or minifies the three.js blob -- it is inserted verbatim
between sentinel comments, so the deliverable keeps a pristine copy of the
library that can be re-inlined with a single command.
"""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"

THREE_START = "/*<<<THREEJS_0.147.0_START>>>*/"
THREE_END = "/*<<<THREEJS_0.147.0_END>>>*/"

MARKERS = ("<!--__CSS__-->", "<!--__THREE__-->", "<!--__GAME__-->")


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


def main() -> int:
    shell = read(SRC / "shell.html")
    css = read(SRC / "style.css")
    game = read(SRC / "game.js")
    three = read(ROOT / "vendor" / "three.min.js")

    for marker in MARKERS:
        if marker not in shell:
            print(f"FATAL: shell.html missing marker {marker}", file=sys.stderr)
            return 1

    # Inlining a blob into a <script> element is only safe if the blob has no
    # literal </script. Verified for r147, asserted here so a future library
    # swap fails loudly instead of producing a silently truncated file.
    if "</script" in three.lower():
        print("FATAL: three.min.js contains </script -- cannot inline verbatim",
              file=sys.stderr)
        return 1

    out = shell
    out = out.replace("<!--__CSS__-->", css)
    out = out.replace("<!--__THREE__-->", THREE_START + "\n" + three + "\n" + THREE_END)
    out = out.replace("<!--__GAME__-->", game)

    dest = ROOT / "index.html"
    dest.write_text(out, encoding="utf-8")
    print(f"wrote {dest} ({dest.stat().st_size:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())