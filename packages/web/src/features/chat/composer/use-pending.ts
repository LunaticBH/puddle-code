import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { SessionStatus, TranscriptEntry, TranscriptEvent } from '@puddle/shared';
import { keyedStore } from './keyed-store';
import {
  PENDING_LIMITS,
  createPending,
  loadPending,
  matchPending,
  nextOverdue,
  observeStatus,
  observeSwitches,
  pendingKey,
  putBack,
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
  const pending = useSyncExternalStore(
    useCallback((listener: () => void) => pendingStore.subscribe(key, listener), [key]),
    () => pendingStore.get(key),
  );
  // Ticks when a pending message turns overdue, so its bubble says so.
  const [now, setNow] = useState(() => Date.now());

  const commit = useCallback((next: PendingMessage[]) => pendingStore.set(key, next), [key]);

  useEffect(() => {
    const result = matchPending(pendingStore.get(key), entries);
    if (result.matched.length > 0) commit(result.pending);
  }, [key, entries, commit]);
  // A message pending when a switch began is offered back once its marker
  // arrives (F16).
  useEffect(() => {
    const before = pendingStore.get(key);
    const next = observeSwitches(before, events, switching);
    if (!next.every((message, index) => message === before[index])) commit(next);
  }, [key, events, switching, commit]);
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
