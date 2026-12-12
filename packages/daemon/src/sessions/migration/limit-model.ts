import { LAST_TURN_ENTRIES, type TranscriptTail } from '@puddle/shared';
import type { TranscriptService } from '../transcript/service.js';
import { boundedLastTurn } from './last-turn.js';

/**
 * Which model a usage limit was for (K19, SPEC §5): the `limit_model` the
 * agent's adapter put on the limit's error entry, read from the newest
 * transcript page's tail. Agent neutral: only the adapter reads the text.
 * Automatic continue reads it once per limit it decides, to name the limit in
 * its notice and to check the stored model against it, never on a timer.
 */

/**
 * How far before the owner's observation the error entry may be dated and
 * still be the same limit. The owner and the transcript see it within seconds.
 */
export const LIMIT_MODEL_SLACK_MS = 5 * 60_000;

export type LimitModelReader = (sessionId: string, observedAt: string) => Promise<string | null>;

/** The model of the tail's usage limit when it is the limit observed at `observedAt`. */
export function limitModelOf(tail: TranscriptTail | null, observedAt: number): string | null {
  const error = tail?.last_error;
  if (!error || error.error !== 'rate_limit' || !error.limit_model) return null;
  const at = error.at === null ? Number.NaN : Date.parse(error.at);
  if (!Number.isFinite(at) || !Number.isFinite(observedAt)) return null;
  return at >= observedAt - LIMIT_MODEL_SLACK_MS ? error.limit_model : null;
}

interface Timers {
  setTimeout(fire: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * The newest page of at most `LAST_TURN_ENTRIES` entries, read in one of the
 * transcript service's bounded slots and within the last turn's bounded wait
 * (`boundedLastTurn`). A page waiting on a line, a failed read and no answer in
 * time all name no model.
 */
export function transcriptLimitModel(
  transcripts: Pick<TranscriptService, 'page'>,
  timers?: Timers,
): LimitModelReader {
  return async (sessionId, observedAt) => {
    // Prefixed so no model name can read as the wait's own `unknown`.
    const answer = await boundedLastTurn(async (): Promise<string> => {
      const page = await transcripts.page(sessionId, { limit: LAST_TURN_ENTRIES });
      const model = page.pending ? null : limitModelOf(page.tail, Date.parse(observedAt));
      return model === null ? 'none' : `model:${model}`;
    }, timers);
    return answer.startsWith('model:') ? answer.slice('model:'.length) : null;
  };
}
