import type { TranscriptHintHandlers } from '../../../lib/transport/ws';
import type { ChatStore } from './chat-store';

export type { TranscriptHintHandlers };

/** Where a chat's live hints come from: `wsManager` on a 28.47 host, a fixture in tests. */
export interface TranscriptHintSource {
  subscribeTranscript(session: string, handlers: TranscriptHintHandlers): () => void;
}

/**
 * Drives a chat store from its transcript's WS hints (chat-mode C11). A change
 * pulls `after=<newer>`, a reset reloads the newest page, and a subscription
 * sent again (after a reconnect, or leaving the queue) catches up with one
 * pull, since hints in the gap were lost. A subscription that goes out before
 * the first page is shown catches up once that page is shown: lines written
 * after the page was read and before the follower's first pass become part of
 * the follower's baseline, and no hint ever names them. Returns the release.
 */
export function followTranscript(
  store: ChatStore,
  session: string,
  source: TranscriptHintSource,
): () => void {
  let waiting: (() => void) | null = null;
  const stopWaiting = () => {
    waiting?.();
    waiting = null;
  };
  const release = source.subscribeTranscript(session, {
    onSubscribed: () => {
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
    onChanged: () => void store.pullNewer(),
    onReset: () => void store.loadNewest(),
  });
  return () => {
    stopWaiting();
    release();
  };
}
