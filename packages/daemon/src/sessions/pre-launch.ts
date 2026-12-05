import type { Account, SessionStatus } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import { applyRetentionFloor } from '../agents/accounts/retention.js';
import type { ProfileSharedConfig } from '../agents/accounts/shared-config.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { ApiError } from '../http/errors.js';
import type { PuddlePaths } from '../paths.js';

const LIVE_STATUSES: SessionStatus[] = ['starting', 'running', 'waiting_input'];

export interface AccountPreLaunchDeps {
  paths: Pick<PuddlePaths, 'profilesDir'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  sessions: Pick<SessionStore, 'listByStatus'>;
  runtimes?: Pick<RuntimeStore, 'live'>;
  sharedConfig?: Pick<ProfileSharedConfig, 'applyAccount' | 'prepareLaunch'>;
}

/** What the pre-launch step left for the caller to report. */
export interface PreLaunchOutcome {
  /** Why the shared config apply failed (a path at most), or null. */
  sharedConfigError: string | null;
}

/**
 * The pre-launch step (SPEC §5, "Pre-launch apply"). Session create, resume
 * and migrate run it for the account that will launch, before anything else
 * changes and before the launch is dispatched, so the runtime owner reads
 * account files the daemon has finished writing.
 *
 * It raises the profile's transcript retention floor first. A floor that
 * cannot be confirmed on disk refuses the launch with 409
 * `retention_unconfirmed`, because the first agent run would start the
 * agent's own transcript sweep with whatever value the account holds. Then it
 * applies the profile's shared config. That failure never blocks the launch:
 * it is logged by account and returned for the caller to raise as a notice.
 * Last, given the directory the agent starts in, it lets the adapter write
 * the session's per-launch files (Claude's per-repository memory settings),
 * or remove them while shared config is off. A failure there is reported the
 * same way and never blocks the launch either.
 */
export class AccountPreLaunch {
  constructor(private readonly deps: AccountPreLaunchDeps) {}

  async prepare(
    sessionId: string,
    account: Account,
    adapter: AgentAdapter,
    launchDir?: string,
  ): Promise<PreLaunchOutcome> {
    const { transcriptRetentionDays } = this.deps.profiles.getSettings(account.profile_id);
    try {
      applyRetentionFloor(this.deps.paths, adapter, account, transcriptRetentionDays);
    } catch (error) {
      // Messages from the floor name a path at most, never file content.
      console.warn(
        `account ${account.id}: transcript retention floor not confirmed: ${reason(error)}`,
      );
      throw ApiError.conflict(
        'retention_unconfirmed',
        `Puddle could not confirm the transcript retention floor in the settings of account '${account.label}', so the session did not start. The daemon log names the file.`,
      );
    }
    const sharedConfig = this.deps.sharedConfig;
    if (!sharedConfig) return { sharedConfigError: null };
    let sharedConfigError: string | null = null;
    try {
      await sharedConfig.applyAccount(account, {
        accountIdle: this.accountIdle(account.id, sessionId),
      });
    } catch (error) {
      console.warn(`account ${account.id}: shared config not applied: ${reason(error)}`);
      sharedConfigError = reason(error);
    }
    if (launchDir === undefined) return { sharedConfigError };
    try {
      await sharedConfig.prepareLaunch(account, sessionId, launchDir, transcriptRetentionDays);
    } catch (error) {
      console.warn(`account ${account.id}: launch settings not written: ${reason(error)}`);
      sharedConfigError ??= reason(error);
    }
    return { sharedConfigError };
  }

  /**
   * Whether no session other than `sessionId` is live on the account: no
   * runtime owner bound to it, and no session row in a live status. A row
   * whose status lags behind its owner, or the other way round, counts as
   * live, so the answer errs towards busy.
   */
  private accountIdle(accountId: number, sessionId: string): boolean {
    const owners = this.deps.runtimes?.live() ?? [];
    const owned = owners.some(
      (owner) => owner.account_id === accountId && owner.active_session_id !== sessionId,
    );
    if (owned) return false;
    return !this.deps.sessions
      .listByStatus(LIVE_STATUSES)
      .some((session) => session.account_id === accountId && session.id !== sessionId);
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
