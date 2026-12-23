import { describe, expect, it } from 'vitest';
import {
  PEER_MOVE_FEATURE,
  PEER_ROUTE_ERRORS,
  PROTOCOL_VERSION,
  peerMoveCancelRequestSchema,
  peerMoveRequestSchema,
  peerMoveResponseSchema,
  peerObserveResponseSchema,
  supportsApplicationFeature,
  transcriptEventSchema,
  transcriptPageQuerySchema,
} from '../src/index.js';

/** Move (application 28.107, peer agents X16, roadmap 3.16). */
describe('move (28.107, peer agents X16)', () => {
  const id = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a10';
  const response = {
    scheduled: id,
    chat_id: id,
    kind: 'hand_over',
    account: 'work',
    account_id: 2,
    provider: 'codex',
    model: null,
    effort: null,
    take_children: false,
    stops_source: false,
    status: 'pending',
    new_chat_id: null,
    error: null,
  } as const;

  it('arrives in application 28.107', () => {
    expect(PEER_MOVE_FEATURE).toEqual({ major: 28, minor: 107 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_MOVE_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 106 }, PEER_MOVE_FEATURE)).toBe(false);
  });

  it('takes the helper body and nothing else, with no permission field', () => {
    const body = { request_id: 'm1', account: 'work', note: 'Carry on with the parser.' };
    expect(peerMoveRequestSchema.parse(body)).toEqual(body);
    expect(
      peerMoveRequestSchema.safeParse({ ...body, take_children: true, stop_source: true }).success,
    ).toBe(true);
    expect(peerMoveRequestSchema.safeParse({ ...body, skip_permissions: true }).success).toBe(
      false,
    );
    expect(peerMoveRequestSchema.safeParse({ ...body, note: '' }).success).toBe(false);
    expect(peerMoveRequestSchema.safeParse({ ...body, chat: 'not-a-chat' }).success).toBe(false);
  });

  it('answers the scheduled move, and observes it by request id', () => {
    expect(peerMoveResponseSchema.parse(response)).toEqual(response);
    expect(
      peerObserveResponseSchema.parse({ request_id: 'm1', kind: 'move', move: response }),
    ).toMatchObject({ kind: 'move' });
    expect(peerMoveCancelRequestSchema.safeParse({ move_id: id }).success).toBe(true);
  });

  it('parses the peer_move marker, asked for with peers=2 only', () => {
    const at = '2026-12-23T12:00:00.000Z';
    const markers = [
      {
        id: 1,
        at,
        marker: 'peer_move',
        move_id: id,
        move_kind: 'continue',
        status: 'pending',
        stops_source: true,
        account: 'work',
        error: null,
        new_chat_title: null,
      },
      {
        id: 2,
        at,
        marker: 'peer_move',
        move_id: id,
        move_kind: 'hand_over',
        status: 'failed',
        stops_source: true,
        account: null,
        error: 'stop_uncertain',
        new_chat_title: 'Main chat',
      },
    ] as const;
    for (const marker of markers) expect(transcriptEventSchema.parse(marker)).toEqual(marker);
    expect(transcriptEventSchema.safeParse({ ...markers[0], move_kind: 'teleport' }).success).toBe(
      false,
    );
    expect(transcriptPageQuerySchema.parse({ peers: '2' })).toEqual({ peers: '2' });
    expect(transcriptPageQuerySchema.parse({ peers: '1' })).toEqual({ peers: '1' });
    expect(transcriptPageQuerySchema.safeParse({ peers: '3' }).success).toBe(false);
  });

  it('names each new refusal with a message', () => {
    for (const code of ['same_chat', 'move_pending', 'stop_source_unsupported'] as const)
      expect(PEER_ROUTE_ERRORS[code].status).toBe(409);
  });
});
