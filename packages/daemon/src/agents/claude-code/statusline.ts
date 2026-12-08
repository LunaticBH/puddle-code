import { stableNodePath } from '../stable-node.js';
import {
  CLAUDE_NODE_DISPATCHER,
  installClaudeHookDispatcher as installHookDispatcher,
  claudeShellCommand,
} from './jobs/hooks.js';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { updateJsonFile } from '../accounts/json-file.js';
import { legacyHelperCommand, writeManagedHelper } from '../managed-helpers.js';
import { windowsShellTokens } from '../windows-hook-command.js';

/**
 * Live per-session usage capture for claude-code, via the documented
 * statusLine mechanism (SPEC §5). Claude Code invokes a status-line command
 * on every session update, passing a JSON payload on stdin. We point that at
 * a tiny helper (run by its owner's pinned Node) which records the
 * fields we surface — context-window fill and cost — into a puddle-owned file
 * in the managed account, and prints a compact line for the terminal.
 *
 * This is credential-free and documented: it reads no tokens, only the usage
 * numbers Claude Code already computes.
 *
 * Payload fields consumed (verified against Claude Code 2.1.209):
 *   context_window.used_percentage  — 0..100 or null before the first turn
 *   cost.total_cost_usd             — ~0 for subscription accounts (unmetered)
 *   model.display_name
 *
 * Also consumed when present (account switching P13):
 *   rate_limits.five_hour / rate_limits.seven_day — each { used_percentage
 *   0..100, resets_at epoch seconds }. Absent at 2.1.209. The documentation
 *   (checked December 2026) says they appear only for Pro, Max and Ultra
 *   plans, only after the session's first API response, and that either
 *   window may be missing. The strings of the installed 2.1.303 binary,
 *   read without running it, agree: each window is built as
 *   { used_percentage, resets_at } with resets_at in seconds, and
 *   `rate_limits` is added only when a window (or a gateway spend_limit,
 *   which Puddle ignores) exists. A real signed-in payload has not been
 *   captured.
 * Rate limits are account-wide, so they suit this one file per account. Each
 * update rewrites the whole snapshot: an update without them (a session
 * before its first response) leaves no windows, never stale ones. The
 * windows are as fresh as that session's last API response, which may be
 * older than `captured_at`. The `/usage` probe stays the fallback.
 */
const STATUS_FILE = 'puddle-status.json';
const HELPER_FILE = 'puddle-statusline.mjs';
const INPUT_BYTES = 64 * 1024;
const STATUS_BYTES = 4096;
const MODEL_CHARACTERS = 256;
const RATE_LIMIT_WINDOWS = ['five_hour', 'seven_day'] as const;
/** Epoch seconds past which a reset time is not believable (year 5138). */
const MAX_RESETS_AT = 1e11;

