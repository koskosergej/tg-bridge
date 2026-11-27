---
name: tg-bridge
description: Start, stop or check the Telegram ↔ Claude Code bridge (/Users/you/projects/tg-bridge). Only when the user runs /tg-bridge.
argument-hint: start | stop | stop-all (alias kill) | status
disable-model-invocation: true
---

Run the action in `$ARGUMENTS` (default `status`) with Bash, then report the result in one or two lines.

- `start`: `/Users/you/projects/tg-bridge/start.sh --bridge-only`. Never run start.sh without the flag: its attach step needs a real terminal and hangs here. If the `claude` tmux session does not exist (`tmux has-session -t claude`), tell the user to run `/Users/you/projects/tg-bridge/start.sh` in a terminal (it opens the session) and run `claude` inside it.
- `stop`: `/Users/you/projects/tg-bridge/kill.sh --bridge-only`. Stops relaying only; the `claude` session keeps running.
- `stop-all` (or `kill`): first check whether this Claude runs inside the `claude` tmux session:
  `[ -n "${TMUX_PANE:-}" ] && tmux display-message -p -t "$TMUX_PANE" '#S'`.
  If it prints `claude`, do not run kill.sh, because it would kill this session too. Tell the user to run
  `/Users/you/projects/tg-bridge/kill.sh` from a terminal outside that session. Otherwise run `/Users/you/projects/tg-bridge/kill.sh`.
- `status`: `tmux ls 2>&1; pgrep -f '/Users/you/projects/tg-bridge/bridge.ts' >/dev/null && echo "bridge: running" || echo "bridge: stopped"; tail -5 /Users/you/projects/tg-bridge/bridge.log 2>/dev/null`.
  If the log shows `chat not found`, TELEGRAM_ALLOWED_USER_ID in `/Users/you/projects/tg-bridge/.env` is wrong.

Never print `/Users/you/projects/tg-bridge/.env`: it holds the bot token.
