import { describe, expect, it } from 'vitest';
import { accountUsageSchema, PROTOCOL_VERSION, supportsApplicationFeature } from '../src/index.js';

/**
 * The account usage reply says how old each value is (protocol 28.56,
 * roadmap responsiveness L2), since the daemon answers from what it last read
 * and refreshes behind the reply.
 */
const base = {
  account_id: 1,
  logged_in: true,
  session_count: 2,
  active_session_count: 0,
  last_activity_at: null,
  agent_usage: null,
  live_usage: null,
  subscription: null,
};

describe('account usage ages (28.56)', () => {
  it('declares at least protocol 28.56', () => {
    expect(supportsApplicationFeature(PROTOCOL_VERSION, { major: 28, minor: 56 })).toBe(true);
  });

  it('carries the capture time of the windows and of the history totals', () => {
    const reply = {
      ...base,
      agent_usage: {
        input_tokens: 10,
        output_tokens: 2,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        message_count: 1,
      },
      agent_usage_at: '2026-12-08T10:00:00.000Z',
      subscription: {
        windows: [{ key: 'session', label: 'session', used_percentage: 20, resets: '4am' }],
        captured_at: '2026-12-08T09:58:00.000Z',
      },
      subscription_state: 'refreshing',
    };
    expect(accountUsageSchema.parse(reply)).toEqual(reply);
  });

  it('reads a reply from an older daemon, which has none of them', () => {
    const old = {
      ...base,
      subscription: {
        windows: [{ key: 'session', label: 'session', used_percentage: 20, resets: null }],
      },
    };
    const parsed = accountUsageSchema.parse(old);
    expect(parsed.subscription_state).toBeUndefined();
    expect(parsed.agent_usage_at).toBeUndefined();
    expect(parsed.subscription?.captured_at).toBeUndefined();
  });

  it('refuses a state it does not know and a capture time that is not a time', () => {
    expect(accountUsageSchema.safeParse({ ...base, subscription_state: 'stale' }).success).toBe(
      false,
    );
    expect(accountUsageSchema.safeParse({ ...base, agent_usage_at: 'yesterday' }).success).toBe(
      false,
    );
  });
});
