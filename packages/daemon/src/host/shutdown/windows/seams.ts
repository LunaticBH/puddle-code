import { win32 } from 'node:path';
import type { SupervisorV2Verb } from '@puddle/shared';
import { readPrivateJson } from '@puddle/shared/node';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import {
  isPidAlive,
  listWindowsProcesses,
  supervisorServiceRequest,
  type SupervisorServiceAnswer,
  type WindowsProcess,
} from '@puddle/shared/node/platform';
import {
  DAEMON_PROCESS_FILE,
  daemonProcessSchema,
  type DaemonProcess,
} from '../../../supervision/windows/daemon.js';
import type { WindowsStopClock, WindowsStopProbes } from '../../supervision/windows/stop.js';
import { selectedShutdownRelease } from '../exclusion.js';
import { controllerReleased } from '../targets.js';
import { pipeServed, probeHostPipe, type HostPipeState } from './pipes.js';

/**
 * Everything Shut down on a native Windows home reaches outside this process (fork 74).
 * Production uses the real ones. Tests replace each, so no test asks a real supervisor,
 * probes a real pipe or reads the real process table.
 */
export interface WindowsShutdownSeams {
  /** One version 2 request to the home's supervisor. */
  supervisor?: (home: string, t: SupervisorV2Verb) => Promise<SupervisorServiceAnswer>;
  /** Who holds the home's host pipe, by its proof. */
  hostPipe?: (home: string) => Promise<HostPipeState>;
  /** Whether anything serves the home's host or remote pipe. */
  pipeServed?: (home: string, scope: 'host' | 'remote') => Promise<boolean>;
  /** A fresh process table. */
  processes?: () => Promise<readonly WindowsProcess[]>;
  /** Whether a pid names a live process. */
  alive?: (pid: number) => boolean;
  /** `daemon-process.json`: the daemon the supervisor started, or null. */
  daemonProcess?: (home: string) => DaemonProcess | null;
  /** The selected release's canonical path, read through its junction. */
  selected?: (home: string) => string;
  /** Whether the daemon-controller claim is free. Probed only under exclusion. */
  controllerReleased?: (home: string) => boolean;
  bootIdentity?: () => Promise<string | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * Nothing is ever killed. Shut down has no code path that ends a process by pid or
   * handle; this seam only lets tests assert that, and it throws if anything calls it.
   */
  kill?: (pid: number) => never;
}

export type ResolvedWindowsShutdownSeams = Required<WindowsShutdownSeams> &
  WindowsStopProbes &
  WindowsStopClock;

function readDaemonProcess(home: string): DaemonProcess | null {
  try {
    return daemonProcessSchema.parse(
      readPrivateJson(win32.join(home, DAEMON_PROCESS_FILE), 64 * 1024),
    );
  } catch {
    return null;
  }
}

export function resolveWindowsShutdownSeams(
  seams: WindowsShutdownSeams = {},
): ResolvedWindowsShutdownSeams {
  const served = seams.pipeServed ?? ((home, scope) => pipeServed(home, scope));
  const now = seams.now ?? Date.now;
  const sleep = seams.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  return {
    supervisor: seams.supervisor ?? ((home, t) => supervisorServiceRequest(home, t)),
    hostPipe: seams.hostPipe ?? ((home) => probeHostPipe(home)),
    pipeServed: served,
    hostPipeServed: (home) => served(home, 'host'),
    processes: seams.processes ?? (() => listWindowsProcesses({ fresh: true })),
    alive: seams.alive ?? ((pid) => isPidAlive(pid, 'win32')),
    daemonProcess: seams.daemonProcess ?? readDaemonProcess,
    selected: seams.selected ?? ((home) => selectedShutdownRelease(home, 'win32')),
    controllerReleased: seams.controllerReleased ?? controllerReleased,
    bootIdentity: seams.bootIdentity ?? (() => readHostBootIdentity({ platform: 'win32' })),
    now,
    sleep,
    kill:
      seams.kill ??
      (() => {
        throw new Error('Shut down never ends a process');
      }),
  };
}
