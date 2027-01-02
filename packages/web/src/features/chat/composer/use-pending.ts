import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SessionStatus, TranscriptEntry, TranscriptEvent } from '@puddle/shared';
import { keyedStore } from './keyed-store';
import {
  addPins,
  foldPins,
  loadPins,
  pinnedEntries,
  pinsKey,
  storePins,
  type OwnPin,
} from './own-pins';
import {
  PENDING_LIMITS,
  createPending,
  loadOwn,
  loadPending,
  matchPending,
  nextOverdue,
  observeStatus,
  observeSwitches,
  ownClaims,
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

/** This browser's pins on its own records in a fold position, per frontend origin (K6). */
const pinStore = keyedStore<readonly OwnPin[]>(
  () => loadPins(),
  (_key, value) => storePins(value),
);

/**
 * The user entries this window sent itself on a session's terminal, which the
 * chat never folds into a continue message marker (K5, `turns.ts`): those
 * its messages matched, those pinned in a fold position (K6) and those its
 * pending messages match now. A record of its own seen in a fold position is
 * pinned once. It reads the same window-wide stores as the composer, so it
 * adds no request and no timer.
 */
export function useOwnEntries(
  session: string,
  term: string,
  entries: readonly TranscriptEntry[],
  events: readonly TranscriptEvent[] = NO_EVENTS,
): ReadonlySet<string> {
  const key = pendingKey(session, term);
  const own = ownKey(session, term);
  const pins = pinsKey();
  const pending = useSyncExternalStore(
    useCallback((listener: () => void) => pendingStore.subscribe(key, listener), [key]),
    () => pendingStore.get(key),
  );
  const remembered = useSyncExternalStore(
    useCallback((listener: () => void) => ownStore.subscribe(own, listener), [own]),
    () => ownStore.get(own),
  );
  const pinList = useSyncExternalStore(
    useCallback((listener: () => void) => pinStore.subscribe(pins, listener), [pins]),
    () => pinStore.get(pins),
  );
  const pinned = useMemo(() => pinnedEntries(pinList, session), [pinList, session]);
  const next = useMemo(
    () => ownEntries(remembered, pending, entries, pinned, events),
    [remembered, pending, entries, pinned, events],
  );
  // Pinned while the record is still known as this window's, from the list
  // as stored now, so a pin another window wrote is kept.
  useEffect(() => {
    const found = foldPins(entries, events, next);
    if (found.length === 0) return;
    const cached = pinStore.get(pins);
    if (addPins(cached, session, found) === cached) return;
    pinStore.set(pins, addPins(loadPins(), session, found));
  }, [entries, events, next, session, pins]);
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
  /** An account switch runs (fork 77): the messages pending now were sent before it. */
  switching = false,
) {
  const key = pendingKey(session, term);
  const own = ownKey(session, term);
  const pending = useSyncExternalStore(
    useCallback((listener: () => void) => pendingStore.subscribe(key, listener), [key]),
    () => pendingStore.get(key),
  );
  // A bubble whose record is shown goes in the same render as that record, before the effect
  // below stores the match, so the message never shows twice (F2).
  const shown = useMemo(() => {
    const result = matchPending(pending, entries);
    return result.matched.length === 0 ? pending : result.pending;
  }, [pending, entries]);
  // Ticks when a pending message turns overdue, so its bubble says so.
  const [now, setNow] = useState(() => Date.now());

  const commit = useCallback((next: PendingMessage[]) => pendingStore.set(key, next), [key]);

  useEffect(() => {
    const current = pendingStore.get(key);
    const result = matchPending(current, entries);
    if (result.matched.length === 0) return;
    // Remembered before the bubble goes, so the record never folds (K5). A
    // record after the marker of a switch that overtook the message is
    // Puddle's continue message, never remembered as its own (K6 review).
    const before = ownStore.get(own);
    const next = rememberOwn(before, ownClaims(current, entries, events));
    if (next !== before) ownStore.set(own, next);
    commit(result.pending);
  }, [key, own, entries, events, commit]);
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
  return {
    pending: shown,
    now,
    add,
    remove,
    putBackInto,
    full: pending.length >= PENDING_LIMITS.count,
  };
}

export type PendingMessages = ReturnType<typeof usePendingMessages>;
