/**
 * The one place history's typed errors become HTTP (memory and history M5).
 * Messages are fixed sentences: never a path, a title, a member name or text
 * from an export.
 */
import { ApiError } from '../../errors.js';
import { isHistoryError, type HistoryErrorCode } from '../../../history/errors.js';

const MAINTENANCE =
  'The host is pausing requests for maintenance; inspect the outcome before retrying a write.';

const MAPPED: Partial<Record<HistoryErrorCode, [number, string, string]>> = {
  history_import_running: [409, 'history_import_running', 'An import of this profile is running'],
  history_import_too_large: [
    413,
    'history_import_too_large',
    'The export is too large: at most 8 parts of 2 GiB each and 8 GiB in all',
  ],
  history_import_not_zip: [400, 'history_import_not_zip', 'A part of the export is not a ZIP file'],
  history_import_draining: [503, 'host_maintenance', MAINTENANCE],
  history_worker_draining: [503, 'host_maintenance', MAINTENANCE],
  history_busy: [503, 'history_busy', 'History work is busy; try again shortly'],
  history_import_storage_full: [
    507,
    'storage_full',
    'Storage is critically low. Free space before importing.',
  ],
  history_import_storage_unavailable: [
    503,
    'storage_unavailable',
    'Could not check storage. Try again before importing.',
  ],
  history_import_unknown: [404, 'not_found', 'No such import of this profile'],
  history_import_failed: [
    500,
    'history_import_failed',
    'The upload could not be staged. Try again.',
  ],
  history_upload_idle: [
    408,
    'history_upload_idle',
    'No part of the upload arrived for 10 minutes, so it was ended. Try again.',
  ],
  history_import_cancelled: [409, 'history_import_cancelled', 'The upload was cancelled'],
  history_path_unsafe: [
    409,
    'history_path_unsafe',
    "A link or a file stands where the profile's history folder goes",
  ],
  history_archive_newer: [
    409,
    'history_archive_newer',
    'The archive was written by a newer Puddle. Update Puddle to read it.',
  ],
  history_archive_missing: [404, 'not_found', 'No such archived chat or artifact'],
  history_archive_changed: [
    503,
    'history_archive_changed',
    'The archived chat changed while it was read. Try again.',
  ],
  history_range_invalid: [400, 'invalid_range', 'The range or cursor is not one this archive gave'],
  history_artifact_too_large: [
    413,
    'artifact_too_large',
    'The artifact is larger than 16 MiB. It stays in the chat file.',
  ],
  history_artifacts_held: [
    409,
    'artifacts_held',
    "This chat's artifacts are held from another version of it. Import again to write them.",
  ],
  history_unavailable: [503, 'history_unavailable', 'History work is not available right now'],
  history_slow: [503, 'history_slow', 'The search took too long. Try more words.'],
  history_superseded: [409, 'history_superseded', 'A newer search replaced this one'],
  history_query_empty: [400, 'history_query_empty', 'The search has no word to look for'],
  // The continue operation (M16c).
  history_continue_draining: [503, 'host_maintenance', MAINTENANCE],
  history_continue_unknown: [404, 'not_found', 'No such continue of this profile'],
  history_continue_committed: [
    409,
    'history_continue_committed',
    'The continue has made its project and can no longer be cancelled',
  ],
  history_continue_unrecorded: [
    409,
    'history_continue_unrecorded',
    'This chat has no import record to add a continue to. Import the export again.',
  ],
  history_continue_storage_full: [
    507,
    'storage_full',
    'Puddle could not confirm enough free storage on that drive for this. Free some space and try again.',
  ],
  history_continue_exists: [
    409,
    'history_continue_exists',
    'The chat folder already holds a history folder',
  ],
  history_continue_cancelled: [409, 'history_continue_cancelled', 'The continue was cancelled'],
  history_continue_seed_invalid: [500, 'continue_failed', 'The continue could not be built.'],
};

/** An `ApiError` for a history error. Anything else passes unchanged. */
export function historyApiError(error: unknown): unknown {
  if (!isHistoryError(error)) return error;
  const mapped = MAPPED[error.code];
  if (mapped) {
    const [status, code, message] = mapped;
    return new ApiError(
      status,
      code,
      message,
      error.details.limit !== undefined ? { limit: error.details.limit } : undefined,
    );
  }
  return new ApiError(503, 'history_unavailable', 'History work is not available right now');
}
