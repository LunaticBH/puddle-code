import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { Account } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { KeyedMutex } from '../../git/mutex.js';
import type { PuddlePaths } from '../../paths.js';
import type { SharedConfigHooks, SharedConfigReport } from '../adapter.js';
import type { AdapterRegistry } from '../registry.js';
import { ForeignPathError, assertPuddleOwnedConfigDir } from './owned-dir.js';

export interface ProfileSharedConfigDeps {
  accounts: Pick<AccountStore, 'list'>;
  adapters: AdapterRegistry;
  profiles: Pick<ProfileStore, 'getSettings'>;
  paths: Pick<PuddlePaths, 'profilesDir' | 'profileSharedDir'>;
  mutex: KeyedMutex;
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
 * Callers: account creation, each account's startup reconcile, and turning
 * the setting on. Every method is idempotent.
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

  /** Applies to every account of the profile, logging failures by account. */
  async applyProfile(profileId: string): Promise<void> {
    for (const account of this.deps.accounts.list(profileId)) {
      await this.applyAccountLogged(account);
    }
  }

  /**
   * Brings one account up to date. Null when the setting is off or the agent
   * has no shared config. Throws when a directory is not Puddle's, the ledger
   * is corrupt or a write fails.
   */
  async applyAccount(account: Account): Promise<SharedConfigReport | null> {
    const hooks = this.hooksFor(account.agent_type);
    if (!hooks || !this.enabled(account.profile_id)) return null;
    return this.deps.mutex.run(this.key(account.agent_type, account.profile_id), async () => {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
      const shared = this.ensureSharedDir(account.profile_id, account.agent_type, hooks);
      return hooks.apply(account, shared.dir);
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
      return hooks.inspect(account, this.sharedDir(account.profile_id, account.agent_type, false));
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

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
