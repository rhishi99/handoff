#!/usr/bin/env bash
# Launch the harness for this repo. Usage: bash .harness/run.sh <root> [run flags]
# OpenCode cuts long attached prompts, then refuses to read the rest because the file is outside the worktree.
# This allows its read-only agent to read the harness state folder, for this launch only.
set -e
root="$(cd "$1" && pwd -W 2>/dev/null || pwd)"; shift
export OPENCODE_CONFIG_CONTENT="{\"permission\":{\"external_directory\":{\"$root/.harness/state/**\":\"allow\"}}}"
exec node "${HARNESS_BIN:-../MilestoneMax/bin/harness.mjs}" run --root "$root" "$@"
