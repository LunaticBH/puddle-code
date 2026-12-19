import type { Account } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { KeyedMutex } from '../../git/mutex.js';
import { historySkillEnabled } from '../../history/skill-setting.js';
import type { PuddlePaths } from '../../paths.js';
import type {
  AgentAdapter,
  HistorySkillOutcome,
  HistorySkillSharedCheck,
  HistorySkillState,
} from '../adapter.js';
import type { AdapterRegistry } from '../registry.js';
import { assertPuddleOwnedConfigDir } from './owned-dir.js';
import type { ProfileSharedConfig } from './shared-config.js';

export interface HistorySkillInstallerDeps {
  accounts: Pick<AccountStore, 'get' | 'list'>;
  adapters: Pick<AdapterRegistry, 'has' | 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  paths: Pick<PuddlePaths, 'profilesDir' | 'profileSharedDir'>;
  sharedConfig: Pick<ProfileSharedConfig, 'isEnabled'>;
  mutex: KeyedMutex;
  /** console.warn by default. */
  log?: (line: string) => void;
}

/** One profile's history skill, read only, for the report (M14b). */
export interface HistorySkillProfileInspection {
  enabled: boolean;
  accounts: { account: Account; state: HistorySkillState }[];
  shared: HistorySkillSharedCheck;
  /**
   * True when the read stopped at `limit` with an account with the hook still
   * unread. An account deleted during the read gives no result but still
   * counts toward the limit, so fewer results than `limit` can come back.
   */
  limited: boolean;
}

/** An inspection asked for while the profile is being deleted. */
export class HistorySkillEndingError extends Error {
  constructor(profileId: string) {
    super(`profile ${profileId} is being deleted`);
    this.name = 'HistorySkillEndingError';
  }
}

type SkillAdapter = AgentAdapter & Required<Pick<AgentAdapter, 'reconcileHistorySkill'>>;

/**
 * Puddle's history skill in each Puddle-owned account (SPEC §5, "History
 * skill"), through the adapter hook `reconcileHistorySkill`. Agent-neutral:
 * an adapter without the hook costs nothing. One lock per account, and the
 * setting is read inside it, so the value stored last decides.
 *
 * It runs only when the owner causes it: account creation and import, the
 * boot reconcile batch, before a launch, and a changed `historySkill` in the
 * settings PATCH. It adds no pause participant and no shutdown step: every
 * caller already runs inside an admission the update pause and shutdown
 * drain (the boot batch on `upkeep`, the routes inside host request
 * admission, the pre-launch step inside session operations).
 */
export class HistorySkillInstaller {
  private readonly ending = new Map<string, number>();
  private readonly runs = new Map<string, Set<Promise<unknown>>>();
  private readonly log: (line: string) => void;

  constructor(private readonly deps: HistorySkillInstallerDeps) {
    this.log = deps.log ?? ((line) => console.warn(line));
  }

  /** The apply run for one account. Never throws and never rejects. */
  async account(account: Account, options?: { beforeLaunch?: boolean }): Promise<void> {
    try {
      const adapter = this.adapterOf(account);
      if (!adapter || this.ending.has(account.profile_id)) return;
      const beforeLaunch = options?.beforeLaunch === true;
      const run = this.deps.mutex.run(this.key(account.id), () =>
        this.apply(account, adapter, beforeLaunch),
      );
      this.track(account.profile_id, run);
      await run;
    } catch {
      // A run never fails its caller: a launch, a route or the boot batch.
    }
  }

  /** A changed setting: each account with the hook, one after the other, in list order. */
  async profileChanged(profileId: string): Promise<void> {
    for (const account of this.deps.accounts.list(profileId)) {
      if (this.adapterOf(account)) await this.account(account);
    }
  }

  /**
   * The report's read (S16): writes nothing, logs nothing and keeps nothing.
   * One account at a time under its lock, at most `limit` accounts with the
   * hook. Rejects with HistorySkillEndingError while the profile is ending.
   */
  async inspectProfile(
    profileId: string,
    options?: { limit?: number },
  ): Promise<HistorySkillProfileInspection> {
    const limit = options?.limit;
    if (limit !== undefined && !(Number.isInteger(limit) && limit > 0))
      throw new TypeError('limit must be a positive integer');
    if (this.ending.has(profileId)) throw new HistorySkillEndingError(profileId);
    const enabled = historySkillEnabled(this.deps.profiles, profileId);
    const accounts: HistorySkillProfileInspection['accounts'] = [];
    let shared: HistorySkillSharedCheck | null = null;
    let inspected = 0;
    let limited = false;
    for (const listed of this.deps.accounts.list(profileId)) {
      const adapter = this.adapterOf(listed);
      if (!adapter) continue;
      if (limit !== undefined && inspected >= limit) {
        limited = true;
        break;
      }
      inspected += 1;
      if (this.ending.has(profileId)) throw new HistorySkillEndingError(profileId);
      const run = this.deps.mutex.run(this.key(listed.id), () =>
        this.inspectOne(listed, adapter, enabled),
      );
      this.track(profileId, run);
      const result = await run;
      if (!result) continue;
      accounts.push({ account: result.account, state: result.state });
      if (shared === null && result.shared !== null) shared = result.shared;
    }
    return { enabled, accounts, shared: shared ?? 'off', limited };
  }

