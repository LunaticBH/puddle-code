import type { Account } from '@puddle/shared';
import { restoreCurrentDirectorySearch, setEnv } from '@puddle/shared/node/platform';
import type { SubscriptionUsageRead, SubscriptionUsageWindow } from '../adapter.js';
import { withAccountProbe } from '../accounts/probes.js';
import { execAgent } from '../agent-process.js';
import { BackgroundRefresh } from '../background-refresh.js';
import { withAgentViewOff } from './agent-view.js';

/**
 * Subscription rate-limit usage — the "session / weekly" windows Claude
 * Code's `/usage` view shows — fetched by asking the CLI itself:
 * `claude -p /usage` prints them as plain text (verified against 2.1.209).
 * Credential-free: puddle reads no tokens; the CLI authenticates with the
 * account's own config dir exactly as an interactive session would.
 *
 * Gotcha (verified 2.1.209): an ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN in
 * the environment takes auth precedence over the subscription login and the
 * windows are silently omitted — so the probe runs with `scrubbedEnv`.
 *
 * Every fetch spawns a claude process, so results are kept per account in a
 * `BackgroundRefresh`: one probe per account at a time, a success reused for
 * 5 minutes and a failure kept for 5 minutes (roadmap responsiveness L2), so a
 * failing account is not asked again on every read. Any failure — missing
 * binary, timeout, logged-out account, unrecognised output — counts as a
 * failure, and the UI shows nothing rather than wrong numbers. Only a reader
 * starts a probe: nothing here runs on a timer.
 */

const SUCCESS_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 5 * 60_000;
/** Accounts kept at once; a host has a handful. */
const MAX_ACCOUNTS = 64;
const PROBE_TIMEOUT_MS = 30_000;

/** `Current session: 43% used · resets Jul 14 at 6:49am (America/Los_Angeles)` */
const WINDOW_LINE = /^Current ([^:]+):\s*(\d+(?:\.\d+)?)% used(?:\s*·\s*resets\s+(.+))?$/;

/** Exported for tests. Returns null when no window line is present. */
export function parseUsageOutput(stdout: string): SubscriptionUsageWindow[] | null {
  const windows: SubscriptionUsageWindow[] = [];
  for (const line of stdout.split('\n')) {
    const match = WINDOW_LINE.exec(line.trim());
    if (!match) continue;
    const [, label, pct, resets] = match as unknown as [string, string, string, string?];
    windows.push({
      key: label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, ''),
      label,
      used_percentage: Number(pct),
      // The timezone parenthetical is dropped — "Jul 20 at 4am" reads fine.
      resets: resets?.replace(/\s*\([^)]*\)\s*$/, '').trim() || null,
    });
  }
  return windows.length > 0 ? windows : null;
}

/**
 * The environment for every short `claude` check (`env.ts` says why), with
 * Claude Code's agent view turned off after the scrub (`agent-view.ts`).
 * Exported for tests. Windows environment names are case-insensitive, so there
 * the credentials and nested-session markers are scrubbed under any spelling
 * and the configuration directory replaces every other spelling of its key.
 */
export function scrubbedEnv(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
  base: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  if (platform === 'win32') {
    for (const key of Object.keys(env)) {
      const name = key.toUpperCase();
      if (
        name === 'ANTHROPIC_API_KEY' ||
        name === 'ANTHROPIC_AUTH_TOKEN' ||
        name === 'CLAUDECODE' ||
        name.startsWith('CLAUDE_CODE_')
      )
        delete env[key];
    }
    restoreCurrentDirectorySearch(env, platform);
    setEnv(env, 'CLAUDE_CONFIG_DIR', configDir, platform);
    // After the scrub, which takes every CLAUDE_CODE_* name (peer agents X53).
    return withAgentViewOff(env, platform);
  }
  delete env['ANTHROPIC_API_KEY'];
  delete env['ANTHROPIC_AUTH_TOKEN'];
  for (const key of Object.keys(env)) {
    if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_')) delete env[key];
  }
  env['CLAUDE_CONFIG_DIR'] = configDir;
  return withAgentViewOff(env, platform);
}

/** No window lines: the probe ran but has nothing to show. A fixed message, never the output. */
class NoUsageWindows extends Error {
  constructor() {
    super('no usage windows in the output');
    this.name = 'NoUsageWindows';
  }
}

/**
 * The cache key: the row id alone could name a later account after a delete,
 * so the creation time is part of it.
 */
const keyOf = (account: Pick<Account, 'id' | 'created_at'>) =>
  `${account.id}:${account.created_at}`;

export interface SubscriptionUsageProbe {
  /** The fresh windows, waiting for a probe when there are none; null on failure. */
  fetch(account: Account): Promise<SubscriptionUsageWindow[] | null>;
  /** What there is at once; with `refresh`, a stale reading starts one background probe. */
  read(account: Account, options: { refresh: boolean }): SubscriptionUsageRead;
  /** Drops the account's windows and any probe in flight (logout, login, deletion). */
  clear(account: Account): void;
}

/** Exported for tests, which inject the clock. The adapter uses one shared probe. */
export function createSubscriptionUsageProbe(
  options: { now?: () => number } = {},
): SubscriptionUsageProbe {
  const now = options.now ?? Date.now;
  const cache = new BackgroundRefresh<SubscriptionUsageWindow[]>({
    successTtlMs: SUCCESS_TTL_MS,
    failureTtlMs: FAILURE_TTL_MS,
    maxKeys: MAX_ACCOUNTS,
    now,
  });
  const probe = (account: Account) => async () => {
    // Counted as account activity (`accounts/probes.ts`).
    const { stdout } = await withAccountProbe(account.config_dir, () =>
      execAgent('claude', ['-p', '/usage'], {
        env: scrubbedEnv(account.config_dir),
        timeout: PROBE_TIMEOUT_MS,
      }),
    );
    const windows = parseUsageOutput(stdout);
    if (!windows) throw new NoUsageWindows();
    // Dated when the probe ran, since the cache can answer for five minutes.
    const capturedAt = new Date(now()).toISOString();
    return windows.map((window) => ({ ...window, captured_at: capturedAt }));
  };
  return {
    async fetch(account) {
      const reading = await cache.current(keyOf(account), probe(account));
      return reading.failed ? null : (reading.value ?? null);
    },
    read(account, { refresh }) {
      const key = keyOf(account);
      const settled = refresh ? cache.refresh(key, probe(account)) : null;
      return {
        reading: cache.read(key),
        settled: settled ? settled.then(() => undefined) : null,
      };
    },
    clear(account) {
      cache.clear(keyOf(account));
    },
  };
}

const shared = createSubscriptionUsageProbe();

export function fetchSubscriptionUsage(
  account: Account,
): Promise<SubscriptionUsageWindow[] | null> {
  return shared.fetch(account);
}

export function readSubscriptionUsage(
  account: Account,
  options: { refresh: boolean },
): SubscriptionUsageRead {
  return shared.read(account, options);
}

export function clearSubscriptionUsage(account: Account): void {
  shared.clear(account);
}
