#!/bin/sh
# Usage: kill.sh [--bridge-only]
# Stops the bridge and the `claude` session. Resume the conversation later with `claude --resume`.
tmux kill-session -t tgbridge 2>/dev/null && echo "Bridge stopped" || echo "Bridge was not running"
[ "${1:-}" = "--bridge-only" ] && exit 0
tmux kill-session -t claude 2>/dev/null && echo "Claude session stopped" || echo "Claude session was not running"
