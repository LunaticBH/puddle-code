/** The read delay of an exact ask without a wake source, and the first fallback of one with it. */
export const ASK_READ_MS = 100;
/** A woken ask's fallback read doubles from `ASK_READ_MS` up to this (peer agents X30). */
export const ASK_FALLBACK_MAX_MS = 2_000;

/**
 * Wakes an exact ask when its result commits. `next` resolves on the event and
 * never settles after `signal` aborts. `RuntimeResultSettles` is the store's.
 */
export interface TurnWakeSource {
  next(runtimeId: string, turn: number, signal: AbortSignal): Promise<void>;
}
