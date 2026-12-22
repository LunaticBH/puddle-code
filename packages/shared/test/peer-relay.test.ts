import { describe, expect, it } from 'vitest';
import {
  PEER_HELPER_VERSION,
  PEER_RELAY_FEATURE,
  PEER_RELAY_LIMITS,
  PEER_REPORT_LIMITS,
  PEER_ROUTE_ERRORS,
  PEER_SERVED_HELPERS,
  PROTOCOL_VERSION,
  peerChatStatusResponseSchema,
  peerObserveResponseSchema,
  peerRelayRequestSchema,
  peerReportRequestSchema,
  peerReportResponseSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/**
 * The relay and report shapes of the agent peer routes (application 28.101,
 * peer agents X15). Helper 1 already sends both bodies, so the shapes are
 * exactly what it sends, and strict.
 */
const ask = '00000000-0000-4000-8000-000000000003';
const chat = '00000000-0000-4000-8000-000000000004';

const status = {
  chat_id: chat,
  title: 'Review',
  account: 'work',
  account_id: 1,
  provider: 'claude-code',
  model: null,
  effort: null,
  status: 'running',
  access: 'read',
  lifetime: 'caller',
  open_ask: null,
  last_report_at: '2026-12-22T10:00:00.000Z',
  owner_took_over: false,
};

describe('agent peer relay and report shapes (28.101)', () => {
  it('arrives in application 28.101 and serves helpers 1 and 2', () => {
    expect(PEER_RELAY_FEATURE).toEqual({ major: 28, minor: 101 });
    expect(supportsApplicationFeature({ major: 28, minor: 102 }, PEER_RELAY_FEATURE)).toBe(true);
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_RELAY_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 100 }, PEER_RELAY_FEATURE)).toBe(false);
    // Helper 2 is X15's. A later helper (X39's 3) keeps 1 and 2 served: a
    // chat that pinned either keeps working until it restarts.
    expect(PEER_HELPER_VERSION).toBeGreaterThanOrEqual(2);
    expect(PEER_SERVED_HELPERS).toEqual(expect.arrayContaining([1, 2]));
  });

  it('reads the relay body helper 1 sends, and nothing else', () => {
    const body = { request_id: 'r1', ask_id: ask, chat_id: chat, instruction: 'Check it.' };
    expect(peerRelayRequestSchema.parse(body)).toEqual(body);
    expect(peerRelayRequestSchema.parse({ ...body, deadline_seconds: 600 })).toMatchObject({
      deadline_seconds: 600,
    });
    expect(peerRelayRequestSchema.safeParse({ ...body, reply: 'x' }).success).toBe(false);
    expect(peerRelayRequestSchema.safeParse({ ...body, instruction: '' }).success).toBe(false);
    expect(peerRelayRequestSchema.safeParse({ ...body, ask_id: 'a_1' }).success).toBe(false);
    expect(peerRelayRequestSchema.safeParse({ ...body, deadline_seconds: 59 }).success).toBe(false);
    expect(PEER_RELAY_LIMITS.relayBytes).toBe(56 * 1024);
  });

  it('reads the report body and answers with its size and time only', () => {
    expect(peerReportRequestSchema.parse({ request_id: 'r2', text: 'Half done.' })).toEqual({
      request_id: 'r2',
      text: 'Half done.',
    });
    expect(peerReportRequestSchema.safeParse({ request_id: 'r2', text: '' }).success).toBe(false);
    expect(
      peerReportRequestSchema.safeParse({ request_id: 'r2', text: 'x', chat_id: chat }).success,
    ).toBe(false);
    const answer = {
      chat_id: chat,
      reported: true,
      report_bytes: 10,
      reported_at: '2026-12-22T10:00:00.000Z',
    };
    expect(peerReportResponseSchema.parse(answer)).toEqual(answer);
    expect(peerReportResponseSchema.safeParse({ ...answer, text: 'Half done.' }).success).toBe(
      false,
    );
    expect(PEER_REPORT_LIMITS.reportBytes).toBe(16 * 1024);
  });

  it('shows the last report in status, and a status without one as before', () => {
    expect(peerChatStatusResponseSchema.parse(status)).toEqual(status);
    expect(peerChatStatusResponseSchema.parse({ ...status, report: 'Half done.' })).toMatchObject({
      report: 'Half done.',
    });
  });

  it('observes a report request id', () => {
    const report = {
      chat_id: chat,
      reported: true,
      report_bytes: 4,
      reported_at: '2026-12-22T10:00:00.000Z',
    };
    expect(
      peerObserveResponseSchema.parse({ request_id: 'r3', kind: 'report', report }),
    ).toMatchObject({ kind: 'report', report });
  });

  it('gives the new refusals a status and plain copy', () => {
    expect(PEER_ROUTE_ERRORS.reply_too_large.status).toBe(413);
    expect(PEER_ROUTE_ERRORS.report_too_large.status).toBe(413);
    expect(PEER_ROUTE_ERRORS.reply_unavailable.status).toBe(409);
    for (const code of ['reply_too_large', 'report_too_large', 'reply_unavailable'] as const)
      expect(PEER_ROUTE_ERRORS[code].message).not.toMatch(/\u2014|;/);
  });
});
