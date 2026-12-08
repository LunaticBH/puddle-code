import { hostShutdownRestoreResultSchema } from '@puddle/shared';
import { hostPaths } from '../../paths.js';
import type { Transport } from '../../transport/transport.js';
import { waitForStartedDaemon, waitForInspectedDaemon } from '../../auth/readiness.js';
import { CliError, type Logger } from '../../types.js';

/** Trusted OS/SSH request only; readiness, not an exit code, establishes a usable daemon. */
export function startInstalledDaemon(transport: Transport, timeoutMs = 20_000) {
  return startSelectedDaemon(transport, () => waitForStartedDaemon(transport, timeoutMs));
}

/** Starting an older selected service is separate from approving its replacement. */
export function startInstalledDaemonForInspection(
  transport: Transport,
  timeoutMs = 20_000,
  logger?: Logger,
) {
  return startSelectedDaemon(transport, () => waitForInspectedDaemon(transport, timeoutMs), logger);
}

async function startSelectedDaemon<T>(
  transport: Transport,
  observe: () => Promise<T>,
  logger?: Logger,
): Promise<T> {
  try {
    const started = await transport.exec(
      `${hostPaths.current}/bin/node ${hostPaths.current}/daemon/host-update.mjs ` +
        `--home ${hostPaths.home} --start-daemon`,
      { timeoutMs: 120_000 },
    );
    if (started.code === 0 && logger) reportConnectorRestore(transport, started.stdout, logger);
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
function reportConnectorRestore(transport: Transport, stdout: string, logger: Logger): void {
  if (Buffer.byteLength(stdout) > 1024) return;
  let restore;
  try {
    restore = hostShutdownRestoreResultSchema.parse(JSON.parse(stdout)).connector_restore;
  } catch {
    return;
  }
  if (restore === 'restored')
    logger.info(`started remote access again on ${transport.label}, which Shut down had stopped`);
  else if (restore === 'failed')
    logger.warn(
      `remote access on ${transport.label} may still be stopped after Shut down; ` +
        'it starts again at the next boot or login',
    );
}
