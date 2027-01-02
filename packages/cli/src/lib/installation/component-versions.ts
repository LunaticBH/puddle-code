import { displayBuildVersion, readBuildVersion, isBuildVersion } from '@puddle/shared/node';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  readSelector,
  WindowsSelectorError,
  type WindowsSelector,
} from '@puddle/shared/node/platform';
import {
  FORK_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  forkReleaseCapabilitiesSchema,
  parseHostReleaseVersion,
  parseLegacyHostVersion,
  parseReleaseProtocol,
} from '@puddle/shared';
import { findInstalledDesktopApp } from './desktop-update.js';
import { clientHome } from '../paths.js';
import { cliVersion } from '../version.js';

export interface SpeakingProtocol {
  major: number;
  minor: number;
}

export interface InstalledComponentVersion {
  component: 'cli' | 'daemon' | 'desktop' | 'runtime';
  displayVersion?: string;
  installed: boolean;
  /** Display-only remote protocol spoken by the bundled connector. */
  connectorProtocol?: number;
  /**
   * Display-only fork protocol counter: the CLI's own, or the one an installed daemon release
   * states in `FORK_CAPABILITIES.json` (docs/roadmap/fork-protocol-counter.md D12).
   */
  forkProtocol?: number;
  version?: string;
  protocol?: SpeakingProtocol;
}

export interface DesktopInstallation {
  displayVersion?: string;
  path: string;
  version: string;
  protocol?: SpeakingProtocol;
}

interface InventoryOptions {
  home?: string;
  platform?: NodeJS.Platform;
  findDesktop?: typeof findInstalledDesktopApp;
}

/**
 * Released versions before components started carrying exact protocol
 * metadata. Keep this historical ledger immutable; append the new release in
 * its release commit so an older installed peer remains identifiable offline.
 */
