import { rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { sep } from 'node:path';
import { toRootRelative } from '@puddle/shared';
import { hostPathApi } from '../host-path.js';

/**
 * Removes a directory only if it sits inside the given root — a guard so a
 * corrupted config_dir row can never aim rm -rf outside ~/.puddle/profiles.
 *
 * Windows compares case-insensitively across separators (a home spelt
 * differently from when the row was stored is still the same home), retries
 * while a just-killed ConPTY child releases its handles, and warns instead of
 * failing the request once the row it cleans up after is already gone. The
 * retries wait asynchronously (`fs.promises.rm`), so a held directory never
 * freezes the daemon's other requests and terminals. The failure is returned
 * (null when nothing failed) for callers that must act on a leftover, as
 * account creation does for a directory no account owns any longer.
 */
export async function removeDirWithin(
  root: string,
  target: string,
  platform: NodeJS.Platform = process.platform,
): Promise<NodeJS.ErrnoException | null> {
  const { resolve } = hostPathApi(platform);
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  const inside =
    platform === 'win32'
      ? Boolean(toRootRelative(resolvedRoot, resolvedTarget)) // strictly below, never the root
      : resolvedTarget.startsWith(resolvedRoot + sep);
  if (!inside) {
    console.warn(`refusing to remove ${resolvedTarget}: outside ${resolvedRoot}`);
    return null;
  }
  if (platform !== 'win32') {
    rmSync(resolvedTarget, { recursive: true, force: true });
    return null;
  }
  try {
    await rm(resolvedTarget, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return null;
  } catch (error) {
    console.warn(`could not remove ${resolvedTarget}: ${(error as Error).message}`);
    return error as NodeJS.ErrnoException;
  }
}
