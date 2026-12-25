# Agent Support

`handoff` ships hooks for **Claude Code**, **Codex CLI**, **Antigravity**, and **Copilot CLI**, using one shared decision engine and one config and auto-save location (`<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/`). Gemini CLI, Cursor, and OpenCode get the `skills/handoff/` skill only (hooks are out of scope).

> **Testing and transcript disclaimer:** The new adapters (`codex`, `antigravity`, and `copilot`) were tested with made-up input in automated tests, not in a real run of those agents. No agent's transcript format is promised to stay the same; when a token count cannot be read or is unknown, the guard emits no warning and never blocks.

## Feature table

Values are `yes`, `no`, or `not verified` based on each agent's official documentation and the adapter code in this repository.

| Agent | `--agent` name | Skill | Token warnings | Pause/block gate | Auto-save | Resume pointer | Learnings | Tested in real run | Official doc URL | Date checked |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | *(omit `--agent`)* | yes | yes | yes | yes | yes | yes | yes | https://code.claude.com/docs/en/skills / https://code.claude.com/docs/en/hooks | 2026-12-24 |
| Codex CLI | `codex` | yes | yes | yes | yes | yes | no | no | https://learn.chatgpt.com/docs/build-skills / https://learn.chatgpt.com/docs/hooks | 2026-12-25 |
| Antigravity | `antigravity` | yes | not verified | not verified | yes | yes | no | no | https://antigravity.google/docs/skills/ / https://antigravity.google/docs/hooks/ | 2026-12-25 |
| GitHub Copilot (Copilot CLI) | `copilot` | yes | not verified | not verified | yes | yes | no | no | https://docs.github.com/en/copilot/concepts/customizations/agent-skills / https://docs.github.com/en/copilot/reference/hooks-reference | 2026-12-25 |
| Gemini CLI | `gemini` | yes | no | no | no | no | no | no | https://geminicli.com/docs/cli/skills/ | 2026-12-19 |
| Cursor | `cursor` | yes | no | no | no | no | no | no | https://cursor.com/docs/context/skills (redirects to https://docs.grok.com/build/agents-window/skills) | 2026-12-19 |
| OpenCode | `opencode` | yes | no | no | no | no | no | no | https://opencode.ai/docs/skills | 2026-12-19 |

## Install locations

| Agent | Project skill location | Global skill location | Project hooks file (`--hooks --project`) | Global hooks file (`--hooks`) |
| --- | --- | --- | --- | --- |
| Claude Code | `.claude/skills/handoff/` | `~/.claude/skills/handoff/` | `.claude/settings.json` | `~/.claude/settings.json` |
| Codex CLI | `.agents/skills/handoff/` | `~/.agents/skills/handoff/` | `.codex/hooks.json` | `$CODEX_HOME/hooks.json` or `~/.codex/hooks.json` |
| Antigravity | `.agents/skills/handoff/` | `~/.gemini/config/skills/handoff/` | `.agents/hooks.json` | `~/.gemini/config/hooks.json` |
| Copilot CLI | `.github/skills/handoff/` | `~/.copilot/skills/handoff/` | `.github/hooks/handoff.json` | `$COPILOT_HOME/hooks/handoff.json` or `~/.copilot/hooks/handoff.json` |
| Gemini CLI | `.gemini/skills/handoff/` | `~/.gemini/skills/handoff/` | *(no adapter)* | *(no adapter)* |
| Cursor | `.cursor/skills/handoff/` | `~/.cursor/skills/handoff/` | *(no adapter)* | *(no adapter)* |
| OpenCode | `.opencode/skills/handoff/` | `~/.config/opencode/skills/handoff/` | *(no adapter)* | *(no adapter)* |

## Shared state and config

All agents share:
- **User config file:** `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/config.json`
- **Project config file:** `<projectRoot>/.handoff/config.json`
- **Handoff folder:** `<projectRoot>/.handoff/` (or `obsidian-memory/` / configured `handoffDir`)
- **Auto-save folder:** `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/auto/`

Session tracking files in the OS temp folder (`claude-handoff-state`) are prefixed with the agent name (`codex-`, `antigravity-`, `copilot-`).

## Notes and unverified behavior

