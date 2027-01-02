import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HostServiceReplacement, HostShutdownServicesResult } from '@puddle/shared';
import type { CompilationCommandRunner } from '../../compilation/process.js';
import { resolvePaths } from '../../paths.js';
import { readRuntime } from '../../runtime-file.js';
import { acquireHostClaim, HostClaimBusy } from '../../security/claims.js';
import { inspectConnectorManager } from '../../updates/preflight/connector.js';
import { inspectHostServiceManager, inspectRunningService } from '../supervision/inspection.js';
import { readSupervisorMarker } from '../supervision/marker.js';
import { prepareServiceReplacement } from '../supervision/replacement.js';
import { serviceIsStopped } from '../supervision/stopped.js';
import type { ServiceTarget } from '../supervision/target.js';
import { readDetachedDaemonPid } from './detached.js';

type Component = 'daemon' | 'connector';
type Manager = Pick<ServiceTarget, 'kind' | 'domain'>;

export interface ShutdownTargetOptions {
  platform?: NodeJS.Platform;
  uid?: number;
  userHome?: string;
  /** The connector's private socket. Tests inject it; it never starts anything. */
  connectorManager?: (home: string) => Promise<{ pid: number } | null>;
}

const NAMES = {
  systemd: { daemon: 'puddled.service', connector: 'puddle-connector.service' },
  launchd: { daemon: 'dev.puddle.puddled', connector: 'dev.puddle.connector' },
} as const;

function target(manager: Manager, component: Component): ServiceTarget {
  return { ...manager, name: NAMES[manager.kind][component] };
}

function definitionFile(manager: Manager, component: Component, userHome = homedir()): string {
  const name = NAMES[manager.kind][component];
  return manager.kind === 'systemd'
    ? join(userHome, '.config/systemd/user', name)
    : join(userHome, 'Library/LaunchAgents', `${name}.plist`);
}

/** The installer's marker, read as a file. Unreadable or unexpected values are unknown. */
export async function readShutdownSupervisor(
  home: string,
  options: ShutdownTargetOptions,
): Promise<HostShutdownServicesResult['supervisor']> {
  try {
    if ((options.platform ?? process.platform) === 'win32') {
      // The Windows rules accept only `task` and `detached` (fork 74).
      const marker = await readSupervisorMarker(home, undefined, { platform: 'win32' });
      return marker === 'task' ? 'windows_task' : 'windows_detached';
    }
    const marker = await readSupervisorMarker(home, options.uid ?? process.getuid!());
    return marker === 'systemd' || marker === 'launchd' || marker === 'nohup' || marker === 'none'
      ? marker
      : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** The live service manager, only when it matches the marker. Probes, never starts. */
export async function shutdownManager(
  home: string,
  supervisor: HostShutdownServicesResult['supervisor'],
  options: ShutdownTargetOptions,
  run: CompilationCommandRunner,
): Promise<Manager | null> {
  if (supervisor !== 'systemd' && supervisor !== 'launchd') return null;
  try {
    const manager = await inspectHostServiceManager(home, { ...options, run });
    return manager.kind === supervisor ? manager : null;
  } catch {
    return null;
  }
}

export type ConnectorReview =
  | { state: 'absent' | 'stopped'; service: null }
  | { state: 'running'; service: HostServiceReplacement };

/** As the update preflight (updates/preflight/connector.ts): exact service, never a guess. */
export async function reviewShutdownConnector(
  home: string,
  manager: Manager,
  options: ShutdownTargetOptions,
  run: CompilationCommandRunner,
): Promise<ConnectorReview> {
  const service = target(manager, 'connector');
  const file = definitionFile(manager, 'connector', options.userHome);
  const response = await (options.connectorManager ?? inspectConnectorManager)(home);
  if (!response) {
    try {
      lstatSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { state: 'absent', service: null };
      throw error;
    }
    if (await serviceIsStopped(home, service, run, true))
      return { state: 'stopped', service: null };
    throw new Error('Connector state is unknown');
  }
  const observed = await inspectRunningService(home, service, response.pid, run);
  return {
    state: 'running',
    service: await prepareServiceReplacement(home, observed, {
      component: 'connector',
      definitionPath: file,
      run,
    }),
  };
}

/** The daemon's own service, matched to the process runtime.json records. */
export async function reviewShutdownDaemon(
  home: string,
  manager: Manager,
  options: ShutdownTargetOptions,
  run: CompilationCommandRunner,
): Promise<HostServiceReplacement> {
  const pid = readRuntime(resolvePaths(home))?.pid;
  if (!pid) throw new Error('The running daemon is not recorded');
  const observed = await inspectRunningService(home, target(manager, 'daemon'), pid, run);
  return prepareServiceReplacement(home, observed, {
    component: 'daemon',
    definitionPath: definitionFile(manager, 'daemon', options.userHome),
    run,
  });
}

/**
 * P4: the daemon no service manager supervises. Both install records must name the same
 * pid, and that daemon must still hold its controller claim. The pid is never signalled.
 */
export async function reviewDetachedDaemon(home: string): Promise<number | null> {
  const pid = await readDetachedDaemonPid(home);
  if (pid === null || readRuntime(resolvePaths(home))?.pid !== pid) return null;
  return controllerReleased(home) ? null : pid;
}

/** A connector no service manager supervises is reported by its socket and left as it is. */
export async function detachedConnector(
  home: string,
  options: ShutdownTargetOptions,
): Promise<'running' | 'absent'> {
  return (await (options.connectorManager ?? inspectConnectorManager)(home)) ? 'running' : 'absent';
}

/** A process that still holds the daemon-controller claim has not finished closing. */
export function controllerReleased(home: string): boolean {
  try {
    acquireHostClaim(home, 'daemon-controller').release();
    return true;
  } catch (error) {
    if (error instanceof HostClaimBusy) return false;
    throw error;
  }
}

/** Proof is the supervisor's stopped state and a silent socket, never a PID or a failed probe. */
export async function connectorStopped(
  home: string,
  service: HostServiceReplacement,
  options: ShutdownTargetOptions,
  run: CompilationCommandRunner,
): Promise<boolean> {
  if (!(await serviceIsStopped(home, service, run, true))) return false;
  return (await (options.connectorManager ?? inspectConnectorManager)(home)) === null;
}

/**
 * Proof is the supervisor's stopped state and the released controller claim. The caller
 * must hold the update and installer exclusion, which keeps startup from racing the probe.
 */
export async function daemonStopped(
  home: string,
  service: HostServiceReplacement | null,
  run: CompilationCommandRunner,
): Promise<boolean> {
  // A detached daemon has no service: its released claim is the proof.
  if (!service) return controllerReleased(home);
  return (await serviceIsStopped(home, service, run, true)) && controllerReleased(home);
}
