import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { initialisePrivateHome, privateDirectory } from '@puddle/shared/node';
import { HostRemovalGuard } from '../../../src/host/removal/guard.js';
import { initialiseRuntimeMemory } from '../../../src/runtime/resources/host/bootstrap.js';
import { memoryPaths } from '../../../src/runtime/resources/host/storage.js';
import { acquireHostClaim } from '../../../src/security/claims.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/**
 * Removal takes the runtime controller beside owners it retains, so one of
 * them may be writing its grant at that moment. A second SQLite connection
 * stands in for that write. The home is made as installation makes one, so
 * the Windows guard accepts its records (see guard-windows.test.ts).
 */
function fixture() {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-removal-contention-'));
  cleanup.push(() => rmSync(parent, { recursive: true, force: true }));
  const home = join(parent, 'home');
  initialisePrivateHome(home);
  privateDirectory(join(home, 'installation'));
  initialiseRuntimeMemory(home);
  const writer = new Database(memoryPaths(home, false)!.database, { timeout: 0 });
  cleanup.push(() => writer.close());
  const guard = HostRemovalGuard.acquire(home);
  cleanup.push(() => guard.release());
  return {
    home,
    guard,
    controllerFile: join(home, 'runtime-controller.json'),
    hold: () => writer.exec('BEGIN EXCLUSIVE'),
    release: () => writer.exec('COMMIT'),
  };
}

function controllerFree(home: string): boolean {
  try {
    acquireHostClaim(home, 'daemon-controller').release();
    return true;
  } catch {
    return false;
  }
}

it('waits for a retained owner to leave the ledger instead of refusing the removal step', async () => {
  const f = fixture();
  f.hold();
  const wait = vi.fn(async () => f.release());
  const controller = await f.guard.acquireController({ wait });
  try {
    expect(wait).toHaveBeenCalledOnce();
    f.guard.requireController();
    expect(controllerFree(f.home)).toBe(false);
  } finally {
    controller.release();
  }
  expect(() => f.guard.requireController()).toThrow(/does not own/);
  expect(controllerFree(f.home)).toBe(true);
});

it('refuses once its bounded wait ends, keeping the guard and taking no controller', async () => {
  const f = fixture();
  f.hold();
  let clock = 0;
  const wait = vi.fn(async (ms: number) => {
    clock += ms;
  });
  await expect(f.guard.acquireController({ wait, now: () => clock })).rejects.toMatchObject({
    code: 'SQLITE_BUSY',
  });
  expect(clock).toBeGreaterThanOrEqual(5000);
  expect(existsSync(f.controllerFile)).toBe(false);
  expect(controllerFree(f.home)).toBe(true);
  expect(() => f.guard.requireController()).toThrow(/does not own/);
  f.guard.requireHeld();
  f.release();
  // Nothing was left half taken: the same guard can take the controller now.
  (await f.guard.acquireController()).release();
});

it('refuses a second controller and release of the guard while the first one waits', async () => {
  const f = fixture();
  f.hold();
  let second: Promise<unknown> | undefined;
  const wait = vi.fn(async () => {
    // Waiting reserves the controller but does not own it: no claim is held
    // yet, so no guarded removal step may pass its controller check.
    expect(() => f.guard.requireController()).toThrow(/does not own/);
    second = f.guard.acquireController();
    expect(() => f.guard.release()).toThrow(/Drain the removal controller/);
    f.release();
  });
  const controller = await f.guard.acquireController({ wait });
  try {
    await expect(second).rejects.toThrow(/already owns/);
    f.guard.requireController();
  } finally {
    controller.release();
  }
});

it('checks its exclusion again after the wait and releases the controller it took', async () => {
  const f = fixture();
  f.hold();
  const requireHeld = vi.spyOn(f.guard, 'requireHeld');
  const wait = vi.fn(async () => {
    f.release();
    requireHeld.mockImplementation(() => {
      throw new Error('Host removal exclusion is no longer held for this home');
    });
  });
  await expect(f.guard.acquireController({ wait })).rejects.toThrow(/no longer held/);
  requireHeld.mockRestore();
  expect(controllerFree(f.home)).toBe(true);
  expect(() => f.guard.requireController()).toThrow(/does not own/);
});

it('refuses a live daemon controller at once, without waiting', async () => {
  const f = fixture();
  const live = acquireHostClaim(f.home, 'daemon-controller');
  cleanup.push(() => live.release());
  const wait = vi.fn(async () => {});
  await expect(f.guard.acquireController({ wait })).rejects.toThrow(/live process/);
  expect(wait).not.toHaveBeenCalled();
  expect(() => f.guard.requireController()).toThrow(/does not own/);
});
