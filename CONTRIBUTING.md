# Contributing

Contributions are welcome. Keep changes small, focused, and in plain English.

## Requirements

- **Node.js >= 18**
- **CommonJS**, Node.js standard library only, **zero npm dependencies**
- **LF** line endings
- No personal paths, names, email addresses, or session IDs in any file

## Workflow

1. Write a failing test first for any new behaviour or bug fix.
2. Make the smallest change needed so the test passes. Never weaken or delete an existing test to make a change pass.
3. Keep tests isolated to temporary directories; never read or modify `~/.claude`.
4. Ensure hooks fail open (exit `0` with no output on internal errors).
5. Run the test suite and hygiene check before opening a pull request:

```sh
node --test
node scripts/hygiene.js
```
