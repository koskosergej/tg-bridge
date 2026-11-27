#!/bin/sh
# Usage: install.sh [--uninstall]
# Registers the Stop / Notification / PermissionRequest hooks in ~/.claude/settings.json and installs the
# /tg-bridge skill, both pointing at this folder. Safe to re-run: entries for this folder are replaced, not duplicated.
set -eu
DIR=$(cd "$(dirname "$0")" && pwd)
SETTINGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
SKILL_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/tg-bridge"

for tool in bun tmux jq; do
  command -v "$tool" >/dev/null || { echo "Missing $tool: install it first (see README)." >&2; exit 1; }
done

mkdir -p "$(dirname "$SETTINGS")"
[ -f "$SETTINGS" ] || echo '{}' > "$SETTINGS"
cp "$SETTINGS" "$SETTINGS.bak-tg-bridge"

ADD=true
[ "${1:-}" = "--uninstall" ] && ADD=false
HOOK="[ -n \"\$TMUX\" ] || exit 0; $(command -v bun) $DIR/hook.ts"
jq --arg h "$HOOK" --arg p "$DIR/hook.ts" --argjson add "$ADD" '
  def set(event; arg; t):
    .hooks[event] = ([(.hooks[event] // [])[] | select(any(.hooks[]?; (.command // "") | contains($p)) | not)]
      + if $add then [{hooks: [{type: "command", command: ($h + " " + arg), timeout: t}]}] else [] end)
    | if .hooks[event] == [] then del(.hooks[event]) else . end;
  set("Stop"; "stop"; 15) | set("Notification"; "notification"; 15) | set("PermissionRequest"; "permission"; 600)
' "$SETTINGS" > "$SETTINGS.tmp"
mv "$SETTINGS.tmp" "$SETTINGS"

if $ADD; then
  mkdir -p "$SKILL_DIR"
  sed "s#/Users/you/projects/tg-bridge#$DIR#g" "$DIR/skill/SKILL.md" > "$SKILL_DIR/SKILL.md"
  echo "Hooks added to $SETTINGS (backup: $SETTINGS.bak-tg-bridge); /tg-bridge skill installed."
else
  rm -rf "$SKILL_DIR"
  echo "Hooks removed from $SETTINGS (backup: $SETTINGS.bak-tg-bridge); /tg-bridge skill removed."
fi
