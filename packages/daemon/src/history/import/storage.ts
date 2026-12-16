/**
 * The running storage check of an import (memory and history M4, roadmap
 * section 4.2). It counts every byte the import writes: the archive files the
 * store writes and the spool files the reader writes, because the spool holds
 * a copy of every kept conversation until the last part is read (M3), so on a
 * real export the spool is where the disk goes first. After every 256 MiB it
 * probes the archive and staging volumes through the same function the
 * daemon's `StorageMonitor` uses (`inspectStorage`), so "critical" means one
 * thing everywhere. A critical or unknown volume stops the import at its next
 * conversation boundary, and the reader's next cancellation poll inside a
 * member, with `history_import_storage_full`.
 *
 * No timer: a probe starts only when the count crosses a boundary, and the
 * import awaits it at the next boundary.
 */
import type { StorageStatus } from '@puddle/shared';
import { HistoryError } from '../errors.js';

type Volume = StorageStatus['volumes'][number];
export type StorageProbe = (path: string) => Promise<Pick<Volume, 'level'>>;

/** Bytes written between two probes. */
export const STORAGE_CHECK_BYTES = 256 * 1024 * 1024;

export class StorageGuard {
  private written = 0;
  private nextCheck: number;
  private pending: Promise<void> | null = null;
  private full = false;

  constructor(
    private readonly paths: readonly string[],
    private readonly probe: StorageProbe,
    private readonly every = STORAGE_CHECK_BYTES,
  ) {
    this.nextCheck = every;
  }

  /** Bytes counted so far. */
  get bytes(): number {
    return this.written;
  }

  /** True once a probe found a volume critical. The reader's cancellation poll reads it. */
  get stopped(): boolean {
    return this.full;
  }

  /** Counts written bytes, and starts a probe when they cross the next boundary. */
  add(bytes: number): void {
    this.written += bytes;
    if (this.written < this.nextCheck) return;
    while (this.nextCheck <= this.written) this.nextCheck += this.every;
    if (this.pending) return;
    this.pending = this.check().finally(() => {
      this.pending = null;
    });
  }

  /** At a conversation boundary: waits for a probe under way and throws when storage ran out. */
  async boundary(): Promise<void> {
    if (this.pending) await this.pending;
    if (this.full) throw new HistoryError('history_import_storage_full');
  }

  private async check(): Promise<void> {
    for (const path of new Set(this.paths)) {
      let level: Volume['level'];
      try {
        level = (await this.probe(path)).level;
      } catch {
        level = 'unknown';
      }
      if (level === 'critical' || level === 'unknown') {
        this.full = true;
        return;
      }
    }
  }
}