const RELEASE_PROTOCOLS: Readonly<Record<string, SpeakingProtocol>> = {
  '0.0.1': { major: 5, minor: 1 },
  '0.0.2': { major: 6, minor: 0 },
  '0.0.3': { major: 6, minor: 2 },
  '0.0.4': { major: 6, minor: 2 },
  '0.0.5': { major: 7, minor: 0 },
  '0.0.6': { major: 7, minor: 1 },
  '0.0.7': { major: 7, minor: 1 },
  '0.0.8': { major: 7, minor: 4 },
  '0.0.9': { major: 8, minor: 0 },
  '0.0.10': { major: 9, minor: 1 },
  '0.0.11': { major: 9, minor: 2 },
  '0.0.12': { major: 10, minor: 1 },
  '0.0.13': { major: 10, minor: 1 },
  '0.0.14': { major: 10, minor: 1 },
  '0.0.15': { major: 10, minor: 1 },
  '0.0.16': { major: 10, minor: 4 },
  '0.0.17': { major: 10, minor: 7 },
  '0.0.18': { major: 11, minor: 0 },
  '0.0.19': { major: 11, minor: 1 },
  '0.0.20': { major: 11, minor: 1 },
  '0.0.21': { major: 11, minor: 1 },
  '0.0.22': { major: 12, minor: 3 },
  '0.0.23': { major: 12, minor: 3 },
  '0.0.24': { major: 12, minor: 3 },
  '0.0.25': { major: 13, minor: 0 },
  '0.0.26': { major: 13, minor: 0 },
  '0.0.27': { major: 13, minor: 0 },
  '0.0.28': { major: 13, minor: 0 },
  '0.0.29': { major: 13, minor: 1 },
  '0.0.30': { major: 13, minor: 1 },
  '0.0.31': { major: 13, minor: 1 },
  '0.0.32': { major: 14, minor: 0 },
  '0.0.33': { major: 14, minor: 2 },
  '0.0.34': { major: 14, minor: 2 },
  '0.0.35': { major: 15, minor: 1 },
  '0.0.36': { major: 15, minor: 2 },
  '0.0.37': { major: 15, minor: 2 },
  '0.0.38': { major: 15, minor: 2 },
  '0.0.39': { major: 15, minor: 3 },
  '0.0.40': { major: 15, minor: 3 },
  '0.0.41': { major: 15, minor: 3 },
  '0.0.42': { major: 16, minor: 0 },
  '0.0.43': { major: 16, minor: 0 },
  '0.0.44': { major: 16, minor: 0 },
  '0.0.47': { major: 16, minor: 1 },
  '0.0.48': { major: 16, minor: 1 },
  '0.0.49': { major: 16, minor: 1 },
  '0.0.50': { major: 16, minor: 1 },
  '0.0.51': { major: 16, minor: 2 },
  '0.0.52': { major: 16, minor: 3 },
  '0.0.53': { major: 16, minor: 3 },
  '0.0.54': { major: 16, minor: 3 },
  '0.0.55': { major: 16, minor: 3 },
  '0.0.56': { major: 16, minor: 4 },
  '0.1.0': { major: 17, minor: 0 },
  '0.1.1': { major: 17, minor: 0 },
  '0.1.2': { major: 17, minor: 0 },
  '0.1.3': { major: 17, minor: 0 },
  '0.1.4': { major: 17, minor: 0 },
  '0.1.5': { major: 17, minor: 0 },
  '0.1.6': { major: 17, minor: 2 },
  '0.1.7': { major: 17, minor: 2 },
  '0.1.8': { major: 17, minor: 2 },
  '0.1.9': { major: 17, minor: 3 },
  '0.1.10': { major: 17, minor: 3 },
  '0.1.11': { major: 17, minor: 3 },
  '0.1.12': { major: 17, minor: 3 },
  '0.1.13': { major: 17, minor: 3 },
  '0.2.0': { major: 19, minor: 0 },
  '0.2.1': { major: 19, minor: 0 },
  '0.2.2': { major: 20, minor: 0 },
  '0.2.3': { major: 20, minor: 0 },
  '0.2.4': { major: 21, minor: 2 },
  '0.2.5': { major: 21, minor: 2 },
  '0.2.6': { major: 21, minor: 2 },
  '0.2.7': { major: 21, minor: 3 },
  '0.2.8': { major: 22, minor: 0 },
  '0.2.9': { major: 22, minor: 0 },
  '0.2.10': { major: 22, minor: 0 },
  '0.2.11': { major: 22, minor: 0 },
  '0.2.12': { major: 22, minor: 0 },
  '0.2.13': { major: 22, minor: 0 },
  '0.2.14': { major: 22, minor: 0 },
  '0.2.15': { major: 22, minor: 0 },
  '0.2.16': { major: 22, minor: 0 },
  '0.2.17': { major: 22, minor: 0 },
  '0.2.18': { major: 22, minor: 0 },
  '0.2.19': { major: 22, minor: 0 },
  '0.2.20': { major: 22, minor: 4 },
  '0.2.21': { major: 22, minor: 4 },
  '0.2.22': { major: 22, minor: 4 },
  '0.2.23': { major: 22, minor: 5 },
  '0.2.24': { major: 22, minor: 5 },
  '0.3.0': { major: 23, minor: 0 },
  '0.3.1': { major: 23, minor: 0 },
  '0.3.2': { major: 24, minor: 0 },
  '0.3.3': { major: 24, minor: 2 },
  '0.3.4': { major: 24, minor: 6 },
  '0.3.5': { major: 25, minor: 0 },
  '0.3.6': { major: 25, minor: 0 },
  '0.3.7': { major: 25, minor: 1 },
  '0.3.8': { major: 25, minor: 1 },
  '0.3.9': { major: 25, minor: 3 },
  '0.3.10': { major: 25, minor: 4 },
  '0.3.11': { major: 25, minor: 4 },
  '0.3.12': { major: 25, minor: 5 },
  '0.3.13': { major: 25, minor: 6 },
  '0.3.14': { major: 25, minor: 6 },
  '0.4.0': { major: 26, minor: 1 },
  '0.4.1': { major: 26, minor: 1 },
  '0.4.2': { major: 26, minor: 1 },
  '0.4.3': { major: 26, minor: 1 },
  '0.4.4': { major: 26, minor: 1 },
  '0.4.5': { major: 26, minor: 1 },
  '0.4.6': { major: 26, minor: 1 },
  '0.4.7': { major: 26, minor: 1 },
  '0.4.8': { major: 26, minor: 1 },
  '0.4.9': { major: 26, minor: 3 },
  '0.4.10': { major: 26, minor: 6 },
  '0.4.11': { major: 26, minor: 6 },
  '0.4.12': { major: 26, minor: 6 },
  '0.4.13': { major: 26, minor: 6 },
  '0.4.14': { major: 26, minor: 6 },
  '0.4.15': { major: 26, minor: 6 },
  '0.4.16': { major: 26, minor: 6 },
  '0.4.17': { major: 26, minor: 6 },
  '0.5.0': { major: 26, minor: 22 },
  '0.5.1': { major: 28, minor: 34 },
  '0.5.2': { major: 28, minor: 34 },
  '0.5.3': { major: 28, minor: 34 },
  '0.5.4': { major: 28, minor: 34 },
  '0.5.5': { major: 28, minor: 34 },
  '0.5.6': { major: 28, minor: 34 },
  '0.5.7': { major: 28, minor: 35 },
  '0.5.8': { major: 28, minor: 36 },
  '0.5.9': { major: 28, minor: 36 },
  '0.5.10': { major: 28, minor: 36 },
  '0.5.11': { major: 28, minor: 36 },
  '0.5.12': { major: 28, minor: 36 },
  '0.5.13': { major: 28, minor: 37 },
  '0.6.0': { major: 28, minor: 37 },
  '0.6.1': { major: 28, minor: 37 },
  '0.6.2': { major: 28, minor: 37 },
  '0.6.3': { major: 28, minor: 38 },
  '0.6.4': { major: 28, minor: 46 },
};

