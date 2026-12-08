import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import { randomUUID } from 'node:crypto';
import type { CompilationCommandRunner } from '../../../src/compilation/process.js';
import { acquireInstallationLock } from '../../../src/host/installation/lock.js';
import { startSelectedDaemon } from '../../../src/host/startup/daemon.js';
import { acquireHostClaim } from '../../../src/security/claims.js';
import { acceptedCheckpointUpdate } from '../../helpers/update-checkpoint.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/**
 * P4: --start-daemon on a home whose installer chose nohup. No service manager exists, so
 * every supervisor command is refused by the injected runner, and the detached start is an
 * injected spawner that starts nothing. No process is started or signalled.
 */
function fixture(marker = 'nohup') {
  const home = mkdtempSync(join(tmpdir(), 'puddle-detached-start-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'bin/versions/0.4.0~ABC123');
  mkdirSync(join(root, 'bin'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'daemon'), { mode: 0o700 });
  for (const file of ['bin/node', 'daemon/host-update.mjs', 'daemon/install.sh', 'puddled'])
    writeFileSync(join(root, file), 'fixture', { mode: 0o700 });
  symlinkSync(root, join(home, 'bin/current'));
  writeFileSync(join(home, 'supervisor'), marker, { mode: 0o600 });
  atomicPrivateJson(join(home, 'runtime-controller.json'), {
    format: 1,
    id: randomUUID(),
    epoch: 5,
    active: true,
  });
  const commands: string[][] = [];
  const run: CompilationCommandRunner = async (command) => {
    commands.push([command.file, ...command.args]);
    return { exitCode: 1, stdout: '', stderr: 'no service manager' };
  };
  const spawned: Array<{ executable: string; log: string; home: string }> = [];
  const spawn = vi.fn((executable: string, log: string, target: string) => {
    // The one start happens under update and installer exclusion, with the controller free.
    expect(() => acquireHostClaim(home, 'host-update-execution')).toThrow();
    expect(() => acquireInstallationLock(home)).toThrow('Another installer');
    acquireHostClaim(home, 'daemon-controller').release();
    spawned.push({ executable, log, home: target });
    return 4242;
  });
  const start = () =>
    startSelectedDaemon(home, root, {
      run,
      platform: 'linux',
      uid: process.getuid!(),
      bootIdentity: async () => randomUUID(),
      spawnDetached: spawn,
    });
  return { home, root, commands, spawned, spawn, start };
}

it('starts a nohup daemon detached once, records its pid and reports no restore', async () => {
  const f = fixture();
  expect(await f.start()).toEqual({ connector_restore: 'none' });
  expect(f.spawn).toHaveBeenCalledOnce();
  expect(f.spawned).toEqual([
    {
      executable: join(f.home, 'bin/current/puddled'),
      log: join(f.home, 'logs/puddled.out.log'),
      home: f.home,
    },
  ]);
  expect(readFileSync(join(f.home, 'puddled.pid'), 'utf8')).toBe('4242\n');
  // No service manager was asked anything, and every claim was released afterwards.
  expect(f.commands).toEqual([]);
  acquireHostClaim(f.home, 'daemon-controller').release();
  acquireInstallationLock(f.home).release();
});

it('never starts a second daemon beside one that holds the controller claim', async () => {
  const f = fixture();
  const live = acquireHostClaim(f.home, 'daemon-controller');
  try {
    await expect(f.start()).rejects.toThrow();
  } finally {
    live.release();
  }
  expect(f.spawn).not.toHaveBeenCalled();
  expect(() => readFileSync(join(f.home, 'puddled.pid'))).toThrow();
});

it.each(['removal', 'update', 'missing-executable'] as const)(
  'refuses %s before the detached start',
  async (failure) => {
    const f = fixture();
    if (failure === 'removal') {
      mkdirSync(join(f.home, 'installation/removal'), { recursive: true, mode: 0o700 });
      writeFileSync(join(f.home, 'installation/removal/services.json'), '{', { mode: 0o600 });
    } else if (failure === 'update') acceptedCheckpointUpdate(f.home);
    else rmSync(join(f.root, 'puddled'));
    await expect(f.start()).rejects.toThrow();
    expect(f.spawn).not.toHaveBeenCalled();
  },
);

it('keeps a none marker unstartable: nothing records how to start that daemon', async () => {
  const f = fixture('none');
  await expect(f.start()).rejects.toThrow();
  expect(f.spawn).not.toHaveBeenCalled();
});
