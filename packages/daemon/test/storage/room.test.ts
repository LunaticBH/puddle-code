/**
 * A room check that takes a size (memory and history M16a, contract C9): the
 * free bytes above the critical floor must hold what a caller is about to
 * write. Unknown free space never passes, and nothing is recorded for
 * `GET /api/storage`. Every volume here is a probe answer, except one real
 * probe of a missing folder under a temporary directory.
 */
import type { StorageStatus } from '@puddle/shared';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CRITICAL_BYTES, inspectStorage } from '../../src/storage/inspect.js';
import { StorageMonitor } from '../../src/storage/monitor.js';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';

type Volume = StorageStatus['volumes'][number];
const MiB = 1024 ** 2;
const dirs = temporaryDirs();
afterEach(() => {
  vi.useRealTimers();
  dirs.removeAll();
});

function free(bytes: number | null, level: Volume['level'] = 'ok') {
  return vi.fn(async (path: string): Promise<Volume> => ({
    path,
    available_bytes: bytes,
    available_inodes: null,
    level,
  }));
}

const PATH = join('/chats', 'trip-planning');

describe('StorageMonitor.roomFor', () => {
  it('passes up to the free bytes above the floor and refuses past them', async () => {
    const monitor = new StorageMonitor(() => [], free(300 * MiB));
    expect(await monitor.roomFor(PATH, 44 * MiB)).toEqual({
      ok: true,
      required_bytes: 44 * MiB,
      room_bytes: 300 * MiB - CRITICAL_BYTES,
    });
    expect(await monitor.roomFor(PATH, 45 * MiB)).toEqual({
      ok: false,
      required_bytes: 45 * MiB,
      room_bytes: 44 * MiB,
      code: 'storage_full',
      status: 507,
    });
    expect((await monitor.roomFor(PATH, 300 * MiB - CRITICAL_BYTES)).ok).toBe(true);
    expect((await monitor.roomFor(PATH, 0)).ok).toBe(true);
  });

  it('answers 503 for an unknown volume and for one with no free size', async () => {
    for (const probe of [free(null, 'unknown'), free(500 * MiB, 'unknown'), free(null, 'ok')]) {
      const monitor = new StorageMonitor(() => [], probe);
      expect(await monitor.roomFor(PATH, 1)).toEqual({
        ok: false,
        required_bytes: 1,
        room_bytes: null,
        code: 'storage_unavailable',
        status: 503,
      });
    }
  });

  it('answers 503 for a probe that never settles, after its 3 s bound', async () => {
    vi.useFakeTimers();
    const monitor = new StorageMonitor(
      () => [],
      () => new Promise<never>(() => {}),
    );
    const pending = monitor.roomFor(PATH, 1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await pending).toMatchObject({ ok: false, code: 'storage_unavailable', status: 503 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('answers 507 for a critical volume with its room', async () => {
    const monitor = new StorageMonitor(() => [], free(100 * MiB, 'critical'));
    expect(await monitor.roomFor(PATH, 0)).toEqual({
      ok: false,
      required_bytes: 0,
      room_bytes: 0,
      code: 'storage_full',
      status: 507,
    });
  });

  it('answers 507 without a probe while the database is degraded', async () => {
    const probe = free(10_000 * MiB);
    const monitor = new StorageMonitor(() => [], probe);
    monitor.setPendingRuntimeCount(1);
    expect(await monitor.roomFor(PATH, 7)).toEqual({
      ok: false,
      required_bytes: 7,
      room_bytes: null,
      code: 'storage_full',
      status: 507,
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it('records nothing for the storage status', async () => {
    const monitor = new StorageMonitor(() => [], free(300 * MiB));
    const before = monitor.status();
    await monitor.roomFor(PATH, 1);
    expect(monitor.status()).toEqual(before);
    expect(monitor.status().volumes).toEqual([]);
  });

  it('measures a missing folder through its nearest existing parent', async () => {
    const root = dirs.make('puddle-room-');
    const monitor = new StorageMonitor(() => [], inspectStorage);
    const room = await monitor.roomFor(join(root, 'chats', 'not-yet'), 0);
    expect(typeof room.room_bytes).toBe('number');
  });

  it('refuses a size that is not a whole number of bytes', async () => {
    const monitor = new StorageMonitor(() => [], free(300 * MiB));
    for (const bytes of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      await expect(monitor.roomFor(PATH, bytes), String(bytes)).rejects.toThrow('invalid size');
  });
});

describe('StorageMonitor.assertRoomFor', () => {
  async function refusal(monitor: StorageMonitor, bytes: number) {
    return monitor.assertRoomFor(PATH, bytes).then(
      () => null,
      (error: unknown) => error as { status: number; code: string; message: string },
    );
  }

  it('throws fixed messages that name neither the path nor a size', async () => {
    const full = await refusal(new StorageMonitor(() => [], free(300 * MiB)), 45 * MiB);
    expect(full).toMatchObject({
      status: 507,
      code: 'storage_full',
      message:
        'There is not enough free storage on that drive for this. Free some space and try again.',
    });
    const unknown = await refusal(new StorageMonitor(() => [], free(null, 'unknown')), 1);
    expect(unknown).toMatchObject({
      status: 503,
      code: 'storage_unavailable',
      message: 'Puddle could not check the free storage on that drive. Try again.',
    });
    const degraded = new StorageMonitor(() => [], free(300 * MiB));
    degraded.setPendingRuntimeCount(1);
    const database = await refusal(degraded, 1);
    expect(database).toMatchObject({
      status: 507,
      code: 'storage_full',
      message:
        'Puddle could not save its own records because storage is full. Free some space and try again.',
    });
    for (const error of [full, unknown, database]) {
      expect(error!.message).not.toMatch(/chats|trip-planning|\d/);
    }
  });

  it('resolves when there is room', async () => {
    await expect(
      new StorageMonitor(() => [], free(300 * MiB)).assertRoomFor(PATH, MiB),
    ).resolves.toBeUndefined();
  });
});
