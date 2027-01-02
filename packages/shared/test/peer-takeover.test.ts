import { describe, expect, it } from 'vitest';
import {
  PEER_HAND_BACK_FEATURE,
  PEER_HAND_BACK_REFUSAL,
  peerHandBackResponseSchema,
  sessionSchema,
  supportsForkFeature,
  SELF_PROTOCOL,
} from '../src/index.js';

import { forkPeer } from './helpers/version.js';
/**
 * Owner takeover and hand back (fork 116, peer agents X17). The
 * owner's `POST /api/sessions/:id/peer/hand-back` takes no body and answers
 * the chat as a `Session`, whose `peer.owner_took_over` reads false again.
 */
describe('hand back (fork 116, peer agents X17)', () => {
  it('arrives in fork 116', () => {
    expect(PEER_HAND_BACK_FEATURE).toEqual({ fork: 116 });
    expect(supportsForkFeature(SELF_PROTOCOL, PEER_HAND_BACK_FEATURE)).toBe(true);
    expect(supportsForkFeature(SELF_PROTOCOL, PEER_HAND_BACK_FEATURE)).toBe(true);
    expect(supportsForkFeature(forkPeer(115), PEER_HAND_BACK_FEATURE)).toBe(false);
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
