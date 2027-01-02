import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type {
  Account,
  SharedConfigAccountReport,
  SharedConfigCategory,
  SharedConfigItem,
} from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { KeyedMutex } from '../../git/mutex.js';
import type { PuddlePaths } from '../../paths.js';
import type {
  SharedApplyContext,
  SharedConfigHooks,
  SharedConfigReport,
  SharedItemExpectation,
} from '../adapter.js';
import type { AdapterRegistry } from '../registry.js';
import { ForeignPathError, assertPuddleOwnedConfigDir } from './owned-dir.js';
import { accountProbeRunning } from './probes.js';

export interface ProfileSharedConfigDeps {
  accounts: Pick<AccountStore, 'list'>;
  adapters: AdapterRegistry;
  profiles: Pick<ProfileStore, 'getSettings'>;
  paths: Pick<PuddlePaths, 'profilesDir' | 'profileSharedDir' | 'profileSessionsDir'>;
  mutex: KeyedMutex;
  /**
   * Whether no live session uses the account, for every apply that does not
   * bring its own answer (startup, account creation, the routes, turning the
   * setting on). Absent → busy.
   */
  isAccountIdle?: (accountId: number) => boolean;
}

/**
 * Shared profile config (SPEC §5, "Shared profile config"). While a profile's
 * `sharedAgentConfig` setting is on, each agent with `sharedConfig` hooks gets
 * one folder, `profiles/<id>/shared/<agent>/`, whose files are copied into
 * every account of that (profile, agent). The adapter decides which files.
 * This manager decides when, checks that every directory involved is one
 * Puddle owns, and serialises all work for one (profile, agent) under
 * `shared-config:<agent>:<profile>`.
 *
 * Callers: account creation, each account's startup reconcile, turning the
 * setting on, and the apply, adopt and reset routes (fork protocol 49). Apply
 * is idempotent. Adopt and reset are owner actions on one item.
 */
export class ProfileSharedConfig {
  constructor(private readonly deps: ProfileSharedConfigDeps) {}

  private hooksFor(agentType: string): SharedConfigHooks | null {
    if (!this.deps.adapters.has(agentType)) return null;
    return this.deps.adapters.get(agentType).sharedConfig ?? null;
  }

  private key(agentType: string, profileId: string): string {
    return `shared-config:${agentType}:${profileId}`;
  }

  private enabled(profileId: string): boolean {
    return this.deps.profiles.getSettings(profileId).sharedAgentConfig === true;
  }

  /**
   * Turning the setting on: creates each agent's shared folder, seeds it once
   * (the adapter never replaces an existing file) and applies it to every
   * account of the profile. Failures are logged, never thrown.
   */
  async enable(profileId: string): Promise<void> {
    for (const adapter of this.deps.adapters.list()) {
      const hooks = adapter.sharedConfig;
      if (!hooks) continue;
      await this.deps.mutex.run(this.key(adapter.id, profileId), async () => {
        try {
          const shared = this.ensureSharedDir(profileId, adapter.id, hooks);
          if (!shared.seeded) hooks.seed(shared.dir);
        } catch (error) {
          console.warn(
            `profile ${profileId}: shared ${adapter.id} config not seeded: ${reason(error)}`,
          );
        }
      });
    }
    await this.applyProfile(profileId);
  }

  /**
   * Throws `SharedConfigInvalid` when any agent's shared folder holds
   * something an apply would refuse (an adapter's `check` hook). Writes
   * nothing, not even a missing shared folder.
   */
  async checkProfile(profileId: string): Promise<void> {
    for (const adapter of this.deps.adapters.list()) {
      const check = adapter.sharedConfig?.check;
      if (!check) continue;
      await this.deps.mutex.run(this.key(adapter.id, profileId), async () => {
        check(this.sharedDir(profileId, adapter.id, false));
      });
    }
  }

  /** Whether the profile's `sharedAgentConfig` setting is on. */
  isEnabled(profileId: string): boolean {
    return this.enabled(profileId);
  }

  /**
   * Applies to every account of the profile, logging failures by account. The
   * reply has one entry per account whose agent has shared config, in account
   * order. A failed account carries the error message (a path at most) and no
   * items. Empty while the setting is off.
   */
  async applyProfile(profileId: string): Promise<SharedConfigAccountReport[]> {
    const reports: SharedConfigAccountReport[] = [];
    for (const account of this.deps.accounts.list(profileId)) {
      if (!this.hooksFor(account.agent_type)) continue;
      const entry = { account_id: account.id, agent_type: account.agent_type };
      try {
        const report = await this.applyAccount(account);
        if (report) reports.push({ ...entry, items: report.items, error: null });
      } catch (error) {
        console.warn(`account ${account.id}: shared config not applied: ${reason(error)}`);
        reports.push({ ...entry, items: [], error: reason(error) });
      }
    }
    return reports;
  }

