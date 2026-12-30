import { describe, expect, it } from 'vitest';
import {
  PEER_ROUTE_ERRORS,
  PEER_START_FEATURE,
  PROTOCOL_VERSION,
  peerChatSchema,
  peerStartRequestSchema,
  peerStartResponseSchema,
  sessionPeerSchema,
  sessionPeersResponseSchema,
  sessionSchema,
  supportsApplicationFeature,
  transcriptEventSchema,
  transcriptPageQuerySchema,
  historyConversationPageQuerySchema,
} from '../src/index.js';

/**
 * The start shapes of the agent peer routes (application 28.108, peer agents
 * X12). A start body is strict and carries no permission field: the skip
 * choice is the target account's own, never the caller's (roadmap 3.7, D4).
 */
const chat = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

describe('agent peer start shapes (28.108)', () => {
  it('arrives in application 28.108', () => {
    expect(PEER_START_FEATURE).toEqual({ major: 28, minor: 108 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_START_FEATURE)).toBe(true);
  });

  it('fills the defaults of a start body', () => {
    expect(peerStartRequestSchema.parse({ request_id: 'r1', account: 'work' })).toEqual({
      request_id: 'r1',
      account: 'work',
      access: 'read',
      lifetime: 'caller',
    });
    const full = {
      request_id: 'a-1_b',
      account: '12',
      model: 'sonnet',
      effort: 'high',
      effort_optional: true,
      mode: 'headless',
      title: 'Review the parser',
      access: 'write',
      lifetime: 'independent',
      pattern: 'consult',
    };
    expect(peerStartRequestSchema.parse(full)).toEqual(full);
  });

  it('refuses any permission field and any unknown key', () => {
    const base = { request_id: 'r1', account: 'work' };
    for (const extra of [
      { skip_permissions: true },
      { skip_permissions: false },
      { permission_mode: 'bypassPermissions' },
      { dangerously_skip_permissions: true },
      { prompt: 'hello' },
    ])
      expect(peerStartRequestSchema.safeParse({ ...base, ...extra }).success).toBe(false);
  });

  it('refuses a malformed request id, title, access or lifetime', () => {
    const base = { request_id: 'r1', account: 'work' };
    for (const bad of [
      { request_id: '' },
      { request_id: '-leading' },
      { request_id: 'a'.repeat(129) },
      { request_id: 'has space' },
      { account: '' },
      { account: 'x'.repeat(201) },
      { title: '' },
      { title: 'two\nlines' },
      { title: 'x'.repeat(201) },
      { access: 'admin' },
      { lifetime: 'one_shot' },
      { pattern: 'delegate' },
      { mode: 'batch' },
      { effort: 'turbo' },
    ])
      expect(
        peerStartRequestSchema.safeParse({ ...base, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
  });

  it('pins the start reply', () => {
    const reply = {
      chat_id: chat,
      title: 'Review',
      account: 'work',
      account_id: 3,
      provider: 'claude-code',
      model: null,
      effort: null,
      mode: 'interactive',
      access: 'read',
      lifetime: 'caller',
      depth: 1,
      status: 'starting',
    };
    expect(peerStartResponseSchema.parse(reply)).toEqual(reply);
    expect(() => peerStartResponseSchema.parse({ ...reply, skip_permissions: true })).toThrow();
  });

  it('names a status for every start refusal', () => {
    const expected = {
      request_conflict: 409,
      account_unavailable: 409,
      account_logged_out: 409,
      account_peer_off: 409,
      account_limited: 409,
      effort_unsupported: 400,
      launch_options_unsupported: 400,
      folder_trust_required: 409,
      peer_not_askable: 409,
      depth_exceeded: 409,
      children_exceeded: 409,
      profile_peers_exceeded: 409,
      worktree_writer_busy: 409,
      budget_exhausted: 429,
      start_rate_exceeded: 429,
      start_failed: 409,
      model_refused: 409,
    } as const;
    for (const [code, status] of Object.entries(expected))
      expect(PEER_ROUTE_ERRORS[code as keyof typeof PEER_ROUTE_ERRORS]?.status, code).toBe(status);
  });

  it('adds an optional peer object to a session', () => {
    const peer = {
      caller_session_id: other,
      root_session_id: other,
      depth: 1,
      pattern: 'review',
      access: 'read',
      lifetime: 'caller',
      owner_took_over: false,
    };
    expect(sessionPeerSchema.parse(peer)).toEqual(peer);
    expect(sessionPeerSchema.parse({ ...peer, caller_session_id: null, pattern: 'move' })).toEqual({
      ...peer,
      caller_session_id: null,
      pattern: 'move',
    });
    expect(sessionSchema.shape.peer.safeParse(undefined).success).toBe(true);
    expect(sessionSchema.shape.peer.safeParse(null).success).toBe(true);
  });

  it('lists a chat’s children for its owner', () => {
    const entry = {
      chat_id: chat,
      title: null,
      account: 'work',
      account_id: 3,
      provider: 'claude-code',
      model: null,
      effort: null,
      status: 'running',
      access: 'write',
      lifetime: 'caller',
      open_ask: null,
      last_report_at: null,
      owner_took_over: false,
    };
    expect(peerChatSchema.parse(entry)).toEqual(entry);
    expect(sessionPeersResponseSchema.parse({ chats: [entry], more: false })).toEqual({
      chats: [entry],
      more: false,
    });
  });

  it('sends the peer markers only to a page query that asks for them', () => {
    expect(transcriptPageQuerySchema.parse({ peers: '1' })).toEqual({ peers: '1' });
    expect(transcriptPageQuerySchema.safeParse({ peers: '0' }).success).toBe(false);
    expect(historyConversationPageQuerySchema.safeParse({ peers: '1' }).success).toBe(false);
    const at = '2026-12-22T10:00:00.000Z';
    for (const marker of [
      { id: 1, at, marker: 'peer_started', title: 'Review', provider: 'codex', account: 'work' },
      { id: 2, at, marker: 'peer_started', title: null, provider: null, account: null },
      { id: 3, at, marker: 'peer_started_by', caller_title: 'Main chat' },
      { id: 4, at, marker: 'peer_started_by', caller_title: null },
    ])
      expect(transcriptEventSchema.parse(marker)).toEqual(marker);
  });
});
