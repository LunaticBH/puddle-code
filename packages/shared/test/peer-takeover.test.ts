import { describe, expect, it } from 'vitest';
import {
  PEER_HAND_BACK_FEATURE,
  PEER_HAND_BACK_REFUSAL,
  PROTOCOL_VERSION,
  peerHandBackResponseSchema,
  sessionSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/**
 * Owner takeover and hand back (application 28.106, peer agents X17). The
 * owner's `POST /api/sessions/:id/peer/hand-back` takes no body and answers
 * the chat as a `Session`, whose `peer.owner_took_over` reads false again.
 */
describe('hand back (28.106, peer agents X17)', () => {
  it('arrives in application 28.106', () => {
    expect(PEER_HAND_BACK_FEATURE).toEqual({ major: 28, minor: 106 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_HAND_BACK_FEATURE)).toBe(true);
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_HAND_BACK_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 105 }, PEER_HAND_BACK_FEATURE)).toBe(
      false,
    );
  });

  it('answers the chat as a session', () => {
    expect(peerHandBackResponseSchema).toBe(sessionSchema);
  });

  it('names one refusal, for a chat no other chat started', () => {
    expect(PEER_HAND_BACK_REFUSAL).toEqual({
      status: 409,
      code: 'peer_no_caller',
      message: 'No other chat started this chat, so there is nothing to hand back.',
    });
  });
});
