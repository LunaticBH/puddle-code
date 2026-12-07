import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { UPLOADS_DIR } from '@puddle/shared';
import { ApiError } from '../../../errors.js';

function notADirectory(): ApiError {
  return ApiError.conflict(
    'uploads_not_a_directory',
    `${UPLOADS_DIR} in this worktree is a link or a file, so nothing was attached`,
  );
}

/**
 * Refuse a worktree whose `uploads` is anything but a real directory (chat
 * mode C26). A link is refused even when it points at a directory, so an
 * attachment can never land outside the worktree. Absent is fine.
 */
export async function checkUploadsDir(root: string): Promise<void> {
  const found = await lstat(join(root, UPLOADS_DIR)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (found && !found.isDirectory()) throw notADirectory();
}

/** Create `uploads/` when absent, checking again whatever was there, and return its path. */
export async function ensureUploadsDir(root: string): Promise<string> {
  const dir = join(root, UPLOADS_DIR);
  try {
    await mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    await checkUploadsDir(root);
  }
  return dir;
}
