import { describe, expect, it } from 'vitest';
import { RuntimeLimitState } from '../../../src/runtime/state/limit.js';

describe('runtime limit condition', () => {
  it('holds one replaceable condition for the segment it was observed in', () => {
    const changes: unknown[] = [];
    const limits = new RuntimeLimitState((limit) => changes.push(limit));
    expect(limits.get()).toBeNull();
    limits.reached('segment-a', 'screen');
    const first = limits.get();
    expect(first).toMatchObject({ segment_id: 'segment-a', source: 'screen' });
    expect(Date.parse(first!.observed_at)).not.toBeNaN();
    expect(changes).toEqual([first]);

    // The same evidence again is not a new condition.
    limits.reached('segment-a', 'screen');
    expect(changes).toHaveLength(1);

    // Stronger evidence replaces it with a new identity, so a consumer that
    // skipped the screen condition still sees the hook one.
    limits.reached('segment-a', 'hook');
    const upgraded = limits.get();
    expect(upgraded).toMatchObject({ segment_id: 'segment-a', source: 'hook' });
    expect(upgraded!.id).not.toBe(first!.id);
    expect(changes).toHaveLength(2);

    // Weaker evidence never downgrades it.
    limits.reached('segment-a', 'screen');
    expect(limits.get()).toEqual(upgraded);
    expect(changes).toHaveLength(2);

    limits.clear();
    expect(limits.get()).toBeNull();
    expect(changes).toEqual([first, upgraded, null]);
    limits.clear();
    expect(changes).toHaveLength(3);
  });

  it('gives a limit in another segment its own condition', () => {
    const limits = new RuntimeLimitState(() => undefined);
    limits.reached('segment-a', 'hook');
    const first = limits.get();
    limits.reached('segment-b', 'screen');
    expect(limits.get()).toMatchObject({ segment_id: 'segment-b', source: 'screen' });
    expect(limits.get()!.id).not.toBe(first!.id);
  });

  it('returns copies that callers cannot change', () => {
    const limits = new RuntimeLimitState(() => undefined);
    limits.reached('segment-a', 'hook');
    const copy = limits.get()!;
    copy.source = 'screen';
    expect(limits.get()!.source).toBe('hook');
  });
});
