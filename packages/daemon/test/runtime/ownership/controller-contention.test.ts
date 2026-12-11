import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { acquireRuntimeControllerWhenAvailable } from '../../../src/runtime/ownership/storage.js';
import { initialiseRuntimeMemory } from '../../../src/runtime/resources/host/bootstrap.js';
import { memoryPaths } from '../../../src/runtime/resources/host/storage.js';
import { acquireHostClaim } from '../../../src/security/claims.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/**
 * A sealed ledger, as a daemon finds it when it restarts beside live owners,
 * plus a second SQLite connection standing in for one owner's grant write.
 * While it holds the database, the controller's ledger open sees SQLITE_BUSY.
 */
function fixture() {
  // mkdtemp creates the private (0o700) home the ledger requires on POSIX.
  const home = mkdtempSync(join(tmpdir(), 'puddle-controller-contention-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  initialiseRuntimeMemory(home);
  const database = memoryPaths(home, false)!.database;
  const writer = new Database(database, { timeout: 0 });
  cleanup.push(() => writer.close());
  return {
    home,
    database,
    controllerFile: join(home, 'runtime-controller.json'),
    hold: () => writer.exec('BEGIN EXCLUSIVE'),
    release: () => writer.exec('COMMIT'),
    closeWriter: () => writer.close(),
  };
}

/** The claim is free exactly when no controller is held. */
function controllerFree(home: string): boolean {
  try {
    acquireHostClaim(home, 'daemon-controller').release();
    return true;
  } catch {
    return false;
  }
}

it('waits for an owner to leave the ledger instead of refusing the controller start', async () => {
  const f = fixture();
  f.hold();
  // The injected wait is the only lateness: it ends the owner's hold.
  const wait = vi.fn(async () => f.release());
  const controller = await acquireRuntimeControllerWhenAvailable(f.home, { wait });
  cleanup.push(() => controller.release());
  expect(wait).toHaveBeenCalledOnce();
  expect(controller.record).toMatchObject({ epoch: 1, active: true });
  expect(controllerFree(f.home)).toBe(false);
});

it('refuses once its bounded wait ends while the ledger stays held, taking nothing', async () => {
  const f = fixture();
  f.hold();
  let clock = 0;
  const wait = vi.fn(async (ms: number) => {
    clock += ms;
  });
  await expect(
    acquireRuntimeControllerWhenAvailable(f.home, { wait, now: () => clock }),
  ).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
  expect(wait).toHaveBeenCalled();
  expect(clock).toBeGreaterThanOrEqual(5000);
  expect(existsSync(f.controllerFile)).toBe(false);
  expect(controllerFree(f.home)).toBe(true);
});

it('stops waiting at once when its caller closes, taking nothing', async () => {
  const f = fixture();
  f.hold();
  let closed = false;
  const wait = vi.fn(async () => {
    closed = true;
  });
  await expect(
    acquireRuntimeControllerWhenAvailable(f.home, { wait, cancelled: () => closed }),
  ).rejects.toThrow('Runtime controller acquisition was cancelled');
  expect(wait).toHaveBeenCalledOnce();
  expect(existsSync(f.controllerFile)).toBe(false);
  expect(controllerFree(f.home)).toBe(true);
});

it('refuses a live controller at once, without waiting', async () => {
  const f = fixture();
  const live = acquireHostClaim(f.home, 'daemon-controller');
  cleanup.push(() => live.release());
  const wait = vi.fn(async () => {});
  await expect(acquireRuntimeControllerWhenAvailable(f.home, { wait })).rejects.toThrow(
    /live process/,
  );
  expect(wait).not.toHaveBeenCalled();
  expect(existsSync(f.controllerFile)).toBe(false);
});

it('refuses a replaced ledger at once, without waiting', async () => {
  const f = fixture();
  // A copy renamed over the sealed file keeps its contents but not its inode.
  f.closeWriter();
  copyFileSync(f.database, `${f.database}.copy`);
  renameSync(`${f.database}.copy`, f.database);
  const wait = vi.fn(async () => {});
  await expect(acquireRuntimeControllerWhenAvailable(f.home, { wait })).rejects.toThrow(
    'Host memory ledger seal changed',
  );
  expect(wait).not.toHaveBeenCalled();
  expect(existsSync(f.controllerFile)).toBe(false);
  expect(controllerFree(f.home)).toBe(true);
});
