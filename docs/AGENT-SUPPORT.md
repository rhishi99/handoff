# Agent Support

**Token warnings and the gate work in Claude Code only** (along with auto-save and Learnings). No test in this repository proves that `session-length-guard.js`, `resume-pointer.js`, or `auto-save.js` works in any other coding agent.

For all other verified agents listed below, `node scripts/install.js --agent <name>` installs only the `skills/handoff/` bundle into the agent's documented project-level skill directory.

## Support matrix

| Agent | `--agent` name | Project skill location | Global skill location (reference) | Token guard works? | Official doc URL | Date checked |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | *(omit `--agent`)* | `.claude/skills/handoff/` | `~/.claude/skills/handoff/` | Yes (hooks + skill) | https://code.claude.com/docs/en/skills (hooks: https://docs.anthropic.com/en/docs/claude-code/hooks -> https://code.claude.com/docs/en/hooks) | 2026-12-19 |
| Codex CLI | `codex` | `.agents/skills/handoff/` | `~/.agents/skills/handoff/` | No (Claude Code only) | https://developers.openai.com/codex/skills (redirects to https://learn.chatgpt.com/docs/build-skills) | 2026-12-19 |
| Gemini CLI | `gemini` | `.gemini/skills/handoff/` | `~/.gemini/skills/handoff/` | No (Claude Code only) | https://geminicli.com/docs/cli/skills/ | 2026-12-19 |
| Antigravity | `antigravity` | `.agents/skills/handoff/` | `~/.gemini/config/skills/handoff/` | No (Claude Code only) | https://antigravity.google/docs/skills/ | 2026-12-19 |
| Cursor | `cursor` | `.cursor/skills/handoff/` | `~/.cursor/skills/handoff/` | No (Claude Code only) | https://cursor.com/docs/context/skills (redirects to https://docs.grok.com/build/agents-window/skills) | 2026-12-19 |
| OpenCode | `opencode` | `.opencode/skills/handoff/` | `~/.config/opencode/skills/handoff/` | No (Claude Code only) | https://opencode.ai/docs/skills | 2026-12-19 |
| GitHub Copilot | `copilot` | `.github/skills/handoff/` | `~/.copilot/skills/handoff/` | No (Claude Code only) | https://docs.github.com/en/copilot/concepts/customizations/agent-skills | 2026-12-19 |

## Notes and unverified behavior

- **Token warnings and gate:** Supported in Claude Code only. Other agents are **not verified** for hook events or blocking gates.
- **Antigravity hooks (`--agent antigravity --hooks`):** Uses `.agents/hooks.json` (project) or `~/.gemini/config/hooks.json` (global), per https://antigravity.google/docs/hooks/. Token count in Antigravity is **not verified** (no hook payload reports it and `transcript.jsonl` format is undocumented), so `readTokens` returns `null` and never estimates from file size. Token warnings, the pause/block gate, and non-error warning messages do not run. Only the resume pointer (`SessionStart`) and auto-save (`Stop` plus `PostToolUse` on `write_file`/`edit_file`) work. `Stop` overwrites the same project auto-saved note instead of adding one per turn and never keeps the agent from stopping. No compaction (`PreCompact`) or `SessionEnd` hook exists in Antigravity. Tested with synthetic hook payloads only — not yet tested inside a real Antigravity session.
- **Copilot CLI hooks (`--agent copilot --hooks`):** Uses `.github/hooks/handoff.json` (project) or `$COPILOT_HOME/hooks/handoff.json` / `~/.copilot/hooks/handoff.json` (global), per https://docs.github.com/en/copilot/reference/hooks-reference. Token count in Copilot CLI is **not verified** (no hook payload reports it and `events.jsonl` schema is undocumented), so `readTokens` returns `null` and never estimates from file size. Token warnings and the pause/block gate do not run (`PreToolUse` and `PostToolUse` are not registered; tool-input schemas for file-edit tools are not verified either). Only the resume pointer (`SessionStart`) and auto-save (`UserPromptSubmit` for recent prompts, saved on `PreCompact` and `SessionEnd`) work. On CLI quit, all `sessionEnd` hooks share a 1.5-second limit; on `/clear`, they dispatch in the background. `SessionStart` does not fire after compaction. Tested with synthetic hook payloads only — not yet tested inside a real Copilot CLI session.
- **In-agent runtime discovery:** Copying files to each agent's documented project path is tested in `tests/agent-install.test.js`. Automatic skill triggering and slash-command invocation inside Codex CLI, Gemini CLI, Antigravity, Cursor, OpenCode, and GitHub Copilot are **not verified** by automated tests in this repository.
- **Alternate compatible paths documented by vendors:**
  - Gemini CLI also reads `.agents/skills/` (project) and `~/.agents/skills/` (user).
  - Antigravity keeps backward compatibility for `.agent/skills/` and also reads `~/.agents/skills/`.
  - Cursor's official URL redirected to `https://docs.grok.com/build/agents-window/skills` on 2026-12-19; that page documents `.cursor/skills/` and `.agents/skills/` for Agents Window (`.agents/skills/` is shared with the Terminal UI).
  - OpenCode also reads `.claude/skills/` and `.agents/skills/` (project), and `~/.claude/skills/` and `~/.agents/skills/` (global).
  - GitHub Copilot also reads `.claude/skills/` and `.agents/skills/` (project), and `~/.agents/skills/` (personal).
- **Bundled helper scripts:** `SKILL.md`, `references/`, `scripts/check-note.js`, `scripts/write-log.js`, and `scripts/handoff-config.js` are all self-contained inside `skills/handoff/`, so standalone `--agent` installs include everything needed to run `write-log.js` and `check-note.js`.
- **Learnings skill (Claude Code only):** `skills/learnings/` omits frontmatter `name` so each install uses its directory name: `/handoff:learnings` in plugin installs and `/handoff-learnings` when copied to `skills/handoff-learnings/` by the Claude Code installer. Standalone `--agent` installs do not include it. It uses `${CLAUDE_SKILL_DIR}` (works in both plugin and copied installs), `disable-model-invocation: true`, `model: sonnet`, and `allowed-tools` limited to `scan` and `list` per https://code.claude.com/docs/en/skills (checked 2026-12-24).

## Usage

```sh
node scripts/install.js --agent <name>                  # install skill to project root (cwd)
node scripts/install.js --agent <name> --target <dir>   # install skill relative to <dir>
node scripts/install.js --agent <name> --dry-run        # preview changes without writing
node scripts/install.js --agent <name> --uninstall      # remove the installed handoff skill
```

Passing an unknown or unverified name to `--agent` exits non-zero and prints the valid names.
