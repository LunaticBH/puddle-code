import {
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
  const held = parts.length > 0 ? parts.join(' and ') : 'its conversations';
  return `It also holds ${held}. They are deleted with it and cannot be recovered.`;
}
