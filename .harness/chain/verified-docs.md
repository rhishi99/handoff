# Verified documentation facts for v0.2.0

Checked on `2026-12-23` against official documentation pages (downloaded from their `.md` endpoints).

## Summary

| Fact | Plan says | Page says | Status |
| --- | --- | --- | --- |
| `SessionEnd` input fields | Not enumerated in plan | Common input fields plus `reason` | VERIFIED |
| `SessionEnd` `reason` values | Not enumerated in plan | `clear`, `resume`, `logout`, `prompt_input_exit`, `other` (`bypass_permissions_disabled` removed in v2.1.234) | VERIFIED |
| `PreCompact` input fields | Not enumerated in plan | Common input fields plus `trigger` and `custom_instructions` | VERIFIED |
| `PreCompact` `trigger` values | Not enumerated in plan | `manual`, `auto` | VERIFIED |
| Total `SessionEnd` time budget | 1.5 s in total | Default timeout of 1.5 seconds (settings `timeout` raises overall budget up to 60 s; `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` overrides in ms) | VERIFIED |
| Plugin `timeout` on `SessionEnd` | Does not raise the 1.5 s budget | Timeouts set on plugin-provided hooks don't raise the budget | VERIFIED |
| `PreCompact` stdout behavior | Becomes compaction instructions (so print nothing) | On exit 0 without blocking, stdout is used as instructions for the compaction summary (capped at 10,000 chars per hook) | VERIFIED |
| `SessionStart` `source` values | Plan checks not `resume` or `fork` | `startup`, `resume`, `clear`, `compact`, or `fork` | VERIFIED |
| `additionalContext` length limit | Plan keeps auto note within 2,000 chars | 10,000 characters per string (overflow saved to file with path + preview up to 2,000 chars) | VERIFIED |
| T3 pricing: Fable 5.2 | 8 / 10 / 16 / 0.20 | $8 / $10 / $16 / $0.20 per MTok | same |
| T3 pricing: Fable 5.1 | 10 / 12.50 / 20 / 0.25 | $10 / $12.50 / $20 / $0.25 per MTok | same |
| T3 pricing: Fable 5 | 10 / 12.50 / 20 / 1 | $10 / $12.50 / $20 / $1 per MTok | same |
| T3 pricing: Opus 5.6, 5.5 | 4 / 5 / 8 / 0.20 | $4 / $5 / $8 / $0.20 per MTok | same |
| T3 pricing: Opus 5, 4.8, 4.7, 4.6, 4.5 | 5 / 6.25 / 10 / 0.50 | $5 / $6.25 / $10 / $0.50 per MTok | same |
| T3 pricing: Sonnet 5.6, 5.5 | 2 / 2.50 / 4 / 0.10 | $2 / $2.50 / $4 / $0.10 per MTok | same |
| T3 pricing: Sonnet 5 | 2 / 2.50 / 4 / 0.20 | $2 / $2.50 / $4 / $0.20 per MTok | same |
| T3 pricing: Sonnet 4.6, 4.5 | 3 / 3.75 / 6 / 0.30 | $3 / $3.75 / $6 / $0.30 per MTok | same |
| T3 pricing: Haiku 5.5 (<= 100k) | 0.10 / 0.125 / 0.20 / 0.01 | $0.10 / $0.125 / $0.20 / $0.01 per MTok | same |
| T3 pricing: Haiku 5.5 (> 100k) | 0.50 / 0.625 / 1 / 0.05 | $0.50 / $0.625 / $1 / $0.05 per MTok | same |
| T3 pricing: Haiku 4.5 | 1 / 1.25 / 2 / 0.10 | $1 / $1.25 / $2 / $0.10 per MTok | same |
| Disable built-in Artifact tool | Not in v0.2.0 plan | `"enableArtifact": false` in any settings file (deprecated `"disableArtifact": true`), `CLAUDE_CODE_DISABLE_ARTIFACT=1`, `/config` Artifacts toggle, or `Artifact` in `permissions.deny` | VERIFIED |
| Disable Claude in Chrome tools and instructions | Not in v0.2.0 plan | `"claudeInChromeDefaultEnabled": false` in `~/.claude.json` (not `settings.json`); `CLAUDE_CODE_ENABLE_CFC=0`; `--no-chrome`; `CLAUDE_CODE_DISABLE_CFC_PROMPT=1` omits prompt & skill while keeping tools; `deniedMcpServers` entry `claude-in-chrome` (managed) | VERIFIED |
| View context use by category | Not in v0.2.0 plan | `/context` (`/context all` in fullscreen mode expands per-item/per-file list) | VERIFIED |

