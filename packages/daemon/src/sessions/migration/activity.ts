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

/**
 * Whether an entry shows the conversation moved on: a prompt, an assistant
 * reply, a tool call, a tool result that was not cut short, or a command
 * (account switching K26.23). Markers, errors, notices, recaps and records
 * this build does not project do not: an agent may write them while it stops.
 */
export function movedOn(entry: TranscriptEntry): boolean {
  switch (entry.kind) {
    case 'message':
    case 'tool_call':
    case 'command':
      return true;
    case 'tool_result':
      return !entry.interrupted;
    default:
      return false;
  }
}

/**
 * The decision on a page of entries. Records without a time say nothing.
 * `counts` names the entries that are activity. Any other dated entry still
 * shows that the page could be read.
 */
export function activitySince(
  entries: readonly TranscriptEntry[],
  since: number,
  counts: (entry: TranscriptEntry) => boolean = () => true,
): ConversationActivity {
  let dated = false;
  for (const entry of entries) {
    const at = entry.at === null ? Number.NaN : Date.parse(entry.at);
    if (Number.isNaN(at)) continue;
    if (at >= since && counts(entry)) return 'new';
    dated = true;
  }
  return dated ? 'none' : 'unknown';
}

/**
 * The newest transcript page of at most `LAST_TURN_ENTRIES` entries, read in
 * one of the transcript service's bounded slots and within the same bounded
 * wait as the last turn (`boundedLastTurn`). Read once per failed switch that
 * had a message to keep, never on a timer. With `turns`, only entries that
 * show the conversation moved on count (`movedOn`), as the boot check of a
 * switch a restart cut off reads (K26.23).
 */
export function transcriptActivity(
  transcripts: Pick<TranscriptService, 'page'>,
  options: { turns?: boolean } = {},
): ConversationActivityReader {
  const counts = options.turns ? movedOn : undefined;
  return (sessionId, since) =>
    boundedLastTurn(async (): Promise<ConversationActivity> => {
      const page = await transcripts.page(sessionId, { limit: LAST_TURN_ENTRIES });
      return page.pending ? 'unknown' : activitySince(page.entries, since, counts);
    });
}
