import { win32 } from 'node:path';

/**
 * The native paths of an installed Windows home (stage 4 plan, S4-5). They
 * mirror install.sh's POSIX layout: immutable release trees under
 * `bin\versions\<release>~<generation>`, the `bin\current` and
 * `bin\runtime-current` selectors (directory junctions here, symlinks there),
 * the permanent `bin\.install-lock`, private staging under `cache\install`
 * and the supervision marker `supervisor`. Every path is built with
 * `path.win32`, so the layout reads the same in tests on any OS.
 */
export interface WindowsInstallLayout {
  home: string;
  bin: string;
  versions: string;
  /** The daemon selector, a junction into `versions`. */
  current: string;
  /** The runtime default selector, a junction into `versions`. */
  runtimeCurrent: string;
  /** The permanent install lock file. Never unlinked. */
  lock: string;
  cache: string;
  /** Private staging parent. Publication never reads from it. */
  cacheInstall: string;
  logs: string;
  /** The supervision marker: `task` or `detached` on Windows. */
  marker: string;
  /** The supervisor's own process record, written by its starter. */
  supervisorPid: string;
  /** The fork-era daemon process record, read only to recognise such a home. */
  legacyDaemonPid: string;
  /** Records whose presence fences installation (install.sh's removal fence). */
  removalFence: readonly [string, string];
}

export type WindowsSelector = 'current' | 'runtime-current';

export function windowsInstallLayout(home: string): WindowsInstallLayout {
  const root = win32.resolve(home);
  const bin = win32.join(root, 'bin');
  const cache = win32.join(root, 'cache');
  const removal = win32.join(root, 'installation', 'removal');
  return {
    home: root,
    bin,
    versions: win32.join(bin, 'versions'),
    current: win32.join(bin, 'current'),
    runtimeCurrent: win32.join(bin, 'runtime-current'),
    lock: win32.join(bin, '.install-lock'),
    cache,
    cacheInstall: win32.join(cache, 'install'),
    logs: win32.join(root, 'logs'),
    marker: win32.join(root, 'supervisor'),
    supervisorPid: win32.join(root, 'supervisor.pid'),
    legacyDaemonPid: win32.join(root, 'puddled.pid'),
    removalFence: [win32.join(removal, 'services.json'), win32.join(removal, 'purge.json')],
  };
}

export function selectorPath(layout: WindowsInstallLayout, selector: WindowsSelector): string {
  return selector === 'current' ? layout.current : layout.runtimeCurrent;
}

/**
 * A release generation's directory name: `<release>~<suffix>`, as
 * install.sh's `mktemp -d "$VERSION~XXXXXX"` makes it. The `~` cannot occur
 * in a release version, so a name without it is a fork-era fixed-version
 * tree (`legacyReleaseName`), which stage 4 recognises and refuses.
 */
const GENERATION = /^[A-Za-z0-9.+-]{1,128}~[A-Za-z0-9]{1,32}$/;
const LEGACY = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/;

export function isGenerationName(name: string): boolean {
  return GENERATION.test(name);
}

export function isLegacyReleaseName(name: string): boolean {
  return LEGACY.test(name);
}

export function generationPath(layout: WindowsInstallLayout, name: string): string {
  if (!isGenerationName(name)) throw new Error(`Not a release generation name: ${name}`);
  return win32.join(layout.versions, name);
}
