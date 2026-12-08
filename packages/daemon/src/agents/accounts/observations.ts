import type { Account, Session } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import { ApiError } from '../../http/errors.js';
import { KeyedMutex } from '../../git/mutex.js';
import type { HostBackgroundTasks } from '../../host/lifecycle/background.js';
import type { PuddlePaths } from '../../paths.js';
import type { PtyExitEvent, PtyManager } from '../../pty/pty-manager.js';
import { isBinaryAvailable } from '../binary.js';
import type { AdapterRegistry } from '../registry.js';
import type { LoginAnswers } from './login-answers.js';
import { applyRetentionFloor } from './retention.js';
import type { ProfileSharedConfig } from './shared-config.js';

/** Adapter-owned auth checks, tracked through daemon shutdown without reading credentials. */
export class AccountObservations {
  private closed = false;
  private readonly mutex = new KeyedMutex();
  private readonly logins = new Map<number, { dirty: boolean }>();

  constructor(
    private readonly deps: {
      accounts: AccountStore;
      adapters: AdapterRegistry;
      profiles: Pick<ProfileStore, 'getSettings'>;
      paths: Pick<PuddlePaths, 'profilesDir'>;
      sharedConfig: Pick<ProfileSharedConfig, 'applyAccountLogged'> &
        Partial<Pick<ProfileSharedConfig, 'collectLaunchSettings'>>;
      /** Session rows, for collecting stale per-launch files. Optional in tests. */
      sessions?: Pick<SessionStore, 'get'>;
      ptys: PtyManager;
      background: HostBackgroundTasks;
      /**
       * A login PTY exited and the account is logged in, as it already was:
       * no flag change announces it, yet it may be another login (another
       * subscription), so what was kept for the old one is wrong.
       */
      loginRenewed?: (account: Account) => void;
      /** Kept login answers (D4): any exit of an account's login terminal clears its own. */
      loginAnswers?: Pick<LoginAnswers, 'clear'>;
    },
  ) {
    deps.ptys.on('exit', this.exited);
  }

  /** Stored auth flags can be stale after imports or an external login/logout. */
  refresh(): void {
    if (this.closed) return;
    this.deps.background.startBatch('account-checks', this.deps.accounts.list(), (account) =>
      this.check(account.id, true),
    );
  }

  private exited = (event: PtyExitEvent): void => {
    if (this.closed) return;
    const match = /^login-([0-9]+)$/.exec(event.stream);
    if (!match) return;
    const id = Number(match[1]);
    // Whatever the exit, the login may have changed: the next launch asks again.
    this.deps.loginAnswers?.clear(id);
    if (event.exitCode !== 0) return;
    const active = this.logins.get(id);
    if (active) {
      active.dirty = true;
      return;
    }
    const state = { dirty: true };
    if (
      this.deps.background.start(`login-check:${id}`, async () => {
        try {
          do {
            state.dirty = false;
            await this.check(id, false);
          } while (state.dirty);
        } finally {
          this.logins.delete(id);
        }
      })
    )
      this.logins.set(id, state);
  };

  private check(id: number, startup: boolean): Promise<void> {
    // A slow startup probe cannot overwrite a newer login result out of order.
    return this.mutex.run(`account-auth:${id}`, async () => {
      let loggedIn: boolean;
      try {
        const account = this.deps.accounts.get(id);
        const adapter = this.deps.adapters.get(account.agent_type);
        if (startup) {
          try {
            adapter.reconcileConfigDir?.(account);
          } catch (error) {
            // A refused or failed setup write must not skip the login probe.
            // The message names a path at most, never file content.
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`account ${id}: config directory reconcile failed: ${reason}`);
          }
          // After the installers have repaired a corrupt settings file, and
          // before any login or usage probe can start the agent's sweep.
          try {
            const { transcriptRetentionDays } = this.deps.profiles.getSettings(account.profile_id);
            applyRetentionFloor(this.deps.paths, adapter, account, transcriptRetentionDays);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`account ${id}: transcript retention floor not applied: ${reason}`);
          }
          // The profile's shared config, when it is on (SPEC §5). After the
          // floor, so a failure here can never leave the floor unwritten.
          try {
            await this.deps.sharedConfig.applyAccountLogged(account);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`account ${id}: shared config not applied: ${reason}`);
          }
          // Per-launch files of sessions that will not launch on this account
          // again: deleted, archived or migrated away. A resume rewrites its file.
          try {
            await this.collectLaunchSettings(account);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`account ${id}: stale launch settings not collected: ${reason}`);
          }
          // Missing binaries must not turn stored credentials into a logout.
          if (!adapter.checkLoggedIn || !isBinaryAvailable(adapter)) return;
        }
        // Some login flows exit zero even when cancelled; use the native check
        // where available. Agents without that hook retain their exit evidence.
        loggedIn = adapter.checkLoggedIn ? await adapter.checkLoggedIn(account) : true;
      } catch {
        // Deleted accounts, unsupported adapters or failed probes leave the flag alone.
        return;
      }
      const changed = this.deps.accounts.setLoggedIn(id, loggedIn);
      if (startup || !loggedIn || changed) return;
      try {
        this.deps.loginRenewed?.(this.deps.accounts.get(id));
      } catch {
        // Deleted meanwhile: nothing is kept for it.
      }
    });
  }

  private async collectLaunchSettings(account: Account): Promise<void> {
    const collect = this.deps.sharedConfig.collectLaunchSettings;
    const sessions = this.deps.sessions;
    if (!collect || !sessions) return;
    await collect.call(this.deps.sharedConfig, account, (sessionId) => {
      let session: Pick<Session, 'account_id' | 'status'>;
      try {
        session = sessions.get(sessionId);
      } catch (error) {
        // Only a missing row means the session is gone. Any other failure
        // aborts the pass, so no file is removed on a guess.
        if (error instanceof ApiError && error.status === 404) return false;
        throw error;
      }
      return session.account_id === account.id && session.status !== 'archived';
    });
  }

  close(): void {
    this.closed = true;
    this.deps.ptys.off('exit', this.exited);
    // Already-admitted checks belong to the host background drain.
  }
}
