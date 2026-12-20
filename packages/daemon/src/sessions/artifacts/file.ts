import { lstat, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import {
  ARTIFACT_CHAT_LIMITS,
  ARTIFACT_SOURCE_EXTENSIONS,
  type ArtifactFileRefusal,
  normaliseHostPath,
  type Repo,
} from '@puddle/shared';
import { canonicalHostPath, isNativeAbsolute } from '../../host-path.js';
import { ApiError } from '../../http/errors.js';
import type { WorktreeManager } from '../../worktrees/manager.js';

/**
 * The worktree and source file checks of an artifact chat (artifacts and
 * schedules A3, roadmap 3.3 step 1). Each refusal comes before any account is
 * read, any check runs or anything is written.
 */

/** A registered worktree as `listWorktrees` spells it, and its real path. */
export interface ArtifactWorktree {
  /** The listed form, which session rows and `join_worktree` use. */
  path: string;
  is_primary: boolean;
  /** The branch checked out there, or null on a detached head. */
  branch: string | null;
  real: string;
}

/** The registered worktree of `repo` that `wanted` names, or 400 `unknown_worktree`. */
export async function registeredWorktree(
  worktrees: Pick<WorktreeManager, 'listWorktrees'>,
  repo: Repo,
  wanted: string,
  platform: NodeJS.Platform,
): Promise<ArtifactWorktree> {
  const unknown = () =>
    ApiError.badRequest('unknown_worktree', 'Choose a registered worktree of this project');
  // The request is never resolved on disk: a relative path would resolve
  // against the daemon's folder, and on Windows a share (`\\host\share`) or a
  // device path (`\\?\`, `\\.\`) would open a network or device handle first.
  // Only a listed worktree is resolved, and only when its spelling matches.
  if (!isNativeAbsolute(wanted, platform)) throw unknown();
  if (platform === 'win32' && /^[\\/]{2}/.test(wanted)) throw unknown();
  // A trailing separator and, on Windows, case and separator style do not count.
  const identity = (path: string) => {
    const spelling = normaliseHostPath(path).replace(/[\\/]+$/, '');
    return platform === 'win32' ? spelling.toLowerCase() : spelling;
  };
  const asked = identity(wanted);
  const matches: ArtifactWorktree[] = [];
  for (const listed of await worktrees.listWorktrees(repo)) {
    const real = await realpath(listed.path).catch(() => null);
    if (real === null) continue;
    if (identity(listed.path) === asked || identity(real) === asked)
      matches.push({
        path: listed.path,
        is_primary: listed.is_primary,
        branch: listed.branch ?? null,
        real,
      });
  }
  if (matches.length !== 1) throw unknown();
  return matches[0]!;
}

const MESSAGES: Record<ArtifactFileRefusal, string> = {
  outside: 'The local file must be a relative path inside the worktree',
  link: 'The local file or a folder on its way is a link',
  missing: 'The local file does not exist',
  not_file: 'The local file is not a regular file',
  type: 'Claude Code publishes only HTML and Markdown files',
  too_large: 'The local file is larger than 16 MiB',
};

function refuse(reason: ArtifactFileRefusal): ApiError {
  return new ApiError(400, 'invalid_artifact_file', MESSAGES[reason], { reason });
}

/**
 * Checks `file`, relative to the worktree with `/` separators, names a
 * regular HTML or Markdown file of at most 16 MiB inside it, with no link on
 * the way (a Windows junction is a link too). Returns the file as checked.
 */
export async function checkArtifactFile(
  worktree: ArtifactWorktree,
  file: string,
  platform: NodeJS.Platform,
): Promise<string> {
  const segments = file.split('/');
  if (
    file.includes('\\') ||
    file.includes(':') ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  )
    throw refuse('outside');
  const name = segments[segments.length - 1]!.toLowerCase();
  if (!ARTIFACT_SOURCE_EXTENSIONS.some((extension) => name.endsWith(extension)))
    throw refuse('type');
  let path = worktree.real;
  for (const [index, segment] of segments.entries()) {
    path = join(path, segment);
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (stat === null) throw refuse('missing');
    if (stat.isSymbolicLink()) throw refuse('link');
    const last = index === segments.length - 1;
    if (!last && !stat.isDirectory()) throw refuse('missing');
    if (last && !stat.isFile()) throw refuse('not_file');
    if (last && stat.size > ARTIFACT_CHAT_LIMITS.fileBytes) throw refuse('too_large');
  }
  // A last guard for names a file system maps elsewhere (a Windows short name).
  const real = await realpath(path).catch(() => null);
  const identity = (value: string) =>
    platform === 'win32' ? canonicalHostPath(value, 'win32').toLowerCase() : value;
  if (real === null || !identity(real).startsWith(identity(worktree.real) + sep))
    throw refuse('outside');
  return segments.join('/');
}
