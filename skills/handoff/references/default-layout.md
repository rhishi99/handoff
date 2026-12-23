# Default layout format (`.handoff/`)

Create `<handoffDir>/logs/` if missing and note in the status report that you created it.

## 1. `<handoffDir>/CURRENT.md` (overwrite in place, max 25 lines)

Keep strictly at or under **25 lines**:

- **Live state:** branch/PR/deploy/test facts not inferable from `git log`.
- **Next:** the single concrete first action for the next session.
- **Running daemons:** omit if none; otherwise list PID, log path, and stop command.
- **Log:** link to `<handoffDir>/logs/YYYY-MM-DD.md`.

Example:

```markdown
# Current

- **Live state:** branch `feature/x` at `<short-sha>`, tests green as of 2026-12-19.
- **Next:** edit `src/app.js` to handle empty input, then run `node --test`.
- **Log:** `.handoff/logs/2026-12-19.md`
```

## 2. `<handoffDir>/logs/YYYY-MM-DD.md` (append `## <HH:MM>` entry)

Use absolute ISO date `YYYY-MM-DD`. If the file already exists, append a new `## <HH:MM>` section. Keep each entry under ~80 lines.

If `templatePath` is configured (`HANDOFF_TEMPLATE_PATH`, `CLAUDE_PLUGIN_OPTION_TEMPLATE_PATH`, project `.handoff/config.json`, or user config) and the file is readable, `skills/handoff/scripts/write-log.js` (via `loadLogTemplate` in `scripts/handoff-config.js`) uses that file's template instead of the default below. If the file is missing or unreadable, it falls back to this default template.

Required headings, in exact order:

1. **State** — facts a zero-context session cannot infer from code or `git log`.
2. **Done this session** — exact file path + what changed.
3. **Open** — unfinished work with paths, exact next edit, and what "done" looks like.
4. **Killed / abandoned** — stopped mid-flight items and why (`none` if empty — never omit).
5. **Failed attempts** — what was tried, why it failed, and what not to repeat (`none` if empty — never omit).
6. **Decisions** — choices and reasoning so the next session does not relitigate them.
7. **Next** — the single first action to take.

Default template:

```markdown
## <HH:MM>

### State
-

### Done this session
-

### Open
-

### Killed / abandoned
- none

### Failed attempts
- none

### Decisions
-

### Next
-
```

## Verification

Run `node skills/handoff/scripts/check-note.js <handoffDir>/CURRENT.md <handoffDir>/logs/YYYY-MM-DD.md` after writing.
