Model: gemini-helium-high
Commit: refactor: hook decisions can be called without Claude Code input

# Task: split decisions from input and output

Prepare for `hooks/agent-hook.js` (next task). Do not add any agent yet.

- `hooks/session-length-guard.js`: move the body of `main()` into one exported function that takes an event (the shape in the plan), the
  environment, a token reader, a skill command and a state prefix, and returns
  `{ systemMessage, context, deny }` or `null`. `main()` parses Claude Code input, calls it, and prints Claude Code output.
- `hooks/resume-pointer.js` and `hooks/auto-save.js`: the same split. The auto-save summary takes a parsed list of requests, edited
  files and last reply, so that another transcript format can supply it.
- Keep the files where they are. No new class, no plugin system, no config key.
- Claude Code behaviour must not change by one byte: same output, state files, exit codes and messages.

First write tests that record the exact current stdout for: warn, wrap, block notice, denied tool, allowed tool, override, warn-only
mode, custom messages, plugin and copied command names, resume pointer with and without a stale note, and auto-save.
They must pass before the refactor and after it, unchanged.
