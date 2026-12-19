import type { StorageStatus } from '@puddle/shared';
import { ApiError } from '../http/errors.js';
import { isDatabaseFull, isStorageFull } from './errors.js';
import { CRITICAL_BYTES, inspectStorage } from './inspect.js';

const POLL_MS = 30_000;

type Volume = StorageStatus['volumes'][number];
type Probe = (path: string) => Promise<Volume>;

/**
 * Whether a volume has room for a given size (memory and history M16a): the
 * free bytes above `CRITICAL_BYTES` must hold `required_bytes`. `room_bytes`
 * is null when the free size is not known, which never passes.
 */
export interface StorageRoom {
  ok: boolean;
  required_bytes: number;
  room_bytes: number | null;
  code?: 'storage_full' | 'storage_unavailable';
  status?: 507 | 503;
}

/** Advisory polling plus fresh admission checks; actual write errors remain authoritative. */
export class StorageMonitor {
  private volumes = new Map<string, Volume>();
  private checkedAt: string | null = null;
  private readonly degradedLogs = new Set<string>();
  private databaseDegraded = false;
  private pendingRuntimeCount = 0;
  private disposed = false;
  private timer: NodeJS.Timeout | null = null;
  private refreshing: Promise<void> | null = null;
  private databaseProbe: (() => void) | null = null;
  private readonly probing = new Map<string, Promise<Volume>>();

  constructor(
    private readonly paths: () => string[],
    private readonly probe: Probe = inspectStorage,
  ) {}

  setDatabaseProbe(probe: () => void): void {
    this.databaseProbe = probe;
  }
  setLogsDegraded(value: boolean, source = 'logs'): void {
    if (value) this.degradedLogs.add(source);
    else this.degradedLogs.delete(source);
  }
  setPendingRuntimeCount(count: number): void {
    this.pendingRuntimeCount = count;
  }
  noteFailure(error: unknown): void {
    if (isDatabaseFull(error)) this.databaseDegraded = true;
  }
  status(): StorageStatus {
    return {
      checked_at: this.checkedAt,
      volumes: [...this.volumes.values()],
      logs_degraded: this.degradedLogs.size > 0,
      database_degraded: this.databaseDegraded || this.pendingRuntimeCount > 0,
    };
  }
  start(): void {
    this.disposed = false;
    this.timer = setInterval(() => {
      void this.refresh().catch((error: unknown) => console.warn('Storage check failed:', error));
    }, POLL_MS);
    this.timer.unref();
  }
  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.refreshCore().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  private async refreshCore(): Promise<void> {
    const next = new Map<string, Volume>();
    // Sequential probes yield to the event loop without flooding large hosts with I/O.
    for (const path of new Set(this.paths())) next.set(path, await this.inspect(path));
    if (this.disposed) return;
    this.volumes = next;
    this.checkedAt = new Date().toISOString();
    if (this.databaseDegraded && this.databaseProbe) {
      try {
        this.databaseProbe();
        this.databaseDegraded = false;
      } catch (error) {
        if (!isStorageFull(error)) console.warn('Database recovery probe failed:', error);
      }
    }
  }

  private async inspect(path: string): Promise<Volume> {
    let pending = this.probing.get(path);
    if (!pending) {
      pending = this.probe(path).finally(() => {
        this.probing.delete(path);
      });
      this.probing.set(path, pending);
    }
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<Volume>((resolve) => {
          timeout = setTimeout(
            () =>
              resolve({ path, available_bytes: null, available_inodes: null, level: 'unknown' }),
            3000,
          );
        }),
      ]);
    } catch {
      return { path, available_bytes: null, available_inodes: null, level: 'unknown' };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  /** Fresh bounded probes, sharing in-flight filesystem checks with polling/admission. */
  async inspectPaths(paths: readonly string[]): Promise<Volume[]> {
    const volumes: Volume[] = [];
    for (const path of new Set(paths)) {
      const volume = await this.inspect(path);
      this.volumes.set(path, volume);
      this.checkedAt = new Date().toISOString();
      volumes.push(volume);
    }
    return volumes;
  }

  /**
   * Whether the volume holding `path` (or its nearest existing folder) has
   * room for `bytes` above the critical floor. One bounded probe, recorded
   * nowhere, so `GET /api/storage` is unchanged. A degraded database refuses
   * without a probe, as admission does, and an unknown volume or free size
   * refuses with 503: a refusal costs nothing, a wrong pass a half-built folder.
   */
  async roomFor(path: string, bytes: number): Promise<StorageRoom> {
    if (!Number.isInteger(bytes) || bytes < 0) throw new Error('invalid size');
    const refused = (
      code: 'storage_full' | 'storage_unavailable',
      room: number | null,
    ): StorageRoom => ({
      ok: false,
      required_bytes: bytes,
      room_bytes: room,
      code,
      status: code === 'storage_full' ? 507 : 503,
    });
    if (this.status().database_degraded) return refused('storage_full', null);
    const volume = await this.inspect(path);
    if (volume.level === 'unknown' || volume.available_bytes === null)
      return refused('storage_unavailable', null);
    const room = Math.max(0, volume.available_bytes - CRITICAL_BYTES);
    if (volume.level === 'critical' || bytes > room) return refused('storage_full', room);
    return { ok: true, required_bytes: bytes, room_bytes: room };
  }

  /** `roomFor` as a throw: fixed messages that name neither the path nor a size. */
  async assertRoomFor(path: string, bytes: number): Promise<void> {
    const room = await this.roomFor(path, bytes);
    if (room.ok) return;
    if (room.code === 'storage_unavailable')
      throw new ApiError(
        503,
        'storage_unavailable',
        'Puddle could not check the free storage on that drive. Try again.',
      );
    // The database may sit on another drive than the one asked about.
    if (room.room_bytes === null)
      throw new ApiError(
        507,
        'storage_full',
        'Puddle could not save its own records because storage is full. Free some space and try again.',
      );
    throw new ApiError(
      507,
      'storage_full',
      'There is not enough free storage on that drive for this. Free some space and try again.',
    );
  }

  async assertAdmission(paths: string[]): Promise<void> {
    if (this.status().database_degraded) throw storageUnavailable();
    for (const path of new Set(paths)) {
      const [volume] = await this.inspectPaths([path]);
      if (!volume) throw storageUnavailable();
      if (volume.level === 'critical') {
        throw new ApiError(
          507,
          'storage_full',
          `Storage is critically low at ${path}. Free space or inodes before starting another session or worktree.`,
        );
      }
      if (volume.level === 'unknown') {
        throw new ApiError(
          503,
          'storage_unavailable',
          `Could not check storage at ${path}. Try again before starting another session or worktree.`,
        );
      }
    }
  }
}

export function storageUnavailable(): ApiError {
  return new ApiError(
    507,
    'storage_full',
    'Storage is full. The operation could not be saved; free space and check its state before trying again.',
  );
}
