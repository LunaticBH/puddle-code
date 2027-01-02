import type { Account, LoginCloseResponse, LoginState, Session } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import { ApiError } from '../../http/errors.js';
import { KeyedMutex } from '../../git/mutex.js';
import type { HostBackgroundTasks } from '../../host/lifecycle/background.js';
import type { PuddlePaths } from '../../paths.js';
import type { PtyExitEvent, PtyManager } from '../../pty/pty-manager.js';
import { isBinaryAvailable } from '../binary.js';
import type { AgentAdapter, LoginVerdict } from '../adapter.js';
import type { AdapterRegistry } from '../registry.js';
import type { LoginAnswers } from './login-answers.js';
import { loginOutcome, type LoginPhase } from './login-outcome.js';
import {
  LoginWatches,
  loginFingerprint,
  loginStreamAccount,
  systemLoginClock,
  type EndedWatch,
  type LoginCheckResult,
  type LoginClock,
} from './login-watch.js';
import { applyRetentionFloor } from './retention.js';
import type { HistorySkillInstaller } from './history-skill-installer.js';
import type { ProfileSharedConfig } from './shared-config.js';

/** Settings' re-check runs at most this often per account (K21). */
export const ACCOUNT_VERIFY_INTERVAL_MS = 60_000;

interface LoginEnding {
  exitCode: number;
  ended: EndedWatch | null;
}

