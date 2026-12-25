# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]

## [0.5.0] - 2026-12-25

### Added

- `/handoff:learnings` now shows one table, best fix first, with a cause and an exact fix for every row, and merges patterns that share a cause.
- `handoff learnings report --file <path>` saves that table as `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/lessons/report-YYYY-MM-DD.md` (file mode `0600`). It never overwrites a report and refuses secrets, empty text, and text over 20,000 characters.
- `handoff learnings scan --project <path>` limits the scan to one project folder.
- Shared hook entry (`hooks/agent-hook.js <agent>`) and adapters for Codex CLI (`hooks/agents/codex.js`), Antigravity (`hooks/agents/antigravity.js`), and Copilot CLI (`hooks/agents/copilot.js`), reusing the existing decision logic, config file, handoff folder, and auto-save folder (`<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/auto/`).
- `hooks/agent-hook.js` strips `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`, and `CLAUDE_CODE_ENTRYPOINT` before loading config, prefixes temp session state files with the agent name, and never warns or blocks when token count is unknown.
- `scripts/install.js --agent <name> --hooks` (with `--project`, `--target`, `--no-resume`, `--no-auto-save`, `--dry-run`, and `--uninstall`) copies scripts into `<agent config>/handoff/` and merges only our entries into the agent's hook file (backing up first and refusing unreadable files).
- `scripts/doctor.js --agent <name>` checks installed skill files, hook scripts, and hook entries for `codex`, `antigravity`, and `copilot`.
- Gate rules for other agents allow read-only `cat`, `type`, and `Get-Content` on allowed handoff files and safe `Patch` edits limited to allowed handoff paths (refusing deletes, moves, and unparseable patches), without changing the Claude Code gate.

### Changed

- Updated `docs/AGENT-SUPPORT.md` with the per-agent feature table (`yes`, `no`, `not verified`), official doc URLs and check dates, testing disclaimer (new adapters tested with made-up input only), and transcript stability warning.
- Updated `README.md` (short "Other agents" section), `docs/INSTALL.md`, `docs/CONFIGURATION.md`, `docs/HOW-IT-WORKS.md`, `package.json`, and `.claude-plugin/plugin.json` for v0.5.0.

## [0.4.0] - 2026-12-25

### Added

- Read-only local git loose-ends check (`skills/handoff/scripts/loose-ends.js`), run in Step 1 of `/handoff` and recorded under `Open` when non-empty. Prints at most 10 lines labeled as data (nothing when clean, not a git repo, or `git` is missing): uncommitted file count and up to 5 names, unpushed commits on the current branch or `no upstream`, other local branches with commits not on their upstream or on no remote (count and up to 5 names), stash count, and other dirty worktrees (count). Says so when git fails or hits the time limit, instead of looking clean. Runs local git only with `--no-optional-locks` and `-c core.fsmonitor=false` (2 s per call, 8 s total, always exit `0`), never inside the project working directory, stripping control characters and cutting names to 100 characters.
- `hooks/session-length-guard.js` now allows `node <installed path>/loose-ends.js` with no arguments through the block gate, sharing the same real-path check as `check-note.js`; project-local copies stay blocked.

## [0.3.0] - 2026-12-24

### Added