export const CLAUDE_STATUSLINE_SOURCE = `import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const out = process.env.PUDDLE_AGENT_HELPER_DIR && process.env.CLAUDE_CONFIG_DIR
  ? join(process.env.CLAUDE_CONFIG_DIR, '${STATUS_FILE}')
  : fileURLToPath(new URL('./${STATUS_FILE}', import.meta.url));
let raw = '';
let bytes = 0;
let refused = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  if (refused) return;
  bytes += Buffer.byteLength(d);
  if (bytes > ${INPUT_BYTES}) { refused = true; raw = ''; return; }
  raw += d;
});
process.stdin.on('error', () => { refused = true; raw = ''; });
process.stdin.on('end', () => {
  if (refused) return;
  let line = '';
  try {
    const j = JSON.parse(raw);
    const ctx = j.context_window?.used_percentage ?? null;
    const cost = j.cost?.total_cost_usd;
    const model = j.model?.display_name;
    const snapshot = {
      captured_at: new Date().toISOString(),
      context_used_percentage: typeof ctx === 'number' && Number.isFinite(ctx) && ctx >= 0 && ctx <= 100 ? ctx : null,
      total_cost_usd: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null,
      model: typeof model === 'string' && model.length <= ${MODEL_CHARACTERS} ? model.replace(/[\\x00-\\x1f\\x7f]/g, '') : null,
    };
    const limits = j.rate_limits;
    const windows = {};
    if (limits && typeof limits === 'object' && !Array.isArray(limits)) {
      for (const key of ${JSON.stringify(RATE_LIMIT_WINDOWS).replace(/"/g, "'")}) {
        const w = limits[key];
        if (!w || typeof w !== 'object' || Array.isArray(w)) continue;
        const used = w.used_percentage;
        if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) continue;
        const at = w.resets_at;
        windows[key] = {
          used_percentage: used,
          resets_at: typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= ${MAX_RESETS_AT} ? at : null,
        };
      }
    }
    if (Object.keys(windows).length > 0) snapshot.rate_limits = windows;
    writeFileSync(out, JSON.stringify(snapshot), { mode: 0o600 });
    line =
      (snapshot.model ?? '') +
      (snapshot.context_used_percentage != null
        ? \`  ctx \${Math.round(snapshot.context_used_percentage)}%\`
        : '');
  } catch {
    line = '';
  }
  process.stdout.write(line);
});
`;

export interface ClaudeLiveUsage {
  captured_at: string;
  context_used_percentage: number | null;
  total_cost_usd: number | null;
  model: string | null;
}

export type ClaudeRateLimitWindowKey = (typeof RATE_LIMIT_WINDOWS)[number];

export interface ClaudeRateLimitWindow {
  used_percentage: number;
  /** ISO time the window resets, or null when the payload gave none. */
  resets_at: string | null;
}

/** The account's rate-limit windows from the last status line update. */
export type ClaudeRateLimits = { captured_at: string } & Record<
  ClaudeRateLimitWindowKey,
  ClaudeRateLimitWindow | null
>;

/**
 * The status-line command: the Claude dispatcher running the helper. Claude
 * Code's status line has only a shell form, so on Windows this is the one
 * string cmd.exe, Windows PowerShell and Git Bash all run alike (see
 * `windowsShellCommand`), naming the writer's stable Node (stableNodePath).
 */
export function claudeStatusLineCommand(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
  node: string = stableNodePath(platform),
): string {
  return claudeShellCommand(configDir, HELPER_FILE, [], platform, node);
}

const isNode = (token: string) => /^node(?:\.exe)?$/i.test(win32.basename(token));
const samePath = (a: string, b: string) =>
  a.replaceAll('\\', '/').toLowerCase() === b.replaceAll('\\', '/').toLowerCase();

/**
 * Whether a Windows status-line command is one Puddle wrote, with whatever Node
 * the writer had: the dispatcher form (plain or encoded), the earlier fork's
 * direct `node helper` form, or exactly the POSIX `/bin/sh` line that earlier
 * builds of this port wrote on Windows, where no shell can run it. Anything
 * with extra arguments is the user's.
 */
function managedWindowsStatusLine(command: string, configDir: string): boolean {
  if (command === claudeShellCommand(configDir, HELPER_FILE, [], 'linux')) return true;
  const tokens = windowsShellTokens(command);
  if (!tokens || !isNode(tokens[0]!)) return false;
  if (tokens.length === 2) return samePath(tokens[1]!, win32.join(configDir, HELPER_FILE));
  return (
    tokens.length === 3 &&
    samePath(tokens[1]!, win32.join(configDir, CLAUDE_NODE_DISPATCHER)) &&
    tokens[2] === HELPER_FILE
  );
}

/**
 * Installs the helper and points settings.json at it — but never clobbers a
 * status line the user (or an imported account) already configured.
 */
