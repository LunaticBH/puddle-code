import { hostUpdateInterruptionMessage } from '../lib/installation/host/approval.js';
import { upgradeCli, removeCli } from './manage-cli.js';
import { acquireAuthority } from '../lib/auth/connection-authority.js';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '@puddle/shared';
import { installedVersion } from '../lib/installation/bootstrap.js';
import {
  componentProtocolForVersion,
  recordDesktopInstallation,
  readDesktopInstallation,
} from '../lib/installation/component-versions.js';
import { DaemonClient, readDaemonPort } from '../lib/connection/daemon-client.js';
import {
  applyDesktopUpdate,
  checkForDesktopUpdate,
  desktopAppInstallPath,
  desktopUpdateAt,
  findInstalledDesktopApp,
  isDesktopAppRunning,
  isNewerVersion,
  pruneDesktopUpdateCache,
  stageDesktopUpdate,
} from '../lib/installation/desktop-update.js';
import { waitForHttp } from '../lib/transport/net.js';
import { latestReleaseVersion } from '../lib/installation/releases.js';
import { removeDaemon, sweepDirtyWorktrees } from '../lib/installation/remove-daemon.js';
import { checkFrontend, readFrontendRecord, removeFrontendRecord } from '../lib/registry.js';
import { openTunnel } from '../lib/transport/tunnel.js';
import { LocalTransport } from '../lib/transport/local.js';
import { SshTransport } from '../lib/transport/ssh.js';
import type { Transport } from '../lib/transport/transport.js';
import { openHostTransport } from '../lib/transport/open.js';
import { CliError, type Logger } from '../lib/types.js';
import { upgradeDaemon } from '../lib/installation/upgrade.js';
import { upgradeHostComponent } from '../lib/installation/host/upgrade.js';
import {
  restoreInstalledDaemon,
  windowsRemovalRecorded,
} from '../lib/installation/host/restore.js';
import { cliVersion, pinnedDaemonVersion } from '../lib/version.js';
import type { Command, Component } from './args.js';
import { terminateFrontend } from './detach.js';
import { ask, confirm } from './prompt.js';
import { hasPersistentHostInstallation } from '../lib/installation/host/presence.js';
import { removePersistentDaemonCmd } from './manage-host-removal.js';
import {
  refuseManagedWindowsUpdate,
  windowsOps,
  type WindowsHostOps,
} from '../lib/host/windows/ops.js';

/**
 * `puddle install / upgrade / remove` — component management (SPEC §10).
 * install ensures a component is present (at a version); upgrade moves it to
 * the newest release (or the named one), installing it when absent; remove
 * uninstalls after confirmation. Daemon and runtime components live on the
 * target host; cli and desktop are client-machine artefacts.
 */

/** cli/desktop refuse a user@host target rather than half-support remote surgery. */
function assertLocal(what: Component, host: string | undefined, verb: string): void {
  if (host === undefined || host === 'local') return;
  throw new CliError(
    'bad_arguments',
    `puddle ${verb} ${what} runs on the machine it ${verb}s`,
    `ssh into ${host} and run it there — user@host targets daemon and runtime components`,
  );
}

/** Resolve the requested component; failed discovery never invents an unpublished host version. */
async function resolveHostVersion(component: 'daemon' | 'runtime' = 'daemon'): Promise<string> {
  return latestReleaseVersion({ component });
}

/**
 * An explicit @version can pin the daemon across a protocol major from this
 * CLI — which the next `puddle launch` would auto-upgrade straight back (the
 * forced-upgrade mechanism working as designed). The CLI's manifest-pinned daemon baseline
 * is the known compatible default, so anything else earns the warning.
 */
function pinWarning(logger: Logger, version: string): void {
  if (version === pinnedDaemonVersion()) return;
  logger.warn(
    `pinning the daemon to v${version} while this CLI is v${cliVersion()} — if the two speak ` +
      `different protocol majors, the next \`puddle launch\` will upgrade the daemon back (or refuse). ` +
      `Pin the CLI too (puddle upgrade cli@v${version}) or launch with --no-upgrade.`,
  );
}

// ---------------------------------------------------------------------------
// install

