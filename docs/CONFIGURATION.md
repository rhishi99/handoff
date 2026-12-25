# Configuration

Zero configuration works out of the box. Every behaviour is controlled by the 20 keys below, validated strictly per key with schema definition in `schema/config.schema.json`.

## Precedence

Sources are evaluated per key from highest priority to lowest priority:

1. **Environment variables** (`HANDOFF_*`)
2. **Plugin options** (`CLAUDE_PLUGIN_OPTION_*`, populated from `userConfig` in `.claude-plugin/plugin.json`)
3. **Project config** (`<projectRoot>/.handoff/config.json`)
4. **User config** (`<CLAUDE_CONFIG_DIR || ~/.claude>/handoff/config.json`)
5. **Built-in defaults**

All agents share the same user config file (`<CLAUDE_CONFIG_DIR || ~/.claude>/handoff/config.json`), project config file (`<projectRoot>/.handoff/config.json`), and auto-save folder (`<CLAUDE_CONFIG_DIR || ~/.claude>/handoff/auto/`). When `hooks/agent-hook.js` runs for Codex CLI, Antigravity, or Copilot CLI, it removes `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`, and `CLAUDE_CODE_ENTRYPOINT` before loading config so an agent started from inside Claude Code does not inherit the wrong session's settings.

If a higher-priority source supplies an invalid value (wrong type, unknown enum, non-positive or non-integer token count, empty `handoffDir`, or a project-restricted setting), that value is ignored and evaluation falls through to the next valid source, or to the key's default if no source provides a valid value. Invalid values never crash a hook.

Malformed JSON files or non-object `gate` / `messages` values are treated as `{}`.

## Trust boundary (project config restrictions)

A cloned repository's `.handoff/config.json` must not silently loosen the block gate. When reading from **project config**, these values are ignored so user config, plugin options, and environment variables remain in control:

- `learnings`
- `learningsEveryDays`
- `extraShell`
- `gate.allowTools`
- `handoffDir` when it resolves outside `projectRoot` (for example `../outside` or an absolute path outside the project)
- `templatePath` when it resolves outside `projectRoot` (for example `../outside.md` or an absolute path outside the project)

Relative paths that remain inside `projectRoot` (for example `notes/handoff`) are allowed from project config.

## All configuration keys

