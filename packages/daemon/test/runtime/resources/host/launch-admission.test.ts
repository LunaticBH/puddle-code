import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { admitRuntimeLaunchMemory } from '../../../../src/runtime/resources/host/bootstrap.js';
import { HostMemoryLedger } from '../../../../src/runtime/resources/host/ledger.js';
import { runtimeEssentialMemoryBytes } from '../../../../src/runtime/resources/host/policy.js';
import { memoryPaths } from '../../../../src/runtime/resources/host/storage.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const LAUNCH_BYTES = 4096;

/**
 * A sealed ledger plus a second SQLite connection standing in for another
 * owner's grant write: while it holds the database, every other open or
 * write sees SQLITE_BUSY, exactly as the daemon does when an owner grows or
 * trims its grant at the moment of a launch.
 */
function fixture() {
  // mkdtemp creates the private (0o700) home the ledger requires on POSIX.
  const home = mkdtempSync(join(tmpdir(), 'puddle-launch-admission-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  HostMemoryLedger.open(home, 1024 * 1024 * 1024).close();
  const writer = new Database(memoryPaths(home, false)!.database, { timeout: 0 });
  cleanup.push(() => writer.close());
  const read = (owner: ReturnType<typeof identity>) => {
    const ledger = HostMemoryLedger.openExisting(home)!;
    try {
      return ledger.readGrant(owner);
    } finally {
      ledger.close();
    }
  };
  return {
    home,
    hold: () => writer.exec('BEGIN EXCLUSIVE'),
    release: () => writer.exec('COMMIT'),
    read,
  };
}

function identity() {
  return { runtime_id: randomUUID(), incarnation: randomUUID(), launch_id: randomUUID() };
}

it('waits for another writer to leave the ledger instead of refusing the launch', async () => {
  const f = fixture();
  const owner = identity();
  f.hold();
  // The injected wait is the only lateness: it ends the other writer's hold.
  const wait = vi.fn(async () => f.release());
  await admitRuntimeLaunchMemory(f.home, owner, LAUNCH_BYTES, { wait });
  expect(wait).toHaveBeenCalledOnce();
  expect(f.read(owner)).toEqual({
    revision: 1,
    bytes: runtimeEssentialMemoryBytes(LAUNCH_BYTES),
  });
});

it('refuses once its bounded wait ends while the ledger stays held, writing nothing', async () => {
  const f = fixture();
  const owner = identity();
  f.hold();
  let clock = 0;
  const wait = vi.fn(async (ms: number) => {
    clock += ms;
  });
  await expect(
    admitRuntimeLaunchMemory(f.home, owner, LAUNCH_BYTES, { wait, now: () => clock }),
  ).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
  expect(wait).toHaveBeenCalled();
  expect(clock).toBeGreaterThanOrEqual(5000);
  f.release();
  expect(f.read(owner)).toBeNull();
});

it('stops waiting at once when its launcher closes, writing nothing', async () => {
  const f = fixture();
  const owner = identity();
  f.hold();
  let closed = false;
  // The first wait is where the launcher closes; no second attempt may follow.
  const wait = vi.fn(async () => {
    closed = true;
  });
  await expect(
    admitRuntimeLaunchMemory(f.home, owner, LAUNCH_BYTES, { wait, cancelled: () => closed }),
  ).rejects.toThrow('Runtime launch admission was cancelled');
  expect(wait).toHaveBeenCalledOnce();
  f.release();
  expect(f.read(owner)).toBeNull();
});

it('does not wait at all when its launcher is already closed at the first contention', async () => {
  const f = fixture();
  f.hold();
  const wait = vi.fn(async () => {});
  await expect(
    admitRuntimeLaunchMemory(f.home, identity(), LAUNCH_BYTES, { wait, cancelled: () => true }),
  ).rejects.toThrow('Runtime launch admission was cancelled');
  expect(wait).not.toHaveBeenCalled();
  f.release();
});

it('refuses definitive exhaustion at once, without waiting', async () => {
  const f = fixture();
  const neighbour = identity();
  const ledger = HostMemoryLedger.openExisting(f.home)!;
  try {
    expect(ledger.compareGrant(neighbour, 0, ledger.capacityBytes)).not.toBeNull();
  } finally {
    ledger.close();
  }
  const wait = vi.fn(async () => {});
  await expect(
    admitRuntimeLaunchMemory(f.home, identity(), LAUNCH_BYTES, { wait }),
  ).rejects.toThrow('Host runtime memory capacity is exhausted');
  expect(wait).not.toHaveBeenCalled();
});

// Upstream's rule since a2413fbd: a grant found after a contended attempt may
// be that attempt's own commit, but it is refused, never taken as permission
// to dispatch. It is never written again either.
it('refuses, never repeats, a grant that exists for this launch after a contended attempt', async () => {
  const f = fixture();
  const owner = identity();
  const essential = runtimeEssentialMemoryBytes(LAUNCH_BYTES);
  f.hold();
  const wait = vi.fn(async () => {
    f.release();
    // Stand-in for an attempt whose commit landed although it reported BUSY.
    const ledger = HostMemoryLedger.openExisting(f.home)!;
    try {
      ledger.compareGrant(owner, 0, essential);
    } finally {
      ledger.close();
    }
  });
  await expect(admitRuntimeLaunchMemory(f.home, owner, LAUNCH_BYTES, { wait })).rejects.toThrow(
    'Runtime memory admission already exists',
  );
  expect(f.read(owner)).toEqual({ revision: 1, bytes: essential });
});

it('still refuses a grant that already existed before its first attempt', async () => {
  const f = fixture();
  const owner = identity();
  const ledger = HostMemoryLedger.openExisting(f.home)!;
  try {
    ledger.compareGrant(owner, 0, runtimeEssentialMemoryBytes(LAUNCH_BYTES));
  } finally {
    ledger.close();
  }
  await expect(admitRuntimeLaunchMemory(f.home, owner, LAUNCH_BYTES)).rejects.toThrow(
    'Runtime memory admission already exists',
  );
});
