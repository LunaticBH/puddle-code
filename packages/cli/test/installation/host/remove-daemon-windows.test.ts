import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Transport } from '../../../src/lib/transport/transport.js';

/**
 * Review fixes of S4-11 in the CLI's removal and install commands, on every
 * OS: the Windows home's operations, the transport, the authority probe,
 * prompts and the frontend registry are all stand-ins recording what they
 * were asked, so no host, daemon, frontend or real home is reached.
 */

const seen = vi.hoisted(() => ({
  calls: [] as string[],
  persistent: false,
  installed: '0.4.0' as string | null,
  transport: null as Transport | null,
}));

vi.mock('../../../src/lib/host/windows/ops.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/host/windows/ops.js')>();
  return {
    ...actual,
    windowsOps: (transport: Transport) =>
      transport.hostPlatform !== 'win32'
        ? null
        : {
            home: 'C:\\fixture\\home',
            hasPersistentInstallation: async () => seen.persistent,
            installedVersion: async () => seen.installed,
            runSelectedHelper: async (args: readonly string[]) => {
              seen.calls.push(`helper ${args[0]}`);
              return { code: 0, stdout: '{}', stderr: '' };
            },
          },
  };
});
vi.mock('../../../src/lib/transport/open.js', () => ({
  openHostTransport: async () => seen.transport,
}));
vi.mock('../../../src/lib/auth/connection-authority.js', () => ({
  acquireAuthority: async () => {
    seen.calls.push('authority');
    throw new Error('no daemon in this test');
  },
}));
vi.mock('../../../src/cli/prompt.js', () => ({
  confirm: async () => {
    seen.calls.push('confirm');
    return true;
  },
  ask: async () => {
    seen.calls.push('ask');
    return '';
  },
}));
vi.mock('../../../src/lib/registry.js', () => ({
  readFrontendRecord: () => {
    seen.calls.push('frontend');
    return null;
  },
  checkFrontend: async () => 'dead',
  removeFrontendRecord: () => undefined,
}));
vi.mock('../../../src/cli/detach.js', () => ({
  terminateFrontend: async () => {
    seen.calls.push('terminate');
  },
}));

import { runRemove } from '../../../src/cli/manage.js';
import { windowsRemovalRecorded } from '../../../src/lib/installation/host/restore.js';

const dirs: string[] = [];
afterEach(() => {
  seen.calls.length = 0;
  seen.persistent = false;
  seen.installed = '0.4.0';
  seen.transport = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function windowsTransport(): Transport & { commands: string[] } {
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

describe('puddle remove daemon on a Windows home without persistent markers', () => {
  for (const purge of [false, true])
    it(`refuses before any probe, question, sweep or frontend stop${purge ? ' (--purge)' : ''}`, async () => {
      const t = windowsTransport();
      seen.transport = t;
      const logger = { info: vi.fn(), warn: vi.fn() };
      await expect(
        runRemove({ cmd: 'remove', what: 'daemon', yes: true, purge, stopRuntimes: false }, logger),
      ).rejects.toMatchObject({ code: 'unsupported_platform' });
      expect(seen.calls).toEqual([]);
      expect(t.commands).toEqual([]);
      expect(logger.warn).not.toHaveBeenCalled();
    });

  it('still says there is nothing to remove when no release is installed', async () => {
    seen.transport = windowsTransport();
    seen.installed = null;
    const logger = { info: vi.fn(), warn: vi.fn() };
    await expect(
      runRemove(
        { cmd: 'remove', what: 'daemon', yes: true, purge: false, stopRuntimes: false },
        logger,
      ),
    ).resolves.toBe(0);
    expect(seen.calls).toEqual([]);
  });
});

describe('the removal records that make puddle install daemon ask the helper', () => {
  function home(): string {
    const at = mkdtempSync(join(tmpdir(), 'puddle-restore-records-'));
    dirs.push(at);
    return at;
  }

  it('asks for an active removal and for a restoration already handed off', () => {
    const active = home();
    mkdirSync(join(active, 'installation', 'removal'), { recursive: true, mode: 0o700 });
    writeFileSync(join(active, 'installation', 'removal', 'services.json'), '{}', { mode: 0o600 });
    expect(windowsRemovalRecorded(active)).toBe(true);

    // Restoration renamed services.json to restored-services.json: a lost
    // daemon start afterwards must still reach the single-start path.
    const restored = home();
    mkdirSync(join(restored, 'installation', 'removal'), { recursive: true, mode: 0o700 });
    for (const name of ['restore.json', 'restored-services.json'])
      writeFileSync(join(restored, 'installation', 'removal', name), '{}', { mode: 0o600 });
    expect(windowsRemovalRecorded(restored)).toBe(true);
  });

  it('leaves a home without removal records to the installer', () => {
    const fresh = home();
    expect(windowsRemovalRecorded(fresh)).toBe(false);
    mkdirSync(join(fresh, 'installation', 'removal'), { recursive: true, mode: 0o700 });
    expect(windowsRemovalRecorded(fresh)).toBe(false);
  });
});
