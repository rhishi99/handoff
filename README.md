# handoff

**Stop paying marathon-session token bills in Claude Code.**

`handoff` pairs a `/handoff` skill with a zero-dependency `session-length-guard` hook and an optional `resume-pointer` hook. When a session grows expensive, the guard warns you, tells the model to stop starting new work, and finally blocks non-handoff tool calls until you hand off cleanly to a fresh session.

## Why

Every turn in a long Claude Code session re-reads the entire conversation prefix from prompt cache. A 100+ turn session sitting around 150k context tokens quickly burns millions of cached input tokens — even when each reply is tiny. A cold-cache restart with a crisp 20-line handoff file costs far less and keeps context sharp.

## How It Works

1. **Warn (`100k` tokens):** Visible `systemMessage` + model `additionalContext` to finish the current step and wrap up.
2. **Wrap (`130k` tokens):** Tells both you and the model to start no new work and run `/handoff`.
3. **Block (`150k` interactive / `200k` headless `sdk-*`):** `PreToolUse` denies normal tool calls and allows **only** handoff work (the `handoff` skill, files inside the configured handoff directory or Claude project memory, safe `git` / inspection commands, and stopping background tasks).
   - Need a little more room? Type `override length` to extend the limit by `+30k` tokens for the current session.
   - Prefer soft warnings only? Set `HANDOFF_MODE=warn`.
   - Running subagents are never blocked so in-flight work can finish cleanly.
4. **Hand off (`/handoff`):**
   - Finishes, kills, or explicitly records running work (never silently drops tasks).
   - Writes a short `.handoff/CURRENT.md` (`<=25` lines, overwritten each handoff) and appends full details to `.handoff/logs/YYYY-MM-DD.md`.
   - Auto-detects `obsidian-memory/` vaults if present (uses `obsidian-memory/logs/handoff-YYYY-MM-DD.md` + updates `obsidian-memory/000-Index.md`).
5. **Resume (`SessionStart` / `PostCompact`):** Prints a 1-line pointer to `.handoff/CURRENT.md` without auto-injecting full note contents.

## Planned Repository Layout

```text
handoff/
├── .claude-plugin/
│   └── plugin.json               # Claude Code plugin manifest
├── hooks/
│   ├── hooks.json                # Plugin hook wiring (${CLAUDE_PLUGIN_ROOT})
│   ├── session-length-guard.js   # UserPromptSubmit, PostToolUse, PreToolUse
│   ├── resume-pointer.js         # SessionStart, PostCompact (1-line pointer)
│   └── lib/
│       └── config.js             # Shared directory, threshold & allowlist config
├── skills/handoff/
│   └── SKILL.md                  # /handoff skill instructions
├── scripts/
│   └── install.js                # Cross-platform installer (merges settings.json)
├── examples/
│   └── settings.snippet.json     # Manual copy-paste settings.json snippet
├── tests/                        # Built-in node:test suite (zero deps)
├── LICENSE
└── README.md
```

> **Status:** Early repository bootstrap — implementation is planned next.

## Install Modes (Target)

Requires **Node.js >= 18**. Zero npm dependencies. Works on Windows, macOS, and Linux.

### 1. Claude Code Plugin
Install directly from this repo via Claude Code's plugin/marketplace workflow (`.claude-plugin/plugin.json` + `hooks/hooks.json`).

### 2. One-Command Installer
```bash
node scripts/install.js            # global install into ~/.claude/
node scripts/install.js --project  # project-local install into .claude/
node scripts/install.js --dry-run  # preview changes without writing
node scripts/install.js --uninstall
```
Safely backs up and merges hook entries into `settings.json` without duplicating existing wiring.

### 3. Manual Copy
Copy `skills/handoff/` and `hooks/` into `~/.claude/` and add the hook entries from `examples/settings.snippet.json` to `~/.claude/settings.json`.

## Configuration

All settings resolve with precedence: **environment variable > `.handoff/config.json` > auto-detection > default**.

| Env Var | JSON Key | Default | Description |
| --- | --- | --- | --- |
| `HANDOFF_DIR` | `handoffDir` | `.handoff` (or `obsidian-memory` if present) | Directory for handoff notes |
| `HANDOFF_MODE` | `mode` | `block` | `block` (hard gate) or `warn` (soft warnings only) |
| `HANDOFF_WARN_TOKENS` | `warnTokens` | `100000` | First warning threshold |
| `HANDOFF_WRAP_TOKENS` | `wrapTokens` | `130000` | "No new work" threshold |
| `HANDOFF_BLOCK_TOKENS` | `blockTokens` | `150000` (`200000` headless) | `PreToolUse` hard-block threshold |
| `HANDOFF_STEP_TOKENS` | `stepTokens` | `30000` | Repeat warning & `override length` increment |
| `HANDOFF_EXTRA_SHELL` | `extraShell` | `""` | Comma-separated extra allowed command prefixes during block |

## Development & Tests

```bash
node --test tests/*.test.js
```

## License

MIT
