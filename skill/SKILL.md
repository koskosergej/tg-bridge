---
name: tg-bridge
description: Start, stop or check the Telegram ↔ Claude Code bridge (__BRIDGE_DIR__). Only when the user runs /tg-bridge.
argument-hint: start | stop | stop-all (alias kill) | status
disable-model-invocation: true
---

Run the action in `$ARGUMENTS` (default `status`) with Bash, then report the result in one or two lines.

- `start`: `__BRIDGE_DIR__/start.sh --bridge-only`. Never run start.sh without the flag: its attach step needs a real terminal and hangs here. If the `claude` tmux session does not exist (`tmux has-session -t claude`), tell the user to run `__BRIDGE_DIR__/start.sh` in a terminal (it opens the session) and run `claude` inside it.
- `stop`: `__BRIDGE_DIR__/kill.sh --bridge-only`. Stops relaying only; the `claude` session keeps running.
- `stop-all` (or `kill`): first check whether this Claude runs inside the `claude` tmux session:
  `[ -n "${TMUX_PANE:-}" ] && tmux display-message -p -t "$TMUX_PANE" '#S'`.
  If it prints `claude`, do not run kill.sh, because it would kill this session too. Tell the user to run
  `__BRIDGE_DIR__/kill.sh` from a terminal outside that session. Otherwise run `__BRIDGE_DIR__/kill.sh`.
- `status`: `tmux ls 2>&1; pgrep -f '__BRIDGE_DIR__/bridge.ts' >/dev/null && echo "bridge: running" || echo "bridge: stopped"; tail -5 __BRIDGE_DIR__/bridge.log 2>/dev/null`.
  If the log shows `chat not found`, TELEGRAM_ALLOWED_USER_ID in `__BRIDGE_DIR__/.env` is wrong.

Never print `__BRIDGE_DIR__/.env`: it holds the bot token.
