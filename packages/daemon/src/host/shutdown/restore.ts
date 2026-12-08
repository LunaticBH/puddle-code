import type { HostServiceReplacement } from '@puddle/shared';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import { runCompilationCommand, type CompilationCommandRunner } from '../../compilation/process.js';
import {
  requireUnchangedServiceDefinition,
  startReplacementService,
} from '../supervision/replacement.js';
import { serviceIsStopped } from '../supervision/stopped.js';
import { readLatestShutdown, ShutdownJournalWriter } from './journal.js';
import type { ShutdownServiceOptions } from './services.js';

/** A changed or removed definition, or a connector that runs again, is not ours to start. */
export async function connectorRestorable(
  home: string,
  connector: HostServiceReplacement,
  run: CompilationCommandRunner,
): Promise<boolean> {
  try {
    await requireUnchangedServiceDefinition(home, connector, run);
    return await serviceIsStopped(home, connector, run);
  } catch {
    return false;
  }
}

/**
 * The one start of the recorded connector. A start its own checks refuse before the command
 * is recorded as never sent. A sent start whose reply is lost stays started and is thrown.
 */
export async function dispatchConnectorRestore(
  home: string,
  writer: ShutdownJournalWriter,
  connector: HostServiceReplacement,
  run: CompilationCommandRunner,
): Promise<'restored' | 'not_needed'> {
  let started = false;
  let dispatched = false;
  try {
    await writer.run('restore-connector', async () => {
      started = true;
      await startReplacementService(home, connector, run, false, () => {
        dispatched = true;
      });
    });
    return 'restored';
  } catch (error) {
    if (!started || dispatched) throw error;
    writer.withdraw('restore-connector');
    return 'not_needed';
  }
}

/** An unreadable record names no attempt: there is nothing it could restore. */
function openLatest(home: string, requireCurrent: () => void): ShutdownJournalWriter | null {
  let attempt: string | null;
  try {
    attempt = readLatestShutdown(home);
  } catch {
    return null;
  }
  if (!attempt) return null;
  requireCurrent();
  try {
    return ShutdownJournalWriter.open(home, attempt, requireCurrent);
  } catch {
    return null;
  }
}

/**
 * After an explicit daemon start, start the connector the latest shut down stopped, once.
 * The caller holds startup's update and installer exclusion and has just started a daemon
 * whose service it proved stopped. It catches every error: a failed restore never fails
 * the start, and a started restore is never attempted again.
 */
export async function restoreShutdownConnector(
  home: string,
  options: ShutdownServiceOptions & { requireCurrent: () => void },
): Promise<'none' | 'restored' | 'not_needed'> {
  const writer = openLatest(home, () => options.requireCurrent());
  if (!writer) return 'none';
  const journal = writer.read();
  const state = (action: string) => journal.actions.find((item) => item.action === action)?.state;
  const connector = journal.connector;
  if (!connector || state('restore-connector') !== 'planned') return 'none';
  // A connector stop that was never sent left it as it was: nothing to restore.
  const stop = state('stop-connector');
  if (stop === 'planned' || stop === 'skipped') return 'not_needed';
  const run = options.run ?? runCompilationCommand;
  const boot = await (
    options.bootIdentity ?? (() => readHostBootIdentity({ platform: options.platform }))
  )();
  const needed =
    boot !== null && boot === journal.boot_id && (await connectorRestorable(home, connector, run));
  // Startup proved the daemon's service stopped before its start command, so a daemon stop
  // that was never sent is no longer needed.
  if (state('stop-daemon') === 'planned') writer.skip('stop-daemon');
  if (!needed) {
    // After a boot change, boot or login started the enabled connector itself.
    writer.skip('restore-connector');
    return 'not_needed';
  }
  // Fresh proof for earlier unconfirmed stops: the connector is stopped (checked above)
  // and startup proved the daemon stopped.
  if (stop === 'started') await writer.observe('stop-connector', async () => {});
  if (state('stop-daemon') === 'started') await writer.observe('stop-daemon', async () => {});
  return dispatchConnectorRestore(home, writer, connector, run);
}
