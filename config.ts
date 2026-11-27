import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export interface Config {
  token: string;
  allowedUserId: number | undefined;
  tmuxTarget: string;
  tmuxSocket: string | undefined;
  port: number;
  secret: string;
  apiBase: string;
  permissionTimeoutSec: number;
  allowBang: boolean;
}

// Bun only auto-loads .env from the cwd; hooks run with the project as cwd, so read ours explicitly.
function readEnvFile(path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return {};
  }
  const entries = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()] as const;
    });
  return Object.fromEntries(entries);
}

export function loadConfig(): Config {
  const env = {...readEnvFile(process.env.BRIDGE_ENV_FILE ?? join(import.meta.dir, '.env')), ...process.env};
  const allowedUserId = Number(env.TELEGRAM_ALLOWED_USER_ID);
  return {
    token: env.TELEGRAM_BOT_TOKEN ?? '',
    allowedUserId: Number.isSafeInteger(allowedUserId) && allowedUserId > 0 ? allowedUserId : undefined,
    tmuxTarget: env.TMUX_TARGET || 'claude',
    tmuxSocket: env.TMUX_SOCKET || undefined,
    port: Number(env.BRIDGE_PORT) || 47823,
    secret: env.BRIDGE_SECRET ?? '',
    apiBase: env.TELEGRAM_API_BASE || 'https://api.telegram.org',
    permissionTimeoutSec: Number(env.PERMISSION_TIMEOUT_SEC) || 540,
    allowBang: env.ALLOW_BANG === '1'
  };
}
