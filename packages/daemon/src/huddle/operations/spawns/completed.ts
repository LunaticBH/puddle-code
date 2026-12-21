import { setTimeout as delay } from 'node:timers/promises';
import type { RuntimeIdentity } from '@puddle/shared';
import type { AutoContinueStore } from '../../../db/stores/auto-continue.js';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import type { RuntimeAttentionStore } from '../../../db/stores/runtime-attention.js';
import type { RuntimeStore } from '../../../db/stores/runtimes.js';
import type { SessionStore } from '../../../db/stores/sessions.js';

/**
 * How long a finished run waits for its agent's idle notification to be
 * claimed before it stops the agent anyway (A8). A stop request suppresses the
 * notification, so stopping first would leave the owner without one.
 */
export const COMPLETED_NOTIFICATION_WAIT_MS = 30_000;
const POLL_MS = 250;

/** What the `stop-completed` cleanup reads on the host (artifacts and schedules A8). */
export interface CompletedCleanupDeps {
  attention: Pick<RuntimeAttentionStore, 'claimed'>;
  limits: Pick<AutoContinueStore, 'cleanupHold'>;
  sessions: Pick<SessionStore, 'unattended'>;
  runtimes: Pick<RuntimeStore, 'get'>;
  /** Automatic continue's setting. Absent: treated as on. */
  profiles?: Pick<ProfileStore, 'getSettings'>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The bound, for tests only. Defaults to `COMPLETED_NOTIFICATION_WAIT_MS`. */
  waitMs?: number;
}

/**
 * Waits, bounded, until the runtime's current attention has been claimed for
 * delivery or the runtime no longer runs. False when the dispatcher lost its
 * owner connection meanwhile: the cleanup is then looked at again later.
 */
export async function awaitCompletedNotification(
  deps: CompletedCleanupDeps,
  runtimeId: string,
  current: () => boolean,
): Promise<boolean> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => delay(ms, undefined, { ref: false }));
  const deadline = now() + (deps.waitMs ?? COMPLETED_NOTIFICATION_WAIT_MS);
  for (;;) {
    if (!current()) return false;
    const owner = deps.runtimes.get(runtimeId);
    if (!owner || !['prepared', 'running'].includes(owner.state)) return true;
    if (deps.attention.claimed(runtimeId)) return true;
    const left = deadline - now();
    if (left <= 0) return true;
    await sleep(Math.min(POLL_MS, left));
  }
}

/**
 * Whether the finished run must leave its agent live, read with nothing
 * awaited before the stop is requested. The owner took the chat over (its
 * unattended mark is gone, A7), or automatic continue still has a limit of
 * it to decide or a switch of it under way.
 */
export function completedCleanupHolds(
  deps: CompletedCleanupDeps,
  owner: RuntimeIdentity,
  sessionId: string,
): boolean {
  if (!deps.sessions.unattended(sessionId)) return true;
  if (deps.profiles && !deps.profiles.getSettings(owner.profile_id).autoContinue) return false;
  return deps.limits.cleanupHold(owner.runtime_id);
}
