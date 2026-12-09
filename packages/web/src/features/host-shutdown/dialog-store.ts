import { useSyncExternalStore } from 'react';

/** The attempt the dialog follows, with what the review said that its progress does not. */
export interface FollowedAttempt {
  id: string;
  /** The review found remote access running, so Stopping lists it. */
  connector: boolean;
  /** How the daemon comes back, as the review worded it. */
  supervision: string | null;
  /** A Windows home (P5): its supervisor's exit is the last step, and it has a note. */
  windows: boolean;
  /** The attempt reached its end, or cannot be followed: the next opening reviews afresh. */
  ended: boolean;
}

/**
 * Whether the Shut down dialog is open, and the attempt it follows. One module-level copy, read
 * through `useSyncExternalStore` as the settings store is, so every entry opens the same dialog.
 * The attempt outlives a closed dialog: reopening shows its progress again, read once more.
 */
interface ShutdownDialogState {
  open: boolean;
  attempt: FollowedAttempt | null;
}

let current: ShutdownDialogState = { open: false, attempt: null };
const listeners = new Set<() => void>();

function set(next: ShutdownDialogState): void {
  current = next;
  for (const listener of listeners) listener();
}

export function openShutdown(): void {
  if (!current.open) set({ ...current, open: true });
}

export function closeShutdown(): void {
  if (current.open) set({ open: false, attempt: current.attempt?.ended ? null : current.attempt });
}

/** The followed attempt ended. Nothing polls it any more. */
export function endAttempt(id: string): void {
  if (current.attempt?.id === id && !current.attempt.ended)
    set({ ...current, attempt: { ...current.attempt, ended: true } });
}

/** Follow a new attempt, or none for a fresh review. */
export function followAttempt(attempt: FollowedAttempt | null): void {
  set({ ...current, attempt });
}

export function useShutdownDialog(): ShutdownDialogState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => current,
  );
}
