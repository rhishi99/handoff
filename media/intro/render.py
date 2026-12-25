#!/usr/bin/env python3
"""Deterministic renderer for the two cuts of the handoff intro video.

Dev-only script: requires Python Playwright, Chrome (overridable via --chrome
or CHROME_PATH), ffmpeg/ffprobe, and gsap.min.js (npm pack gsap@3.15.1), passed
with --gsap or GSAP_JS.

What it does:
1. Reads the embedded Archivo @font-face line from site/index.html (never prints it).
2. Captures the frames of one cut (--cut full: 112 s, --cut short: 46 s, 30 fps) into a temporary directory (never into the repo).
3. Checks DOM layout: no overflow, every visible text element >= 28 px (the recorded terminal is exempt).
4. Encodes:
   - full: site/intro.mp4 (H.264 + AAC sound, faststart, <= 8 MB) and site/intro-poster.png (<= 150 KB)
   - short: site/quick-start.mp4 and assets/intro.gif for the README (640 px wide, loops, silent, <= 5 MB)
   - ~/.claude/detached/handoff-docs-preview/intro-sheet-<cut>.png (every 2 s, 6 cols, <= 1200 px wide)
5. Reports ffprobe duration/dimensions/codec and output file sizes.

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
SITE_HTML = REPO_ROOT / "site" / "index.html"

WIDTH = 1280
HEIGHT = 720
FPS = 30
# Seconds, sound file, moments (ms) to check for layout
CUTS: dict[str, tuple[int, str, list[int]]] = {
    "full": (112, "audio.m4a", [3500, 6800, 7300, 11900, 20500, 28500, 32900, 38800, 42000, 46000, 55000, 62000, 65000, 69500, 71500, 75000, 78000, 81500, 86000, 89000, 91000, 93500, 99000, 105500, 111500]),
    "short": (46, "audio-short.m4a", [3000, 5000, 9000, 12500, 16000, 20000, 24000, 27500, 31000, 35000, 40000, 45500]),
}
WORKERS = 3
POSTER_MS = 38800  # Logo and promise, fully drawn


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
              const walker = document.createTreeWalker(document.getElementById('stage'), NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                const text = node.nodeValue.trim();
                const el = node.parentElement;
                if (!text || el.closest('#cam') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
                const size = parseFloat(getComputedStyle(el).fontSize);
                if (size < 27.9) errs.push(`font ${size}px < 28px on "${text}"`);
                const range = document.createRange();
                range.selectNodeContents(node);
                const r = range.getBoundingClientRect();
                const box = (el.closest('.win, .src, .pl, #cmds') || document.getElementById('stage')).getBoundingClientRect();
                if (r.left < box.left || r.right > box.right + 1 || r.right > 1280) errs.push(`clipped sideways: "${text}"`);
              }
              return errs;
            }"""
        )
        for item in found:
            issues.append(f"[{ms}ms] {item}")
    return issues


def capture_frames(stage_html: Path, frames_dir: Path, launch_kwargs: dict[str, Any], worker: int, total: int) -> None:
    """Capture every WORKERS-th frame in its own browser; seek() makes frames independent."""
    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kwargs)
        page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1)
        page.goto(stage_html.as_uri(), wait_until="load")
        page.evaluate("() => document.fonts.ready")
        for frame in range(worker, total, WORKERS):
            page.evaluate(f"window.seek({frame * 1000.0 / FPS:.3f})")
            page.screenshot(path=str(frames_dir / f"frame_{frame:04d}.png"))
        browser.close()


