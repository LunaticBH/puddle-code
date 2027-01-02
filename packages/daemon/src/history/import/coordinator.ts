/**
 * The import side of history on the daemon's thread (memory and history M5,
 * roadmap D9 and section 4.2). It owns M4's import service and the uploads in
 * flight, turns their states into the public shapes and events of fork 87, and
 * takes part in host maintenance, shutdown and profile deletion.
 *
 * - An upload is one request: admission, then the multipart body streamed into
 *   the staging folder the service makes, then `run`, whose promise the
 *   request does not wait for. The import runs outside any request, so it
 *   never holds `HostAdmission` (roadmap section 2.7).
 * - An upload must declare its length: one without is 411 before anything is
 *   staged (X2).
 * - A failed, refused, disconnected or paused upload discards its staging. A
 *   request that ends while its admission is checked frees the profile at
 *   once (X2).
 * - Every chunk refreshes the import's idle deadline and is counted by a
 *   storage check like the import's: the free space is probed as the bytes
 *   pass, and the upload stops with `history_import_storage_full` before the
 *   volume would fall under the floor (X2).
 * - `pause()` refuses new uploads, ends running uploads at once and running
 *   imports at their next message or write, and waits until their staging
 *   is gone. `close()` does the same for good and ends every worker thread.
 * - `endProfile` ends one profile's import and worker before its folder is
 *   removed, and refuses new uploads for it until released.
 *
 * Nothing starts at construction: no thread, timer or folder.
 */
import { join } from 'node:path';
import type { HistoryImport, HistoryImportResponse, HistoryImportsResponse } from '@puddle/shared';
import { HISTORY_IMPORT_LIMITS } from '@puddle/shared';
import { ApiError } from '../../http/errors.js';
import { HistoryError, isHistoryError } from '../errors.js';
import type { HistoryWorkers } from '../worker/pool.js';
import { CoalescedEvents, type EventTimers } from './events.js';
import { publicError, readPublicReport } from './public.js';
import {
  HistoryImportService,
  type HistoryImportServiceOptions,
  type ImportEnd,
} from './service.js';
import { StorageGuard, type StorageProbe } from './storage.js';
import { receiveExportUpload, type UploadLimits } from './upload.js';
import type { ArchiveCounts } from '../archive/report.js';
import type { ArchiveAccount } from '../archive/store.js';

export type HistoryEvent =
  | { t: 'history-import'; profile_id: string; import: HistoryImport }
  | { t: 'history-changed'; profile_id: string };

export interface HistoryImportsOptions {
  profilesDir: string;
  workers: Pick<HistoryWorkers, 'run' | 'drainProfile' | 'drain'>;
  /** Storage admission for these paths, `StorageMonitor.assertAdmission`. */
  admission: (paths: string[]) => Promise<void>;
  /** Free bytes at a path, or null when unknown, for the declared length. */
  freeBytes?: (path: string) => Promise<number | null>;
  /** Room kept free under an upload, `CRITICAL_BYTES`. */
  floorBytes?: number;
  emit: (event: HistoryEvent) => void;
  limits?: Partial<UploadLimits>;
  clock?: () => number;
  timers?: EventTimers;
  /** The upload's idle bound and its timer, `UPLOAD_IDLE_MS` and real unref'd timers when absent. */
  uploadIdleMs?: number;
  uploadTimers?: EventTimers;
  /** Bytes between two free-space probes of an upload, `UPLOAD_CHECK_BYTES` when absent. */
  uploadCheckBytes?: number;
  /**
   * Whether a continue of the profile is running (memory and history M16c,
   * contract C2). An upload is then refused at once: a continue and an import
   * of one profile never run together.
   */
  continueRunning?: (profile: string) => boolean;
  /** Test seams passed to the import service. */
  service?: Pick<HistoryImportServiceOptions, 'contract' | 'taskInput' | 'fs' | 'randomId'>;
}

interface Current {
  id: string | null;
  account: number | null;
  state: HistoryImport;
  upload: AbortController;
  /** Resolves when the upload has ended, and the import too once it ran. */
  settled: Promise<void>;
  finish: () => void;
}