## 1. Hooks

Source: https://code.claude.com/docs/en/hooks (read `2026-12-23` via `https://code.claude.com/docs/en/hooks.md`).

### `SessionEnd` input fields and `reason` values

- **Common input fields** (shared across events; not every event receives every optional field): `session_id`, `prompt_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `permission_mode`, `effort`, `model`, `context_window`, `hook_event_name`, plus `agent_id` and `agent_type` when in a subagent/teammate or with `--agent`.
- **Event-specific field**: `reason`.
- **Exact quote**:
  > "In addition to the [common input fields](#common-input-fields), SessionEnd hooks receive a `reason` field indicating why the session ended. See the [reason table](#sessionend) above for all values."
- **`reason` values** from the table:
  - `clear`: `Session cleared with /clear command`
  - `resume`: `Session switched via interactive /resume`
  - `logout`: `User logged out`
  - `prompt_input_exit`: `User exited while prompt input was visible`
  - `other`: `Other exit reasons`
  - `bypass_permissions_disabled`: `Removed in v2.1.234; Claude Code doesn't send it. Drop it from your SessionEnd matchers`

### `SessionEnd` time budget and plugin `timeout`

- **Default budget**: 1.5 seconds (applies on exit, `/clear`, or interactive `/resume`).
- **Per-hook `timeout` in settings files**: raises overall budget up to 60 seconds; hooks without their own `timeout` keep the default.
- **Plugin `timeout`**: does **not** raise the budget.
- **`CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS`**: overrides the budget in milliseconds (and since v2.1.268 also becomes the timeout for each hook without its own `timeout`).
- **Exact quotes**:
  > "SessionEnd hooks have a default timeout of 1.5 seconds. It applies when you exit, run `/clear`, or switch sessions with interactive `/resume`."
  > "The overall budget rises automatically to match the highest per-hook `timeout` in your settings files, up to 60 seconds. If you raise the budget this way, a hook without its own `timeout` still keeps the default. Timeouts set on plugin-provided hooks don't raise the budget."
  > "Before v2.1.268, `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` raised only the overall budget, and a hook without its own `timeout` was still canceled after 1.5 seconds."

### `PreCompact` input fields and `trigger` values

- **Event-specific fields**: `trigger` and `custom_instructions`.
- **`trigger` values**: `manual` (`/compact`), `auto` (auto-compact at the auto-compact window and idle compaction).
- **Exact quote**:
  > "In addition to the [common input fields](#common-input-fields), PreCompact hooks receive `trigger` and `custom_instructions`. For `manual`, `custom_instructions` contains what the user passes into `/compact` and is `null` when they pass nothing. For `auto`, `custom_instructions` is `null`."

### `PreCompact` stdout behavior

- **Exact quote**:
  > "When a PreCompact hook exits 0 and doesn't block, Claude Code uses its stdout as instructions for the compaction summary. Keep that stdout under 10,000 characters per hook. Claude Code cuts longer output at the cap and appends a marker."

### `SessionStart` `source` values

- **Values**: `"startup"`, `"resume"`, `"clear"`, `"compact"`, or `"fork"`.
- **Exact quote**:
  > "How the session started, with the same values as the [matcher](#sessionstart): `"startup"`, `"resume"`, `"clear"`, `"compact"`, or `"fork"`"
- **Extra fields on `"resume"` or `"fork"`** (v2.1.251+, when transcript has at least one Claude response): `seconds_since_last_response`, `context_tokens`, `prompt_cache_likely_expired`, `estimated_cache_write_usd`.

### `additionalContext` length limit

- **Limit**: 10,000 characters, measured per string.
- **Over the limit**: saved to a file in the session directory and replaced with the file path and a preview of up to the first 2,000 characters (except `PreCompact` stdout, which is truncated at the cap with a marker).
- **Exact quote**:
  > "A hook's `additionalContext`, `systemMessage`, and `initialUserMessage` strings, and its plain stdout, are capped at 10,000 characters:"
  > "**Over the limit**: except for [PreCompact stdout](#precompact-output), Claude Code saves the output to a file in the session directory. It replaces the output with the file path and a preview of up to the first 2,000 characters."

