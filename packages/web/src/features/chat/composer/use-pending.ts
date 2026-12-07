import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionStatus, TranscriptEntry } from '@puddle/shared';
import {
  PENDING_LIMITS,
  createPending,
  loadPending,
  matchPending,
  nextOverdue,
  observeStatus,
  pendingKey,
  putBack,
  storePending,
  type PendingMessage,
} from './pending';

/**
 * The chat's pending messages (`pending.ts`) for one terminal: loaded from
 * session storage, matched against the transcript's entries as they arrive,
 * timed against the session's status, and stored on every change before the
 * write they record, so a reload during a send still has the text.
 */
export function usePendingMessages(
  session: string,
  term: string,
  entries: readonly TranscriptEntry[],
  status: SessionStatus,
) {
  const key = pendingKey(session, term);
  const [pending, setPending] = useState(() => loadPending(key));
  const current = useRef(pending);
  // Ticks when a pending message turns overdue, so its bubble says so.
  const [now, setNow] = useState(() => Date.now());

  const commit = useCallback(
    (next: PendingMessage[]) => {
      current.current = next;
      storePending(key, next);
      setPending(next);
    },
    [key],
  );

  useEffect(() => {
    const result = matchPending(current.current, entries);
    if (result.matched.length > 0) commit(result.pending);
  }, [entries, commit]);
  useEffect(() => {
    const before = current.current;
    const next = observeStatus(before, status, Date.now());
    if (!next.every((message, index) => message === before[index])) commit(next);
    setNow(Date.now());
  }, [status, commit]);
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
      if (current.current.length >= PENDING_LIMITS.count) return null;
      const message = createPending({ ...input, id: crypto.randomUUID(), now: Date.now() });
      if (!message) return null;
      commit([...current.current, message]);
      return message;
    },
    [commit],
  );
  const remove = useCallback(
    (id: string) => commit(current.current.filter((message) => message.id !== id)),
    [commit],
  );
  /** "Put back in the composer": removes the bubble and returns the field's new text. */
  const putBackInto = useCallback(
    (id: string, draft: string): string => {
      const result = putBack(current.current, id, draft);
      if (result.pending.length !== current.current.length) commit(result.pending);
      return result.draft;
    },
    [commit],
  );
  return { pending, now, add, remove, putBackInto, full: pending.length >= PENDING_LIMITS.count };
}

export type PendingMessages = ReturnType<typeof usePendingMessages>;
