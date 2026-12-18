import type { ChatRevealTarget } from '../../chat/reveal/state';

/**
 * A chat reveal waiting for the restore of a returned project into this
 * window (memory and history M10d). Main restores with the route alone, and
 * the staged navigation of that restore takes the reveal from here into the
 * restored history entry. `carried` and `superseded` are written on the held
 * object itself, so the caller that held it reads them after main answers.
 */
export interface RestoreReveal {
  profileId: string;
  route: string;
  session: string;
  cursor: string;
  carried: boolean;
  superseded: boolean;
}

/**
 * The one slot. A module variable with no timer: the next routing intent
 * replaces or clears it, and the route call that held it releases it when it
 * settles. It is never written to disk.
 */
let slot: RestoreReveal | null = null;

/** Holds this very entry, superseding the one held before it. */
export function holdRestoreReveal(entry: RestoreReveal): RestoreReveal {
  if (slot) slot.superseded = true;
  slot = entry;
  return entry;
}

/** Empties the slot, superseding the entry it held. */
export function clearRestoreReveal(): void {
  if (slot) slot.superseded = true;
  slot = null;
}

/** The held reveal when it matches this profile and route exactly, taken once. */
export function takeRestoreReveal(
  profileId: string | null,
  route: string,
): ChatRevealTarget | null {
  if (!slot || profileId === null || slot.profileId !== profileId || slot.route !== route)
    return null;
  const taken = slot;
  taken.carried = true;
  slot = null;
  return { session: taken.session, cursor: taken.cursor };
}

/** Empties the slot only when it still holds this entry. */
export function releaseRestoreReveal(entry: RestoreReveal): void {
  if (slot === entry) slot = null;
}

/** The held entry, for tests. */
export function heldRestoreReveal(): RestoreReveal | null {
  return slot;
}
