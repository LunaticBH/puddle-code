import { constants, realpathSync, accessSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  compatibleRuntimeProtocol,
  parseHostReleaseVersion,
  parseReleaseProtocol,
} from '@puddle/shared';
import { readSelector } from '@puddle/shared/node/platform';
import { readReleaseText } from '../../host/releases/files.js';

/**
 * Resolve the selector once; every executable and metadata read uses that
 * tree. On Windows the release's Node is `bin\node.exe` (CreateProcess runs
 * no extensionless image), or `bin\node` in a tree with no `.exe`: the
 * Windows release layout, and the update adoption checks that name
 * `bin/node`, arrive with packaging (stage 6). Windows has no execute bit
 * (`X_OK` is `F_OK` there), so its executable is checked as a regular file
 * only (stage 2 plan, S2-7).
 */
export function resolveInstalledRuntimeRelease(
  home: string,
  platform: NodeJS.Platform = process.platform,
) {
  // A Windows selector is a junction, read through readSelector so a change
  // in progress (two steps there) is ridden out and a foreign link refused.
  // Both it and `versions` are then canonical (realpathSync.native), so the
  // comparison below does not depend on how home was spelled. The real
  // filesystem decides, not the injected platform.
  const versions =
    process.platform === 'win32'
      ? realpathSync.native(join(home, 'bin', 'versions'))
      : realpathSync(join(home, 'bin', 'versions'));
  const releasePath =
    process.platform === 'win32'
      ? readSelector(home, 'runtime-current').path
      : realpathSync(join(home, 'bin', 'runtime-current'));
  if (dirname(releasePath) !== versions)
    throw new Error('Runtime selector is outside installed releases');
  const build = parseHostReleaseVersion(readReleaseText(join(releasePath, 'VERSION'), 129));
  const protocol = parseReleaseProtocol(readReleaseText(join(releasePath, 'RUNTIME_PROTOCOL'), 33));
  if (!build || !protocol) throw new Error('Runtime release metadata is invalid');
  if (!compatibleRuntimeProtocol(protocol))
    throw new Error('Selected runtime protocol is incompatible with this daemon');
  const nodePath = realpathSync(runtimeNode(releasePath, platform));
  const entryPath = realpathSync(join(releasePath, 'daemon', 'puddler.mjs'));
  if (
    dirname(nodePath) !== join(releasePath, 'bin') ||
    dirname(entryPath) !== join(releasePath, 'daemon')
  )
    throw new Error('Runtime executables must belong to the selected release');
  if (!statSync(nodePath).isFile() || !statSync(entryPath).isFile())
    throw new Error('Runtime executable files are missing');
  if (platform !== 'win32') accessSync(nodePath, constants.X_OK);
  accessSync(entryPath, constants.R_OK);
  return { releasePath, nodePath, entryPath, build, protocol };
}

/** The release's Node executable: `bin/node`, or on Windows `bin\node.exe` when the tree has one. */
function runtimeNode(releasePath: string, platform: NodeJS.Platform): string {
  const posix = join(releasePath, 'bin', 'node');
  if (platform !== 'win32') return posix;
  const windows = join(releasePath, 'bin', 'node.exe');
  try {
    statSync(windows);
    return windows;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return posix;
  }
}