export async function runInstall(
  cmd: Extract<Command, { cmd: 'install' }>,
  logger: Logger,
): Promise<number> {
  if (cmd.what === 'desktop') {
    assertLocal('desktop', cmd.host, 'install');
    if (cmd.tarball !== undefined) {
      throw new CliError('bad_arguments', '--tarball applies to the daemon only');
    }
    return setDesktop({ version: cmd.version, verb: 'install' }, logger);
  }

  const transport = await openHostTransport(cmd.host);
  try {
    const windows = windowsOps(transport);
    if (windows) return await runWindowsInstall(cmd, windows, transport, logger);
    const restored = cmd.what === 'daemon' && (await restoreInstalledDaemon(transport, logger));
    const installed = await installedVersion(transport, cmd.what);
    // install = ensure present: an installed daemon with no version named is
    // exactly what was asked for.
    if (installed !== null && cmd.version === undefined && cmd.tarball === undefined) {
      logger.info(
        `${cmd.what === 'runtime' ? 'puddler' : 'puddled'} v${installed} is ${restored ? 'ready' : 'already installed'} on ${transport.label} — ` +
          `\`puddle upgrade ${cmd.what}\` moves it to the newest release`,
      );
      return 0;
    }
    if (installed !== null && installed === cmd.version && cmd.tarball === undefined) {
      logger.info(
        `${cmd.what === 'runtime' ? 'puddler' : 'puddled'} v${installed} is ${restored ? 'ready' : 'already installed'} on ${transport.label}`,
      );
      return 0;
    }
    if (cmd.what === 'runtime')
      return await installRuntimeAt(transport, cmd.version, cmd.tarball, logger);
    return await installDaemonAt(transport, cmd.version, cmd.tarball, logger);
  } finally {
    transport.dispose();
  }
}

/**
 * `puddle install` on a Windows host (stage 4 plan, S4-9): the daemon
 * component only, through the in-process installer. A recorded removal is
 * restored first (S4-11), as on POSIX: its task re-registered and the
 * selected daemon started once. The runtime alone and replacing an installed
 * release are refused here, before anything is written.
 */
async function runWindowsInstall(
  cmd: Extract<Command, { cmd: 'install' }>,
  windows: WindowsHostOps,
  transport: Transport,
  logger: Logger,
): Promise<number> {
  if (cmd.what === 'runtime')
    throw new CliError(
      'unsupported_platform',
      'installing the runtime alone is not available on Windows hosts',
      'puddle install daemon installs the runtime with it',
    );
  // Only a home holding removal records asks its helper, including one whose
  // restoration handed off before its daemon start was lost: one cut short
  // mid-install may have no usable helper yet, and is finished below.
  const restored =
    windowsRemovalRecorded(windows.home) && (await restoreInstalledDaemon(transport, logger));
  const installed = await windows.installedVersion('daemon');
  if (installed !== null && (cmd.version === undefined || installed === cmd.version)) {
    if (restored || (await windows.installationComplete())) {
      logger.info(
        `puddled v${installed} is ${restored ? 'ready' : 'already installed'} on ${transport.label}`,
      );
      return 0;
    }
    // Cut short after `current`: the installer reuses the selected
    // generation, registers the logon task, writes the marker and starts it.
    logger.info(`finishing the interrupted installation of puddled v${installed}`);
    await windows.installDaemon({
      version: installed,
      ...(cmd.tarball !== undefined ? { tarball: cmd.tarball } : {}),
      logger,
    });
    return 0;
  }
  if (installed !== null)
    throw new CliError(
      'unsupported_platform',
      `puddled v${installed} is installed on ${transport.label}; moving it to v${cmd.version} is an upgrade`,
      `puddle upgrade daemon@${cmd.version} upgrades a Windows host that has no live work`,
    );
  const version =
    cmd.version ?? (cmd.tarball !== undefined ? undefined : await resolveHostVersion());
  if (cmd.version !== undefined) pinWarning(logger, cmd.version);
  await windows.installDaemon({
    ...(version !== undefined ? { version } : {}),
    ...(cmd.tarball !== undefined ? { tarball: cmd.tarball } : {}),
    logger,
  });
  return 0;
}

