# Installation and Removal

> **Use one install method at a time:** Choose **either** the Claude Code plugin **or** the copied install (`scripts/install.js` / manual copy), never both together. Running both registers duplicate hooks on every turn.

Requires **Node.js >= 18**. Zero npm dependencies.

## Option 1: One-command installer (recommended)

Copies `skills/handoff/` and `hooks/` and merges hook entries into `settings.json` without overwriting your existing hooks:

```bash
node scripts/install.js                  # global install into ~/.claude/
node scripts/install.js --project        # project-local install into .claude/
node scripts/install.js --target <dir>   # custom Claude config directory
node scripts/install.js --no-resume      # omit the SessionStart resume-pointer hook
node scripts/install.js --dry-run        # preview changes without writing
```

## Option 2: Claude Code plugin

Install from the marketplace catalog in this repository (exposes `/handoff:handoff`):

```bash
claude plugin marketplace add rhishi99/handoff
claude plugin install handoff@handoff-marketplace
```

## Option 3: Manual copy

Copy `skills/handoff/` and `hooks/` into `~/.claude/` and merge the hook entries from [examples/settings.snippet.json](../examples/settings.snippet.json) into `~/.claude/settings.json`. Use `$HOME` or an absolute path in hook commands, never a quoted `~` (for example `"~/..."`), because Node does not expand `~` inside quotes.

## Diagnostics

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
