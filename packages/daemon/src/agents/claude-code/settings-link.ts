import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { ForeignPathError } from '../accounts/owned-dir.js';

/** A settings file larger than this is not a settings file. */
const MAX_SETTINGS_BYTES = 1024 * 1024;

/**
 * A user's `settings.json` is often a symlink into a dotfiles repository (GNU
 * stow, chezmoi), and importing a config directory copies that link. Puddle
 * writes its hooks and status line into this file and never writes through a
 * link into a file it does not own. So the link inside the account folder is
 * replaced by a regular 0600 copy of what it points at. The target is only
 * read, never changed. A dangling link is removed, and the installers then
 * start a fresh file. A link to anything but a small regular file is refused.
 *
 * Returns whether the link was replaced or removed.
 */
export function materialiseSettingsLink(configDir: string): boolean {
  const file = join(configDir, 'settings.json');
  try {
    if (!lstatSync(file).isSymbolicLink()) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new ForeignPathError(file, 'cannot be inspected');
  }
  let target;
  try {
    target = statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ForeignPathError(file, 'symlink target cannot be inspected');
    }
    rmSync(file); // removes the dangling link, never a target
    return true;
  }
  if (!target.isFile() || target.size > MAX_SETTINGS_BYTES) {
    throw new ForeignPathError(file, 'is a symlink to something other than a settings file');
  }
  if (basename(realpathSync(file)) === '.credentials.json') {
    throw new ForeignPathError(file, 'is a symlink to a credential file');
  }
  const bytes = readFileSync(file);
  const temp = join(configDir, `.settings.json.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temp, { force: true });
    throw error;
  }
  closeSync(fd);
  try {
    // rename replaces the link itself, so the target keeps its bytes.
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return true;
}
