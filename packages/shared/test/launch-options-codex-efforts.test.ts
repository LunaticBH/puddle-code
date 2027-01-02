import { describe, expect, it } from 'vitest';
import {
  AGENT_EFFORTS,
  CODEX_EFFORTS_FEATURE,
  agentLaunchOptionsSchema,
  agentSettingsRequestSchema,
  createSessionRequestSchema,
  effortsFor,
  FORK_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
} from '../src/index.js';

/**
 * Codex effort levels (fork 113, peer agents X4): `ultra` and
 * `persistent` join the shared efforts, after the five Claude Code lists, so
 * every earlier level keeps its place in the shared order.
 */
describe('Codex effort levels (fork 113)', () => {
  it('is served from fork protocol 113 on', () => {
    expect(CODEX_EFFORTS_FEATURE).toEqual({ fork: 113 });
    expect(PROTOCOL_VERSION.major).toBe(28);
    expect(FORK_PROTOCOL_VERSION).toBeGreaterThanOrEqual(113);
  });

  it('adds ultra and persistent after the earlier five', () => {
    expect(AGENT_EFFORTS).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
  });

  it('takes both on create, on agent-settings and in a catalogue', () => {
    const base = { project_id: 'a1b2c3d4e5', account_id: 1 };
    for (const effort of ['ultra', 'persistent'] as const) {
      expect(createSessionRequestSchema.parse({ ...base, effort }).effort).toBe(effort);
      expect(agentSettingsRequestSchema.parse({ model: null, effort }).effort).toBe(effort);
    }
    const catalogue = agentLaunchOptionsSchema.parse({
      models: [{ value: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['high', 'persistent'] }],
      efforts: ['low', 'high'],
    });
    expect(effortsFor(catalogue, null)).toEqual(['low', 'high', 'persistent']);
    expect(createSessionRequestSchema.safeParse({ ...base, effort: 'minimal' }).success).toBe(
      false,
    );
  });
});
