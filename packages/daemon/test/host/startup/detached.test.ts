import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import { randomUUID } from 'node:crypto';
import type { CompilationCommandRunner } from '../../../src/compilation/process.js';
import { acquireInstallationLock } from '../../../src/host/installation/lock.js';
import { startSelectedDaemon } from '../../../src/host/startup/daemon.js';
import type { DetachedStartOptions } from '../../../src/host/startup/detached.js';
import { acquireHostClaim } from '../../../src/security/claims.js';
import { acceptedCheckpointUpdate } from '../../helpers/update-checkpoint.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const pidFile = (home: string) => join(home, 'puddled.pid');
const writeRuntime = (home: string, pid: number) =>
  writeFileSync(join(home, 'runtime.json'), JSON.stringify({ port: 7434, pid }), { mode: 0o600 });

/**
 * P4: --start-daemon on a home whose installer chose nohup. No service manager exists, so
 * every supervisor command is refused by the injected runner, and the detached start is an
 * injected spawner that starts nothing: it plays the new daemon by taking the controller
 * claim in this process and recording its port. The clock is injected. No process is
 * started or signalled.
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
  let clock = 0;
  /** How the fake daemon behaves after it is spawned, once per sleep of the wait. */
  const daemon = {
    pid: 4242,
    /** Sleeps before it holds the claim and records its port. Null: it never does. */
    takesControlAfter: 0 as number | null,
    exits: false,
    sleeps: 0,
    claim: null as { release(): void } | null,
  };
  const takeControl = () => {
    daemon.claim = acquireHostClaim(home, 'daemon-controller');
    cleanup.push(() => daemon.claim?.release());
    writeRuntime(home, daemon.pid);
  };
  const exclusionHeld = () => {
    expect(() => acquireHostClaim(home, 'host-update-execution')).toThrow();
    expect(() => acquireInstallationLock(home)).toThrow('Another installer');
  };
  const spawned: Array<{ executable: string; log: string; home: string }> = [];
  const spawn = vi.fn((executable: string, log: string, target: string) => {
    // The one start happens under update and installer exclusion, with the controller free.
    exclusionHeld();
    acquireHostClaim(home, 'daemon-controller').release();
    spawned.push({ executable, log, home: target });
    if (daemon.takesControlAfter === 0) takeControl();
    return { pid: daemon.pid, exited: () => daemon.exits };
  });
  const detached: DetachedStartOptions = {
    spawn,
    now: () => clock,
    sleep: async (ms) => {
      // The wait keeps every other exclusion, and no pid is recorded yet.
      exclusionHeld();
      expect(() => readFileSync(pidFile(home))).toThrow();
      clock += ms;
      daemon.sleeps++;
      if (daemon.takesControlAfter === daemon.sleeps) takeControl();
    },
    processExists: () => true,
  };
  const start = () =>
    startSelectedDaemon(home, root, {
      run,
      platform: 'linux',
      uid: process.getuid!(),
      bootIdentity: async () => randomUUID(),
      detached,
    });
  return { home, root, commands, spawned, spawn, start, daemon, detached };
}

const released = (home: string) => {
  acquireHostClaim(home, 'host-update-execution').release();
  acquireInstallationLock(home).release();
};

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
  expect(readFileSync(pidFile(f.home), 'utf8')).toBe('4242\n');
  // No service manager was asked anything, and every exclusion was released afterwards.
  expect(f.commands).toEqual([]);
  released(f.home);
});

it('keeps its exclusion until the started daemon holds control, then records its pid', async () => {
  const f = fixture();
  f.daemon.takesControlAfter = 3;
  await f.start();
  // Each sleep checked that the update and installer exclusion was still held.
  expect(f.daemon.sleeps).toBe(3);
  expect(readFileSync(pidFile(f.home), 'utf8')).toBe('4242\n');
  released(f.home);
});

it('records no pid for a daemon that exits before it takes control', async () => {
  const f = fixture();
  f.daemon.takesControlAfter = null;
  f.daemon.exits = true;
  await expect(f.start()).rejects.toThrow('exited before it took control');
  expect(() => readFileSync(pidFile(f.home))).toThrow();
  released(f.home);
});

it('records no pid for a daemon that does not take control in time', async () => {
  const f = fixture();
  f.daemon.takesControlAfter = null;
  await expect(f.start()).rejects.toThrow('did not take control in time');
  expect(f.daemon.sleeps).toBe(600);
  expect(() => readFileSync(pidFile(f.home))).toThrow();
  released(f.home);
});

it('records no pid when the port is recorded but the claim is free', async () => {
  const f = fixture();
  f.daemon.takesControlAfter = null;
  writeRuntime(f.home, 4242);
  await expect(f.start()).rejects.toThrow('does not hold control');
  expect(() => readFileSync(pidFile(f.home))).toThrow();
});

it('refuses before any start while the recorded daemon still exists', async () => {
  const f = fixture();
  writeFileSync(pidFile(f.home), '4100\n', { mode: 0o600 });
  writeRuntime(f.home, 4100);
  await expect(f.start()).rejects.toThrow('may still be running');
  expect(f.spawn).not.toHaveBeenCalled();
  expect(readFileSync(pidFile(f.home), 'utf8')).toBe('4100\n');
});

it('starts again when the recorded daemon no longer exists', async () => {
  const f = fixture();
  writeFileSync(pidFile(f.home), '4100\n', { mode: 0o600 });
  writeRuntime(f.home, 4100);
  f.detached.processExists = (pid) => pid !== 4100;
  await f.start();
  expect(readFileSync(pidFile(f.home), 'utf8')).toBe('4242\n');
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
  expect(() => readFileSync(pidFile(f.home))).toThrow();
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
