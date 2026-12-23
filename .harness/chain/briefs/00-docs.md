Commit: docs: verify hook, pricing and context facts for v0.2.0

Research task, no code. Read the official pages on the web and write `.harness/chain/verified-docs.md` (this file is
allowed). For each fact give the URL, the date read, and a short exact quote. If you cannot open a page or find the
fact, write `NOT VERIFIED` and why. Never fill a gap from memory.

1. Hooks, https://code.claude.com/docs/en/hooks : `SessionEnd` and `PreCompact` input fields and reason or trigger
   values; the total `SessionEnd` time budget and whether a plugin `timeout` raises it; what `PreCompact` stdout does;
   the `SessionStart` `source` values, and the length limit on `additionalContext`.
2. Prices, https://platform.claude.com/docs/en/about-claude/pricing : check every row of the table in T3 of
   `docs/plans/v0.2.0.md`. List each row as `same` or `different` with the page value.
3. Startup context, official Claude Code docs only: the documented settings that stop the built-in artifact tools and
   the Claude in Chrome tools and instructions from loading in every session, and how to see context use by category.

Start the file with a table: fact, plan says, page says, status.
