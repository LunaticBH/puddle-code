import {
  deleteProfileResponseSchema,
  HISTORY_IMPORT_FEATURE,
  profileHistoryCountsSchema,
  supportsApplicationFeature,
  type ProfileHistoryCounts,
} from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';

/**
 * The profile deletion dialog's second state (memory and history M5, 28.77).
 * A host that holds the profile's conversations refuses the plain deletion
 * with 409 `profile_has_history` and both counts. The dialog then stays open,
 * says in one line what goes with the profile, and the confirmation sends
 * `history=delete`. A host below 28.77 has no such refusal, so the dialog
 * sends exactly what it sent before.
 *
 * A deletion that went through but could not remove every file of the folder
 * answers 200 `{files_left: true}` (X3). The dialog then says so in one plain
 * line and closes on Done, never with a toast.
 */

/** The counts of a `profile_has_history` refusal, or null for any other outcome. */
export function deletionHistory(
  error: unknown,
  protocol: { major: number; minor: number } | null | undefined,
): ProfileHistoryCounts | null {
  if (!supportsApplicationFeature(protocol, HISTORY_IMPORT_FEATURE)) return null;
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  if (error.code !== 'profile_has_history') return null;
  const counts = profileHistoryCountsSchema.safeParse(error.details);
  return counts.success ? counts.data : null;
}

/** The one plain line the dialog shows once the host has named the counts. */
export function historyLine(counts: ProfileHistoryCounts): string {
  // A count that stopped at the host's bound is a floor.
  const floor = counts.partial ? 'at least ' : '';
  const plural = (n: number, one: string, many: string) =>
    `${floor}${n.toLocaleString()} ${n === 1 ? one : many}`;
  const parts = [
    counts.conversations > 0
      ? plural(counts.conversations, 'agent conversation', 'agent conversations')
      : null,
    counts.archived_chats > 0
      ? plural(counts.archived_chats, 'archived Claude app chat', 'archived Claude app chats')
      : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0 && counts.importing) {
    return (
      'It also has a history import under way. The import is cancelled, and what it brought in ' +
      'is deleted with the profile and cannot be recovered.'
    );
  }
  const held = parts.length > 0 ? parts.join(' and ') : 'its conversations';
  const line = `It also holds ${held}. They are deleted with it and cannot be recovered.`;
  return counts.importing ? `${line} Its history import under way is cancelled.` : line;
}

/** Whether a deletion's reply says files of the folder were left behind (X3). */
export function deletionFilesLeft(body: unknown): boolean {
  return deleteProfileResponseSchema.safeParse(body).success;
}

/** The one plain line the dialog shows after a deletion that left files. */
export const LEFTOVER_LINE =
  'The profile is deleted, but some of its files could not be removed yet. ' +
  'Puddle removes them the next time a profile is deleted.';
