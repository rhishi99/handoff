Commit: fix: learnings scan treats the empty-output marker as no output

Fix one defect in `skills/learnings/scripts/learnings.js`. `docs/plans/v0.3.0.md` section T1 is the specification:
`grep`, `rg`, `diff` or `test` with exit code 1 and no error text is an expected failure.

When a command prints nothing, the recorded tool result is not empty. It holds lines that Claude Code adds itself:

    Exit code 1


    (Bash returned no output)

`isExpectedFailure` reads that marker as error text, so a normal "no match" is counted as a repeated failure.
`(Bash completed with no output)` and a line starting `Shell cwd was reset to ` are added the same way.

Write a failing test first, then make `parseExitCode` leave these whole lines out of the remaining text. A line that
only contains one of these phrases inside other output must stay. A failure with real error text next to the marker is
still counted.

No new changelog line and no version change.
