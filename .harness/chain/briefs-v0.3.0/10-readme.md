Model: gemini-helium-high
Commit: docs: README leads with the problem, the fix and a two-command start

# Task: restructure README.md

The README is accurate but reads like a manual: a dense feature table comes before the problem, and Quick Start is
half way down. A new visitor must understand the problem, the fix and how to install within one screen and a half.
Keep the cobalt banner, colours, badge style and mermaid theme. Target: at most 170 lines, sentences under 25 words.

Order:
1. Banner. Then the bold line "Forgot to hand off? It is already saved." and one plain sentence: what it is, for whom.
   Replace the current feature-list tagline. Badges. A nav line with at most 6 links.
2. `assets/terminal-demo.svg` (the next step replaces it with a video; keep it on its own centred block).
3. `## The problem`: 3 short bullets. Long sessions re-read the whole history on every step (2.25x input tokens per
   step at 150-200k compared with 50-100k). Closing the session loses what was decided and what failed. People
   forget to write notes.
4. `## What handoff does`: a two-column table "Without handoff / With handoff", 4 rows at most, facts only.
5. `## Quick start`: the plugin commands first, because they work without npm. Then npm and clone in `<details>`.
   Keep "choose one install method". Then: what the user sees next, in 3 numbered steps of real use.
6. `## How it works`: the diagram and at most 5 bullets.
7. `## Features`: 6 rows, one short sentence each, link to the detail.
8. `## Numbers`: the headline, the small table and the "What this does not show" note, all kept. Method in `<details>`.
9. Auto-save, Learnings, Configuration, Agent support, Troubleshooting: 2 to 4 lines each plus a docs link.
10. Contributing, Security, License: one or two lines each.

Move long detail to `docs/HOW-IT-WORKS.md` (hooks, gate, auto-save storage and skips, stale check) and
`docs/LEARNINGS.md`. Lose no fact: everything removed from README must exist in docs. Link both from README.
`tests/packaging.test.js` pins strings and links: keep them all; use `<details>` where needed. Do not edit that file's
assertions. Do not add savings claims, testimonials, star counts, emoji, or any donation link.

Preview: `C:/Users/HP/.claude/detached/handoff-docs-preview/render_preview.py` made the old one. Write new
`readme-light.png` and `readme-dark.png` in that folder, look at them, and fix what is broken.
