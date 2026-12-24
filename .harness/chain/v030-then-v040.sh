#!/usr/bin/env bash
# Finish v0.3.0 (steps 09-11), then build v0.4.0 on top of it in its own worktree. Nothing is pushed.
# Usage: bash .harness/chain/v030-then-v040.sh <v0.3.0 worktree> <new v0.4.0 worktree path>
set -u
here="$(cd "$(dirname "$0")" && pwd)"; a="${1:?}"; b="${2:?}"
CHAIN=v0.3.0 bash "$here/run.sh" "$a" 09-newest-note 10-readme 11-intro-video || exit $?
[ -d "$b" ] || git -C "$a" worktree add -b agy/v0.4.0 "$b" agy/v0.3.0 || exit 7
CHAIN=v0.4.0 bash "$here/run.sh" "$b"