- **Adapter test status:** Codex CLI, Antigravity, and Copilot CLI adapters are tested with made-up input only, not inside a real run of those agents.
- **Transcript stability:** No agent's transcript format is promised to stay the same. When `readTokens` cannot find a valid token count, it returns `null` (no warning and no block) and never guesses from file size.
- **Headless runs:** Claude Code marks them (`sdk*`). No other agent documents a hook field or environment variable for a non-interactive run. For Codex CLI, `codex exec` is recognised from the first line of the session file (`source` is `exec`, seen in local session files on 2026-12-25, not documented); such a run is never blocked and is not auto-saved. If that line changes, the run is treated as interactive. Antigravity (`agy -p`) and Copilot CLI (`copilot -p`) are not recognised.
- **Codex CLI hooks (`--agent codex --hooks`):** Registers `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, and `SessionEnd` in `hooks.json` (per https://learn.chatgpt.com/docs/hooks, checked 2026-12-25). Reads `event_msg` `token_count` (`last_token_usage.input_tokens`) and `compacted`/`context_compacted` lines from `transcript_path`; note that Codex docs explicitly state the transcript format is not a stable hook interface (`PostModelRequest` receives `token_usage` but is diagnostic only). Invoke the skill with `$handoff`. `SessionEnd` runs synchronously with a 1-second default timeout (3-second max). Hooks must be reviewed and trusted via `/hooks` before Codex runs them.
- **Antigravity hooks (`--agent antigravity --hooks`):** Uses `.agents/hooks.json` (project) or `~/.gemini/config/hooks.json` (global), per https://antigravity.google/docs/hooks/ (checked 2026-12-25). Token count in Antigravity is **not verified** (no hook payload reports it and `transcript.jsonl` format is undocumented), so `readTokens` returns `null` and never estimates from file size. Token warnings, the pause/block gate, and non-error warning messages do not run. Only the resume pointer (`SessionStart`) and auto-save (`Stop` plus `PostToolUse` on `write_file`/`edit_file`) work. `Stop` overwrites the same project auto-saved note instead of adding one per turn and never keeps the agent from stopping. No compaction (`PreCompact`) or `SessionEnd` hook exists in Antigravity. Tested with made-up input only — not yet tested inside a real Antigravity session.
- **Copilot CLI hooks (`--agent copilot --hooks`):** Uses `.github/hooks/handoff.json` (project) or `$COPILOT_HOME/hooks/handoff.json` / `~/.copilot/hooks/handoff.json` (global), per https://docs.github.com/en/copilot/reference/hooks-reference (checked 2026-12-25). Token count in Copilot CLI is **not verified** (no hook payload reports it and `events.jsonl` schema is undocumented), so `readTokens` returns `null` and never estimates from file size. Token warnings and the pause/block gate do not run (`PreToolUse` and `PostToolUse` are not registered; tool-input schemas for file-edit tools are not verified either). Only the resume pointer (`SessionStart`) and auto-save (`UserPromptSubmit` for recent prompts, saved on `PreCompact` and `SessionEnd`) work. On CLI quit, all `sessionEnd` hooks share a 1.5-second limit; on `/clear`, they dispatch in the background. `SessionStart` does not fire after compaction. Tested with made-up input only — not yet tested inside a real Copilot CLI session.
- **In-agent runtime discovery:** Copying files to each agent's documented project path is tested in `tests/agent-install.test.js`. Automatic skill triggering and slash-command invocation inside Codex CLI, Gemini CLI, Antigravity, Cursor, OpenCode, and GitHub Copilot are **not verified** in real runs.
- **Alternate compatible paths documented by vendors:**
  - Gemini CLI also reads `.agents/skills/` (project) and `~/.agents/skills/` (user).
  - Antigravity keeps backward compatibility for `.agent/skills/` and also reads `~/.agents/skills/`.
  - Cursor's official URL redirected to `https://docs.grok.com/build/agents-window/skills` on 2026-12-19; that page documents `.cursor/skills/` and `.agents/skills/` for Agents Window (`.agents/skills/` is shared with the Terminal UI).
  - OpenCode also reads `.claude/skills/` and `.agents/skills/` (project), and `~/.claude/skills/` and `~/.agents/skills/` (global).
  - GitHub Copilot also reads `.claude/skills/` and `.agents/skills/` (project), and `~/.agents/skills/` (personal).
- **Bundled helper scripts:** `SKILL.md`, `references/`, `scripts/check-note.js`, `scripts/write-log.js`, `scripts/loose-ends.js`, and `scripts/handoff-config.js` are all self-contained inside `skills/handoff/`, so standalone `--agent` installs include everything needed to run them.
- **Learnings skill (Claude Code only):** `skills/learnings/` omits frontmatter `name` so each install uses its directory name: `/handoff:learnings` in plugin installs and `/handoff-learnings` when copied to `skills/handoff-learnings/` by the Claude Code installer. Standalone `--agent` installs do not include it, and `learnings scan` reads Claude Code transcripts only. (If `handoff/lessons/state.json` already exists from Claude Code, `resume-pointer` still reads approved rules on `SessionStart` for other agents with a resume pointer.) Checked against https://code.claude.com/docs/en/skills on 2026-12-24.

## Usage

```sh
node scripts/install.js --agent <name>                        # install skill only to project root (cwd)
node scripts/install.js --agent <name> --hooks                # install skill and hooks globally
node scripts/install.js --agent <name> --hooks --project      # install skill and hooks in current project
node scripts/install.js --agent <name> --hooks --target <dir> # install skill and hooks relative to <dir>
node scripts/install.js --agent <name> --dry-run              # preview changes without writing
node scripts/install.js --agent <name> --hooks --uninstall    # remove skill, scripts, and our hook entries
node scripts/doctor.js --agent <name>                         # check installed skill, scripts, and hooks
```

Passing an unknown or unverified name to `--agent` exits non-zero and prints the valid names. Passing `--hooks` for an agent without a hook adapter (`gemini`, `cursor`, `opencode`) exits non-zero and prints the agents that have adapters (`codex`, `antigravity`, `copilot`).
