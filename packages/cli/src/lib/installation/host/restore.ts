import { supportsApplicationFeature } from '@puddle/shared';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { acquireAuthority } from '../../auth/connection-authority.js';
import { windowsOps } from '../../host/windows/ops.js';
import { hostPaths } from '../../paths.js';
import type { Transport } from '../../transport/transport.js';
import { CliError, type Logger } from '../../types.js';
import { startInstalledDaemon } from './start.js';
import {
  inspectHostRemoval as inspect,
  removalFailure as failure,
  selectedHostCapabilities,
  selectedHostHelper as helper,
} from './helper.js';

/** Passive feature detection precedes any invocation of a new host-helper flag. */
async function supportsRestoration(transport: Transport): Promise<boolean> {
  const capabilities = await selectedHostCapabilities(transport);
  if (supportsApplicationFeature(capabilities?.application, { major: 25, minor: 18 })) return true;
  // An older/missing helper cannot turn recorded removal into an ordinary installed host.
  const windows = windowsOps(transport);
  if (windows) {
    // Read natively: no POSIX command reaches a Windows host.
    try {
      lstatSync(join(windows.home, 'installation', 'removal', 'services.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    }
    throw failure();
  }
  const active = `${hostPaths.home}/installation/removal/services.json`;
  const probe = await transport.exec(
    `if [ -e ${active} ] || [ -L ${active} ]; then exit 0; else exit 3; fi`,
    { timeoutMs: 15_000, purpose: 'check for a recorded daemon removal' },
  );
  if (probe.code !== 3) throw failure();
  return false;
}

/**
 * Whether a Windows home holds removal records, so that `puddle install
 * daemon` asks its helper (stage 4 plan, S4-11): an active removal
 * (`services.json`) or a restoration already handed off (`restore.json`
 * beside `restored-services.json`), whose daemon start may have been lost
 * and is then made once by restoreInstalledDaemon, as on POSIX. A home cut
 * short mid-install has neither, and may have no usable helper yet. Any
 * answer but absence counts as recorded, so the helper decides.
 */
export function windowsRemovalRecorded(home: string): boolean {
  for (const name of ['services.json', 'restore.json']) {
    try {
      lstatSync(join(home, 'installation', 'removal', name));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true;
    }
  }
  return false;
}

/** Explicit install resumes configuration restoration only; startup uses existing readiness. */
export async function restoreInstalledDaemon(
  transport: Transport,
  logger?: Logger,
): Promise<boolean> {
  if (!(await supportsRestoration(transport))) return false;
  const status = await inspect(transport);
  if (status.state === 'none') return false;
  if (status.state === 'removing') throw failure();
  if (status.state !== 'restored') {
    try {
      // The schema restricts id to a UUID before interpolation. A consumed attempt
      // is continued explicitly and can only observe its already-started steps.
      const windows = windowsOps(transport);
      if (windows)
        await windows.runSelectedHelper(
          ['--restore-services', status.id, ...(status.state === 'restoring' ? ['--resume'] : [])],
          120_000,
        );
      else
        await transport.exec(
          `${helper} --restore-services ${status.id}${status.state === 'restoring' ? ' --resume' : ''}`,
          { timeoutMs: 120_000 },
        );
    } catch {
      // Lost reply: inspect the exact hand-off, never repeat configuration dispatch.
    }
    const observed = await inspect(transport);
    if (observed.state !== 'restored' || observed.id !== status.id) throw failure();
  }
  // A previous install may have completed startup before losing its reply.
  try {
    const authority = await acquireAuthority(transport);
    authority.close();
    return true;
  } catch (error) {
    if (error instanceof CliError && error.code === 'protocol_mismatch') throw error;
  }
  const endpoint = await startInstalledDaemon(transport, undefined, logger);
  endpoint.authority.close();
  return true;
}
