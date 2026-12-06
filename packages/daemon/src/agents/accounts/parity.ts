import {
  sharedConfigCategorySchema,
  type Account,
  type ConnectorsCheckResponse,
  type ParityAccount,
  type ParityConfig,
  type ParityConfigCategory,
  type ParityConnectors,
  type ParityLoginCheck,
  type ParityUsage,
  type ProfileParity,
  type SharedConfigCategory,
} from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { PuddlePaths } from '../../paths.js';
import type { AgentAdapter } from '../adapter.js';
import { isBinaryAvailable } from '../binary.js';
import type { AdapterRegistry } from '../registry.js';
import {
  CHECK_CONCURRENCY,
  capacityOf,
  errorKind,
  freshLiveWindows,
  liveLoginCheck,
  mapBounded,
} from './account-checks.js';
import { JsonFileError } from './json-file.js';
import { ForeignPathError, assertPuddleOwnedConfigDir } from './owned-dir.js';
import { applyRetentionFloorLogged } from './retention.js';
import type { ProfileSharedConfig } from './shared-config.js';

/**
 * Profile parity (SPEC §5, "Profile parity"; protocol 28.44): how the accounts
 * of one (profile, agent) compare, for the parity panel and the move dialog.
 *
 * Every account is answered on its own. A check that throws fails closed for
 * that account and part only, logged with the error's kind, never its message.
 * Before anything starts the agent for an account, the account's directory
 * must be Puddle's own and its transcript retention floor must be on disk.
 * Replies carry names, states, percentages and digests, never file content,
 * server configuration or command output.
 */

export interface ParityDeps {
  accounts: Pick<AccountStore, 'list' | 'setLoggedIn'>;
  adapters: Pick<AdapterRegistry, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  paths: Pick<PuddlePaths, 'profilesDir'>;
  sharedConfig: Pick<ProfileSharedConfig, 'isEnabled' | 'inspectAccount'>;
  now?: () => number;
}

const NOT_CHECKED: ParityConnectors = { state: 'not_checked', names: [], missing: [] };

const NO_USAGE: ParityUsage = {
  windows: null,
  captured_at: null,
  live_report: null,
  remaining_percentage: null,
  source: null,
};

/** The account's login, after the owned-directory check and the retention floor. */
interface LoginOutcome {
  check: ParityLoginCheck;
  loggedIn: boolean | null;
  /** Whether the directory is Puddle's, so its files may be read. */
  owned: boolean;
}

async function login(
  deps: ParityDeps,
  adapter: AgentAdapter,
  account: Account,
  installed: boolean,
  retentionDays: number,
): Promise<LoginOutcome> {
  let owned = true;
  try {
    assertPuddleOwnedConfigDir(deps.paths, account.config_dir);
  } catch {
    owned = false;
  }
  if (!installed) return { check: 'not_installed', loggedIn: null, owned };
  // Any start of the agent in the directory, the login check included, may
  // start its transcript sweep, so the floor must hold first. The floor also
  // refuses a directory Puddle does not own.
  if (!owned || !applyRetentionFloorLogged(deps.paths, adapter, account, retentionDays)) {
    return { check: 'retention_unconfirmed', loggedIn: null, owned };
  }
  if (!adapter.checkSubscriptionLogin && !adapter.checkLoggedIn) {
    return { check: 'unsupported', loggedIn: null, owned };
  }
  try {
    return { check: 'checked', loggedIn: (await liveLoginCheck(adapter, account)) === true, owned };
  } catch (error) {
    console.warn(`account ${account.id}: parity login check failed (${errorKind(error)})`);
    return { check: 'failed', loggedIn: null, owned };
  }
}

async function usage(
  adapter: AgentAdapter,
  account: Account,
  outcome: LoginOutcome,
  now: number,
): Promise<ParityUsage> {
  if (!outcome.owned) return NO_USAGE;
  let report = null;
  try {
    report = adapter.liveRateLimits?.(account) ?? null;
  } catch (error) {
    console.warn(`account ${account.id}: parity live report failed (${errorKind(error)})`);
  }
  const live = freshLiveWindows(report, now);
  let probed = null;
  if (outcome.loggedIn === true && adapter.subscriptionUsage) {
    try {
      probed = await adapter.subscriptionUsage(account);
    } catch (error) {
      console.warn(`account ${account.id}: parity usage probe failed (${errorKind(error)})`);
    }
  }
  // Capacity only for a verifiably logged-in account, as target selection reads it.
  const capacity = outcome.loggedIn === true ? capacityOf(live, probed) : null;
  return {
    windows:
      probed?.map(({ key, label, used_percentage, resets }) => ({
        key,
        label,
        used_percentage,
        resets,
      })) ?? null,
    captured_at: probed?.find((window) => window.captured_at)?.captured_at ?? null,
    live_report:
      report && live
        ? {
            captured_at: report.captured_at,
            windows: live.map(({ key, used_percentage, resets_at }) => ({
              key,
              used_percentage,
              resets_at,
            })),
          }
        : null,
    remaining_percentage: capacity?.remaining ?? null,
    source: capacity?.source ?? null,
  };
}

function retention(adapter: AgentAdapter, account: Account, owned: boolean): number | null {
  if (!owned || !adapter.transcriptRetentionDays) return null;
  try {
    return adapter.transcriptRetentionDays(account);
  } catch (error) {
    console.warn(`account ${account.id}: parity retention read failed (${errorKind(error)})`);
    return null;
  }
}

