# Obsidian layout format (`obsidian-memory/`)

Create `<handoffDir>/logs/` if missing and note in the status report that you created it.

## 1. `<handoffDir>/logs/handoff-YYYY-MM-DD.md`

Use absolute ISO date `YYYY-MM-DD`. If the file already exists, append a new `## <HH:MM>` section.
Same-day notes with a single lowercase letter suffix (`handoff-YYYY-MM-DDb.md`) are also recognized on resume and by `check-note.js` (latest date, then newest modification time, then later letter); `write-log.js` keeps writing `handoff-YYYY-MM-DD.md`.

If `templatePath` is configured (`HANDOFF_TEMPLATE_PATH`, `CLAUDE_PLUGIN_OPTION_TEMPLATE_PATH`, project `.handoff/config.json`, or user config) and the file is readable, `skills/handoff/scripts/write-log.js` (via `loadLogTemplate` in `scripts/handoff-config.js`) uses that file's template for the appended entry. If the file is missing or unreadable, it falls back to the default template below.

1. Rewrite the **`## Current`** block at the very top of the file (**<= 20 lines**, deleting stale lines) with live state, single next action, and any intentional running daemons.
2. Append the dated `## <HH:MM>` entry with the 7 required headings in exact order, using `[[wikilinks]]` for related vault notes:
   1. **State** — facts a zero-context session cannot infer from code or `git log`.
   2. **Done this session** — exact file path + what changed.
   3. **Open** — unfinished work with paths, exact next edit, and what "done" looks like.
   4. **Killed / abandoned** — stopped mid-flight items and why (`none` if empty — never omit).
   5. **Failed attempts** — what was tried, why it failed, and what not to repeat (`none` if empty — never omit).
   6. **Decisions** — choices and reasoning so the next session does not relitigate them.
   7. **Next** — the single first action to take.

Template:

```markdown
## Current
- **Live state:** branch `<name>` at `<short-sha>`, tests status as of YYYY-MM-DD.
- **Next:** single concrete first action.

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

## 2. `<handoffDir>/000-Index.md`

Update the pointer line in `000-Index.md`, matching that file's existing list format and linking to `[[handoff-YYYY-MM-DD]]`.

## Verification

Run `node skills/handoff/scripts/check-note.js <handoffDir>/logs/handoff-YYYY-MM-DD.md` after writing.

## Fresh session first step

Tell the next session to run `head -25` on the dated handoff note.
