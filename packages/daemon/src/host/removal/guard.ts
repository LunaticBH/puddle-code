import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hostUpdateTerminal } from '@puddle/shared';
import { readHostUpdateLedger } from '@puddle/shared/node/host-control';
import { readSelector, trustedOwners, windowsAclProblem } from '@puddle/shared/node/platform';
import { runCompilationCommand, type CompilationCommandRunner } from '../../compilation/process.js';
import { acquireHostClaim } from '../../security/claims.js';
import { requireEndedUpdateWorker } from '../../updates/worker/lifetime.js';
import { readUpdateWorker } from '../../updates/worker/supervisor.js';
import { requireEndedUpdateRecoveryWorkers } from '../../updates/recovery/worker/records.js';
import { acquireInstallationLockFor } from '../installation/lock.js';
import {
  acquireRuntimeController,
  acquireRuntimeControllerWhenAvailable,
} from '../../runtime/ownership/storage.js';
import type { HostMemoryContentionTiming } from '../../runtime/resources/host/contention.js';
import {
  resolveWindowsRemovalSeams,
  type ResolvedWindowsRemovalSeams,
  type WindowsRemovalSeams,
} from './windows/seams.js';

export interface HostRemovalGuardOptions {
  /** The host platform; process.platform by default. */
  platform?: NodeJS.Platform;
  /** Windows only: what removal reaches outside this process (tests replace it). */
  windows?: WindowsRemovalSeams;
}

/** Retain exclusion across supervisor shutdown, offline disposition and final file handling. */
export class HostRemovalGuard {
  private active = true;
  /** Reserved from the first attempt: refuses a second acquisition and release. */
  private controlling = false;
  /** Set only once the controller claim is held and returned. */
  private owned = false;
  private readonly canonicalHome: string;
  /** Windows only: the seams every Windows removal step reaches through. */
  readonly windows: ResolvedWindowsRemovalSeams | null;
  private constructor(
    readonly home: string,
    private readonly claims: Array<{ release(): void }>,
    private readonly installation: { descriptor: number; release(): void },
    readonly platform: NodeJS.Platform,
    windows: WindowsRemovalSeams | undefined,
  ) {
    this.canonicalHome = realpathSync(home);
    this.windows = platform === 'win32' ? resolveWindowsRemovalSeams(home, windows) : null;
  }

  static acquire(home: string, options: HostRemovalGuardOptions = {}): HostRemovalGuard {
    const platform = options.platform ?? process.platform;
    const claims: Array<{ release(): void }> = [];
    let installation: { descriptor: number; release(): void } | undefined;
    try {
      claims.push(acquireHostClaim(home, 'host-update-coordinator'));
      claims.push(acquireHostClaim(home, 'host-update-execution'));
      // Windows: one attempt, as flock's LOCK_NB (lock.ts).
      installation = acquireInstallationLockFor(home, platform);
      // Preserve the configured spelling used by installed service arguments.
      const guard = new HostRemovalGuard(home, claims, installation, platform, options.windows);
      guard.requireHeld(home);
      guard.requirePrivateWindowsRecords();
      return guard;
    } catch (error) {
      installation?.release();
      for (const claim of claims.reverse()) claim.release();
      throw error;
    }
  }

  requireHeld(home = this.home): void {
    if (
      !this.active ||
      realpathSync(home) !== this.canonicalHome ||
      realpathSync(this.home) !== this.canonicalHome
    )
      throw new Error('Host removal exclusion is no longer held for this home');
    const ledger = readHostUpdateLedger(this.home);
    for (const operation of [ledger.current, ...ledger.history]) {
      if (!operation) continue;
      if (!hostUpdateTerminal(operation.phase))
        throw new Error('Resolve the host update before removal');
      if (operation.worker_id) {
        requireEndedUpdateWorker(this.home, readUpdateWorker(this.home, operation.id), operation);
        requireEndedUpdateRecoveryWorkers(this.home, operation);
      }
    }
  }

  /**
   * Windows: the removal records are trusted only while the current user (or
   * SYSTEM or Administrators) owns them and no other principal is granted
   * access, the stage 1 rule for the home applied to `installation`. Checked
   * once per guard, before any record is read or written. A Windows install
   * never creates `installation`, so on a first removal it does not exist
   * yet: its records will inherit the home's DACL, so the home's own owner
   * and DACL are checked instead (not its contents, which hold worktrees),
   * and a home whose protection failed refuses before anything is recorded
   * or stopped.
   */
  private requirePrivateWindowsRecords(): void {
    if (!this.windows) return;
    const directory = join(this.home, 'installation');
    let present = true;
    try {
      realpathSync(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      present = false;
    }
    const user = this.windows.userSid();
    const inspection = present
      ? this.windows.acl(directory, trustedOwners(user))
      : this.windows.acl(this.home);
    if (windowsAclProblem(inspection.acl, user) !== null || inspection.untrusted)
      throw new Error('Host removal records must be private and owned by the current user');
  }

  /** The selected daemon release, in the spelling its records use (readSelector on Windows). */
  selectedRelease(): string {
    if (this.platform === 'win32') return readSelector(this.home, 'current').path;
    return realpathSync(join(this.home, 'bin/current'));
  }

  /** The home's `bin/versions` in the same spelling. */
  versions(): string {
    const versions = join(this.home, 'bin/versions');
    return this.platform === 'win32' ? realpathSync.native(versions) : realpathSync(versions);
  }

  /** Children retain installer exclusion if this participating process is killed. */
  commands(run: CompilationCommandRunner = runCompilationCommand): CompilationCommandRunner {
    return (command) => {
      this.requireHeld();
      // Windows children never inherit the exclusive-share lock (S4-5).
      if (this.platform === 'win32') return run(command);
      return run({
        ...command,
        inheritedFds: [...(command.inheritedFds ?? []), this.installation.descriptor],
      });
    };
  }

  /**
   * Removal may retain live owners, and one may be writing its memory grant
   * at this moment, so a busy ledger is waited out for a bounded time. The
   * guard reserves the controller from the first attempt, so neither a second
   * controller nor release of the guard can start during that wait, and its
   * exclusion is checked again after the wait before the controller is used.
   * The reservation is not ownership: requireController passes only once the
   * claim is held and returned.
   */
  async acquireController(
    timing: HostMemoryContentionTiming = {},
  ): Promise<ReturnType<typeof acquireRuntimeController>> {
    this.requireHeld();
    if (this.controlling) throw new Error('Host removal already owns the controller');
    this.controlling = true;
    let controller: ReturnType<typeof acquireRuntimeController>;
    try {
      controller = await acquireRuntimeControllerWhenAvailable(this.home, timing);
    } catch (error) {
      this.controlling = false;
      throw error;
    }
    try {
      this.requireHeld();
    } catch (error) {
      try {
        controller.release();
      } finally {
        this.controlling = false;
      }
      throw error;
    }
    this.owned = true;
    let released = false;
    return {
      record: controller.record,
      release: () => {
        if (released) return;
        released = true;
        this.owned = false;
        try {
          controller.release();
        } finally {
          this.controlling = false;
        }
      },
    };
  }

  requireController(): void {
    this.requireHeld();
    if (!this.controlling || !this.owned)
      throw new Error('Host removal does not own the runtime controller');
  }

  release(): void {
    if (!this.active) return;
    if (this.controlling)
      throw new Error('Drain the removal controller before releasing host exclusion');
    this.active = false;
    try {
      this.installation.release();
    } finally {
      for (const claim of this.claims.reverse()) claim.release();
    }
  }
}
