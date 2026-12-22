import { describe, expect, it } from 'vitest';
import {
  PROMPT_ANSWER_KEEPS_TURN,
  runtimeAgentCapabilities,
  runtimeAgentCapabilitiesSchema,
} from '../src/index.js';

// Peer agents X29: `promptAnswerKeepsTurn` in RUNTIME_AGENT_CAPABILITIES.json.
describe('promptAnswerKeepsTurn', () => {
  it('is written by this build and read back', () => {
    const written = runtimeAgentCapabilities('1.2.3', ['claude-code']);
    expect(PROMPT_ANSWER_KEEPS_TURN).toBe(1);
    expect(written.promptAnswerKeepsTurn).toBe(1);
    expect(runtimeAgentCapabilitiesSchema.parse(JSON.parse(JSON.stringify(written)))).toEqual(
      written,
    );
  });

  it('is optional, so a release from before it still reads', () => {
    const { promptAnswerKeepsTurn: _omitted, ...older } = runtimeAgentCapabilities('1.2.3');
    expect(runtimeAgentCapabilitiesSchema.parse(older).promptAnswerKeepsTurn).toBeUndefined();
  });

  it('accepts only the literal 1', () => {
    const base = runtimeAgentCapabilities('1.2.3');
    for (const promptAnswerKeepsTurn of [0, 2, true, '1', null])
      expect(
        runtimeAgentCapabilitiesSchema.safeParse({ ...base, promptAnswerKeepsTurn }).success,
      ).toBe(false);
  });
});
