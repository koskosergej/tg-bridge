// Telegram <-> Claude Code bridge. Telegram messages are pasted into the tmux session running `claude`;
// the Stop / Notification / PermissionRequest hooks (hook.ts) report back through the local HTTP server.
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {loadConfig} from './config';

const cfg = loadConfig();
if (!cfg.token || !cfg.secret) {
  console.error('TELEGRAM_BOT_TOKEN and BRIDGE_SECRET must be set in .env');
  process.exit(1);
}

const TELEGRAM_LIMIT = 4000;
const TMUX = Bun.which('tmux') ?? '/opt/homebrew/bin/tmux';
const HELP = [
  'Any text is typed into Claude Code (slash commands work too).',
  '/screen — current terminal screen',
  '/keys <keys…> — raw tmux keys, e.g. /keys Down Enter, /keys 2, /keys C-c',
  '/esc — interrupt Claude (Escape)',
  '/away — relay replies and approvals here (default)',
  '/back — stop relaying; approve in the terminal again',
  cfg.allowBang ? '' : 'Messages starting with "!" (shell mode) are refused; set ALLOW_BANG=1 to allow.'
]
  .filter(Boolean)
  .join('\n');

interface TgUser {
  id: number;
}
interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: {id: number; type: string};
  text?: string;
}
interface TgCallbackQuery {
  id: string;
  from: TgUser;
  data?: string;
  message?: TgMessage;
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}
type Decision = {behavior: 'allow'} | {behavior: 'deny'; message: string};
interface PendingApproval {
  resolve: (decision: Decision | null) => void;
  messageId: number;
  text: string;
}

let away = true;
const pending = new Map<string, PendingApproval>();
// Bumped by every prompt and turn end, so a suggestion lookup started for an old turn gives up.
let turn = 0;
let offered: {id: string; text: string; turn: number} | undefined;

