/**
 * Typed failures of history work (memory and history M3 and M4). One class for
 * the worker host, the worker's tasks, the export reader, the archive store and
 * the import service, so a failure crosses
 * the thread boundary as its code and a few numbers, never as free text: an
 * error message from a parser or a file system can quote the owner's data or a
 * path.
 */

export const HISTORY_ERROR_CODES = [
  // The worker host.
  'history_busy',
  'history_worker_draining',
  'history_worker_cancelled',
  'history_worker_failed',
  'history_worker_task_failed',
  'history_worker_input_too_large',
  'history_worker_reply_too_large',
  'history_worker_bad_message',
  'history_worker_unavailable',
  // The export reader.
  'history_import_too_large',
  'history_import_not_zip',
  'history_import_unreadable',
  'history_import_cancelled',
  // The archive store and the import service (M4).
  'history_import_running',
  'history_import_draining',
  'history_import_storage_full',
  'history_import_storage_unavailable',
  'history_import_unknown',
  // An upload that could not be staged, or went quiet (X2).
  'history_import_failed',
  'history_upload_idle',
  'history_archive_newer',
  'history_path_unsafe',
  // The archive reader (M6).
  'history_archive_missing',
  'history_archive_changed',
  'history_range_invalid',
  'history_artifact_too_large',
  // The artifacts folder holds another version's files (X1).
  'history_artifacts_held',
  // Search (M9a): the index could not be opened, the search passed its time,
  // a newer search with the same client key replaced it, or no word of the
  // query has a token.
  'history_unavailable',
  'history_slow',
  'history_superseded',
  'history_query_empty',
  // The continue builder (M15a): the folder already holds a build, not enough
  // space was proven, the build was cancelled, or a seed file or the index
  // header given by the caller is not valid.
  'history_continue_exists',
  'history_continue_storage_full',
  'history_continue_cancelled',
  'history_continue_seed_invalid',
  // The continue operation (M16c): the host is pausing, closing or deleting
  // the profile; no such continue; the continue passed its commit point; the
  // chat has no manifest entry to add a record to.
  'history_continue_draining',
  'history_continue_unknown',
  'history_continue_committed',
  'history_continue_unrecorded',
] as const;

export type HistoryErrorCode = (typeof HISTORY_ERROR_CODES)[number];

/**
 * Why a worker failed (`crashed`, `exited`, `out_of_memory`), or `spool` when
 * the reader could not create a spool file.
 */
export const HISTORY_ERROR_REASONS = [
  'crashed',
  'exited',
  'out_of_memory',
  'spool',
  // The continue builder (M15a).
  'path_too_long',
  'artifact_folder',
  'seed_path',
  'seed_size',
  'seed_text',
  'seed_duplicate',
  'seed_owned',
  'seed_required',
  'seed_parent',
  'index_header',
  'io',
] as const;

export type HistoryErrorReason = (typeof HISTORY_ERROR_REASONS)[number];

/** Numbers and fixed words that say which part or limit, never data from an export. */
export interface HistoryErrorDetails {
  /** The ZIP part, counted from 1. */
  part?: number;
  /** Which limit was passed, by its name in `IMPORT_LIMITS`. */
  limit?: string;
  reason?: HistoryErrorReason;
}

export function isHistoryErrorReason(value: unknown): value is HistoryErrorReason {
  return typeof value === 'string' && (HISTORY_ERROR_REASONS as readonly string[]).includes(value);
}

export class HistoryError extends Error {
  constructor(
    readonly code: HistoryErrorCode,
    readonly details: HistoryErrorDetails = {},
  ) {
    super(code);
    this.name = 'HistoryError';
  }
}

export function isHistoryError(error: unknown): error is HistoryError {
  return error instanceof HistoryError;
}

export function isHistoryErrorCode(value: unknown): value is HistoryErrorCode {
  return typeof value === 'string' && (HISTORY_ERROR_CODES as readonly string[]).includes(value);
}