function emptyCategories(): Record<SharedConfigCategory, ParityConfigCategory> {
  const entries = sharedConfigCategorySchema.options.map(
    (category): [SharedConfigCategory, ParityConfigCategory] => [
      category,
      { checked: false, items: [] },
    ],
  );
  return Object.fromEntries(entries) as Record<SharedConfigCategory, ParityConfigCategory>;
}

async function config(
  deps: ParityDeps,
  adapter: AgentAdapter,
  account: Account,
  enabled: boolean,
): Promise<ParityConfig> {
  const categories = emptyCategories();
  const hooks = adapter.sharedConfig;
  if (!enabled || !hooks) return { shared_config: enabled, error: null, categories };
  let report;
  try {
    report = await deps.sharedConfig.inspectAccount(account);
  } catch (error) {
    console.warn(`account ${account.id}: parity config comparison failed (${errorKind(error)})`);
    const code =
      error instanceof ForeignPathError
        ? 'foreign_config_dir'
        : error instanceof JsonFileError && error.code === 'corrupt'
          ? 'corrupt_ledger'
          : 'failed';
    return { shared_config: true, error: code, categories };
  }
  const items = report?.items ?? [];
  const covered = hooks.categories ?? [...new Set(items.map((item) => item.category))];
  for (const category of covered) categories[category].checked = true;
  for (const item of items) {
    categories[item.category].checked = true;
    categories[item.category].items.push({
      name: item.name,
      state: item.state,
      ...(item.account_sha256 !== undefined ? { account_sha256: item.account_sha256 } : {}),
      ...(item.shared_sha256 !== undefined ? { shared_sha256: item.shared_sha256 } : {}),
    });
  }
  return { shared_config: true, error: null, categories };
}

function accountsOf(deps: ParityDeps, profileId: string, agentType: string): Account[] {
  return deps.accounts.list(profileId).filter((account) => account.agent_type === agentType);
}

/** GET /api/profiles/:id/parity: every account of the agent in the profile, in account order. */
export async function profileParity(
  deps: ParityDeps,
  profileId: string,
  agentType: string,
): Promise<ProfileParity> {
  const adapter = deps.adapters.get(agentType);
  const accounts = accountsOf(deps, profileId, agentType);
  const installed = accounts.length > 0 && isBinaryAvailable(adapter);
  const { transcriptRetentionDays } = deps.profiles.getSettings(profileId);
  const enabled = deps.sharedConfig.isEnabled(profileId);
  const now = deps.now?.() ?? Date.now();

  const entries = await mapBounded(accounts, CHECK_CONCURRENCY, async (account) => {
    const outcome = await login(deps, adapter, account, installed, transcriptRetentionDays);
    // A positive live answer corrects a stale stored flag. A negative one does
    // not: this check ignores API keys, and an owner who launches on a key is
    // logged in for every other purpose.
    if (outcome.loggedIn === true && !account.logged_in) {
      try {
        deps.accounts.setLoggedIn(account.id, true);
      } catch (error) {
        console.warn(`account ${account.id}: login flag not updated (${errorKind(error)})`);
      }
    }
    return {
      account_id: account.id,
      label: account.label,
      logged_in: outcome.loggedIn,
      login_check: outcome.check,
      retention_days: retention(adapter, account, outcome.owned),
      usage: await usage(adapter, account, outcome, now),
      config: await config(deps, adapter, account, enabled),
      connectors: NOT_CHECKED,
    } satisfies ParityAccount;
  });

  return {
    agent_type: agentType,
    connectors_url: adapter.connectors?.manageUrl ?? null,
    accounts: entries,
  };
}

/**
 * POST /api/profiles/:id/parity/connectors: lists each logged-in account's
 * connectors through the agent, which may start every configured server for
 * a health check, so it runs only on request. `missing` is the union of
 * every listed account's names less the account's own.
 */
export async function checkConnectors(
  deps: ParityDeps,
  profileId: string,
  agentType: string,
): Promise<ConnectorsCheckResponse> {
  const adapter = deps.adapters.get(agentType);
  const hooks = adapter.connectors;
  const accounts = accountsOf(deps, profileId, agentType);
  const installed = accounts.length > 0 && isBinaryAvailable(adapter);
  const { transcriptRetentionDays } = deps.profiles.getSettings(profileId);

  const listed = await mapBounded(accounts, CHECK_CONCURRENCY, async (account) => {
    const state = (value: ParityConnectors['state'], names: string[] = []) => ({
      account_id: account.id,
      state: value,
      names,
    });
    if (!hooks) return state('unsupported');
    const outcome = await login(deps, adapter, account, installed, transcriptRetentionDays);
    if (outcome.check === 'checked' && outcome.loggedIn !== true) return state('logged_out');
    if (outcome.check !== 'checked' && outcome.check !== 'unsupported') {
      return state(outcome.check === 'failed' ? 'failed' : outcome.check);
    }
    try {
      const names = await hooks.list(account);
      if (names === null) return state('failed');
      return state(names.length > 0 ? 'checked' : 'not_listed', names);
    } catch (error) {
      console.warn(`account ${account.id}: connectors check failed (${errorKind(error)})`);
      return state('failed');
    }
  });

  const union = [...new Set(listed.flatMap((entry) => entry.names))];
  return {
    agent_type: agentType,
    connectors_url: hooks?.manageUrl ?? null,
    accounts: listed.map(({ account_id, state, names }) => ({
      account_id,
      connectors: {
        state,
        names,
        missing:
          state === 'checked' || state === 'not_listed'
            ? union.filter((name) => !names.includes(name))
            : [],
      },
    })),
  };
}
