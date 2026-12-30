import { sessionSchema } from '../agents/sessions.js';

/**
 * Owner takeover and hand back (application 28.116, peer agents X17, roadmap
 * 3.15 and D21). The owner's first free keystroke into a chat another chat
 * started, or his Resume of it, sets `Session.peer.owner_took_over` (28.108).
 * The local/SSH `POST /api/sessions/:id/peer/hand-back` clears it again. It
 * takes no body and answers the chat as a `Session`.
 */
export const PEER_HAND_BACK_FEATURE = { major: 28, minor: 116 } as const;

/** The reply of `POST /api/sessions/:id/peer/hand-back`: the chat as it now stands. */
export const peerHandBackResponseSchema = sessionSchema;

/** The one refusal of hand back beyond the usual 404 for an unknown chat. */
export const PEER_HAND_BACK_REFUSAL = {
  status: 409,
  code: 'peer_no_caller',
  message: 'No other chat started this chat, so there is nothing to hand back.',
} as const;
