You are the implementer in an unattended run. Nobody can answer questions. Work only in the current directory.

Rules:
- Read `AGENTS.md`, `docs/plans/v0.5.0.md` and `.harness/chain/verified-agents.md` first. The task below is the specification.
- Node 18+, standard library only, CommonJS, zero dependencies. Match the style of the surrounding code.
- Write the failing test first, then the code. Never delete, skip or weaken an existing test. Change an existing
  assertion only when the task changes that behaviour.
- Tests use temporary directories and set `CLAUDE_CONFIG_DIR`. Never read or write the real `~/.claude`, `~/.codex`, `~/.gemini` or `~/.copilot`.
- Hooks fail open: on any internal error exit 0 with no output.
- No personal paths, names, emails or session ids in any file.
- Do not commit, stage, switch branch, stash, push, publish, or change git config. Leave changes in the working tree;
  the runner tests and commits them.
- Do not edit `AGENTS.md`, `docs/PLAN.md`, `docs/plans/`, or `.harness/`, unless the task names a file there.
- Run the targeted test files while you work, then `node --test` once and `node scripts/hygiene.js` once at the end.
- Plain English in docs and messages. Do not claim a result you did not see.
- Do only this task. End with at most 10 lines: what changed, test result, anything you could not do.
