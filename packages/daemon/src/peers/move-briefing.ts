/**
 * The request id of a hand-over move's briefing ask (peer agents X16):
 * `move-<move id>`. The daemon sends it itself, from the moved chat, and it
 * is that chat's only authority over the new chat. The agent peer guard
 * refuses this shape in every helper request, so no chat can send it or take
 * it before the move does.
 */
const PREFIX = 'move-';
const SHAPE = /^move-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function peerMoveBriefingRequestId(moveId: string): string {
  return `${PREFIX}${moveId}`;
}

/** The move id of a briefing request id, or null for any other id. */
export function peerMoveBriefingMoveId(requestId: string): string | null {
  return SHAPE.test(requestId) ? requestId.slice(PREFIX.length) : null;
}
