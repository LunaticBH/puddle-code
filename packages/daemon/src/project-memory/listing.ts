import { join } from 'node:path';
import {
  PROJECT_MEMORY_LIMITS,
  PROJECT_MEMORY_NOT_SHOWN_NAMES,
  type ProjectMemoryFile,
  type ProjectMemoryNotShown,
} from '@puddle/shared';
import { errorCode, type ArchiveFs } from '../history/files.js';
import { scanEntries, type EntryFs } from './entries.js';

/**
 * Listing one memory place (memory and history M18a). Regular files are
 * listed with their size and time, `MEMORY.md` first, at most 256. Links,
 * folders and anything else are named as not shown, at most 64, and never
 * followed. A file that is not `.md` is listed too: only `.md` is read as
 * memory text.
 */

export type ListingFs = EntryFs & Pick<ArchiveFs, 'lstat'>;

export interface PlaceListing {
  readonly files: ProjectMemoryFile[];
  readonly notShown: ProjectMemoryNotShown[];
  readonly notShownMore: number;
  readonly cut: boolean;
}

/** `MEMORY.md` exactly first, then JavaScript string order. */
function byName(a: string, b: string): number {
  if (a === b) return 0;
  if (a === 'MEMORY.md') return -1;
  if (b === 'MEMORY.md') return 1;
  return a < b ? -1 : 1;
}

/** Null when the folder went away since the places were computed. */
export async function listPlace(
  fs: ListingFs,
  real: string,
  platform: NodeJS.Platform,
): Promise<PlaceListing | null> {
  let scan;
  try {
    scan = await scanEntries(fs, real, platform);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
  let cut = scan.cut;
  const candidates = scan.entries
    .filter((entry) => entry.kind === 'file')
    .map((entry) => entry.name)
    .sort(byName);
  if (candidates.length > PROJECT_MEMORY_LIMITS.files) cut = true;
  const notShown: ProjectMemoryNotShown[] = scan.entries
    .filter((entry) => entry.kind !== 'file')
    .map((entry) => ({ name: entry.name, kind: entry.kind as ProjectMemoryNotShown['kind'] }));
  const files: ProjectMemoryFile[] = [];
  for (const name of candidates.slice(0, PROJECT_MEMORY_LIMITS.files)) {
    let stat;
    try {
      stat = await fs.lstat(join(real, name));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue;
      throw error;
    }
    if (stat.isFile()) {
      files.push({ name, size: stat.size, mtime_ms: stat.mtimeMs });
    } else {
      // Replaced since the scan: shown for what it is now.
      const kind = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'folder' : 'other';
      notShown.push({ name, kind });
    }
  }
  notShown.sort((a, b) => byName(a.name, b.name));
  const kept = notShown.slice(0, PROJECT_MEMORY_NOT_SHOWN_NAMES);
  return {
    files,
    notShown: kept,
    notShownMore: scan.unnamed + (notShown.length - kept.length),
    cut,
  };
}
