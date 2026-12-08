import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { hostUpdateTerminal, type HostShutdownRestoreResult } from '@puddle/shared';
import {
  readHostUpdateLedger,
  updateWorkerExecutables,
  requireNoHostRemoval,
} from '@puddle/shared/node/host-control';
import { runCompilationCommand, type CompilationCommandRunner } from '../../compilation/process.js';
import { acquireInstallationLock } from '../installation/lock.js';
import { acquireHostClaim } from '../../security/claims.js';
import { requireEndedUpdateWorker } from '../../updates/worker/lifetime.js';
import { readUpdateWorker } from '../../updates/worker/supervisor.js';
import { requireEndedUpdateRecoveryWorkers } from '../../updates/recovery/worker/records.js';
import { supervisorCommand } from '../services.js';
import { inspectStartupHuddles } from './huddles.js';
import { startDetachedDaemon, type DetachedStartOptions } from './detached.js';
import { restoreShutdownConnector } from '../shutdown/restore.js';
import { startSelectedWindowsDaemon, type WindowsStartupSeams } from './windows.js';
import {
  requireSelectedDaemonExecutable,
  serviceDefinitionDigest,
} from '../supervision/definition.js';
import { inspectHostServiceManager } from '../supervision/inspection.js';
import { readSupervisorMarker } from '../supervision/marker.js';
import {
  serviceHasNoProcess,
  resetServiceStartLimit,
  unloadIdleLaunchdService,
} from '../supervision/stopped.js';

/**
 * Start the selected service once. Installation, update recovery and owner restart are
 * separate. Afterwards, inside the same exclusion, the connector the latest shut down
 * stopped is started once. That restore never fails the start.
 */
export async function startSelectedDaemon(
  home: string,
  releasePath: string,
  options: {
    platform?: NodeJS.Platform;
    uid?: number;
    definitionPath?: string;
    run?: CompilationCommandRunner;
    userHome?: string;
    bootIdentity?: () => Promise<string | null>;
    /** P4: how a daemon no service manager supervises is started and awaited. Tests inject it. */
    detached?: DetachedStartOptions;
    /** Windows only: seams of the resident supervisor branch (windows.ts). */
    windows?: WindowsStartupSeams;
  } = {},
): Promise<HostShutdownRestoreResult> {
  // A Windows host has no user service manager: its resident supervisor
  // starts the daemon (stage 4 plan, S4-8). POSIX below is unchanged.
  // Shut down keeps no connector journal there, so there is nothing to restore.
  if ((options.platform ?? process.platform) === 'win32') {
    await startSelectedWindowsDaemon(home, releasePath, options.windows);
    return { connector_restore: 'none' };
  }
  const claims: Array<{ release(): void }> = [];
  let installation: ReturnType<typeof acquireInstallationLock> | undefined;
  try {
    claims.push(acquireHostClaim(home, 'host-update-coordinator'));
    claims.push(acquireHostClaim(home, 'host-update-execution'));
    const controller = acquireHostClaim(home, 'daemon-controller');
    claims.push(controller);
    // Share the canonical installer's exclusion without changing any selector or definition.
    installation = acquireInstallationLock(home);
    const descriptor = installation.descriptor;
    const run: CompilationCommandRunner = (command) =>
      (options.run ?? runCompilationCommand)({ ...command, inheritedFds: [descriptor] });
    const paths = updateWorkerExecutables(home, releasePath);
    const check = () => {
      requireNoHostRemoval(home);
      if (realpathSync(join(home, 'bin/current')) !== paths.release_path)
        throw new Error('Selected daemon changed before startup');
      const { current } = readHostUpdateLedger(home);
      if (current?.dispatch_id && !hostUpdateTerminal(current.phase))
        throw new Error('An interrupted host activation requires explicit recovery');
      if (current?.worker_id) {
        requireEndedUpdateWorker(home, readUpdateWorker(home, current.id), current);
        requireEndedUpdateRecoveryWorkers(home, current);
      }
    };
    check();
    const marker = await readSupervisorMarker(home, options.uid ?? process.getuid!());
    if (marker === 'nohup') {
      // No service manager: started detached as install.sh does, under the same exclusion.
      await startDetachedDaemon(home, {
        ...options.detached,
        requireCurrent: async () => {
          await inspectStartupHuddles(home, paths.release_path);
          check();
        },
        releaseController: () => controller.release(),
      });
      return { connector_restore: await restoreAfterStart(home, options, run, check) };
    }
    const manager = await inspectHostServiceManager(home, { ...options, run });
    if (marker !== manager.kind) throw new Error('Unknown installed daemon supervision');
    const target = {
      ...manager,
      name: manager.kind === 'systemd' ? 'puddled.service' : 'dev.puddle.puddled',
    };
    const definitionPath =
      manager.kind === 'launchd'
        ? (options.definitionPath ??
          join(homedir(), 'Library/LaunchAgents/dev.puddle.puddled.plist'))
        : null;
    const definition = await serviceDefinitionDigest(home, target, definitionPath, run);
    if (!(await serviceHasNoProcess(home, target, run)))
      throw new Error('Installed daemon service is not positively stopped');
    const requireCurrent = async () => {
      if ((await serviceDefinitionDigest(home, target, definitionPath, run)) !== definition)
        throw new Error('Daemon service configuration changed before startup');
      await requireSelectedDaemonExecutable(home, target, run);
      await inspectStartupHuddles(home, paths.release_path);
      check();
    };
    await requireCurrent();
    await unloadIdleLaunchdService(home, target, requireCurrent, run);
    await resetServiceStartLimit(home, target, requireCurrent, run);
    await requireCurrent();
    // Startup will acquire the same controller claim. Keep update/installer exclusion
    // through dispatch, but do not mint an epoch or rewrite the previous controller record.
    controller.release();
    const execute = supervisorCommand(home, run);
    if (target.kind === 'systemd') await execute('systemctl', ['--user', 'start', target.name]);
    else await execute('/bin/launchctl', ['bootstrap', target.domain!, definitionPath!]);
    return { connector_restore: await restoreAfterStart(home, options, run, check) };
  } finally {
    try {
      installation?.release();
    } finally {
      for (const claim of claims.reverse()) claim.release();
    }
  }
}

/** The connector the latest shut down stopped, started once. It never fails the start. */
async function restoreAfterStart(
  home: string,
  options: {
    platform?: NodeJS.Platform;
    uid?: number;
    userHome?: string;
    bootIdentity?: () => Promise<string | null>;
  },
  run: CompilationCommandRunner,
  check: () => void,
): Promise<HostShutdownRestoreResult['connector_restore']> {
  try {
    return await restoreShutdownConnector(home, {
      platform: options.platform,
      uid: options.uid,
      userHome: options.userHome,
      bootIdentity: options.bootIdentity,
      run,
      requireCurrent: check,
    });
  } catch {
    // Reported, never retried: a started restore is consumed in its journal.
    return 'failed';
  }
}
