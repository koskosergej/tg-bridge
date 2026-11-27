# CLAUDE.md

Guidance for Claude Code when working in this repository. User-facing setup lives in `README.md`.

## What this is

A Telegram ↔ Claude Code bridge built from tmux and Claude Code hooks, for machines where Remote Control and channel
plugins are unavailable. Bun + TypeScript with no dependencies, plus POSIX shell scripts.

- `bridge.ts`: long-running daemon. It long-polls the Telegram Bot API and types allowed messages into the tmux
  target. It also serves `POST /hook/{stop,notification,permission}` on `127.0.0.1:$BRIDGE_PORT`, guarded by
  `x-bridge-secret`.
- `hook.ts`: the Claude Code hook command. It forwards the hook JSON to the bridge; for `permission` it prints
  `{hookSpecificOutput: {hookEventName: "PermissionRequest", decision}}` when the bridge returns a decision.
- `config.ts`: merges `.env` (next to the scripts, or `$BRIDGE_ENV_FILE`) with `process.env`; the real env wins.
- `start.sh` / `kill.sh`: tmux session `tgbridge` runs the bridge, session `claude` runs Claude Code.
  `--bridge-only` touches only the bridge.
- `install.sh`: idempotently adds or removes (`--uninstall`) this folder's hooks in `~/.claude/settings.json`
  and installs `skill/SKILL.md` as `~/.claude/skills/tg-bridge`, replacing the example path
  `/Users/you/projects/tg-bridge` with this folder's absolute path. Keep that exact example path in the file.

## Invariants: do not break these

- **The hook must never get in Claude's way.** `hook.ts` exits 0 with no output unless all of these hold: it runs in
  the tmux session named `TMUX_TARGET`, `BRIDGE_SECRET` is set, and the bridge answers. All errors are swallowed.
  Printing anything else to stdout on a permission hook changes Claude's behaviour.
- **Timeouts are nested.** `PERMISSION_TIMEOUT_SEC` (540) < `hook.ts` fetch timeout (+30 s) < `PermissionRequest`
  hook timeout (600 s in `install.sh`). Change them together.
- **Answering in the terminal does not kill the pending permission hook.** Claude Code leaves it running, so the
  bridge settles every leftover approval on the next `Stop`. Keep that cleanup.
- **Input goes in as a bracketed paste** (`load-buffer` + `paste-buffer -p`, then `send-keys Enter`), so a
  multi-line message stays one prompt. Do not switch to `send-keys` with literal text.
- **Only `TELEGRAM_ALLOWED_USER_ID`, in a private chat, is obeyed.** Callbacks check the sender too. Messages
  starting with `!` are refused unless `ALLOW_BANG=1`. The backlog is skipped at startup (`offset: -1`).
- **`AskUserQuestion` must not be auto-allowed.** Allow would submit it with no answers; the bridge shows the options
  and returns no decision.
- **Prompt suggestions are screen-scraped** (`readSuggestion`). No hook exposes them. The parser relies on the input
  row starting with `❯ ` between two `─` rules and on the suggestion being dim or grey (typed text is not). A change
  in Claude Code's rendering breaks it silently; misses are logged as `No suggestion read from input row:`.
- `start.sh` unsets `CLAUDE_CODE_*` / `CLAUDECODE` before it can start a tmux server, because a new server copies
  the caller's environment into every session.

## Secrets

`.env` holds the bot token and the hook secret. Never print, log, commit or paste it. It is in `.gitignore`.
The repository is public: keep personal data (Telegram ids, bot names, machine paths) out of tracked files.

## Checking changes

There is no test suite or type checker installed. At minimum:

```sh
bun build --target=bun bridge.ts hook.ts --outdir "$(mktemp -d)"   # parses and bundles; does not type-check
sh -n start.sh kill.sh install.sh
```

Test end to end without touching the real bot or session:

- Run a throwaway tmux server: `TMUX_SOCKET=bridgetest` makes the bridge use `tmux -L bridgetest`.
- Point `TELEGRAM_API_BASE` at a small fake Bot API (`getUpdates`, `sendMessage`, `editMessageText`,
  `answerCallbackQuery`, `setMessageReaction`) on localhost. Use a separate `BRIDGE_PORT`.
- Use a separate env file via `BRIDGE_ENV_FILE`.
- Drive hooks by piping hook JSON into `bun hook.ts <event>` from inside the test tmux session.
- Test `install.sh` with `CLAUDE_CONFIG_DIR=<scratch dir>`, never against the real `~/.claude`.

Restart a running bridge after editing `bridge.ts`: `./kill.sh --bridge-only && ./start.sh --bridge-only`.
Run `./kill.sh` without the flag only from outside the `claude` session; it kills that session.

## Style

- Bun APIs (`Bun.serve`, `Bun.spawnSync`, `Bun.which`); no npm dependencies.
- Prettier-like formatting: 2 spaces, single quotes, no trailing commas, no bracket spacing, about 120 columns.
- Comment only what the code cannot say: workarounds, Claude Code or Telegram quirks, non-obvious constraints.
- Shell scripts are POSIX `sh` (`set -eu`) and must work on both macOS and Linux (BSD and GNU tools).