def run_cmd(cmd: list[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed ({proc.returncode}): {' '.join(cmd)}\n{proc.stderr}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Render one cut of the handoff intro video.")
    parser.add_argument("--cut", choices=CUTS, default="full")
    parser.add_argument(
        "--chrome",
        default=os.environ.get("CHROME_PATH", ""),
        help="Optional path to Chrome/Chromium executable (or set CHROME_PATH).",
    )
    parser.add_argument(
        "--gsap",
        default=os.environ.get("GSAP_JS", "gsap.min.js"),
        help="Path to gsap.min.js (or set GSAP_JS).",
    )
    parser.add_argument(
        "--sheet-only",
        action="store_true",
        help="Skip full 30 fps render; capture only contact sheet + poster + layout check.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    seconds, audio, samples = CUTS[args.cut]
    total = FPS * seconds
    short = args.cut == "short"

    font_css = extract_archivo_font_css(SITE_HTML)

    mp4_out = REPO_ROOT / "site" / ("quick-start.mp4" if short else "intro.mp4")
    poster_out = REPO_ROOT / "site" / "intro-poster.png"
    gif_out = REPO_ROOT / "assets" / "intro.gif"
    sheet_out = Path.home() / ".claude" / "detached" / "handoff-docs-preview" / f"intro-sheet-{args.cut}.png"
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
        gsap_js = Path(args.gsap).read_text(encoding="utf-8")
        injected_html = re.sub(
            r'<script id="gsap">.*?</script>',
            lambda _: f"<script>{gsap_js}</script>",
            injected_html,
            count=1,
            flags=re.DOTALL,
        )
        # The temporary page loads terminal.js and the logos from the repository.
        injected_html = injected_html.replace("<head>", f'<head><base href="{SCRIPT_DIR.as_uri()}/">', 1)
        injected_html = injected_html.replace("<html ", f'<html data-cut="{args.cut}" ', 1)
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
            for idx, sec in enumerate(range(0, seconds, 2)):
                page.evaluate(f"window.seek({sec * 1000})")
                page.screenshot(path=str(sheet_dir / f"s_{idx:02d}.png"))

            if not args.sheet_only:
                print(f"Capturing {total} frames at {FPS} fps to temp folder...")
                with ThreadPoolExecutor(WORKERS) as pool:
                    jobs = [
                        pool.submit(capture_frames, stage_html, frames_dir, launch_kwargs, worker, total)
                        for worker in range(WORKERS)
                    ]
                    for job in jobs:
                        job.result()

            browser.close()

        if not short:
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

        # Build contact sheet: 6 columns, <= 1200 px wide (6 * 200 = 1200)
        run_cmd([
            "ffmpeg", "-y",
            "-framerate", "1",
            "-i", str(sheet_dir / "s_%02d.png"),
            "-vf", f"scale=200:-1,tile=6x{-(-seconds // 12)}",
            "-frames:v", "1",
            str(sheet_out),
        ])

        if not args.sheet_only:
            # Encode MP4: H.264, yuv420p, faststart, sound, <= 8 MB
            run_cmd([
                "ffmpeg", "-y",
                "-framerate", str(FPS),
                "-i", str(frames_dir / "frame_%04d.png"),
                "-i", str(SCRIPT_DIR / audio),
                "-c:v", "libx264",
                "-preset", "slow",
                "-crf", "24",
                "-pix_fmt", "yuv420p",
                "-movflags", "+faststart",
                "-c:a", "copy",
                "-shortest",
                str(mp4_out),
            ])

            if short:
                # Encode GIF: 640 px wide, loops, <= 5 MB, readable flat text
                palette = tmp_dir / "palette.png"
                run_cmd([
                    "ffmpeg", "-y",
                    "-i", str(mp4_out),
                    "-vf", "fps=5,scale=640:-1:flags=lanczos,palettegen=max_colors=64:stats_mode=diff",
                    str(palette),
                ])
                run_cmd([
                    "ffmpeg", "-y",
                    "-i", str(mp4_out),
                    "-i", str(palette),
                    "-filter_complex", "fps=5,scale=640:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle",
                    "-loop", "0",
                    str(gif_out),
                ])

    # Report sizes and ffprobe details
    print(f"sheet:  {sheet_out} ({sheet_out.stat().st_size} bytes)")
    if not short:
        print(f"poster: {poster_out} ({poster_out.stat().st_size} bytes)")
    if not args.sheet_only:
        print(f"mp4:    {mp4_out} ({mp4_out.stat().st_size} bytes)")
        if short:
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