export function installStatusLine(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
): void {
  writeManagedHelper(join(configDir, HELPER_FILE), CLAUDE_STATUSLINE_SOURCE);
  installHookDispatcher(configDir, platform);
  const command = claudeStatusLineCommand(configDir, platform);
  // A corrupt settings file is replaced by one carrying only our line. The
  // write is atomic and never follows a symlinked settings.json.
  updateJsonFile(
    join(configDir, 'settings.json'),
    (settings) => {
      const previous = settings['statusLine'];
      if (previous !== undefined) {
        if (
          !previous ||
          typeof previous !== 'object' ||
          !('type' in previous) ||
          previous.type !== 'command' ||
          !('command' in previous) ||
          (previous.command !== command &&
            !legacyHelperCommand(previous.command, join(configDir, HELPER_FILE)) &&
            !(
              platform === 'win32' &&
              typeof previous.command === 'string' &&
              managedWindowsStatusLine(previous.command, configDir)
            ))
        )
          return undefined;
      }
      settings['statusLine'] = {
        ...(previous && typeof previous === 'object' ? previous : {}),
        type: 'command',
        command,
      };
      return settings;
    },
    { onCorrupt: 'replace' },
  );
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

function capturedAt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value));
}

/** The status file's object, read bounded and never through a link. */
function readStatusSnapshot(configDir: string): Record<string, unknown> | null {
  const file = join(configDir, STATUS_FILE);
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let value: unknown;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > STATUS_BYTES) return null;
      // One bounded buffer also catches a file that grows after inspection.
      const buffer = Buffer.alloc(STATUS_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const count = readSync(fd, buffer, size, buffer.length - size, size);
        if (!count) break;
        size += count;
      }
      if (size > STATUS_BYTES) return null;
      value = JSON.parse(buffer.subarray(0, size).toString('utf8')) as unknown;
    } finally {
      closeSync(fd);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The most recent captured live-usage snapshot, or null if none yet. */
export function readLiveUsage(configDir: string): ClaudeLiveUsage | null {
  const snap = readStatusSnapshot(configDir);
  if (
    !snap ||
    !capturedAt(snap.captured_at) ||
    !(
      snap.context_used_percentage === null ||
      (finite(snap.context_used_percentage) && snap.context_used_percentage <= 100)
    ) ||
    !(snap.total_cost_usd === null || finite(snap.total_cost_usd)) ||
    !(
      snap.model === null ||
      (typeof snap.model === 'string' && snap.model.length <= MODEL_CHARACTERS)
    )
  )
    return null;
  return {
    captured_at: snap.captured_at,
    context_used_percentage: snap.context_used_percentage,
    total_cost_usd: snap.total_cost_usd,
    model: snap.model,
  };
}

/**
 * The account's rate-limit windows from the last status line update, or null
 * when that update carried none or the stored record is malformed. Internal
 * for now: auto-continue target selection reads it through the adapter's
 * `liveRateLimits`, and no route returns it.
 */
export function readLiveRateLimits(configDir: string): ClaudeRateLimits | null {
  const snap = readStatusSnapshot(configDir);
  if (!snap || !capturedAt(snap.captured_at)) return null;
  const stored = snap.rate_limits;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const record = stored as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length === 0 ||
    keys.some((key) => !(RATE_LIMIT_WINDOWS as readonly string[]).includes(key))
  )
    return null;
  const result: ClaudeRateLimits = {
    captured_at: snap.captured_at,
    five_hour: null,
    seven_day: null,
  };
  for (const key of RATE_LIMIT_WINDOWS) {
    if (!(key in record)) continue;
    const window = record[key];
    if (!window || typeof window !== 'object' || Array.isArray(window)) return null;
    const { used_percentage: used, resets_at: at } = window as Record<string, unknown>;
    if (!finite(used) || used > 100) return null;
    if (at !== null && !(finite(at) && at > 0 && at <= MAX_RESETS_AT)) return null;
    result[key] = {
      used_percentage: used,
      resets_at: at === null ? null : new Date(at * 1000).toISOString(),
    };
  }
  return result;
}
