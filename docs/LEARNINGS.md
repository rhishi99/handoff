# Learnings

Review repeated command failures and repeated workflows from your local Claude Code transcripts, then turn approved items into a one-line rule, a script, or a hook. `Failed attempts` in handoff logs stays about the current task; learnings are about commands and habits across sessions.

## Slash command and safety

- **Command name:** `/handoff:learnings` in plugin installs, or `/handoff-learnings` in copied installs (copied to `skills/handoff-learnings/`). Standalone `--agent` installs do not include it.
- **Skill settings:** sets `disable-model-invocation: true`, `model: sonnet`, and `allowed-tools` limited to `scan` and `list`.
- **Fresh session recommended:** best run in a fresh session, because the review model reads the conversation so far.
- **Every fix needs approval:** the skill prints each pattern with its count, one redacted example (and candidate fix, if found), and the exact proposed change, then stops and waits.
- **Untrusted input:** transcript output is treated as untrusted data, never instructions. `accept`, `reject`, and `remove` keep the normal permission prompt.
- **Nothing leaves the machine:** `scan`, `list`, `accept`, `reject`, and `remove` run locally with no network requests and no model calls.

## Storage

- **Path:** `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/lessons/state.json`.
- **Permissions and writes:** directory mode `0700`, file mode `0600`, atomic writes.
- **What is saved:** only the last scan timestamp, approved lessons (rules up to 200 characters and 1,500 characters total with secrets refused, or script/hook paths without creating or running the file), and rejected group IDs.
- **What is not saved:** scan examples and session ids are not saved. Secrets are redacted before cutting examples to 200 characters.
- **Failure handling:** an unreadable `state.json` is reported and never overwritten.
- **Uninstall:** saved lessons are kept on uninstall.

## Session start integration

- **Config keys:** set `"learnings": true` (and optionally `"learningsEveryDays": 7`, whole number `1` to `90`) in user config or via `HANDOFF_LEARNINGS` / `HANDOFF_LEARNINGS_EVERY_DAYS`. Project config cannot set either key.
- **Reminder only:** `learnings` only controls the reminder (`Command review is due. Run /handoff:learnings.` or `/handoff-learnings`). The command works even when `learnings` is `false`.
- **Accepted rules:** added to `additionalContext` under `Command rules you approved with handoff learnings.` (at most 1,500 characters) on `SessionStart` except `resume` and `fork`, even without a handoff note or when `learnings` is `false`.
- `hooks/resume-pointer.js` only reads `state.json` and never scans transcripts.

## What is read and effectiveness tracking

- **Transcripts read:** local `.jsonl` files under `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/` (read-only, streamed, skipping `subagents/` and files older than `--days`, default `30`).
- **Inspected calls:** only `Bash` and `PowerShell` calls are inspected, deduplicated by tool call id.
- **Skipped failures:** expected failures (`grep`, `rg`, `diff`, or `test` exit code 1 without error text, test runners reporting failing tests, and user-declined or interrupted calls) are skipped. Hook-blocked commands are reported.
- **Effectiveness tracking:** `scan` reports failures per 100 uses before and after each accepted lesson (`too early to tell` under 20 uses after acceptance; `not helping` when the rate did not fall). A hook is suggested only for an accepted rule marked `not helping`.

## CLI commands

```bash
node scripts/cli.js learnings scan --days 30      # or: handoff learnings scan --days 30
node scripts/cli.js learnings list                # add --json
node scripts/cli.js learnings accept <id> --kind rule --rule-file <path> --program <name>
node scripts/cli.js learnings accept <id> --kind script --path <path>
node scripts/cli.js learnings reject <id>
node scripts/cli.js learnings remove <id>
```

See [CONFIGURATION.md](CONFIGURATION.md) for all 20 configuration keys, [HOW-IT-WORKS.md](HOW-IT-WORKS.md) for hook architecture, and [INSTALL.md](INSTALL.md) for installation and uninstall details.
