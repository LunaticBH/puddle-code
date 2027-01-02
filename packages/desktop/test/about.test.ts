import { expect, it } from 'vitest';
import { FORK_PROTOCOL_VERSION, PROTOCOL_VERSION } from '@puddle/shared';
import { aboutPanelOptions } from '../src/about.js';

// docs/roadmap/fork-protocol-counter.md D12: About shows the fork counter beside the protocol.
it('shows the application protocol and the fork counter in About', () => {
  const options = aboutPanelOptions('0.0.0-not-a-build-label');
  expect(options.version).toBe(
    `Protocol ${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor}, fork ${FORK_PROTOCOL_VERSION}`,
  );
  expect(options.applicationVersion).toEqual(expect.any(String));
  expect(options.applicationVersion.length).toBeGreaterThan(0);
});
