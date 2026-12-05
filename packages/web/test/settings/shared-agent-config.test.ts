import { describe, expect, it } from 'vitest';
import { supportsSharedAgentConfig } from '../../src/features/settings/sections/shared-agent-config';

/**
 * A daemon older than application 28.38 stores sharedAgentConfig as an
 * unknown key and acts on nothing, so the Settings switch must not appear
 * for it: the user would see the setting on with no effect.
 */
describe('shared agent config support', () => {
  it('is offered from application 28.38', () => {
    expect(supportsSharedAgentConfig({ major: 28, minor: 38 })).toBe(true);
    expect(supportsSharedAgentConfig({ major: 28, minor: 39 })).toBe(true);
  });

  it('is not offered to an older host or before the version is known', () => {
    expect(supportsSharedAgentConfig({ major: 28, minor: 37 })).toBe(false);
    expect(supportsSharedAgentConfig({ major: 27, minor: 99 })).toBe(false);
    expect(supportsSharedAgentConfig(undefined)).toBe(false);
    expect(supportsSharedAgentConfig(null)).toBe(false);
  });
});
