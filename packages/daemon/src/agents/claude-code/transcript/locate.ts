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

const isFile = async (path: string) => (await stat(path).catch(() => null))?.isFile() === true;

/** The transcript of conversation `ref` in this account folder, or null. */
export async function locateClaudeTranscript(
  configDir: string,
  ref: string,
): Promise<string | null> {
  if (!isSafeClaudeRef(ref)) return null;
  const cached = cachedTranscriptPath(configDir, ref);
  if (cached) {
    if (await isFile(cached)) return cached;
    forgetTranscriptPath(configDir, ref);
  }
  const root = join(configDir, 'projects');
  for (const dir of await readdir(root).catch(() => [] as string[])) {
    const candidate = join(root, dir, `${ref}.jsonl`);
    if (await isFile(candidate)) {
      rememberTranscriptPath(configDir, ref, candidate);
      return candidate;
    }
  }
  return null;
}
