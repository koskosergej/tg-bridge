# tg-bridge

Drive a running [Claude Code](https://claude.com/claude-code) session from Telegram: send prompts, get Claude's
replies, approve or deny tool calls with a button, and peek at the terminal, all from your phone.

It needs no Remote Control and no channel plugin. Claude Code runs as usual in a tmux session on your machine.
The bridge types your Telegram messages into that session (exactly as if you typed them) and uses Claude Code
hooks to send replies, notifications and permission requests back to you.

```
 Telegram app                 your machine
┌────────────┐  long poll   ┌──────────────────────────┐ paste + Enter ┌──────────────────────────┐
│ you        │ ───────────▶ │ bridge.ts                │ ────────────▶ │ tmux session "claude"    │
│            │ ◀─────────── │ (tmux session "tgbridge")│               │   └─ claude              │
└────────────┘  sendMessage │  127.0.0.1:47823         │ ◀──────────── │      hooks → hook.ts     │
                            └──────────────────────────┘  HTTP + secret└──────────────────────────┘
```

## Contents

1. [Requirements](#requirements)
2. [Step 1: Create the Telegram bot](#step-1-create-the-telegram-bot)
3. [Step 2: Install the tools](#step-2-install-the-tools)
4. [Step 3: Configure `.env`](#step-3-configure-env)
5. [Step 4: Find your Telegram user id](#step-4-find-your-telegram-user-id)
6. [Step 5: Install the hooks and the skill](#step-5-install-the-hooks-and-the-skill)
7. [Step 6: Start](#step-6-start)
8. [Using it from Telegram](#using-it-from-telegram)
9. [Stopping](#stopping)
10. [Environment variables](#environment-variables)
11. [How it works](#how-it-works)
12. [Security](#security)
13. [Troubleshooting](#troubleshooting)
14. [Running on a Raspberry Pi or a Linux server](#running-on-a-raspberry-pi-or-a-linux-server)
15. [Uninstall](#uninstall)

## Requirements

| What | Version | Why |
| --- | --- | --- |
| macOS or Linux, 64-bit | | Bun and Claude Code have no 32-bit ARM builds |
| [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) | tested with 2.1.332 | needs the `PermissionRequest` hook and `last_assistant_message` in the `Stop` hook |
| [Bun](https://bun.sh) | tested with 1.3.11 | runs the bridge and the hook; no npm packages are needed |
| [tmux](https://github.com/tmux/tmux) | tested with 3.8 | hosts the `claude` session the bridge types into |
| [jq](https://jqlang.org) | any | used by `install.sh` to edit `~/.claude/settings.json` |
| A Telegram account | | |
| iTerm2 (optional) | | `start.sh` uses iTerm's native tmux mode (`tmux -CC`) when it detects iTerm |

The machine needs outbound HTTPS to `api.telegram.org`. It needs **no** inbound ports: the bridge long-polls
Telegram, and its hook endpoint listens on `127.0.0.1` only.

## Step 1: Create the Telegram bot

1. In Telegram, open a chat with [@BotFather](https://t.me/BotFather) (check for the blue verified tick).
2. Send `/newbot`.
3. Enter a display name, for example `My Claude`.
4. Enter a username. It must be unique and end in `bot`, for example `my_claude_code_bot`.
5. BotFather replies with a token like `123456789:AAH…`. This token is `TELEGRAM_BOT_TOKEN`. Treat it like a
   password: anyone who has it can read and send messages as your bot. If it leaks, send `/revoke` to BotFather.
6. Open the chat with your new bot (BotFather's reply links to it) and press **Start**. A bot cannot message you
   until you have done this; skipping it causes the `chat not found` error.
7. Optional: give the bot a command menu. Send `/setcommands` to BotFather, choose your bot and paste:

   ```
   screen - Show the terminal screen
   keys - Send raw keys, e.g. /keys Down Enter
   esc - Interrupt Claude
   away - Relay replies and approvals here
   back - Stop relaying, use the terminal again
   help - Show help
   ```

Use one bot per machine. Two bridges polling the same token steal each other's messages (Telegram answers
`409 Conflict`).

## Step 2: Install the tools

macOS (with [Homebrew](https://brew.sh)):

```sh
brew install tmux jq
curl -fsSL https://bun.sh/install | bash
curl -fsSL https://claude.ai/install.sh | bash
```

Debian, Ubuntu, Raspberry Pi OS:

```sh
sudo apt update && sudo apt install -y tmux jq curl unzip
curl -fsSL https://bun.sh/install | bash
curl -fsSL https://claude.ai/install.sh | bash
```

Open a new shell afterwards so `bun` and `claude` are on your `PATH`, then check:

```sh
bun --version && tmux -V && jq --version && claude --version
```

Run `claude` once and log in if you have not used it on this machine before.

## Step 3: Configure `.env`

```sh
git clone https://github.com/koskosergej/tg-bridge.git
cd tg-bridge
cp .env.example .env
chmod 600 .env
openssl rand -hex 24        # paste the output as BRIDGE_SECRET
```

Edit `.env`:

```sh
TELEGRAM_BOT_TOKEN=123456789:AAH…       # from step 1
TELEGRAM_ALLOWED_USER_ID=                # filled in step 4
BRIDGE_SECRET=<output of openssl rand -hex 24>
```

Leave the other values at their defaults unless you need to change them (see
[Environment variables](#environment-variables)). Never commit `.env`; `.gitignore` already excludes it.

## Step 4: Find your Telegram user id

The bridge acts only on private messages from this one numeric id, and ignores everyone else.

**Option A, from the bridge itself (no third-party bot):**

1. Leave `TELEGRAM_ALLOWED_USER_ID` empty and start only the bridge: `./start.sh --bridge-only`.
2. Send any message to your bot.
3. Read the id from the log: `grep 'Message from Telegram user' bridge.log`.
4. Put it in `.env` and restart the bridge: `./kill.sh --bridge-only && ./start.sh --bridge-only`.

**Option B:** message [@userinfobot](https://t.me/userinfobot), which replies with your id. It is a third-party
bot, so option A is preferable.

Double-check the number. A dropped digit gives `chat not found` in `bridge.log`.

## Step 5: Install the hooks and the skill

```sh
./install.sh
```

This:

- adds three hooks to `~/.claude/settings.json` (a backup is saved as `settings.json.bak-tg-bridge`):

  | Hook | Timeout | Purpose |
  | --- | --- | --- |
  | `Stop` | 15 s | sends Claude's final reply to Telegram |
  | `Notification` | 15 s | forwards notifications (except permission and idle prompts, covered elsewhere) |
  | `PermissionRequest` | 600 s | shows ✅ Allow / ❌ Deny buttons and returns your choice to Claude |

- installs the `/tg-bridge` skill into `~/.claude/skills/tg-bridge/`, so you can run `/tg-bridge start`,
  `/tg-bridge stop`, `/tg-bridge kill` and `/tg-bridge status` from any Claude Code session.
  `skill/SKILL.md` is the skill written for an example clone at `/Users/you/projects/tg-bridge`; `install.sh`
  replaces that path with this folder's. To install it by hand instead, copy it to
  `~/.claude/skills/tg-bridge/SKILL.md` and replace the path with your clone's absolute path (no `~`: the skill
  matches the bridge process by its full path).

  | Command | Does |
  | --- | --- |
  | `/tg-bridge start` | starts the bridge only (`start.sh --bridge-only`) |
  | `/tg-bridge stop` | stops the bridge; the `claude` session keeps running |
  | `/tg-bridge kill` (or `stop-all`) | stops the bridge and the `claude` session, unless you run it from inside that session |
  | `/tg-bridge status` | tmux sessions, whether the bridge runs, the last lines of `bridge.log` |

Each hook command starts with `[ -n "$TMUX" ] || exit 0`, and `hook.ts` also checks that it runs inside the tmux
session named `TMUX_TARGET`. Claude sessions anywhere else are unaffected and pay no noticeable cost.

`install.sh` is safe to re-run; it replaces its own entries and leaves your other hooks alone. Re-run it if you
move this folder or reinstall Bun, because the hook commands contain absolute paths. Restart any `claude` that is
already running so it picks up the hooks (`/hooks` inside Claude Code lists them).

## Step 6: Start

In a terminal (iTerm2 recommended on macOS):

```sh
./start.sh
```

It starts the bridge in a background tmux session `tgbridge` (on macOS wrapped in `caffeinate -i` so the Mac does
not idle-sleep), then opens or reattaches the tmux session `claude`. Inside that session:

```sh
cd ~/your/project
claude
```

Telegram shows `🟢 Bridge online`. Send `/help` to the bot, then send a prompt.

Variants:

- `./start.sh --bridge-only` starts only the bridge, for example when the `claude` session already exists or when
  run from a script. `/tg-bridge start` does the same.
- To reattach later: `tmux attach -t claude` (iTerm2: `tmux -CC attach -t claude`).

## Using it from Telegram

| You send | What happens |
| --- | --- |
| any text | typed into Claude Code and submitted. Multi-line text arrives as one prompt. Slash commands such as `/compact` work too |
| `/screen` | the current terminal screen as text |
| `/keys <keys…>` | raw tmux keys: `/keys 2`, `/keys Down Enter`, `/keys C-c`, `/keys BTab` (Shift+Tab cycles the permission mode) |
| `/esc` | sends Escape, which interrupts Claude |
| `/away` | relay replies and approvals to Telegram (the default after start, and after any prompt you send) |
| `/back` | stop relaying; pending approvals go back to the terminal |
| `/help` | the command list |

What comes back:

- **🤖 reply**: Claude's final message when a turn ends.
- **🔐 approval**: when Claude needs permission for a tool, you get the command or file with ✅ Allow / ❌ Deny
  buttons. The terminal dialog stays open too, and whichever answers first wins. Unanswered requests expire after
  `PERMISSION_TIMEOUT_SEC` and fall back to the terminal.
- **❓ question**: when Claude asks a multiple-choice question, you get the options. Answer with `/keys <number>`
  and check with `/screen`.
- **🔔 notification**: other Claude Code notifications.
- **💡 suggestion** (experimental): when Claude Code shows a suggested next prompt as grey text in its input box,
  the bot sends it with a **➡️ Send it** button. Claude Code exposes this text to no hook, so the bridge reads it
  from the screen.

You only get approval buttons for tools that actually ask. In auto mode or with an allow rule, and for read-only
commands such as `git status`, Claude does not ask, so nothing appears. Send `/keys BTab` to cycle the mode.

Messages starting with `!` (Claude Code's shell mode) are refused unless `ALLOW_BANG=1`.

## Stopping

```sh
./kill.sh --bridge-only   # stop relaying; the claude session keeps running
./kill.sh                 # stop the bridge and kill the claude session
```

Or `/tg-bridge stop` and `/tg-bridge kill`. A killed session's conversation can be continued with
`claude --resume`. Stopping the bridge sends `🔴 Bridge offline`.

## Environment variables

Set in `.env` next to the scripts. Real environment variables take precedence over `.env`.

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | yes | | Bot token from @BotFather |
| `TELEGRAM_ALLOWED_USER_ID` | yes | | Your numeric Telegram user id. Only private messages from it are acted on. If empty, the bridge logs the id of whoever writes to it and does nothing else |
| `BRIDGE_SECRET` | yes | | Shared secret between `hook.ts` and the bridge's local HTTP server. Generate with `openssl rand -hex 24` |
| `TMUX_TARGET` | no | `claude` | tmux target to type into, a session name or `session:window.pane` |
| `BRIDGE_PORT` | no | `47823` | Port of the hook endpoint on `127.0.0.1` |
| `PERMISSION_TIMEOUT_SEC` | no | `540` | How long an approval waits for a tap. Keep it below the `PermissionRequest` hook timeout (600 s) |
| `ALLOW_BANG` | no | `0` | `1` lets messages starting with `!` run shell commands through Claude Code |
| `TMUX_SOCKET` | no | | tmux `-L` socket name; for tests against an isolated tmux server |
| `TELEGRAM_API_BASE` | no | `https://api.telegram.org` | Bot API base URL; for tests against a fake server |
| `BRIDGE_ENV_FILE` | no | `./.env` | Path of the env file to read instead |

## How it works

- **Two tmux sessions.** `claude` is where you and Claude work. `tgbridge` only hosts the bridge process, so it
  survives closing the terminal and you can look at it with `tmux attach -t tgbridge`.
- **Telegram → Claude.** `bridge.ts` long-polls the Bot API. A message from the allowed user is loaded into a tmux
  buffer, pasted into the `claude` pane as a bracketed paste (so newlines do not submit early), and followed by
  Enter. To Claude Code this is indistinguishable from you typing.
- **Claude → Telegram.** Claude Code runs `hook.ts` on `Stop`, `Notification` and `PermissionRequest`. The hook
  posts the event JSON to `http://127.0.0.1:47823/hook/<event>` with the `x-bridge-secret` header. The bridge
  formats it and sends it to you.
- **Approvals.** For `PermissionRequest` the bridge holds the HTTP request open until you tap a button, then
  answers `allow` or `deny`, which `hook.ts` prints as the hook's decision. If you answer in the terminal instead,
  the leftover Telegram message is closed when the turn ends.
- **Fail-safe.** If the bridge is down or anything fails, `hook.ts` exits silently and Claude Code behaves exactly
  as it would without the bridge.

## Security

- Whoever controls `TELEGRAM_ALLOWED_USER_ID`'s account can make Claude do anything it is allowed to do on your
  machine. Protect your Telegram account (two-step verification) and keep Claude's permission mode sensible.
- Bot chats are **not** end-to-end encrypted. Prompts, Claude's replies, commands, file snippets and screen dumps
  pass through Telegram's servers. Check that this is acceptable for your code and your employer's policy.
- The bot token lets anyone read and send messages as the bot. Keep `.env` at `chmod 600`, never commit it, and
  revoke the token with BotFather if it leaks.
- The hook endpoint binds to `127.0.0.1` and rejects requests without the secret (constant-time comparison).
- Messages from anyone else, in groups, and messages sent while the bridge was off are ignored.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `chat not found` in `bridge.log` | Wrong `TELEGRAM_ALLOWED_USER_ID`, or you never pressed Start in the bot chat |
| The bot ignores you | Check `tmux ls` shows `tgbridge` and `tail bridge.log`. Make sure you write in the private chat, from the account whose id is configured |
| `409 Conflict` / messages go missing | Another bridge (another machine?) polls the same token. Stop it or create a second bot |
| No approval buttons | Claude did not ask: auto mode, an allow rule, or a read-only command. Also check that `/away` is on |
| No 🤖 replies | Claude must run inside the tmux session named `TMUX_TARGET`. Check with `/hooks` in Claude Code that the three hooks point at this folder; re-run `./install.sh` after moving it |
| Text arrives but is not submitted | The pane was in a dialog. Send `/screen`, then `/keys Enter` or `/esc` |
| No 💡 although the terminal shows a suggestion | Look for `No suggestion read from input row:` in `bridge.log` and open an issue with that line |
| The Mac sleeps | `caffeinate -i` prevents idle sleep only. Closing the lid still sleeps, unless the Mac runs in clamshell mode with power and an external display |

Logs: `bridge.log` in this folder, or `/tg-bridge status`.

## Running on a Raspberry Pi or a Linux server

The same steps work on Linux. Notes:

- Raspberry Pi 4 or 5 with the **64-bit** Raspberry Pi OS; 8 GB RAM is comfortable if you also build projects there.
- Create a separate bot for each machine (see step 1).
- Log in to Claude Code on the Pi with `claude`; on a headless machine it prints a URL to open on another device.
- Over SSH, `./start.sh` uses plain tmux (or iTerm's `-CC` mode when you connect from iTerm2). Detach with
  `Ctrl-b d`; the session keeps running after you disconnect.
- The Pi does not sleep, so it can relay around the clock. To start the bridge at boot, add this line to
  `crontab -e` (cron's `PATH` does not include Bun):

  ```
  @reboot PATH=$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin /path/to/tg-bridge/start.sh --bridge-only
  ```

## Uninstall

```sh
./kill.sh
./install.sh --uninstall   # removes the hooks and the /tg-bridge skill
```

Then delete this folder and, if you no longer need it, the bot (`/deletebot` in @BotFather).

## Files

| File | Purpose |
| --- | --- |
| `bridge.ts` | the bridge: Telegram long polling, tmux input, local hook endpoint |
| `hook.ts` | Claude Code hook entry point (`bun hook.ts stop\|notification\|permission`) |
| `config.ts` | reads `.env` and environment variables |
| `start.sh` / `kill.sh` | start and stop the bridge and the `claude` session |
| `install.sh` | installs or removes the hooks and the skill |
| `skill/SKILL.md` | the `/tg-bridge` skill, written for the example path `/Users/you/projects/tg-bridge` (`install.sh` swaps in the real one) |
| `.env.example` | configuration template |
