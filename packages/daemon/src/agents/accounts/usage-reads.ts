import type { Account, AccountUsage } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import type { PuddlePaths } from '../../paths.js';
import type { AgentAdapter, AgentUsage, AgentUsageSplit, UsageAttribution } from '../adapter.js';
import { BackgroundRefresh } from '../background-refresh.js';
import type { AdapterRegistry } from '../registry.js';
import { errorKind } from './account-checks.js';
import { applyRetentionFloorLogged } from './retention.js';
import { usageAttribution } from './usage-attribution.js';
import { loadConversationRuns } from './usage-runs.js';

export interface UsageReadDeps {
  /** `list` tells a scan whether the profile has another account of the agent (K18). */
  accounts: Pick<AccountStore, 'get' | 'list'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  paths: Pick<PuddlePaths, 'profilesDir'>;
  /**
   * The runtime owners' history, read by each scan to credit every counted
   * turn to the account that answered it (K18). Absent → every transcript an
   * account reads counts as its own, as before.
   */
  sessions?: Pick<SessionStore, 'conversationRunsPage'>;
  /** Told when a background read ended with something new (the account change event). */
  usageRefreshed?: (account: Account) => void;
  now?: () => number;
  /** How long an account's first read waits for its scan. Tests set 0: no wait at all. */
  historyFirstWaitMs?: number;
}

/**
 * The handler for a changed login: the adapter's kept usage described the
 * old login, so it is dropped (and a read in flight discarded) before the
 * change is announced. A failure to clear is logged by its name only.
 */
export function loginChanged(
  adapters: Pick<AdapterRegistry, 'get'>,
  announce: (account: Account) => void,
): (account: Account) => void {
  return (account) => {
    try {
      adapters.get(account.agent_type).clearAccountCaches?.(account);
    } catch (error) {
      console.warn(`account ${account.id}: usage not cleared (${errorKind(error)})`);
    }
    announce(account);
  };
}

/** The account's own totals, and apart from them what it may share with another account. */
function splitUsage(value: AgentUsageSplit | null): {
  value: AgentUsage | null;
  shared?: AgentUsage;
} {
  if (!value) return { value: null };
  const { shared, ...own } = value;
  return shared ? { value: own, shared } : { value: own };
}

/** Token totals stay fresh this long; a later read rescans behind its answer. */
const HISTORY_TTL_MS = 30_000;
/** A failed scan is not repeated sooner than this. */
const HISTORY_FAILURE_TTL_MS = 5 * 60_000;
/** The first read of an account waits this long for its scan, then answers without it. */
const HISTORY_FIRST_WAIT_MS = 100;
const HISTORY_ACCOUNTS = 64;

const usageKey = (account: Pick<Account, 'id' | 'created_at'>) =>
  `${account.id}:${account.created_at}`;

/**
 * What the usage reply reads behind its answer (roadmap responsiveness L2): the
 * agent's history totals, kept here, and its subscription windows, kept by the
 * adapter. Neither is awaited past a short first wait. A read that finds a
 * stale value starts one refresh per account, and when it ends the account
 * change event tells the browser to read again. Nothing runs without a read,
 * and nothing runs on a timer. Provider-neutral: the adapter owns its probe.
 */
