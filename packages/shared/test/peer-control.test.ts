import { describe, expect, it } from 'vitest';
import {
  PEER_CONTROL_FEATURE,
  PEER_STOP_OUTCOMES,
  PROTOCOL_VERSION,
  peerObserveResponseSchema,
  peerSetRequestSchema,
  peerSetResponseSchema,
  peerStopRequestSchema,
  peerStopResponseSchema,
  sessionPeersStopResponseSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/**
 * The set and stop shapes of the agent peer routes (application 28.110, peer
 * agents X14). The helper sends fixed bodies (helper 1), so every body is
 * strict.
 */
const chat = '00000000-0000-4000-8000-000000000002';

describe('agent peer set and stop shapes (28.110)', () => {
  it('arrives in application 28.110', () => {
    expect(PEER_CONTROL_FEATURE).toEqual({ major: 28, minor: 110 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_CONTROL_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 109 }, PEER_CONTROL_FEATURE)).toBe(false);
  });

  it('reads the helper’s set body and defaults apply to now', () => {
    expect(peerSetRequestSchema.parse({ request_id: 'r1', model: 'sonnet' })).toEqual({
      request_id: 'r1',
      model: 'sonnet',
      apply: 'now',
    });
    expect(
      peerSetRequestSchema.parse({
        request_id: 'r1',
        effort: 'high',
        effort_optional: true,
        apply: 'next',
      }).apply,
    ).toBe('next');
    for (const body of [
      { request_id: 'r1', apply: 'later' },
      { request_id: 'r1', effort: 'extreme' },
      { request_id: 'r1', model: 'two words' },
      { request_id: 'r1', skip_permissions: true },
      { model: 'sonnet' },
    ])
      expect(peerSetRequestSchema.safeParse(body).success).toBe(false);
  });

  it('answers a set with what was stored and whether it restarted', () => {
    const stored = {
      chat_id: chat,
      model: 'sonnet',
      effort: null,
      applied: 'next_launch',
      reason: 'peer_busy',
    };
    expect(peerSetResponseSchema.parse(stored)).toEqual(stored);
    expect(
      peerSetResponseSchema.safeParse({ ...stored, applied: 'restarted', reason: null }).success,
    ).toBe(true);
    expect(peerSetResponseSchema.safeParse({ ...stored, applied: 'soon' }).success).toBe(false);
  });

  it('reads a stop body and answers each chat with one outcome', () => {
    expect(peerStopRequestSchema.parse({ request_id: 'r1' })).toEqual({ request_id: 'r1' });
    expect(peerStopRequestSchema.safeParse({ request_id: 'r1', all: true }).success).toBe(false);
    expect([...PEER_STOP_OUTCOMES]).toEqual(['stopped', 'stop_sent', 'not_stopped']);
    const answer = { chats: [{ chat_id: chat, outcome: 'stop_sent' }] };
    expect(peerStopResponseSchema.parse(answer)).toEqual(answer);
    expect(sessionPeersStopResponseSchema.parse(answer)).toEqual(answer);
    expect(
      peerStopResponseSchema.safeParse({ chats: [{ chat_id: chat, outcome: 'gone' }] }).success,
    ).toBe(false);
  });

  it('observes a set or a stop by its request id', () => {
    expect(
      peerObserveResponseSchema.parse({
        request_id: 'r1',
        kind: 'set',
        set: { chat_id: chat, model: null, effort: 'low', applied: 'restarted', reason: null },
      }).kind,
    ).toBe('set');
    expect(
      peerObserveResponseSchema.parse({
        request_id: 'r2',
        kind: 'stop',
        chats: [{ chat_id: chat, outcome: 'stopped' }],
      }).kind,
    ).toBe('stop');
  });
});