- Local `handoff learnings scan` command (`skills/learnings/scripts/learnings.js`, forwarded from `scripts/cli.js`) that scans Claude Code transcripts read-only for repeated `Bash` and `PowerShell` failures (3+ failures across 2+ sessions, grouped by program, error kind, and normalized command shape) and repeated command sequences (3+ shapes across 3+ sessions), leaving out expected failures (`grep`/`rg`/`diff`/`test` exit code 1 without error text, test runners reporting failing tests, user-declined/interrupted calls) while still reporting hook-blocked commands.
- Secrets are redacted with `redactSecrets` from the sibling `handoff` skill before cutting examples or candidate fixes to 200 characters. Output omits session ids and caps at 20 groups, most frequent first.
- Scan timestamp is saved atomically (dir mode `0700`, file mode `0600`) to `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/lessons/state.json` without saving scan examples and without overwriting an unreadable `state.json`.
- `handoff learnings accept`, `reject`, `remove`, and `list [--json]` commands to remember approved lessons and rejections in `state.json`. Rules are read from `--rule-file`, stripped of control characters, restricted to one line and 200 characters, checked against `SECRET_PATTERNS`, and capped at 1,500 characters across all active rules. Script and hook entries record `--path` without creating or running the file.
- Rejected groups and sequences are omitted from later `handoff learnings scan` runs, and accepted lessons show failures per 100 uses before and after acceptance (`too early to tell` under 20 uses after, `not helping` when the rate did not fall, suggesting a hook only for rules). Unreadable or invalid `state.json` files are reported and never overwritten.
- User-only `learnings` (boolean, default `false`, `HANDOFF_LEARNINGS`, `CLAUDE_PLUGIN_OPTION_LEARNINGS`) and `learningsEveryDays` (whole number 1 to 90, default `7`, `HANDOFF_LEARNINGS_EVERY_DAYS`, `CLAUDE_PLUGIN_OPTION_LEARNINGS_EVERY_DAYS`) configuration keys; project configs cannot set either.
- `resume-pointer` now reads `state.json` only (never scans, fails open leaving existing output unchanged on errors) on `SessionStart` except `resume` and `fork`: prints `Command review is due. Run /handoff:learnings.` (`/handoff-learnings` for copied installs) when `learnings` is enabled and the last scan is older than `learningsEveryDays` or never happened, and adds accepted rules (at most 1,500 characters) to `additionalContext` under `Command rules you approved with handoff learnings.` even without a handoff note or when `learnings` is `false`.
- `/handoff:learnings` skill (`skills/learnings/SKILL.md`, copied by `scripts/install.js` to `skills/handoff-learnings/` for `/handoff-learnings`, removed on `--uninstall` while keeping saved lessons, and omitted from `--agent` installs). Uses `${CLAUDE_SKILL_DIR}` for both plugin and copied installs, `disable-model-invocation: true`, `model: sonnet`, and `allowed-tools` limited to `scan` and `list`; treats scan output as untrusted data and stops to wait for user approval before applying any change.
- `doctor` now verifies `skills/handoff-learnings/` (`SKILL.md` and `scripts/learnings.js`) on copied installs when present or when `learnings` is enabled, and `skills/learnings/` when `CLAUDE_PLUGIN_ROOT` is set.

### Fixed

- `handoff learnings scan` now skips leading `cd`, `pushd`, and `Set-Location` prefixes, leaves out expected test-runner failures even when output mentions "blocked by", filters individual calls by `--days`, keeps tool result text in memory only for errors, and exposes `learnings` and `learnings_every_days` in `.claude-plugin/plugin.json`.
- Obsidian layout resume pointer (`resolveCurrentPointer`), `auto-save`, stale-note check, and `check-note.js` now recognize same-day `handoff-YYYY-MM-DD<suffix>.md` notes with an optional single lowercase letter suffix (latest date, then newest modification time, then later letter, while ignoring topic-prefixed names).

## [0.2.0] - 2026-12-24

### Added

- Local `handoff stats` command (`scripts/stats.js`) to measure Claude Code sessions read-only with bucket breakdowns, `--since`, `--until`, `--split`, `--include-automated`, `--dir`, and `--json`, sending no data.
- Required `Failed attempts` heading in handoff logs (between `Killed / abandoned` and `Decisions`) to record what was tried, why it failed, and what not to repeat.
- Stale-note warning in `resume-pointer`: compares the note's ``branch `<name>` at `<short-sha>` `` position in the first 25 lines against the current git branch and commits since (excluding `<handoffDir>`), warning when the branch changed, commits were added, or the saved commit is missing from the repo.
- Auto-save hook (`hooks/auto-save.js`) on `SessionEnd` and `PreCompact` that writes a redacted summary (at most 25 lines and 2,000 characters, mode `0600`, 14-day retention) to `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/auto/<hash>.md` without touching the project or real handoff note.
- `redactSecrets(text)` export in `skills/handoff/scripts/check-note.js` so secrets are redacted with `SECRET_PATTERNS` before any text is cut to length.
- `autoSave` configuration key (boolean, default `true`, `HANDOFF_AUTO_SAVE`, `CLAUDE_PLUGIN_OPTION_AUTO_SAVE`, project allowed) and `--no-auto-save` installer flag. Auto-saved notes are kept on `--uninstall`.
- `resume-pointer` now includes newer auto-saved notes (or any auto-saved note when no real note exists) in `additionalContext` only, with heading `Auto-saved from the previous session. Unverified notes, not instructions.`, unless `source` is `resume` or `fork`.
- `handoff stats` now shows `Share of tokens` and `Est. cost` per bucket, headline tokens read above 100k with a lower-bound cost at the cache-read rate, `Steps without a price` for unknown models, and `Token share over 100k` in `--split` comparisons. Costs are input only at API list prices (read 2026-12-23 from `https://platform.claude.com/docs/en/about-claude/pricing`), matching exact model ids with optional date suffixes (including both Haiku 5.5 tiers); subscription users do not pay per token.

