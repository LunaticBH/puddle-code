import type { Account } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import { applyRetentionFloor } from '../agents/accounts/retention.js';
import type { HistorySkillInstaller } from '../agents/accounts/history-skill-installer.js';
import type { ProfileSharedConfig } from '../agents/accounts/shared-config.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { ApiError } from '../http/errors.js';
import type { PuddlePaths } from '../paths.js';
import { accountHasLiveSession } from './account-activity.js';

export interface AccountPreLaunchDeps {
  paths: Pick<PuddlePaths, 'profilesDir'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  sessions: Pick<SessionStore, 'listByStatus'>;
  runtimes?: Pick<RuntimeStore, 'live'>;
  sharedConfig?: Pick<ProfileSharedConfig, 'applyAccount' | 'prepareLaunch'>;
  /** Puddle's history skill copy (M14a). Absent in tests that do not need it. */
  historySkill?: Pick<HistorySkillInstaller, 'account'>;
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
 * brings Puddle's history skill copy up to date (SPEC §5, "History skill"):
 * one small ledger read on the common path, each rename tried once with no
 * pause, and never a refusal. Then it applies the profile's shared config. That failure never blocks the launch:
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
    // Never throws. A busy copy is left due for a later run (contract T23).
    await this.deps.historySkill?.account(account, { beforeLaunch: true });
    const sharedConfig = this.deps.sharedConfig;
    if (!sharedConfig) return { sharedConfigError: null };
    let sharedConfigError: string | null = null;
    try {
      await sharedConfig.applyAccount(account, {
        accountIdle: !accountHasLiveSession(this.deps, account.id, sessionId),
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
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
