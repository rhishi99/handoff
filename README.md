# handoff

**Session handoff skill and token-aware session guard for Claude Code.**

`handoff` is for Claude Code users who want to keep long coding sessions focused without letting context grow unbounded. It pairs a `/handoff` skill (`/handoff:handoff` when installed as a plugin) with a zero-dependency `session-length-guard` hook and an optional `resume-pointer` hook: when a session reaches your token thresholds, the guard warns you, asks the model to stop starting new work, and blocks non-handoff tool calls until you write a short handoff note and start fresh.

Requires **Node.js >= 18**. Zero npm dependencies.

```bash
node scripts/install.js
```

> **Cost guard, not a security sandbox:** `session-length-guard` is designed solely as a **cost guard, not a security sandbox**. It fails open (exits `0` with no output) on internal errors so a hook issue never locks you out of your session.

## How It Works

Long sessions re-send the full conversation prefix on every turn. `handoff` helps you checkpoint state into a short note and continue in a clean session:

1. **Warn (`100000` tokens by default):** Shows a visible warning and tells the model to finish the current step and wrap up.
2. **Wrap (`130000` tokens by default):** Tells both you and the model not to start new work and to run `/handoff` (or `/handoff:handoff` for plugin installs).
3. **Block (`150000` interactive / `200000` headless `sdk*` by default):** `PreToolUse` denies normal tool calls and allows only handoff work (the `handoff` skill, writes inside the configured handoff directory or Claude project memory, safe `git` and inspection commands, and stopping background tasks).
   - Type `override length` to extend the block threshold by `stepTokens` (`30000` by default) for the current session.
   - Set `HANDOFF_MODE=warn` if you prefer soft warnings without blocking.
   - Running subagents are exempted from blocks by default so in-flight work can finish.
4. **Hand off (`/handoff` or `/handoff:handoff`):** Writes `.handoff/CURRENT.md` (at most 25 lines) and appends a detailed entry to `.handoff/logs/YYYY-MM-DD.md` (or uses `obsidian-memory/` when detected).
5. **Resume (`SessionStart`):** Prints a one-line pointer to the current handoff file on new or compacted sessions without auto-injecting the full note.

## Install

> **Use one install method at a time:** Choose **either** the Claude Code plugin **or** the copied install (`scripts/install.js` / manual copy) — never both together. Running both registers duplicate hooks on every turn.

### Option 1: One-command installer (recommended)

Copies `skills/handoff/` and `hooks/` and merges hook entries into `settings.json` without overwriting your existing hooks:

```bash
node scripts/install.js                  # global install into ~/.claude/
node scripts/install.js --project        # project-local install into .claude/
node scripts/install.js --target <dir>   # custom Claude config directory
node scripts/install.js --no-resume      # omit the SessionStart resume-pointer hook
node scripts/install.js --dry-run        # preview changes without writing
```

### Option 2: Claude Code plugin

Install from the marketplace catalog in this repository (exposes `/handoff:handoff`):

```bash
claude plugin marketplace add rhishi99/handoff
claude plugin install handoff@handoff-marketplace
```

### Option 3: Manual copy

Copy `skills/handoff/` and `hooks/` into `~/.claude/` and merge the hook entries from [examples/settings.snippet.json](examples/settings.snippet.json) into `~/.claude/settings.json`. Use `$HOME` or an absolute path in hook commands — never a quoted `~` (e.g. `"~/..."`), because Node does not expand `~` inside quotes.

## Configuration

Zero configuration works out of the box. Every threshold, layout, message template, and gate option can be customized across environment variables, plugin options, project config (`.handoff/config.json`), and user config (`~/.claude/handoff/config.json`).

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for all 17 keys, precedence rules, project trust boundaries, and JSON examples.

## Agent Support

Token warnings and the blocking gate work in **Claude Code only**. For other supported agents, `node scripts/install.js --agent <name>` installs only the `skills/handoff/` bundle into that agent's project-level skill directory.

See [docs/AGENT-SUPPORT.md](docs/AGENT-SUPPORT.md) for the support matrix, `--agent` usage, and caveats.

## Doctor

Run read-only diagnostics on your Node version, effective configuration, hook installation, and handoff directory permissions:

```bash
node scripts/doctor.js                  # human-readable report
node scripts/doctor.js --json           # machine-readable JSON output
node scripts/doctor.js --project <dir>  # check a specific project directory
```

`scripts/doctor.js` exits `0` when healthy and `1` when it finds a problem, with a fix hint for each issue.

## Uninstall

- **Copied / installer install (Claude Code):**
  ```bash
  node scripts/install.js --uninstall
  node scripts/install.js --uninstall --project
  node scripts/install.js --uninstall --target <dir>
  ```
- **Agent-only skill install:**
  ```bash
  node scripts/install.js --agent <name> --uninstall
  ```
- **Claude Code plugin:**
  ```bash
  claude plugin uninstall handoff@handoff-marketplace
  ```

## Troubleshooting

- **Duplicate hooks or both `/handoff` and `/handoff:handoff` appear:** Both the plugin and a copied install are active. Run `node scripts/doctor.js` to confirm, then remove one with `node scripts/install.js --uninstall` or `claude plugin uninstall handoff@handoff-marketplace`.
- **Blocked mid-task and need a bit more room:** Type `override length` in your prompt to raise the block threshold by `stepTokens` (`30000` by default) for the current session, or switch to soft warnings with `HANDOFF_MODE=warn`.
- **Config value seems ignored:** Run `node scripts/doctor.js` to see each key's effective value and source. Invalid types or project-restricted keys (`extraShell`, `gate.allowTools`, or paths escaping the project root in `.handoff/config.json`) fall back to the next valid source. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md).
- **Hook script not found after manual setup:** Check that hook commands in `settings.json` use `$HOME` (as in [examples/settings.snippet.json](examples/settings.snippet.json)) or an absolute path rather than `"~/..."`.
- **Handoff directory not writable or missing hook script:** Run `node scripts/doctor.js` to inspect exact paths and permissions.

## Development

```bash
node --test
node scripts/hygiene.js
```

## License

[MIT](LICENSE)
