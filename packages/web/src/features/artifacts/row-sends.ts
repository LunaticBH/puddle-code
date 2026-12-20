/**
 * Artifact row sends that outlive their popover (artifacts and schedules A4).
 *
 * A row's send lives here, keyed by project, folder and local file, not in
 * the popover. Closing the popover, or a refetch that remounts the row, keeps
 * it. While a send is in flight, or after it was refused or its reply lost,
 * opening the row's popover again shows that state and offers no new send.
 * The owner's Close on the outcome clears it, and only then is the next send
 * a fresh, explicit action. A started chat clears it at once.
 *
 * An outcome that arrives while no popover for the row is mounted is handed
 * to `notify`, so the owner sees it as a toast as well.
 */
import { useSyncExternalStore } from 'react';
import { ARTIFACT_CHAT_LOST, type ArtifactChatOutcome } from './queries';

export type RowSendState = { kind: 'sending' } | { kind: 'said'; message: string };

const states = new Map<string, RowSendState>();
const watchers = new Map<string, number>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** The identity of a row's send: its project, the folder its index was read from, and its file. */
export function rowSendKey(projectId: string, worktree: string, file: string): string {
  return JSON.stringify([projectId, worktree, file]);
}

export function rowSendState(key: string): RowSendState | undefined {
  return states.get(key);
}

export function subscribeRowSends(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Marks a popover for `key` as mounted until the returned function runs. */
export function watchRowSend(key: string): () => void {
  watchers.set(key, (watchers.get(key) ?? 0) + 1);
  return () => {
    const left = (watchers.get(key) ?? 1) - 1;
    if (left > 0) watchers.set(key, left);
    else watchers.delete(key);
  };
}

/**
 * Runs `send` once for the row, unless a send for it is in flight or its
 * outcome is still unread. Answers whether it ran.
 */
export function startRowSend(
  key: string,
  send: () => Promise<ArtifactChatOutcome | null>,
  notify: (message: string) => void,
): boolean {
  if (states.has(key)) return false;
  states.set(key, { kind: 'sending' });
  changed();
  void send().then(
    (outcome) => {
      if (outcome === null || outcome.kind === 'started') states.delete(key);
      else {
        states.set(key, { kind: 'said', message: outcome.message });
        if (!watchers.has(key)) notify(outcome.message);
      }
      changed();
    },
    () => {
      // The sender settles every failure into an outcome. Treat anything else as a lost reply.
      states.set(key, { kind: 'said', message: ARTIFACT_CHAT_LOST });
      if (!watchers.has(key)) notify(ARTIFACT_CHAT_LOST);
      changed();
    },
  );
  return true;
}

/** The owner closed a shown outcome: the next send is a fresh action. In-flight sends stay. */
export function clearRowSend(key: string): void {
  if (states.get(key)?.kind !== 'said') return;
  states.delete(key);
  changed();
}

/** The row's send, for a component. */
export function useRowSend(key: string | null): RowSendState | undefined {
  return useSyncExternalStore(subscribeRowSends, () =>
    key === null ? undefined : states.get(key),
  );
}