## 2. Prices

Source: https://platform.claude.com/docs/en/about-claude/pricing (read `2026-12-23` via `https://platform.claude.com/docs/en/about-claude/pricing.md`).
All prices are USD per million tokens (`MTok`).

| Plan row (T3) | Plan (In / 5m / 1h / Read) | Page (In / 5m / 1h / Read) | Status | Notes from page |
| --- | --- | --- | --- | --- |
| Fable 5.2 | 8 / 10 / 16 / 0.20 | $8 / $10 / $16 / $0.20 | same | Footnote 1: cache hits 0.025x base input |
| Fable 5.1 | 10 / 12.50 / 20 / 0.25 | $10 / $12.50 / $20 / $0.25 | same | Footnote 1: cache hits 0.025x base input |
| Fable 5 | 10 / 12.50 / 20 / 1 | $10 / $12.50 / $20 / $1 | same | Standard 0.1x cache hit multiplier |
| Opus 5.6, 5.5 | 4 / 5 / 8 / 0.20 | $4 / $5 / $8 / $0.20 (both) | same | Footnote 2: cache hits 0.05x base input |
| Opus 5, 4.8, 4.7, 4.6, 4.5 | 5 / 6.25 / 10 / 0.50 | $5 / $6.25 / $10 / $0.50 (all five) | same | Standard 0.1x cache hit multiplier |
| Sonnet 5.6, 5.5 | 2 / 2.50 / 4 / 0.10 | $2 / $2.50 / $4 / $0.10 (both) | same | Footnote 2: cache hits 0.05x base input |
| Sonnet 5 | 2 / 2.50 / 4 / 0.20 | $2 / $2.50 / $4 / $0.20 | same | Footnote 3: $2/$10 introductory pricing is now standard |
| Sonnet 4.6, 4.5 | 3 / 3.75 / 6 / 0.30 | $3 / $3.75 / $6 / $0.30 (both) | same | Sonnet 4.5 marked retired except on Amazon Bedrock (`bedrock-runtime`) |
| Haiku 5.5, prompt up to 100k | 0.10 / 0.125 / 0.20 / 0.01 | $0.10 / $0.125 / $0.20 / $0.01 | same | Prompt length counts all input tokens including cache reads and writes |
| Haiku 5.5, prompt over 100k | 0.50 / 0.625 / 1 / 0.05 | $0.50 / $0.625 / $1 / $0.05 | same | Per-request threshold including cache hits |
| Haiku 4.5 | 1 / 1.25 / 2 / 0.10 | $1 / $1.25 / $2 / $0.10 | same | Standard 0.1x cache hit multiplier |

Exact quotes for key notes:
- Sonnet 5 (footnote 3):
  > "The $2/$10 per million input/output token pricing for Claude Sonnet 5, announced at launch as introductory pricing through August 31, 2026, is now the standard price."
- Haiku 5.5 long-context threshold:
  > "A request’s prompt length counts all of its input tokens, including cache reads and cache writes. Each request is priced on its own: a request over the threshold pays the higher prices even when part of its prompt is a cache hit, and earlier requests keep the prices they were billed at."
- Additional models present on the pricing page but not listed in T3: Claude Mythos 5.2 / 5.1 / 5 (limited availability), Claude Opus 4.1 / 4 (retired), Claude Sonnet 4 (retired).

## 3. Startup context

All sources are official Claude Code docs, read `2026-12-23`.

### Built-in Artifact tool

- **Settings key**: `"enableArtifact": false` in any settings file (user, project `.claude/settings.json`, `.claude/settings.local.json`, managed, `--settings`). Honoring it in project/local settings requires v2.1.242+. No file can turn it back on.
- **Deprecated key**: `"disableArtifact": true` (`disableArtifact: false` is ignored).
- **Environment variable**: `CLAUDE_CODE_DISABLE_ARTIFACT=1`.
- **Interactive toggle**: `/config` **Artifacts** row (writes `"enableArtifact": false` to user settings).
- **Permission rule**: add `Artifact` to `permissions.deny`.
- **URLs**:
  - https://code.claude.com/docs/en/artifacts#disable-artifacts
  - https://code.claude.com/docs/en/settings-reference#enableartifact
  - https://code.claude.com/docs/en/settings-reference#disableartifact
  - https://code.claude.com/docs/en/env-vars
