import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SessionStatus, TranscriptEntry, TranscriptEvent } from '@puddle/shared';
import { keyedStore } from './keyed-store';
import {
  PENDING_LIMITS,
  createPending,
  loadOwn,
  loadPending,
  matchPending,
  nextOverdue,
  observeStatus,
  observeSwitches,
  ownEntries,
  ownKey,
  pendingKey,
  putBack,
  rememberOwn,
  storeOwn,
  storePending,
  type PendingMessage,
} from './pending';

/**
 * One pending list per key for the whole window, so two chat views of one
 * session add to and remove from the same list (`keyed-store.ts`).
 */
const NO_EVENTS: readonly TranscriptEvent[] = [];

const pendingStore = keyedStore<PendingMessage[]>(
  (key) => loadPending(key),
  (key, value) => storePending(key, value),
);
/** The user entries this window's messages matched, per terminal (K5). */
const ownStore = keyedStore<readonly string[]>(
  (key) => loadOwn(key),
  (key, value) => storeOwn(key, value),
);

/**
 * The user entries this window sent itself on a session's terminal, which the
 * chat never folds into a continue message marker (K5, `turns.ts`): those
 * its messages matched, and those its pending messages match now. It reads
 * the same window-wide stores as the composer, so it adds no request, no
 * timer and no render beyond theirs.
 */
export function useOwnEntries(
  session: string,
  term: string,
  entries: readonly TranscriptEntry[],
): ReadonlySet<string> {
  const key = pendingKey(session, term);
  const own = ownKey(session, term);
  const pending = useSyncExternalStore(
    useCallback((listener: () => void) => pendingStore.subscribe(key, listener), [key]),
    () => pendingStore.get(key),
  );
  const remembered = useSyncExternalStore(
    useCallback((listener: () => void) => ownStore.subscribe(own, listener), [own]),
    () => ownStore.get(own),
  );
  const next = useMemo(
    () => ownEntries(remembered, pending, entries),
    [remembered, pending, entries],
  );
  // The same members keep the same set, so the chat's turns are not rebuilt
  // when a send or a match changes nothing they read.
  const kept = useRef(next);
  if (!sameIds(kept.current, next)) kept.current = next;
  return kept.current;
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * The chat's pending messages (`pending.ts`) for one terminal: loaded from
 * session storage, matched against the transcript's entries as they arrive,
 * timed against the session's status, and stored on every change before the
 * write they record, so a reload during a send still has the text. Every
 * change starts from the list as it is now, never from a view's own copy.
 */
export function usePendingMessages(
  session: string,
  term: string,
  entries: readonly TranscriptEntry[],
  status: SessionStatus,
  events: readonly TranscriptEvent[] = NO_EVENTS,
  /** An account switch runs (28.67): the messages pending now were sent before it. */
  switching = false,
) {
  const key = pendingKey(session, term);
  const own = ownKey(session, term);
  const pending = useSyncExternalStore(
    useCallback((listener: () => void) => pendingStore.subscribe(key, listener), [key]),
    () => pendingStore.get(key),
  );
  // Ticks when a pending message turns overdue, so its bubble says so.
  const [now, setNow] = useState(() => Date.now());

  const commit = useCallback((next: PendingMessage[]) => pendingStore.set(key, next), [key]);

  useEffect(() => {
    const result = matchPending(pendingStore.get(key), entries);
    if (result.matched.length === 0) return;
    // Remembered before the bubble goes, so the record never folds (K5).
    const before = ownStore.get(own);
    const next = rememberOwn(before, result.entries);
    if (next !== before) ownStore.set(own, next);
    commit(result.pending);
  }, [key, own, entries, commit]);
  // A message pending when a switch began is offered back once its marker
  // arrives (F16), unless a record before the marker may be it (K5).
  useEffect(() => {
    const before = pendingStore.get(key);
    const mine = new Set(ownStore.get(own));
    const next = observeSwitches(before, events, switching, entries, mine);
    if (!next.every((message, index) => message === before[index])) commit(next);
  }, [key, own, events, entries, switching, commit]);
  useEffect(() => {
    const before = pendingStore.get(key);
    const next = observeStatus(before, status, Date.now());
    if (!next.every((message, index) => message === before[index])) commit(next);
    setNow(Date.now());
  }, [key, status, commit]);
  useEffect(() => {
    const due = nextOverdue(pending, Date.now());
    if (due === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [pending, now]);

  /**
   * Records a message about to be written. Null when too many are pending, or
   * when the window ends early and the transcript's newest time is unknown.
   */
  const add = useCallback(
    (input: Omit<Parameters<typeof createPending>[0], 'id' | 'now'>) => {
      const before = pendingStore.get(key);
      if (before.length >= PENDING_LIMITS.count) return null;
      const message = createPending({ ...input, id: crypto.randomUUID(), now: Date.now() });
      if (!message) return null;
      commit([...before, message]);
      return message;
    },
    [key, commit],
  );
  const remove = useCallback(
    (id: string) => commit(pendingStore.get(key).filter((message) => message.id !== id)),
    [key, commit],
  );
  /** "Put back in the composer": removes the bubble and returns the field's new text. */
  const putBackInto = useCallback(
    (id: string, draft: string): string => {
      const before = pendingStore.get(key);
      const result = putBack(before, id, draft);
      if (result.pending.length !== before.length) commit(result.pending);
      return result.draft;
    },
    [key, commit],
  );
  return { pending, now, add, remove, putBackInto, full: pending.length >= PENDING_LIMITS.count };
}

export type PendingMessages = ReturnType<typeof usePendingMessages>;
