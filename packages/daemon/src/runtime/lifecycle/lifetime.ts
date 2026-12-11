import type { RuntimeLaunch, RuntimeSupervisor } from '@puddle/shared';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import type { CompilationCommandRunner } from '../../compilation/process.js';
import { inspectHostServiceManager } from '../../host/supervision/inspection.js';
import { readSupervisorMarker } from '../../host/supervision/marker.js';
import { takeEntryJob } from '../../pty/entry-job.js';
import { requireIndependentProcessGroup, requireNoKillOnCloseJob } from './process.js';
import { selectWindowsSupervisor, type WindowsSupervisorClient } from './windows.js';

/** Seams for tests; production reads the host itself. */
export interface RuntimeSupervisorSelection {
  /** The host platform; process.platform by default. */
  platform?: NodeJS.Platform;
  /** Windows only: the supervisor pipe client (supervisorRequest by default). */
  supervisor?: WindowsSupervisorClient;
}

/** A missing manager is not permission to fall back after a supervised launch attempt. */
export async function selectRuntimeSupervisor(
  home: string,
  run?: CompilationCommandRunner,
  selection: RuntimeSupervisorSelection = {},
): Promise<RuntimeSupervisor['kind']> {
  // Windows has no user service manager this stage can use: a proven resident
  // supervisor parents owners, and without one the daemon starts `host_session`
  // owners through WMI. No installation marker is read before stage 4 (S2-9).
  if ((selection.platform ?? process.platform) === 'win32')
    return selectWindowsSupervisor(home, selection.supervisor);
  try {
    return (await inspectHostServiceManager(home, { run })).kind;
  } catch (error) {
    const uid = process.getuid?.();
    if (uid === undefined || !['linux', 'darwin'].includes(process.platform)) throw error;
    const marker = await readSupervisorMarker(home, uid);
    if (marker !== 'nohup' && marker !== 'none') throw error;
    return 'detached';
  }
}

/** Seams for tests; production reads the host itself. */
export interface RuntimeLifetimeChecks {
  platform?: NodeJS.Platform;
  readBootIdentity?: () => Promise<string | null>;
  /** Windows `host_session` only: refuses a kill-on-close job (process.ts). */
  requireNoKillOnCloseJob?: () => Promise<void>;
}

/**
 * Whether an owner's entry takes its job reading (pty/entry-job.ts) before
 * anything else: a Windows `host_session` owner, whose job check
 * (requireNoKillOnCloseJob) uses it. `launch` is its `launch.json` as read,
 * unvalidated; anything else takes none, and a later check then refuses.
 */
export function ownerTakesEntryJob(
  launch: unknown,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    platform === 'win32' &&
    typeof launch === 'object' &&
    launch !== null &&
    'lifetime' in launch &&
    launch.lifetime === 'host_session'
  );
}

/** An owner entry's first step: takes its job reading when ownerTakesEntryJob says so. */
export async function takeOwnerEntryJob(
  launch: unknown,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (ownerTakesEntryJob(launch, platform)) await takeEntryJob();
}

/** Validate before consuming launch intent or starting any provider/PTY. */
export async function prepareRuntimeLifetime(
  home: string,
  launch: Pick<RuntimeLaunch, 'boot_id' | 'lifetime'>,
  checks: RuntimeLifetimeChecks = {},
): Promise<() => void> {
  const readBoot = checks.readBootIdentity ?? (() => readHostBootIdentity());
  if (launch.boot_id !== undefined && launch.boot_id !== (await readBoot()))
    throw new Error('Runtime launch belongs to another or unverified host boot');
  if (launch.lifetime !== 'host_session') return () => {};
  if (!launch.boot_id) throw new Error('Detached runtime requires a verified host boot');
  // Ignore terminal hangup before the asynchronous group inspection; explicit
  // runtime stop still uses its authenticated controller and SIGTERM/SIGINT.
  const hangup = () => {};
  process.on('SIGHUP', hangup);
  const release = () => {
    process.off('SIGHUP', hangup);
  };
  try {
    // Windows has no process groups: a job that kills on close is what
    // would end the owner with its launcher (S2-7). SIGHUP is never raised
    // there, so the listener above is harmless.
    if ((checks.platform ?? process.platform) === 'win32')
      await (checks.requireNoKillOnCloseJob ?? requireNoKillOnCloseJob)();
    else await requireIndependentProcessGroup(home);
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