  /**
   * "Make this the shared version" (SPEC §5): copies one account's item into
   * the shared folder, then applies the profile so every account whose copy
   * still matches its ledger receives it. Null when the agent has no such
   * item or the setting is off. `expected` holds the digests the owner reviewed
   * (fork protocol 50). Throws `SharedItemRefusal`, `ForeignPathError` or a
   * ledger error without writing.
   */
  async adoptItem(
    account: Account,
    category: SharedConfigCategory,
    name: string,
    expected: SharedItemExpectation = {},
  ): Promise<SharedConfigAccountReport[] | null> {
    const item = await this.itemAction(account, (hooks, dir) =>
      hooks.adopt(account, dir, category, name, expected),
    );
    return item ? this.applyProfile(account.profile_id) : null;
  }

  /**
   * "Use shared" (SPEC §5): replaces one account's item with the shared
   * version, even a local change. Null and throws as for `adoptItem`.
   */
  async resetItem(
    account: Account,
    category: SharedConfigCategory,
    name: string,
    expected: SharedItemExpectation = {},
  ): Promise<SharedConfigAccountReport | null> {
    const item = await this.itemAction(account, (hooks, dir) =>
      hooks.reset(account, dir, category, name, expected),
    );
    if (!item) return null;
    return { account_id: account.id, agent_type: account.agent_type, items: [item], error: null };
  }

  private async itemAction(
    account: Account,
    act: (hooks: SharedConfigHooks, sharedDir: string) => SharedConfigItem | null,
  ): Promise<SharedConfigItem | null> {
    const hooks = this.hooksFor(account.agent_type);
    if (!hooks || !this.enabled(account.profile_id)) return null;
    return this.deps.mutex.run(this.key(account.agent_type, account.profile_id), async () => {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
      const shared = this.ensureSharedDir(account.profile_id, account.agent_type, hooks);
      return act(hooks, shared.dir);
    });
  }

  /**
   * Brings one account up to date. Null when the setting is off or the agent
   * has no shared config. Throws when a directory is not Puddle's, the ledger
   * is corrupt or a write fails. The pre-launch step passes its own context,
   * which leaves the launching session out. Every other caller gets the
   * `isAccountIdle` answer, read under the mutex just before the apply.
   *
   * Either way an agent process Puddle itself runs in the account (a login
   * check, a usage probe, a connectors listing) makes the account busy. It is
   * read in the same synchronous step as the adapter's apply, so no probe can
   * start between the check and the write.
   */
  async applyAccount(
    account: Account,
    context?: SharedApplyContext,
  ): Promise<SharedConfigReport | null> {
    const hooks = this.hooksFor(account.agent_type);
    if (!hooks || !this.enabled(account.profile_id)) return null;
    return this.deps.mutex.run(this.key(account.agent_type, account.profile_id), async () => {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
      const shared = this.ensureSharedDir(account.profile_id, account.agent_type, hooks);
      const sessionsIdle = context?.accountIdle ?? this.idle(account.id);
      const accountIdle = sessionsIdle && !accountProbeRunning(account.config_dir);
      return hooks.apply(account, shared.dir, { accountIdle });
    });
  }

  /** The `isAccountIdle` answer. A check that throws reads as busy, which only defers writes. */
  private idle(accountId: number): boolean {
    try {
      return this.deps.isAccountIdle?.(accountId) ?? false;
    } catch (error) {
      console.warn(
        `account ${accountId}: activity check failed (${errorName(error)}), treated as busy`,
      );
      return false;
    }
  }

