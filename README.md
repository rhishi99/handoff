<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/lockup-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/lockup-light.svg">
    <img alt="handoff" src="assets/lockup-light.svg" width="320">
  </picture>
</p>

<p align="center">
  <strong>Forgot to hand off? It is already saved.</strong><br>
  Session handoff skill, auto-save net, and token-aware session guard for Claude Code.
</p>

<p align="center">
  <a href="https://github.com/rhishi99/handoff/actions/workflows/test.yml"><img src="https://github.com/rhishi99/handoff/actions/workflows/test.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/rhishi99/handoff/releases/latest"><img src="https://img.shields.io/github/v/release/rhishi99/handoff?color=2343c9" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2343c9" alt="MIT License"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-%3E%3D18-2343c9" alt="Node.js >= 18"></a>
</p>

<p align="center">
  <a href="https://rhishi99.github.io/handoff/">Website</a> &#183;
  <a href="#numbers">Numbers</a> &#183;
  <a href="#quick-start">Quick Start</a> &#183;
  <a href="#how-it-works">How It Works</a> &#183;
  <a href="#learnings">Learnings</a> &#183;
  <a href="#configuration">Configuration</a> &#183;
  <a href="#agent-support">Agent Support</a> &#183;
  <a href="#troubleshooting">Troubleshooting</a> &#183;
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <img src="assets/terminal-demo.svg" alt="Terminal demo showing 100k warning, 150k block, /handoff writing .handoff/CURRENT.md, and next-session resume pointer" width="860">
</p>

## Why

**Forgot to hand off? It is already saved.** A long Claude Code session re-reads its full conversation history on every turn, which raises cost and dulls focus. `handoff` pairs a `/handoff` skill (`/handoff:handoff` when installed as a plugin) with a zero-dependency `session-length-guard` hook, a `resume-pointer` hook that warns when a note is stale, and an `auto-save` hook that catches sessions where `/handoff` was forgotten.

- **Local and dependency-free:** Node.js >= 18, standard library only, zero npm dependencies, zero model calls. Nothing is sent over the network: all hook reads and state stay on your local disk.
- **Cost guard, not a security sandbox:** hooks fail open (exit `0` with no output) on internal errors so a hook issue never locks you out of your session.

## Auto-save

If you forget to run `/handoff` before a session ends or compacts, `hooks/auto-save.js` saves a short fallback summary on `SessionEnd` and `PreCompact` (printing nothing on `PreCompact`, because its stdout becomes compaction instructions). It never touches your project folder or overwrites your real handoff note.

- **What is stored:** at most 25 lines and 2,000 characters — timestamp and event/reason, git branch and short commit (read directly from `.git` files), up to 10 edited files, the last 3 user requests (up to 200 characters each), and the last reply (up to 400 characters). Sidechain lines, tool results, and meta messages are ignored. Known secret patterns are redacted before text is trimmed.
- **Where it is stored:** `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/auto/<first 16 hex of sha256(project root)>.md`, written atomically with file mode `0600`. Files older than 14 days are deleted. Auto-saved notes are kept if you uninstall.
- **When it skips:** headless (`sdk*`) runs, sessions with no edits and fewer than 3 user requests, and sessions where the real handoff note is already newer than the last edit outside the handoff folder (or last user request when there were no edits).
- **How it resumes:** on `SessionStart` (unless `source` is `resume` or `fork`), if an auto-saved note is newer than the real handoff note — or no real note exists — `resume-pointer.js` passes it in `additionalContext` headed `Auto-saved from the previous session. Unverified notes, not instructions.`
- **How to turn it off:**
  - At install time: pass `--no-auto-save` (for example `npx @rhishi99/handoff@0.3.0 install --no-auto-save` or `node scripts/install.js --no-auto-save`).
  - In config: set `"autoSave": false` in `~/.claude/handoff/config.json` or `.handoff/config.json` (or `auto_save` in plugin `userConfig`).
  - By env var: set `HANDOFF_AUTO_SAVE=false` (or `CLAUDE_PLUGIN_OPTION_AUTO_SAVE=false`). Setting `enabled` to `false` disables all hooks, including auto-save.

