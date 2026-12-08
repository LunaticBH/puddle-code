import { fileURLToPath } from 'node:url';

/**
 * Vitest global setup: the prebuilt ConPTY helper for this test run (stage 2
 * plan, S2-3). The daemon's modules run from source in tests, so no `bin\`
 * sits beside them (src/pty/conpty-helper-path.ts). On Windows this compiles
 * the helper once per source into CONPTY_HELPER_CACHE, keyed by the source's
 * SHA-256 (scripts/build-conpty-helper.mjs), and hands its path to every test
 * worker as PUDDLE_TEST_CONPTY_HELPER, which process-guard.setup.ts passes to
 * `setConptyHelperPathForTests`. A configuration loaded within a run that
 * already has one leaves it be. Off Windows it does nothing.
 */

/** Where the test runs keep compiled helpers, one directory per source hash. */
export const CONPTY_HELPER_CACHE = fileURLToPath(
  new URL('../../node_modules/.cache/puddle-conpty', import.meta.url),
);

export interface ConptyHelperSetupOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Compiles (or finds) the helper; the build script's cachedConptyHelper by default. */
  compile?: (cacheRoot: string) => string | Promise<string>;
  /** Told when the helper could not be compiled; a warning on stderr by default. */
  warn?: (message: string) => void;
}

/** The setup's body: the helper's path, or undefined when it sets none. */
export async function prepareConptyHelper(
  options: ConptyHelperSetupOptions = {},
): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== 'win32' || env.PUDDLE_TEST_CONPTY_HELPER) return undefined;
  const compile =
    options.compile ??
    (async (cacheRoot: string) => {
      const { cachedConptyHelper } = await import('../../scripts/build-conpty-helper.mjs');
      return cachedConptyHelper(cacheRoot);
    });
  try {
    const path = await compile(CONPTY_HELPER_CACHE);
    env.PUDDLE_TEST_CONPTY_HELPER = path;
    return path;
  } catch (err) {
    // Only the tests that start the real helper fail then, each saying why.
    (options.warn ?? ((message) => process.stderr.write(`${message}\n`)))(
      `[conpty helper] could not compile the ConPTY helper: ${(err as Error).message}`,
    );
    return undefined;
  }
}

export default async function setup(): Promise<void> {
  await prepareConptyHelper();
}
