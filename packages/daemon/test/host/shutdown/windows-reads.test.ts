import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostUpdateOperation } from '@puddle/shared';

/**
 * The reads Shut down makes on a native Windows home (fork 74), on any OS: the claims and
 * the marker are real files in a temporary home, the install lock and the update ledger
 * are stand-ins. Nothing is started or stopped.
 */

const lock = vi.hoisted(() => ({ held: false, platform: '' as string }));
vi.mock('../../../src/host/installation/lock.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/installation/lock.js')>()),
  acquireInstallationLockFor: (_home: string, platform: string) => {
    if (lock.held) throw new Error('Another installer is running for this Puddle home');
    lock.held = true;
    lock.platform = platform;
    return {
      descriptor: 7,
      release: () => {
        lock.held = false;
      },
    };
  },
}));
const ledger = vi.hoisted(() => ({ current: null as Partial<HostUpdateOperation> | null }));
vi.mock('@puddle/shared/node/host-control', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@puddle/shared/node/host-control')>();
  return {
    ...actual,
    readHostUpdateLedger: (home: string) =>
      ledger.current ? { current: ledger.current } : actual.readHostUpdateLedger(home),
  };
});

import {
  acquireShutdownExclusion,
  selectedShutdownRelease,
  shutdownHostRefusal,
} from '../../../src/host/shutdown/exclusion.js';
import { readShutdownSupervisor } from '../../../src/host/shutdown/targets.js';
import { acquireHostClaim } from '../../../src/security/claims.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  lock.held = false;
  lock.platform = '';
  ledger.current = null;
});

function home(): string {
  const path = mkdtempSync(join(tmpdir(), 'puddle-shutdown-windows-'));
  homes.push(path);
  return path;
}

describe('Shut down exclusion on a native Windows home', () => {
  it('takes the Windows install lock and passes no descriptor to commands', async () => {
    const at = home();
    const exclusion = acquireShutdownExclusion(at, 'win32');
    if (typeof exclusion === 'string') throw new Error(exclusion);
    expect(lock).toMatchObject({ held: true, platform: 'win32' });
    const seen: unknown[] = [];
    await exclusion.commands(async (command) => {
      seen.push(command);
      return { code: 0, stdout: '', stderr: '' } as never;
    })({ command: 'x', args: [], cwd: at } as never);
    expect(seen[0]).toMatchObject({ detached: false });
    expect((seen[0] as { inheritedFds?: number[] }).inheritedFds).toBeUndefined();
    exclusion.release();
    expect(lock.held).toBe(false);
  });

  it('answers busy while another installer holds the lock, and holds no claim after', () => {
    const at = home();
    lock.held = true;
    expect(acquireShutdownExclusion(at, 'win32')).toBe('busy');
    acquireHostClaim(at, 'host-update-coordinator').release();
    acquireHostClaim(at, 'host-update-execution').release();
  });

  it('answers update_in_progress for any update worker record, ended or not', () => {
    const at = home();
    ledger.current = { id: 'op', phase: 'completed', dispatch_id: null, worker_id: 'w' } as never;
    expect(shutdownHostRefusal(at, 'win32')).toBe('update_in_progress');
    ledger.current = null;
    expect(shutdownHostRefusal(at, 'win32')).toBeNull();
  });
});

describe('the Windows supervisor marker', () => {
  it.each([
    ['task', 'windows_task'],
    ['detached', 'windows_detached'],
    ['systemd', 'unknown'],
    ['nohup', 'unknown'],
  ])('reads %s as %s with the Windows rules', async (marker, expected) => {
    const at = home();
    writeFileSync(join(at, 'supervisor'), `${marker}\n`);
    expect(await readShutdownSupervisor(at, { platform: 'win32' })).toBe(expected);
  });

  it('reads a missing marker as unknown', async () => {
    expect(await readShutdownSupervisor(home(), { platform: 'win32' })).toBe('unknown');
  });
});

describe.runIf(process.platform === 'win32')('the Windows selector', () => {
  it('reads the selected release through its junction', () => {
    const at = home();
    const generation = join(at, 'bin', 'versions', '0.4.0~ABC123');
    mkdirSync(generation, { recursive: true });
    symlinkSync(generation, join(at, 'bin', 'current'), 'junction');
    expect(selectedShutdownRelease(at, 'win32')).toBe(realpathSync.native(generation));
  });
});
