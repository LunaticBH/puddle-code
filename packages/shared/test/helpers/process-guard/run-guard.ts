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
 * With `profile`, the run also gets a profile of its own inside that
 * directory: USERPROFILE, HOME, APPDATA, LOCALAPPDATA and PUDDLE_HOME point
 * there and the coding-agent variables (CLAUDECODE, CLAUDE_CODE_*) are
 * removed, so a test that falls back to `os.homedir()` or `~/.puddle` never
 * reaches the real profile. The CLI and connector projects ask for it.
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
  /** Also point the profile variables into the run's directory (see above). */
  profile?: boolean;
}

/** Points the profile variables of `env` into `<directory>\profile`, once per run. */
export function redirectProfile(directory: string, env: NodeJS.ProcessEnv): void {
  if (env.PUDDLE_TEST_PROFILE_DIR) return;
  const profile = join(directory, 'profile');
  const roaming = join(profile, 'AppData', 'Roaming');
  const local = join(profile, 'AppData', 'Local');
  for (const path of [roaming, local]) mkdirSync(path, { recursive: true });
  env.PUDDLE_TEST_PROFILE_DIR = profile;
  env.USERPROFILE = profile;
  env.HOME = profile;
  env.APPDATA = roaming;
  env.LOCALAPPDATA = local;
  env.PUDDLE_HOME = join(profile, '.puddle');
  for (const name of Object.keys(env)) {
    if (name === 'CLAUDECODE' || name.startsWith('CLAUDE_CODE_')) delete env[name];
  }
}

/** The run guard's set-up: its teardown, or undefined when it does nothing. */
export function startRunGuard(options: RunGuardOptions = {}): (() => Promise<void>) | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== 'win32') return undefined;
  if (env.PUDDLE_TEST_RUN_DIR) {
    // Another project's configuration owns the directory; a profile is still added.
    if (options.profile) redirectProfile(env.PUDDLE_TEST_RUN_DIR, env);
    return undefined;
  }
  const directory = realpathSync.native(mkdtempSync(join(options.tmp ?? tmpdir(), 'puddle-run-')));
  env.PUDDLE_TEST_RUN_DIR = directory;
  env.TEMP = directory;
  env.TMP = directory;
  if (options.profile) redirectProfile(directory, env);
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
