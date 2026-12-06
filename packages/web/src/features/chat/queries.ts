import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { transcriptPageSchema, type Session, type TranscriptPageResponse } from '@puddle/shared';
import { api } from '../../lib/transport/api';
import {
  ChatStore,
  EMPTY_CHAT_SNAPSHOT,
  type ChatPageQuery,
  type ChatStoreOptions,
  type ChatStoreSnapshot,
} from './state/chat-store';

/** `GET /api/sessions/:id/transcript` (28.45) with only the keys the query sets. */
export function transcriptPagePath(sessionId: string, query: ChatPageQuery): string {
  const search = new URLSearchParams();
  if (query.before !== undefined) search.set('before', query.before);
  if (query.after !== undefined) search.set('after', query.after);
  search.set('limit', String(query.limit));
  return `/api/sessions/${encodeURIComponent(sessionId)}/transcript?${search}`;
}

/**
 * One transcript page, checked against the shared schema. A reply that does
 * not parse fails like any other request, and the store shows fixed wording.
 */
export async function fetchTranscriptPage(
  sessionId: string,
  query: ChatPageQuery,
  signal?: AbortSignal,
): Promise<TranscriptPageResponse> {
  return transcriptPageSchema.parse(
    await api('GET', transcriptPagePath(sessionId, query), undefined, signal),
  );
}

/**
 * One store per session, shared by every pane showing that session's chat and
 * disposed when the last one lets go.
 */
const stores = new Map<string, { store: ChatStore; users: number }>();

export function acquireChatStore(
  sessionId: string,
  fetchPage: ChatStoreOptions['fetchPage'] = (query, signal) =>
    fetchTranscriptPage(sessionId, query, signal),
): ChatStore {
  const held = stores.get(sessionId);
  if (held) {
    held.users += 1;
    return held.store;
  }
  const store = new ChatStore({ fetchPage });
  stores.set(sessionId, { store, users: 1 });
  return store;
}

export function releaseChatStore(sessionId: string): void {
  const held = stores.get(sessionId);
  if (!held) return;
  held.users -= 1;
  if (held.users > 0) return;
  stores.delete(sessionId);
  held.store.dispose();
}

const noSubscription = () => () => undefined;
const emptySnapshot = () => EMPTY_CHAT_SNAPSHOT;

/**
 * The chat transcript of one session (chat-mode C8). Loads the newest page
 * once, then pulls newer entries whenever the session's status, last activity
 * or agent session ref changes on the existing status stream. C11 replaces
 * that hint with the transcript's own WS hints.
 */
export function useChatTranscript(
  session: Pick<Session, 'id' | 'status' | 'last_activity_at' | 'agent_session_ref'> | null,
): { snapshot: ChatStoreSnapshot; store: ChatStore | null } {
  const id = session?.id ?? null;
  const [store, setStore] = useState<ChatStore | null>(null);
  useEffect(() => {
    if (id === null) return;
    const held = acquireChatStore(id);
    setStore(held);
    void held.ensureLoaded();
    return () => {
      setStore(null);
      releaseChatStore(id);
    };
  }, [id]);

  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.getSnapshot ?? emptySnapshot,
  );

  const hint = `${session?.status}\n${session?.last_activity_at}\n${session?.agent_session_ref}`;
  const seen = useRef(hint);
  useEffect(() => {
    if (store === null || seen.current === hint) return;
    seen.current = hint;
    void store.pullNewer();
  }, [store, hint]);

  return { snapshot, store };
}
