import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runtimeStateSchema } from '@puddle/shared';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import { RuntimeHost } from '../../src/runtime/host.js';
import { readRuntimeJson, runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { prepare, admitFixtureOwner } from '../helpers/runtime-fixture.js';

// Its own file because it starts a RuntimeHost in the test process: a process
// may own only one runtime memory lifetime, kept until it exits
// (resources/host/owner.ts), and host.test.ts already starts one in-process.
describe('runtime host start-up', () => {
  it('acts on a shutdown that arrives during start-up only once start-up has finished', async () => {
    const { home, launch } = prepare();
    const id = launch.identity.runtime_id;
    admitFixtureOwner(home, id);
    // Hold start-up after the pipe listens, just before the agent spawns.
    const prototype = RuntimeHost.prototype as unknown as {
      spawn(...args: unknown[]): Promise<void>;
    };
    const original = prototype.spawn;
    let reached!: () => void;
    const spawning = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const spawn = vi.spyOn(prototype, 'spawn').mockImplementation(async function (
      this: unknown,
      ...args: unknown[]
    ) {
      reached();
      await gate;
      return original.apply(this, args);
    });
    const stops: Promise<void>[] = [];
    const onShutdown = vi.fn((host: RuntimeHost) => {
      stops.push(host.stop());
    });
    const starting = RuntimeHost.start(home, id, 'runtime-test', undefined, { onShutdown });
    try {
      // A start-up that fails before the agent spawns fails the test here.
      await Promise.race([
        spawning,
        starting.then(() => {
          throw new Error('Start-up finished without spawning the agent');
        }),
      ]);
      await RuntimeClient.requestShutdown(home, launch);
      expect(onShutdown).not.toHaveBeenCalled();
      release();
      const host = await starting;
      expect(onShutdown).toHaveBeenCalledTimes(1);
      expect(onShutdown).toHaveBeenCalledWith(host);
      await stops[0];
      expect(
        runtimeStateSchema.parse(readRuntimeJson(join(runtimeDirectory(home, id), 'state.json')))
          .state,
      ).toBe('exited');
    } finally {
      spawn.mockRestore();
      release();
      await starting.then(
        (host) => host.stop(),
        () => {},
      );
    }
  });
});
