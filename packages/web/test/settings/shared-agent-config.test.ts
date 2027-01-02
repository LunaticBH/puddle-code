import { describe, expect, it } from 'vitest';
import { supportsSharedAgentConfig } from '../../src/features/settings/sections/shared-agent-config';

import { forkPeer } from '../../../shared/test/helpers/version';
/**
 * A daemon older than fork 48 stores sharedAgentConfig as an
 * unknown key and acts on nothing, so the Settings switch must not appear
 * for it: the user would see the setting on with no effect.
 */
describe('shared agent config support', () => {
  it('is offered from fork 48', () => {
    expect(supportsSharedAgentConfig(forkPeer(48))).toBe(true);
    expect(supportsSharedAgentConfig(forkPeer(49))).toBe(true);
  });

  it('is not offered to an older host or before the version is known', () => {
    expect(supportsSharedAgentConfig(forkPeer(47))).toBe(false);
    expect(supportsSharedAgentConfig({ major: 27, minor: 99 })).toBe(false);
    expect(supportsSharedAgentConfig(undefined)).toBe(false);
    expect(supportsSharedAgentConfig(null)).toBe(false);
  });
});
