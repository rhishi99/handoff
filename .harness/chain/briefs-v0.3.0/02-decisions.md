Commit: feat: remember accepted and rejected learnings

Build section "T2 - Decisions are remembered" of `docs/plans/v0.3.0.md`, all of it, in `skills/learnings/scripts/learnings.js`.
If `skills/learnings/scripts/learnings.js` does not exist, change nothing and say so.
Most important: a rejected group never comes back; a broken `state.json` is never overwritten; rule text with a secret, a
second line or too much length is refused with a clear message and a non-zero exit code. Test each, and test the
before and after rates with fixed dates.
Add changelog lines under `## [Unreleased]`. Do not change the version.
