import { describe, expect, it, vi } from 'vitest';
import type { TranscriptTail } from '@puddle/shared';
import {
  LIMIT_MODEL_SLACK_MS,
  limitModelOf,
  transcriptLimitModel,
} from '../../../src/sessions/migration/limit-model.js';
import { LAST_TURN_WAIT_MS } from '../../../src/sessions/migration/last-turn.js';

/**
 * Which model a usage limit was for (K19), read from the newest transcript
 * page's tail: the agent's adapter names it on the limit's error entry, and
 * this reader stays agent neutral.
 */

const OBSERVED = '2026-12-11T10:00:10.000Z';
const observed = Date.parse(OBSERVED);

const tail = (lastError: TranscriptTail['last_error']): TranscriptTail => ({
  last_kind: 'error',
  last_at: null,
  open_tools: [],
  last_error: lastError,
});

const limit = (at: string | null, limit_model?: string) => ({
  error: 'rate_limit' as const,
  resets_at: null,
  at,
  ...(limit_model ? { limit_model } : {}),
});

describe('limitModelOf', () => {
  it('names the model of the newest usage limit near the observation', () => {
    expect(limitModelOf(tail(limit('2026-12-11T10:00:06.000Z', 'Fable')), observed)).toBe('Fable');
    // A record dated a little after the owner saw the limit is the same limit.
    expect(limitModelOf(tail(limit('2026-12-11T10:00:30.000Z', 'Fable')), observed)).toBe('Fable');
  });

  it('names none for an older limit, an undated one, another error or no model', () => {
    const old = new Date(observed - LIMIT_MODEL_SLACK_MS - 1).toISOString();
    expect(limitModelOf(tail(limit(old, 'Fable')), observed)).toBeNull();
    expect(limitModelOf(tail(limit(null, 'Fable')), observed)).toBeNull();
    expect(limitModelOf(tail(limit('2026-12-11T10:00:06.000Z')), observed)).toBeNull();
    expect(
      limitModelOf(
        tail({ ...limit('2026-12-11T10:00:06.000Z', 'Fable'), error: 'server_error' }),
        observed,
      ),
    ).toBeNull();
    expect(limitModelOf(tail(null), observed)).toBeNull();
    expect(limitModelOf(null, observed)).toBeNull();
    expect(limitModelOf(tail(limit('2026-12-11T10:00:06.000Z', 'Fable')), Number.NaN)).toBeNull();
  });
});

describe('transcriptLimitModel', () => {
  const page = (value: { pending?: boolean; tail: TranscriptTail | null }) => ({
    entries: [],
    pending: value.pending ?? false,
    tail: value.tail,
  });

  it('reads one newest page and names the model', async () => {
    const read = vi.fn(async () =>
      page({ tail: tail(limit('2026-12-11T10:00:06.000Z', 'Fable')) }),
    );
    const reader = transcriptLimitModel({ page: read as never });
    await expect(reader('s1', OBSERVED)).resolves.toBe('Fable');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('s1', { limit: 16 });
  });

  it('names none for a page waiting on a line, a failed read and a slow one', async () => {
    const pending = transcriptLimitModel({
      page: (async () =>
        page({ pending: true, tail: tail(limit('2026-12-11T10:00:06.000Z', 'Fable')) })) as never,
    });
    await expect(pending('s1', OBSERVED)).resolves.toBeNull();
    const failing = transcriptLimitModel({
      page: (async () => {
        throw new Error('gone');
      }) as never,
    });
    await expect(failing('s1', OBSERVED)).resolves.toBeNull();

    // The read is bounded like the last turn's: no answer within the wait names none.
    let fire = () => {};
    const timers = {
      setTimeout: (callback: () => void, ms: number) => {
        expect(ms).toBe(LAST_TURN_WAIT_MS);
        fire = callback;
        return 1;
      },
      clearTimeout: () => {},
    };
    const slow = transcriptLimitModel({ page: (() => new Promise(() => {})) as never }, timers);
    const answer = slow('s1', OBSERVED);
    fire();
    await expect(answer).resolves.toBeNull();
  });
});
