# handoff

**Stop paying marathon-session token bills in Claude Code.**

`handoff` pairs a `/handoff` skill (`/handoff:handoff` when installed as a plugin) with a zero-dependency `session-length-guard` hook and an optional `resume-pointer` hook. When a session grows expensive, the guard warns you, tells the model to stop starting new work, and finally blocks non-handoff tool calls until you hand off cleanly to a fresh session.

> **Cost guard, not a security sandbox:** `session-length-guard` is designed solely as a **cost guard, not a security sandbox**. It fails open (exits `0` with no output) on internal errors so a hook issue never locks you out of your session.

## Why

Every turn in a long Claude Code session re-reads the entire conversation prefix from prompt cache. A 100+ turn session sitting around 150k context tokens quickly burns millions of cached input tokens — even when each reply is tiny. A cold-cache restart with a crisp 20-line handoff file costs far less and keeps context sharp.

## How It Works

1. **Warn (`100k` tokens):** Visible `systemMessage` + model `additionalContext` to finish the current step and wrap up.
2. **Wrap (`130k` tokens):** Tells both you and the model to start no new work and run `/handoff` (or `/handoff:handoff` for plugin installs).
3. **Block (`150k` interactive / `200k` headless `sdk-*`):** `PreToolUse` denies normal tool calls and allows **only** handoff work (the `handoff` skill, files inside the configured handoff directory or Claude project memory, safe `git` / inspection commands, and stopping background tasks).
   - **Override length:** Need a little more room? Type `override length` to extend the block threshold by `HANDOFF_STEP_TOKENS` (`+30k` tokens by default) for the current session.
   - Prefer soft warnings only? Set `HANDOFF_MODE=warn`.
   - Running subagents are never blocked so in-flight work can finish cleanly.
4. **Hand off (`/handoff` or `/handoff:handoff`):**
   - Finishes, kills, or explicitly records running work (never silently drops tasks).
   - Writes a short `.handoff/CURRENT.md` (`<=25` lines, overwritten each handoff) and appends full details to `.handoff/logs/YYYY-MM-DD.md`.
   - Auto-detects `obsidian-memory/` vaults if present (uses `obsidian-memory/logs/handoff-YYYY-MM-DD.md` + updates `obsidian-memory/000-Index.md`).
5. **Resume (`SessionStart` only):** Uses `SessionStart` (which also fires after compaction) to print a 1-line pointer to `.handoff/CURRENT.md` without auto-injecting full note contents.

## Repository Layout

```text
handoff/
├── .claude-plugin/
│   ├── marketplace.json          # Plugin marketplace catalog
│   └── plugin.json               # Claude Code plugin manifest
├── .github/
│   └── workflows/
│       └── test.yml              # Cross-platform CI (Linux, Windows, macOS)
├── docs/
│   └── PLAN.md                   # Delivery plan and architecture decisions
├── examples/
│   └── settings.snippet.json     # Manual copy-paste settings.json snippet
├── hooks/
│   ├── handoff-config.js         # Shared directory, threshold & allowlist config
│   ├── hooks.json                # Plugin hook wiring (${CLAUDE_PLUGIN_ROOT})
│   ├── resume-pointer.js         # SessionStart hook (1-line pointer)
│   └── session-length-guard.js   # UserPromptSubmit, PostToolUse, PreToolUse
├── scripts/
│   ├── hygiene.js                # Tracked-file hygiene scanner
│   └── install.js                # Cross-platform installer (merges settings.json)
├── skills/handoff/
│   └── SKILL.md                  # /handoff skill instructions
├── tests/                        # Built-in node:test suite (zero deps)
├── AGENTS.md
├── LICENSE
├── package.json
└── README.md
```

## Install

Requires **Node.js >= 18**. Zero npm dependencies. Works on Windows, macOS, and Linux.

> **Do not enable both install types at once:** Use **either** the Claude Code plugin **or** the copied install (installer / manual copy) — never both together. Running both registers duplicate hooks on every turn and exposes both `/handoff:handoff` and `/handoff`.

### 1. Claude Code Plugin

Install from the marketplace catalog in this repository (exposes the `/handoff:handoff` skill):

```bash
claude plugin marketplace add rhishi99/handoff
claude plugin install handoff@handoff-marketplace
```

### 2. One-Command Installer

Copies the skill and hooks and safely merges hook entries into `settings.json` (backing up existing files without clobbering other hooks). Exposes the `/handoff` skill:

```bash
node scripts/install.js                  # global install into ~/.claude/
node scripts/install.js --project        # project-local install into .claude/
node scripts/install.js --target <dir>   # custom Claude config directory
node scripts/install.js --no-resume      # omit the SessionStart resume-pointer hook
node scripts/install.js --dry-run        # preview changes without writing
```

### 3. Manual Copy

Copy `skills/handoff/` and `hooks/` into `~/.claude/` and merge the hook entries from `examples/settings.snippet.json` into `~/.claude/settings.json`.

- Use `$HOME` (as in `examples/settings.snippet.json`) or a full absolute path in hook commands — **never** a quoted `~` (e.g., `"~/..."`), because Node does not expand `~` inside quotes.

## Uninstall

- **Plugin install:**
  ```bash
  claude plugin uninstall handoff@handoff-marketplace
  ```
- **Installer / manual copy:**
  ```bash
  node scripts/install.js --uninstall
  node scripts/install.js --uninstall --project
  node scripts/install.js --uninstall --target <dir>
  ```

## Configuration

All settings resolve with precedence: **environment variable > `.handoff/config.json` > auto-detection > default**.

| Env Var | JSON Key | Default | Description |
| --- | --- | --- | --- |
| `HANDOFF_LAYOUT` | `layout` | auto (`obsidian` if `obsidian-memory/` exists, else `default`) | Force `default` (`.handoff`) or `obsidian` (`obsidian-memory`) |
| `HANDOFF_DIR` | `handoffDir` | `.handoff` (or `obsidian-memory` for `obsidian` layout) | Directory for handoff notes |
| `HANDOFF_MODE` | `mode` | `block` | `block` (hard gate) or `warn` (soft warnings only) |
| `HANDOFF_WARN_TOKENS` | `warnTokens` | `100000` | First warning threshold |
| `HANDOFF_WRAP_TOKENS` | `wrapTokens` | `130000` | "No new work" threshold |
| `HANDOFF_BLOCK_TOKENS` | `blockTokens` | `150000` (`200000` headless) | `PreToolUse` hard-block threshold |
| `HANDOFF_STEP_TOKENS` | `stepTokens` | `30000` | Repeat warning & `override length` increment |
| `HANDOFF_EXTRA_SHELL` | `extraShell` | `""` | Comma-separated extra allowed command prefixes during block |

## Development & Tests

```bash
node --test
node scripts/hygiene.js
```

## License

MIT
