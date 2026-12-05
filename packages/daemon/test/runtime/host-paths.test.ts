import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isQualifiedHostPath,
  runtimeLaunchSchema,
  runtimeStateSchema,
  type RuntimeLaunch,
} from '@puddle/shared';
import { atomicPrivateJson, ipcPath } from '@puddle/shared/node';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { RuntimeHost } from '../../src/runtime/host.js';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import { reserveRuntimeLaunchMemory } from '../../src/runtime/resources/host/bootstrap.js';
import { validMemorySealInode } from '../../src/runtime/resources/host/storage.js';
import {
  acquireRuntimeController,
  readRuntimeJson,
  runtimeDirectory,
} from '../../src/runtime/ownership/storage.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// Its own file because it starts a RuntimeHost in the test process: a process
// may own only one runtime memory lifetime, kept until it exits
// (resources/host/owner.ts). Runs on every OS with this host's real temporary
// paths, which on Windows are drive paths (runtime protocol 1.3).
describe('runtime host paths on this host', () => {
  it('parses a launch at real temporary paths and starts an owner up to its first PTY', async () => {
    const home = mkdtempSync(join(tmpdir(), 'puddle-host-paths-'));
    cleanups.push(() => {
      try {
        rmSync(home, { recursive: true, force: true });
      } catch (error) {
        // The runtime memory claim stays open until this worker exits, and
        // Windows cannot delete an open file. The test run's guard removes the
        // run's temporary directory, and this home in it, after the workers end.
        if (process.platform !== 'win32') throw error;
      }
    });
    // Spaces, non-ASCII and a trailing separator, as a real worktree may have.
    const worktree = join(home, 'work tree ünï');
    mkdirSync(worktree);
    const controller = acquireRuntimeController(home);
    cleanups.push(() => controller.release());
    const id = randomUUID();
    if (process.platform !== 'win32') {
      // POSIX endpoints live in their own directory under /tmp.
      const socketDirectory = dirname(ipcPath(home, `runtime:${id}`));
      cleanups.push(() => rmSync(socketDirectory, { recursive: true, force: true }));
    }
    const launch: RuntimeLaunch = {
      format: 1,
      identity: {
        runtime_id: id,
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        profile_id: '1111111111',
        project_id: '2222222222',
        session_id: randomUUID(),
        canonical_worktree_path: worktree,
      },
      secret: randomBytes(32).toString('hex'),
      main: {
        file: process.execPath,
        args: [],
        cwd: `${worktree}${sep}`,
        env: {},
        cols: 80,
        rows: 24,
      },
    };
    for (const path of [home, worktree, `${worktree}${sep}`, process.execPath])
      expect(isQualifiedHostPath(path, process.platform), path).toBe(true);
    expect(runtimeLaunchSchema.parse(launch)).toEqual(launch);
    const directory = runtimeDirectory(home, id);
    atomicPrivateJson(join(directory, 'launch.json'), launch);
    reserveRuntimeLaunchMemory(home, launch.identity, Buffer.byteLength(JSON.stringify(launch)));

    // The PTY is S2-4's seam: stand in for the agent spawn, so everything
    // before it (launch parse, memory, lifetime, the private pipe, consumed
    // intent and the journal) runs for real on this host.
    const prototype = RuntimeHost.prototype as unknown as {
      spawn(...args: unknown[]): Promise<void>;
    };
    const spawn = vi.spyOn(prototype, 'spawn').mockResolvedValue(undefined);
    cleanups.push(() => spawn.mockRestore());
    const stops: Promise<void>[] = [];
    const host = await RuntimeHost.start(home, id, 'runtime-test', new AdapterRegistry([]), {
      onShutdown: (owner) => stops.push(owner.stop()),
    });
    cleanups.push(() => host.stop());
    expect(spawn).toHaveBeenCalledWith('agent', launch.main);
    expect(existsSync(join(directory, 'consumed.json'))).toBe(true);

    // The real pipe, its proof on Windows, then `hello` with the launch secret.
    const client = await RuntimeClient.open(home, launch, controller.record);
    cleanups.push(() => client.close());
    expect(client.state?.identity.canonical_worktree_path).toBe(worktree);
    expect(client.state?.state).toBe('running');
    client.close();

    await RuntimeClient.requestShutdown(home, launch);
    expect(stops).toHaveLength(1);
    await stops[0];
    expect(runtimeStateSchema.parse(readRuntimeJson(join(directory, 'state.json'))).state).toBe(
      'exited',
    );
  });
});

describe('host memory seal inode', () => {
  it('accepts NTFS-sized file ids only on Windows and keeps the safe-integer rule elsewhere', () => {
    const ntfs = 2 ** 63 + 2 ** 20;
    for (const platform of ['linux', 'darwin'] as const) {
      expect(validMemorySealInode(42, platform)).toBe(true);
      expect(validMemorySealInode(Number.MAX_SAFE_INTEGER, platform)).toBe(true);
      expect(validMemorySealInode(ntfs, platform)).toBe(false);
      expect(validMemorySealInode(1.5, platform)).toBe(false);
    }
    expect(validMemorySealInode(42, 'win32')).toBe(true);
    expect(validMemorySealInode(ntfs, 'win32')).toBe(true);
    expect(validMemorySealInode(1.5, 'win32')).toBe(false);
    expect(validMemorySealInode(Number.POSITIVE_INFINITY, 'win32')).toBe(false);
  });
});
