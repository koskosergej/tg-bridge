#!/bin/sh
# Usage: start.sh [--bridge-only]
# Starts the bridge in its own tmux session (on macOS caffeinate keeps the Mac awake), then opens or reattaches the
# `claude` session. --bridge-only skips the attach, which needs a real terminal.
set -eu
DIR=$(cd "$(dirname "$0")" && pwd)

# When this runs from inside Claude Code, a newly started tmux server would copy these into every session,
# including the `claude` you start there later.
for var in $(env | sed -nE 's/^(CLAUDE_CODE_[A-Za-z0-9_]*|CLAUDECODE)=.*/\1/p'); do unset "$var"; done

if tmux has-session -t tgbridge 2>/dev/null; then
  echo "Bridge already running. Logs: $DIR/bridge.log"
else
  BUN=$(command -v bun) || { echo "bun not found on PATH" >&2; exit 1; }
  AWAKE=$(command -v caffeinate >/dev/null && echo "caffeinate -i" || true)
  tmux new-session -d -s tgbridge "$AWAKE '$BUN' '$DIR/bridge.ts' 2>&1 | tee -a '$DIR/bridge.log'"
  echo "Bridge started. Logs: $DIR/bridge.log"
fi

[ "${1:-}" = "--bridge-only" ] && exit 0
# -CC is iTerm2's native tmux mode (iTerm also forwards LC_TERMINAL over ssh); any other terminal gets plain tmux.
if [ "${TERM_PROGRAM:-}" = "iTerm.app" ] || [ "${LC_TERMINAL:-}" = "iTerm2" ]; then
  tmux -CC new -A -s claude
else
  tmux new -A -s claude
fi
