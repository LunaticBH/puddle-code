import { connect, type Socket } from 'node:net';
import { hostUpdateTerminal } from '@puddle/shared';
import { ipcPath } from '@puddle/shared/node';
import {
  readHostUpdateLedger,
  requireNoHostRemoval,
  windowsHostExecutables,
} from '@puddle/shared/node/host-control';
import {
  readSelector,
  startWindowsSupervisor,
  supervisorServiceRequest,
  WindowsSelectorError,
  type StartSupervisorOptions,
  type SupervisorServiceAnswer,
  type SupervisorStart,
} from '@puddle/shared/node/platform';
import { acquireInstallationLockFor } from '../installation/lock.js';
import { acquireHostClaim } from '../../security/claims.js';
import { inspectHostSupervision } from '../supervision/inspection.js';
import { readSupervisorMarker, WINDOWS_SUPERVISOR_MARKERS } from '../supervision/marker.js';
import { inspectStartupHuddles } from './huddles.js';

/** Seams for tests; production reaches the real supervisor pipe, selector and pipes. */
export interface WindowsStartupSeams {
  /** One version 2 request to the home's supervisor (`daemon` or `start-daemon`). */
  supervisor?: (home: string, t: 'daemon' | 'start-daemon') => Promise<SupervisorServiceAnswer>;
  /** Starts the supervisor, which starts its daemon (startWindowsSupervisor). */
  startSupervisor?: (home: string, options: StartSupervisorOptions) => Promise<SupervisorStart>;
  /** Whether anything serves the home's host pipe (a daemon of the home runs). */
  hostPipeServed?: (home: string) => Promise<boolean>;
  /** The canonical generation `bin\current` selects (readSelector). */
  selected?: (home: string) => string;
  /** The environment of the start (the test seam and SSH detection read it). */
  env?: NodeJS.ProcessEnv;
  /** May the supervisor be started as a detached child of this process (local only). */
  detached?: boolean;
}

/** How long the host pipe probe may take before it counts as served. */
const HOST_PIPE_PROBE_MS = 3000;

export interface HostPipeProbeOptions {
  /** net.connect by default. */
  connect?: (path: string) => Socket;
  timeoutMs?: number;
}

/**
 * Whether the home's host control pipe exists: only ENOENT says that no
 * daemon serves it. libuv keeps waiting while every instance of a pipe is
 * busy, so the probe is bounded, and one that does not settle in time counts
 * as served: startup then refuses rather than hold its claims and the
 * install lock indefinitely, and a timeout is never read as absence.
 */
export function hostPipeServed(home: string, opts: HostPipeProbeOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = (opts.connect ?? connect)(ipcPath(home, 'host'));
    let settled = false;
    const settle = (served: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(served);
    };
    const timer = setTimeout(() => settle(true), opts.timeoutMs ?? HOST_PIPE_PROBE_MS);
    socket.once('connect', () => settle(true));
    socket.once('error', (err: NodeJS.ErrnoException) => settle(err.code !== 'ENOENT'));
  });
}

/** The canonical path of the selected generation; a transient failure keeps its own message. */
function selectedGeneration(home: string): string {
  try {
    return readSelector(home, 'current').path;
  } catch (error) {
    if (error instanceof WindowsSelectorError && error.code === 'unavailable')
      throw new Error('The selected daemon could not be read; try again', { cause: error });
    throw new Error('Selected daemon changed before startup', { cause: error });
  }
}

/**
 * The Windows branch of startSelectedDaemon (stage 4 plan, S4-8). The same
 * exclusion as POSIX (the update coordinator and execution claims, the
 * daemon controller claim and the install lock, here bin\.install-lock), the
 * removal fence, the selector, the ledger and the update worker checks, then
 * exactly one start through the resident supervisor: one `start-daemon` to a
 * supervisor that positively reports its daemon stopped, or, when no
 * supervisor answers and nothing serves the home's host pipe, one start of
 * the supervisor, which starts its daemon. A supervisor that is foreign,
 * silent or of contract version 1, a running daemon, or any uncertain reply
 * refuses; nothing is started a second time.
 */
