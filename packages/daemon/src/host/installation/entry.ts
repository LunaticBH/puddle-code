import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  inspectHostRemoval,
  updateWorkerExecutables,
  windowsHostExecutables,
} from '@puddle/shared/node/host-control';
import { readSelector } from '@puddle/shared/node/platform';
import { disposeCompilationCommands, runCompilationCommand } from '../../compilation/process.js';
import { startSelectedDaemon } from '../startup/daemon.js';
import { restoreRemovedHostServices } from '../removal/restoration/execute.js';
import {
  prepareHostRemoval,
  finishHostRemoval,
  inspectHostRemovalResult,
} from '../removal/coordinator.js';
import { hostRemovalFinishSchema, hostPurgeApplySchema } from '@puddle/shared';
import { prepareHostPurge, applyHostPurge } from '../removal/purge/coordinator.js';
import { countPurgeHistory } from '../removal/purge/history.js';
import { inspectHostPurge } from '../removal/purge/records.js';
import {
  inspectShutdownServices,
  stopShutdownServices,
  withdrawShutdownExit,
} from '../shutdown/services.js';

/**
 * The fixed refusal of purging a Windows host (stage 4 plan, S4-11): it has
 * no reboot barrier, verified retirement or accepted bulk deletion under
 * Windows file locks. Coordinated removal and restoration run there.
 * Printed before anything is read or written.
 */
export const WINDOWS_PURGE_REFUSAL =
  'Purging a removed host is not available on Windows hosts; its data is kept';

/** Commands reachable only through trusted host OS/SSH execution of the selected helper. */
export async function runHostInstallationEntry(
  args: string[],
  entry: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (args[0] !== '--home') return false;
  const action = args[2];
  if (!(
    (args.length === 3 &&
      [
        '--start-daemon',
        '--inspect-removal',
        '--inspect-removal-result',
        '--inspect-purge',
        '--count-purge-history',
      ].includes(action!)) ||
    (action === '--prepare-purge' && args.length === 4) ||
    (action === '--apply-purge' && args.length === 6) ||
    (action === '--prepare-removal' && (args.length === 3 || args.length === 4)) ||
    (action === '--finish-removal' && args.length === 7) ||
    (action === '--restore-services' &&
      (args.length === 4 || (args.length === 5 && args[4] === '--resume'))) ||
    (['--inspect-shutdown', '--stop-services', '--withdraw-exit'].includes(action!) &&
      args.length === 5 &&
      args[3] === '--attempt')
  ))
    return false;
  if (
    platform === 'win32' &&
    ['--inspect-purge', '--count-purge-history', '--prepare-purge', '--apply-purge'].includes(
      action!,
    )
  ) {
    console.error(WINDOWS_PURGE_REFUSAL);
    process.exitCode = 1;
    return true;
  }
  const home = args[1]!;
  let interrupted = false;
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const interrupt = () => {
    interrupted = true;
    disposeCompilationCommands();
  };
  for (const signal of signals) process.on(signal, interrupt);
  try {
    let paths: { release_path: string };
    if (platform === 'win32') {
      // Every path canonical (realpathSync.native), as readSelector and
      // windowsHostExecutables spell them (S4-5 review, S4-8).
      entry = realpathSync.native(entry);
      const windows = windowsHostExecutables(home, dirname(dirname(entry)));
      if (
        windows.entry_path !== entry ||
        windows.node_path !== realpathSync.native(process.execPath) ||
        readSelector(home, 'current').path !== windows.release_path
      )
        throw new Error('Host management must use its own selected release');
      paths = windows;
    } else {
      entry = realpathSync(entry);
      const posix = updateWorkerExecutables(home, dirname(dirname(entry)));
      if (
        posix.entry_path !== entry ||
        posix.node_path !== realpathSync(process.execPath) ||
        realpathSync(join(home, 'bin/current')) !== posix.release_path
      )
        throw new Error('Host management must use its own selected release');
      paths = posix;
    }
    const run: typeof runCompilationCommand = (command) => {
      if (interrupted) throw new Error('Host management was interrupted');
      return runCompilationCommand({ ...command, detached: false });
    };
    const shutdown = { run, authorised: () => !interrupted, platform };
    if (action === '--inspect-shutdown')
      console.log(
        JSON.stringify(await inspectShutdownServices(home, paths.release_path, args[4]!, shutdown)),
      );
    else if (action === '--stop-services')
      console.log(
        JSON.stringify(await stopShutdownServices(home, paths.release_path, args[4]!, shutdown)),
      );
    else if (action === '--withdraw-exit')
      console.log(
        JSON.stringify(await withdrawShutdownExit(home, paths.release_path, args[4]!, shutdown)),
      );
    else if (action === '--inspect-removal') console.log(JSON.stringify(inspectHostRemoval(home)));
    else if (action === '--inspect-purge') console.log(JSON.stringify(inspectHostPurge(home)));
    // Counts for the purge review (fork 87): files only, never the database.
    else if (action === '--count-purge-history')
      console.log(JSON.stringify(await countPurgeHistory(home)));
    else if (action === '--prepare-purge')
      console.log(
        JSON.stringify(
          await prepareHostPurge(home, paths.release_path, args[3]!, {
            run,
            authorised: () => !interrupted,
          }),
        ),
      );
    else if (action === '--apply-purge')
      await applyHostPurge(
        home,
        paths.release_path,
        hostPurgeApplySchema.parse({ id: args[3], fingerprint: args[4], attempt_id: args[5] }),
        { run, authorised: () => !interrupted },
      );
    else if (action === '--inspect-removal-result')
      console.log(JSON.stringify(inspectHostRemovalResult(home)));
    else if (action === '--prepare-removal')
      console.log(
        JSON.stringify(
          await prepareHostRemoval(home, paths.release_path, args[3], {
            run,
            platform,
            authorised: () => !interrupted,
          }),
        ),
      );
    else if (action === '--finish-removal')
      await finishHostRemoval(
        home,
        paths.release_path,
        hostRemovalFinishSchema.parse({
          id: args[3],
          fingerprint: args[4],
          attempt_id: args[5],
          disposition: args[6],
        }),
        { run, platform, authorised: () => !interrupted },
      );
    else if (action === '--restore-services')
      await restoreRemovedHostServices(home, paths.release_path, args[3]!, {
        run,
        platform,
        authorised: () => !interrupted,
        resume: args[4] === '--resume',
      });
    else
      console.log(
        JSON.stringify(
          await startSelectedDaemon(home, paths.release_path, {
            run,
            platform,
            // A local start may leave the supervisor as a detached child; an SSH session never does.
            windows: { detached: true },
          }),
        ),
      );
    if (interrupted) throw new Error('Host management was interrupted');
  } catch {
    // Saved service configuration may contain secrets; never forward raw diagnostics.
    console.error(
      action === '--start-daemon'
        ? 'The selected daemon could not be started'
        : action === '--inspect-shutdown' ||
            action === '--stop-services' ||
            action === '--withdraw-exit'
          ? 'The host shut down could not be inspected or completed'
          : 'The recorded host removal could not be inspected or restored',
    );
    process.exitCode = 1;
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
  }
  return true;
}
