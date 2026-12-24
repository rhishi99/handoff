Commit: feat: learnings scan finds repeated command failures

Build section "T1 - `handoff learnings scan` finds the patterns" of `docs/plans/v0.3.0.md`, all of it.
Read `scripts/stats.js` first: it already walks and streams transcripts and removes duplicates. Follow its approach.
`skills/learnings/` must work when copied to `<claude dir>/skills/handoff-learnings/` with `skills/handoff/` beside it, and
must not need `scripts/`. Do not write a SKILL.md yet.
Tests build small fake transcripts in a temporary directory. Cover: 3 failures in 2 sessions reported and 3 in one session
not; the same tool call id in two files counted once; every expected-failure rule; a blocked command reported; a secret
that crosses the 200 character cut is still redacted; a repeated sequence; a bad line and an empty directory.
Add changelog lines under `## [Unreleased]`. Do not change the version.