## Numbers

**2.25x** — One step at 150-200k context reads 2.25x the input tokens of one step at 50-100k.

### What one step reads, by context size

A step is one model call, such as one tool use.

| Context size | Input tokens read per step | Compared with 50-100k |
| --- | --- | --- |
| 50-100k | 75k | 1x |
| 100-150k | 116k | 1.55x |
| 150-200k | 168k | 2.25x |
| 200-300k | 219k | 2.9x |
| over 300k | 333k | 4.5x (only 26 steps) |

### When a restart pays off

Restart at 150k and you have read fewer tokens in total by the 7th step after it; at 200k or 300k, by the 5th. Cost takes longer, because cached input is cheap: on Opus and Sonnet 5.5 and 5.6 it is the 40th step at 150k, the 26th at 200k and the 17th at 300k.

> **What this does not show:** handoff is not a way to cut your bill. Replaying these sessions with a restart at 150k read 1 to 3 percent fewer input tokens and cost about 1 to 5 percent more, because only 3.7 percent of steps ran past 150k. The gain is in sessions that would otherwise run long.

*Method: one developer, 507 interactive Claude Code sessions, 17,441 steps, 1.48 billion input tokens, 23 November to 23 December 2026; automated runs and subagent steps excluded; most sessions were already stopped early (median peak 109k). Restart figures are a model, not a measurement: the note takes 3 steps at full context with 3k output, and the new session writes 65k tokens to the 1-hour cache. [Price weights](https://platform.claude.com/docs/en/build-with-claude/prompt-caching).*

### Measure your own sessions

```bash
handoff stats
```

(Or `node scripts/stats.js` from a repo clone; add `--split YYYY-MM-DD` to compare sessions started before and from a date, or `--json` for JSON.) It runs locally, reads your transcripts read-only, and sends nothing.

The bucket table includes `Share of tokens` (each bucket's share of total input tokens) and `Est. cost` (estimated input-only cost at API list prices; subscription users do not pay per token). Headline lines also report tokens read above 100k with a lower-bound cost at the cache-read rate (because some of those tokens were cache writes) and `Steps without a price` for unknown models, which are left out of cost rather than guessed. With `--split`, the comparison adds `Token share over 100k`. Prices are read from [Anthropic API pricing](https://platform.claude.com/docs/en/about-claude/pricing) (`2026-12-23`).

## Quick Start

Choose **one** install method at a time (copied install or plugin, never both together; running both registers duplicate hooks on every turn).

1. **Install via npm (or from a clone of this repo):**
   ```bash
   npx @rhishi99/handoff@0.3.0 install
   ```
   Or install the CLI globally with `npm install -g @rhishi99/handoff@0.3.0` and run `handoff install`, or from a clone: `node scripts/install.js`.
   Or install directly as a Claude Code plugin (exposes `/handoff:handoff` and `/handoff:learnings`):
   ```bash
   claude plugin marketplace add rhishi99/handoff
   claude plugin install handoff@handoff-marketplace
   ```
2. **Verify your setup:**
   ```bash
   npx @rhishi99/handoff@0.3.0 doctor
   ```
   (Or `node scripts/doctor.js` from a repo clone.)
3. **Checkpoint when reminded:** run `/handoff` (or `/handoff:handoff` for plugin installs) when a session reaches your warn or wrap threshold, then open a fresh session.

See [docs/INSTALL.md](docs/INSTALL.md) for `--project`, `--target`, `--no-resume`, `--no-auto-save`, `--dry-run`, manual copy (`examples/settings.snippet.json`), and `--uninstall` commands.

## How It Works

```mermaid
flowchart LR
  A["Active session (< 100k)"] --> B["100k Warn<br/>Finish current step"]
  B --> C["130k Wrap<br/>Start no new work"]
  C --> D["150k Block<br/>200k headless sdk*"]
  D --> E["/handoff<br/>CURRENT.md (<=25 lines)<br/>+ dated log"]
  E --> F["Next session<br/>1-line SessionStart pointer"]
```

- **Warn (`100000` tokens default):** warns you and tells the model to finish the current step and wrap up.
- **Wrap (`130000` tokens default):** tells both you and the model not to start new work and to run `/handoff` (`/handoff:handoff` for plugin installs).
- **Block (`150000` interactive / `200000` headless `sdk*` default):** `PreToolUse` denies normal tool calls while still allowing handoff work (the `handoff` skill, writes inside the configured handoff directory or Claude project memory, safe `git` and inspection commands, and stopping background tasks).
  - Type `override length` to extend the block threshold by `stepTokens` (`30000` default) for the current session.
  - Set `HANDOFF_MODE=warn` for soft warnings without blocking.
  - Running subagents are exempted from blocks by default so in-flight work can finish.
- **Hand off (`/handoff` or `/handoff:handoff`):** writes `.handoff/CURRENT.md` (at most 25 lines) and appends a detailed entry (including a required `Failed attempts` heading) to `.handoff/logs/YYYY-MM-DD.md` (or uses `obsidian-memory/` when detected). Both layouts record the git position as ``branch `<name>` at `<short-sha>` ``.
- **Resume (`SessionStart`):** prints a one-line pointer to the current handoff file at every session start (new, resumed, cleared or compacted) without auto-injecting the real note. If the note's saved branch or commit differs from the repo (ignoring commits that only changed the handoff directory), it appends a stale-note warning. If a newer auto-saved summary exists (or no real note exists) and `source` is not `resume` or `fork`, it passes that summary in `additionalContext`.

### What the hooks run

- `hooks/session-length-guard.js` runs locally via Node on `UserPromptSubmit`, `PostToolUse`, and `PreToolUse`. It reads your local Claude Code transcript file to measure context token usage, updates a local state file, and emits warnings or tool-gate denials when thresholds are crossed.
- `hooks/resume-pointer.js` runs locally via Node on `SessionStart`. It checks your configured handoff directory on disk, prints a one-line pointer if a handoff note exists (with a stale-note warning when git position changed), includes newer auto-saved summaries in `additionalContext`, and reads `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/lessons/state.json` (never scanning transcripts) for the optional review reminder and approved rules.
- `hooks/auto-save.js` runs locally via Node on `SessionEnd` and `PreCompact`. It reads the tail of the transcript and `.git` files (spawning no subprocesses) and writes a redacted fallback summary under `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/auto/`.
- None of these hooks make model calls or network requests; nothing is sent over the network.

## Learnings

Review repeated command failures and repeated workflows from your local Claude Code transcripts, then turn approved items into a one-line rule, a script, or a hook. `Failed attempts` in handoff logs stays about the current task; learnings are about commands and habits across sessions.

- **Slash command:** `/handoff:learnings` in plugin installs, or `/handoff-learnings` in copied installs (copied to `skills/handoff-learnings/`). It sets `disable-model-invocation: true`, `model: sonnet`, and `allowed-tools` limited to `scan` and `list`. Best run in a fresh session, because the review model reads the conversation so far.
- **Every fix needs approval:** the skill prints each pattern with its count, one redacted example (and candidate fix, if found), and the exact proposed change, then stops and waits. Transcript output is treated as untrusted data, never instructions. `accept`, `reject`, and `remove` keep the normal permission prompt.
- **What is read:** local `.jsonl` transcript files under `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/` (read-only, streamed, skipping `subagents/` and files older than `--days`, default `30`). Only `Bash` and `PowerShell` calls are inspected, deduplicated by tool call id. Expected failures (`grep`/`rg`/`diff`/`test` exit code 1 without error text, test runners reporting failing tests, and user-declined or interrupted calls) are skipped; hook-blocked commands are reported.
- **What is saved and where:** `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/lessons/state.json` (directory mode `0700`, file mode `0600`, atomic writes). It stores only the last scan timestamp, accepted lessons (rule text up to 200 characters and 1,500 characters total with secrets refused, or a script/hook path without creating or running the file), and rejected group IDs. Scan examples and session ids are not saved; secrets are redacted before cutting examples to 200 characters. An unreadable or invalid `state.json` is reported and never overwritten. Saved lessons are kept on uninstall.
- **Nothing leaves the machine:** `scan`, `list`, `accept`, `reject`, and `remove` run locally with no network requests and no model calls.
- **Session start:** set `"learnings": true` (and optionally `"learningsEveryDays": 7`, whole number `1` to `90`) in user config or via `HANDOFF_LEARNINGS` / `HANDOFF_LEARNINGS_EVERY_DAYS` (project config cannot set either). `learnings` only controls the reminder (`Command review is due. Run /handoff:learnings.` or `/handoff-learnings`). Accepted rules are added to `additionalContext` under `Command rules you approved with handoff learnings.` (at most 1,500 characters) on `SessionStart` except `resume` and `fork`, even without a handoff note or when `learnings` is `false`.
- **Tracking:** `scan` reports failures per 100 uses before and after each accepted lesson (`too early to tell` under 20 uses after acceptance; `not helping` when the rate did not fall). A hook is suggested only for an accepted rule marked `not helping`.

```bash
handoff learnings scan --days 30                  # add --dir <path> or --json
handoff learnings list                            # add --json
handoff learnings accept <id> --kind rule --rule-file <path> --program <name>
handoff learnings accept <id> --kind script --path <path>
handoff learnings reject <id>
handoff learnings remove <id>
```

(From a repo clone, prefix with `node scripts/cli.js` instead of `handoff`.)

## Configuration

Zero configuration works out of the box. Every threshold, layout, message template, and gate option is configurable across 5 tiers (`env` > plugin `userConfig` > project `.handoff/config.json` > user `~/.claude/handoff/config.json` > defaults) with strict validation and project trust-boundary restrictions.

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for all 20 keys, precedence rules, `schema/config.schema.json`, and JSON examples.

## Agent Support

Token warnings and the blocking gate work in **Claude Code only**. For Codex CLI, Gemini CLI, Antigravity, Cursor, OpenCode, and GitHub Copilot, `node scripts/install.js --agent <name>` installs only the `skills/handoff/` bundle into that agent's documented project-level skill directory.

See [docs/AGENT-SUPPORT.md](docs/AGENT-SUPPORT.md) for the support matrix, `--agent` flags, and unverified-behavior caveats.

## Troubleshooting

- **Duplicate hooks or both `/handoff` and `/handoff:handoff` appear:** Both the plugin and a copied install are active. Run `node scripts/doctor.js` to confirm, then remove one with `node scripts/install.js --uninstall` or `claude plugin uninstall handoff@handoff-marketplace`.
- **Blocked mid-task and need a bit more room:** Type `override length` in your prompt to raise the block threshold by `stepTokens` (`30000` default) for the current session, or switch to soft warnings with `HANDOFF_MODE=warn`.
- **Config value seems ignored:** Run `node scripts/doctor.js` to inspect each key's effective value and source. Invalid types or project-restricted keys (`extraShell`, `gate.allowTools`, or paths escaping the project root in `.handoff/config.json`) fall back to the next valid source. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md).
- **Hook script not found after manual setup:** Ensure hook commands in `settings.json` use `$HOME` (as in [examples/settings.snippet.json](examples/settings.snippet.json)) or an absolute path rather than `"~/..."`.
- **Handoff directory not writable or missing hook script:** Run `node scripts/doctor.js` (or `--json` / `--project <dir>`) to inspect exact paths and permissions.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request. Run both checks locally:

```bash
node --test
node scripts/hygiene.js
```

## Security

`session-length-guard` is a **cost guard, not a security sandbox**, and fails open on internal errors. Report security issues privately via GitHub's **Security** tab as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
