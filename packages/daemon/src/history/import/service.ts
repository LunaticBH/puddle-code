/**
 * The import service, on the daemon's thread (memory and history M4, roadmap
 * section 4.2 and D9). It owns the staging folders and starts, relays and
 * cancels the import task, which runs in the history worker. It parses,
 * hashes and writes nothing itself. M5 constructs it, streams the uploaded
 * ZIPs into the folder `createStaging` made, calls `run`, maps its typed
 * errors to HTTP, sends `onProgress` and `onEnd` as events, and puts `drain`
 * in the daemon's maintenance and shutdown drain lists.
 *
 * - One import per profile at a time, from `createStaging` to the end of
 *   `run`. A second is refused with `history_import_running`. Profiles do not
 *   block each other.
 * - `createStaging` first removes every other folder under `imports/`, which a
 *   crash left. The import id is generated here, never taken from a caller.
 * - `run` always removes the staging folder afterwards, the spool included:
 *   after success, failure, cancel, a storage stop and a worker that was
 *   terminated or ran out of memory. The removal never throws past the
 *   result, and a folder it could not remove is reported and retried at the
 *   next `createStaging`.
 * - A staged import that has not started `run` within `STAGED_IMPORT_MS`
 *   expires, so an upload abandoned without `discardStaging` cannot hold the
 *   profile until a restart. It expires lazily, at the next `createStaging` or
 *   `status` for that profile: no timer. M5 still calls `discardStaging` in a
 *   `finally` when it does not reach `run`, and the deadline is only the net.
 * - `run` reads only parts that lie directly in the import's own staging
 *   folder, never its spool or another path.
 * - `removeStale` is the only way in for M6's list route: it removes staging a
 *   crash left, and does nothing while the profile has an import.
 * - Only typed `HistoryError`s leave it. No title, text or name from the
 *   export reaches an error, a progress event or the end.
 */
import { randomBytes } from 'node:crypto';
import { isStorageFull } from '../../storage/errors.js';
import { HistoryError, isHistoryError, type HistoryErrorCode } from '../errors.js';
import { nodeArchiveFs, type ArchiveFs } from '../files.js';
import { historyPaths, type HistoryPaths, type ImportPaths } from '../paths.js';
import type { HistoryTaskContract } from '../worker/contract.js';
import type { HistoryWorkers } from '../worker/pool.js';
import { importContract } from '../worker/tasks/contracts.js';
import type { ArchiveAccount } from '../archive/store.js';
import type { ImportStatus } from '../archive/report.js';
import type { ImportInput, ImportProgress, ImportSummary } from './run.js';
import {
  createStagingDir,
  isStagedPart,
  removeStaging,
  removeStaleStaging,
  type StaleRemoval,
} from './staging.js';

/**
 * How long a staged import may wait for `run`. Long enough for a slow upload
 * of a large export over SSH, short enough that an abandoned one does not
 * block the owner for the rest of the day.
 */
export const STAGED_IMPORT_MS = 6 * 60 * 60 * 1000;

export interface ImportProgressEvent {
  profile: string;
  id: string;
  progress: ImportProgress;
}

export interface ImportEnd {
  profile: string;
  id: string;
  status: ImportStatus;
  /** A typed code for `storage_full` and `failed`, otherwise null. */
  error: HistoryErrorCode | null;
  /** The worker's bounded summary, absent when the task did not reply. */
  summary: ImportSummary | null;
  /** False when the staging folder could not be removed. The next `createStaging` retries. */
  stagingRemoved: boolean;
}

export type ImportState =
  | { state: 'idle'; last: string | null }
  | { state: 'staged'; id: string; last: string | null }
  | { state: 'running'; id: string; progress: ImportProgress | null; last: string | null };

export interface HistoryImportServiceOptions {
  workers: Pick<HistoryWorkers, 'run' | 'drainProfile'>;
  profilesDir: string;
  /** `StorageMonitor.assertAdmission`. Its refusal becomes a typed storage error. */
  admission: (paths: string[]) => Promise<void>;
  onProgress?: (event: ImportProgressEvent) => void;
  onEnd?: (end: ImportEnd) => void;
  fs?: ArchiveFs;
  clock?: () => number;
  randomId?: () => string;
  /** Test seams: another task with the import's shapes, and extra input for it. */
  contract?: HistoryTaskContract<ImportInput, ImportSummary, ImportProgress>;
  taskInput?: (input: ImportInput) => ImportInput;
}

