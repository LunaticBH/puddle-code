import { ApiError } from '../../../lib/transport/api';
import { PartChangedError } from './ranges';

/**
 * The archive views' plain lines for a failed read. Nothing retries by
 * itself: each line sits beside a Retry.
 */
export function archiveErrorSentence(error: unknown): string {
  if (error instanceof PartChangedError) {
    return 'The chat changed since this page was read. Reload it to read the rest.';
  }
  const code = error instanceof ApiError ? error.code : null;
  switch (code) {
    case 'history_busy':
      return 'The archive is busy with other history work.';
    case 'host_maintenance':
      return 'The host is pausing for maintenance.';
    case 'not_found':
      return 'This chat is not in the archive.';
    case 'history_archive_newer':
      return 'The archive was written by a newer Puddle. Update Puddle on the host to read it.';
    case 'history_archive_changed':
      return 'The chat changed while it was read.';
    case 'history_path_unsafe':
      return "A link or a file stands where the profile's history folder goes.";
    case 'invalid_range':
      return 'The archive changed since this page was read.';
    case 'remote_unavailable':
      return 'The archive is not available over a remote connection.';
    default:
      return 'The archive could not be read.';
  }
}

/** A date as the list and the viewer show it, or the text as given when it is not one. */
export function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
