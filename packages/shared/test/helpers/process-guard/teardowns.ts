/**
 * The test suites' teardown registry (see guard.ts), shared by the daemon,
 * CLI and connector projects. Helpers that start PTYs, daemons, fake agents
 * or other children may register their teardown with `onTeardown`; each
 * project's setup file runs every registered teardown after each test file,
 * on every platform.
 *
 * This module imports nothing on purpose: the setup file loads it before each
 * test file, and a module loaded then is evaluated before the test file's
 * vi.mock calls apply, so it would keep the real dependency.
 */

type Teardown = () => void | Promise<void>;

/**
 * Straight to the worker's stderr: Vitest may drop console output a file's
 * last hook writes as its worker winds down.
 */
export function report(message: string): void {
  process.stderr.write(`[process guard] ${message}\n`);
}

const TEARDOWNS = Symbol.for('puddle.test.teardowns');

/** Shared through globalThis: one registry per worker, however modules are loaded. */
function teardowns(): { pending: Set<Teardown>; used: boolean } {
  const scope = globalThis as { [TEARDOWNS]?: { pending: Set<Teardown>; used: boolean } };
  return (scope[TEARDOWNS] ??= { pending: new Set(), used: false });
}

/** Runs `teardown` after this test file, unless the returned function cancels it first. */
export function onTeardown(teardown: Teardown): () => void {
  const registry = teardowns();
  registry.used = true;
  registry.pending.add(teardown);
  return () => {
    registry.pending.delete(teardown);
  };
}

/** Whether this test file registered a teardown, run or cancelled since. */
export function teardownsRegistered(): boolean {
  return teardowns().used;
}

/** Every registered teardown, the latest first; a failure is reported, not thrown. */
export async function runTeardowns(): Promise<void> {
  const registry = teardowns();
  const pending = [...registry.pending].reverse();
  registry.pending.clear();
  registry.used = false;
  for (const teardown of pending) {
    try {
      await teardown();
    } catch (err) {
      report(`test teardown failed: ${(err as Error).message}`);
    }
  }
}
