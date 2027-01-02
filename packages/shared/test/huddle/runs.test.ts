import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  HUDDLE_RUNS_FEATURE,
  huddleRunsSchema,
  supportsForkFeature,
  SELF_PROTOCOL,
} from '../../src/index.js';

import { forkPeer } from '../helpers/version.js';
describe('latest huddle run read (fork 103)', () => {
  it('declares the application minor that adds the route', () => {
    expect(HUDDLE_RUNS_FEATURE).toEqual({ fork: 103 });
    expect(supportsForkFeature(SELF_PROTOCOL, HUDDLE_RUNS_FEATURE)).toBe(true);
    expect(supportsForkFeature(forkPeer(102), HUDDLE_RUNS_FEATURE)).toBe(false);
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