/** Resolve the version (explicit → tarball-derived → newest), warn, install. */
async function installDaemonAt(
  transport: Transport,
  explicit: string | undefined,
  tarball: string | undefined,
  logger: Logger,
  explicitPin = true,
): Promise<number> {
  // A tarball names its own version (install.sh derives it from the file name).
  const version = explicit ?? (tarball !== undefined ? undefined : await resolveHostVersion());
  if (explicit !== undefined && explicitPin) pinWarning(logger, explicit);
  const result = await upgradeDaemon(transport, {
    ...(version !== undefined ? { version } : {}),
    ...(tarball !== undefined ? { tarball } : {}),
    logger,
    confirmInterruption: async (request) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY)
        throw new CliError(
          'upgrade_failed',
          'Daemon-owned work needs explicit interruption approval',
          'Run this update in an interactive terminal after reviewing the affected work',
        );
      return confirm(`${hostUpdateInterruptionMessage(transport.label, request)}\n\nContinue?`);
    },
  });
  logger.info(`puddled ${result.from ?? '(fresh install)'} → ${result.to} on ${transport.label}`);
  return 0;
}

async function installRuntimeAt(
  transport: Transport,
  explicit: string | undefined,
  tarball: string | undefined,
  logger: Logger,
): Promise<number> {
  // The runtime alone needs the coordinator's live-owner review (S4-12).
  refuseManagedWindowsUpdate(transport, 'runtime');
  if (tarball !== undefined && explicit === undefined)
    throw new CliError('bad_arguments', 'A runtime --tarball requires an explicit @version');
  const version = explicit ?? (await resolveHostVersion('runtime'));
  const result = await upgradeHostComponent(transport, 'runtime', { version, tarball, logger });
  logger.info(
    `puddler default ${result.from ?? '(not installed)'} → ${result.to} on ${transport.label}; running runtimes keep their pinned build`,
  );
  return 0;
}

// ---------------------------------------------------------------------------
// upgrade

export async function runUpgrade(
  cmd: Extract<Command, { cmd: 'upgrade' }>,
  logger: Logger,
): Promise<number> {
  if (cmd.what !== undefined) {
    if (!['daemon', 'runtime'].includes(cmd.what) && cmd.tarball !== undefined) {
      throw new CliError(
        'bad_arguments',
        '--tarball applies to daemon and runtime installations only',
      );
    }
    switch (cmd.what) {
      case 'cli':
        assertLocal('cli', cmd.host, 'upgrade');
        return upgradeCli(cmd.version, logger);
      case 'desktop':
        assertLocal('desktop', cmd.host, 'upgrade');
        return setDesktop({ version: cmd.version, verb: 'upgrade' }, logger);
      case 'runtime':
      case 'daemon': {
        const transport = await openHostTransport(cmd.host);
        try {
          if (cmd.what === 'runtime')
            return await installRuntimeAt(transport, cmd.version, cmd.tarball, logger);
          return await installDaemonAt(transport, cmd.version, cmd.tarball, logger);
        } finally {
          transport.dispose();
        }
      }
    }
  }

  // Bare upgrade retains the existing component order; the combined host
  // transaction will replace these individual daemon/runtime operations.
  if (cmd.host !== undefined && cmd.host !== 'local') {
    const transport = await openHostTransport(cmd.host);
    try {
      const runtimeInstalled = (await installedVersion(transport, 'runtime')) !== null;
      if (runtimeInstalled && cmd.tarball !== undefined && cmd.version === undefined)
        throw new CliError('bad_arguments', 'A runtime --tarball requires an explicit @version');
      const version = cmd.version ?? (cmd.tarball ? undefined : await resolveHostVersion());
      await installDaemonAt(transport, version, cmd.tarball, logger, cmd.version !== undefined);
      if (runtimeInstalled) await installRuntimeAt(transport, cmd.version, cmd.tarball, logger);
      return 0;
    } finally {
      transport.dispose();
    }
  }

  const transport = new LocalTransport();
  const daemonVersion = await localInstalledVersion(transport, 'daemon');
  const hostUnchecked = daemonVersion === undefined;
  const daemonInstalled = typeof daemonVersion === 'string';
  // A Windows daemon upgrade selects its release's runtime with it (S4-12),
  // and the runtime alone is refused there.
  const runtimeInstalled =
    !hostUnchecked &&
    transport.hostPlatform !== 'win32' &&
    typeof (await localInstalledVersion(transport, 'runtime')) === 'string';
  if (runtimeInstalled && cmd.tarball !== undefined && cmd.version === undefined)
    throw new CliError('bad_arguments', 'A runtime --tarball requires an explicit @version');
  const desktopInstalled =
    process.platform === 'darwin' && (await findInstalledDesktopApp()) !== null;

  // Daemon and desktop first; the CLI LAST — its upgrade replaces the code
  // that is running this very command, so nothing may run after it but us
  // exiting. The already-loaded process finishes fine; a re-entry would not.
  const hostVersion =
    daemonInstalled || runtimeInstalled
      ? (cmd.version ?? (cmd.tarball ? undefined : await resolveHostVersion()))
      : cmd.version;
  if (daemonInstalled)
    await installDaemonAt(transport, hostVersion, cmd.tarball, logger, cmd.version !== undefined);
  else if (hostUnchecked)
    logger.info("this Windows machine's host components cannot be checked yet — skipping them");
  else logger.info('no daemon installed on this machine — skipping (puddle install daemon)');
  if (runtimeInstalled) await installRuntimeAt(transport, cmd.version, cmd.tarball, logger);
  if (desktopInstalled) await setDesktop({ version: cmd.version, verb: 'upgrade' }, logger);
  else if (process.platform === 'darwin') logger.info('no desktop app installed — skipping');
  return upgradeCli(cmd.version, logger);
}