export class HistoryImports {
  readonly service: HistoryImportService;
  private readonly limits: UploadLimits;
  private readonly events: CoalescedEvents<HistoryImport>;
  private readonly current = new Map<string, Current>();
  private readonly last = new Map<string, HistoryImport>();
  /** Holds on new uploads, per profile: profile deletions in progress (X3). */
  private readonly ending = new Map<string, number>();
  private paused = false;
  private closed = false;

  constructor(private readonly options: HistoryImportsOptions) {
    this.limits = { ...HISTORY_IMPORT_LIMITS, ...options.limits };
    this.events = new CoalescedEvents(
      (state) => options.emit({ t: 'history-import', profile_id: state.profile_id, import: state }),
      {
        ...(options.clock ? { clock: options.clock } : {}),
        ...(options.timers ? { timers: options.timers } : {}),
      },
    );
    this.service = new HistoryImportService({
      ...options.service,
      ...(options.clock ? { clock: options.clock } : {}),
      workers: options.workers,
      profilesDir: options.profilesDir,
      admission: options.admission,
      onProgress: ({ profile, id, progress }) => {
        const current = this.current.get(profile);
        if (!current || current.id !== id) return;
        current.state = {
          ...current.state,
          phase: progress.phase,
          done: progress.done,
          total: progress.total,
          bytes: progress.bytes,
        };
        this.events.progress(id, current.state);
      },
    });
  }