| Key | Env var | Plugin option | Type | Default | Project allowed | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `enabled` | `HANDOFF_ENABLED` | `CLAUDE_PLUGIN_OPTION_ENABLED` | `boolean` | `true` | yes | Enable or disable all hooks (guard, resume pointer, and auto-save). |
| `resume` | `HANDOFF_RESUME` | `CLAUDE_PLUGIN_OPTION_RESUME` | `boolean` | `true` | yes | Emit a one-line resume pointer on `SessionStart` when a handoff file exists. |
| `autoSave` | `HANDOFF_AUTO_SAVE` | `CLAUDE_PLUGIN_OPTION_AUTO_SAVE` | `boolean` | `true` | yes | Auto-save a redacted session summary on `SessionEnd` and `PreCompact` when `/handoff` was not run. |
| `learnings` | `HANDOFF_LEARNINGS` | `CLAUDE_PLUGIN_OPTION_LEARNINGS` | `boolean` | `false` | no | Remind on `SessionStart` when a command review is due. The command always works when this is `false`. |
| `learningsEveryDays` | `HANDOFF_LEARNINGS_EVERY_DAYS` | `CLAUDE_PLUGIN_OPTION_LEARNINGS_EVERY_DAYS` | integer `1` to `90` | `7` | no | Whole number of days between command review reminders when `learnings` is `true`. |
| `layout` | `HANDOFF_LAYOUT` | `CLAUDE_PLUGIN_OPTION_LAYOUT` | `"default" \| "obsidian"` | `"default"` (auto-detects `"obsidian"` if `obsidian-memory/` exists) | yes | Handoff directory layout. |
| `handoffDir` | `HANDOFF_DIR` | `CLAUDE_PLUGIN_OPTION_HANDOFF_DIR` | `string` (non-empty) | `".handoff"` (`"obsidian-memory"` for obsidian layout) | inside `projectRoot` only | Handoff directory path. |
| `mode` | `HANDOFF_MODE` | `CLAUDE_PLUGIN_OPTION_MODE` | `"block" \| "warn"` | `"block"` | yes | Block non-handoff tools at `blockTokens`, or warn only. |
| `warnTokens` | `HANDOFF_WARN_TOKENS` | `CLAUDE_PLUGIN_OPTION_WARN_TOKENS` | integer `> 0` | `100000` | yes | First warning threshold. |
| `wrapTokens` | `HANDOFF_WRAP_TOKENS` | `CLAUDE_PLUGIN_OPTION_WRAP_TOKENS` | integer `> 0` | `130000` | yes | Wrap-up warning threshold (clamped to `<= blockTokens`). |
| `blockTokens` | `HANDOFF_BLOCK_TOKENS` | `CLAUDE_PLUGIN_OPTION_BLOCK_TOKENS` | integer `> 0` | `150000` (`200000` for `sdk*` headless) | yes | Block threshold. |
| `stepTokens` | `HANDOFF_STEP_TOKENS` | `CLAUDE_PLUGIN_OPTION_STEP_TOKENS` | integer `> 0` | `30000` | yes | Reminder interval past `blockTokens` and `override length` increment. |
| `extraShell` | `HANDOFF_EXTRA_SHELL` | `CLAUDE_PLUGIN_OPTION_EXTRA_SHELL` | `string[]` (comma-separated in env) | `[]` | no | Extra command prefix tokens allowed during block mode. |
| `gate.allowTools` | `HANDOFF_GATE_ALLOW_TOOLS` | `CLAUDE_PLUGIN_OPTION_GATE_ALLOW_TOOLS` | `string[]` (comma-separated in env) | `[]` | no | Exact tool names allowed during block mode. |
| `gate.exemptSubagents` | `HANDOFF_GATE_EXEMPT_SUBAGENTS` | `CLAUDE_PLUGIN_OPTION_GATE_EXEMPT_SUBAGENTS` | `boolean` | `true` | yes | Exempt running subagents (`agent_id` present) from blocks. |
| `messages.warn` | `HANDOFF_MESSAGES_WARN` | `CLAUDE_PLUGIN_OPTION_MESSAGES_WARN` | `string` | `""` (built-in) | yes | Custom warning template. |
| `messages.wrap` | `HANDOFF_MESSAGES_WRAP` | `CLAUDE_PLUGIN_OPTION_MESSAGES_WRAP` | `string` | `""` (built-in) | yes | Custom wrap-up template. |
| `messages.block` | `HANDOFF_MESSAGES_BLOCK` | `CLAUDE_PLUGIN_OPTION_MESSAGES_BLOCK` | `string` | `""` (built-in) | yes | Custom block and deny-reason template. |
| `messages.resume` | `HANDOFF_MESSAGES_RESUME` | `CLAUDE_PLUGIN_OPTION_MESSAGES_RESUME` | `string` | `""` (built-in) | yes | Custom `SessionStart` resume pointer template. |
| `templatePath` | `HANDOFF_TEMPLATE_PATH` | `CLAUDE_PLUGIN_OPTION_TEMPLATE_PATH` | `string` | `""` (built-in template) | inside `projectRoot` only | Path to a custom log template file. Falls back to the default template if empty or missing. |

## Strict type rules

- In JSON files, types are checked strictly: booleans must be `true`/`false`, token counts must be safe positive integers (no strings, floats, or booleans), string arrays must be arrays whose elements are all strings, and strings must be JSON strings.
- In environment variables and plugin options, booleans accept `"true"` or `"false"` (case-insensitive), token counts accept digit-only positive integers, and string arrays accept comma-separated strings.
- `wrapTokens` is clamped to `<= blockTokens`, and `warnTokens` is clamped to `<= wrapTokens`.

## Models with a smaller context window

The defaults are fixed token counts, the same for every agent and model. If your model's context window is close to or below 150k, lower all three numbers so the pause comes before the window is full. For example, for a 128k window: `warnTokens` 50000, `wrapTokens` 65000, `blockTokens` 75000.

The user config file applies to every agent. To change one agent only, set `HANDOFF_WARN_TOKENS`, `HANDOFF_WRAP_TOKENS` and `HANDOFF_BLOCK_TOKENS` in the environment that agent starts from.

## Message placeholders

Empty strings (`""`) in `messages.*` preserve the built-in wording. Non-empty templates use single-pass replacement (substituted values are never re-expanded; unknown placeholders are left unchanged):

