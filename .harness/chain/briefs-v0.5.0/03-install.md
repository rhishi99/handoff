Model: gemini-helium-high
Commit: feat: installer and doctor handle hooks for other agents

# Task: `--hooks` in `scripts/install.js`, and `doctor --agent`

Build the Install section of the plan, for Codex only, with a table so that the next two tasks add one entry each.

- The copied folder must keep the relative paths that the scripts `require`, and must let `/handoff` helper scripts pass the gate from the
  place where the skill is installed. Test it by running the installed hook, not only by checking that files exist.
- Merge by our own script path. Match only our own handlers, even when they share a group with other hooks. Installing twice changes nothing.
- Absolute path to the script in the hook command, quoted for spaces. Follow the verified docs for Windows.
- `--hooks` without `--agent`, or with an agent that has no adapter: exit non-zero with a clear message.
- `--dry-run` writes nothing. `--uninstall` leaves the user's hooks and saved notes byte for byte the same.
- After an install, print any step the user must still do, such as trusting the hooks, taken from the verified docs.
- `handoff doctor --agent codex` checks: skill present, scripts present, hook entries present and pointing to a file that exists.
  `scripts/cli.js` passes the new options through.
