import type { RuntimeIdentity } from '@puddle/shared';
import { HostMemoryLedger } from './ledger.js';
import { initialHostMemoryCapacity, runtimeEssentialMemoryBytes } from './policy.js';

/** Must run before taking daemon-controller; initialisation proves no older launches exist. */
export function initialiseRuntimeMemory(home: string): void {
  HostMemoryLedger.initialise(home, initialHostMemoryCapacity()).close();
}

/** Yield on transient writer contention while the caller retains its launch claim. */
export async function admitRuntimeLaunchMemory(
  home: string,
  identity: RuntimeIdentity,
  launchBytes: number,
): Promise<void> {
  const deadline = performance.now() + 5000;
  for (;;) {
    try {
      reserveRuntimeLaunchMemory(home, identity, launchBytes);
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY' || performance.now() >= deadline)
        throw error;
      // Every attempt reopens the sealed ledger and proves this launch has no
      // grant. An uncertain committed grant is refused, never overwritten or
      // treated as permission to dispatch another process.
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
  }
}

/** Launch intent is durable first; admission is durable before any process dispatch. */
export function reserveRuntimeLaunchMemory(
  home: string,
  identity: RuntimeIdentity,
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
