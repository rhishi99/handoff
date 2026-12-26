Model: gemini-helium-high
Commit: feat: Copilot CLI support for the handoff hooks

# Task: `hooks/agents/copilot.js` and its install entry

Same contract as Codex. Use only events, fields and paths marked `verified` in `.harness/chain/verified-agents.md`.

- Tool calls and session start may use a different reply shape for each event: follow the verified docs for each one. If a warning can
  only be shown after a tool call, do that. The transcript path may be missing in some events: then do nothing in that event.
- If the token count is `NOT VERIFIED`, `readTokens` returns `null` and only the pointer and auto-save work. Say that in
  `docs/AGENT-SUPPORT.md`. Do not estimate.
- Add the install and doctor entries, and tests like the Codex ones for everything supported.
- Change shared code only if more than one agent needs it, and keep the other agents' tests unchanged.
