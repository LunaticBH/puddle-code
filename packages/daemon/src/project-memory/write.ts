import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectMemoryWriteReply, ProjectMemoryWriteRequest } from '@puddle/shared';
import { realMemoryFolder } from '../agents/memory-places.js';
import { errorCode, tempName, writeNewFile, type ArchiveFs } from '../history/files.js';
import { findEntry, type EntryFs } from './entries.js';
import {
  fileGone,
  fileInUse,
  memoryBusy,
  memoryChanged,
  memoryReadOnly,
  placeGone,
} from './errors.js';
import { MEMORY_TEXT, decodeRead, readBounded, sha256Hex, type FileRead } from './read.js';

/**
 * Replacing one existing memory file (memory and history M18a, R4). Runs
 * under the conversation store lock, after the places and their live folder
 * keys were taken outside it, so no git process runs under the lock. Every
 * step runs in this order and no other, and nothing is retried.
 *
 * The temporary file sits in the same folder, so the rename never crosses a
 * volume. The last busy check and the rename's call are one synchronous run:
 * session rows, runtime bindings, probe counts and login terminals are all
 * made on the daemon's thread, so none can appear between them. No file call
 * follows a successful rename, so a write never answers an error after it
 * saved. A failed rename leaves the old file whole.
 */

export type WriteFs = ArchiveFs & EntryFs & Pick<typeof fsp, 'realpath' | 'chmod'>;

export interface WriteTarget {
  readonly profilesDir: string;
  /** The place's folder as built, guarded again under the lock. */
  readonly dir: string;
  readonly name: string;
}

export interface WriteDeps {
  readonly fs: WriteFs;
  readonly platform: NodeJS.Platform;
  /** The live session rule now, synchronously, against the request's key map. */
  readonly busy: () => boolean;
  /** Tests only: after the temporary file is written, before the second read. */
  readonly beforeFinalCheck?: () => Promise<void>;
}

/** Codes Windows gives a rename over a file another handle holds open. */
const WINDOWS_REFUSED = new Set(['EPERM', 'EBUSY', 'EACCES']);

export async function replaceMemoryFile(
  deps: WriteDeps,
  target: WriteTarget,
  request: ProjectMemoryWriteRequest,
): Promise<ProjectMemoryWriteReply> {
  const { fs, platform } = deps;
  // Path rules follow the host. `platform` chooses only the name, read and rename rules.
  const folder = await realMemoryFolder(target.profilesDir, target.dir, undefined, fs);
  if (folder.state !== 'ok') throw placeGone();
  const real = folder.real;
  const entry = await findEntry(fs, real, target.name, platform);
  if (entry.kind === 'link') throw memoryReadOnly(['link']);
  if (entry.kind !== 'file') throw memoryReadOnly(['not_file']);
  if (!MEMORY_TEXT.test(entry.name)) throw memoryReadOnly(['not_md']);
  const path = join(real, entry.name);
  let mode: number;
  try {
    const stat = await fs.lstat(path);
    if (stat.isSymbolicLink()) throw memoryReadOnly(['link']);
    if (!stat.isFile()) throw memoryReadOnly(['not_file']);
    mode = stat.mode;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw fileGone();
    throw error;
  }
  if (deps.busy()) throw memoryBusy();
  checkCurrent(await readBounded(fs, path, platform), request.expected_sha256);

  const bytes = Buffer.from(request.text, 'utf8');
  const temp = join(real, tempName());
  let created = false;
  let renamed = false;
  try {
    // A failed creation removes its own file, so only a written temp is ours to remove.
    await writeNewFile(fs, temp, async (write) => {
      await write(bytes);
    });
    created = true;
    if (platform !== 'win32') await fs.chmod(temp, mode & 0o777);
    // A rename keeps the inode and its time, so these are the reply's figures.
    const written = await fs.lstat(temp);
    await deps.beforeFinalCheck?.();
    checkCurrent(await readBounded(fs, path, platform), request.expected_sha256);
    if (deps.busy()) throw memoryBusy();
    const renaming = fs.rename(temp, path);
    try {
      await renaming;
    } catch (error) {
      if (platform === 'win32' && WINDOWS_REFUSED.has(errorCode(error))) throw fileInUse();
      throw error;
    }
    renamed = true;
    return { size: written.size, mtime_ms: written.mtimeMs, sha256: sha256Hex(bytes) };
  } finally {
    if (created && !renamed) {
      await fs.rm(temp, { force: true }).catch((error: unknown) => {
        console.error(
          `project memory: temporary file not removed (${errorCode(error) || 'unknown'})`,
        );
      });
    }
  }
}

/** The file must still be read whole, editable, and hash to what the reader was given. */
function checkCurrent(read: FileRead, expected: string): void {
  if (read.state === 'missing') throw fileGone();
  if (read.state === 'unsafe') throw memoryReadOnly(['not_file']);
  const decoded = decodeRead(read);
  if (decoded.reasons.length > 0) throw memoryReadOnly(decoded.reasons);
  if (decoded.sha256 !== expected) throw memoryChanged();
}
