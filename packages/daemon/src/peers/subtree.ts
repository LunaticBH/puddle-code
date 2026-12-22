/**
 * The chats below one chat (peer agents X14, roadmap 3.9 item 6, 3.17 and
 * D17). Every descendant shares the chat's root, so one read of the tree's
 * rows by `root_session_id` holds them all, and the walk goes down through
 * `caller_session_id`. A continuation (a `move` row) keeps its source's
 * caller, so it is found beside its source.
 *
 * `caller-lifetime` leaves out an `independent` chat and everything below it:
 * what a caller's kill or archive stops. It also leaves out a chat the owner
 * took over and everything below it, since the owner drives that chat now and
 * only the owner stops it (3.2, "The owner wins"). `all` is the owner's "Stop
 * chats this chat started", `independent` and taken-over ones included.
 */
import type { PeerLink, PeerLinkStore } from '../db/stores/peer-links.js';

/** More rows than any tree a profile could hold while it still runs. */
export const PEER_SUBTREE_ROWS = 10_000;

export type PeerSubtreeMode = 'caller-lifetime' | 'all';

/**
 * The descendants of `sessionId` in `profileId`, parents before their
 * children, never `sessionId` itself. A chat with no position is unknown and
 * has none.
 */
export function peerSubtree(
  links: Pick<PeerLinkStore, 'position' | 'inTree'>,
  profileId: string,
  sessionId: string,
  mode: PeerSubtreeMode,
): PeerLink[] {
  const position = links.position(sessionId);
  if (position === null) return [];
  const below = new Map<string, PeerLink[]>();
  for (const link of links.inTree(position.root_session_id, profileId, PEER_SUBTREE_ROWS)) {
    if (link.caller_session_id === null) continue;
    const list = below.get(link.caller_session_id) ?? [];
    list.push(link);
    below.set(link.caller_session_id, list);
  }
  const found: PeerLink[] = [];
  const seen = new Set<string>([sessionId]);
  const queue = [sessionId];
  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const link of below.get(parent) ?? []) {
      if (seen.has(link.session_id)) continue;
      seen.add(link.session_id);
      if (
        mode === 'caller-lifetime' &&
        (link.lifetime === 'independent' || link.owner_took_over_at !== null)
      )
        continue;
      found.push(link);
      queue.push(link.session_id);
    }
  }
  return found;
}