function validProtocol(value: unknown): value is SpeakingProtocol {
  if (typeof value !== 'object' || value === null) return false;
  const protocol = value as Record<string, unknown>;
  return (
    typeof protocol['major'] === 'number' &&
    Number.isInteger(protocol['major']) &&
    protocol['major'] >= 0 &&
    typeof protocol['minor'] === 'number' &&
    Number.isInteger(protocol['minor']) &&
    protocol['minor'] >= 0
  );
}

export function releasedProtocol(version: string): SpeakingProtocol | undefined {
  return RELEASE_PROTOCOLS[version];
}

/** Exact release ledger first; the not-yet-ledgered current release second. */
export function componentProtocolForVersion(version: string): SpeakingProtocol | undefined {
  return releasedProtocol(version) ?? (version === cliVersion() ? PROTOCOL_VERSION : undefined);
}

function desktopRecordFile(home: string): string {
  return join(home, 'desktop-install.json');
}

export function readDesktopInstallation(
  file = desktopRecordFile(clientHome()),
): DesktopInstallation | null {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const record = value as Record<string, unknown>;
    if (typeof record['path'] !== 'string' || typeof record['version'] !== 'string') return null;
    const protocol = validProtocol(record['protocol']) ? record['protocol'] : undefined;
    return {
      path: record['path'],
      version: record['version'],
      ...(isBuildVersion(record['displayVersion'])
        ? { displayVersion: record['displayVersion'] }
        : {}),
      ...(protocol ? { protocol } : {}),
    };
  } catch {
    return null;
  }
}