  /** Resolves once a run already holding or waiting for the account's lock has finished. */
  settled(accountId: number): Promise<void> {
    return this.deps.mutex.run(this.key(accountId), async () => {});
  }

  /**
   * Profile deletion: refuses new runs and inspections of the profile, waits
   * for those already tracked, and returns the release.
   */
  async endProfile(profileId: string): Promise<() => void> {
    this.ending.set(profileId, (this.ending.get(profileId) ?? 0) + 1);
    await Promise.allSettled([...(this.runs.get(profileId) ?? [])]);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.ending.get(profileId) ?? 1) - 1;
      if (left <= 0) this.ending.delete(profileId);
      else this.ending.set(profileId, left);
    };
  }

  private key(accountId: number): string {
    return `history-skill:${accountId}`;
  }

  private adapterOf(account: Account): SkillAdapter | null {
    try {
      if (!this.deps.adapters.has(account.agent_type)) return null;
      const adapter = this.deps.adapters.get(account.agent_type);
      return adapter.reconcileHistorySkill ? (adapter as SkillAdapter) : null;
    } catch {
      return null;
    }
  }

  private track(profileId: string, run: Promise<unknown>): void {
    let set = this.runs.get(profileId);
    if (!set) {
      set = new Set();
      this.runs.set(profileId, set);
    }
    set.add(run);
    const forget = () => {
      const current = this.runs.get(profileId);
      if (!current) return;
      current.delete(run);
      if (current.size === 0) this.runs.delete(profileId);
    };
    run.then(forget, forget);
  }

  /** The row as stored now, or null when it was deleted or its id reused. */
  private current(account: Account): Account | null {
    let fresh: Account;
    try {
      fresh = this.deps.accounts.get(account.id);
    } catch {
      return null;
    }
    if (fresh.created_at !== account.created_at) return null;
    return this.ending.has(fresh.profile_id) ? null : fresh;
  }

  private async apply(
    listed: Account,
    adapter: SkillAdapter,
    beforeLaunch: boolean,
  ): Promise<void> {
    const account = this.current(listed);
    if (!account) return;
    const enabled = historySkillEnabled(this.deps.profiles, account.profile_id);
    try {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
    } catch (error) {
      this.log(`account ${account.id}: history skill not updated: ${messageOf(error)}`);
      return;
    }
    let outcome: HistorySkillOutcome;
    try {
      outcome = await adapter.reconcileHistorySkill(account, enabled, {
        inspect: false,
        sharedDir: null,
        beforeLaunch,
      });
    } catch (error) {
      this.log(`account ${account.id}: history skill not updated: ${messageOf(error)}`);
      return;
    }
    // Only a failure is logged, so a copy the owner keeps edited writes no
    // line at every launch.
    if (outcome.state === 'failed')
      this.log(
        `account ${account.id}: history skill not updated: ${outcome.logDetail ?? 'unknown error'}`,
      );
  }

  private async inspectOne(
    listed: Account,
    adapter: SkillAdapter,
    enabled: boolean,
  ): Promise<{
    account: Account;
    state: HistorySkillState;
    shared: HistorySkillSharedCheck | null;
  } | null> {
    const account = this.current(listed);
    if (!account) return null;
    try {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
    } catch {
      return { account, state: 'foreign', shared: null };
    }
    let sharedDir: string | null = null;
    try {
      if (this.deps.sharedConfig.isEnabled(account.profile_id))
        sharedDir = this.deps.paths.profileSharedDir(account.profile_id, adapter.id);
    } catch {
      sharedDir = null;
    }
    try {
      const outcome = await adapter.reconcileHistorySkill(account, enabled, {
        inspect: true,
        sharedDir,
        beforeLaunch: false,
      });
      return { account, state: outcome.state, shared: outcome.shared };
    } catch {
      return { account, state: 'failed', shared: null };
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
