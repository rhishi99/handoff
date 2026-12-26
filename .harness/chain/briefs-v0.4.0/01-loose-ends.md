Model: gemini-helium-high
Commit: feat: handoff checks git for loose ends before writing the note

# Task: `skills/handoff/scripts/loose-ends.js`

Work is lost when a session ends with uncommitted files, unpushed commits or a forgotten stash. Add a read-only check
that the handoff skill runs in Step 1 and records under `Open`.

- Print at most 10 lines, and nothing when all is clean: uncommitted file count with up to 5 names; commits on the current branch
  not on its upstream, or "no upstream"; other local branches with unpushed commits (count, up to 5 names); stash count;
  other worktrees with uncommitted changes (count).
- Local git only: no fetch, no network, no writes. Always exit 0. Not a git repository, or git missing: print nothing.
- Start git with an argument array, never a shell, and never with the project as working directory (see `runGit` in
  `hooks/resume-pointer.js`). A repository's own config can run programs: pass `--no-optional-locks` and
  `-c core.fsmonitor=false`. 2 s limit per call, 8 s in total, then print what is known.
- Names are untrusted: strip control characters, cut to 100 characters, and label the output as data.
- The guard blocks shell commands past the limit, which is exactly when handoff runs. In
  `hooks/session-length-guard.js` allow `node <installed path>/loose-ends.js` with no arguments, using the same real-path
  check as `check-note.js`, shared rather than copied. A same-named script inside the project must stay blocked.
- Update SKILL.md (Step 1; keep it under its tested length), `scripts/install.js` and `scripts/doctor.js` if they list files,
  README (one row), `docs/HOW-IT-WORKS.md`, and CHANGELOG under `[Unreleased]`. Do not change the version.
Tests use temporary repositories: clean, dirty, unpushed, no upstream, stash, dirty worktree, not a repository, hostile file name,
a `core.fsmonitor` program that must not run, and the gate allowing and refusing the right paths.