- **Exact quotes**:
  - `artifacts.md`:
    > "Once you turn artifacts off in a `--settings` file or with `CLAUDE_CODE_DISABLE_ARTIFACT`, or your administrator turns them off in managed settings, no settings file turns them back on."
  - `settings-reference.md` (`enableArtifact`):
    > "**Scope**: Any file. Every file can turn the tool off, and none can turn it back on."
  - `settings-reference.md` (`disableArtifact`):
    > "Deprecated, and replaced by `enableArtifact`. Claude Code still honors `disableArtifact: true` as equivalent to `enableArtifact: false`, and ignores `disableArtifact: false`."
  - `env-vars.md` (`CLAUDE_CODE_DISABLE_ARTIFACT`):
    > "Set to `1` to turn off the Artifact tool, which publishes session output as a private web page on claude.ai. Once you set it, no settings file turns the tool back on."

### Claude in Chrome tools and instructions

- **Global config key (`~/.claude.json`, NOT `settings.json`)**: `"claudeInChromeDefaultEnabled": false`.
  - Default is unset (Chrome integration is off, setup offers may still appear).
  - `false` keeps Chrome integration off at startup and stops offering to set it up (in VS Code, connects only when you type `@browser`).
  - Ignored in `settings.json`.
  - Per-session overrides: `--chrome` and `--no-chrome`.
- **Environment variable**: `CLAUDE_CODE_ENABLE_CFC=0` (starts CLI session with Chrome integration off; takes precedence over `claudeInChromeDefaultEnabled`; `--chrome` and `--no-chrome` override both).
- **Prompt/skill-only env var**: `CLAUDE_CODE_DISABLE_CFC_PROMPT=1` (v2.1.257+) keeps Chrome browser tools available while omitting the Chrome system prompt section and `/claude-in-chrome` bundled skill.
- **Managed/org block**: `deniedMcpServers` entry for `claude-in-chrome` (also skips the install prompt).
- **URLs**:
  - https://code.claude.com/docs/en/chrome#enable-chrome-by-default
  - https://code.claude.com/docs/en/settings-reference#claudeinchromedefaultenabled
  - https://code.claude.com/docs/en/env-vars
- **Exact quotes**:
  - `chrome.md`:
    > "Enabling Chrome by default increases context usage since the browser tools and their instructions stay loaded. If you notice increased context consumption, turn the setting off and connect only when needed, with `--chrome` in the CLI or by typing `@browser` in the VS Code prompt box."
  - `settings-reference.md` (`claudeInChromeDefaultEnabled`):
    > "`false`: interactive CLI sessions start with Chrome integration off, and Claude Code stops offering to set it up. Pass `--chrome` to turn it on for one interactive session. In the VS Code extension, a session connects when you type `@browser`, as when the key is unset"
    > "Claude Code ignores this key in `settings.json`."
  - `env-vars.md` (`CLAUDE_CODE_ENABLE_CFC`):
    > "Set to `1` to start a CLI session with Chrome integration on, or `0` to start with it off. Takes precedence over the `claudeInChromeDefaultEnabled` setting. The `--chrome` and `--no-chrome` flags take precedence over both."
  - `env-vars.md` (`CLAUDE_CODE_DISABLE_CFC_PROMPT`):
    > "Set to `1` to keep the Claude in Chrome browser tools available while omitting the Chrome section of the system prompt and the `/claude-in-chrome` bundled skill."

### Seeing context use by category

- **Command**: `/context` (and `/context all` in fullscreen mode to expand the per-item/per-file list).
- **URLs**:
  - https://code.claude.com/docs/en/context-window#check-your-own-session
  - https://code.claude.com/docs/en/commands
- **Exact quotes**:
  - `context-window.md`:
    > "To see your actual context usage at any point, run `/context` for a live breakdown by category with optimization suggestions, including which CLAUDE.md and auto memory files loaded. Run `/memory` to open and edit those files."
    > "In fullscreen mode, run `/context all` to see the per-file list."
  - `commands.md`:
    > "Visualize current context usage as a colored grid. Shows optimization suggestions for context-heavy tools, memory bloat, and capacity warnings."
