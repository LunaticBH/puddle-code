import { describe, expect, it } from 'vitest';
import { launchMatchesPlacement } from '../../../src/runtime/lifecycle/launcher.js';

/**
 * A launch names the conversation its placement holds (K22: or, for a new
 * conversation in place of one that could not resume, the ref it replaces).
 */
describe('launchMatchesPlacement', () => {
  it('accepts the stored ref as the resume or initial ref', () => {
    expect(launchMatchesPlacement({ resume_ref: 'a' }, 'a')).toBe(true);
    expect(launchMatchesPlacement({ initial_ref: 'a' }, 'a')).toBe(true);
    expect(launchMatchesPlacement(undefined, null)).toBe(true);
    expect(launchMatchesPlacement({ initial_ref: 'b' }, 'a')).toBe(false);
    expect(launchMatchesPlacement({ resume_ref: 'b' }, 'a')).toBe(false);
  });

  it('accepts a new initial ref only in place of the exact stored ref', () => {
    expect(launchMatchesPlacement({ initial_ref: 'new' }, 'old', 'old')).toBe(true);
    expect(launchMatchesPlacement({ initial_ref: 'new' }, 'changed', 'old')).toBe(false);
    expect(launchMatchesPlacement({ initial_ref: 'new' }, null, 'old')).toBe(false);
    // A resume never replaces a ref.
    expect(launchMatchesPlacement({ resume_ref: 'new' }, 'old', 'old')).toBe(false);
    expect(launchMatchesPlacement(undefined, 'old', 'old')).toBe(false);
  });
});
