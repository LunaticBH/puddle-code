import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { digest } from '@puddle/shared/node';
import { PROTOCOL_VERSION, type HostUpdateCommand } from '@puddle/shared';
import { HostUpdateCoordinator } from '../../src/updates/coordinator.js';
import { HostUpdateOperations } from '../../src/updates/operations/store.js';
import { acquireHostClaim } from '../../src/security/claims.js';
import { requireOwnedDatabase } from '../../src/db/paths.js';
import { WINDOWS_PURGE_REFUSAL } from '../../src/host/installation/entry.js';
import { runHostInstallationEntry } from '../../src/host/installation/entry.js';
import {
  refuseWindowsWorker,
  WINDOWS_CONTINUATION_REFUSAL,
  WINDOWS_WORKER_REFUSAL,
} from '../../src/updates/worker/windows.js';
import {
  inspectHostServiceManager,
  inspectHostSupervision,
} from '../../src/host/supervision/inspection.js';

/**
 * Managed host updates and the host updater's other modes on a Windows host
 * (stage 4 plan, S4-8), on any OS through an injected platform: every
 * coordinator mutation answers `unsupported` before any claim or ledger
 * write, status still reads, the installation entry refuses every action
 * but `--start-daemon`, and the worker modes refuse with fixed messages.
 */

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-windows-updates-'));
  homes.push(dir);
  return dir;
}

it('answers every coordinator mutation unsupported on Windows, writing nothing', async () => {
  const dir = home();
  const operations = new HostUpdateOperations(dir);
  const inspect = vi.fn();
  const dispatch = vi.fn();
  const coordinator = new HostUpdateCoordinator({
    home: dir,
    platform: 'win32',
    operations,
    inspection: { inspect },
    installedRuntime: () => null,
    dispatch,
  });
  const reference = { id: randomUUID(), revision: 1 };
  const fingerprint = digest('reviewed');
  // `frontend` is the application protocol alone: an older daemon's strict schema refuses more.
  const frontend = PROTOCOL_VERSION;
  const commands: HostUpdateCommand[] = [
    { action: 'begin', targets: [{ component: 'daemon', version: '0.4.0' }] },
    { action: 'cancel', reference, reason: 'cancelled' },
    { action: 'recover', reference, strategy: 'continue' },
    { action: 'recover', reference, strategy: 'verify-completion' },
    { action: 'inspect', reference, frontend },
    { action: 'apply', reference, frontend, fingerprint },
  ];
  for (const command of commands) {
    expect(await coordinator.execute(command, () => true)).toEqual({
      ok: false,
      code: 'unsupported',
      operation: null,
    });
  }
  expect(inspect).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(existsSync(join(dir, 'updates', 'operations.json'))).toBe(false);
  expect(readdirSync(join(dir, 'updates'))).toEqual([]);
  // No claim was left behind, and status still reads.
  acquireHostClaim(dir, 'host-update-coordinator').release();
  expect(await coordinator.execute({ action: 'status' }, () => true)).toEqual({
    ok: true,
    operation: null,
  });
  // A POSIX host is unchanged: the same begin creates its operation.
  const posix = new HostUpdateCoordinator({
    home: dir,
    platform: 'linux',
    operations,
    inspection: { inspect },
    installedRuntime: () => null,
    dispatch,
  });
  expect(await posix.execute(commands[0]!, () => true)).toMatchObject({ ok: true, created: true });
});

// S4-11 enabled coordinated removal and restoration on Windows: purge alone is
// refused there with its fixed message, and removal without a selected
// release fails before anything is written.
it('refuses purge on Windows before reading, and removal without a selected release', async () => {
  const dir = home();
  const errors: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => {
    errors.push(line);
  });
  const previous = process.exitCode;
  try {
    for (const args of [
      ['--inspect-removal'],
      ['--inspect-removal-result'],
      ['--inspect-purge'],
      ['--count-purge-history'],
      ['--prepare-purge', 'x'],
      ['--apply-purge', 'a', 'b', 'c'],
      ['--prepare-removal'],
      ['--finish-removal', 'a', 'b', 'c', 'd'],
      ['--restore-services', 'x'],
    ]) {
      process.exitCode = undefined;
      expect(
        await runHostInstallationEntry(['--home', dir, ...args], join(dir, 'entry.mjs'), 'win32'),
      ).toBe(true);
      expect(process.exitCode).toBe(1);
    }
    expect(errors).toEqual([
      'The recorded host removal could not be inspected or restored',
      'The recorded host removal could not be inspected or restored',
      WINDOWS_PURGE_REFUSAL,
      WINDOWS_PURGE_REFUSAL,
      WINDOWS_PURGE_REFUSAL,
      WINDOWS_PURGE_REFUSAL,
      'The recorded host removal could not be inspected or restored',
      'The recorded host removal could not be inspected or restored',
      'The recorded host removal could not be inspected or restored',
    ]);
    expect(readdirSync(dir)).toEqual([]);
    // Unknown arguments are still not the entry's.
    expect(await runHostInstallationEntry(['--home', dir, '--other'], 'e', 'win32')).toBe(false);
  } finally {
    process.exitCode = previous;
    spy.mockRestore();
  }
});

it('refuses the worker and continuation modes with fixed messages', () => {
  const errors: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => {
    errors.push(line);
  });
  const exit = (code: number): never => {
    throw new Error(`exit ${code}`);
  };
  try {
    const id = randomUUID();
    expect(() => refuseWindowsWorker(['--home', 'C:\\h', '--operation', id], exit)).toThrow(
      'exit 1',
    );
    for (const mode of ['--recovery', '--dispatch-recovery', '--participating-recovery'])
      expect(() =>
        refuseWindowsWorker(['--home', 'C:\\h', '--operation', id, mode, '1'], exit),
      ).toThrow('exit 1');
    expect(errors).toEqual([
      WINDOWS_WORKER_REFUSAL,
      WINDOWS_CONTINUATION_REFUSAL,
      WINDOWS_CONTINUATION_REFUSAL,
      WINDOWS_CONTINUATION_REFUSAL,
    ]);
  } finally {
    spy.mockRestore();
  }
});

it('inspects a Windows host as the resident supervisor without running a command', async () => {
  const run = vi.fn();
  expect(await inspectHostSupervision('C:\\h', { platform: 'win32', run })).toEqual({
    kind: 'windows',
    domain: null,
  });
  await expect(inspectHostServiceManager('C:\\h', { platform: 'win32', run })).rejects.toThrow(
    'resident supervisor',
  );
  expect(run).not.toHaveBeenCalled();
});

it('checks a Windows maintenance database as a regular file, the home ACL holding its privacy', () => {
  const dir = home();
  writeFileSync(join(dir, 'puddle.db'), '');
  mkdirSync(join(dir, 'directory.db'));
  expect(() => requireOwnedDatabase(join(dir, 'puddle.db'), 'win32')).not.toThrow();
  expect(() => requireOwnedDatabase(join(dir, 'directory.db'), 'win32')).toThrow(
    'Unsafe application database',
  );
});
