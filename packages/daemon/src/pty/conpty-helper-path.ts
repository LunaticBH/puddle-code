import { fileURLToPath } from 'node:url';

/**
 * Where the prebuilt ConPTY helper (`puddle-conpty.exe`, built from
 * conpty-helper.cs by scripts/build-conpty-helper.mjs) is: `bin\` one level
 * above this module, which is `dist\bin\` from `dist\pty\*.js` and
 * `<release>\bin\` from the release bundle's `daemon\*.mjs`. Never found
 * through PATH, an environment variable or the Node executable's directory,
 * so that a planted executable is never picked up (stage 2 plan, S2-3).
 */
const BESIDE_MODULES = new URL('../bin/puddle-conpty.exe', import.meta.url);

/** The helper's file name. */
export const CONPTY_HELPER_IMAGE = 'puddle-conpty.exe';

let override: string | null = null;

/** The helper this process starts (Windows only). */
export function conptyHelperPath(): string {
  return override ?? fileURLToPath(BESIDE_MODULES);
}

/**
 * Tests only: the helper the test run compiled, whose modules run from
 * source and so have no `bin\` beside them (test/helpers/process-guard.setup.ts).
 * Null restores the default.
 */
export function setConptyHelperPathForTests(path: string | null): void {
  override = path;
}
