---
name: handoff
description: End-of-session handoff — settle or record in-flight work, write a concise resume file and dated log, then prompt a fresh session. Use when the user runs /handoff, asks to hand off or wrap up a session, or when session-length-guard warns or blocks.
---

# /handoff

Cold-cache restarts beat marathon sessions: every turn in a long session re-reads the entire cached prefix. This skill turns the restart into one repeatable step.

## Step 0 — Resolve project & skip empty sessions

Resolve the project root as `CLAUDE_PROJECT_DIR` or the directory the session started in (never a `cd` subdirectory).

Read `<root>/.handoff/config.json` if present, then resolve layout and target directory in the same order as `hooks/handoff-config.js`:

1. **Layout:** `HANDOFF_LAYOUT` (`default` | `obsidian`) -> `config.json` `layout` -> auto-detect (`obsidian` if `<root>/obsidian-memory/` exists, else `default`).
2. **Target directory:** `HANDOFF_DIR` (non-empty) -> `config.json` `handoffDir` (non-empty) -> `obsidian-memory/` (if `obsidian`) or `.handoff/` (if `default`).

If there is genuinely nothing to hand off (no work done, nothing running, nothing decided), say so plainly and write nothing.

## Step 1 — Settle or record in-flight work (hard precondition)

Inspect everything that could still be running or half-done:

- **Transient work (finish or stop):** active subagents, one-off background shell jobs, half-written files (save or discard), and stale lock/PID files created by this session.
- **Intentional long-running daemons (record explicitly):** dev servers, watchers, or detached processes the user wants kept alive. Record each daemon's PID/identifier, log path, and stop command in the handoff state — never leave them undocumented.
- **Killed / abandoned work:** anything stopped mid-flight must be recorded under `Killed / abandoned` with the reason — never silently dropped.

Do not proceed to Step 2 until transient work is clean.

## Step 2 — Write handoff state

Prefer the `Write` tool (or `Edit` when appending to an existing file) over shell redirects (`>`, `>>`, `cat <<EOF`).

### Default layout (`.handoff/`)

Create `.handoff/logs/` if missing and note that you created it.

1. **Overwrite `.handoff/CURRENT.md` in place** (maximum **25 lines**):
   - **Live state:** branch/PR/deploy/test facts not inferable from `git log`.
   - **Next:** the single concrete first action for the next session.
   - **Running daemons:** omit if none; otherwise list PID, log path, and stop command.
   - **Log:** link to `.handoff/logs/YYYY-MM-DD.md`.

2. **Append to `.handoff/logs/YYYY-MM-DD.md`** (use absolute ISO date `YYYY-MM-DD`; if today's file already exists, append a new `## <HH:MM>` section; keep each entry under ~80 lines) with these headings in order:
   - **State** — facts a zero-context session cannot infer from code or `git log`.
   - **Done this session** — exact file path + what changed.
   - **Open** — unfinished work with paths, exact next edit, and what "done" looks like.
   - **Killed / abandoned** — stopped mid-flight items and why (`none` if empty — never omit).
   - **Decisions** — choices and reasoning so the next session does not relitigate them.
   - **Next** — the single first action to take.

### Obsidian layout (`obsidian-memory/` auto-detected)

1. Write `obsidian-memory/logs/handoff-YYYY-MM-DD.md` (create `obsidian-memory/logs/` if missing; append `## <HH:MM>` if today's file already exists).
2. Rewrite the **`## Current`** block at the very top of that file (**<= 20 lines**, deleting stale lines) with live state, single next action, and any intentional running daemons.
3. Include the same 6 required sections (`State`, `Done this session`, `Open`, `Killed / abandoned`, `Decisions`, `Next`), using `[[wikilinks]]` for related vault notes.
4. Update the pointer line in `obsidian-memory/000-Index.md`, matching that file's existing list format.

### Writing rules (both layouts)

- Prefer the `Write` tool (or `Edit` when appending) over shell redirects (`>`, `>>`, `cat <<EOF`).
- Zero-context reader: never use "as discussed", "the file we edited", or ambiguous pronouns — name exact file paths.
- Use absolute ISO dates (`YYYY-MM-DD`), never "today" or "yesterday".
- Link to code, commits, or existing docs instead of restating them.

## Step 3 — Plain status report

State plainly:

1. Full path(s) written (and any newly created directories).
2. Tell the user to start a fresh session.
3. Give the exact first step for the fresh session:
   - Default layout: read `.handoff/CURRENT.md`.
   - Obsidian layout: run `head -25` on the dated handoff note.

Do not recap the work in chat — the handoff file already has it.
