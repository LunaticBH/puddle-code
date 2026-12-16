/**
 * The import's running storage check near the critical floor (memory and
 * history M4 review). Each probe reports the free bytes as well as the level,
 * so probes come closer together as the floor nears, and the import stops as
 * soon as the bytes written since the last probe would take the volume under
 * the floor, never only after another 256 MiB. Bytes are counted, not
 * written: no file and no timer is involved.
 */
import { describe, expect, it } from 'vitest';
import { CRITICAL_BYTES } from '../../../src/storage/inspect.js';
import {
  STORAGE_CHECK_BYTES,
  StorageGuard,
  type StorageProbe,
} from '../../../src/history/import/storage.js';

const MiB = 1024 * 1024;

/** A volume with `free` bytes left above whatever the guard has counted. */
function volume(free: number) {
  let written = 0;
  let probes = 0;
  const probe: StorageProbe = async () => {
    probes++;
    const available = free - written;
    return {
      level: available < CRITICAL_BYTES ? 'critical' : available < 1024 ** 3 ? 'warning' : 'ok',
      available_bytes: Math.max(0, available),
    };
  };
  return {
    probe,
    get probes() {
      return probes;
    },
    write(guard: StorageGuard, bytes: number) {
      written += bytes;
      guard.add(bytes);
    },
    get written() {
      return written;
    },
  };
}

/** Lets a probe under way settle, without failing on a stop. */
const settle = (guard: StorageGuard) => guard.boundary().catch(() => {});

describe('the running storage check', () => {
  it('probes closer together as the floor nears and stops before it is crossed', async () => {
    // 300 MiB free: a warning, not critical, so the import starts.
    const disk = volume(CRITICAL_BYTES + 44 * MiB);
    const guard = new StorageGuard(['/archive'], disk.probe);
    while (!guard.stopped && disk.written < 512 * MiB) {
      disk.write(guard, MiB);
      await settle(guard);
    }
    expect(guard.stopped).toBe(true);
    // The volume never went under the floor: at most 44 MiB were written.
    expect(disk.written).toBeLessThanOrEqual(44 * MiB);
    expect(disk.probes).toBeGreaterThan(2);
    await expect(guard.boundary()).rejects.toMatchObject({
      code: 'history_import_storage_full',
    });
  });

  it('stops at once when one write would cross the floor, without waiting for a probe', async () => {
    const disk = volume(CRITICAL_BYTES + 8 * MiB);
    const guard = new StorageGuard(['/archive'], disk.probe);
    disk.write(guard, MiB);
    await settle(guard);
    expect(guard.stopped).toBe(false);
    const probes = disk.probes;
    // One large render chunk: the stop is known before any further probe runs.
    disk.write(guard, 8 * MiB);
    expect(guard.stopped).toBe(true);
    expect(disk.probes).toBeLessThanOrEqual(probes + 1);
  });

  it('keeps the full spacing when the volume has room', async () => {
    const disk = volume(1024 ** 4);
    const guard = new StorageGuard(['/archive'], disk.probe);
    for (let i = 0; i < 4 * 256; i++) {
      disk.write(guard, MiB);
      await settle(guard);
    }
    expect(guard.stopped).toBe(false);
    // One early probe, then one every 256 MiB.
    expect(disk.probes).toBeLessThanOrEqual(1 + (4 * 256 * MiB) / STORAGE_CHECK_BYTES);
  });

  it('keeps the fixed spacing when a probe gives no free bytes', async () => {
    let probes = 0;
    const guard = new StorageGuard(['/archive'], async () => {
      probes++;
      return { level: 'ok' };
    });
    for (let i = 0; i < 512; i++) {
      guard.add(MiB);
      await settle(guard);
    }
    expect(guard.stopped).toBe(false);
    expect(probes).toBeLessThanOrEqual(3);
  });

  it('takes the volume with the least room when the archive and staging differ', async () => {
    const guard = new StorageGuard(['/archive', '/staging'], async (path) => ({
      level: 'warning',
      available_bytes: path === '/staging' ? CRITICAL_BYTES + 2 * MiB : 1024 ** 4,
    }));
    guard.add(MiB);
    await settle(guard);
    expect(guard.stopped).toBe(false);
    guard.add(2 * MiB);
    expect(guard.stopped).toBe(true);
  });
});
