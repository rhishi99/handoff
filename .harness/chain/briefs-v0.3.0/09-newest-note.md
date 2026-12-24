Model: gemini-4-hydrogen-high
Commit: fix: resume pointer finds same-day notes with a suffix

# Task: the obsidian layout must point to the newest note, including suffixed names

Today only `handoff-YYYY-MM-DD.md` is found. Real vaults also hold `handoff-2026-12-24b.md`, `handoff-2026-12-24e.md`
for later sessions on the same day, so the SessionStart pointer sends the user to an older note.

In `resolveCurrentPointer` (`skills/handoff/scripts/handoff-config.js`) accept `handoff-YYYY-MM-DD<suffix>.md`, where
suffix is empty or a single lowercase letter. Pick the latest date; on the same date pick the newest modification
time, and on equal times the later letter. Names with other text (`handoff-topic-2026-12-24.md`) stay ignored.
Check every other place that matches this name (auto-save, stale check, check-note, write-log, doctor) and make
them agree by sharing one helper. `write-log.js` keeps its current target name.
Tests: suffix newer, plain note edited later than the suffix, older date with newer time, ignored topic name,
equal times. Add a CHANGELOG line under `[0.3.0]` / Fixed and one line in `references/obsidian-layout.md`.
