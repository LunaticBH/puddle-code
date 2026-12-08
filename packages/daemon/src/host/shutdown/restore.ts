import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import { runCompilationCommand } from '../../compilation/process.js';
import {
  requireUnchangedServiceDefinition,
  startReplacementService,
} from '../supervision/replacement.js';
import { serviceIsStopped } from '../supervision/stopped.js';
import { readLatestShutdown, ShutdownJournalWriter } from './journal.js';
import type { ShutdownServiceOptions } from './services.js';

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
  const attempt = readLatestShutdown(home);
  if (!attempt) return 'none';
  options.requireCurrent();
  const writer = ShutdownJournalWriter.open(home, attempt, () => options.requireCurrent());
  const journal = writer.read();
  const state = (action: string) => journal.actions.find((item) => item.action === action)?.state;
  const connector = journal.connector;
  if (!connector || state('restore-connector') !== 'planned') return 'none';
  // A connector stop that was never attempted left it as it was: nothing to restore.
  if (state('stop-connector') === 'planned') return 'not_needed';
  const run = options.run ?? runCompilationCommand;
  const boot = await (
    options.bootIdentity ?? (() => readHostBootIdentity({ platform: options.platform }))
  )();
  let needed = boot !== null && boot === journal.boot_id;
  if (needed) {
    try {
      // A changed or removed definition, or a connector that runs again, is not ours to start.
      await requireUnchangedServiceDefinition(home, connector, run);
      needed = await serviceIsStopped(home, connector, run);
    } catch {
      needed = false;
    }
  }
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
  if (state('stop-connector') === 'started') await writer.observe('stop-connector', async () => {});
  if (state('stop-daemon') === 'started') await writer.observe('stop-daemon', async () => {});
  await writer.run('restore-connector', () => startReplacementService(home, connector, run));
  return 'restored';
}
