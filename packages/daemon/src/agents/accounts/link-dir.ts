import { lstatSync, readlinkSync, symlinkSync } from 'node:fs';
import { dirname, posix, resolve, win32 } from 'node:path';
import { stripLongPathPrefix } from './owned-dir.js';

/**
 * Directory links Puddle makes inside an account folder, such as one shared
 * skill (SPEC §5, "Shared profile config"). On win32 the link is a junction,
 * which needs no Developer Mode or admin rights but must have an absolute
 * target on the same machine. Elsewhere it is a plain directory symlink. The
 * target is always resolved to an absolute path, so both behave the same.
 *
 * The link is created with `symlink(2)`, which fails with EEXIST when any
 * entry already has the name, so an existing file, directory or link is never
 * replaced. `platform` and `symlink` are injectable so the win32 branch can be
 * tested on any host.
 */
export function linkDirectory(
  target: string,
  link: string,
  options: {
    platform?: NodeJS.Platform;
    symlink?: (target: string, link: string, type: 'junction' | 'dir') => void;
  } = {},
): void {
  const platform = options.platform ?? process.platform;
  const symlink = options.symlink ?? symlinkSync;
  const absolute = platform === 'win32' ? win32.resolve(target) : resolve(target);
  symlink(absolute, link, platform === 'win32' ? 'junction' : 'dir');
}

/**
 * The absolute target of the link at `path`, resolved against its folder.
 * Null when the entry is missing or is not a link (a real directory or file).
 */
export function readLinkTarget(path: string): string | null {
  try {
    if (!lstatSync(path).isSymbolicLink()) return null;
    return resolve(dirname(path), readlinkSync(path));
  } catch {
    return null;
  }
}

/**
 * Whether two link targets name the same path. On win32 the comparison
 * ignores case and the `\\?\` prefix, since a junction's target may be read
 * back spelt either way.
 */
export function sameLinkTarget(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'win32') {
    const norm = (value: string) => win32.resolve(stripLongPathPrefix(value)).toLowerCase();
    return norm(a) === norm(b);
  }
  return posix.resolve(a) === posix.resolve(b);
}
