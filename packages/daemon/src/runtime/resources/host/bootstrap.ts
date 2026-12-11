import { HostMemoryLedger, type HostMemoryIdentity } from './ledger.js';
import { initialHostMemoryCapacity, runtimeEssentialMemoryBytes } from './policy.js';

/** Must run before taking daemon-controller; initialisation proves no older launches exist. */
export function initialiseRuntimeMemory(home: string): void {
  HostMemoryLedger.initialise(home, initialHostMemoryCapacity()).close();
}

/** How long a launch waits for another writer to leave the zero-wait ledger. */
export const LAUNCH_MEMORY_CONTENTION_MS = 5000;
const LAUNCH_MEMORY_RETRY_MS = 25;

export interface LaunchMemoryTiming {
  /** Injected lateness for tests; defaults to a timer. */
  wait?: (ms: number) => Promise<void>;
  /** Injected clock for tests; defaults to `performance.now`. */
  now?: () => number;
  /**
   * True once the launcher is closing: a contended launch then refuses at
   * once instead of waiting out its bound. Nothing has been written by then.
   */
  cancelled?: () => boolean;
}

/**
 * Launch intent is durable first; admission is durable before any process dispatch.
 *
 * Owners open the same ledger with no busy timeout and write their own grants
 * whenever their buffers grow or trim, so a launch can meet SQLITE_BUSY from
 * an unrelated owner. It is waited out for a bounded time, like an owner's
 * own startup admission, rather than refusing the launch. A busy attempt is
 * treated as possibly committed, as RuntimeHostAllowance treats its own
 * grant changes: after one, an existing exact grant for this single-use
 * launch is observed as this launch's own, never written again, and the
 * write is retried only while no grant exists. Never reuse this loop for a
 * compare-and-set whose earlier revision is not zero. Every other error,
 * definitive exhaustion included, refuses at once.
 */
export async function reserveRuntimeLaunchMemory(
  home: string,
  identity: HostMemoryIdentity,
  launchBytes: number,
  timing: LaunchMemoryTiming = {},
): Promise<void> {
  const essential = runtimeEssentialMemoryBytes(launchBytes);
  const now = timing.now ?? (() => performance.now());
  const wait =
    timing.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const cancelled = timing.cancelled ?? (() => false);
  const deadline = now() + LAUNCH_MEMORY_CONTENTION_MS;
  let contended = false;
  for (;;) {
    try {
      reserveOnce(home, identity, essential, contended);
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY' || now() >= deadline) throw error;
      contended = true;
      if (cancelled()) throw new Error('Runtime launch admission was cancelled', { cause: error });
      await wait(LAUNCH_MEMORY_RETRY_MS);
      if (cancelled()) throw new Error('Runtime launch admission was cancelled', { cause: error });
    }
  }
}

function reserveOnce(
  home: string,
  identity: HostMemoryIdentity,
  essential: number,
  contended: boolean,
): void {
  const ledger = HostMemoryLedger.openExisting(home);
  if (!ledger) throw new Error('Host runtime memory accounting is not initialised');
  try {
    // A launch id is single-use. Existing credit can only be observed/recovered
    // by its owner, never overwritten by another dispatch attempt.
    const existing = ledger.readGrant(identity);
    if (existing) {
      if (contended && existing.revision === 1 && existing.bytes === essential) return;
      throw new Error('Runtime memory admission already exists');
    }
    if (!ledger.compareGrant(identity, 0, essential))
      throw new Error('Host runtime memory capacity is exhausted');
  } finally {
    ledger.close();
  }
}
