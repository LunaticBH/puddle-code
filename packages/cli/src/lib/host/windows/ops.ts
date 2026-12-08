import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import {
  FORK_ERA_TASK_MESSAGE,
  readSelector,
  WindowsSelectorError,
  windowsInstallLayout,
  type SelectedGeneration,
  type WindowsSelector,
} from '@puddle/shared/node/platform';
import { parseHostReleaseVersion } from '@puddle/shared';
import type { HostComponent } from '../../installation/bootstrap.js';
import {
  installWindowsDaemon,
  renameSquattedPipes,
  startSelectedDaemon,
} from '../../installation/windows/install.js';
import { probeHostPipe, type HostPipeState } from '../../installation/windows/pipes.js';
import { upgradeWindowsDaemon } from '../../installation/windows/upgrade-steps.js';
import type { WindowsUpgradeResult } from '../../installation/windows/upgrade.js';
import { clientHome } from '../../paths.js';
import type { ExecResult, Transport } from '../../transport/transport.js';
import { CliError, type Logger } from '../../types.js';
import { repoSlug } from '../../version.js';
import type { LogsOptions } from '../../logs.js';
import { showWindowsLogs } from '../../windows-logs.js';
import { readWindowsSupervisorMarker, type WindowsSupervisorMarker } from './marker.js';
import { releaseRepositorySchema } from '@puddle/shared';

/**
 * The host operations of a Windows host (stage 4 plan, S4-9). Each POSIX
 * host command in the CLI is preceded by one seam, `windowsOps(transport)`,
 * which returns null for every POSIX host, so no POSIX line changes. A local
 * transport on Windows gets these in-process implementations, on the CLI's
 * own home. An SSH host learns its platform from S4-14's probe and gets the
 * host helper's implementation then; until that lands an SSH transport has
 * no `hostPlatform` and stays POSIX.
 */
export interface WindowsHostOps {
  /** The Puddle home these operations act on (a native path). */
  readonly home: string;
  /** The selected component's release, from its `VERSION`; null when nothing is selected. */
  installedVersion(component: HostComponent): Promise<string | null>;
  /** Positive evidence of a persistent installation (presence.ts's markers). */
  hasPersistentInstallation(): Promise<boolean>;
  /**
   * Whether the selected daemon's installation finished: its supervision
   * marker, written after the selectors and the logon task, is a regular
   * file naming `task` or `detached`. A missing one means an install was
   * cut short after `current` and the next install must finish it.
   */
  installationComplete(): Promise<boolean>;
  /**
   * The home's supervision marker with the daemon's Windows rules (marker.ts): `task`,
   * `detached`, or null for none or any other value. Shut down reads it (P5b).
   */
  supervisorMarker(): Promise<WindowsSupervisorMarker | null>;
  /** Install the daemon component (installation/windows/install.ts). */
  installDaemon(opts: WindowsDaemonInstall): Promise<void>;
  /**
   * `puddle upgrade daemon` (S4-12): stop, select and start on a host with
   * no live session, owner, update or removal record (installation/windows/
   * upgrade.ts). Chosen by host platform, never as a fallback.
   */
  quiescentUpgrade(opts: WindowsDaemonUpgrade): Promise<WindowsUpgradeResult>;
  /** One `--start-daemon` run of the selected release's helper; never repeated. */
  startSelectedDaemon(): Promise<void>;
  /** The selected release's helper with `args`: argv to its `node.exe`, no shell, hidden. */
  runSelectedHelper(args: readonly string[], timeoutMs: number): Promise<ExecResult>;
  /** A file at the root of the selected daemon release, or null when absent. */
  readSelectedFile(name: string, maxBytes: number): Promise<string | null>;
  /** `puddle logs`: a session's log, or the supervisor's and daemon's (windows-logs.ts). */
  logs(opts: LogsOptions): Promise<void>;
  /** Who holds the home's host pipe, by its answer to a challenge (pipes.ts). */
  hostPipe(): Promise<HostPipeState>;
  /**
   * Under the install lock, rename the home's pipes away from a holder that
   * answered with a wrong proof; refuse a silent one. Whether a daemon of the
   * home serves it afterwards.
   */
  renameSquattedPipes(logger?: Logger): Promise<boolean>;
}

