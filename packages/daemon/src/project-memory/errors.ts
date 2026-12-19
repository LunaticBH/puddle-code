import type { ProjectMemoryReadOnlyReason } from '@puddle/shared';
import { errorCode } from '../history/files.js';
import { ApiError } from '../http/errors.js';
import { isStorageFull } from '../storage/errors.js';

/**
 * Project memory's fixed error bodies (memory and history M18a). No message
 * or `details` ever holds a path, a key, a file name, file text or an account
 * label: a raw file system error holds its path, so every error is mapped
 * here before it reaches the app's error handler.
 */

export const PLACE_GONE = 'That memory folder is not there now.';
export const FILE_GONE = 'That memory file is not there now.';
export const FILE_PAST_SCAN =
  'Puddle did not find that memory file in the first 4,096 entries of its folder.';
export const BAD_NAME = 'The file name is not valid.';
export const BAD_PLACE = 'The memory folder id is not valid.';
const UNREACHABLE = "Puddle could not reach this project's memory folder just now.";
const NOT_SAVED = 'Puddle could not save this memory file just now. Nothing was saved.';

export const placeGone = (): ApiError => new ApiError(404, 'not_found', PLACE_GONE);
export const fileGone = (): ApiError => new ApiError(404, 'not_found', FILE_GONE);
export const filePastScan = (): ApiError =>
  new ApiError(404, 'not_found', FILE_PAST_SCAN, { cut: true });
export const badName = (): ApiError => ApiError.badRequest('invalid_request', BAD_NAME);
export const unreachable = (): ApiError => new ApiError(503, 'memory_unavailable', UNREACHABLE);

export const memoryBusy = (): ApiError =>
  ApiError.conflict(
    'memory_busy',
    'Claude may be using this memory folder now. Nothing was saved.',
    { cause: 'live' },
  );
export const fileInUse = (): ApiError =>
  ApiError.conflict(
    'memory_busy',
    'Windows would not replace the memory file just now, often because another program has it open. Nothing was saved.',
    { cause: 'file_in_use' },
  );
export const memoryChanged = (): ApiError =>
  ApiError.conflict(
    'memory_changed',
    'The memory file changed after it was read. Nothing was saved.',
  );
export const memoryReadOnly = (reasons: readonly ProjectMemoryReadOnlyReason[]): ApiError =>
  ApiError.conflict(
    'memory_read_only',
    'This memory file cannot be changed in Puddle. Nothing was saved.',
    { reasons: [...reasons] },
  );

/**
 * Runs one service method. An `ApiError` passes through, and so does a full
 * volume, which the app answers 507 as for every write. Anything else is
 * logged by its code or name only and becomes 503 `memory_unavailable`.
 */
export async function mapped<T>(
  method: 'list' | 'read' | 'write',
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiError || isStorageFull(error)) throw error;
    const code = errorCode(error) || (error instanceof Error ? error.name : 'unknown');
    console.error(`project memory: ${method} failed (${code})`);
    throw new ApiError(503, 'memory_unavailable', method === 'write' ? NOT_SAVED : UNREACHABLE);
  }
}

/** The error's name only, for a log line: a message can hold a path. */
export function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
