import type { ConfirmHostUpdateInterruption } from '../installation/host/apply.js';
import { waitForStartedDaemon } from '../auth/readiness.js';
import { PROTOCOL_VERSION, type HostInspection, type VersionResponse } from '@puddle/shared';
import {
  installDaemon,
  installedVersion,
  type BootstrapOptions,
} from '../installation/bootstrap.js';
import { decideHandshake, runHandshake, type ConfirmDaemonUpgrade } from './handshake.js';
import { acquireAuthority, type HostConnection } from '../auth/connection-authority.js';
import { inspectHost } from '../auth/control-channel.js';
import { hostPaths } from '../paths.js';
import type { Transport } from '../transport/transport.js';
import { CliError, type CliEvent, type Logger, silentLogger } from '../types.js';
import { hasPersistentHostInstallation } from '../installation/host/presence.js';
import { startInstalledDaemonForInspection } from '../installation/host/start.js';
import { upgradeDaemon } from '../installation/upgrade.js';
import { windowsOps, type WindowsHostOps } from '../host/windows/ops.js';

/**
 * A running frontend: the UI server (and tunnel, in SSH mode) behind one
 * handle. This is the seam a future desktop shell builds on — stop() closes
 * only client-side pieces; the daemon and its agents keep running.
 */
export interface RunningFrontend {
  origin: string;
  /** Mint a single-use browser invitation. Never persist the returned URL. */
  createInvitation(): string;
  launcherPath: string;
  /** The UI server's per-instance identity (see UiServer.nonce). */
  nonce: string;
  daemon: VersionResponse;
  /** Whether puddled outlives this frontend or is held by its SSH connection. */
  daemonLifetime: 'persistent' | 'frontend';
  onEvent(cb: (e: CliEvent) => void): () => void;
  stop(): Promise<void>;
}

export interface DaemonLease {
  /** Re-establish the attached daemon after the SSH connection itself recovers. */
  ensureRunning(): Promise<void>;
  /** Cleanly stop the daemon before closing the frontend's SSH connection. */
  stop(): Promise<void>;
}

export interface DaemonEndpoint {
  /** The daemon's own port on its host (not a tunnel port). */
  port: number;
  authority: HostConnection;
  /** True when this call installed or restarted the daemon. */
  bootstrapped: boolean;
  /** Persistent supervisor, or an SSH channel owned by this frontend. */
  daemonLifetime: 'persistent' | 'frontend';
  /** Present only when daemonLifetime is `frontend`. */
  lease?: DaemonLease;
}

/**
 * Make sure a daemon is answering on its host by starting its selected service
 * or bootstrapping a legacy/fresh host; return its port and connection authority.
 * Legacy inspection stays on the host because the
 * tunnel may not exist and the master credential must never leave it.
 */
export async function ensureDaemon(
  transport: Transport,
  opts: BootstrapOptions & {
    logger?: Logger;
    /** SSH-only recovery for hosts that reap a detached nohup child. */
    attachedFallback?: () => Promise<DaemonEndpoint>;
    /** Test seam; normal launches use five seconds with a fallback, twenty without. */
    startTimeoutMs?: number;
    noUpgrade?: boolean;
    confirmDaemonUpgrade?: ConfirmDaemonUpgrade;
    confirmInterruption?: ConfirmHostUpdateInterruption;
  },
): Promise<DaemonEndpoint> {
  const logger = opts.logger ?? silentLogger;
  const startTimeoutMs =
    opts.startTimeoutMs ?? (opts.attachedFallback === undefined ? 20_000 : 5_000);
  let mismatch: CliError | undefined;
  try {
    const authority = await acquireAuthority(transport);
    return { port: authority.port, authority, bootstrapped: false, daemonLifetime: 'persistent' };
  } catch (err) {
    if (err instanceof CliError && err.code === 'protocol_mismatch') mismatch = err;
  }
  // A Windows host pipe that answers without the home's proof is not the
  // home's daemon: the home's pipes are renamed away from it under the
  // install lock, and a silent holder refuses (stage 4 plan, S4-10). The
  // daemon is then started as from any stopped installation below.
  const windows = windowsOps(transport);
  if (windows !== null && mismatch === undefined) await renameForeignHostPipe(windows, logger);
  let inspection = await inspectHost(transport).catch((err: unknown) => {
    // A known, live mismatch must never become a blind bootstrap when inspection fails.
    if (err instanceof CliError || mismatch) throw err;
    return null;
  });
  if (!inspection && mismatch) throw mismatch;
  let selectedStarted = false;
  if (!inspection && (await hasPersistentHostInstallation(transport))) {
    logger.info(`starting the selected puddled service on ${transport.label}`);
    inspection = await startInstalledDaemonForInspection(transport, startTimeoutMs);
    selectedStarted = true;
  }
  const install = async () => {
    await installDaemon(transport, opts);
    return waitAfterInstall(transport, opts, logger, true, startTimeoutMs);
  };
  // Upgrading a Windows host's daemon is S4-12's. Until then a host whose
  // daemon needs one is refused here, before the approval prompt and before
  // anything is installed (stage 4 plan, S4-10).
  if (inspection && windows !== null) refuseWindowsDaemonUpgrade(transport, inspection);
  if (inspection) {
    let replacement: DaemonEndpoint | undefined;
    try {
      await runHandshake({
        host: transport.label,
        inspection,
        noUpgrade: opts.noUpgrade,
        confirmDaemonUpgrade: opts.confirmDaemonUpgrade,
        reinspect: () => inspectHost(transport),
        logger,
        upgradeDaemon: async () => {
          await upgradeDaemon(transport, opts);
          replacement = await waitAfterInstall(transport, opts, logger, true, startTimeoutMs);
          return replacement.authority.version!;
        },
      });
      if (replacement) return replacement;
      // Inspection found a compatible host. Retry its authority, without reinstalling it.
      const authority = await acquireAuthority(transport);
      return {
        port: authority.port,
        authority,
        bootstrapped: selectedStarted,
        daemonLifetime: 'persistent',
      };
    } catch (err) {
      replacement?.authority.close();
      await replacement?.lease?.stop();
      throw err;
    }
  }

  if ((await installedVersion(transport)) !== null) {
    logger.info(`restarting puddled on ${transport.label}`);
  }
  return install();
}

