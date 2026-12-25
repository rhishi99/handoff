Model: gemini-helium-high
Commit: docs: v0.5.0 covers other agents and the learnings report

# Task: docs and version 0.5.0

- `docs/AGENT-SUPPORT.md`: the feature table from the plan, with URLs and dates. Correct every line that still says the hooks work in
  Claude Code only. State that the new adapters were tested with made-up input, not in a real run, and that no agent's
  transcript format is promised to stay the same.
- README: a short section "Other agents" with the install command and a link to that table. Correct old claims. Keep it short.
- `docs/INSTALL.md`, `docs/CONFIGURATION.md`, `docs/HOW-IT-WORKS.md`: only what changed. Say that all agents share one config
  file and one auto-save folder, and where they are.
- CHANGELOG: `0.5.0` with the learnings items already under `[Unreleased]` plus this work. Version 0.5.0 in every file that holds it.
- Package and plugin descriptions: change only if they are now wrong.
- Do not edit `site/` or `media/`: another branch changes them. If a test compares the site with the version, change only that number.
- Check every command in the docs by running it in a temporary directory.
