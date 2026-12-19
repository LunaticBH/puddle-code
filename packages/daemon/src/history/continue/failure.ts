/**
 * Failures of a continue build or estimate as the typed errors that cross
 * the worker thread (memory and history M15a, brief section 6). Only fixed
 * words cross: never a path or an errno text. A full volume, or a storage
 * guard that could not prove enough space, is `history_continue_storage_full`.
 * An `EEXIST` from an exclusive create is `history_continue_exists`. Any other
 * file system fault is `history_unavailable` with reason `io`, so the thread
 * does not retire on a disk fault. A plain `Error` without a code is a bug
 * and stays as it is.
 */
import { HistoryError } from '../errors.js';
import { errorCode } from '../files.js';
import { isStorageFull } from '../../storage/errors.js';

export function continueFailure(error: unknown): unknown {
  if (error instanceof HistoryError) {
    return error.code === 'history_import_storage_full'
      ? new HistoryError('history_continue_storage_full')
      : error;
  }
  if (isStorageFull(error)) return new HistoryError('history_continue_storage_full');
  const code = errorCode(error);
  if (code === 'EEXIST') return new HistoryError('history_continue_exists');
  if (code !== '') return new HistoryError('history_unavailable', { reason: 'io' });
  return error;
}