- `{tokens}` — current approximate context size (for example `101k`; empty string in `messages.resume`)
- `{limit}` — threshold for the current message: active mark (`warnTokens` / `wrapTokens` / step mark) for `warn`/`wrap`, `blockTokens` or overridden limit for `block`, empty string in `messages.resume`
- `{dir}` — configured `handoffDir`
- `{command}` — `/handoff:handoff` when running as a plugin (`CLAUDE_PLUGIN_ROOT` is set), otherwise `/handoff`

## Plugin `userConfig` options

`.claude-plugin/plugin.json` exposes the core scalar options through `userConfig` (all `required: false`): `enabled`, `resume`, `auto_save`, `learnings`, `learnings_every_days`, `mode`, `layout`, `handoff_dir`, `warn_tokens`, `wrap_tokens`, `block_tokens`, and `step_tokens`. Claude Code exports these to hooks as `CLAUDE_PLUGIN_OPTION_<UPPER_KEY>`.

- `layout`, `handoff_dir`, and `block_tokens` intentionally omit a static `default` so auto-detection (`obsidian-memory/`), layout-derived directory names, and `sdk*` headless defaults (`200000`) continue to work when left unset.
- Array keys (`extraShell`, `gate.allowTools`) are omitted because `userConfig` only supports `string`, `number`, `boolean`, `directory`, and `file` input types.
- `gate.exemptSubagents` and message-template keys (`messages.*`) are configured via JSON files or environment variables to keep the interactive plugin prompt focused on the primary options.

## Local data and privacy

- **Transcripts read (read-only):** `handoff stats` and `handoff learnings scan` read `.jsonl` files under `<CLAUDE_CONFIG_DIR || ~/.claude>/projects/`. `auto-save.js` and `session-length-guard.js` read the active session transcript. `resume-pointer.js` never scans transcripts.
- **State saved locally:**
  - Auto-saved fallback summaries: `<CLAUDE_CONFIG_DIR || ~/.claude>/handoff/auto/<hash>.md` (mode `0600`, 14-day retention, kept on uninstall).
  - Learnings decisions and last scan time: `<CLAUDE_CONFIG_DIR || ~/.claude>/handoff/lessons/state.json` (directory mode `0700`, file mode `0600`, atomic writes, kept on uninstall). Review reports (`report-YYYY-MM-DD.md`, with redacted examples) are saved in the same folder. Session ids are not saved; unreadable or invalid files are reported and never overwritten.
- **Nothing leaves the machine:** hooks and CLI commands make no network requests; `scan`, `list`, `accept`, `reject`, and `remove` make no model calls.
- **Approval required:** every learned rule, script, or hook needs your approval before anything is saved or changed. `accept` never creates or runs script/hook files.

Official references:
- Plugins reference (`userConfig` and `CLAUDE_PLUGIN_OPTION_*`): https://code.claude.com/docs/en/plugins-reference
- Hooks reference (`CLAUDE_CONFIG_DIR`, `CLAUDE_PROJECT_DIR`, hook lifecycle and payloads): https://code.claude.com/docs/en/hooks

## Examples

### User config (`~/.claude/handoff/config.json`)

```json
{
  "enabled": true,
  "resume": true,
  "mode": "block",
  "warnTokens": 100000,
  "wrapTokens": 130000,
  "blockTokens": 150000,
  "stepTokens": 30000,
  "extraShell": ["rtk"],
  "gate": {
    "allowTools": ["mcp__notes__write"],
    "exemptSubagents": true
  },
  "messages": {
    "warn": "Context at {tokens} (mark {limit}). Run {command} to update {dir}/.",
    "wrap": "Wrap up at {tokens} (mark {limit}). Run {command} now.",
    "block": "Blocked at {tokens} (limit {limit}). Write handoff in {dir}/ via {command}.",
    "resume": "Saved handoff ready in {dir}/ (run {command} to refresh)."
  }
}
```

### Project config (`.handoff/config.json`)

```json
{
  "layout": "default",
  "handoffDir": "notes/handoff",
  "mode": "warn",
  "warnTokens": 80000,
  "wrapTokens": 100000,
  "blockTokens": 120000,
  "gate": {
    "exemptSubagents": false
  }
}
```
