# Installation and Removal

> **Use one install method at a time:** Choose **either** the Claude Code plugin **or** the copied install (`scripts/install.js` / manual copy), never both together. Running both registers duplicate hooks on every turn.

Requires **Node.js >= 18**. Zero npm dependencies.

## Option 1: One-command installer (recommended)

Copies `skills/handoff/`, `skills/handoff-learnings/` (from `skills/learnings/`), and `hooks/` and merges hook entries into `settings.json` without overwriting your existing hooks.

Using npm (recommended):

```bash
npx @rhishi99/handoff@0.5.0 install                  # global install into ~/.claude/
npx @rhishi99/handoff@0.5.0 install --project        # project-local install into .claude/
npx @rhishi99/handoff@0.5.0 install --target <dir>   # custom Claude config directory
npx @rhishi99/handoff@0.5.0 install --no-resume      # omit the SessionStart resume-pointer hook
npx @rhishi99/handoff@0.5.0 install --no-auto-save   # omit the SessionEnd/PreCompact auto-save hook
npx @rhishi99/handoff@0.5.0 install --dry-run        # preview changes without writing
```

Or install globally with `npm install -g @rhishi99/handoff@0.5.0` and run `handoff install` (or run `node scripts/install.js` from a clone of this repo).

## Option 2: Claude Code plugin

Install from the marketplace catalog in this repository (exposes `/handoff:handoff` and `/handoff:learnings`):

```bash
claude plugin marketplace add rhishi99/handoff
claude plugin install handoff@handoff-marketplace
```

## Option 3: Manual copy

Copy `skills/handoff/` to `~/.claude/skills/handoff/`, `skills/learnings/` to `~/.claude/skills/handoff-learnings/`, and `hooks/` into `~/.claude/`, then merge the hook entries from [examples/settings.snippet.json](../examples/settings.snippet.json) into `~/.claude/settings.json` (includes `session-length-guard.js`, `resume-pointer.js`, and `auto-save.js`). Use `$HOME` or an absolute path in hook commands, never a quoted `~` (for example `"~/..."`), because Node does not expand `~` inside quotes.

## Option 4: Other agents

Install only the `skills/handoff/` bundle with `--agent <name>`, or add `--hooks` for agents with hook adapters (`codex`, `antigravity`, `copilot`). Learnings (`skills/handoff-learnings/`) is Claude Code only and is not copied.

```bash
npx @rhishi99/handoff@0.5.0 install --agent <name>                   # skill only in current project
npx @rhishi99/handoff@0.5.0 install --agent <name> --hooks           # skill + hooks globally
npx @rhishi99/handoff@0.5.0 install --agent <name> --hooks --project # skill + hooks in current project
npx @rhishi99/handoff@0.5.0 install --agent <name> --hooks --target <dir>
```

`--hooks` copies the hook scripts into a `handoff/` folder inside the agent's config folder and merges only our entries into its hook file (backing up the file first and leaving unreadable files untouched). All agents share one user config file (`<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/config.json`) and one auto-save folder (`<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/auto/`). See [AGENT-SUPPORT.md](AGENT-SUPPORT.md) for each agent's hook paths, trust prompts, and feature table.

## Diagnostics

Run read-only diagnostics on your Node version, effective configuration, hook installation, and handoff directory permissions:

```bash
npx @rhishi99/handoff@0.5.0 doctor                  # human-readable report
npx @rhishi99/handoff@0.5.0 doctor --json           # machine-readable JSON output
npx @rhishi99/handoff@0.5.0 doctor --project <dir>  # check a specific project directory
npx @rhishi99/handoff@0.5.0 doctor --agent <name>   # check codex, antigravity, or copilot
```

(Or `node scripts/doctor.js` from a repo clone.) `doctor` exits `0` when healthy and `1` when it finds a problem, with a fix hint for each issue.

## Stats and learnings

Both commands read local Claude Code transcripts read-only and send nothing over the network:

```bash
node scripts/stats.js                               # or npx @rhishi99/handoff@0.5.0 stats
node scripts/cli.js learnings scan --days 30        # or npx @rhishi99/handoff@0.5.0 learnings scan --days 30
```

## Uninstall

- **Copied / installer install (Claude Code):**
  Removes `skills/handoff/`, `skills/handoff-learnings/`, and installed hooks. Auto-saved notes in `<config dir>/handoff/auto/` and saved lessons in `<config dir>/handoff/lessons/` are kept on uninstall.
  ```bash
  npx @rhishi99/handoff@0.5.0 uninstall
  npx @rhishi99/handoff@0.5.0 uninstall --project
  npx @rhishi99/handoff@0.5.0 uninstall --target <dir>
  ```
- **Other agents (skill only or skill + hooks):**
  Removes only our skill, scripts, and hook entries; auto-saved notes and shared config are kept.
  ```bash
  npx @rhishi99/handoff@0.5.0 install --agent <name> --uninstall
  npx @rhishi99/handoff@0.5.0 install --agent <name> --hooks --uninstall
  ```
- **Claude Code plugin:**
  ```bash
  claude plugin uninstall handoff@handoff-marketplace
  ```
