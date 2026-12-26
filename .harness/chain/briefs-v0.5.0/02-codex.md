Model: gemini-helium-high
Commit: feat: token warnings, pause, auto-save and pointer for Codex CLI

# Task: `hooks/agent-hook.js` and `hooks/agents/codex.js`

Build the entry and the Codex file exactly as the plan describes. Use only events and reply fields that
`.harness/chain/verified-agents.md` marks `verified`. Leave out what is not, and say so in your final lines.

- Unknown agent name, bad JSON, missing file or any error: exit 0 with no output. The agent name comes from a fixed list, never a path.
- Tokens: read the transcript backwards like `lastContextTokens` (share the code). Use the last `event_msg` line whose `payload.type` is
  `token_count` with a non-null `info`: `info.last_token_usage.input_tokens`. In Codex, `cached_input_tokens` is part of
  `input_tokens`, so do not add it. A compaction line after it means 0; check for both `"type":"compacted"` and
  `payload.type` `context_compacted`. `total_token_usage` adds up the whole session: never use it.
  Codex says this format can change, so any surprise means `null`.
- Real shape: `{"timestamp":"...","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{...},
  "last_token_usage":{"input_tokens":111655,"cached_input_tokens":109459,"output_tokens":760,"total_tokens":112415},
  "model_context_window":258400}}}`. The first line of the file is `session_meta`.
- Gate: the rules in the plan, including the patch rules and the read-only shell commands. Paths in a patch may be relative to `cwd`.
  Windows and POSIX paths both work.
- The refusal message names the commands that work in that agent, and `override length` works as in Claude Code.
- Auto-save: take the user's requests, edited files and last reply from the Codex transcript, with the same redaction and limits. Ignore
  text that Codex adds itself, such as environment and instruction blocks.
- Add `hooks/agents/` to the package if `package.json` needs it.

Tests use made-up transcripts. Cover: each threshold once, re-arming after compaction, cached tokens not counted twice, huge
`total_token_usage` ignored, broken and empty transcripts, inherited `CLAUDE_*` variables ignored, a run with no person never blocked,
patches that add, update, delete and move, a patch mixing an allowed and a refused file, `..` in a patch path, a command that chains a
read with something else, and secrets removed from the saved note.
