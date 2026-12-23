Commit: feat: auto-save a note when handoff was not run

Build section "T2 - Auto-save when `/handoff` was not run" of `docs/plans/v0.2.0.md`, all of it, including every listed
test. Read `.harness/chain/verified-docs.md` first if it exists. Where it proves the plan wrong about a hook, follow
the official docs and say so in your final lines.
Most important: secrets are redacted before text is cut; the real note is never modified; nothing is written inside the
project; the hook prints nothing and never fails the session.
Add changelog lines under the unreleased 0.2.0 heading.
