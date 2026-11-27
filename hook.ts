// Claude Code hook entry: `bun hook.ts stop|notification|permission`, hook JSON on stdin.
// Silent no-op (exit 0, no output) unless this Claude runs in the bridged tmux session and the bridge is up,
// so a missing bridge never blocks Claude: the permission dialog just appears in the terminal as usual.
import {loadConfig} from './config';

const event = process.argv[2];
const cfg = loadConfig();

function runsInBridgedSession(): boolean {
  const pane = process.env.TMUX_PANE;
  if (!pane || !process.env.TMUX) return false;
  // No -L here: with $TMUX set, tmux talks to the server this pane lives on.
  const result = Bun.spawnSync(['tmux', 'display-message', '-p', '-t', pane, '#S']);
  return result.success && result.stdout.toString().trim() === cfg.tmuxTarget.split(':')[0];
}

async function main() {
  if (!cfg.secret || !['stop', 'notification', 'permission'].includes(event) || !runsInBridgedSession()) return;
  const input = await Bun.stdin.json();
  const res = await fetch(`http://127.0.0.1:${cfg.port}/hook/${event}`, {
    method: 'POST',
    headers: {'content-type': 'application/json', 'x-bridge-secret': cfg.secret},
    body: JSON.stringify(input),
    signal: AbortSignal.timeout((cfg.permissionTimeoutSec + 30) * 1000)
  });
  if (event !== 'permission' || !res.ok) return;
  const {decision} = (await res.json()) as {decision: unknown};
  if (decision) {
    process.stdout.write(JSON.stringify({hookSpecificOutput: {hookEventName: 'PermissionRequest', decision}}));
  }
}

main().catch(() => {});
