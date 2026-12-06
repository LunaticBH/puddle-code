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
 * pull, since hints in the gap were lost. Before the first page is shown that
 * load reads the file itself, so nothing more is asked. Returns the release.
 */
export function followTranscript(
  store: ChatStore,
  session: string,
  source: TranscriptHintSource,
): () => void {
  return source.subscribeTranscript(session, {
    onSubscribed: () => {
      if (store.getSnapshot().status === 'ready') void store.pullNewer();
    },
    onChanged: () => void store.pullNewer(),
    onReset: () => void store.loadNewest(),
  });
}
