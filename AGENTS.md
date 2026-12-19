# Agent guide

- Read `docs/PLAN.md` first. It wins over any other note.
- Node 18 or newer, standard library only, CommonJS, zero dependencies.
- Write the failing test first. Run `node --test`. Never weaken a test to make it pass.
- Tests use temporary directories and never touch the real `~/.claude`.
- Hooks fail open: an internal error exits 0 with no output.
- No personal paths, names, emails or session ids in any file.
- Check vendor docs before relying on a hook event, manifest field or install path. Cite the URL.

## Who does the work

Work runs through the harness in `.harness/`. Claude is banned from every role.

| Work | Model |
| --- | --- |
| Light | OpenCode DeepSeek Flash (free) |
| Standard | Gemini Hydrogen through agy |
| Complex | Gemini Helium through agy |
| Review | Codex, then a free OpenCode model; always a different family from the author |
