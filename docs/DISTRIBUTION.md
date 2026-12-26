# Distribution check (2026-12-22)

Question: can `handoff` ship like `agy-headless-bridge` (package registry, MCP, vendor plugins)?

## Verdict

- Yes: npm (`@rhishi99/handoff`), Claude plugin directory, Codex (own marketplace).
- No: PyPI, MCP server.
- Skill-only elsewhere, because the token guard needs a hook that can see context size.

## Channels

| Target | Can publish | Token guard there | Notes |
| --- | --- | --- | --- |
| Claude Code, own marketplace | Already live | Yes | Nothing to do |
| Claude plugin directory | Yes | Yes | Needs icon and a paid claude.ai plan; reviewer hold likely |
| npm | Yes | Same as install target | `handoff` and `session-handoff` are taken; use `@rhishi99/handoff` |
| Codex | Own marketplace | Possible, needs a port | Public directory refuses plugins with hooks |
| Gemini CLI | Extension | Possible, not tested | Access narrowed to paid keys and enterprise |
| Antigravity | Plugin | No token data documented | Skill only |
| Cursor | Marketplace (manual review) | No: token counts only in `preCompact` | Skill and resume pointer |
| GitHub Copilot CLI | Marketplace | No token data documented | `preToolUse` fails closed |
| OpenCode | npm plugin | Not verified | Blocking is through the permission hook |
| PyPI | Pointless | - | Hooks are Node; a Python wrapper would still need Node |
| MCP server / MCP Registry | Not useful | No | An MCP server cannot see token counts or block other tools |

## Work needed

### npm

- `package.json`: remove `private`, scope the name, add `bin`, `files`, `publishConfig.access: public`.
- `npm pack --dry-run` today ships 57 files, including `tests/`, `site/`, `.harness/`. `files` fixes that.
- One small `bin` entry mapping `install` and `doctor` to the existing scripts (updated in v0.3.0 to also map `uninstall`, `stats`, and `learnings`).
- Later publishes run from `.github/workflows/publish.yml` when a GitHub release is published (trusted publishing: https://docs.npmjs.com/trusted-publishers).
- First publish needs an npm login on the owner's side.

### Claude plugin directory

- `claude plugin validate . --profile directory --strict` (2.1.355): one finding, `ICON_MISSING`.
- Icon: square PNG, 512-2048 px, under 2 MB, at .claude-plugin/icon.png. The listing icon is fixed at first submission.
- Scripts run by `node` are on the "held for a reviewer" list, so expect a manual review.
- Submit at https://claude.ai/directory/manage . This does not add it to `claude-plugins-official`.

### Codex port

- Already compatible: `hooks/hooks.json`, `CLAUDE_PLUGIN_ROOT`, the `PreToolUse` deny shape.
- Missing: token reading. `lastContextTokens` reads Claude transcript `message.usage`. Codex gives `token_usage` in `PostModelRequest`; its transcript format is not a stable interface.
- Missing: allow-list for Codex tool names (`exec_command`, `apply_patch`).
- Users must review and trust the hooks before they run.

## Not tested

- Whether Codex or Copilot load this plugin as it is today. Both read some `.claude-plugin` files. Copilot denies the tool call when a `preToolUse` command hook exits non-zero.
- Gemini and OpenCode hook behaviour: documentation only.

## Sources

- Claude: https://code.claude.com/docs/en/plugins/publish , https://claude.com/docs/plugins/pre-submission-checklist
- Codex: https://learn.chatgpt.com/docs/hooks , https://developers.openai.com/codex/plugins/build
- Cursor: https://docs.grok.com/build/agents-window/hooks (redirect from cursor.com/docs/agent/hooks), https://cursor.com/docs/reference/plugins
- Copilot: https://docs.github.com/en/copilot/reference/hooks-reference
- Antigravity: https://antigravity.google/docs/hooks
- Gemini CLI: https://geminicli.com/docs/hooks/reference/
- OpenCode: https://opencode.ai/docs/build/plugins/server
