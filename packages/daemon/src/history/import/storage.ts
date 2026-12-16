/**
 * The running storage check of an import (memory and history M4, roadmap
 * section 4.2). It counts every byte the import writes: the archive files the
 * store writes and the spool files the reader writes, because the spool holds
 * a copy of every kept conversation until the last part is read (M3), so on a
 * real export the spool is where the disk goes first. It probes the archive
 * and staging volumes through the same function the daemon's `StorageMonitor`
 * uses (`inspectStorage`), so "critical" means one thing everywhere.
 *
 * The first probe runs after the first MiB. Each probe gives the free bytes of
 * the fullest volume, and the room left above the critical floor sets the next
 * probe: half that room ahead, at least 1 MiB and at most 256 MiB, so probes
 * come closer together as the floor nears. Between probes the bytes written
 * are taken from that room, and the guard stops as soon as they would take the
 * volume under the floor (M4 review). A critical or unknown volume stops it
 * too. A stopped guard ends the import with `history_import_storage_full` at
 * its next conversation boundary, at the reader's next cancellation poll
 * inside a member and at the store's next write, so the floor of 256 MiB stays
 * free for live transcripts, the daemon's database and the import's closing
 * manifest, index and report. Other writers on the volume are not counted,
 * which is what the floor is for.
 *
 * No timer: a probe starts only when the count crosses a boundary, and the
 * import awaits it at the next boundary.
 */
import type { StorageStatus } from '@puddle/shared';
import { CRITICAL_BYTES } from '../../storage/inspect.js';
import { HistoryError } from '../errors.js';

type Volume = StorageStatus['volumes'][number];
/** A volume's level and, when known, its free bytes (`inspectStorage` gives both). */
export type StorageProbe = (
  path: string,
) => Promise<Pick<Volume, 'level'> & Partial<Pick<Volume, 'available_bytes'>>>;

/** Bytes written between two probes while the volume has room. */
export const STORAGE_CHECK_BYTES = 256 * 1024 * 1024;
/** The closest two probes come, and where the first one runs. */
export const STORAGE_CHECK_MIN_BYTES = 1024 * 1024;

export class StorageGuard {
  private written = 0;
  private nextCheck: number;
  private pending: Promise<void> | null = null;
  private full = false;
  /** Bytes that may still be written after `probedAt` before the floor, or null when unknown. */
  private room: number | null = null;
  private probedAt = 0;

  constructor(
    private readonly paths: readonly string[],
    private readonly probe: StorageProbe,
    private readonly every = STORAGE_CHECK_BYTES,
    private readonly floor = CRITICAL_BYTES,
  ) {
    this.nextCheck = Math.min(every, STORAGE_CHECK_MIN_BYTES);
  }

  /** Bytes counted so far. */
  get bytes(): number {
    return this.written;
  }

  /** True once the volume is, or would be, under the floor. The reader and the store poll it. */
  get stopped(): boolean {
    return this.full;
  }

  /** Counts written bytes, stops when they use up the room, and probes past the next boundary. */
  add(bytes: number): void {
    this.written += bytes;
    this.spend();
    if (this.full || this.pending || this.written < this.nextCheck) return;
    const at = this.written;
    this.pending = this.check(at).finally(() => {
      this.pending = null;
    });
  }

  /**
   * Probes now, before anything is counted, and throws as `boundary` does.
   * The history index (M8a) writes in short slices that may never reach the
   * first boundary of 1 MiB, so each slice probes once before it writes.
   */
  async start(): Promise<void> {
    if (!this.full && !this.pending) {
      this.pending = this.check(this.written).finally(() => {
        this.pending = null;
      });
    }
    await this.boundary();
  }

  /** At a conversation boundary: waits for a probe under way and throws when storage ran out. */
  async boundary(): Promise<void> {
    if (this.pending) await this.pending;
    if (this.full) throw new HistoryError('history_import_storage_full');
  }

  private spend(): void {
    if (this.room !== null && this.written - this.probedAt >= this.room) this.full = true;
  }

  /** Probes every volume as it stood when `at` bytes had been counted. */
  private async check(at: number): Promise<void> {
    let least: number | null = null;
    let known = true;
    for (const path of new Set(this.paths)) {
      let volume: Awaited<ReturnType<StorageProbe>>;
      try {
        volume = await this.probe(path);
      } catch {
        volume = { level: 'unknown' };
      }
      if (volume.level === 'critical' || volume.level === 'unknown') {
        this.full = true;
        return;
      }
      const available = volume.available_bytes;
      if (typeof available === 'number') {
        least = least === null ? available : Math.min(least, available);
      } else known = false;
    }
    if (!known || least === null) {
      this.room = null;
      this.nextCheck = at + this.every;
      return;
    }
    this.room = Math.max(0, least - this.floor);
    this.probedAt = at;
    const spacing = Math.min(this.every, Math.max(STORAGE_CHECK_MIN_BYTES, this.room / 2));
    this.nextCheck = at + spacing;
    this.spend();
  }
}
