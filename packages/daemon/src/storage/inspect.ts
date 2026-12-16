/**
 * One volume's capacity, read with `statfs` (storage monitoring). Kept apart
 * from `monitor.ts`, which reaches the HTTP error types, so the history worker
 * can probe storage without loading the protocol package (memory and history
 * M4): the worker's heap is small and every thread pays for what it imports.
 */
import { statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { StorageStatus } from '@puddle/shared';

const WARNING_BYTES = 1024 ** 3;
/** Free bytes under which a volume is critical. The history import's running check stops above it. */
export const CRITICAL_BYTES = 256 * 1024 ** 2;
const WARNING_INODES = 10_000;
const CRITICAL_INODES = 1000;

export type StorageVolume = StorageStatus['volumes'][number];

/** statfs uses space available to this user, including reserved-block restrictions. */
export async function inspectStorage(path: string): Promise<StorageVolume> {
  let existing = path;
  for (;;) {
    try {
      const fs = await statfs(existing);
      const bytes = Math.max(0, fs.bavail * fs.bsize);
      // APFS and some network filesystems do not advertise an inode limit.
      const inodes = fs.files > 0 ? Math.max(0, fs.ffree) : null;
      const level =
        bytes < CRITICAL_BYTES || (inodes !== null && inodes < CRITICAL_INODES)
          ? 'critical'
          : bytes < WARNING_BYTES || (inodes !== null && inodes < WARNING_INODES)
            ? 'warning'
            : 'ok';
      return { path, available_bytes: bytes, available_inodes: inodes, level };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && dirname(existing) !== existing) {
        existing = dirname(existing);
        continue;
      }
      return { path, available_bytes: null, available_inodes: null, level: 'unknown' };
    }
  }
}
