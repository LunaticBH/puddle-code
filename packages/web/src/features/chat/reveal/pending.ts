import { heldChatStore } from '../queries';

/**
 * The one reveal waiting for a pane to show its session (memory and history
 * M10a). A store a pane already holds reveals at once. Otherwise the reveal
 * waits here until `useChatTranscript` takes it, so no reveal starts on a
 * store nobody asked to show. Framework-free.
 */
let pending: { session: string; cursor: string; key: string } | null = null;

/** Reveals `cursor` in `session`'s chat, for the history entry `key`. */
export function requestChatReveal(session: string, cursor: string, key: string): void {
  const store = heldChatStore(session);
  if (store !== null) {
    pending = null;
    store.revealAt(cursor);
    return;
  }
  pending = { session, cursor, key };
}

/** The pending reveal's cursor for `session`, once. */
export function takePendingChatReveal(session: string): string | null {
  if (pending === null || pending.session !== session) return null;
  const { cursor } = pending;
  pending = null;
  return cursor;
}

/** Drops a pending reveal made for another history entry than `exceptKey`, or any. */
export function clearPendingChatReveal(exceptKey?: string): void {
  if (pending !== null && pending.key !== exceptKey) pending = null;
}
