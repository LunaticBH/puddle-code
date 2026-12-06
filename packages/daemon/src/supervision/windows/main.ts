import { appendFileSync, closeSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ipcPath, ipcProof, listenPrivate } from '@puddle/shared/node';
import { LOG_ROTATE_BYTES, openRotated, supervisorRequest } from '@puddle/shared/node/platform';
import { inheritedJob, sharedConptyJobs } from '../../pty/conpty-jobs.js';
import { WindowsOwners } from './owners.js';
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
 * Composes the resident Windows supervisor (supervisor.ts, owners.ts) for
 * the home and runs it, resolving with its exit status. It logs to
 * `<home>\logs\supervisor.log`, rotated past LOG_ROTATE_BYTES. Windows only.
 */
export async function runWindowsSupervisor(options: RunWindowsSupervisorOptions): Promise<number> {
  const { home } = options;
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
  const helper = sharedConptyJobs();
  const owners = new WindowsOwners({
    home,
    log,
    helper,
    ...(options.allowedRoots ? { allowedRoots: options.allowedRoots } : {}),
  });
  const supervisor = new WindowsSupervisor({
    pid: process.pid,
    log,
    listen: (onConnection) => listenPrivate(ipcPath(home, 'supervisor'), onConnection),
    holder: async () => (await supervisorRequest(home, 'status')).kind,
    contained: async () => {
      const job = await inheritedJob();
      return job === null || job.killOnClose;
    },
    created: () => helper.created(),
    proof: (challenge) => ipcProof(home, 'supervisor', challenge),
    owners,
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
