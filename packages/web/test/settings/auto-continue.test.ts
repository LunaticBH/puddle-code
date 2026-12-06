import { describe, expect, it } from 'vitest';
import { supportsAutoContinue } from '../../src/features/settings/sections/auto-continue';

/**
 * A daemon older than application 28.43 keeps autoContinue as an unknown key
 * and never switches, so the Settings controls must not appear for it.
 */
describe('auto-continue support', () => {
  it('is offered from application 28.43', () => {
    expect(supportsAutoContinue({ major: 28, minor: 43 })).toBe(true);
    expect(supportsAutoContinue({ major: 28, minor: 44 })).toBe(true);
  });

  it('is not offered to an older host or before the version is known', () => {
    expect(supportsAutoContinue({ major: 28, minor: 42 })).toBe(false);
    expect(supportsAutoContinue(undefined)).toBe(false);
    expect(supportsAutoContinue(null)).toBe(false);
  });
});
