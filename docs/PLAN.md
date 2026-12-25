# Delivery plan - handoff v0.1.0

Source of truth for remaining work. Task detail and acceptance live in `.harness/queue.json`.
Where this file and the earlier draft plan or PRD disagree, this file wins.

## Verdict

The design is sound and the draft code is the base (29/29 draft tests pass).
It is not releasable yet: the draft tests miss the defects below, found by probing the code and the hook docs.

| # | Defect | Effect | Task |
| --- | --- | --- | --- |
| 1 | `PostCompact` JSON output is discarded by Claude Code | Resume pointer never appears after compaction | H1 |
| 2 | Project root follows `cwd`, which changes on `cd` | Handoff folder is "not found" and its writes are blocked from a subfolder | H1 |
| 3 | `HANDOFF_LAYOUT=default` still picks `obsidian-memory` when present | Wrong files written | H1 |
| 4 | `echo x>src/app.js` and `git diff --output=src/app.js` pass the gate | Source files can be overwritten while blocked | H2 |
| 5 | `git commit --amend`, `git branch -f` pass the gate | History can change while blocked | H2 |
| 6 | Quoted Windows paths lose their backslashes | Valid handoff writes are denied | H2 |
| 7 | Old token count is used right after compaction; warnings never re-arm | False block, then silence | H3 |
| 8 | Installer replaces or removes a whole hook group | Deletes the user's own hooks that share the group | H4 |
| 9 | Manual snippet uses a quoted `~` | Node cannot find the script | H5 |
| 10 | No `marketplace.json` | Plugin cannot be installed from the repo | H5 |
| 11 | CI relies on shell glob expansion | Fails on Windows with Node 18 | H6 |

## Decisions

- Root = `CLAUDE_PROJECT_DIR`, then payload `cwd`, then `process.cwd()`.
- Resume uses `SessionStart` only. It also fires after compaction (`source: "compact"`), so `PostCompact` is dropped.
- Config module is `hooks/handoff-config.js`, not `hooks/lib/config.js`, to avoid name clashes in a user's hooks folder.
- The gate is a cost guard, not a security sandbox. README must say so. It fails open on internal errors.
- Plugin skill name is `/handoff:handoff`; copied skill is `/handoff`. Messages must name the right one.
- Tests run with `node --test` (no glob). Zero dependencies.
- v0.1.0 includes full configuration, doctor, skill quality and portability (H8-H13), by owner decision on 2026-12-19.
- v0.2.0 is built by the agy chain in `.harness/chain/`; the old harness is not used. See `AGENTS.md`.

## Configuration and portability

- Every behaviour is a config key with a safe default. Zero config must keep working.
- Order: env, plugin options, project file, user file, defaults.
- A cloned project's file must not be able to loosen the gate. Those keys count only from the user's own sources.
- One skill in the open Agent Skills format serves every agent. Vendor paths need a cited official doc.
- The token guard is promised for Claude Code only.

## Order

H1 -> H2 -> H3, then H4 and H5 (both need H1), then H6 and H8 (need H3-H5).
H8 -> H9 and H10 -> H11, then H12 (contributor files) and H13 (final README). H7 is last.

## H7 - dogfood and release (after H13, not in the harness queue)

Step 2 spends a little Claude quota because the plugin runs inside Claude Code. Ask the owner first.

1. Merge `harness/v0.1.0` to `main`. Run `node --test`, `node scripts/hygiene.js` and `claude plugin validate .`.
2. Dogfood in a temporary project with `claude -p --model haiku --plugin-dir <repo>` and low limits
   (`HANDOFF_WARN_TOKENS=1000`, `HANDOFF_WRAP_TOKENS=2000`, `HANDOFF_BLOCK_TOKENS=3000`). Prove: warning shown,
   non-handoff tool denied, `.handoff/CURRENT.md` writable, next session prints the pointer.
   Never run `install.js` against the real `~/.claude`; use `--target <temp dir>`.
3. Publish only after the owner's recorded approval. Publish a one-commit snapshot so that local history and the
   private commit email stay local: `git commit-tree HEAD^{tree}` with author and committer set to the owner's GitHub
   noreply address, then push that commit to `main` of the new public repo.
4. CI green on all 6 jobs, then tag `v0.1.0` and create the release.
5. Install from GitHub in a clean config dir: `claude plugin marketplace add <owner>/handoff`,
   `claude plugin install handoff@<marketplace name>`.

## Stop rules

- A task that keeps failing review is parked. Finish the others, then report once.
- Never weaken or delete a test to pass a gate.
- Ask the owner only about publishing, or a change to a decision above.

## v0.1.1 - distribution

Owner decision on 2026-12-22: npm and the Claude plugin directory first. Then Codex, Cursor, Antigravity, OpenCode,
Copilot and the rest, using `docs/DISTRIBUTION.md`.

- Order: H14 (installed skill is complete) -> H15 (npm package).
- H14 fixes a v0.1.0 defect: the installer copied `SKILL.md` without its `references/` and `scripts/`.
- Integration branch: `harness/v0.1.1`.
- The owner approves the listing icon before the first directory submission, because it cannot be changed later.
- Icon approved by the owner on 2026-12-22.
- `npm publish` and the directory submission happen only after the owner's approval. `npm login` is an owner step.

## v0.2.0 - auto-save, stale notes, cost stats

Released on 2026-12-24. Tasks and design: `docs/plans/v0.2.0.md`.

## v0.3.0 - learnings

Released on 2026-12-24. Tasks and design: `docs/plans/v0.3.0.md`. Owner decision on 2026-12-24: every learned fix needs the
user's approval, through the slash command `/handoff:learnings`.

## v0.4.0 - git loose ends

`/handoff` checks local git for uncommitted files, unpushed commits, stashes and dirty worktrees before it writes the note.

## v0.5.0 - learnings report and other agents

Current work, built by the agy chain (owner, 2026-12-25). Tasks and design: `docs/plans/v0.5.0.md`.