export interface RunOptions {
  parts: string[];
  account: ArchiveAccount | null;
}

interface Slot {
  state: 'preparing' | 'staged' | 'running';
  id: string | null;
  paths: HistoryPaths;
  staging: ImportPaths | null;
  controller: AbortController | null;
  progress: ImportProgress | null;
  done: Promise<ImportEnd> | null;
  /** When it became staged, for its deadline. */
  stagedAt: number;
}

export class HistoryImportService {
  private readonly slots = new Map<string, Slot>();
  private readonly last = new Map<string, string>();
  private draining = false;
  private readonly fs: ArchiveFs;

  constructor(private readonly options: HistoryImportServiceOptions) {
    this.fs = options.fs ?? nodeArchiveFs;
  }

  /**
   * Makes a private staging folder for a new import of `profile`, after
   * removing every other folder under its `imports/`, and reserves the profile
   * until `run` ends or `discardStaging` is called.
   */
  async createStaging(profile: string): Promise<{ id: string; dir: string; spool: string }> {
    if (this.draining) throw new HistoryError('history_import_draining');
    // An expired staged import's folder goes with the stale sweep below.
    this.expire(profile);
    if (this.slots.has(profile)) throw new HistoryError('history_import_running');
    const paths = historyPaths(this.options.profilesDir, profile);
    // Reserved before the first await, so a concurrent call is refused.
    const slot: Slot = {
      state: 'preparing',
      id: null,
      paths,
      staging: null,
      controller: null,
      progress: null,
      done: null,
      stagedAt: 0,
    };
    this.slots.set(profile, slot);
    const id = (this.options.randomId ?? (() => randomBytes(8).toString('hex')))();
    try {
      await this.admit([paths.root]);
      await removeStaleStaging(this.options.profilesDir, profile, { fs: this.fs });
      const staging = await createStagingDir(paths, id, this.fs);
      slot.id = id;
      slot.staging = staging;
      if (this.draining) {
        await removeStaging(paths, id, this.fs);
        throw new HistoryError('history_import_draining');
      }
      slot.state = 'staged';
      slot.stagedAt = this.now();
      return { id, dir: staging.dir, spool: staging.spool };
    } catch (error) {
      if (this.slots.get(profile) === slot) this.slots.delete(profile);
      throw typed(error);
    }
  }

  /** Gives up a staged import that will not run (a failed upload). Removes its folder. */
  async discardStaging(profile: string, id: string): Promise<boolean> {
    const slot = this.slots.get(profile);
    if (!slot || slot.state !== 'staged' || slot.id !== id) return false;
    this.slots.delete(profile);
    return removeStaging(slot.paths, id, this.fs);
  }

  /**
   * Runs the staged import `id` of `profile` in the history worker. Resolves
   * when it has ended and its staging folder has been removed. A storage
   * refusal before it starts rejects with a typed error, its staging removed.
   */
  run(profile: string, id: string, options: RunOptions): Promise<ImportEnd> {
    this.expire(profile);
    const slot = this.slots.get(profile);
    if (!slot || slot.id !== id || slot.state === 'preparing') {
      return Promise.reject(new HistoryError('history_import_unknown'));
    }
    if (slot.state === 'running') return Promise.reject(new HistoryError('history_import_running'));
    // Refused before anything starts: the import stays staged, to run again or discard.
    const dir = slot.staging!.dir;
    if (options.parts.length === 0 || !options.parts.every((part) => isStagedPart(dir, part))) {
      return Promise.reject(new HistoryError('history_path_unsafe'));
    }
    slot.state = 'running';
    slot.controller = new AbortController();
    slot.done = this.execute(profile, slot, id, options);
    return slot.done;
  }

  /** Stops the running import of `profile` at its next conversation boundary. */
  cancel(profile: string): boolean {
    const slot = this.slots.get(profile);
    if (!slot || slot.state !== 'running' || !slot.controller) return false;
    slot.controller.abort();
    return true;
  }

  status(profile: string): ImportState {
    this.expire(profile);
    const last = this.last.get(profile) ?? null;
    const slot = this.slots.get(profile);
    if (!slot || slot.id === null || slot.state === 'preparing') return { state: 'idle', last };
    if (slot.state === 'staged') return { state: 'staged', id: slot.id, last };
    return { state: 'running', id: slot.id, progress: slot.progress, last };
  }

