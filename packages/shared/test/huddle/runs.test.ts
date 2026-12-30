import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  HUDDLE_RUNS_FEATURE,
  PROTOCOL_VERSION,
  huddleRunsSchema,
  supportsApplicationFeature,
} from '../../src/index.js';

describe('latest huddle run read (28.103)', () => {
  it('declares the application minor that adds the route', () => {
    expect(HUDDLE_RUNS_FEATURE).toEqual({ major: 28, minor: 103 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HUDDLE_RUNS_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 102 }, HUDDLE_RUNS_FEATURE)).toBe(false);
  });

  it('reads the latest run chat or null', () => {
    const id = randomUUID();
    expect(huddleRunsSchema.parse({ latest: { session_id: id } })).toEqual({
      latest: { session_id: id },
    });
    expect(huddleRunsSchema.parse({ latest: null })).toEqual({ latest: null });
  });

  it('refuses a missing latest, another id form and extra keys', () => {
    for (const value of [
      {},
      { latest: { session_id: 'not-a-session' } },
      { latest: { session_id: randomUUID(), runtime_id: randomUUID() } },
      { latest: null, runs: [] },
    ])
      expect(huddleRunsSchema.safeParse(value).success).toBe(false);
  });
});
