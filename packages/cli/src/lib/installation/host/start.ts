import { hostShutdownRestoreResultSchema, type HostShutdownRestoreResult } from '@puddle/shared';
import { windowsOps } from '../../host/windows/ops.js';
import { hostPaths } from '../../paths.js';
import type { Transport } from '../../transport/transport.js';
import { waitForStartedDaemon, waitForInspectedDaemon } from '../../auth/readiness.js';
import { CliError, type Logger } from '../../types.js';

type ConnectorRestore = HostShutdownRestoreResult['connector_restore'];
/** Receives the start's connector restore result, when its helper printed one. */
export type OnConnectorRestore = (restore: ConnectorRestore) => void;

/** Trusted OS/SSH request only; readiness, not an exit code, establishes a usable daemon. */
export function startInstalledDaemon(transport: Transport, timeoutMs = 20_000, logger?: Logger) {
  return startSelectedDaemon(transport, () => waitForStartedDaemon(transport, timeoutMs), logger);
}

/** Starting an older selected service is separate from approving its replacement. */
export function startInstalledDaemonForInspection(
  transport: Transport,
  timeoutMs = 20_000,
  logger?: Logger,
  onConnectorRestore?: OnConnectorRestore,
) {
  return startSelectedDaemon(
    transport,
    () => waitForInspectedDaemon(transport, timeoutMs),
    logger,
    onConnectorRestore,
  );
}

async function startSelectedDaemon<T>(
  transport: Transport,
  observe: () => Promise<T>,
  logger?: Logger,
  onConnectorRestore?: OnConnectorRestore,
): Promise<T> {
  const windows = windowsOps(transport);
  try {
    // Windows: the same helper mode, as argv to the selected release's node.exe.
    // Shut down keeps no connector journal there, so there is no restore to read.
    if (windows) await windows.startSelectedDaemon();
    else {
      const started = await transport.exec(
        `${hostPaths.current}/bin/node ${hostPaths.current}/daemon/host-update.mjs ` +
          `--home ${hostPaths.home} --start-daemon`,
        { timeoutMs: 120_000 },
      );
      const restore = started.code === 0 ? readConnectorRestore(started.stdout) : null;
      if (restore) {
        if (logger) reportConnectorRestore(transport, restore, logger);
        onConnectorRestore?.(restore);
      }
    }
  } catch {
    // A failed channel may have lost a successful supervisor reply. Observe once
    // through authenticated readiness; never retry startup or fall back to install.
  }
  try {
    return await observe();
  } catch (error) {
    if (!(error instanceof CliError) || error.code !== 'daemon_start_timeout') throw error;
    throw new CliError(
      'daemon_start_timeout',
      `The selected puddled service did not become ready on ${transport.label}`,
      'Inspect puddle updates and puddle logs on this host; unfinished updates require explicit recovery',
    );
  }
}

/**
 * Since 28.57 the start also restores the connector a Shut down stopped. Older helpers
 * print nothing. Only the strict, bounded result is read, and it never fails the start.
 */
function readConnectorRestore(stdout: string): ConnectorRestore | null {
  if (Buffer.byteLength(stdout) > 1024) return null;
  try {
    return hostShutdownRestoreResultSchema.parse(JSON.parse(stdout)).connector_restore;
  } catch {
    return null;
  }
}

function reportConnectorRestore(
  transport: Transport,
  restore: ConnectorRestore,
  logger: Logger,
): void {
  if (restore === 'restored')
    logger.info(`started remote access again on ${transport.label}, which Shut down had stopped`);
  else if (restore === 'failed')
    logger.warn(
      `remote access on ${transport.label} may still be stopped after Shut down; ` +
        'it starts again at the next boot or login',
    );
}
