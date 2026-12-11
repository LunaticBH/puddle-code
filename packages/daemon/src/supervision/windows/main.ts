import { appendFileSync, closeSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ipcPath, ipcProof, listenPrivate } from '@puddle/shared/node';
import {
  DAEMON_ALREADY_ACTIVE_EXIT,
  LOG_ROTATE_BYTES,
  openRotated,
  supervisorRequest,
  windowsHomeProblem,
} from '@puddle/shared/node/platform';
import { sharedConptyJobs } from '../../pty/conpty-jobs.js';
import { describeEntryJobUnknown, entryJobUnknown, takeEntryJob } from '../../pty/entry-job.js';
import {
  CONNECTOR_RECHECK_MS,
  connectorExitIsClean,
  connectorManagerPresent,
  connectorWanted,
  windowsConnectorSpawner,
} from './connector.js';
import { daemonExitIsClean, windowsDaemonAdopter, windowsDaemonSpawner } from './daemon.js';
import { WindowsOwners } from './owners.js';
import { SupervisedService } from './service.js';
import { WindowsSupervisor } from './supervisor.js';

export interface RunWindowsSupervisorOptions {
  /** The Puddle home, absolute. */
  home: string;
  /**
   * Where owner executables may live instead of a release under
   * `<home>\bin\versions`: only the test fixture's own entry sets it.
   */
  allowedRoots?: readonly string[];
}

/**
 * Composes the resident Windows supervisor (supervisor.ts, owners.ts, and
 * the daemon and connector services of S4-7) for the home and runs it,
 * resolving with its exit status. It logs to
 * `<home>\logs\supervisor.log`, rotated past LOG_ROTATE_BYTES. Windows only.
 */
export async function runWindowsSupervisor(options: RunWindowsSupervisorOptions): Promise<number> {
  const { home } = options;
  const problem = windowsHomeProblem(home);
  if (problem !== undefined) {
    console.error(problem);
    return 2;
  }
  // The job this supervisor was started in, read before anything here may
  // start a child (pty/entry-job.ts): the pipe path's ACL check, the shared
  // helper, re-adoption. `contained` below uses this reading.
  await takeEntryJob();
  const logs = join(home, 'logs');
  mkdirSync(logs, { recursive: true });
  const logFile = join(logs, 'supervisor.log');
  closeSync(openRotated(logFile, LOG_ROTATE_BYTES));
  const log = (line: string) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // A full disk must not stop supervision.
    }
  };
  // An unknown reading counts as contained below. Say why, so a helper that
  // did not start in time is told from a job that kills on close.
  const unknown = await entryJobUnknown();
  if (unknown !== null)
    log(`the job this supervisor was started in is unknown: ${describeEntryJobUnknown(unknown)}`);
  const helper = sharedConptyJobs();
  const owners = new WindowsOwners({
    home,
    log,
    helper,
    ...(options.allowedRoots ? { allowedRoots: options.allowedRoots } : {}),
  });
  const daemon = new SupervisedService({
    name: 'puddled',
    log,
    spawn: windowsDaemonSpawner({ home, log }),
    // A daemon that outlived an earlier supervisor is parented, never started beside.
    adopt: windowsDaemonAdopter({ home, log }),
    yielded: (code) => code === DAEMON_ALREADY_ACTIVE_EXIT,
    clean: daemonExitIsClean,
  });
  const connector = new SupervisedService({
    name: 'the connector',
    log,
    spawn: windowsConnectorSpawner({ home, log }),
    clean: connectorExitIsClean,
    wanted: () => connectorWanted(home),
    blocked: async () =>
      (await connectorManagerPresent(home))
        ? { reason: 'another connector serves this home', retryMs: CONNECTOR_RECHECK_MS }
        : null,
  });
  const supervisor = new WindowsSupervisor({
    pid: process.pid,
    log,
    listen: (onConnection) => listenPrivate(ipcPath(home, 'supervisor'), onConnection),
    holder: async () => (await supervisorRequest(home, 'status')).kind,
    // Unknown counts as contained: a helper that cannot start or answer, or
    // a job it cannot show is this process's (the parent's libuv job of a
    // supervisor started as an ordinary child of another node process).
    // takeEntryJob answers the reading taken above. Should that take ever
    // move, this still reads first in run(), before it listens or starts
    // the helper behind `created` (supervisor.test.ts pins that order).
    contained: async () => {
      const job = await takeEntryJob();
      return job === null || job.killOnClose;
    },
    created: () => helper.created(),
    proof: (challenge) => ipcProof(home, 'supervisor', challenge),
    owners,
    services: { daemon, connector, connectorWanted: () => connectorWanted(home) },
  });
  process.on('uncaughtException', (error) => {
    log(`supervisor failed: ${error.stack ?? error.message}`);
    process.exit(1);
  });
  // Closing the console sends SIGHUP and Ctrl-Break SIGBREAK, each with a few seconds' grace.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) {
    process.on(signal, () => void supervisor.shutdown(`${signal} received`));
  }
  return supervisor.run();
}
