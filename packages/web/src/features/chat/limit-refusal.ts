/**
 * Why automatic continue did not move a session at its usage limit (fork 77,
 * K3), from the `auto_continue_reason` of the daemon's notice, for the chat's
 * limit banner. Kept in this window's memory only, newest per session, for
 * the latest sessions. Every window and the phone receive the same notice, so
 * they say the same. A window opened after it shows the ordinary banner.
 * No React here: the socket manager records into it (`use-limit-refusal.ts`
 * reads it in a component).
 */

export interface LimitRefusal {
  reason: string;
  /** When this window received it, by its own clock. */
  at: number;
}

/** The most sessions whose reason is kept. */
const KEPT = 64;
/**
 * How far the host's clock may run ahead of this one: a reason received this
 * long before the limit's recorded time still belongs to it.
 */
const CLOCK_SKEW_MS = 5 * 60_000;

const refusals = new Map<string, LimitRefusal>();
const listeners = new Set<() => void>();

export function recordLimitRefusal(session: string, reason: string, at = Date.now()): void {
  refusals.delete(session);
  refusals.set(session, { reason, at });
  while (refusals.size > KEPT) refusals.delete(refusals.keys().next().value!);
  for (const listener of [...listeners]) listener();
}

export function limitRefusalOf(session: string): LimitRefusal | null {
  return refusals.get(session) ?? null;
}

export function subscribeLimitRefusals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forgets every reason. */
export function clearLimitRefusals(): void {
  refusals.clear();
}

/**
 * The reason to show beside the session's limit, or null: only while the
 * session has a limit, and only one received after that limit was recorded.
 */
export function limitRefusal(
  refusal: LimitRefusal | null,
  limitReachedAt: string | null,
): string | null {
  if (refusal === null || !limitReachedAt) return null;
  const limit = Date.parse(limitReachedAt);
  if (Number.isNaN(limit)) return null;
  return refusal.at >= limit - CLOCK_SKEW_MS ? refusal.reason : null;
}
