import type { Account } from '@puddle/shared';
import type { AgentAdapter } from '../../agents/adapter.js';
import { modelFamilyOf, sessionFamily, windowsFor } from '../../agents/accounts/account-checks.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import { RECENT_LIMIT_MAX_USED } from './target.js';

/**
 * When an account's limit resets for one session (SPEC §5, "Auto-continue";
 * K13). Only the agent's live report (for Claude Code, the status line) gives
 * a reset as a time. The usage reader's windows carry it as free text, which
 * nothing here parses, so a limit known only from them has no known reset.
 *
 * The windows that count are the session's (K19, `windowsFor`), and of those
 * the ones at or past the recent limit rule's percentage are what holds the
 * account. The reset is the latest of theirs, since every one must clear. A
 * window that already reset no longer holds it. A holding window without a
 * reset time, or one that cannot be read, leaves the reset unknown. A report
 * dated in the future is distrusted. An older one is still read: within a
 * window usage only grows, and the time it resets does not move.
 *
 * A limit whose text named a model the adapter places (K19) is held by that
 * model's window. A report that carries no window of that model, as Claude's
 * status line never does, knows no reset for it, whatever its other windows
 * read (K13 review).
 */

const FUTURE_SKEW_MS = 60_000;

/** The session a reset is read for: its stored model, and the model its limit named. */
export interface ResetScope {
  model: string | null;
  limitModel: string | null;
}

/** The time in ms at which `account` stops being held for the session, or null when unknown. */
export function accountResetTime(
  adapter: Pick<AgentAdapter, 'liveRateLimits' | 'usageScopes'>,
  account: Account,
  scope: ResetScope,
  now: number,
  heldAt: number = now,
): number | null {
  const report = adapter.liveRateLimits?.(account) ?? null;
  if (!report) return null;
  const captured = Date.parse(report.captured_at);
  if (!Number.isFinite(captured) || captured > now + FUTURE_SKEW_MS) return null;
  // A limit of one model is held by that model's window. Claude's status line
  // carries none, so the account's windows would give a reset that leaves the
  // model held: unknown then (K13 review).
  const limited = modelFamilyOf(adapter, scope.limitModel);
  if (
    limited !== null &&
    !report.windows.some((window) => familyOf(adapter, window.key) === limited)
  )
    return null;
  const applies = windowsFor(adapter, sessionFamily(adapter, scope.model, scope.limitModel));
  let latest: number | null = null;
  for (const window of report.windows) {
    // A percentage that is not a number holds the account too.
    if (!applies(window.key) || window.used_percentage < RECENT_LIMIT_MAX_USED) continue;
    if (window.resets_at === null) return null;
    const resets = Date.parse(window.resets_at);
    if (!Number.isFinite(resets)) return null;
    // `heldAt` is when the account was held: now for a live owner, or the
    // last evidence of an owner a reboot took (K26.15), whose reset may have
    // passed since.
    if (resets <= heldAt) continue;
    latest = latest === null ? resets : Math.max(latest, resets);
  }
  return latest;
}

/** The family one live window holds, or null for every model or when the adapter fails. */
function familyOf(adapter: Pick<AgentAdapter, 'usageScopes'>, key: string): string | null {
  try {
    return adapter.usageScopes?.windowFamily(key) ?? null;
  } catch {
    return null;
  }
}

export interface ResetReaderDeps {
  accounts: Pick<AccountStore, 'get'>;
  adapters: Pick<AdapterRegistry, 'get'>;
  now?: () => number;
}

/** `accountResetTime` by account id. An adapter hook that throws knows no reset. */
export function resetTimeReader(
  deps: ResetReaderDeps,
): (accountId: number, scope: ResetScope, heldAt?: number) => number | null {
  return (accountId, scope, heldAt) => {
    try {
      const account = deps.accounts.get(accountId);
      const adapter = deps.adapters.get(account.agent_type);
      const now = deps.now?.() ?? Date.now();
      return accountResetTime(adapter, account, scope, now, heldAt ?? now);
    } catch {
      return null;
    }
  };
}

/**
 * When Puddle tries again, in plain words, in the host's time zone and the
 * 24-hour clock the chat's limit banner uses: "at 13:00 UTC" the same day,
 * "on 6 Dec at 02:00 UTC" on another. The zone is named (K13 review): the
 * banner's own reset time is in the browser's zone, which on an SSH host can
 * differ, and naming it keeps both true without a wire change.
 */
export function tryAgainText(resetAt: number, now: number, timeZone?: string): string {
  // A reset that passed while no daemon ran (K26.15): the entry is due at once.
  if (resetAt <= now)
    return `The reset ${when(resetAt, now, timeZone)} has passed, so Puddle tries again now.`;
  return `Puddle will try again after the reset ${when(resetAt, now, timeZone)}.`;
}

/** "at 13:00 UTC" the same day as `now`, "on 6 Dec at 02:00 UTC" on another. */
function when(resetAt: number, now: number, timeZone?: string): string {
  const zone = timeZone === undefined ? {} : { timeZone };
  const clock = new Intl.DateTimeFormat('en-GB', {
    ...zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).format(resetAt);
  const day = new Intl.DateTimeFormat('en-GB', {
    ...zone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  if (day.format(resetAt) === day.format(now)) return `at ${clock}`;
  const date = new Intl.DateTimeFormat('en-GB', { ...zone, day: 'numeric', month: 'short' }).format(
    resetAt,
  );
  return `on ${date} at ${clock}`;
}
