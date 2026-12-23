# Agent guide

- Read `docs/PLAN.md` first. It wins over any other note.
- Node 18 or newer, standard library only, CommonJS, zero dependencies.
- Write the failing test first. Run `node --test`. Never weaken a test to make it pass.
- Tests use temporary directories and never touch the real `~/.claude`.
- Hooks fail open: an internal error exits 0 with no output.
- No personal paths, names, emails or session ids in any file.
- Check vendor docs before relying on a hook event, manifest field or install path. Cite the URL.

## Who does the work

Owner decision, 2026-12-23 (evening, replaces the same-day "Claude does the work" decision): the overnight agy chain in
`.harness/chain/` builds `docs/plans/v0.2.0.md`, one task at a time. Claude reviews the result and handles the release.
Do not start the old harness (`.harness/run.sh`); its queue is kept as history.
Subagents: at most one running at a time in this repo (owner, 2026-12-23).