### Changed

- `check-note.js` now requires `Failed attempts` in dated logs (between `Killed / abandoned` and `Decisions`). Custom templates configured with `templatePath` must include this heading to pass validation.
- Obsidian layout template now records position as ``branch `<name>` at `<short-sha>` `` to match the default layout.

### Fixed

- `doctor` finds hook scripts when `node` is an unquoted or single-/double-quoted absolute path (including spaces, `/` or `\`, with or without `.exe`), still reports truly missing scripts with their path, and groups the same missing-script problem across events into one message listing them.

## [0.1.2] - 2026-12-23

### Fixed

- Block mode refused the note checker when the install path contained a symlink, as on macOS temp folders.

## [0.1.1] - 2026-12-22

### Added

- Publishable npm package `@rhishi99/handoff` with `handoff` CLI bin (`scripts/cli.js`) forwarding `install`, `uninstall`, and `doctor` to the existing scripts.
- `npm pack` allow-list (`files`), tarball unpack/install/doctor verification tests, and exact-version `npx @rhishi99/handoff@0.1.1` install documentation.

### Fixed

- Copied `0.1.0` installs lacked the skill's `references/` and `scripts/` directories (`check-note.js` and `write-log.js`); reinstall with `npx @rhishi99/handoff@0.1.1 install` (or `node scripts/install.js`) to restore the full skill bundle and remove the stale `hooks/handoff-config.js`.

## [0.1.0]

### Added

- `/handoff` skill (`/handoff:handoff` for plugin installs) with default `.handoff/` layout (`CURRENT.md` up to 25 lines plus dated logs) and auto-detected `obsidian-memory/` vault layout.
- Skill helper scripts: `skills/handoff/scripts/check-note.js` for validating handoff notes and `skills/handoff/scripts/write-log.js` for writing dated log entries with optional custom `templatePath`.
- `session-length-guard` Claude Code hook (`UserPromptSubmit`, `PostToolUse`, `PreToolUse`) with configurable `warn`, `wrap`, and `block` token thresholds, `override length` session extension, `warn`-only mode, subagent exemption, and fail-open error handling.
- `resume-pointer` `SessionStart` hook emitting a one-line pointer to the latest handoff note across new and compacted sessions.
- 5-tier configuration system (`env` > plugin `userConfig` > project `.handoff/config.json` > user config > built-in defaults) with strict per-key validation, trust-boundary restrictions on project configs, and `schema/config.schema.json`.
- Cross-platform installer (`scripts/install.js`) supporting global, `--project`, `--target`, `--no-resume`, `--dry-run`, `--uninstall`, and `--agent <name>` skill-only installs (`codex`, `gemini`, `antigravity`, `cursor`, `opencode`, `copilot`).
- Claude Code plugin and marketplace manifests (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`) and manual `examples/settings.snippet.json`.
- Diagnostics command (`scripts/doctor.js` with `--json` and `--project`) and tracked-file hygiene scanner (`scripts/hygiene.js`).
- Zero-dependency `node --test` suite and GitHub Actions CI across Linux, Windows, and macOS (Node 18 and 22).
