import { describe, expect, it } from 'vitest';
import {
  PEER_ASK_REASONS,
  PEER_ASK_REASONS_FEATURE,
  PEER_ASK_STATUSES,
  PEER_ASKS_FEATURE,
  PEER_ASK_LIMITS,
  PEER_ROUTE_ERRORS,
  PROTOCOL_VERSION,
  peerAckRequestSchema,
  peerAckResponseSchema,
  peerAskReasonSchema,
  peerAskRecordSchema,
  peerAskRequestSchema,
  peerAsksQuerySchema,
  peerAsksResponseSchema,
  peerAskWaitQuerySchema,
  peerCancelRequestSchema,
  peerCancelResponseSchema,
  peerObserveResponseSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/**
 * The ask shapes of the agent peer routes (application 28.99, peer agents
 * X13). The helper sends fixed bodies (helper 1), so every body here is
 * strict and the ack body is empty.
 */
const ask = '00000000-0000-4000-8000-000000000001';
const chat = '00000000-0000-4000-8000-000000000002';

const record = {
  ask_id: ask,
  request_id: 'r1',
  chat_id: chat,
  title: null,
  account: 'work',
  provider: 'claude',
  status: 'running',
  created_at: '2026-12-22T10:00:00.000Z',
  deadline_at: '2026-12-22T10:30:00.000Z',
  settled_at: null,
  error: null,
  reply_bytes: null,
};

describe('agent peer ask shapes (28.99)', () => {
  it('arrives in application 28.99', () => {
    expect(PEER_ASKS_FEATURE).toEqual({ major: 28, minor: 99 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_ASKS_FEATURE)).toBe(true);
  });

  it('names every status of roadmap 3.11', () => {
    expect([...PEER_ASK_STATUSES].sort()).toEqual(
      [
        'awaiting_ready',
        'running',
        'waiting_owner',
        'completed',
        'failed',
        'cancelled',
        'interrupted',
        'owner_answered',
        'owner_took_over',
        'deadline',
        'limited',
        'child_not_ready',
        'not_sent',
        'unknown',
      ].sort(),
    );
  });

  it('takes a strict ask body with an optional deadline of at least a minute', () => {
    expect(peerAskRequestSchema.parse({ request_id: 'r1', prompt: 'hi' })).toEqual({
      request_id: 'r1',
      prompt: 'hi',
    });
    expect(
      peerAskRequestSchema.safeParse({ request_id: 'r1', prompt: 'hi', deadline_seconds: 86_400 })
        .success,
    ).toBe(true);
    for (const bad of [
      { request_id: 'r1', prompt: '' },
      { request_id: 'r1', prompt: 'hi', deadline_seconds: 59 },
      { request_id: 'r1', prompt: 'hi', deadline_seconds: 1.5 },
      { request_id: 'r1', prompt: 'hi', skip_permissions: true },
      { request_id: '-bad', prompt: 'hi' },
    ])
      expect(peerAskRequestSchema.safeParse(bad).success).toBe(false);
    expect(PEER_ASK_LIMITS.promptBytes).toBe(61_440);
    expect(PEER_ASK_LIMITS.defaultDeadlineSeconds).toBe(1_800);
    expect(PEER_ASK_LIMITS.waitDefaultSeconds).toBe(45);
  });

  it('reads a wait of whole seconds and an open filter', () => {
    expect(peerAskWaitQuerySchema.parse({ wait: '45' })).toEqual({ wait: '45' });
    expect(peerAskWaitQuerySchema.parse({})).toEqual({});
    expect(peerAskWaitQuerySchema.safeParse({ wait: '1.5' }).success).toBe(false);
    expect(peerAskWaitQuerySchema.safeParse({ wait: '9999' }).success).toBe(false);
    expect(peerAsksQuerySchema.parse({ open: '1' })).toEqual({ open: '1' });
    expect(peerAsksQuerySchema.safeParse({ open: 'yes' }).success).toBe(false);
  });

  it('carries a reply only on a completed record', () => {
    expect(peerAskRecordSchema.parse(record)).toEqual(record);
    expect(
      peerAskRecordSchema.safeParse({
        ...record,
        status: 'completed',
        reply: 'done',
        reply_bytes: 4,
      }).success,
    ).toBe(true);
    expect(peerAskRecordSchema.safeParse({ ...record, reply: 'early' }).success).toBe(false);
    expect(peerAskRecordSchema.safeParse({ ...record, prompt: 'leak' }).success).toBe(false);
    expect(peerAsksResponseSchema.parse({ asks: [record] }).asks).toHaveLength(1);
    expect(peerAsksResponseSchema.safeParse({ asks: Array(51).fill(record) }).success).toBe(false);
  });

  it('takes an empty ack and a cancel with a request id', () => {
    expect(peerAckRequestSchema.parse({})).toEqual({});
    expect(peerAckRequestSchema.safeParse({ request_id: 'r1' }).success).toBe(false);
    expect(peerAckResponseSchema.parse({ ask_id: ask, acknowledged: true })).toBeTruthy();
    expect(peerCancelRequestSchema.parse({ request_id: 'r1-cancel' })).toEqual({
      request_id: 'r1-cancel',
    });
    for (const outcome of ['cancel_sent', 'already_settled', 'cancelled_unsent'])
      expect(peerCancelResponseSchema.parse({ ask_id: ask, outcome }).outcome).toBe(outcome);
  });

  it('observes a start, an ask and a cancel by request id', () => {
    expect(
      peerObserveResponseSchema.parse({ request_id: 's1', kind: 'start', chat_id: chat }).kind,
    ).toBe('start');
    expect(
      peerObserveResponseSchema.parse({ request_id: 'r1', kind: 'ask', ask: record }),
    ).toBeTruthy();
    expect(
      peerObserveResponseSchema.parse({
        request_id: 'c1',
        kind: 'cancel',
        ask_id: ask,
        outcome: 'cancel_sent',
      }),
    ).toBeTruthy();
  });

  it('answers each new code with a fixed status', () => {
    expect(PEER_ROUTE_ERRORS.unknown_ask.status).toBe(404);
    expect(PEER_ROUTE_ERRORS.unknown_request.status).toBe(404);
    expect(PEER_ROUTE_ERRORS.unknown_ask.message).toBe(PEER_ROUTE_ERRORS.unknown_ask.message);
    for (const code of [
      'peer_busy',
      'asks_exceeded',
      'peer_off',
      'owner_took_over',
      'results_full',
      'waiting_owner',
      'uncertain',
    ] as const)
      expect(PEER_ROUTE_ERRORS[code].status).toBe(409);
    expect(PEER_ROUTE_ERRORS.prompt_too_large.status).toBe(413);
    expect(PEER_ROUTE_ERRORS.prompt_control_bytes.status).toBe(400);
    expect(PEER_ROUTE_ERRORS.deadline_too_long.status).toBe(400);
  });
});

describe('a reason with every failed ask (28.102, peer agents X38)', () => {
  it('arrives in application 28.102', () => {
    expect(PEER_ASK_REASONS_FEATURE).toEqual({ major: 28, minor: 102 });
    expect(PROTOCOL_VERSION).toEqual({ major: 28, minor: 102 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_ASK_REASONS_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 101 }, PEER_ASK_REASONS_FEATURE)).toBe(
      false,
    );
  });

  it('names the closed list of D31', () => {
    expect([...PEER_ASK_REASONS]).toEqual([
      'prompt_replaced',
      'input_interrupted',
      'not_acknowledged',
      'agent_ended',
      'conversation_changed',
      'control_lost',
      'no_reply',
      'reply_too_large',
      'capacity',
      'not_ready',
      'agent_failed',
      'cancelled',
      'other',
    ]);
  });

  it('reads each reason on a record, and an absent or null one', () => {
    for (const reason of PEER_ASK_REASONS) {
      expect(peerAskReasonSchema.parse(reason)).toBe(reason);
      const failed = { ...record, status: 'failed', error: 'turn_failed', reason };
      expect(peerAskRecordSchema.parse(failed)).toEqual(failed);
    }
    expect(peerAskRecordSchema.parse(record)).toEqual(record);
    expect(peerAskRecordSchema.parse({ ...record, reason: null })).toEqual({
      ...record,
      reason: null,
    });
  });

  it('refuses free text and an unknown code', () => {
    for (const reason of [
      'Another prompt replaced the automated turn',
      'Human or native input interrupted the automated turn',
      'unknown_reason',
      'Other',
      '',
      7,
    ]) {
      expect(peerAskReasonSchema.safeParse(reason).success).toBe(false);
      expect(peerAskRecordSchema.safeParse({ ...record, status: 'failed', reason }).success).toBe(
        false,
      );
    }
  });
});
