import type { Stats } from 'node:fs';
import { lstat, mkdir, open, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { UPLOADS_DIR } from '@puddle/shared';
import { ApiError } from '../../../errors.js';

function notADirectory(): ApiError {
  return ApiError.conflict(
    'uploads_not_a_directory',
    `${UPLOADS_DIR} in this worktree is a link or a file, so nothing was attached`,
  );
}

async function lstatUploads(root: string): Promise<Stats | null> {
  return lstat(join(root, UPLOADS_DIR)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

/**
 * Refuse a worktree whose `uploads` is anything but a real directory (chat
 * mode C26). A link is refused even when it points at a directory, so an
 * attachment can never land outside the worktree. Absent is fine.
 */
export async function checkUploadsDir(root: string): Promise<void> {
  const found = await lstatUploads(root);
  if (found && !found.isDirectory()) throw notADirectory();
}

/** The worktree's `uploads/` as it was checked, for writes that must stay inside it. */
export interface UploadsDir {
  path: string;
  /**
   * Create `name` exclusively inside the checked folder. The folder is checked
   * again just before and just after the open, so a link swapped in after the
   * first check is refused. A file the open made through a swapped folder is
   * removed again. Never follows or replaces an existing entry.
   */
  create(name: string): Promise<FileHandle>;
  /** Remove a file this request created, only while the folder is still the checked one. */
  remove(name: string): Promise<void>;
}

/**
 * Create `uploads/` when absent, check whatever is there, and return it with
 * its identity. Run this after any long wait (the Git lock), so the check and
 * the writes are separated only by short filesystem calls.
 */
export async function ensureUploadsDir(root: string): Promise<UploadsDir> {
  const path = join(root, UPLOADS_DIR);
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const checked = await lstatUploads(root);
  if (!checked || !checked.isDirectory()) throw notADirectory();
  const same = async (): Promise<boolean> => {
    const now = await lstatUploads(root);
    return !!now && now.isDirectory() && now.dev === checked.dev && now.ino === checked.ino;
  };
  return {
    path,
    create: async (name) => {
      if (!(await same())) throw notADirectory();
      const target = join(path, name);
      // `wx` never follows or replaces an existing entry, link or not, and a
      // case-insensitive filesystem reports a differently cased twin as taken.
      const handle = await open(target, 'wx', 0o644);
      if (await same()) return handle;
      // The folder changed around the open. Remove the file only while the
      // path still names the very inode this call created exclusively.
      try {
        const [created, named] = await Promise.all([handle.stat(), lstat(target)]);
        if (created.dev === named.dev && created.ino === named.ino) await unlink(target);
      } catch {
        // Gone already, or unprovable: leave it rather than remove another file.
      } finally {
        await handle.close().catch(() => undefined);
      }
      throw notADirectory();
    },
    remove: async (name) => {
      if (await same()) await unlink(join(path, name)).catch(() => undefined);
    },
  };
}
