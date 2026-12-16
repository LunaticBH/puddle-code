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
  history_import_cancelled: [409, 'history_import_cancelled', 'The upload was cancelled'],
  history_path_unsafe: [
    409,
    'history_path_unsafe',
    "A link or a file stands where the profile's history folder goes",
  ],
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
