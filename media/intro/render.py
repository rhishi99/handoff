#!/usr/bin/env python3
"""Deterministic renderer for the 42-second handoff intro video.

Dev-only script: requires Python Playwright, Chrome (overridable via --chrome
or CHROME_PATH), and ffmpeg/ffprobe.

What it does:
1. Reads the embedded Archivo @font-face line from site/index.html (never prints it).
2. Captures 1260 frames (42 s at 30 fps) into a temporary directory (never into the repo).
3. Checks DOM layout: no overflow, every visible text element >= 28 px.
4. Encodes:
   - site/intro.mp4 (H.264 + AAC music from media/intro/music.m4a, faststart, <= 3 MB)
   - site/intro-poster.png (<= 150 KB)
   - assets/intro.gif (800 px wide, loops, silent, <= 5 MB)
   - ~/.claude/detached/handoff-docs-preview/intro-sheet.png (every 2 s, 6 cols, <= 1200 px wide)
5. Reports ffprobe duration/dimensions/codec and output file sizes.

music.m4a is generated from oscillators (84 bpm, no samples). Scene cuts sit on its beats.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
INTRO_HTML = SCRIPT_DIR / "intro.html"
MUSIC = SCRIPT_DIR / "music.m4a"
SITE_HTML = REPO_ROOT / "site" / "index.html"

WIDTH = 1280
HEIGHT = 720
FPS = 30
DURATION_SEC = 42
TOTAL_FRAMES = FPS * DURATION_SEC
WORKERS = 3
POSTER_MS = 4500  # Opening scene, fully drawn


def extract_archivo_font_css(site_html: Path) -> str:
    """Extract the embedded Archivo @font-face rule without printing it."""
    text = site_html.read_text(encoding="utf-8")
    match = re.search(r"@font-face\s*\{[^}]*font-family\s*:\s*Archivo[^}]*\}", text)
    if not match:
        raise RuntimeError(f"Could not locate Archivo @font-face rule in {site_html}")
    return match.group(0)


def check_layout(page: Any, sample_ms_list: list[int]) -> list[str]:
    """Verify visible text is >= 28 px and stays within 1280x720 with no overflow."""
    issues: list[str] = []
    for ms in sample_ms_list:
        page.evaluate(f"window.seek({ms})")
        found = page.evaluate(
            """() => {
              const errs = [];
              const stage = document.getElementById('stage');
              const sr = stage.getBoundingClientRect();
              const active = Array.from(document.querySelectorAll('.scene')).find(
                (el) => getComputedStyle(el).visibility === 'visible'
              );
              if (!active) return ['no visible scene'];
              if (active.scrollWidth > active.clientWidth + 1) {
                errs.push(`${active.id}: horizontal overflow ${active.scrollWidth} > ${active.clientWidth}`);
              }
              if (active.scrollHeight > active.clientHeight + 1) {
                errs.push(`${active.id}: vertical overflow ${active.scrollHeight} > ${active.clientHeight}`);
              }
              const walker = document.createTreeWalker(active, NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                if (!node.nodeValue || !node.nodeValue.trim()) continue;
                const el = node.parentElement;
                if (!el) continue;
                const st = getComputedStyle(el);
                if (st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) continue;
                const fs = parseFloat(st.fontSize);
                if (fs < 27.9) {
                  errs.push(`${active.id}: font ${fs}px < 28px on "${node.nodeValue.trim().slice(0, 40)}"`);
                }
                const range = document.createRange();
                range.selectNodeContents(node);
                const r = range.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                if (r.right > sr.right + 2) {
                  errs.push(`${active.id}: right clip ${Math.round(r.right)} > ${sr.right} on "${node.nodeValue.trim().slice(0, 40)}"`);
                }
                if (r.bottom > sr.bottom + 2) {
                  errs.push(`${active.id}: bottom clip ${Math.round(r.bottom)} > ${sr.bottom} on "${node.nodeValue.trim().slice(0, 40)}"`);
                }
              }
              return errs;
            }"""
        )
        for item in found:
            issues.append(f"[{ms}ms] {item}")
    return issues


def capture_frames(stage_html: Path, frames_dir: Path, launch_kwargs: dict[str, Any], worker: int) -> None:
    """Capture every WORKERS-th frame in its own browser; seek() makes frames independent."""
    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kwargs)
        page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1)
        page.goto(stage_html.as_uri(), wait_until="load")
        page.evaluate("() => document.fonts.ready")
        for frame in range(worker, TOTAL_FRAMES, WORKERS):
            page.evaluate(f"window.seek({frame * 1000.0 / FPS:.3f})")
            page.screenshot(path=str(frames_dir / f"frame_{frame:04d}.png"))
        browser.close()


def run_cmd(cmd: list[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed ({proc.returncode}): {' '.join(cmd)}\n{proc.stderr}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Render the handoff 42 s intro video.")
    parser.add_argument(
        "--chrome",
        default=os.environ.get("CHROME_PATH", ""),
        help="Optional path to Chrome/Chromium executable (or set CHROME_PATH).",
    )
    parser.add_argument(
        "--sheet-only",
        action="store_true",
        help="Skip full 30 fps render; capture only contact sheet + poster + layout check.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    font_css = extract_archivo_font_css(SITE_HTML)

    mp4_out = REPO_ROOT / "site" / "intro.mp4"
    poster_out = REPO_ROOT / "site" / "intro-poster.png"
    gif_out = REPO_ROOT / "assets" / "intro.gif"
    sheet_out = Path.home() / ".claude" / "detached" / "handoff-docs-preview" / "intro-sheet.png"
    sheet_out.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="handoff-intro-frames-") as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        frames_dir = tmp_dir / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        # Inject Archivo font CSS into a temp copy of intro.html (never modifies repo file)
        raw_html = INTRO_HTML.read_text(encoding="utf-8")
        injected_html = re.sub(
            r'<style id="injected-font">.*?</style>',
            lambda _: f'<style id="injected-font">\n{font_css}\n</style>',
            raw_html,
            count=1,
            flags=re.DOTALL,
        )
        stage_html = tmp_dir / "intro-stage.html"
        stage_html.write_text(injected_html, encoding="utf-8")

        launch_kwargs: dict[str, Any] = {"headless": True}
        if args.chrome:
            launch_kwargs["executable_path"] = args.chrome

        with sync_playwright() as p:
            browser = p.chromium.launch(**launch_kwargs)
            page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1)
            page.goto(stage_html.as_uri(), wait_until="load")
            page.evaluate("() => document.fonts.ready")

            # Check font sizes and bounds at steady-state points across every scene
            samples = [4500, 10900, 16800, 22500, 29500, 35400, 41500]
            issues = check_layout(page, samples)
            if issues:
                print("LAYOUT ISSUES DETECTED:", file=sys.stderr)
                for issue in issues:
                    print("  " + issue, file=sys.stderr)
                browser.close()
                return 2

            # Always capture poster frame and contact sheet frames (every 2 s)
            raw_poster = tmp_dir / "poster-raw.png"
            page.evaluate(f"window.seek({POSTER_MS})")
            page.screenshot(path=str(raw_poster))

            sheet_dir = tmp_dir / "sheet"
            sheet_dir.mkdir(parents=True, exist_ok=True)
            for idx, sec in enumerate(range(0, DURATION_SEC, 2)):
                ms = sec * 1000
                page.evaluate(f"window.seek({min(ms, DURATION_SEC * 1000)})")
                page.screenshot(path=str(sheet_dir / f"s_{idx:02d}.png"))

            if not args.sheet_only:
                print(f"Capturing {TOTAL_FRAMES} frames at {FPS} fps to temp folder...")
                with ThreadPoolExecutor(WORKERS) as pool:
                    jobs = [
                        pool.submit(capture_frames, stage_html, frames_dir, launch_kwargs, worker)
                        for worker in range(WORKERS)
                    ]
                    for job in jobs:
                        job.result()

            browser.close()

        # Optimize poster PNG (max 150 KB)
        run_cmd([
            "ffmpeg", "-y", "-i", str(raw_poster),
            "-vf", "scale=1280:720",
            "-compression_level", "9",
            str(poster_out),
        ])
        if poster_out.stat().st_size > 150 * 1024:
            # Quantize to crisp flat palette so poster stays tiny and razor sharp
            run_cmd([
                "ffmpeg", "-y", "-i", str(raw_poster),
                "-vf", "split[a][b];[a]palettegen=max_colors=64:stats_mode=single[p];[b][p]paletteuse=dither=none",
                str(poster_out),
            ])

        # Build contact sheet: 6 columns x 4 rows, <= 1200 px wide (6 * 200 = 1200)
        run_cmd([
            "ffmpeg", "-y",
            "-framerate", "1",
            "-i", str(sheet_dir / "s_%02d.png"),
            "-vf", "scale=200:-1,tile=6x4",
            "-frames:v", "1",
            str(sheet_out),
        ])

        if not args.sheet_only:
            # Encode MP4: H.264, yuv420p, faststart, music, <= 3 MB
            run_cmd([
                "ffmpeg", "-y",
                "-framerate", str(FPS),
                "-i", str(frames_dir / "frame_%04d.png"),
                "-i", str(MUSIC),
                "-c:v", "libx264",
                "-preset", "slow",
                "-crf", "24",
                "-pix_fmt", "yuv420p",
                "-movflags", "+faststart",
                "-c:a", "copy",
                "-shortest",
                str(mp4_out),
            ])

            # Encode GIF: 800 px wide, loops, <= 5 MB, readable flat text
            palette = tmp_dir / "palette.png"
            run_cmd([
                "ffmpeg", "-y",
                "-i", str(mp4_out),
                "-vf", "fps=10,scale=800:-1:flags=lanczos,palettegen=max_colors=64:stats_mode=diff",
                str(palette),
            ])
            run_cmd([
                "ffmpeg", "-y",
                "-i", str(mp4_out),
                "-i", str(palette),
                "-filter_complex", "fps=10,scale=800:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle",
                "-loop", "0",
                str(gif_out),
            ])

    # Report sizes and ffprobe details
    print(f"sheet:  {sheet_out} ({sheet_out.stat().st_size} bytes)")
    print(f"poster: {poster_out} ({poster_out.stat().st_size} bytes)")
    if not args.sheet_only:
        print(f"mp4:    {mp4_out} ({mp4_out.stat().st_size} bytes)")
        print(f"gif:    {gif_out} ({gif_out.stat().st_size} bytes)")
        probe = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-select_streams", "v:0",
                "-show_entries", "stream=codec_name,pix_fmt,width,height,r_frame_rate",
                "-show_entries", "format=duration,size",
                "-of", "json",
                str(mp4_out),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
        )
        print("ffprobe:")
        print(probe.stdout.strip())

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
