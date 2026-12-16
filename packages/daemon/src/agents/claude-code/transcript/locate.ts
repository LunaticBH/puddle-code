import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Where a Claude Code conversation's transcript lives:
 * `<config>/projects/<key>/<ref>.jsonl`. The asynchronous lookup never blocks
 * the event loop, and it shares one path cache with the synchronous title and
 * activity lookups in `../index.ts`, so whichever finds a path first saves the
 * others the directory sweep. A cached path is checked with one `stat` before
 * use and forgotten when it is gone, so a moved transcript is found again.
 */

const paths = new Map<string, string>();
const MAX_CACHED = 4096;

/** A ref is used as a file name, so it must not name a path. */
export function isSafeClaudeRef(ref: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(ref) && !ref.includes('..');
}

const key = (configDir: string, ref: string) => `${configDir}:${ref}`;

export function cachedTranscriptPath(configDir: string, ref: string): string | undefined {
  return paths.get(key(configDir, ref));
}

export function rememberTranscriptPath(configDir: string, ref: string, path: string): void {
  const cacheKey = key(configDir, ref);
  paths.delete(cacheKey);
  if (paths.size >= MAX_CACHED) paths.delete(paths.keys().next().value!);
  paths.set(cacheKey, path);
}

export function forgetTranscriptPath(configDir: string, ref: string): void {
  paths.delete(key(configDir, ref));
}

/** Codes that say a path is not there, as against a passing fault. */
const ABSENT = new Set(['ENOENT', 'ENOTDIR']);

function absent(error: unknown): boolean {
  return ABSENT.has(String((error as NodeJS.ErrnoException | null)?.code));
}

/** True for a file, false for anything else or nothing. Throws a passing fault. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}

/**
 * The transcript of conversation `ref` in this account folder, or null only
 * when it is positively not there. A passing fault (`EMFILE`, `EACCES`, a
 * sharing violation) on the projects folder or a candidate throws, unless the
 * transcript is found in another project folder anyway, so a caller never
 * takes it for a missing transcript (history index, M8a review).
 */
export async function findClaudeTranscript(configDir: string, ref: string): Promise<string | null> {
  if (!isSafeClaudeRef(ref)) return null;
  const cached = cachedTranscriptPath(configDir, ref);
  if (cached) {
    if (await isFile(cached)) return cached;
    forgetTranscriptPath(configDir, ref);
  }
  const root = join(configDir, 'projects');
  let dirs: string[];
  try {
    dirs = await readdir(root);
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
  let fault: unknown = null;
  for (const dir of dirs) {
    const candidate = join(root, dir, `${ref}.jsonl`);
    try {
      if (!(await isFile(candidate))) continue;
    } catch (error) {
      fault ??= error;
      continue;
    }
    rememberTranscriptPath(configDir, ref, candidate);
    return candidate;
  }
  if (fault !== null) throw fault;
  return null;
}

/** The transcript of conversation `ref` in this account folder, or null, a fault included. */
export async function locateClaudeTranscript(
  configDir: string,
  ref: string,
): Promise<string | null> {
  return findClaudeTranscript(configDir, ref).catch(() => null);
}