/**
 * The local host component's version for a bare upgrade, or undefined when
 * it cannot be checked. A Windows machine's home is read natively through
 * its operations (S4-12); an `unsupported_platform` refusal skips the host
 * components, and the bare upgrade still reaches the CLI step.
 */
async function localInstalledVersion(
  transport: Transport,
  component: 'daemon' | 'runtime',
): Promise<string | null | undefined> {
  try {
    return await installedVersion(transport, component);
  } catch (error) {
    if (error instanceof CliError && error.code === 'unsupported_platform') return undefined;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// desktop (shared by install and upgrade)

/**
 * Put the desktop app at a version: the newest (upgrade semantics), or the
 * named one — downgrades included, naming a version is the point. Runs the
 * same check → stage → swap pipeline the app's own update toast uses, inline
 * while the app is closed (a running app must update from its toast: the
 * swap waits for the process to exit, which from here would hang).
 */
async function setDesktop(
  opts: { version?: string; verb: 'install' | 'upgrade' },
  logger: Logger,
): Promise<number> {
  // Linux: no conventional AppImage location exists, so install ASKS for one
  // (upgrades stay in-app — the running app knows its own $APPIMAGE path).
  if (process.platform === 'linux') {
    if (opts.verb !== 'install') {
      throw new CliError(
        'not_installed',
        'AppImages upgrade from inside the app (its toast knows $APPIMAGE)',
        'to place a fresh copy: puddle install desktop',
      );
    }
    return installDesktopAppImage(opts.version, logger);
  }
  const installed = await findInstalledDesktopApp();
  const targetPath = installed?.appPath ?? (await desktopAppInstallPath());
  if (targetPath === null) {
    // Linux branched off above; this is the no-such-platform case (win32).
    throw new CliError('not_installed', 'the desktop app ships for macOS and Linux only');
  }
  if (installed !== null && (await isDesktopAppRunning(installed.appPath))) {
    throw new CliError(
      'already_running',
      'Puddle is running — use its update toast, or quit it and rerun',
    );
  }
  if (opts.verb === 'install' && installed !== null && opts.version === undefined) {
    logger.info(
      `Puddle ${installed.version} is already installed at ${installed.appPath} — ` +
        '`puddle upgrade desktop` moves it to the newest release',
    );
    return 0;
  }
  if (opts.verb === 'install' && installed !== null && installed.version === opts.version) {
    logger.info(`Puddle ${installed.version} is already installed at ${installed.appPath}`);
    return 0;
  }

  const recorded = readDesktopInstallation();
  const sourceBuild =
    recorded?.path === installed?.appPath &&
    recorded?.displayVersion !== undefined &&
    recorded.displayVersion !== recorded.version;
  const update =
    opts.version !== undefined
      ? await desktopUpdateAt(opts.version)
      : await checkForDesktopUpdate(sourceBuild ? '0.0.0' : (installed?.version ?? '0.0.0'));
  if (update === null) {
    if (opts.version !== undefined) {
      throw new CliError(
        'not_installed',
        `release v${opts.version} has no desktop build for this platform/architecture`,
      );
    }
    if (installed === null) {
      throw new CliError(
        'not_installed',
        'no Puddle desktop release is available for this macOS architecture',
      );
    }
    logger.info(`Puddle ${installed.version} is already the latest release`);
    return 0;
  }
  const move =
    installed === null
      ? `installing Puddle ${update.version}`
      : `Puddle ${installed.version} → ${update.version}` +
        (isNewerVersion(update.version, installed.version) ? '' : ' (a downgrade)');
  logger.info(move);
  const staged = await stageDesktopUpdate(update, { logger });
  await applyDesktopUpdate(staged, { targetPath, detach: false, relaunch: false, logger });
  const protocol = componentProtocolForVersion(update.version);
  recordDesktopInstallation({
    path: targetPath,
    version: update.version,
    ...(protocol ? { protocol } : {}),
  });
  logger.info(`Puddle ${update.version} installed at ${targetPath}`);
  return 0;
}

/**
 * Linux `install desktop`: download + verify the AppImage and place it where
 * the user says (there is no /Applications convention to assume). The file
 * keeps the stable name Puddle.AppImage so launchers point at a path the
 * app's own in-app updater can keep swapping. Afterwards the directory opens
 * in the file manager (best-effort) so the app is right there to run or drag
 * into a launcher.
 */
async function installDesktopAppImage(
  version: string | undefined,
  logger: Logger,
): Promise<number> {
  const update =
    version !== undefined ? await desktopUpdateAt(version) : await checkForDesktopUpdate('0.0.0');
  if (update === null) {
    throw new CliError(
      'not_installed',
      version !== undefined
        ? `release v${version} has no AppImage for this architecture`
        : 'no Puddle desktop release is available for this Linux architecture',
    );
  }
  const dir = expandHome(await ask('Where should the AppImage be stored?', '~/puddle'));
  const target = join(dir, 'Puddle.AppImage');
  if (existsSync(target) && version === undefined) {
    logger.info(`${target} already exists — the app updates itself in-app (its update toast)`);
    return 0;
  }
  logger.info(`installing Puddle ${update.version} to ${target}`);
  const staged = await stageDesktopUpdate(update, { logger });
  await mkdir(dir, { recursive: true });
  await rm(target, { force: true });
  try {
    await rename(staged.stagedPath, target); // same filesystem
  } catch {
    await copyFile(staged.stagedPath, target); // cache and target on different mounts
    await chmod(target, 0o755);
  }
  await rm(staged.dir, { recursive: true, force: true });
  const protocol = componentProtocolForVersion(update.version);
  recordDesktopInstallation({
    path: target,
    version: update.version,
    ...(protocol ? { protocol } : {}),
  });
  logger.info(`installed — run it directly (${target}) or add it to your launcher`);
  // Show the file where it landed; a headless box just skips this.
  // windows-hide-exempt: Linux only (AppImage install; xdg-open shows the folder)
  const opener = spawn('xdg-open', [dir], { stdio: 'ignore', detached: true });
  opener.on('error', () => undefined);
  opener.unref();
  return 0;
}

function expandHome(path: string): string {
  if (path === '~') return homedir();
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

// ---------------------------------------------------------------------------
// remove

export async function runRemove(
  cmd: Extract<Command, { cmd: 'remove' }>,
  logger: Logger,
): Promise<number> {
  switch (cmd.what) {
    case 'cli':
      assertLocal('cli', cmd.host, 'remove');
      return removeCli(cmd.yes, logger);
    case 'desktop':
      assertLocal('desktop', cmd.host, 'remove');
      return removeDesktop(cmd.yes, logger);
    case 'daemon':
      return removeDaemonCmd(cmd, logger);
  }
}

async function removeDesktop(yes: boolean, logger: Logger): Promise<number> {
  if (process.platform !== 'darwin') {
    throw new CliError(
      'not_installed',
      'desktop removal is macOS-only',
      'an AppImage carries no fixed path — delete the file where you put it (puddle install desktop defaults to ~/puddle/Puddle.AppImage)',
    );
  }
  const installed = await findInstalledDesktopApp();
  if (installed === null) {
    logger.info('no Puddle.app in /Applications or ~/Applications — nothing to remove');
    return 0;
  }
  if (await isDesktopAppRunning(installed.appPath)) {
    throw new CliError('already_running', 'Puddle is running — quit it first');
  }
  const proceed = await confirm(
    `Delete ${installed.appPath} (Puddle ${installed.version})? Daemons and their sessions ` +
      `are untouched.`,
    { skip: yes },
  );
  if (!proceed) {
    logger.info('nothing removed');
    return 0;
  }
  await rm(installed.appPath, { recursive: true, force: true });
  await pruneDesktopUpdateCache([]);
  logger.info(`deleted ${installed.appPath} (recent hosts kept in ~/.puddle/recent-hosts.json)`);
  return 0;
}

async function removeDaemonCmd(
  cmd: Extract<Command, { cmd: 'remove' }>,
  logger: Logger,
): Promise<number> {
  const target = cmd.host ?? 'local';
  const transport = await openHostTransport(cmd.host);
  let tunnel: Awaited<ReturnType<typeof openTunnel>> | null = null;
  try {
    if (await hasPersistentHostInstallation(transport))
      return await removePersistentDaemonCmd(cmd, transport, logger);
    if (cmd.stopRuntimes)
      throw new CliError(
        'bad_arguments',
        '--stop-runtimes requires a persistent runtime installation',
      );
    const installed = await installedVersion(transport);
    if (installed === null) {
      logger.info(
        `no bootstrap-managed daemon on ${transport.label} — nothing to remove` +
          ` (its data, if any, stays under ~/.puddle)`,
      );
      return 0;
    }
    // A Windows home is removed only by coordinated removal (stage 4 plan,
    // S4-11). One without its persistent markers is refused here, before any
    // probe, question, worktree sweep or frontend stop; removeDaemon refuses
    // too, as a backstop.
    if (transport.hostPlatform === 'win32')
      throw new CliError(
        'unsupported_platform',
        `${transport.label} runs Windows, whose installations are removed only by coordinated removal`,
        'a Windows home without its installed release cannot be removed by this command',
      );

    // Best-effort inventory: what this removal interrupts and whose data
    // stays behind. A daemon that is down simply lists as unknown.
    let live: Session[] | null = null;
    let profileNames: string[] | null = null;
    try {
      const authority = await acquireAuthority(transport);
      try {
        let port = await readDaemonPort(transport);
        if (transport instanceof SshTransport) {
          tunnel = await openTunnel(transport, port, {
            ready: (localPort) => waitForHttp(`http://127.0.0.1:${localPort}/api/version`, 8000),
          });
          port = tunnel.localPort;
        }
        const client = new DaemonClient(port, authority);
        live = await client.liveSessions();
        profileNames = (await client.profiles()).map((p) => p.name);
      } finally {
        authority.close();
      }
    } catch {
      // Daemon down or unreachable — the removal proceeds either way.
    }

    logger.info(`puddled v${installed} on ${transport.label}`);
    if (live !== null && live.length > 0) {
      logger.warn(`${live.length} running session(s) will be interrupted:`);
      for (const s of live) {
        logger.warn(`  ${s.id.slice(0, 8)}  ${s.status}  ${s.title ?? '(untitled)'}`);
      }
    }
    if (profileNames !== null && profileNames.length > 0) {
      logger.info(`profiles on this daemon: ${profileNames.join(', ')}`);
    }

    const proceed = await confirm(
      `Stop puddled v${installed} on ${transport.label}, unregister its supervisor, and ` +
        `uninstall it?`,
      { skip: cmd.yes },
    );
    if (!proceed) {
      logger.info('nothing removed');
      return 0;
    }

    // The purge decision: --purge asks for it outright; interactively it is
    // its own question, defaulting to NO so the data survives by default.
    let purge = cmd.purge;
    if (!purge && !cmd.yes) {
      purge = await confirm(
        `Also delete ~/.puddle on ${transport.label} — profiles, session history, agent ` +
          `credentials, and WORKTREES?`,
      );
    }
    if (purge) {
      const dirty = await sweepDirtyWorktrees(transport);
      if (dirty.length > 0) {
        logger.warn('these worktrees carry uncommitted or unpushed work:');
        for (const path of dirty) logger.warn(`  ${path}`);
        const anyway = cmd.yes
          ? true // --yes --purge: explicit flags, warned above
          : await confirm('Delete them anyway?');
        if (!anyway) {
          purge = false;
          logger.info('keeping ~/.puddle — only the install is removed');
        }
      }
    }

    // A frontend for this target dies with its daemon.
    const record = readFrontendRecord(target);
    if (record !== null) {
      if ((await checkFrontend(record)) === 'dead') removeFrontendRecord(target);
      else {
        await terminateFrontend(record);
        logger.info(`stopped the frontend for ${target}`);
      }
    }
    await tunnel?.close();
    tunnel = null;

    await removeDaemon(transport, { purge, logger });
    logger.info(
      purge
        ? `puddled removed from ${transport.label}; ~/.puddle deleted`
        : `puddled removed from ${transport.label}; data kept — \`puddle launch\` reinstalls and resumes`,
    );
    return 0;
  } finally {
    await tunnel?.close();
    transport.dispose();
  }
}
