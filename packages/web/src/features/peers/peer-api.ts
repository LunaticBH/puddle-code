/**
 * The owner's peer routes (peer agents X22): reads that run only when the
 * owner opens something, and writes that run only on his press. Nothing here
 * polls: a read is stale only when an existing host event says so, and each
 * write is sent once, never retried.
 */
import type {
  PeerMoveCancelResponse,
  PeerMoveNoteResponse,
  Session,
  SessionPeersResponse,
  SessionPeersStopResponse,
} from '@puddle/shared';
import { api } from '../../lib/transport/api';

export const sessionPeersKey = (sessionId: string) => ['session-peers', sessionId] as const;

/**
 * `GET /api/sessions/:id/peers` (fork 108), enabled only while the caller's list
 * is open. No interval, no refetch on focus or reconnect: the list refreshes
 * when a pushed status of one of its chats changes (`PeerChats.tsx`).
 */
export function sessionPeersQuery(sessionId: string, open: boolean) {
  return {
    queryKey: sessionPeersKey(sessionId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api<SessionPeersResponse>('GET', `/api/sessions/${sessionId}/peers`, undefined, signal),
    enabled: open,
    staleTime: Infinity,
    refetchInterval: false as const,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  };
}

/** `GET /api/sessions/:id/peer/move/:move_id/note` (fork 118), read when the note opens. */
export function moveNoteQuery(sessionId: string, moveId: string, open: boolean) {
  return {
    queryKey: ['peer-move-note', sessionId, moveId] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api<PeerMoveNoteResponse>(
        'GET',
        `/api/sessions/${sessionId}/peer/move/${moveId}/note`,
        undefined,
        signal,
      ),
    enabled: open,
    // A move's note never changes.
    staleTime: Infinity,
    refetchInterval: false as const,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  };
}

/** "Stop chats this chat started" (fork 110): one exact stop for every chat below it. */
export const stopSessionPeers = (sessionId: string) =>
  api<SessionPeersStopResponse>('POST', `/api/sessions/${sessionId}/peers/stop`);

/** The owner cancels a chat's pending move (fork 117). A second press answers the same. */
export const cancelPeerMove = (sessionId: string, moveId: string) =>
  api<PeerMoveCancelResponse>('POST', `/api/sessions/${sessionId}/peer/move/cancel`, {
    move_id: moveId,
  });

/** The chat's own peer switch (fork 105): false turns it off, null follows the profile. */
export const setSessionPeerControl = (sessionId: string, value: false | null) =>
  api<Session>('PUT', `/api/sessions/${sessionId}/peer-control`, { peer_control: value });

/** Hand a chat the owner took over back to its caller (fork 116). */
export const handBackPeer = (sessionId: string) =>
  api<Session>('POST', `/api/sessions/${sessionId}/peer/hand-back`);
