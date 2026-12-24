Commit: fix: v0.3.0 review findings in learnings scan and plugin options

Fix the five review findings below in `skills/learnings/scripts/learnings.js` and `.claude-plugin/plugin.json`.
One failing test per finding first. `docs/plans/v0.3.0.md` sections T1 to T3 are the specification.

1. A leading directory change hides the real program. `cd /x && grep -n foo a.js` is reported as program `cd`, so
   `grep` exit 1 is counted as a failure, `cd /x && npm test` with failing tests is reported, and repeated sequences made
   of `cd ... && <command>` are dropped as trivial. Skip any leading `cd`, `pushd` or `Set-Location` segments that end in
   `&&`, `;` or a newline (quoted directories included) before taking the program, the command shape, the test-runner
   check and the trivial check. A command that is only a directory change stays `cd`.
2. A test run whose failing output contains words such as "blocked by" is reported as a blocked command. An expected
   failure must be left out even when the output also matches the blocked pattern. A real hook block, with no test
   runner output and no plain exit code 1, is still reported.
3. `--days` only filters files by modification time. Leave out calls whose own timestamp is older than the window.
4. Plugin users cannot set the new options: `.claude-plugin/plugin.json` has no `userConfig` entries `learnings`
   (boolean, default false) and `learnings_every_days` (number, default 7). Add them in the style of the others, and a
   test that every `pluginOption` in `handoff-config.js` has a matching `userConfig` entry, unless one was already
   missing on purpose.
5. The scan keeps the full text of every tool result in memory, including file reads. Keep the text only for results
   with `is_error: true`; nothing else reads it.

Add one changelog line under the 0.3.0 entry for what a user would notice. Do not change the version.
