/**
 * The Artifacts navigator choice (artifacts and schedules A2, D23). It is never
 * saved in `ui_state.sidebar_mode`: that is a strict enum the daemon, older
 * clients and desktop snapshots parse, so a new value would be a wire change.
 * While Artifacts shows the snapshot holds `files`, and this window remembers
 * the choice per project for its own life. A reload lands on Files.
 */
import { useSyncExternalStore } from 'react';

/** The navigator modes a snapshot can hold, after `normalizeSidebarMode`. */
export type SavedNavigatorMode = 'files' | 'changes' | 'search' | 'worktrees';
/** Every navigator mode, Artifacts included. */
export type NavigatorMode = SavedNavigatorMode | 'artifacts';

const chosen = new Set<string>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** Whether Artifacts is this window's choice for `key` (profile and project). */
export function artifactsChosen(key: string): boolean {
  return chosen.has(key);
}

/**
 * Records a navigator choice and returns what the snapshot should save, or
 * null when it already holds it. Artifacts saves `files`. Any other mode
 * leaves Artifacts and is saved as it always was.
 */
export function chooseNavigator(
  key: string,
  mode: NavigatorMode,
  saved: string,
): { sidebar_mode: SavedNavigatorMode } | null {
  if (mode === 'artifacts') {
    if (!chosen.has(key)) {
      chosen.add(key);
      changed();
    }
    return saved === 'files' ? null : { sidebar_mode: 'files' };
  }
  leaveArtifacts(key);
  return { sidebar_mode: mode };
}

/** Forgets the Artifacts choice for `key`, as any other navigator request does. */
export function leaveArtifacts(key: string): void {
  if (chosen.delete(key)) changed();
}

/** Tests only: a fresh window. */
export function forgetArtifactsChoices(): void {
  chosen.clear();
  changed();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The choice for `key`, re-rendering when it changes. */
export function useArtifactsChosen(key: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => chosen.has(key),
    () => false,
  );
}
