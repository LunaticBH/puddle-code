import { z } from 'zod';
import type { TranscriptEntry, TranscriptEvent } from '@puddle/shared';
import { browserScope } from '../../../lib/transport/browser-transport';
import { CONTINUE_FOLD_WINDOW_MS, continueDigest } from '../state/turns';

/**
 * Pins on this browser's own messages that sit where a continue message
 * would fold (K6). The chat folds the first user record after a marker that
 * carries a continue digest (`turns.ts`), unless this window sent it. The
 * window's list of its own records keeps only the newest 32 in session
 * storage, so 32 later sends, an app restart or a tab moved to another
 * window would let the owner's own message fold for good.
 *
 * A record this window sent that has the marker's digest and was written
 * within the fold window after it is pinned here, once per marker, in local
 * storage under the transport's scope. A later send never displaces it: only
 * the number of such markers counts, at most `OWN_PIN_LIMIT` for the
 * frontend's origin, the oldest dropped past that. Local storage belongs to
 * that origin: a local transport has no scope of its own, so every host the
 * origin serves over time shares the list, and a host the desktop app serves
 * on another port after a restart starts without its pins. Each pin needs
 * the owner to have typed the exact continue text within two minutes of a
 * switch or Resume that sent it. A pin is written once, when such a record is
 * first seen as this window's. A record a message overtaken by a switch
 * matched after that switch's marker is never this window's (`ownClaims`).
 */

export const OWN_PIN_LIMIT = 256;

const pinSchema = z.object({
  session: z.string().min(1).max(64),
  marker: z.number().int().nonnegative(),
  entry: z.string().min(1).max(256),
});
export type OwnPin = z.infer<typeof pinSchema>;
const pinListSchema = z.array(pinSchema).max(OWN_PIN_LIMIT);

const localStore = () => localStorage;

export function pinsKey(): string {
  return browserScope('puddle.chat.own-pins');
}

const time = (at: string | null) => (at === null ? Number.NaN : Date.parse(at));

/**
 * The records of `own` in a fold position: for each marker that carries a
 * continue digest, the earliest of them with that digest written after it
 * and within the fold window. The chat folds only the first user record
 * after a marker, so this pins at least that one when it is this window's.
 */
export function foldPins(
  entries: readonly TranscriptEntry[],
  events: readonly TranscriptEvent[],
  own: ReadonlySet<string>,
): Array<{ marker: number; entry: string }> {
  if (own.size === 0) return [];
  const found: Array<{ marker: number; entry: string }> = [];
  for (const event of events) {
    if (event.marker !== 'account_switch' && event.marker !== 'resumed') continue;
    if (!event.continue_sha256) continue;
    const marker = time(event.at);
    if (Number.isNaN(marker)) continue;
    let earliest: { at: number; id: string } | null = null;
    for (const entry of entries) {
      if (entry.kind !== 'message' || entry.role !== 'user' || !own.has(entry.id)) continue;
      const at = time(entry.at);
      if (Number.isNaN(at) || at < marker || at - marker > CONTINUE_FOLD_WINDOW_MS) continue;
      if (earliest !== null && at >= earliest.at) continue;
      if (continueDigest(entry) === event.continue_sha256) earliest = { at, id: entry.id };
    }
    if (earliest) found.push({ marker: event.id, entry: earliest.id });
  }
  return found;
}

/** Adds pins for markers not yet pinned, oldest dropped past the limit. */
export function addPins(
  pins: readonly OwnPin[],
  session: string,
  found: ReadonlyArray<{ marker: number; entry: string }>,
): readonly OwnPin[] {
  const added = found.filter(
    (pin, index) =>
      !pins.some((kept) => kept.session === session && kept.marker === pin.marker) &&
      found.findIndex((other) => other.marker === pin.marker) === index,
  );
  if (added.length === 0) return pins;
  return [...pins, ...added.map((pin) => ({ session, ...pin }))].slice(-OWN_PIN_LIMIT);
}

/** The pinned record ids of one session. */
export function pinnedEntries(pins: readonly OwnPin[], session: string): string[] {
  return pins.filter((pin) => pin.session === session).map((pin) => pin.entry);
}

export function loadPins(storage: () => Storage = localStore): OwnPin[] {
  try {
    const raw = storage().getItem(pinsKey());
    if (raw === null) return [];
    const parsed = pinListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function storePins(pins: readonly OwnPin[], storage: () => Storage = localStore): void {
  try {
    if (pins.length > 0) storage().setItem(pinsKey(), JSON.stringify(pins));
    else storage().removeItem(pinsKey());
  } catch {
    /* The remembered ids in session storage still protect it for now. */
  }
}