  /**
   * The per-launch part of the pre-launch step (SPEC §5, "Per-repository
   * shared memory"): lets the adapter write the session's per-launch files,
   * or remove them while the setting is off, so a launch never carries a
   * file from an earlier one. A no-op for an agent without the hook. Throws
   * when a directory is not Puddle's or the adapter fails.
   */
  async prepareLaunch(
    account: Account,
    sessionId: string,
    launchDir: string,
    retentionDays: number,
  ): Promise<void> {
    const hooks = this.hooksFor(account.agent_type);
    const launchSettings = hooks?.launchSettings;
    if (!hooks || !launchSettings) return;
    await this.deps.mutex.run(this.key(account.agent_type, account.profile_id), async () => {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
      const sharedDir = this.enabled(account.profile_id)
        ? this.ensureSharedDir(account.profile_id, account.agent_type, hooks).dir
        : null;
      await launchSettings.call(hooks, account, {
        sessionId,
        launchDir,
        sharedDir,
        storeRoot: this.deps.paths.profileSessionsDir(account.profile_id, account.agent_type),
        retentionDays,
      });
    });
  }

  /**
   * Removes the account's stale per-launch files (SPEC §5, "Per-repository
   * shared memory") of sessions `keep` rejects, whether the setting is on or
   * off, so files from when it was on go too. Runs under the same mutex as
   * `prepareLaunch`, after the owned-directory check. 0 for an agent without
   * the hook.
   */
  async collectLaunchSettings(
    account: Account,
    keep: (sessionId: string) => boolean,
  ): Promise<number> {
    const hooks = this.hooksFor(account.agent_type);
    const collect = hooks?.collectLaunchSettings;
    if (!hooks || !collect) return 0;
    return this.deps.mutex.run(this.key(account.agent_type, account.profile_id), async () => {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
      return collect.call(hooks, account, keep);
    });
  }

  /** `applyAccount` that logs a failure by account id (a path at most) and returns null. */
  async applyAccountLogged(account: Account): Promise<SharedConfigReport | null> {
    try {
      return await this.applyAccount(account);
    } catch (error) {
      console.warn(`account ${account.id}: shared config not applied: ${reason(error)}`);
      return null;
    }
  }

  /** The comparison `applyAccount` would act on, writing nothing at all. */
  async inspectAccount(account: Account): Promise<SharedConfigReport | null> {
    const hooks = this.hooksFor(account.agent_type);
    if (!hooks || !this.enabled(account.profile_id)) return null;
    return this.deps.mutex.run(this.key(account.agent_type, account.profile_id), async () => {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
      return hooks.compare(account, this.sharedDir(account.profile_id, account.agent_type, false));
    });
  }

  /**
   * The shared folder, created when missing. A folder created here is seeded
   * at once, so the setting stored as on by any path (settings sync to an
   * older daemon, for one) still gets the seed on the first apply. Seeding
   * only a new folder means an owner who deletes the shared file later keeps
   * it deleted. When the seed fails the new, empty folder is removed again so
   * the next call retries. Runs under the (profile, agent) mutex.
   */
  private ensureSharedDir(
    profileId: string,
    agentType: string,
    hooks: SharedConfigHooks,
  ): { dir: string; seeded: boolean } {
    let created = false;
    const dir = this.sharedDir(profileId, agentType, true, () => {
      created = true;
    });
    if (!created) return { dir, seeded: false };
    try {
      hooks.seed(dir);
    } catch (error) {
      try {
        rmdirSync(dir);
      } catch {
        // Not empty or already gone: the next call sees an existing folder.
      }
      throw error;
    }
    return { dir, seeded: true };
  }

  /**
   * The (profile, agent) shared folder. Each level below the profiles
   * directory is checked with lstat before it is used or created, so a
   * symlinked level can never make Puddle create or read anything outside the
   * profiles tree. With `create` false a missing level is left missing.
   * `onCreatedLeaf` runs when this call created the final level.
   */
  private sharedDir(
    profileId: string,
    agentType: string,
    create: boolean,
    onCreatedLeaf?: () => void,
  ): string {
    const { profilesDir } = this.deps.paths;
    const dir = this.deps.paths.profileSharedDir(profileId, agentType);
    const rel = relative(profilesDir, dir);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new ForeignPathError(dir, 'outside the Puddle profiles directory');
    }
    let current = profilesDir;
    for (const segment of rel.split(sep)) {
      current = join(current, segment);
      let stat;
      try {
        stat = lstatSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if (!create) return dir;
        mkdirSync(current, { mode: 0o700 });
        if (current === dir) onCreatedLeaf?.();
        continue;
      }
      if (stat.isSymbolicLink()) throw new ForeignPathError(current, 'is a symlink');
      if (!stat.isDirectory()) throw new ForeignPathError(current, 'not a directory');
    }
    assertPuddleOwnedConfigDir(this.deps.paths, dir);
    return dir;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
