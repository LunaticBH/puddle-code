import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WindowsProcess } from '@puddle/shared/node/platform';

/**
 * Vitest global setup (see process-guard.ts). Windows only: the run gets a
 * temporary directory of its own, which every test process inherits as
 * TEMP and TMP, so a process whose command line names it was started by this
 * run (a fake agent, a shell started with a temporary home's hook, a
 * daemon). Any still running once the run ends is stopped, with its
 * descendants, and fails the run, as does a process table that cannot be
 * read. The directory, with every temporary file the run left in it, is
 * removed then either way. A configuration loaded within a run
 * that already has a directory leaves it to that run. Off Windows it does
 * nothing.
 */

export interface RunGuardOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Where the run's directory is made; the system temporary directory by default. */
  tmp?: string;
  /** Stops what names the directory; process-guard.ts's stopNaming by default. */
  stopNaming?: (directory: string) => Promise<WindowsProcess[]>;
  /** Told the run failed; sets `process.exitCode` by default. */
  fail?: () => void;
}

/** The run guard's set-up: its teardown, or undefined when it does nothing. */
export function startRunGuard(options: RunGuardOptions = {}): (() => Promise<void>) | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== 'win32' || env.PUDDLE_TEST_RUN_DIR) return undefined;
  const directory = realpathSync.native(mkdtempSync(join(options.tmp ?? tmpdir(), 'puddle-run-')));
  env.PUDDLE_TEST_RUN_DIR = directory;
  env.TEMP = directory;
  env.TMP = directory;
  const failRun =
    options.fail ??
    (() => {
      // Vitest reports a teardown's error but would still exit 0.
      process.exitCode = 1;
    });
  return async () => {
    const guard = await import('./process-guard.js');
    let leaked: WindowsProcess[] = [];
    let sweepError: unknown;
    try {
      leaked = await (options.stopNaming ?? guard.stopNaming)(directory);
    } catch (err) {
      // Nothing was swept, so nothing is known to be clean: fail the run.
      sweepError = err;
      guard.report(
        `could not look for processes this test run left in ${directory}: ${(err as Error).message}`,
      );
    }
    try {
      // A process stopped just now may hold a file a moment longer.
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      guard.report(`could not remove ${directory}: ${(err as Error).message}`);
    }
    if (sweepError !== undefined) {
      failRun();
      throw sweepError;
    }
    if (leaked.length > 0) {
      failRun();
      throw new Error(
        `${leaked.length} process(es) started by this test run outlived it (stopped now):\n` +
          leaked.map((entry) => `  ${guard.describeProcess(entry)}`).join('\n'),
      );
    }
  };
}

export default function setup(): (() => Promise<void>) | undefined {
  return startRunGuard();
}