  /**
   * Refuses new imports, cancels the running ones, ends their workers and
   * waits until their staging folders are gone. Bounded by the worker host's
   * terminate deadline (20 s) plus the folder removal: a worker that does not
   * stop at its next boundary is terminated, and its import then ends.
   */
  async drain(): Promise<void> {
    this.draining = true;
    const waits: Promise<unknown>[] = [];
    for (const [profile, slot] of this.slots) {
      if (slot.state === 'staged' && slot.id !== null) {
        waits.push(this.discardStaging(profile, slot.id));
      } else if (slot.state === 'running') {
        slot.controller?.abort();
        waits.push(this.options.workers.drainProfile(profile).catch(() => {}));
        if (slot.done) waits.push(slot.done.catch(() => {}));
      }
    }
    await Promise.all(waits);
  }

  /** Accepts imports again after a maintenance drain. */
  resume(): void {
    this.draining = false;
  }

  /**
   * Removes staging folders a crash left under the profile's `imports/`, for
   * M6's list route. Does nothing while the profile has an import, staged or
   * running, so a live upload or spool is never removed.
   */
  async removeStale(profile: string): Promise<StaleRemoval> {
    this.expire(profile);
    if (this.slots.has(profile)) return { removed: 0, failed: 0 };
    try {
      return await removeStaleStaging(this.options.profilesDir, profile, { fs: this.fs });
    } catch (error) {
      throw typed(error);
    }
  }

  /**
   * Gives up a staged import that has waited past `STAGED_IMPORT_MS` for
   * `run`. Its folder is left for the next stale sweep, which runs at the next
   * `createStaging` and `removeStale`.
   */
  private expire(profile: string): void {
    const slot = this.slots.get(profile);
    if (slot?.state !== 'staged' || this.now() - slot.stagedAt < STAGED_IMPORT_MS) return;
    this.slots.delete(profile);
  }

  private now(): number {
    return (this.options.clock ?? Date.now)();
  }

  private async execute(
    profile: string,
    slot: Slot,
    id: string,
    options: RunOptions,
  ): Promise<ImportEnd> {
    const staging = slot.staging!;
    const signal = slot.controller!.signal;
    try {
      await this.admit([slot.paths.claudeApp, staging.dir]);
    } catch (error) {
      await removeStaging(slot.paths, id, this.fs);
      this.slots.delete(profile);
      throw typed(error);
    }
    const base: ImportInput = {
      profilesDir: this.options.profilesDir,
      profile,
      importId: id,
      parts: options.parts,
      staging: staging.dir,
      account: options.account,
      now: this.now(),
    };
    let summary: ImportSummary | null = null;
    let status: ImportStatus;
    let error: HistoryErrorCode | null = null;
    try {
      summary = await this.options.workers.run(
        profile,
        this.options.contract ?? importContract,
        this.options.taskInput ? this.options.taskInput(base) : base,
        {
          signal,
          onProgress: (progress) => {
            slot.progress = progress;
            try {
              this.options.onProgress?.({ profile, id, progress });
            } catch {
              // A listener's failure is its own.
            }
          },
        },
      );
      status = summary.status;
      if (status === 'storage_full') error = 'history_import_storage_full';
    } catch (caught) {
      const code = isHistoryError(caught) ? caught.code : 'history_worker_task_failed';
      const cancel = code === 'history_worker_cancelled' || code === 'history_import_cancelled';
      status = cancel && signal.aborted ? 'cancelled' : 'failed';
      error = status === 'failed' ? code : null;
    }
    const stagingRemoved = await removeStaging(slot.paths, id, this.fs);
    if (this.slots.get(profile) === slot) this.slots.delete(profile);
    this.last.set(profile, id);
    const end: ImportEnd = { profile, id, status, error, summary, stagingRemoved };
    try {
      this.options.onEnd?.(end);
    } catch {
      // A listener's failure is its own.
    }
    return end;
  }

  private async admit(paths: string[]): Promise<void> {
    try {
      await this.options.admission(paths);
    } catch (error) {
      if (isHistoryError(error)) throw error;
      const code = (error as { code?: unknown } | null)?.code;
      throw new HistoryError(
        code === 'storage_unavailable'
          ? 'history_import_storage_unavailable'
          : 'history_import_storage_full',
      );
    }
  }
}

/** Only typed errors leave the service. A full volume stays a storage error, anything else is unsafe. */
function typed(error: unknown): HistoryError {
  if (isHistoryError(error)) return error;
  return new HistoryError(
    isStorageFull(error) ? 'history_import_storage_full' : 'history_path_unsafe',
  );
}
