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
import {
  followTranscript,
  pullsOnStatusChange,
  type ChatStatusHint,
  type TranscriptHintSource,
} from './state/live';
import { takePendingChatReveal } from './reveal/pending';

/**
 * Which peer markers a transcript page asks for (peer agents X22): `1` adds
 * peer starts (fork 108), `2` moves too (fork 117). Null asks for none.
 */
export type TranscriptPeers = '1' | '2' | null;

/**
 * `GET /api/sessions/:id/transcript` (fork 55) with only the keys the query
 * sets. `agent` (fork 59, C18) asks for that subagent's own conversation.
 * `peers` asks for peer markers, never on a subagent's page.
 */
export function transcriptPagePath(
  sessionId: string,
  query: ChatPageQuery,
  agent?: string,
  peers: TranscriptPeers = null,
): string {
  const search = new URLSearchParams();
  if (agent !== undefined) search.set('agent', agent);
  else if (peers !== null) search.set('peers', peers);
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
  agent?: string,
  peers: TranscriptPeers = null,
): Promise<TranscriptPageResponse> {
  return transcriptPageSchema.parse(
    await api('GET', transcriptPagePath(sessionId, query, agent, peers), undefined, signal),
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

/** The store a pane holds for a session, else null. Never acquires one. */
export function heldChatStore(sessionId: string): ChatStore | null {
  return stores.get(sessionId)?.store ?? null;
}

export function releaseChatStore(sessionId: string): void {
  const held = stores.get(sessionId);
  if (!held) return;
  held.users -= 1;
  if (held.users > 0) return;
  stores.delete(sessionId);
  held.store.dispose();
}

interface Follow {
  store: ChatStore;
  release: () => void;
  users: number;
  /** The daemon confirmed the subscription and has not refused or lost it since. */
  following: boolean;
  watchers: Set<(following: boolean) => void>;
}

/** One live subscription per session, however many panes show its chat. */
const follows = new Map<string, Follow>();

/**
 * Follows a session's transcript hints into its store (C11), reference counted
 * so two panes showing one chat cost one subscription and one pull per hint.
 * `onFollowing` hears the current state at once and every change after.
 * Returns the release.
 */
export function followChatTranscript(
  sessionId: string,
  store: ChatStore,
  source: TranscriptHintSource,
  onFollowing?: (following: boolean) => void,
): () => void {
  let held = follows.get(sessionId);
  if (!held || held.store !== store) {
    held?.release();
    const created: Follow = {
      store,
      release: () => undefined,
      users: 0,
      following: false,
      watchers: new Set(),
    };
    created.release = followTranscript(store, sessionId, source, (following) => {
      created.following = following;
      for (const watcher of [...created.watchers]) watcher(following);
    });
    follows.set(sessionId, created);
    held = created;
  }
  const entry = held;
  entry.users += 1;
  if (onFollowing) {
    entry.watchers.add(onFollowing);
    onFollowing(entry.following);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.users -= 1;
    if (onFollowing) entry.watchers.delete(onFollowing);
    if (entry.users > 0 || follows.get(sessionId) !== entry) return;
    follows.delete(sessionId);
    entry.release();
  };
}

const noSubscription = () => () => undefined;
const emptySnapshot = () => EMPTY_CHAT_SNAPSHOT;

/**
 * The chat transcript of one session (chat-mode C8, C11). Loads the newest
 * page once. With `hints` (a fork 57 host) it follows the transcript's own WS
 * hints, and still pulls when the session's status or agent session ref
 * changes, which the hints may not cover (a native switch, a turn ending).
 * While the transcript is not followed (no hints, a subscription not yet
 * confirmed, or one the daemon refused) it also pulls on every change of last
 * activity on the existing status stream, as before fork 57.
 *
 * With `restoreCursor` (C15) a store that has loaded nothing yet opens at that
 * saved line instead of the newest page. A store another pane already loaded
 * keeps its window. Read once, when the store is acquired.
 *
 * A reveal waiting for this session (memory and history M10a) is taken here,
 * after the saved cursor is read: the store reveals it instead, falling back
 * to the saved line when the reveal fails. `revealId` is that reveal's id, and
 * `revealFloor` the id of the reveal the store held when this pane took it, so
 * the pane can tell its own reveals from older ones. Both are set with the
 * store, in one render.
 */
export function useChatTranscript(
  session: Pick<Session, 'id' | 'status' | 'last_activity_at' | 'agent_session_ref'> | null,
  hints: TranscriptHintSource | null = null,
  restoreCursor: string | null = null,
  peers: TranscriptPeers = null,
): {
  snapshot: ChatStoreSnapshot;
  store: ChatStore | null;
  revealId: number | null;
  revealFloor: number;
} {
  const id = session?.id ?? null;
  const [held, setHeld] = useState<{
    store: ChatStore;
    revealId: number | null;
    revealFloor: number;
  } | null>(null);
  const store = held?.store ?? null;
  const restore = useRef(restoreCursor);
  restore.current = restoreCursor;
  // Read when the store is acquired. Every pane of a window asks the same host
  // for the same level, so one shared store serves them all.
  const peersLevel = useRef(peers);
  peersLevel.current = peers;
  useEffect(() => {
    if (id === null) return;
    const level = peersLevel.current;
    const acquired = acquireChatStore(id, (query, signal) =>
      fetchTranscriptPage(id, query, signal, undefined, level),
    );
    const cursor = restore.current;
    const revealFloor = acquired.getSnapshot().reveal?.id ?? 0;
    const reveal = takePendingChatReveal(id);
    let revealId: number | null = null;
    if (reveal !== null) revealId = acquired.revealAt(reveal, { fallback: cursor });
    else void (cursor !== null ? acquired.ensureRestored(cursor) : acquired.ensureLoaded());
    setHeld({ store: acquired, revealId, revealFloor });
    return () => {
      setHeld(null);
      releaseChatStore(id);
    };
  }, [id]);

  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.getSnapshot ?? emptySnapshot,
  );

  const [following, setFollowing] = useState(false);
  useEffect(() => {
    if (store === null || id === null || hints === null) return;
    const release = followChatTranscript(id, store, hints, setFollowing);
    return () => {
      release();
      setFollowing(false);
    };
  }, [store, id, hints]);

  const status = session?.status;
  const activity = session?.last_activity_at;
  const ref = session?.agent_session_ref;
  const seen = useRef<ChatStatusHint>({ status, activity, ref });
  useEffect(() => {
    if (store === null) return;
    const next = { status, activity, ref };
    const previous = seen.current;
    seen.current = next;
    if (pullsOnStatusChange(previous, next, hints !== null && following)) void store.pullNewer();
  }, [store, status, activity, ref, hints, following]);

  return {
    snapshot,
    store,
    revealId: held?.revealId ?? null,
    revealFloor: held?.revealFloor ?? 0,
  };
}