/**
 * Renames a Windows home's pipes away from a host pipe holder that answers
 * without the home's proof, under the install lock. A holder that stays
 * silent is never grounds to rotate (exported for tests).
 */
export async function renameForeignHostPipe(
  windows: Pick<WindowsHostOps, 'hostPipe' | 'renameSquattedPipes'>,
  logger: Logger,
): Promise<boolean> {
  if ((await windows.hostPipe()) !== 'foreign') return false;
  logger.warn(`a programme that is not this home's daemon answers on its host pipe`);
  return windows.renameSquattedPipes(logger);
}

/** A Windows host whose daemon this client could use only after an upgrade (exported for tests). */
export function refuseWindowsDaemonUpgrade(transport: Transport, inspection: HostInspection): void {
  const daemon = inspection.version;
  if (decideHandshake(PROTOCOL_VERSION, daemon.protocol).kind !== 'upgrade-daemon') return;
  throw new CliError(
    'unsupported_platform',
    `${transport.label} runs puddled ${daemon.version} (protocol ${daemon.protocol.major}.` +
      `${daemon.protocol.minor}); this client needs protocol ${PROTOCOL_VERSION.major}, and ` +
      'upgrading a Windows daemon is not available yet',
    `use a Puddle CLI that speaks protocol ${daemon.protocol.major} with this daemon`,
  );
}

async function waitAfterInstall(
  transport: Transport,
  opts: { attachedFallback?: () => Promise<DaemonEndpoint> },
  logger: Logger,
  bootstrapped: boolean,
  timeoutMs: number,
): Promise<DaemonEndpoint> {
  try {
    const started = await waitForStartedDaemon(transport, timeoutMs);
    return { ...started, bootstrapped, daemonLifetime: 'persistent' };
  } catch (err) {
    if (
      !(err instanceof CliError) ||
      err.code !== 'daemon_start_timeout' ||
      opts.attachedFallback === undefined ||
      !(await detachedNohupWasReaped(transport))
    ) {
      throw err;
    }
    logger.warn(
      `puddled could not stay detached on ${transport.label} — keeping it attached to this frontend; ` +
        'session state stays on disk and can resume on the next launch',
    );
    return opts.attachedFallback();
  }
}

/**
 * A fallback is safe only when install.sh explicitly selected nohup and its
 * recorded child is no longer alive. A live-but-unhealthy process or a real
 * supervisor must be diagnosed, never joined by a competing daemon. Exported
 * only so the POSIX invariance test can pin the commands it sends.
 */
export async function detachedNohupWasReaped(transport: Transport): Promise<boolean> {
  if (transport.kind !== 'ssh') return false;
  const supervisor = (await transport.readFile(hostPaths.supervisor))?.trim();
  if (supervisor !== 'nohup') return false;
  const rawPid = (await transport.readFile(hostPaths.pid))?.trim() ?? '';
  if (!/^[1-9][0-9]*$/.test(rawPid)) return true;
  const probe = await transport.exec(`kill -0 ${rawPid}`, { timeoutMs: 5000 });
  return probe.code !== 0;
}
