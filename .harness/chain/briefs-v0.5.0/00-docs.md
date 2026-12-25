Model: gemini-4-hydrogen-high
Commit: docs: verify hook facts for Codex, Antigravity and Copilot

Research task, no code. Open the official pages in the web browser and write `.harness/chain/verified-agents.md` (this file is allowed;
it does not exist yet). For each fact give the URL, the date read, and a short exact quote. If you cannot open a page or find
the fact, write `NOT VERIFIED` and why. Never fill a gap from memory.

Pages to start from: Codex CLI https://learn.chatgpt.com/docs/hooks ; Antigravity https://antigravity.google/docs/hooks/ ;
Copilot CLI https://docs.github.com/en/copilot/reference/hooks-reference . Follow their links where needed.

For each of the three agents:
1. Hook file: exact paths for project and user level, exact JSON shape with one full example, the timeout field and its unit, whether
   a project hook needs trust or approval first, and any setting that must be on.
2. Every event name. For each: when it fires, all input fields, how the input arrives (stdin JSON or other), all output fields, and
   what each exit code does.
3. Which event and exact reply: shows a message to the user; adds text to the model's context; refuses a tool call with a reason.
4. Tool names as they appear in the input, and the input fields for shell, file read, file write or edit, patch and search tools.
5. How compaction and session end are reported, and whether the end hook is waited for.
6. Where the transcript path is given. What the docs say about its format, and where the token count or context size appears.
7. How the user starts an installed skill by name in a chat.
8. How a subagent and a run with no person present can be recognised.

Start the file with one table per agent: need, answer, status (`verified` or `NOT VERIFIED`).
Needs: warn, block, save at end, save before compaction, pointer at start, token count.
