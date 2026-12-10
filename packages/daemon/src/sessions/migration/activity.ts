import { LAST_TURN_ENTRIES, type TranscriptEntry } from '@puddle/shared';
import type { TranscriptService } from '../transcript/service.js';
import { boundedLastTurn } from './last-turn.js';

/**
 * Whether a conversation gained a record since a moment (SPEC §5, "A switch
 * that does not start"): `new` when a dated record on its newest transcript
 * page is at or after it, `none` when every dated record is older, `unknown`
 * when the page cannot say (a pending line, no dated record, a failed read or
 * no answer within `LAST_TURN_WAIT_MS`).
 */
export type ConversationActivity = 'new' | 'none' | 'unknown';

export type ConversationActivityReader = (
  sessionId: string,
  since: number,
) => Promise<ConversationActivity>;

/** The decision on a page of entries. Records without a time say nothing. */
export function activitySince(
  entries: readonly TranscriptEntry[],
  since: number,
): ConversationActivity {
  let dated = false;
  for (const entry of entries) {
    const at = entry.at === null ? Number.NaN : Date.parse(entry.at);
    if (Number.isNaN(at)) continue;
    if (at >= since) return 'new';
    dated = true;
  }
  return dated ? 'none' : 'unknown';
}

/**
 * The newest transcript page of at most `LAST_TURN_ENTRIES` entries, read in
 * one of the transcript service's bounded slots and within the same bounded
 * wait as the last turn (`boundedLastTurn`). Read once per failed switch that
 * had a message to keep, never on a timer.
 */
export function transcriptActivity(
  transcripts: Pick<TranscriptService, 'page'>,
): ConversationActivityReader {
  return (sessionId, since) =>
    boundedLastTurn(async (): Promise<ConversationActivity> => {
      const page = await transcripts.page(sessionId, { limit: LAST_TURN_ENTRIES });
      return page.pending ? 'unknown' : activitySince(page.entries, since);
    });
}
