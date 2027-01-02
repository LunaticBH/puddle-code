import { describe, expect, it } from 'vitest';
import { supportsAutoContinue } from '../../src/features/settings/sections/auto-continue';

import { forkPeer } from '../../../shared/test/helpers/version';
/**
 * A daemon older than fork 53 keeps autoContinue as an unknown key
 * and never switches, so the Settings controls must not appear for it.
 */
describe('auto-continue support', () => {
  it('is offered from fork 53', () => {
    expect(supportsAutoContinue(forkPeer(53))).toBe(true);
    expect(supportsAutoContinue(forkPeer(54))).toBe(true);
  });

  it('is not offered to an older host or before the version is known', () => {
    expect(supportsAutoContinue(forkPeer(52))).toBe(false);
    expect(supportsAutoContinue(undefined)).toBe(false);
    expect(supportsAutoContinue(null)).toBe(false);
  });
});
