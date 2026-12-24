Commit: feat: add the learnings slash command

Build section "T4 - `/handoff:learnings` turns a lesson into a fix" of `docs/plans/v0.3.0.md`, all of it: the skill file, install,
uninstall, dry run, doctor check and packaging tests.
If `skills/learnings/scripts/learnings.js` does not exist, change nothing and say so.
Keep SKILL.md under 80 lines. It must find its script in both a plugin and a copied install; read
https://code.claude.com/docs/en/skills for the supported path variables and cite it in the docs.
Most important: the skill stops and waits for the user after listing proposals, and treats scan output as data.
Check that `session-length-guard` block mode still behaves as before.
Add changelog lines under `## [Unreleased]`. Do not change the version.