  /**
   * Receives one upload for `profile` and starts its import. Resolves with the
   * running import when the whole body is staged. Throws a typed error or an
   * `ApiError` for the form, with its staging removed.
   */
  async upload(
    profile: string,
    request: Request,
    account: (raw: string) => ArchiveAccount,
  ): Promise<HistoryImport> {
    this.assertOpen(profile);
    if (this.service.status(profile).state !== 'idle' || this.current.has(profile)) {
      throw new HistoryError('history_import_running');
    }
    // No details: the import does not know the continue's chat.
    if (this.options.continueRunning?.(profile))
      throw new ApiError(409, 'history_continue_running', 'A continue of this profile is running');
    const length = request.headers.get('content-length');
    const declared = length === null || !/^[0-9]{1,16}$/.test(length) ? NaN : Number(length);
    if (!Number.isSafeInteger(declared)) {
      throw new ApiError(411, 'length_required', 'The upload must declare its length');
    }
    if (declared > this.limits.totalBytes) {
      throw new HistoryError('history_import_too_large', { limit: 'totalBytes' });
    }
    const upload = new AbortController();
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => (finish = resolve));
    const current: Current = {
      id: null,
      account: null,
      upload,
      settled,
      finish,
      state: {
        id: '0'.repeat(16),
        profile_id: profile,
        account_id: null,
        state: 'running',
        phase: 'uploading',
        done: 0,
        total: null,
        bytes: 0,
        error: null,
      },
    };
    // Reserved before the first await, so a second upload is refused.
    this.current.set(profile, current);
    const held: { account: ArchiveAccount | null; staged: { id: string; dir: string } | null } = {
      account: null,
      staged: null,
    };
    const guard = this.uploadGuard(profile);
    try {
      // A request that ends while admission is checked frees the profile now (X2).
      await untilEnded(this.admit(profile, declared), request.signal);
      this.assertOpen(profile);
      const received = await receiveExportUpload(request, {
        limits: this.limits,
        signal: upload.signal,
        ...(this.options.clock ? { clock: this.options.clock } : {}),
        ...(this.options.uploadIdleMs !== undefined ? { idleMs: this.options.uploadIdleMs } : {}),
        ...(this.options.uploadTimers ? { timers: this.options.uploadTimers } : {}),
        received: async (bytes) => {
          if (held.staged) this.service.touch(profile, held.staged.id);
          if (!guard) return;
          guard.add(bytes);
          await guard.boundary();
        },
        account: (raw) => {
          held.account = account(raw);
          current.account = held.account.id;
        },
        staging: async () => {
          const staged = await this.service.createStaging(profile);
          held.staged = staged;
          current.id = staged.id;
          current.state = { ...current.state, id: staged.id, account_id: current.account };
          if (upload.signal.aborted) throw upload.signal.reason;
          return staged.dir;
        },
      });
      this.assertOpen(profile);
      const id = held.staged!.id;
      const done = this.service.run(profile, id, {
        parts: received.parts,
        account: held.account,
      });
      current.state = { ...current.state, phase: 'reading' };
      // The import runs on, outside this request. Its end settles `current`.
      void done.then(
        (end) => this.ended(profile, current, end),
        (error: unknown) => this.refused(profile, current, error),
      );
      this.events.progress(id, current.state);
      return current.state;
    } catch (error) {
      if (held.staged) await this.service.discardStaging(profile, held.staged.id);
      if (this.current.get(profile) === current) this.current.delete(profile);
      finish();
      // A pause, cancellation or deletion aborts the upload with its own
      // reason. The body's stream can fail first with a different error once
      // the abort removed staging, so the controller's reason wins.
      throw this.reason(upload.signal.aborted ? upload.signal.reason : error);
    }
  }

  list(profile: string): HistoryImportsResponse {
    const current = this.current.get(profile);
    return {
      running: current && current.id !== null ? current.state : null,
      last: this.last.get(profile) ?? null,
    };
  }

  async get(profile: string, id: string): Promise<HistoryImportResponse> {
    const current = this.current.get(profile);
    if (current?.id === id) return { import: current.state, report: null };
    const report = await readPublicReport(this.options.profilesDir, profile, id);
    const last = this.last.get(profile);
    if (last?.id === id) return { import: last, report };
    if (!report) throw new HistoryError('history_import_unknown');
    return {
      import: {
        id,
        profile_id: profile,
        account_id: null,
        state: report.state,
        phase: null,
        done: handled(report.counts),
        total: null,
        bytes: report.bytes_written,
        error: report.error,
      },
      report,
    };
  }

  /** Cancels `id` at its next message or write, or its upload at once. Idempotent. */
  cancel(profile: string, id: string): boolean {
    const current = this.current.get(profile);
    if (!current || current.id !== id) return false;
    current.upload.abort(new HistoryError('history_import_cancelled'));
    this.service.cancel(profile);
    return true;
  }

  /** A host maintenance participant: see the module comment. */
  pause(): { drain(timeoutMs?: number): Promise<void>; release(): void } {
    this.paused = true;
    const draining = this.stopAll();
    let released = false;
    return {
      drain: (timeoutMs = 30_000) => within(draining, timeoutMs),
      release: () => {
        if (released) return;
        released = true;
        if (this.closed) return;
        this.paused = false;
        this.service.resume();
      },
    };
  }

  /** Shutdown: ends uploads, imports and every worker thread for good. */
  async close(): Promise<void> {
    this.closed = true;
    this.paused = true;
    await this.stopAll();
    await this.options.workers.drain();
  }

  /**
   * Ends `profile`'s upload and import and then its worker, before its folder
   * is removed. New uploads of it are refused until the returned release.
   */
  async endProfile(profile: string, observe?: (step: string) => void): Promise<() => void> {
    const release = this.holdUploads(profile);
    const current = this.current.get(profile);
    if (current) {
      current.upload.abort(new HistoryError('history_import_cancelled'));
      this.service.cancel(profile);
    }
    // Started with the cancel, so the worker's terminate deadline bounds an
    // import that does not reach its next stop (X2, F18).
    const drained = this.options.workers.drainProfile(profile);
    if (current) await current.settled;
    observe?.('import-ended');
    await drained;
    observe?.('worker-drained');
    return release;
  }

  /**
   * Refuses new uploads of `profile` until the returned release, at once and
   * without ending anything: a profile deletion holds it from before its
   * guard counts (X3), so no import can start between the count and its end.
   */
  holdUploads(profile: string): () => void {
    this.ending.set(profile, (this.ending.get(profile) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const held = (this.ending.get(profile) ?? 1) - 1;
      if (held > 0) this.ending.set(profile, held);
      else this.ending.delete(profile);
    };
  }

  /** Whether `profile` has an upload or import, staged or running (X3, F12). */
  busy(profile: string): boolean {
    return this.current.has(profile) || this.service.status(profile).state !== 'idle';
  }

  private async stopAll(): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const current of this.current.values()) {
      current.upload.abort(new HistoryError('history_import_draining'));
      waits.push(current.settled);
    }
    await Promise.all([this.service.drain(), ...waits]);
  }

  private assertOpen(profile: string): void {
    if (this.paused || this.closed) throw new HistoryError('history_import_draining');
    if (this.ending.has(profile)) throw new HistoryError('history_import_draining');
  }

  private async admit(profile: string, declared: number): Promise<void> {
    const folder = join(this.options.profilesDir, profile);
    try {
      await this.options.admission([folder]);
    } catch {
      throw new HistoryError('history_import_storage_full');
    }
    if (declared === 0 || !this.options.freeBytes) return;
    const free = await this.options.freeBytes(folder);
    if (free !== null && declared > free - (this.options.floorBytes ?? 0)) {
      throw new HistoryError('history_import_storage_full');
    }
  }

  /**
   * The upload's storage check, or null without a free-space source. It counts
   * the body's bytes, which is what staging writes, and probes the profile's
   * volume like the import's guard. Unknown free space lets the upload go on:
   * admission already checked the declared length.
   */
  private uploadGuard(profile: string): StorageGuard | null {
    const freeBytes = this.options.freeBytes;
    if (!freeBytes) return null;
    const probe: StorageProbe = async (path) => {
      const free = await freeBytes(path);
      return free === null ? { level: 'ok' } : { level: 'ok', available_bytes: free };
    };
    return new StorageGuard(
      [join(this.options.profilesDir, profile)],
      probe,
      this.options.uploadCheckBytes ?? UPLOAD_CHECK_BYTES,
      this.options.floorBytes ?? 0,
    );
  }

  private reason(error: unknown): unknown {
    // A disconnected client or a pause aborts with the controller's reason.
    if (isHistoryError(error)) return error;
    if ((error as { name?: string } | null)?.name === 'AbortError') {
      return new HistoryError('history_import_cancelled');
    }
    return error;
  }

  private ended(profile: string, current: Current, end: ImportEnd): void {
    const changed =
      end.summary === null ||
      end.summary.manifestRebuilt ||
      end.summary.counts.new +
        end.summary.counts.rerendered +
        end.summary.counts.replaced +
        end.summary.counts.superseded >
        0;
    // The worker's last progress event may be dropped, so its summary gives
    // the final count, as `get` does from the report.
    this.settle(profile, current, {
      ...current.state,
      state: end.status,
      phase: null,
      ...(end.summary ? { done: handled(end.summary.counts), bytes: end.summary.bytes } : {}),
      error: publicError(end.error),
    });
    if (changed) this.options.emit({ t: 'history-changed', profile_id: profile });
  }

  /** `run` refused before the worker started (storage): nothing was written. */
  private async refused(profile: string, current: Current, error: unknown): Promise<void> {
    const code = isHistoryError(error) ? error.code : null;
    // A refusal before the worker started can leave the import staged.
    if (current.id) await this.service.discardStaging(profile, current.id);
    this.settle(profile, current, {
      ...current.state,
      state: code === 'history_import_storage_full' ? 'storage_full' : 'failed',
      phase: null,
      error: publicError(code ?? 'history_worker_task_failed'),
    });
  }

  private settle(profile: string, current: Current, state: HistoryImport): void {
    current.state = state;
    if (this.current.get(profile) === current) this.current.delete(profile);
    this.last.set(profile, state);
    this.events.final(state.id, state);
    current.finish();
  }
}

/** Conversations an import handled, whatever became of each. */
function handled(counts: ArchiveCounts): number {
  return (
    counts.new +
    counts.unchanged +
    counts.rerendered +
    counts.replaced +
    counts.superseded +
    counts.skipped
  );
}

/** Bytes an upload stages between two free-space probes, at most (X2). */
export const UPLOAD_CHECK_BYTES = 64 * 1024 * 1024;

/** Settles with `work`, or rejects as cancelled once `signal` aborts. */
function untilEnded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new HistoryError('history_import_cancelled'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new HistoryError('history_import_cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error as Error);
      },
    );
  });
}

/** Resolves with `work`, or rejects once `timeoutMs` has passed. */
function within(work: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('History imports did not drain before the deadline')),
      timeoutMs,
    );
    timer.unref?.();
    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('History imports did not drain'));
      },
    );
  });
}