export async function startSelectedWindowsDaemon(
  home: string,
  releasePath: string,
  seams: WindowsStartupSeams = {},
): Promise<void> {
  const claims: Array<{ release(): void }> = [];
  let installation: { release(): void } | undefined;
  try {
    claims.push(acquireHostClaim(home, 'host-update-coordinator'));
    claims.push(acquireHostClaim(home, 'host-update-execution'));
    const controller = acquireHostClaim(home, 'daemon-controller');
    claims.push(controller);
    // One attempt, as flock's LOCK_NB: never sleep holding the claims above.
    installation = acquireInstallationLockFor(home, 'win32');
    const paths = windowsHostExecutables(home, releasePath);
    const selected = seams.selected ?? selectedGeneration;
    const check = () => {
      requireNoHostRemoval(home);
      if (selected(home) !== paths.release_path)
        throw new Error('Selected daemon changed before startup');
      const { current } = readHostUpdateLedger(home);
      if (current?.dispatch_id && !hostUpdateTerminal(current.phase))
        throw new Error('An interrupted host activation requires explicit recovery');
      // No update worker can run on Windows (S4-8 refuses them all): a record
      // of one is never taken as ended.
      if (current?.worker_id)
        throw new Error('A host update worker record on a Windows host requires inspection');
    };
    check();
    const supervision = await inspectHostSupervision(home, { platform: 'win32' });
    const marker = await readSupervisorMarker(home, undefined, { platform: 'win32' });
    if (
      supervision.kind !== 'windows' ||
      !(WINDOWS_SUPERVISOR_MARKERS as readonly string[]).includes(marker)
    )
      throw new Error('Unknown installed daemon supervision');
    const ask = seams.supervisor ?? ((at, t) => supervisorServiceRequest(at, t));
    const served = seams.hostPipeServed ?? hostPipeServed;
    // What the supervisor says now, read again after every await below.
    const observe = async (): Promise<'supervised' | 'unsupervised'> => {
      const answer = await ask(home, 'daemon');
      if (answer.kind === 'absent') {
        if (await served(home)) throw new Error('Installed daemon is not positively stopped');
        return 'unsupervised';
      }
      if (answer.kind !== 'proven')
        throw new Error(`The home's supervisor is ${answer.kind}; nothing was started`);
      const reply = answer.reply;
      if (reply.t !== 'supervisor')
        throw new Error("The home's supervisor does not support starting its daemon");
      if (reply.stopping || reply.daemon.state !== 'stopped')
        throw new Error('Installed daemon is not positively stopped');
      return 'supervised';
    };
    // Every check again after the last await, synchronously before the dispatch.
    const state = await observe();
    await inspectStartupHuddles(home, paths.release_path);
    check();
    // Startup will acquire the same controller claim. Keep update/installer
    // exclusion through dispatch, as POSIX does.
    controller.release();
    if (state === 'supervised') {
      const answer = await ask(home, 'start-daemon');
      if (
        answer.kind !== 'proven' ||
        answer.reply.t !== 'supervisor' ||
        answer.reply.outcome !== 'accepted'
      )
        throw new Error('The supervisor did not accept the daemon start; it is not retried');
      return;
    }
    const started = await (seams.startSupervisor ?? startWindowsSupervisor)(home, {
      marker: marker as 'task' | 'detached',
      detached: seams.detached ?? false,
      env: seams.env ?? process.env,
    });
    // A supervisor that came up after the observation above (its logon task,
    // or a user) started nothing of ours: whether its daemon runs is unknown,
    // and no start-daemon is sent to it automatically.
    if (started === 'running')
      throw new Error('A supervisor appeared during startup; inspect and retry');
  } finally {
    try {
      installation?.release();
    } finally {
      for (const claim of claims.reverse()) claim.release();
    }
  }
}
