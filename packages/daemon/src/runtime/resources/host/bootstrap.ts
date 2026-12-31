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
 * Yield on transient writer contention while the caller retains its launch claim.
 *
 * The fork's shared wait (`contention.ts`) keeps upstream's bound and step, and
 * also waits out a rollback journal another writer is removing (Windows) and
 * stops at once when the launcher closes.
 */
export async function admitRuntimeLaunchMemory(
  home: string,
  identity: HostMemoryIdentity,
  launchBytes: number,
  timing: LaunchMemoryTiming = {},
): Promise<void> {
  // Every attempt reopens the sealed ledger and proves this launch has no
  // grant. An uncertain committed grant is refused, never overwritten or
  // treated as permission to dispatch another process.
  await waitOutHostMemoryContention(
    () => reserveRuntimeLaunchMemory(home, identity, launchBytes),
    'Runtime launch admission was cancelled',
    timing,
  );
}

/** Launch intent is durable first; admission is durable before any process dispatch. */
export function reserveRuntimeLaunchMemory(
  home: string,
  identity: HostMemoryIdentity,
  launchBytes: number,
): void {
  const ledger = HostMemoryLedger.openExisting(home);
  if (!ledger) throw new Error('Host runtime memory accounting is not initialised');
  try {
    // A launch id is single-use. Existing credit can only be observed/recovered
    // by its owner, never overwritten by another dispatch attempt.
    if (ledger.readGrant(identity)) throw new Error('Runtime memory admission already exists');
    if (!ledger.compareGrant(identity, 0, runtimeEssentialMemoryBytes(launchBytes)))
      throw new Error('Host runtime memory capacity is exhausted');
  } finally {
    ledger.close();
  }
}
