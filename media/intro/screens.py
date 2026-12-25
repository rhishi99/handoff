#!/usr/bin/env python3
"""Turn the two terminal recordings into media/intro/terminal.js. Dev-only.

Needs pyte. Usage: screens.py CAST_A.json CAST_B.json [--text]
A cast is a list of [seconds, "o", data]. Text and numbers are never changed: only idle time,
the footer row and screens that show a personal path are left out. --text prints the key screens.
"""
import getpass
import json
import re
import sys
from pathlib import Path

import pyte

COLS, ROWS, STEP = 100, 30, 0.1
PRIVATE = re.compile(r"Users[\\/]|@gmail|" + re.escape(getpass.getuser()) + r"[\\/]|rhishi", re.I)
# (cast, video start s, video end s, recording start s, recording end s). Equal recording times hold one screen.
CUTS = [
    ("A", 35.0, 38.4, 5.0, 5.0), ("A", 38.5, 42.4, 8.1, 8.1), ("A", 42.5, 42.9, 9.5, 9.5),
    ("A", 43.0, 48.0, 11.0, 125.0), ("A", 48.4, 51.4, 127.5, 127.5), ("A", 51.5, 53.0, 134.0, 160.0),
    ("A", 53.3, 58.2, 167.2, 167.2), ("A", 58.3, 60.9, 168.7, 168.7), ("A", 61.0, 62.5, 191.0, 217.0),
    ("A", 62.7, 65.4, 218.7, 218.7), ("A", 65.5, 67.1, 303.2, 303.2), ("A", 67.2, 71.1, 312.0, 312.0),
    ("A", 71.2, 73.7, 314.2, 314.2), ("A", 73.8, 77.5, 321.5, 321.5),
    ("B", 78.0, 82.4, 7.4, 7.4), ("B", 82.5, 84.6, 8.4, 8.4), ("B", 84.7, 86.9, 12.0, 12.0), ("B", 87.0, 89.0, 41.7, 41.7),
]


def samples(name):
    for cast, v0, v1, r0, r1 in CUTS:
        if cast != name:
            continue
        count = 1 if r0 == r1 else round((v1 - v0) / STEP) + 1
        for i in range(count):
            part = i / max(1, count - 1)
            yield round((v0 + part * (v1 - v0)) * 1000), r0 + part * (r1 - r0)


def runs(line):
    """Split one row into [column, text, style] runs. Each symbol outside ASCII is its own run."""
    out = []
    for col in range(COLS):
        c = line[col]
        if not c.data:
            continue
        fg, bg = (c.bg, c.fg) if c.reverse else (c.fg, c.bg)
        if c.reverse:
            fg, bg = ("bg" if fg == "default" else fg), ("fg" if bg == "default" else bg)
        style = (fg, bg, int(c.bold))
        if c.data == " " and bg == "default":
            continue
        last = out[-1] if out else None
        if last and last[2] == style and c.data.isascii() and last[1].isascii() and col - last[0] - len(last[1]) in (0, 1):
            last[1] += " " * (col - last[0] - len(last[1])) + c.data
        else:
            out.append([col, c.data, style])
    return out


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    rows, styles, frames, index = [], [], [], {}
    for name, file in zip("AB", sys.argv[1:3]):
        cast = json.loads(Path(file).read_text(encoding="utf-8"))
        screen = pyte.Screen(COLS, ROWS)
        stream = pyte.Stream(screen)
        at = 0
        for ms, sec in samples(name):
            while at < len(cast) and cast[at][0] <= sec:
                if cast[at][1] == "o":
                    stream.feed(cast[at][2])
                at += 1
            text = screen.display[:-1]
            if any(PRIVATE.search(line) for line in text):
                print(f"held {name} {sec:.1f} s (video {ms} ms): personal path")
                continue
            ids = []
            for y in range(ROWS - 1):
                row = runs(screen.buffer[y])
                key = json.dumps(row)
                if key not in index:
                    index[key] = len(rows)
                    for run in row:
                        if run[2] not in styles:
                            styles.append(run[2])
                        run[2] = styles.index(run[2])
                    rows.append(row)
                ids.append(index[key])
            if not frames or frames[-1][1] != ids:
                frames.append([ms, ids])
                if "--text" in sys.argv and not 43000 < ms < 48000:
                    print(f"===== {name} {sec:.1f} s -> video {ms} ms")
                    print("\n".join(f"{y:2d} {line.rstrip()}" for y, line in enumerate(text) if line.strip()))
    out = Path(__file__).with_name("terminal.js")
    data = {"styles": styles, "rows": rows, "frames": frames}
    out.write_text("const TERM = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8", newline="\n")
    print(f"{len(frames)} screens, {len(rows)} rows, {out.stat().st_size} bytes; styles {styles}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
