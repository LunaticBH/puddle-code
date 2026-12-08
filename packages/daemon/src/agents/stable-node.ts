import { existsSync, realpathSync } from 'node:fs';
import { win32 } from 'node:path';
import { isGenerationName, readSelector } from '@puddle/shared/node/platform';

/**
 * The Node an account-wide hook, the Claude status line or a code run wrapper
 * names on Windows (stage 4 plan, S4-9, "The stable interpreter path").
 *
 * Those commands outlive the process that wrote them, and on Windows they
 * name a Node executable rather than a shell dispatcher. The writer's own
 * `node.exe` lives in one immutable release generation
 * (`<home>\bin\versions\<release>~<generation>\bin\node.exe`), which an
 * upgrade replaces. So when the writer runs from an installed release and the
 * home's `bin\current` selects a release that has `bin\node.exe`, the
 * commands name `<home>\bin\current\bin\node.exe`, through the junction, and
 * keep working after an upgrade with no rewrite. When the home's path is
 * plain, the junction path is plain too, so stage 3's plain command form
 * still applies.
 *
 * The home is the one the running `node.exe` was installed into, read from
 * its canonical path. A development daemon run from the workspace (whose Node
 * is not under any home) keeps `execPath`, so no test reads a real home. A
 * selector that cannot be read (absent, being changed, foreign) keeps
 * `execPath` too: a hook written during a selector change names the writer's
 * own generation, which stays installed.
 *
 * POSIX is unchanged: the result is always `execPath` there.
 */
export function stableNodePath(
  platform: NodeJS.Platform = process.platform,
  execPath: string = process.execPath,
  options: { realOs?: NodeJS.Platform } = {},
): string {
  // Junctions and canonical spellings are facts of the real filesystem.
  if (platform !== 'win32' || (options.realOs ?? process.platform) !== 'win32') return execPath;
  const home = installedHome(execPath);
  if (home === null) return execPath;
  try {
    const selected = readSelector(home, 'current', { retries: 0 });
    if (!existsSync(win32.join(selected.path, 'bin', 'node.exe'))) return execPath;
  } catch {
    return execPath;
  }
  return win32.join(home, 'bin', 'current', 'bin', 'node.exe');
}

/** `<home>` when `execPath` is `<home>\bin\versions\<generation>\bin\node.exe`, else null. */
export function installedHome(execPath: string): string | null {
  let canonical: string;
  try {
    canonical = realpathSync.native(execPath);
  } catch {
    return null;
  }
  return homeOfReleaseNode(canonical);
}

/** The pure path match behind installedHome, for any OS's tests. */
export function homeOfReleaseNode(path: string): string | null {
  const binDir = win32.dirname(path);
  const generation = win32.dirname(binDir);
  const versions = win32.dirname(generation);
  const homeBin = win32.dirname(versions);
  if (
    win32.basename(path).toLowerCase() !== 'node.exe' ||
    win32.basename(binDir).toLowerCase() !== 'bin' ||
    !isGenerationName(win32.basename(generation)) ||
    win32.basename(versions).toLowerCase() !== 'versions' ||
    win32.basename(homeBin).toLowerCase() !== 'bin'
  )
    return null;
  const home = win32.dirname(homeBin);
  return home === homeBin ? null : home;
}