/** Adapter-owned auth checks, tracked through daemon shutdown without reading credentials. */
export class AccountObservations {
  private closed = false;
  private readonly mutex = new KeyedMutex();
  private readonly logins = new Map<number, { next: LoginEnding | null }>();
  private readonly watches: LoginWatches;
  private readonly clock: LoginClock;
  private readonly fingerprint: (paths: readonly string[]) => Promise<string>;
  /** When Settings last re-checked each account, keyed by id and creation time. */
  private readonly verified = new Map<string, number>();
  /** Accounts deleted while their login PTY ran: its exit checks nothing. */
  private readonly forgotten = new Set<number>();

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
      /**
       * How a login ended (K21, fork 83): the daemon sends the `account`
       * message with its `login_state`, so the dialog can say so.
       */
      loginState?: (account: Account, state: LoginState) => void;
      /** Terminal views attached to a login stream. Absent → none. */
      loginViewers?: (stream: string) => number;
      /** The login watch's clock and evidence reader. Tests inject them. */
      clock?: LoginClock;
      fingerprint?: (paths: readonly string[]) => Promise<string>;
      /** The host platform; `process.platform` unless a test injects one. */
      platform?: NodeJS.Platform;
      /** Puddle's history skill copy (M14a), brought up to date at startup only. */
      historySkill?: Pick<HistorySkillInstaller, 'account'>;
    },
  ) {
    this.clock = deps.clock ?? systemLoginClock;
    this.fingerprint = deps.fingerprint ?? loginFingerprint;
    this.watches = new LoginWatches({
      ptys: deps.ptys,
      background: deps.background,
      clock: this.clock,
      fingerprint: this.fingerprint,
      viewers: (stream) => deps.loginViewers?.(stream) ?? 0,
      current: (id, createdAt) => {
        try {
          const account = deps.accounts.get(id);
          return account.created_at === createdAt ? account : null;
        } catch {
          return null;
        }
      },
      check: (id, input) => this.login(id, { ...input, renew: false }),
    });
    deps.ptys.on('exit', this.exited);
  }

  /**
   * A login PTY was spawned or reattached (K21): watch it for the sign-in.
   * Opening it again checks at once.
   */
  opened(account: Account): void {
    if (this.closed) return;
    this.forgotten.delete(account.id);
    let adapter;
    try {
      adapter = this.deps.adapters.get(account.agent_type);
    } catch {
      return;
    }
    this.watches.opened(account, adapter);
  }

  /**
   * The login dialog closed by its X, Escape or a click outside (K21): check
   * the sign-in now. A new sign-in with evidence behind it ends the agent.
   * Otherwise a running agent keeps running and watched for
   * `LOGIN_KEEP_OPEN_MS` without a viewer.
   */
  async closeLogin(id: number): Promise<LoginCloseResponse> {
    const account = this.deps.accounts.get(id);
    const stream = `login-${id}`;
    if (this.watches.finishing(id))
      return { logged_in: account.logged_in, login_state: 'signed_in', running: false };
    const closing = this.watches.closing(id);
    const state = closing ? await closing : null;
    // Read again after the check: it may have stored a new flag.
    const now = this.deps.accounts.get(id);
    const running = this.deps.ptys.has(stream, 'agent') && !this.watches.finishing(id);
    return { logged_in: now.logged_in, login_state: state, running };
  }

  /** The account is being deleted: no watch or exit check may follow it (K21). */
  forget(id: number): void {
    this.watches.forget(id);
    if (this.deps.ptys.has(`login-${id}`, 'agent')) this.forgotten.add(id);
  }

  /**
   * Settings, Accounts opened (K21): re-check the profile's accounts in the
   * background, each at most once per `ACCOUNT_VERIFY_INTERVAL_MS`. Accounts
   * whose login runs are left to their watch. Returns how many checks started.
   */
  verify(profileId: string): number {
    if (this.closed) return 0;
    const now = this.clock.now();
    for (const [key, at] of this.verified)
      if (now - at >= ACCOUNT_VERIFY_INTERVAL_MS) this.verified.delete(key);
    const due = this.deps.accounts.list(profileId).filter((account) => {
      if (this.watches.has(account.id)) return false;
      if (this.verified.has(`${account.id}:${account.created_at}`)) return false;
      try {
        return this.unattendedCheck(this.deps.adapters.get(account.agent_type));
      } catch {
        return false;
      }
    });
    if (due.length === 0) return 0;
    if (
      !this.deps.background.startBatch(`account-verify:${profileId}`, due, (account) =>
        this.check(account.id, 'verify'),
      )
    )
      return 0;
    for (const account of due) this.verified.set(`${account.id}:${account.created_at}`, now);
    return due.length;
  }

  /** Stored auth flags can be stale after imports or an external login/logout. */
  refresh(): void {
    if (this.closed) return;
    this.deps.background.startBatch('account-checks', this.deps.accounts.list(), (account) =>
      this.check(account.id, 'startup'),
    );
  }

  private exited = (event: PtyExitEvent): void => {
    if (this.closed || event.term !== 'agent') return;
    const id = loginStreamAccount(event.stream);
    if (id === null) return;
    // Whatever the exit, the login may have changed: the next launch asks again.
    this.deps.loginAnswers?.clear(id);
    const ended = this.watches.end(id);
    if (this.forgotten.delete(id)) return; // its account was deleted
    // The watch verified this sign-in and asked the agent to end.
    if (ended?.finished) return;
    // Any exit code re-checks (K21): agents stay in their TUI after signing
    // in, are closed by a signal, and a Windows console can report -1.
    const ending: LoginEnding = { exitCode: event.exitCode, ended };
    const active = this.logins.get(id);
    if (active) {
      active.next = ending;
      return;
    }
    const state = { next: ending as LoginEnding | null };
    if (
      this.deps.background.start(`login-check:${id}`, async () => {
        try {
          while (state.next) {
            const next = state.next;
            state.next = null;
            await this.ending(id, next);
          }
        } finally {
          this.logins.delete(id);
        }
      })
    )
      this.logins.set(id, state);
  };

  private async ending(id: number, { exitCode, ended }: LoginEnding): Promise<void> {
    const verdict: LoginVerdict = ended ? await ended.verdict : 'pending';
    // New credential metadata is a new login even when the flag stays true.
    let evidence = false;
    if (ended && ended.primed !== null && ended.paths.length > 0)
      evidence = (await this.fingerprint(ended.paths)) !== ended.primed;
    // After the daemon's own abandon kill the exit code is no evidence of a
    // sign-in: it neither renews nor counts for an agent without a check.
    const own = ended?.abandoned !== true;
    await this.login(id, {
      phase: 'ending',
      ...(own ? { exitCode } : {}),
      verdict,
      ...(ended ? { createdAt: ended.createdAt } : {}),
      renew: (own && exitCode === 0) || evidence,
    });
  }

  /**
   * A login check (K21): the watch, a closed dialog or an ended PTY. Stores
   * the outcome and reports how the login ended. Returns `signed_in` only for
   * a sign-in that is new: confirmed while watching, or one that set the flag.
   * Null for a deleted account, a reused id or a check that could not run.
   */
  private login(
    id: number,
    input: {
      /** `close`: the dialog closed while the agent runs, judged as an ending. */
      phase: 'watch' | 'close' | 'ending';
      createdAt?: string;
      exitCode?: number;
      verdict: LoginVerdict;
      renew: boolean;
    },
  ): Promise<LoginCheckResult> {
    return this.mutex.run(`account-auth:${id}`, async () => {
      let outcome;
      try {
        const account = this.deps.accounts.get(id);
        if (input.createdAt !== undefined && account.created_at !== input.createdAt) return null;
        const adapter = this.deps.adapters.get(account.agent_type);
        // Missing binaries must not turn stored credentials into a logout (K21 review).
        if (adapter.checkLoggedIn && !isBinaryAvailable(adapter)) return null;
        const phase: LoginPhase = input.phase === 'close' ? 'ending' : input.phase;
        outcome = await loginOutcome(adapter, account, { ...input, phase });
      } catch {
        // Deleted accounts, unsupported adapters or failed probes leave the flag alone.
        return null;
      }
      const changed =
        outcome.write === null ? false : this.deps.accounts.setLoggedIn(id, outcome.write);
      let account: Account;
      try {
        account = this.deps.accounts.get(id);
      } catch {
        return null; // deleted meanwhile
      }
      let state = outcome.state;
      // A close keeps a re-login running: the old sign-in is no answer.
      if (state === 'signed_in' && input.phase === 'close' && !changed) state = null;
      if (state) this.deps.loginState?.(account, state);
      if (input.renew && outcome.write === true && !changed) this.deps.loginRenewed?.(account);
      return state;
    });
  }

  private check(id: number, mode: 'startup' | 'verify'): Promise<void> {
    const startup = mode === 'startup';
    // A slow startup probe cannot overwrite a newer login result out of order.
    return this.mutex.run(`account-auth:${id}`, async () => {
      let write: boolean | null;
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
          // Puddle's history skill copy (SPEC §5, "History skill"). Its own lock
          // is another key, and nothing waits for this one while holding it.
          // Never throws.
          await this.deps.historySkill?.account(account);
          // Per-launch files of sessions that will not launch on this account
          // again: deleted, archived or migrated away. A resume rewrites its file.
          try {
            await this.collectLaunchSettings(account);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`account ${id}: stale launch settings not collected: ${reason}`);
          }
        }
        // Missing binaries must not turn stored credentials into a logout.
        if (!this.unattendedCheck(adapter) || !isBinaryAvailable(adapter)) return;
        // A presence-only check may clear the flag here but never set it.
        write = (await loginOutcome(adapter, account, { phase: 'boot' })).write;
      } catch {
        // Deleted accounts, unsupported adapters or failed probes leave the flag alone.
        return;
      }
      if (write !== null) this.deps.accounts.setLoggedIn(id, write);
    });
  }

  /**
   * Whether a check nobody started may ask this adapter: it has a check, and
   * that check cannot raise a keyring prompt on this host (K23 review).
   */
  private unattendedCheck(adapter: AgentAdapter): boolean {
    if (!adapter.checkLoggedIn) return false;
    return !adapter.loginCheckKeyring || (this.deps.platform ?? process.platform) === 'win32';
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
    this.watches.close();
    this.deps.ptys.off('exit', this.exited);
    // Already-admitted checks belong to the host background drain.
  }
}
