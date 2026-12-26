Model: gemini-helium-high
Commit: feat: Antigravity support for the handoff hooks

# Task: `hooks/agents/antigravity.js` and its install entry

Same contract as Codex. Use only events, fields and paths marked `verified` in `.harness/chain/verified-agents.md`.

- There may be no session end or compaction event. If a stop event exists, save there: overwrite the same session's auto-saved note
  instead of adding one per turn, and never keep the agent from stopping.
- If the token count is `NOT VERIFIED`, `readTokens` returns `null` and only the pointer and auto-save work. Say that in
  `docs/AGENT-SUPPORT.md`. Do not estimate.
- Add the install and doctor entries, and tests like the Codex ones for everything supported.
- Change shared code only if both agents need it, and keep the Codex and Claude Code tests unchanged.
