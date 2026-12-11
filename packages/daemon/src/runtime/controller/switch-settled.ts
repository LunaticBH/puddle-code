import type { RuntimeBinding } from '../../db/stores/runtimes.js';
import type { RuntimeClient } from '../transport/client.js';

/** How long a native switch waits for its new placement's runtime to settle. */
export const SWITCH_SETTLE_WAIT_MS = 10_000;
const FIRST_POLL_MS = 50;
const LONGEST_POLL_MS = 500;

export interface SwitchSettledDeps {
  reconciler: { refresh(id: string): Promise<void>; pendingIds(): string[] };
  connections: { get(id: string): Pick<RuntimeClient, 'request'> | null };
  runtimes: { get(id: string): RuntimeBinding | null | undefined };
}

export interface SwitchSettledTiming {
  /** Injected lateness for tests; defaults to a timer. */
  wait?: (ms: number) => Promise<void>;
  /** Injected clock for tests; defaults to `performance.now`. */
  now?: () => number;
}

/**
 * Whether the runtime that a native new/clear/fork moved has confirmed its
 * new placement, so the original conversation may be resumed beside it.
 *
 * One refresh is asked for. When the reconciler still lists the runtime as
 * pending afterwards (a storage or adoption retry, or a connection that has
 * not come back yet), this waits, for a bounded time, for the reconciler's
 * own retries to settle it, rather than answering no at once: a no means the
 * original conversation is not resumed at all. The wait only observes. It
 * neither refreshes again nor writes anything, and it ends as soon as `open`
 * is false. The owner's acknowledged binding is read only after it settles.
 */
export async function runtimeSwitchSettled(
  deps: SwitchSettledDeps,
  id: string,
  open: () => boolean,
  timing: SwitchSettledTiming = {},
): Promise<boolean> {
  const now = timing.now ?? (() => performance.now());
  const wait =
    timing.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  await deps.reconciler.refresh(id);
  const deadline = now() + SWITCH_SETTLE_WAIT_MS;
  let delay = FIRST_POLL_MS;
  let client = deps.connections.get(id);
  while (!client || deps.reconciler.pendingIds().includes(id)) {
    if (!open() || now() >= deadline) return false;
    await wait(delay);
    delay = Math.min(delay * 2, LONGEST_POLL_MS);
    client = deps.connections.get(id);
  }
  if (!open()) return false;
  // The state cached before bind-placement still names the old segment.
  // Read the owner's acknowledged binding before starting another owner.
  const reply = await client.request({ t: 'inspect' });
  const current = deps.runtimes.get(id);
  return (
    reply.t === 'state' &&
    !!current &&
    reply.state.binding?.session_id === current.active_session_id &&
    reply.state.binding.segment_id === current.active_segment_id
  );
}
