import type { TranscriptHintHandlers } from '../../../lib/transport/ws';
import type { ChatStore } from './chat-store';

export type { TranscriptHintHandlers };

/** Where a chat's live hints come from: `wsManager` on a fork 57 host, a fixture in tests. */
export interface TranscriptHintSource {
  subscribeTranscript(session: string, handlers: TranscriptHintHandlers): () => void;
}

/**
 * Drives a chat store from its transcript's WS hints (chat-mode C11). A change
 * pulls `after=<newer>`, a reset reloads the newest page (after a pending reveal), and a subscription
 * the daemon confirms again (after a reconnect, leaving the queue or a retry)
 * catches up with one pull, since hints in the gap were lost. A confirmation
 * that comes before the first page is shown catches up once that page is
 * shown: lines written after the page was read and before the follower's first
 * pass become part of the follower's baseline, and no hint ever names them.
 * `onFollowing` hears whether hints are certain now: true on a confirmation,
 * false on a refusal or a lost socket. Returns the release.
 */
export function followTranscript(
  store: ChatStore,
  session: string,
  source: TranscriptHintSource,
  onFollowing?: (following: boolean) => void,
): () => void {
  let waiting: (() => void) | null = null;
  const stopWaiting = () => {
    waiting?.();
    waiting = null;
  };
  const release = source.subscribeTranscript(session, {
    onSubscribed: () => {
      onFollowing?.(true);
      if (store.getSnapshot().status === 'ready') {
        stopWaiting();
        void store.pullNewer();
        return;
      }
      if (waiting) return;
      waiting = store.subscribe(() => {
        if (store.getSnapshot().status !== 'ready') return;
        stopWaiting();
        // Not inside the store's own notification: the other listeners see it first.
        queueMicrotask(() => void store.pullNewer());
      });
    },
    onUnavailable: () => onFollowing?.(false),
    onChanged: () => void store.pullNewer(),
    // Not the owner's request: a pending reveal goes on (M10a).
    onReset: () => void store.reset(),
  });
  return () => {
    stopWaiting();
    release();
  };
}

/** What a session's row on the status stream says, as far as the chat cares. */
export interface ChatStatusHint {
  status: string | undefined;
  activity: string | null | undefined;
  ref: string | null | undefined;
}

/**
 * Whether a change on the status stream calls for a pull. A change of status
 * or agent session ref always does, since the hints may not cover it (a native
 * switch, a turn ending). A change of last activity does only while the
 * transcript is not followed: on an older host, while a subscription waits for
 * its reply or in the queue, and after the daemon refused it. Then it is the
 * only sign that Claude wrote something.
 */
export function pullsOnStatusChange(
  previous: ChatStatusHint,
  next: ChatStatusHint,
  following: boolean,
): boolean {
  return (
    previous.status !== next.status ||
    previous.ref !== next.ref ||
    (!following && previous.activity !== next.activity)
  );
}
