import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hostUpdateTerminal } from '@puddle/shared';
import { readHostUpdateLedger, requireNoHostRemoval } from '@puddle/shared/node/host-control';
import { runCompilationCommand, type CompilationCommandRunner } from '../../compilation/process.js';
import { acquireHostClaim, HostClaimBusy } from '../../security/claims.js';
import { requireEndedUpdateWorker } from '../../updates/worker/lifetime.js';
import { readUpdateWorker } from '../../updates/worker/supervisor.js';
import { requireEndedUpdateRecoveryWorkers } from '../../updates/recovery/worker/records.js';
import { readSelector } from '@puddle/shared/node/platform';
import { acquireInstallationLockFor } from '../installation/lock.js';

export type ShutdownHostRefusal = 'update_in_progress' | 'busy' | 'removal_in_progress';

export interface ShutdownExclusion {
  /** Supervisor commands inherit the installation lock, as startup's do. */
  commands(run?: CompilationCommandRunner): CompilationCommandRunner;
  release(): void;
}

/**
 * The update coordinator and execution claims and the installation lock, taken without
 * waiting. A held coordinator claim or installer is busy. A held execution claim is an
 * update being applied. On Windows the lock is `bin\.install-lock` (fork 74), taken once
 * without waiting, and children do not inherit it.
 */
export function acquireShutdownExclusion(
  home: string,
  platform: NodeJS.Platform = process.platform,
): ShutdownExclusion | ShutdownHostRefusal {
  const claims: Array<{ release(): void }> = [];
  const releaseAll = () => {
    for (const claim of claims.splice(0).reverse()) claim.release();
  };
  try {
    for (const [scope, refusal] of [
      ['host-update-coordinator', 'busy'],
      ['host-update-execution', 'update_in_progress'],
    ] as const) {
      try {
        claims.push(acquireHostClaim(home, scope));
      } catch (error) {
        if (error instanceof HostClaimBusy) {
          releaseAll();
          return refusal;
        }
        throw error;
      }
    }
    let installation: ReturnType<typeof acquireInstallationLockFor>;
    try {
      installation = acquireInstallationLockFor(home, platform);
    } catch (error) {
      releaseAll();
      if (error instanceof Error && error.message.startsWith('Another installer')) return 'busy';
      throw error;
    }
    claims.push(installation);
    return {
      commands:
        (run = runCompilationCommand) =>
        (command) =>
          run(
            platform === 'win32'
              ? { ...command, detached: false }
              : {
                  ...command,
                  detached: false,
                  inheritedFds: [...(command.inheritedFds ?? []), installation.descriptor],
                },
          ),
      release: releaseAll,
    };
  } catch (error) {
    releaseAll();
    throw error;
  }
}

/**
 * Startup's criterion (host/startup/daemon.ts), not removal's stricter guard: only a
 * dispatched unfinished update or a worker that has not ended refuses. A staged or
 * approved update that was never dispatched is left as it is. On Windows no update worker
 * can run, so any record of one refuses, as Windows startup refuses it.
 */
export function shutdownHostRefusal(
  home: string,
  platform: NodeJS.Platform = process.platform,
): ShutdownHostRefusal | null {
  try {
    requireNoHostRemoval(home);
  } catch {
    return 'removal_in_progress';
  }
  const { current } = readHostUpdateLedger(home);
  if (current?.dispatch_id && !hostUpdateTerminal(current.phase)) return 'update_in_progress';
  if (current?.worker_id && platform === 'win32') return 'update_in_progress';
  if (current?.worker_id) {
    try {
      requireEndedUpdateWorker(home, readUpdateWorker(home, current.id), current);
      requireEndedUpdateRecoveryWorkers(home, current);
    } catch {
      return 'update_in_progress';
    }
  }
  return null;
}

/**
 * The selected release's canonical path. On Windows `bin\current` is a junction, read
 * through the selector reader and never resolved with realpathSync.
 */
export function selectedShutdownRelease(
  home: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32'
    ? readSelector(home, 'current').path
    : realpathSync(join(home, 'bin/current'));
}

/** Fails closed when anything changed since the attempt began. */
export function requireShutdownHost(
  home: string,
  release: string,
  platform: NodeJS.Platform = process.platform,
): void {
  if (shutdownHostRefusal(home, platform) !== null)
    throw new Error('Host state changed during shut down');
  if (selectedShutdownRelease(home, platform) !== release)
    throw new Error('Selected release changed during shut down');
}