export interface WindowsDaemonInstall {
  /** Derived from a local zip's name when absent. */
  version?: string;
  tarball?: string;
  repository?: string;
  noStart?: boolean;
  logger?: Logger;
}

export interface WindowsDaemonUpgrade {
  /** Derived from a local zip's name when absent. */
  version?: string;
  tarball?: string;
  repository?: string;
  logger?: Logger;
}

/** The transport's Windows operations, or null for a POSIX host. */
export function windowsOps(transport: Transport): WindowsHostOps | null {
  if (transport.hostPlatform !== 'win32') return null;
  // The Windows host helper over SSH is S4-14's; nothing POSIX may reach that host.
  if (transport.kind !== 'local')
    throw new CliError(
      'unsupported_platform',
      `${transport.label} runs Windows, which this Puddle cannot yet manage over SSH`,
    );
  return localWindowsOps(clientHome());
}

/** This machine's Windows operations on `home`. */
export function localWindowsOps(home: string): WindowsHostOps {
  const layout = windowsInstallLayout(home);
  return {
    home: layout.home,
    installedVersion: async (component) =>
      installedWindowsVersion(layout.home, component === 'runtime' ? 'runtime-current' : 'current'),
    hasPersistentInstallation: async () => hasPersistentWindowsInstallation(layout.home),
    installationComplete: async () => windowsInstallationComplete(layout.home),
    supervisorMarker: () => readWindowsSupervisorMarker(layout.marker),
    installDaemon: async (opts) => {
      const repository =
        opts.tarball !== undefined
          ? undefined
          : opts.repository === undefined
            ? repoSlug()
            : releaseRepositorySchema.parse(opts.repository);
      await installWindowsDaemon({
        home: layout.home,
        ...(opts.version !== undefined ? { version: opts.version } : {}),
        ...(opts.tarball !== undefined ? { tarball: opts.tarball } : {}),
        ...(repository !== undefined ? { repository } : {}),
        ...(opts.noStart ? { noStart: true } : {}),
        ...(opts.logger ? { logger: opts.logger } : {}),
      });
    },
    quiescentUpgrade: async (opts) => {
      if (opts.tarball !== undefined && /^https?:\/\//.test(opts.tarball))
        throw new CliError('bad_arguments', '--tarball must be a local file path');
      const repository =
        opts.tarball !== undefined
          ? undefined
          : opts.repository === undefined
            ? repoSlug()
            : releaseRepositorySchema.parse(opts.repository);
      return upgradeWindowsDaemon({
        home: layout.home,
        ...(opts.version !== undefined ? { version: opts.version } : {}),
        ...(opts.tarball !== undefined ? { tarball: opts.tarball } : {}),
        ...(repository !== undefined ? { repository } : {}),
        ...(opts.logger ? { logger: opts.logger } : {}),
      });
    },
    startSelectedDaemon: async () =>
      startSelectedDaemon(layout.home, selected(layout.home, 'current')),
    runSelectedHelper: async (args, timeoutMs) =>
      runHelper(layout.home, selected(layout.home, 'current'), args, timeoutMs),
    readSelectedFile: async (name, maxBytes) => {
      const root = selectedOrNull(layout.home, 'current');
      if (root === null) return null;
      const file = win32.join(root.path, name);
      let entry;
      try {
        entry = lstatSync(file);
      } catch {
        return null;
      }
      if (entry.isSymbolicLink() || !entry.isFile() || entry.size > maxBytes)
        throw new CliError('upgrade_failed', `${name} of the selected release is not usable`);
      return readFileSync(file, 'utf8');
    },
    logs: (opts) => showWindowsLogs(layout.home, opts),
    hostPipe: () => probeHostPipe(layout.home),
    renameSquattedPipes: (logger) =>
      renameSquattedPipes(layout.home, logger === undefined ? {} : { logger }),
  };
}

/**
 * The selector's release, from its generation's `VERSION`. A fork-era home
 * is refused with its instructions, and a selector being changed or held by
 * a scanner is transient: neither reads as "not installed".
 */
export function installedWindowsVersion(home: string, selector: WindowsSelector): string | null {
  const root = selectedOrNull(home, selector);
  if (root === null) return null;
  try {
    return parseHostReleaseVersion(readFileSync(win32.join(root.path, 'VERSION'), 'utf8')) ?? null;
  } catch {
    return null;
  }
}

function selectedOrNull(home: string, selector: WindowsSelector): SelectedGeneration | null {
  try {
    return readSelector(home, selector);
  } catch (err) {
    if (!(err instanceof WindowsSelectorError)) throw err;
    switch (err.code) {
      case 'absent':
      case 'invalid':
        return null;
      case 'legacy':
        throw new CliError('not_installed', FORK_ERA_TASK_MESSAGE);
      case 'unavailable':
        throw new CliError('daemon_unreachable', err.message, 'try again in a moment');
    }
  }
}

function selected(home: string, selector: WindowsSelector): SelectedGeneration {
  const root = selectedOrNull(home, selector);
  if (root === null)
    throw new CliError('not_installed', `no puddled release is selected under ${home}`);
  return root;
}

/** The installer's last write, the supervision marker, holds a value it writes. */
export function windowsInstallationComplete(home: string): boolean {
  const marker = windowsInstallLayout(home).marker;
  try {
    if (!lstatSync(marker).isFile()) return false;
    return ['task', 'detached'].includes(readFileSync(marker, 'utf8').trim());
  } catch {
    return false;
  }
}

/** presence.ts's markers, read natively. Any of them forbids a blind bootstrap. */
export function hasPersistentWindowsInstallation(home: string): boolean {
  const layout = windowsInstallLayout(home);
  const markers = [
    join(layout.current, 'HOST_CAPABILITIES.json'),
    layout.runtimeCurrent,
    join(layout.home, 'updates', 'operations.json'),
    join(layout.home, 'runtime-controller.json'),
    join(layout.home, 'runtimes'),
    ...layout.removalFence,
  ];
  return markers.some((path) => {
    try {
      lstatSync(path);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw new CliError('daemon_unreachable', 'The host installation could not be inspected');
    }
  });
}

function runHelper(
  home: string,
  release: SelectedGeneration,
  args: readonly string[],
  timeoutMs: number,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      win32.join(release.path, 'bin', 'node.exe'),
      [win32.join(release.path, 'daemon', 'host-update.mjs'), '--home', home, ...args],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) =>
        resolve({
          code:
            error === null
              ? 0
              : typeof (error as { code?: unknown }).code === 'number'
                ? (error as { code: number }).code
                : -1,
          stdout,
          stderr,
        }),
    );
  });
}

