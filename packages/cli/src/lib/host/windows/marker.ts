import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

export type WindowsSupervisorMarker = 'task' | 'detached';

/**
 * A Windows home's supervision marker, with the rules of the daemon's own Windows reader
 * (`host/supervision/marker.ts`): a regular file of at most 32 bytes, never a link, and the
 * file opened the same one that was inspected. Windows writes only `task` (a logon task
 * starts the supervisor) or `detached` (a launch starts it). Anything else, or no marker,
 * answers null. A read that fails for another reason throws, so the caller can try again.
 */
export async function readWindowsSupervisorMarker(
  path: string,
): Promise<WindowsSupervisorMarker | null> {
  let before;
  try {
    before = await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (before.isSymbolicLink() || !before.isFile() || before.size > 32n) return null;
  const file = await open(path, constants.O_RDONLY);
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.size > 32n)
      return null;
    const bytes = Buffer.alloc(33);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (BigInt(bytesRead) !== stat.size) return null;
    const marker = bytes.subarray(0, bytesRead).toString('utf8').trim();
    return marker === 'task' || marker === 'detached' ? marker : null;
  } finally {
    await file.close();
  }
}
