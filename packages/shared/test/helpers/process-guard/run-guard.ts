import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WindowsProcess } from '../../../src/node/platform.js';

/**
 * The run guard's set-up (see guard.ts), for a Vitest global setup. Windows
 * only: the run gets a temporary directory of its own, which every test
 * process inherits as TEMP and TMP, so a process whose command line names it
 * was started by this run (a fake agent, a shell started with a temporary
 * home's hook, a daemon, a fake ssh). Any still running once the run ends is
 * stopped, with its descendants, and fails the run, as does a process table
 * that cannot be read. The directory, with every temporary file the run left
 * in it, is removed then either way. A configuration loaded within a run
 * that already has a directory leaves it to that run. Off Windows it does
 * nothing.
 *
 * The CLI and connector projects also give their workers a profile inside
 * that directory (see `prepareProfile` and profile.ts). It is handed to their
 * own workers, never set on this process's environment: in a workspace run
 * every project's global setup shares this process, and the daemon project's
 * workers must not inherit another project's profile.
 */
export interface RunGuardOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Where the run's directory is made; the system temporary directory by default. */
  tmp?: string;
  /** Stops what names the directory; guard.ts's stopNaming by default. */
  stopNaming?: (directory: string) => Promise<WindowsProcess[]>;
  /** Told the run failed; sets `process.exitCode` by default. */
  fail?: () => void;
}

/**
 * Makes `<directory>\profile` and returns the variables that point a worker's
 * profile there: USERPROFILE, HOME, APPDATA, LOCALAPPDATA and PUDDLE_HOME.
 * Nothing is set here; profile.ts applies them inside a project's workers.
 */
export function prepareProfile(directory: string): Record<string, string> {
  const profile = join(directory, 'profile');
  const roaming = join(profile, 'AppData', 'Roaming');
  const local = join(profile, 'AppData', 'Local');
  for (const path of [roaming, local]) mkdirSync(path, { recursive: true });
  return {
    PUDDLE_TEST_PROFILE_DIR: profile,
    USERPROFILE: profile,
    HOME: profile,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    PUDDLE_HOME: join(profile, '.puddle'),
  };
}

/** The run guard's set-up: its teardown, or undefined when it does nothing. */
export function startRunGuard(options: RunGuardOptions = {}): (() => Promise<void>) | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== 'win32') return undefined;
  // Another project's configuration owns the directory.
  if (env.PUDDLE_TEST_RUN_DIR) return undefined;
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
    const guard = await import('./guard.js');
    const { report } = await import('./teardowns.js');
    let leaked: WindowsProcess[] = [];
    let sweepError: unknown;
    try {
      leaked = await (options.stopNaming ?? guard.stopNaming)(directory);
    } catch (err) {
      // Nothing was swept, so nothing is known to be clean: fail the run.
      sweepError = err;
      report(
        `could not look for processes this test run left in ${directory}: ${(err as Error).message}`,
      );
    }
    try {
      // A process stopped just now may hold a file a moment longer.
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      report(`could not remove ${directory}: ${(err as Error).message}`);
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
