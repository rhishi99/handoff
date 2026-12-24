# Security Policy

## Scope and Threat Model

`session-length-guard` is a **cost guard, not a security sandbox**. It is designed to help prevent runaway token usage in Claude Code sessions, not to enforce security boundaries or isolate untrusted code.

- Hooks fail open (exit `0` with no stdout) on internal errors so a hook issue never locks you out of a session.
- Project-level `.handoff/config.json` files are prevented from setting `learnings`, `learningsEveryDays`, `extraShell`, or `gate.allowTools`, or escaping the project root via `handoffDir` or `templatePath`.

## Reporting a Vulnerability

Please report security issues using **GitHub private vulnerability reporting** on this repository's **Security** tab (`Advisories -> Report a vulnerability`).

Do not open a public issue or send vulnerability reports by email.