async function telegram<T>(method: string, body: object, timeoutMs = 15_000): Promise<T> {
  const res = await fetch(`${cfg.apiBase}/bot${cfg.token}/${method}`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const json = (await res.json()) as {ok: boolean; result: T; description?: string};
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description ?? res.status}`);
  return json.result;
}

function chunk(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > TELEGRAM_LIMIT) {
    const cut = rest.lastIndexOf('\n', TELEGRAM_LIMIT);
    const at = cut > TELEGRAM_LIMIT / 2 ? cut : TELEGRAM_LIMIT;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n/, '');
  }
  return rest ? [...parts, rest] : parts;
}

async function send(text: string, extra: object = {}): Promise<TgMessage | undefined> {
  if (!cfg.allowedUserId) return undefined;
  let last: TgMessage | undefined;
  for (const part of chunk(text)) {
    last = await telegram<TgMessage>('sendMessage', {chat_id: cfg.allowedUserId, text: part, ...extra});
  }
  return last;
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function tmux(args: string[], stdin?: string): string {
  const socket = cfg.tmuxSocket ? ['-L', cfg.tmuxSocket] : [];
  const result = Bun.spawnSync([TMUX, ...socket, ...args], {
    stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin)
  });
  if (!result.success) throw new Error(result.stderr.toString().trim() || `tmux ${args[0]} failed`);
  return result.stdout.toString();
}

// Bracketed paste keeps a multi-line message as one prompt instead of submitting at the first newline.
const isShellCommand = (text: string) => text.trimStart().startsWith('!');

async function typeIntoClaude(text: string) {
  // Every path into Claude goes through here, including suggestions, whose text Claude itself wrote.
  if (isShellCommand(text) && !cfg.allowBang) throw new Error('Refused: "!" runs a shell command in Claude Code.');
  tmux(['load-buffer', '-b', 'tgbridge', '-'], text);
  tmux(['paste-buffer', '-b', 'tgbridge', '-d', '-p', '-t', cfg.tmuxTarget]);
  await Bun.sleep(300);
  tmux(['send-keys', '-t', cfg.tmuxTarget, 'Enter']);
}

const ANSI = /\x1b\[[0-9;]*m/g;
const RULE = /^─{10,}/;
// Typed text is drawn in the normal colour, Claude's suggestion in dim grey.
const DIMMED = /\x1b\[(?:2|90|38;5;24[0-9])m/;

// Claude Code shows its next-prompt suggestion only as placeholder text in the input box; no hook carries it.
function readSuggestion(): string | undefined {
  const raw = tmux(['capture-pane', '-p', '-e', '-t', cfg.tmuxTarget]).split('\n');
  const plain = raw.map((line) => line.replace(ANSI, ''));
  const top = plain.findLastIndex((line) => line.startsWith('❯ '));
  const bottom = plain.findIndex((line, i) => i > top && RULE.test(line));
  if (top < 1 || bottom === -1 || !RULE.test(plain[top - 1])) return undefined;
  const afterPrompt = raw[top].slice(raw[top].indexOf('❯') + 1);
  if (!DIMMED.test(afterPrompt)) return undefined;
  const text = plain
    .slice(top, bottom)
    .map((line) => line.replace(/^❯ /, '').trim())
    .join(' ')
    .trim();
  return text && !text.startsWith('Try "') ? text : undefined;
}

async function offerSuggestion(forTurn: number) {
  for (let attempt = 0; attempt < 10 && forTurn === turn && away; attempt++) {
    await Bun.sleep(1500);
    const text = forTurn === turn ? readSuggestion() : undefined;
    if (!text || (isShellCommand(text) && !cfg.allowBang)) continue;
    const id = randomBytes(6).toString('hex');
    offered = {id, text, turn: forTurn};
    await send(`💡 ${text}`, {reply_markup: {inline_keyboard: [[{text: '➡️ Send it', callback_data: `s:${id}`}]]}});
    return;
  }
  const inputRow = tmux(['capture-pane', '-p', '-e', '-t', cfg.tmuxTarget]).split('\n').findLast((line) => line.includes('❯ '));
  if (inputRow?.replace(ANSI, '').trim() !== '❯') console.log('No suggestion read from input row:', JSON.stringify(inputRow));
}

function screen(): string {
  const lines = tmux(['capture-pane', '-p', '-t', cfg.tmuxTarget]).trimEnd();
  return lines.length > TELEGRAM_LIMIT - 20 ? lines.slice(-(TELEGRAM_LIMIT - 20)) : lines;
}

async function handleCommand(command: string, args: string[]) {
  switch (command) {
    case '/start':
    case '/help':
      return send(HELP);
    case '/screen':
      return send(`<pre>${escapeHtml(screen() || '(empty)')}</pre>`, {parse_mode: 'HTML'});
    case '/esc':
      tmux(['send-keys', '-t', cfg.tmuxTarget, 'Escape']);
      return send('Sent Escape.');
    case '/keys': {
      const keys = args.filter((key) => /^[A-Za-z0-9-]{1,12}$/.test(key));
      if (!keys.length) return send('Usage: /keys Down Enter');
      tmux(['send-keys', '-t', cfg.tmuxTarget, ...keys]);
      return send(`Sent: ${keys.join(' ')}`);
    }
    case '/away':
      away = true;
      return send('Away: replies and approvals come here.');
    case '/back':
      away = false;
      for (const [id, approval] of pending) settle(id, approval, null, 'answer it in the terminal');
      return send('Back: nothing is relayed until /away or your next message.');
    default:
      return undefined;
  }
}

async function onMessage(msg: TgMessage) {
  if (msg.chat.type !== 'private' || !cfg.allowedUserId || msg.from?.id !== cfg.allowedUserId) {
    if (!cfg.allowedUserId) console.log(`Message from Telegram user ${msg.from?.id}: set TELEGRAM_ALLOWED_USER_ID`);
    return;
  }
  const text = msg.text?.trim();
  if (!text) return send('Only text messages are supported.');
  const [word = '', ...args] = text.split(/\s+/);
  const command = word.replace(/@\w+$/, '');
  if (command.startsWith('/') && (await handleCommand(command, args)) !== undefined) return;
  if (isShellCommand(text) && !cfg.allowBang) return send('Refused: "!" runs a shell command in Claude Code.');

  if (Bun.spawnSync([TMUX, ...(cfg.tmuxSocket ? ['-L', cfg.tmuxSocket] : []), 'has-session', '-t', cfg.tmuxTarget]).exitCode !== 0) {
    return send(`No tmux session "${cfg.tmuxTarget}". Run start.sh in a terminal, then run claude in it.`);
  }
  away = true;
  turn++;
  await typeIntoClaude(text);
  await telegram('setMessageReaction', {
    chat_id: msg.chat.id,
    message_id: msg.message_id,
    reaction: [{type: 'emoji', emoji: '👀'}]
  }).catch(() => {});
}

function settle(id: string, approval: PendingApproval, decision: Decision | null, outcome: string) {
  pending.delete(id);
  approval.resolve(decision);
  telegram('editMessageText', {
    chat_id: cfg.allowedUserId,
    message_id: approval.messageId,
    text: `${approval.text}\n\n→ ${outcome}`
  }).catch(() => {});
}

async function onSuggestionTap(query: TgCallbackQuery, id: string) {
  const current = offered?.id === id && offered.turn === turn ? offered : undefined;
  await telegram('answerCallbackQuery', {callback_query_id: query.id, text: current ? undefined : 'Expired'}).catch(
    () => {}
  );
  if (!current || !query.message) return;
  offered = undefined;
  turn++;
  await typeIntoClaude(current.text);
  await telegram('editMessageText', {
    chat_id: cfg.allowedUserId,
    message_id: query.message.message_id,
    text: `💡 ${current.text}\n\n→ Sent`
  }).catch(() => {});
}

async function onCallback(query: TgCallbackQuery) {
  if (query.from.id !== cfg.allowedUserId) return;
  if (query.data?.startsWith('s:')) return onSuggestionTap(query, query.data.slice(2));
  const [, id = '', choice] = query.data?.split(':') ?? [];
  const approval = pending.get(id);
  await telegram('answerCallbackQuery', {callback_query_id: query.id, text: approval ? undefined : 'Expired'}).catch(
    () => {}
  );
  if (!approval) return;
  if (choice === 'a') settle(id, approval, {behavior: 'allow'}, '✅ Allowed');
  else settle(id, approval, {behavior: 'deny', message: 'Denied from Telegram'}, '❌ Denied');
}

function describeTool(toolName: string, input: Record<string, unknown>): string {
  const clip = (value: unknown, max: number) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 1);
    return text.length > max ? `${text.slice(0, max)}…` : text;
  };
  if (toolName === 'Bash') return [input.description, `$ ${clip(input.command, 1500)}`].filter(Boolean).join('\n');
  if (typeof input.file_path === 'string') {
    const body = input.content ?? input.new_string;
    return body === undefined ? input.file_path : `${input.file_path}\n\n${clip(body, 1200)}`;
  }
  return clip(input, 1500);
}

async function requestApproval(hook: {tool_name?: string; tool_input?: Record<string, unknown>}, signal: AbortSignal) {
  if (!away || !cfg.allowedUserId) return null;
  // "Allow" would submit the question with no answers; show it and let the user pick in the dialog via /keys.
  if (hook.tool_name === 'AskUserQuestion') {
    const questions = (hook.tool_input?.questions ?? []) as {question: string; options?: {label: string}[]}[];
    const text = questions
      .map((q) => [`❓ ${q.question}`, ...(q.options ?? []).map((o, i) => `${i + 1}. ${o.label}`)].join('\n'))
      .join('\n\n');
    await send(`${text}\n\nAnswer with /keys <number>, then /screen to check (multi-question: /keys Enter between).`);
    return null;
  }
  const id = randomBytes(6).toString('hex');
  const text = `🔐 ${hook.tool_name ?? 'Tool'} wants approval\n\n${describeTool(hook.tool_name ?? '', hook.tool_input ?? {})}`.slice(
    0,
    TELEGRAM_LIMIT
  );
  const message = await send(text, {
    reply_markup: {
      inline_keyboard: [
        [
          {text: '✅ Allow', callback_data: `p:${id}:a`},
          {text: '❌ Deny', callback_data: `p:${id}:d`}
        ]
      ]
    }
  });
  if (!message) return null;
  return new Promise<Decision | null>((resolve) => {
    const approval: PendingApproval = {resolve, messageId: message.message_id, text};
    pending.set(id, approval);
    const timer = setTimeout(
      () => pending.has(id) && settle(id, approval, null, '⏱ Timed out, answer it in the terminal'),
      cfg.permissionTimeoutSec * 1000
    );
    signal.addEventListener('abort', () => pending.has(id) && settle(id, approval, null, 'Answered elsewhere'));
    approval.resolve = (decision) => {
      clearTimeout(timer);
      resolve(decision);
    };
  });
}

function authorized(req: Request): boolean {
  const given = Buffer.from(req.headers.get('x-bridge-secret') ?? '');
  const expected = Buffer.from(cfg.secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

Bun.serve({
  hostname: '127.0.0.1',
  port: cfg.port,
  idleTimeout: 0,
  async fetch(req) {
    if (req.method !== 'POST' || !authorized(req)) return new Response('forbidden', {status: 403});
    const {pathname} = new URL(req.url);
    const hook = (await req.json()) as Record<string, any>;
    try {
      if (pathname === '/hook/permission') return Response.json({decision: await requestApproval(hook, req.signal)});
      // Claude Code leaves the hook running when the prompt is answered in the terminal, so close leftovers when the turn ends.
      if (pathname === '/hook/stop') {
        for (const [id, approval] of pending) settle(id, approval, null, 'Answered in the terminal');
      }
      if (pathname === '/hook/stop' && away && typeof hook.last_assistant_message === 'string') {
        await send(`🤖 ${hook.last_assistant_message.trim() || '(done, no text)'}`);
        offerSuggestion(++turn).catch((error) => console.error('suggestion:', error instanceof Error ? error.message : error));
      }
      // permission_prompt is covered by the approval buttons and idle_prompt by the Stop message.
      if (
        pathname === '/hook/notification' &&
        away &&
        !['permission_prompt', 'idle_prompt'].includes(hook.notification_type)
      ) {
        await send(`🔔 ${hook.message ?? hook.notification_type}`);
      }
    } catch (error) {
      console.error(`${pathname}:`, error instanceof Error ? error.message : error);
    }
    return new Response(null, {status: 204});
  }
});

async function poll() {
  // Skip whatever piled up while the bridge was off, so stale messages are not typed into Claude.
  const backlog = await telegram<TgUpdate[]>('getUpdates', {offset: -1, timeout: 0});
  let offset = backlog.length ? backlog[backlog.length - 1].update_id + 1 : 0;
  await send(`🟢 Bridge online → tmux "${cfg.tmuxTarget}". Away mode on.\n\n${HELP}`).catch((error) =>
    console.error(`Cannot message TELEGRAM_ALLOWED_USER_ID (wrong id, or Start not pressed in the bot chat): ${error.message}`)
  );
  if (!cfg.allowedUserId) console.log('TELEGRAM_ALLOWED_USER_ID is not set: DM the bot and the sender id is logged here.');

  for (;;) {
    try {
      const updates = await telegram<TgUpdate[]>(
        'getUpdates',
        {offset, timeout: 50, allowed_updates: ['message', 'callback_query']},
        65_000
      );
      for (const update of updates) {
        offset = update.update_id + 1;
        const handled = update.message ? onMessage(update.message) : update.callback_query && onCallback(update.callback_query);
        await Promise.resolve(handled).catch((error) => {
          console.error('update failed:', error instanceof Error ? error.message : error);
          send(`⚠️ ${error instanceof Error ? error.message : error}`).catch(() => {});
        });
      }
    } catch (error) {
      console.error('poll failed:', error instanceof Error ? error.message : error);
      await Bun.sleep(3000);
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    send('🔴 Bridge offline.')
      .catch(() => {})
      .finally(() => process.exit(0));
  });
}

console.log(`Bridge listening on 127.0.0.1:${cfg.port}, tmux target "${cfg.tmuxTarget}"`);
await poll();
