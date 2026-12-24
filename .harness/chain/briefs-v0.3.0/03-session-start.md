Commit: feat: review reminder and approved rules at session start

Build section "T3 - Session start" of `docs/plans/v0.3.0.md`, all of it.
If `skills/learnings/scripts/learnings.js` does not exist, change nothing and say so.
Config keys go in every place `autoSave` appears: config script, schema, doctor and `docs/CONFIGURATION.md`. Project files
must not be able to set them; follow how existing user-only keys are handled.
Test: off by default; due, not due and never scanned; plugin and copied install wording; rules load without a handoff note;
rules load when `learnings` is false; nothing on `resume` and `fork`; a broken `state.json` leaves existing output unchanged.
Add changelog lines under `## [Unreleased]`. Do not change the version.
