import { expect, it, vi } from 'vitest';

/**
 * What a POSIX service manager and the POSIX install lock receive from the
 * daemon, pinned byte for byte (docs/engineering/host/windows-native.md, decision 1): Windows support
 * must never change a systemd unit, a launchd plist, a systemctl or launchctl
 * command, or the flock and perl argv of the installation lock. Nothing is
 * registered or locked: the commands are recorded through the injected runner
 * and a recorded `execFileSync`, and the lock file is a recorded descriptor.
 * Linux is the reference. The selected daemon's own start is pinned in
 * startup/posix-invariance.test.ts.
 */

const lock = vi.hoisted(() => ({
  platform: 'linux' as NodeJS.Platform,
  calls: [] as unknown[],
  opened: [] as Array<{ path: string; flags: number; mode: number }>,
}));
const DESCRIPTOR = 1234;

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: (file: string, args: string[], options: Record<string, unknown>) => {
    lock.calls.push({ file, args: [...args], options });
    return Buffer.alloc(0);
  },
}));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  platform: () => lock.platform,
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    openSync: (path: string, flags: number, mode: number) => {
      if (!String(path).endsWith('.install-lock')) return actual.openSync(path, flags, mode);
      lock.opened.push({ path: String(path), flags, mode });
      return DESCRIPTOR;
    },
    fstatSync: (descriptor: number, ...rest: unknown[]) =>
      descriptor === DESCRIPTOR
        ? { isFile: () => true, uid: process.getuid?.(), mode: 0o100600, nlink: 1, size: 0 }
        : (actual.fstatSync as (...args: unknown[]) => unknown)(descriptor, ...rest),
    closeSync: (descriptor: number) => {
      if (descriptor !== DESCRIPTOR) actual.closeSync(descriptor);
    },
  };
});
vi.mock('@puddle/shared/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@puddle/shared/node')>()),
  initialisePrivateHome: () => {},
  privateDirectory: () => {},
}));

import { constants } from 'node:fs';
import { acquireInstallationLock } from '../../src/host/installation/lock.js';
import {
  dispatchService,
  independentServiceDefinition,
  supervisorCommand,
} from '../../src/host/services.js';
import type { CompilationCommand } from '../../src/compilation/process.js';

const HOME = '/home/alice/.puddle';
const RELEASE = `${HOME}/bin/versions/1.2.3~ABC123`;
const ARGS = [`${RELEASE}/bin/node`, `${RELEASE}/runtime/puddler.mjs`, '--home', HOME, '--owner'];

/** The runner the daemon's supervisor commands go through, recorded and answering success. */
function recorder() {
  const commands: CompilationCommand[] = [];
  const run = async (command: CompilationCommand) => {
    commands.push(command);
    return { exitCode: 0, signal: null, stdout: '', stderr: '', truncated: false } as never;
  };
  return { commands, run };
}

it('defines independent services exactly as before', async () => {
  const definitions = Object.fromEntries(
    (['systemd', 'launchd'] as const).flatMap((kind) => [
      [
        kind,
        independentServiceDefinition({
          home: HOME,
          kind,
          name: kind === 'systemd' ? 'puddle-runtime-abc.service' : 'dev.puddle.runtime.abc',
          description: 'Puddle runtime abc',
          args: ARGS,
        }),
      ],
      [
        `${kind}, bounded, with characters to escape`,
        independentServiceDefinition({
          home: '/home/al ice/100%$.puddle',
          kind,
          name: kind === 'systemd' ? 'puddle-update-1.service' : 'dev.puddle.update.1',
          description: 'Puddle update <1> & "more"',
          args: ['/home/al ice/node', 'a"b', 'c\\d', '$HOME', '100%', '<x>&'],
          timeoutSeconds: 600,
        }),
      ],
    ]),
  );
  const dispatched: Record<string, unknown> = {};
  for (const service of [
    { kind: 'systemd' as const, name: 'puddle-runtime-abc.service', domain: null },
    { kind: 'launchd' as const, name: 'dev.puddle.runtime.abc', domain: 'gui/501' },
  ]) {
    const { commands, run } = recorder();
    await dispatchService(HOME, service, `${HOME}/services/${service.name}`, run);
    dispatched[service.kind] = commands;
  }
  const { commands, run } = recorder();
  await supervisorCommand(HOME, run)('systemctl', ['--user', 'is-active', 'puddled.service']);
  await expect(
    `${JSON.stringify({ definitions, dispatched, 'supervisor command': commands[0] }, null, 2)}\n`,
  ).toMatchFileSnapshot('./__snapshots__/posix-services.json');
});

it('takes the installation lock with the same flock and perl argv', async () => {
  const taken: Record<string, unknown> = {};
  for (const platform of ['linux', 'darwin'] as const) {
    lock.platform = platform;
    lock.calls.length = 0;
    lock.opened.length = 0;
    const held = acquireInstallationLock(HOME);
    held.release();
    const flags = lock.opened[0]!.flags;
    taken[platform] = {
      // The lock file itself, by the open flags it was asked for.
      opened: {
        file: lock.opened[0]!.path.replaceAll('\\', '/').replace(/^.*\/\.puddle\//, '<home>/'),
        flags: {
          O_RDWR: (flags & constants.O_RDWR) !== 0,
          O_CREAT: (flags & constants.O_CREAT) !== 0,
          O_NOFOLLOW: (flags & (constants.O_NOFOLLOW ?? 0)) === (constants.O_NOFOLLOW ?? 0),
          O_NONBLOCK: (flags & (constants.O_NONBLOCK ?? 0)) === (constants.O_NONBLOCK ?? 0),
        },
        mode: lock.opened[0]!.mode.toString(8),
      },
      commands: [...lock.calls],
    };
  }
  lock.platform = 'linux';
  await expect(`${JSON.stringify(taken, null, 2)}\n`).toMatchFileSnapshot(
    './__snapshots__/posix-installation-lock.json',
  );
});