/**
 * Managed host updates do not exist on Windows hosts (stage 4 plan, S4-12):
 * the runtime alone, staged or coordinated updates and their continuation,
 * recovery and cancellation all need the update coordinator's live-owner
 * review and an update worker, neither of which a Windows host has. Each
 * entry point refuses before it reads the home or contacts the coordinator.
 * `puddle upgrade daemon` upgrades a host with no live work instead.
 */
export function refuseManagedWindowsUpdate(
  transport: Transport,
  what: 'runtime' | 'update' | 'update-action',
): void {
  if (transport.hostPlatform !== 'win32') return;
  switch (what) {
    case 'runtime':
      throw new CliError(
        'unsupported_platform',
        `upgrading the runtime alone is not available on Windows hosts such as ${transport.label}`,
        "puddle upgrade daemon selects its release's runtime on a host with no live work",
      );
    case 'update':
      throw new CliError(
        'unsupported_platform',
        `managed host updates are not available on Windows hosts such as ${transport.label}`,
        'puddle upgrade daemon upgrades a Windows host that has no live work',
      );
    case 'update-action':
      throw new CliError(
        'unsupported_platform',
        `continuing, recovering or cancelling a host update is not available on Windows hosts ` +
          `such as ${transport.label}: no update can exist there`,
      );
  }
}
