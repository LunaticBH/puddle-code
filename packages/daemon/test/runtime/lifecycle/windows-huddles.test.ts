import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { HuddleOwnerLaunch } from '@puddle/shared';
import { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import { HuddleOwnerClient } from '../../../src/runtime/huddle/transport/client.js';

/**
 * Huddle owners answer no pipe challenge, so on Windows their pipe could
 * never be proven before the launch secret is sent. Until a stage of the
 * Windows port runs them, every huddle path is refused before anything is
 * selected, dispatched or connected to.
 */
describe('huddles on Windows', () => {
  const refusal = { status: 409, code: 'huddle_runtime_unavailable' };

  function launcher() {
    // Any dependency use before the refusal would throw on these empty stand-ins.
    const deps = new Proxy(
      {},
      {
        get: (_target, key) => {
          throw new Error(`launcher used ${String(key)} before refusing`);
        },
      },
    ) as ConstructorParameters<typeof RuntimeLauncher>[0];
    return new RuntimeLauncher(deps, {
      platform: 'win32',
      run: vi.fn(() => Promise.reject(new Error('dispatched'))),
      nodePath: process.execPath,
      entryPath: process.execPath,
      releasePath: process.execPath,
      build: 'test',
    });
  }

  it('refuses to check, launch or recover a huddle before any selection', async () => {
    const runtime = launcher();
    await expect(runtime.checkHuddleAvailable()).rejects.toMatchObject(refusal);
    expect(() => runtime.selectedHuddleRelease()).toThrow(
      expect.objectContaining(refusal) as Error,
    );
    await expect(
      runtime.launchHuddle(randomUUID(), {} as Parameters<RuntimeLauncher['launchHuddle']>[1]),
    ).rejects.toMatchObject(refusal);
    await expect(
      runtime.recoverHuddle(
        randomUUID(),
        { runtimeId: randomUUID(), incarnation: randomUUID() },
        () => true,
      ),
    ).rejects.toMatchObject(refusal);
  });

  it('never opens a huddle owner’s pipe', async () => {
    const launch = new Proxy(
      {},
      {
        get: (_target, key) => {
          throw new Error(`client read the launch's ${String(key)} before refusing`);
        },
      },
    ) as HuddleOwnerLaunch;
    await expect(
      HuddleOwnerClient.open(
        '/nonexistent-home',
        launch,
        { id: randomUUID(), epoch: 1 } as never,
        'win32',
      ),
    ).rejects.toMatchObject(refusal);
  });
});
