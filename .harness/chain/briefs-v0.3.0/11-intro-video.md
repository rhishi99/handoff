Model: gemini-helium-high
Commit: docs: add a short intro video to the README and landing page

# Task: a 35 second silent intro video with on-screen captions

Look at these first: `site/social-preview.png`, `assets/banner.svg`, and a screenshot of the top of `site/index.html`.
The video must look like the same product: flat cobalt, condensed Archivo headings, the token bar, the yellow
CURRENT.md tab. Colours: #2343c9, #ffd23a, #f4f5f8, #0e1433, #11131c. No gradients, glow, stock icons or emoji.

## Start from the existing work
An earlier unrendered version (v0.1.0 facts, 42 s, 1920x1080) is in `/c/worktrees/handoff-studio-integration/video/`:
`script.md`, `scenes.json`, `storyboard.html`, `render.py`. Read it, copy what is useful into `media/intro/`, and change it to
the scenes and sizes below. Never edit that folder. Add what is new since then: auto-save. Where it differs from this task, this task wins.

## How to build it
`media/intro/intro.html`: 1280x720, one page, with a global `seek(ms)` that draws any moment exactly (Web Animations
API with paused animations and `currentTime`). No timers and no random values. Reuse the Archivo font embedded in
`site/index.html` by reading it at render time; never print it. `media/intro/render.py` (dev only: playwright, Chrome
at an overridable path, ffmpeg) captures frames at 30 fps. Write frames to a temporary folder, never into the repo.
`media/` must not enter the npm package. No personal paths in either file.

## Scenes
1. 0-6 s, problem: "Every step re-reads the whole session." The bar grows from 75k to 168k tokens; then "2.25x".
2. 6-10 s: "Start over, and the next session does not know what you decided."
3. 10-14 s, fix: the handoff name, then "Stop at 150k. Start again from a note." with the 100k / 130k / 150k marks.
4. 14-27 s, real use in a terminal: the 100k warning, the 150k block, `/handoff`, a short CURRENT.md, then a new
   session showing the "Handoff found" line. Take every hook string by running the real hooks on a temporary fake
   transcript and project. Do not invent output. Show a neutral project, such as `~/shop-api`.
5. 27-31 s: "Forgot to hand off? It is already saved."
6. 31-35 s: the two plugin install commands and `github.com/rhishi99/handoff`.
Text stays on screen long enough to read (about 3 words per second) and is at least 28 px at 1280 wide.

## Outputs
- `site/intro.mp4`: H.264, yuv420p, faststart, no audio, at most 3 MB. `site/intro-poster.png`: a clear frame, max 150 KB.
- `assets/intro.gif`: 800 px wide, at most 5 MB, readable text, loops.
- README: replace the terminal-demo block with the GIF, linked to `https://rhishi99.github.io/handoff/intro.mp4`, with full alt text
  and a one-line caption. GitHub does not play a repository MP4 in a README, so do not use a video tag there.
- `site/index.html`: a `<video controls muted playsinline preload="none" poster>` section after the hero, reusing existing
  classes, with a text summary. No autoplay. No horizontal scroll at 390 px. Line 25 is a huge font: do not print it.
- Keep `assets/terminal-demo.svg` if anything still uses it.

Then make a contact sheet, one frame every 2 s with 6 columns, at
`~/.claude/detached/handoff-docs-preview/intro-sheet.png`, at most 1200 px wide. Look at it and fix cut-off
or overlapping text, empty frames and wrong strings. Report the size and duration that `ffprobe` gives.
