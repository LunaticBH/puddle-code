import { expect, it, vi } from 'vitest';

/**
 * The one start of the selected daemon service, pinned byte for byte
 * (docs/engineering/host/windows-native.md, decision 1): Windows support must never change the
 * systemctl or launchctl command `startSelectedDaemon` dispatches on a POSIX
 * host. Every check before the dispatch (claims, the install lock, the
 * ledger, the supervisor inspection) is replaced by one that passes, so only
 * the dispatch is recorded, through the injected runner. Nothing is started.
 * startup/daemon.test.ts covers the checks themselves. Linux is the
 * reference.
 */

const HOME = '/home/alice/.puddle';
const RELEASE = `${HOME}/bin/versions/1.2.3~ABC123`;
const manager = vi.hoisted(() => ({
  kind: 'systemd' as 'systemd' | 'launchd',
  domain: null as string | null,
}));

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  realpathSync: (path: string) => {
    if (/[\\/]bin[\\/]current$/.test(String(path)))
      return '/home/alice/.puddle/bin/versions/1.2.3~ABC123';
    throw new Error(`unexpected realpath ${path}`);
  },
}));
vi.mock('@puddle/shared/node/host-control', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@puddle/shared/node/host-control')>()),
  updateWorkerExecutables: (_home: string, release: string) => ({ release_path: release }),
  requireNoHostRemoval: () => {},
  readHostUpdateLedger: () => ({ current: null }),
}));
vi.mock('../../../src/security/claims.js', () => ({
  acquireHostClaim: () => ({ release: () => {} }),
}));
vi.mock('../../../src/host/installation/lock.js', () => ({
  acquireInstallationLock: () => ({ descriptor: 3, release: () => {} }),
}));
vi.mock('../../../src/host/startup/huddles.js', () => ({
  inspectStartupHuddles: async () => {},
}));
vi.mock('../../../src/host/supervision/inspection.js', () => ({
  inspectHostServiceManager: async () => ({ kind: manager.kind, domain: manager.domain }),
}));
vi.mock('../../../src/host/supervision/marker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/supervision/marker.js')>()),
  readSupervisorMarker: async () => manager.kind,
}));
vi.mock('../../../src/host/supervision/definition.js', () => ({
  serviceDefinitionDigest: async () => 'digest',
  requireSelectedDaemonExecutable: async () => {},
}));
vi.mock('../../../src/host/supervision/stopped.js', () => ({
  serviceHasNoProcess: async () => true,
  unloadIdleLaunchdService: async () => {},
  resetServiceStartLimit: async () => {},
}));

import { startSelectedDaemon } from '../../../src/host/startup/daemon.js';
import type { CompilationCommand } from '../../../src/compilation/process.js';

it('starts the selected service with the same systemctl and launchctl argv', async () => {
  const started: Record<string, unknown> = {};
  for (const [kind, domain] of [
    ['systemd', null],
    ['launchd', 'gui/501'],
  ] as const) {
    manager.kind = kind;
    manager.domain = domain;
    const commands: CompilationCommand[] = [];
    await startSelectedDaemon(HOME, RELEASE, {
      // Named, so the run on a Windows test machine takes the POSIX branch it pins (S4-8).
      platform: kind === 'systemd' ? 'linux' : 'darwin',
      uid: 501,
      definitionPath: '/Users/alice/Library/LaunchAgents/dev.puddle.puddled.plist',
      run: async (command) => {
        commands.push(command);
        return { exitCode: 0, signal: null, stdout: '', stderr: '', truncated: false } as never;
      },
    });
    started[kind] = commands;
  }
  await expect(`${JSON.stringify(started, null, 2)}\n`).toMatchFileSnapshot(
    './__snapshots__/posix-start.json',
  );
});