export function accountUsageReads(deps: UsageReadDeps) {
  const now = deps.now ?? Date.now;
  const firstWaitMs = deps.historyFirstWaitMs ?? HISTORY_FIRST_WAIT_MS;
  const history = new BackgroundRefresh<AgentUsageSplit | null>({
    successTtlMs: HISTORY_TTL_MS,
    failureTtlMs: HISTORY_FAILURE_TTL_MS,
    maxKeys: HISTORY_ACCOUNTS,
    now,
  });
  // One waiter per account and kind, however many reads arrive meanwhile.
  const watching = new Set<string>();
  const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());

  /** Tells the browser to read again, unless the account went away meanwhile. */
  const announce = (account: Account) => {
    if (!deps.usageRefreshed) return;
    let current: Account;
    try {
      current = deps.accounts.get(account.id);
    } catch {
      return; // deleted: the result belongs to no one
    }
    if (current.created_at !== account.created_at) return;
    deps.usageRefreshed(current);
  };

  const watch = (kind: string, account: Account, settled: Promise<boolean>) => {
    const key = `${kind}:${usageKey(account)}`;
    if (watching.has(key)) return;
    watching.add(key);
    void settled.then((changed) => {
      watching.delete(key);
      if (changed) announce(account);
    });
  };

  return {
    async history(
      adapter: AgentAdapter,
      account: Account,
    ): Promise<{ value: AgentUsage | null; shared?: AgentUsage; at?: string | null }> {
      const scan = adapter.usageStats?.bind(adapter);
      if (!scan) return { value: null };
      const key = usageKey(account);
      const before = history.read(key);
      const runs = deps.sessions;
      const pending = history.refresh(key, async () => {
        // Read inside the refresh, so the runs are as current as the files.
        let attribution: UsageAttribution | undefined;
        if (runs) {
          const held = await loadConversationRuns(runs, account.profile_id, account.agent_type);
          // Read after the runs' pages, so an account added meanwhile counts.
          const accounts = deps.accounts
            .list(account.profile_id)
            .filter((other) => other.agent_type === account.agent_type)
            .map((other) => other.id);
          attribution = usageAttribution(account.id, held, accounts);
        }
        return (await scan(account, attribution)) ?? null;
      });
      if (pending && before.value === undefined && firstWaitMs > 0) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          pending,
          new Promise<void>((resolve) => (timer = setTimeout(resolve, firstWaitMs))),
        ]);
        clearTimeout(timer);
      }
      const reading = history.read(key);
      const answered = JSON.stringify(reading.value ?? null);
      if (pending && reading.running) {
        watch(
          'history',
          account,
          pending.then((after) => JSON.stringify(after.value ?? null) !== answered),
        );
      }
      return { ...splitUsage(reading.value ?? null), at: iso(reading.capturedAt) };
    },

    /**
     * Subscription windows come from the agent's own CLI (credential-free);
     * only a logged-in account can answer. The probe is a print-mode agent
     * run, which can start the agent's own transcript sweep, so a refresh
     * starts only once the floor is on disk (SPEC §5).
     */
    subscription(
      adapter: AgentAdapter,
      account: Account,
    ): Pick<AccountUsage, 'subscription' | 'subscription_state'> {
      if (!account.logged_in || !adapter.readSubscriptionUsage) return { subscription: null };
      const { transcriptRetentionDays } = deps.profiles.getSettings(account.profile_id);
      const refresh = applyRetentionFloorLogged(
        deps.paths,
        adapter,
        account,
        transcriptRetentionDays,
      );
      const { reading, settled } = adapter.readSubscriptionUsage(account, { refresh });
      if (settled)
        watch(
          'windows',
          account,
          settled.then(() => true),
        );
      const windows = reading.value;
      return {
        // Only the declared window fields, dated by the probe that read them.
        subscription: windows
          ? {
              windows: windows.map(({ key, label, used_percentage, resets }) => ({
                key,
                label,
                used_percentage,
                resets,
              })),
              captured_at: iso(reading.capturedAt),
            }
          : null,
        // Current only while fresh: stale windows that no read can replace
        // (the floor is unconfirmed) are unavailable, not current.
        subscription_state: reading.running
          ? 'refreshing'
          : reading.fresh && !reading.failed && windows
            ? 'current'
            : 'unavailable',
      };
    },

    /** Forgets what is kept for a deleted account. */
    forget(account: Account, adapter: AgentAdapter | null) {
      history.clear(usageKey(account));
      adapter?.clearAccountCaches?.(account);
    },
  };
}