/** Record a packaged desktop wherever it actually lives, including AppImages. */
export function recordDesktopInstallation(
  installation: DesktopInstallation,
  file = desktopRecordFile(clientHome()),
): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(installation, null, 2)}\n`);
    renameSync(temp, file);
  } catch {
    // Best-effort metadata must never prevent an install, launch, or update.
  }
}

function selectedRelease(home: string, selector: WindowsSelector): string | undefined {
  // Windows selectors are junctions read through readSelector (stage 4 plan,
  // S4-5 and S4-9). A selector being changed reads as unknown. Anything else
  // readSelector does not accept (a fork-era fixed-version junction, a plain
  // link) still reads through its target as before, so its version is shown.
  if (process.platform === 'win32') {
    try {
      return readSelector(home, selector).path;
    } catch (err) {
      if (err instanceof WindowsSelectorError && err.code === 'unavailable') return undefined;
    }
  }
  try {
    return realpathSync(join(home, 'bin', selector));
  } catch {
    return undefined;
  }
}

function hostVersion(release: string | undefined, legacy = false): string | undefined {
  if (release === undefined) return undefined;
  const metadata = join(release, 'VERSION');
  try {
    if (existsSync(metadata)) return parseHostReleaseVersion(readFileSync(metadata, 'utf8'));
    return legacy ? parseLegacyHostVersion(release) : undefined;
  } catch {
    return undefined;
  }
}

function daemonProtocol(release: string, version: string): SpeakingProtocol | undefined {
  try {
    const raw = readFileSync(join(release, 'PROTOCOL'), 'utf8').trim();
    const protocol = parseReleaseProtocol(raw);
    if (protocol) return protocol;
  } catch {
    // Legacy releases predate the exact metadata file; use their ledger.
  }
  return releasedProtocol(version);
}

function daemonConnectorProtocol(release: string, version: string): number | undefined {
  try {
    const raw = readFileSync(join(release, 'CONNECTOR_PROTOCOL'), 'utf8').trim();
    if (/^[1-9][0-9]*$/.test(raw) && Number.isSafeInteger(Number(raw))) return Number(raw);
    return undefined;
  } catch {
    // Every published 0.2.0–0.2.7 daemon bundled remote protocol 2.
    return /^0\.2\.[0-7]$/.test(version) ? 2 : undefined;
  }
}

/**
 * The fork protocol counter a daemon release states beside its `VERSION`, for display only.
 * A release without the file or the field, a file for another release (the selection changed
 * between the reads) or one that cannot be read states none.
 */
function daemonForkProtocol(release: string, version: string): number | undefined {
  try {
    const parsed = forkReleaseCapabilitiesSchema.safeParse(
      JSON.parse(readFileSync(join(release, 'FORK_CAPABILITIES.json'), 'utf8')),
    );
    return parsed.success && parsed.data.version === version
      ? parsed.data.protocol?.fork
      : undefined;
  } catch {
    return undefined;
  }
}

/** Local, offline inventory used by `puddle --version`. */
export async function installedComponentVersions(
  opts: InventoryOptions = {},
): Promise<InstalledComponentVersion[]> {
  const home = opts.home ?? clientHome();
  const cli: InstalledComponentVersion = {
    component: 'cli',
    installed: true,
    version: cliVersion(),
    displayVersion: displayBuildVersion(cliVersion()),
    protocol: PROTOCOL_VERSION,
    forkProtocol: FORK_PROTOCOL_VERSION,
  };

  // Resolve each component once so a concurrent selector change cannot mix its metadata.
  const daemonRelease = selectedRelease(home, 'current');
  const installedDaemon = hostVersion(daemonRelease, true);
  const installedDaemonProtocol =
    installedDaemon === undefined ? undefined : daemonProtocol(daemonRelease!, installedDaemon);
  const connectorProtocol =
    installedDaemon === undefined
      ? undefined
      : daemonConnectorProtocol(daemonRelease!, installedDaemon);
  const forkProtocol =
    installedDaemon === undefined ? undefined : daemonForkProtocol(daemonRelease!, installedDaemon);
  const daemon: InstalledComponentVersion =
    installedDaemon === undefined
      ? { component: 'daemon', installed: false }
      : {
          component: 'daemon',
          installed: true,
          version: installedDaemon,
          displayVersion: readBuildVersion(join(daemonRelease!, 'BUILD_VERSION')),
          ...(connectorProtocol !== undefined ? { connectorProtocol } : {}),
          ...(forkProtocol !== undefined ? { forkProtocol } : {}),
          ...(installedDaemonProtocol ? { protocol: installedDaemonProtocol } : {}),
        };

  const recordedDesktop = readDesktopInstallation(desktopRecordFile(home));
  let desktopInstallation =
    recordedDesktop !== null && existsSync(recordedDesktop.path) ? recordedDesktop : null;
  if (desktopInstallation === null && (opts.platform ?? process.platform) === 'darwin') {
    const found = await (opts.findDesktop ?? findInstalledDesktopApp)();
    if (found !== null) {
      const protocol = componentProtocolForVersion(found.version);
      desktopInstallation = {
        path: found.appPath,
        version: found.version,
        ...(protocol ? { protocol } : {}),
      };
    }
  }
  // Before path records, the Linux installer defaulted here. The stable file
  // name carries no version, so presence is still worth reporting honestly.
  const legacyLinuxPath = resolve(home, '..', 'puddle', 'Puddle.AppImage');
  const legacyLinuxDesktop =
    desktopInstallation === null &&
    (opts.platform ?? process.platform) === 'linux' &&
    existsSync(legacyLinuxPath);
  const desktopProtocol =
    desktopInstallation?.protocol ??
    (desktopInstallation ? componentProtocolForVersion(desktopInstallation.version) : undefined);
  const desktop: InstalledComponentVersion =
    desktopInstallation !== null
      ? {
          component: 'desktop',
          installed: true,
          version: desktopInstallation.version,
          displayVersion: desktopInstallation.displayVersion,
          ...(desktopProtocol ? { protocol: desktopProtocol } : {}),
        }
      : legacyLinuxDesktop
        ? { component: 'desktop', installed: true }
        : { component: 'desktop', installed: false };

  const runtimeRelease = selectedRelease(home, 'runtime-current');
  const runtimeVersion = hostVersion(runtimeRelease);
  let runtimeProtocol: SpeakingProtocol | undefined;
  try {
    if (runtimeRelease)
      runtimeProtocol = parseReleaseProtocol(
        readFileSync(join(runtimeRelease, 'RUNTIME_PROTOCOL'), 'utf8'),
      );
  } catch {
    /* Missing metadata remains unknown; never execute an owner. */
  }
  const runtime: InstalledComponentVersion =
    runtimeVersion === undefined
      ? { component: 'runtime', installed: false }
      : {
          component: 'runtime',
          installed: true,
          version: runtimeVersion,
          displayVersion: readBuildVersion(join(runtimeRelease!, 'BUILD_VERSION')),
          ...(runtimeProtocol ? { protocol: runtimeProtocol } : {}),
        };
  return [cli, daemon, desktop, runtime];
}

export function formatComponentVersions(components: InstalledComponentVersion[]): string {
  return components
    .map((component) => {
      const name = component.component.padEnd(7);
      if (!component.installed) return `${name} not installed`;
      const version = component.displayVersion ?? component.version ?? 'unknown version';
      const protocol = component.protocol
        ? `${component.component === 'runtime' ? 'runtime protocol' : 'protocol'} ${component.protocol.major}.${component.protocol.minor}${component.component === 'daemon' && component.connectorProtocol !== undefined ? `c${component.connectorProtocol}` : ''}${component.forkProtocol !== undefined ? `, fork ${component.forkProtocol}` : ''}`
        : 'protocol unknown';
      return `${name} ${version} (${protocol})`;
    })
    .join('\n');
}
