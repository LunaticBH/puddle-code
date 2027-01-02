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
import type { AgentAdapter, SubscriptionUsageWindow } from '../adapter.js';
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
import type { LoginAnswers } from './login-answers.js';
import { trustedLoginAnswer } from './login-outcome.js';
import { ForeignPathError, assertPuddleOwnedConfigDir } from './owned-dir.js';
import { applyRetentionFloorLogged } from './retention.js';
import type { ProfileSharedConfig } from './shared-config.js';

/**
 * Profile parity (SPEC §5, "Profile parity"; fork protocol 54): how the accounts
 * of one (profile, agent) compare, for the parity panel and the move dialog.
 *
 * Every account is answered on its own. A check that throws fails closed for
 * that account and part only, logged with the error's kind, never its message.
 * Before anything starts the agent for an account, the account's directory
 * must be Puddle's own and its transcript retention floor must be on disk.
 * Replies carry names, states, percentages and digests, never file content,
 * server configuration or command output.
 *
 * The login check goes through the daemon's kept login answers (D4), so a
 * second read within a minute starts no `auth status`. Per account, the login
 * check, the usage read and the config comparison run at the same time.
 */

export interface ParityDeps {
  accounts: Pick<AccountStore, 'list' | 'setLoggedIn'>;
  adapters: Pick<AdapterRegistry, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  paths: Pick<PuddlePaths, 'profilesDir'>;
  sharedConfig: Pick<ProfileSharedConfig, 'isEnabled' | 'inspectAccount'>;
  /** Kept login answers (D4). Absent → every read checks every login live. */
  loginAnswers?: Pick<LoginAnswers, 'check'>;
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

/**
 * What may stop the login check before it starts the agent: null when the
 * check may run. `owned` says whether the directory is Puddle's either way.
 */
function loginRefusal(
  deps: ParityDeps,
  adapter: AgentAdapter,
  account: Account,
  installed: boolean,
  retentionDays: number,
): { refusal: LoginOutcome | null; owned: boolean } {
  let owned = true;
  try {
    assertPuddleOwnedConfigDir(deps.paths, account.config_dir);
  } catch {
    owned = false;
  }
  const refuse = (check: ParityLoginCheck) => ({
    refusal: { check, loggedIn: null, owned },
    owned,
  });
  if (!installed) return refuse('not_installed');
  // Any start of the agent in the directory, the login check included, may
  // start its transcript sweep, so the floor must hold first. The floor also
  // refuses a directory Puddle does not own.
  if (!owned || !applyRetentionFloorLogged(deps.paths, adapter, account, retentionDays)) {
    return refuse('retention_unconfirmed');
  }
  if (!adapter.checkSubscriptionLogin && !adapter.checkLoggedIn) return refuse('unsupported');
  return { refusal: null, owned };
}

/** The live login check, through the kept answers when the daemon keeps them (D4). */
async function checkLogin(
  deps: ParityDeps,
  adapter: AgentAdapter,
  account: Account,
): Promise<LoginOutcome> {
  const live = async () => (await liveLoginCheck(adapter, account)) === true;
  const kind = adapter.checkSubscriptionLogin ? 'subscription' : 'launch';
  try {
    const loggedIn = deps.loginAnswers
      ? await deps.loginAnswers.check(account, kind, live)
      : await live();
    return { check: 'checked', loggedIn, owned: true };
  } catch (error) {
    console.warn(`account ${account.id}: parity login check failed (${errorKind(error)})`);
    return { check: 'failed', loggedIn: null, owned: true };
  }
}

async function login(
  deps: ParityDeps,
  adapter: AgentAdapter,
  account: Account,
  installed: boolean,
  retentionDays: number,
): Promise<LoginOutcome> {
  const { refusal } = loginRefusal(deps, adapter, account, installed, retentionDays);
  return refusal ?? checkLogin(deps, adapter, account);
}

/** Windows the adapter already keeps, fresh and from a read that worked. Starts nothing. */
function keptWindows(adapter: AgentAdapter, account: Account): SubscriptionUsageWindow[] | null {
  if (!adapter.readSubscriptionUsage) return null;
  try {
    const { reading } = adapter.readSubscriptionUsage(account, { refresh: false });
    return reading.fresh && !reading.failed ? (reading.value ?? null) : null;
  } catch (error) {
    console.warn(`account ${account.id}: parity kept usage failed (${errorKind(error)})`);
    return null;
  }
}

/**
 * The account's usage. With fresh live windows from the agent's own report,
 * only windows already kept are added: no usage read starts. Otherwise the
 * read starts with the login check when the stored flag says logged in
 * (`early`), or after a positive answer, and counts only for a positive one.
 */
async function usage(
  adapter: AgentAdapter,
  account: Account,
  owned: boolean,
  outcome: Promise<LoginOutcome>,
  early: boolean,
  now: number,
): Promise<ParityUsage> {
  if (!owned) return NO_USAGE;
  let report = null;
  try {
    report = adapter.liveRateLimits?.(account) ?? null;
  } catch (error) {
    console.warn(`account ${account.id}: parity live report failed (${errorKind(error)})`);
  }
  const live = freshLiveWindows(report, now);
  const read = adapter.subscriptionUsage?.bind(adapter);
  const started = !live && early && read ? read(account) : null;
  // An early read for an account then found logged out is dropped without a report.
  started?.catch(() => undefined);
  const settled = await outcome;
  let probed: SubscriptionUsageWindow[] | null = null;
  if (settled.loggedIn === true) {
    if (live) probed = keptWindows(adapter, account);
    else if (read) {
      try {
        probed = await (started ?? read(account));
      } catch (error) {
        console.warn(`account ${account.id}: parity usage probe failed (${errorKind(error)})`);
      }
    }
  }
  // Capacity only for a verifiably logged-in account, as target selection reads it.
  const capacity = settled.loggedIn === true ? capacityOf(live, probed) : null;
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
    const { refusal, owned } = loginRefusal(
      deps,
      adapter,
      account,
      installed,
      transcriptRetentionDays,
    );
    const checking = refusal ? Promise.resolve(refusal) : checkLogin(deps, adapter, account);
    // The login check and the usage read run at the same time (L3).
    const reading = usage(adapter, account, owned, checking, !refusal && account.logged_in, now);
    const comparing = config(deps, adapter, account, enabled);
    const outcome = await checking;
    // A positive live answer corrects a stale stored flag. A negative one does
    // not: this check ignores API keys, and an owner who launches on a key is
    // logged in for every other purpose. A presence-only "yes" never sets it (K21).
    if (
      outcome.loggedIn === true &&
      !account.logged_in &&
      trustedLoginAnswer(adapter, true) === true
    ) {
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
      usage: await reading,
      config: await comparing,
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
