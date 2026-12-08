import { lstatSync } from 'node:fs';

/**
 * Legacy databases may be readable; their containing Puddle home must be private.
 * A Windows file has no owner uid or mode bits to compare (stat reports uid 0
 * and a writable mode for every file): its privacy comes from the home's
 * restricted ACL, checked when the home is initialised, so only a regular
 * file reached without a reparse point is required there, as `privatePath`
 * does (stage 4 plan, S4-8).
 */
export function requireOwnedDatabase(
  file: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const stat = lstatSync(file);
  if (platform === 'win32') {
    if (!stat.isFile()) throw new Error('Unsafe application database during host maintenance');
    return;
  }
  if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
    throw new Error('Unsafe application database during host maintenance');
}
