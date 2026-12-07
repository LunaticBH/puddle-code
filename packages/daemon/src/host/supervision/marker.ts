import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

export class SupervisorMarkerPermissionsError extends Error {
  constructor() {
    super('Supervisor marker is writable by another user or group');
    this.name = 'SupervisorMarkerPermissionsError';
  }
}

/** The markers a Windows home may hold: a logon task, or a detached supervisor. */
export const WINDOWS_SUPERVISOR_MARKERS = ['task', 'detached'] as const;

export interface SupervisorMarkerOptions {
  /** The host platform; process.platform by default. */
  platform?: NodeJS.Platform;
  /** Windows only: the lstat before the open (tests inject a replaced file). */
  lstat?: (path: string) => Promise<BigIntStats>;
}

export async function readSupervisorMarker(
  home: string,
  uid: number | undefined,
  options: SupervisorMarkerOptions = {},
): Promise<string> {
  if ((options.platform ?? process.platform) === 'win32')
    return readWindowsSupervisorMarker(home, options);
  const file = await open(
    join(home, 'supervisor'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    // Legacy installers made this public-readable, but never trust a shared writer.
    if (!stat.isFile() || stat.size > 32 || stat.uid !== uid)
      throw new Error('Invalid supervisor marker');
    if ((stat.mode & 0o022) !== 0) throw new SupervisorMarkerPermissionsError();
    const bytes = Buffer.alloc(33);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size || bytesRead > 32) throw new Error('Invalid supervisor marker');
    return bytes.subarray(0, bytesRead).toString('utf8').trim();
  } finally {
    await file.close();
  }
}

/**
 * Windows has no owner uid or mode bits to check: the private home's ACL
 * keeps other accounts out (stage 1). Without O_NOFOLLOW, a reparse point is
 * refused by lstat, and a file replaced between that lstat and the open is
 * refused by comparing their file ids (the S2-7 check). Only `task` and
 * `detached` are accepted (stage 4 plan, S4-5).
 */
async function readWindowsSupervisorMarker(
  home: string,
  options: SupervisorMarkerOptions,
): Promise<string> {
  const path = join(home, 'supervisor');
  const before = await (options.lstat ?? ((p: string) => lstat(p, { bigint: true })))(path);
  if (before.isSymbolicLink() || !before.isFile() || before.size > 32n)
    throw new Error('Invalid supervisor marker');
  const file = await open(path, constants.O_RDONLY);
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.size > 32n)
      throw new Error('Invalid supervisor marker');
    const bytes = Buffer.alloc(33);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (BigInt(bytesRead) !== stat.size || bytesRead > 32)
      throw new Error('Invalid supervisor marker');
    const marker = bytes.subarray(0, bytesRead).toString('utf8').trim();
    if (!(WINDOWS_SUPERVISOR_MARKERS as readonly string[]).includes(marker))
      throw new Error('Invalid supervisor marker');
    return marker;
  } finally {
    await file.close();
  }
}
