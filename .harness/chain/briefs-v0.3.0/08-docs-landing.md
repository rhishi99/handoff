Commit: docs: show auto-save, stale-note warning, learnings, stats and doctor in all docs

# Task: bring all docs and the landing page up to v0.3.0, and give the README the cobalt look

Owner request: "check about doc updates all of them with latest features. highlight features. check if readme
can be as interactive and as cobalt theme color as our landing page."

The owner approves a rendered preview before anything is committed. Do not commit.

Take feature facts from the code and CHANGELOG.md, not from memory. Exact hook strings are in
`hooks/resume-pointer.js` (auto-save heading, stale-note warning, learnings review reminder).

## 1. site/index.html
Keep the existing design and reuse its classes (`.head.split`, `table.stack`, `.cmd`, `.gate`). No redesign.
Line 25 is a huge embedded font: never print or read it. CSS is about lines 27-275, the body starts about 279.
- Add sections for auto-save plus stale-note warning, and for Learnings, between `#note` and `#past`.
- Add `handoff stats` and `handoff doctor` (show the `node scripts/stats.js` and `node scripts/doctor.js` forms,
  because the npx form for 0.3.0 fails until the owner publishes to npm).
- Add a Learnings link in the nav.
- The text "the full list has 17" is wrong; count the real list (expected 20).
- Add `autoSave` and `learnings` to the config table; check it against `docs/CONFIGURATION.md`.
- Update both meta descriptions.
- Must work at 390 px and 1280 px wide with no horizontal scroll.

## 2. Other docs
- `README.md`: a short feature highlight table near the top. `tests/packaging.test.js` pins required strings
  and links: keep them.
- `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`: descriptions mention
  auto-save and Learnings.
- `SECURITY.md`: project config also cannot set `learnings` or `learningsEveryDays` (verify in
  `handoff-config.js` first).
- Check `docs/INSTALL.md`, `docs/DISTRIBUTION.md`, `docs/AGENT-SUPPORT.md`, `docs/CONFIGURATION.md` for
  anything missing or wrong about v0.3.0.

## 3. Cobalt README
GitHub strips CSS and JavaScript from a README. Use only what it renders:
- A cobalt SVG banner in `assets/`, composed like `site/social-preview.png` (look at that image first).
  Keep the README tagline text in the README. Outline the banner text to paths with `fontTools` from the
  Archivo font embedded in the site. If `brotli` is needed:
  `pip install --target <preview dir>/pydeps brotli`. Subtle CSS animation inside the SVG is allowed and must
  respect `prefers-reduced-motion`.
- Cobalt badges, anchor links, `<details>` for long parts, a mermaid `%%{init}%%` theme for the existing diagram.
Colours: brand #2343c9, accent #ffd23a, paper #f4f5f8, ink #0e1433, night #11131c. It must read well on
GitHub light and dark themes.

## 4. Preview
Write screenshots and any helper scripts to `C:/Users/HP/.claude/detached/handoff-docs-preview/`, never into
the repo. Use playwright with `C:/Program Files/Google/Chrome/Application/chrome.exe`.
- `site-desktop.png` (1280 wide, full page), `site-mobile.png` (390 wide, full page).
- `readme-light.png`, `readme-dark.png`: the README rendered as close to GitHub as you can.
Look at your own screenshots and fix what is broken. Say in your report what the preview cannot show faithfully.
