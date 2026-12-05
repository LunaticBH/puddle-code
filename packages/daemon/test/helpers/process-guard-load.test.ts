import { describe, expect, it, vi } from 'vitest';

/**
 * The process guard's setup file (process-guard.setup.ts) runs before every
 * daemon test file. A module it loads up front is evaluated before the test
 * file's vi.mock calls apply, so it would keep the real dependency. The
 * setup file must therefore load nothing from @puddle/shared while a test
 * file runs: here a node:fs fault injected by this file must reach the shared
 * platform modules, on every platform.
 */

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  renameSync: vi.fn(() => {
    throw new Error('injected rename fault');
  }),
}));

describe('the process guard setup file', () => {
  it("leaves the shared platform modules to the test file's mocks", async () => {
    const { renameWithRetrySync } = await import('@puddle/shared/node/platform');
    expect(() => renameWithRetrySync('from', 'to', 'linux')).toThrow('injected rename fault');
  });
});
