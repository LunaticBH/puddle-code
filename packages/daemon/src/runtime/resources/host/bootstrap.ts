import { HostMemoryLedger, type HostMemoryIdentity } from './ledger.js';
import { initialHostMemoryCapacity, runtimeEssentialMemoryBytes } from './policy.js';
import { waitOutHostMemoryContention, type HostMemoryContentionTiming } from './contention.js';

/** Must run before taking daemon-controller; initialisation proves no older launches exist. */
export function initialiseRuntimeMemory(home: string): void {
  HostMemoryLedger.initialise(home, initialHostMemoryCapacity()).close();
}

/**
 * `cancelled` is true once the launcher is closing: a contended launch then
 * refuses at once instead of waiting out its bound.
 */
export type LaunchMemoryTiming = HostMemoryContentionTiming;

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
  await waitOutHostMemoryContention(
    (contended) => reserveOnce(home, identity, essential, contended),
    'Runtime launch admission was cancelled',
    timing,
  );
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
