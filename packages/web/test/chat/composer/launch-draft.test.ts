import { describe, expect, it } from 'vitest';
import { takeLaunchDraft } from '../../../src/features/chat/composer/launch-draft';

describe('takeLaunchDraft', () => {
  it('moves a launch draft into an empty composer draft once', () => {
    const drafts = new Map([['s1', 'hello']]);
    expect(takeLaunchDraft(drafts, 's1', '')).toBe('hello');
    expect(drafts.has('s1')).toBe(false);
    // Taken: the terminal's insert bar has nothing left to offer.
    expect(takeLaunchDraft(drafts, 's1', '')).toBeNull();
  });

  it('keeps text the owner already typed and adds the launch draft after it', () => {
    const drafts = new Map([['s1', 'second']]);
    expect(takeLaunchDraft(drafts, 's1', 'first')).toBe('first\nsecond');
  });

  it('leaves other sessions and blank drafts alone', () => {
    const drafts = new Map([
      ['s1', 'mine'],
      ['s2', '   '],
    ]);
    expect(takeLaunchDraft(drafts, 's3', '')).toBeNull();
    expect(drafts.get('s1')).toBe('mine');
    expect(takeLaunchDraft(drafts, 's2', 'kept')).toBeNull();
    expect(drafts.has('s2')).toBe(false);
    expect(takeLaunchDraft(null, 's1', '')).toBeNull();
  });
});
