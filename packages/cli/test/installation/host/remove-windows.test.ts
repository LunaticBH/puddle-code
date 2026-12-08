import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostReleaseCapabilities, type HostRemovalFinish } from '@puddle/shared';
import { findExecutable } from '@puddle/shared/node/platform';
import type { Transport } from '../../../src/lib/transport/transport.js';

/**
 * Coordinated removal of a Windows home from the CLI (stage 4 plan, S4-11),
 * on every OS: the home's operations are a stand-in recording each helper
 * argv, so no helper, task or process is reached. Only the worktree sweep
 * runs real git, on Windows, in a temporary directory.
 */

const ops = vi.hoisted(() => ({
  calls: [] as string[][],
  receipt: null as HostRemovalFinish | null,
}));
vi.mock('../../../src/lib/host/windows/ops.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/host/windows/ops.js')>();
  const review = {
    id: '00000000-0000-4000-8000-000000000001',
    fingerprint: 'a'.repeat(64),
    owners: [],
  };
  return {
    ...actual,
    windowsOps: (transport: Transport) =>
      transport.hostPlatform !== 'win32'
        ? null
        : {
            home: 'C:\\fixture\\home',
            readSelectedFile: async () => JSON.stringify(hostReleaseCapabilities('0.4.0')),
            runSelectedHelper: async (args: readonly string[]) => {
              ops.calls.push([...args]);
              let output: unknown = '';
              if (args[0] === '--inspect-removal')
                output = ops.receipt ? { state: 'removed', id: ops.receipt.id } : { state: 'none' };
              else if (args[0] === '--prepare-removal') output = review;
              else if (args[0] === '--finish-removal') {
                ops.receipt = {
                  id: args[1]!,
                  fingerprint: args[2]!,
                  attempt_id: args[3]!,
                  disposition: args[4] as 'stop' | 'retain',
                };
              } else if (args[0] === '--inspect-removal-result') output = ops.receipt;
              return { code: 0, stdout: JSON.stringify(output), stderr: '' };
            },
          },
  };
});

import { removePersistentDaemonCmd } from '../../../src/cli/manage-host-removal.js';
import {
  finishHostRemoval,
  prepareHostRemoval,
} from '../../../src/lib/installation/host/remove.js';
import {
  removeDaemon,
  sweepWindowsWorktrees,
} from '../../../src/lib/installation/remove-daemon.js';

const dirs: string[] = [];
afterEach(() => {
  ops.calls.length = 0;
  ops.receipt = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function transport(): Transport & { commands: string[] } {
  const commands: string[] = [];
  return {
    kind: 'local',
    label: 'this machine',
    hostPlatform: 'win32',
    commands,
    async exec(command) {
      commands.push(command);
      throw new Error('no POSIX command may reach a Windows host');
    },
    async readFile() {
      return null;
    },
    async copyTo() {
      throw new Error('No copying');
    },
    dispose: vi.fn(),
  } as Transport & { commands: string[] };
}

describe('Windows host removal from the CLI', () => {
  it('runs every removal action through the selected helper with literal arguments', async () => {
    const t = transport();
    const review = await prepareHostRemoval(t);
    await finishHostRemoval(t, {
      id: review.id,
      fingerprint: review.fingerprint,
      disposition: 'retain',
    });
    expect(ops.calls.map((args) => args[0])).toEqual([
      '--inspect-removal',
      '--prepare-removal',
      '--finish-removal',
      '--inspect-removal-result',
      '--inspect-removal',
    ]);
    const finish = ops.calls[2]!;
    expect(finish).toEqual([
      '--finish-removal',
      review.id,
      review.fingerprint,
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      'retain',
    ]);
    expect(t.commands).toEqual([]);
  });

  it('refuses --purge before anything is asked or run', async () => {
    const t = transport();
    const logger = { info: vi.fn(), warn: vi.fn() };
    await expect(
      removePersistentDaemonCmd(
        { cmd: 'remove', what: 'daemon', yes: true, purge: true, stopRuntimes: true },
        t,
        logger,
      ),
    ).rejects.toMatchObject({
      code: 'unsupported_platform',
      message: expect.stringContaining('not available on Windows hosts'),
    });
    expect(ops.calls).toEqual([]);
    expect(t.commands).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('refuses the legacy deletion on a Windows host', async () => {
    const t = transport();
    await expect(removeDaemon(t, { purge: false })).rejects.toMatchObject({
      code: 'unsupported_platform',
    });
    expect(t.commands).toEqual([]);
  });

  // Windows only: the sweep finds git.exe by PATHEXT on PATH, as on a Windows host.
  it.runIf(process.platform === 'win32')(
    'sweeps worktrees with git.exe from PATH and finds only those with work',
    async () => {
      const git = findExecutable('git.exe', { platform: 'win32' });
      if (git === null) throw new Error('git is not on Path');
      const home = mkdtempSync(join(tmpdir(), 'puddle-remove-sweep-'));
      dirs.push(home);
      const run = (dir: string, ...args: string[]) =>
        promisify(execFile)(git, ['-C', dir, ...args], { windowsHide: true });
      const checkout = async (name: string) => {
        const dir = join(home, 'worktrees', 'repo', name);
        mkdirSync(dir, { recursive: true });
        await run(dir, 'init', '-q', '-b', 'main');
        return dir;
      };
      const clean = await checkout('clean');
      const dirty = await checkout('dirty');
      writeFileSync(join(dirty, 'notes.txt'), 'unsaved work\n');
      const committed = await checkout('committed');
      writeFileSync(join(committed, 'file.txt'), 'local commit\n');
      await run(committed, 'add', 'file.txt');
      await run(
        committed,
        '-c',
        'user.name=fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-q',
        '-m',
        'local',
      );
      mkdirSync(join(home, 'worktrees', 'repo', 'not-a-checkout'));
      const found = await sweepWindowsWorktrees(home);
      expect(found.sort()).toEqual([committed, dirty].sort());
      expect(found).not.toContain(clean);
    },
    60_000,
  );

  it('reads as nothing to sweep without git on PATH', async () => {
    const home = mkdtempSync(join(tmpdir(), 'puddle-remove-sweep-'));
    dirs.push(home);
    mkdirSync(join(home, 'worktrees', 'repo', 'dir', '.git'), { recursive: true });
    expect(await sweepWindowsWorktrees(home, { PATH: '', PATHEXT: '.COM;.EXE' })).toEqual([]);
  });
});
