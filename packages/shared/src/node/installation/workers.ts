import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, win32 } from 'node:path';

/** Pinned files must remain in one immutable installation generation. */
export function updateWorkerExecutables(home: string, release: string) {
  // eslint-disable-next-line no-control-regex -- Literal executable boundary.
  if (!isAbsolute(release) || /[\u0000-\u001f\u007f]/.test(release))
    throw new Error('Invalid worker executable path');
  const versions = realpathSync(join(home, 'bin', 'versions'));
  const root = realpathSync(release);
  if (dirname(root) !== versions) throw new Error('Update worker is outside installed releases');
  const file = (relative: string, access: number) => {
    const expected = join(root, relative);
    const path = realpathSync(expected);
    if (path !== expected || !statSync(path).isFile())
      throw new Error('Update worker file is not pinned to its release');
    accessSync(path, access);
    return path;
  };
  return {
    release_path: root,
    node_path: file('bin/node', constants.X_OK),
    entry_path: file('daemon/host-update.mjs', constants.R_OK),
    installer_path: file('daemon/install.sh', constants.R_OK),
  };
}

/**
 * The Windows counterpart for the selected host helper (stage 4 plan, S4-8):
 * `bin\node.exe` and `daemon\host-update.mjs` of one generation directly
 * under `bin\versions`. A Windows tree has no `install.sh`. Every path is
 * compared in its canonical spelling (`realpathSync.native`), as the
 * selector code writes and reads it (S4-5 review), so a home spelled
 * `c:\users\…` by one caller and `C:\Users\…` by another reads the same.
 * A file reached through a reparse point is refused.
 */
export function windowsHostExecutables(
  home: string,
  release: string,
  realpath: (path: string) => string = realpathSync.native,
) {
  // eslint-disable-next-line no-control-regex -- Literal executable boundary.
  if (!win32.isAbsolute(release) || /[\u0000-\u001f\u007f]/.test(release))
    throw new Error('Invalid worker executable path');
  const versions = realpath(win32.join(home, 'bin', 'versions'));
  const root = realpath(release);
  if (win32.dirname(root) !== versions)
    throw new Error('Update worker is outside installed releases');
  const file = (...relative: string[]) => {
    const expected = win32.join(root, ...relative);
    const path = realpath(expected);
    if (path !== expected || !statSync(path).isFile())
      throw new Error('Update worker file is not pinned to its release');
    accessSync(path, constants.R_OK);
    return path;
  };
  return {
    release_path: root,
    node_path: file('bin', 'node.exe'),
    entry_path: file('daemon', 'host-update.mjs'),
  };
}
