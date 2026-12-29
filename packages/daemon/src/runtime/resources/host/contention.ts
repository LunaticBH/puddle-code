import { HOST_MEMORY_JOURNAL_PENDING } from './storage.js';

/** How long a caller waits for another writer to leave the zero-wait ledger. */
export const HOST_MEMORY_CONTENTION_MS = 5000;
const HOST_MEMORY_RETRY_MS = 25;

export interface HostMemoryContentionTiming {
  /** Injected lateness for tests; defaults to a timer. */
  wait?: (ms: number) => Promise<void>;
  /** Injected clock for tests; defaults to `performance.now`. */
  now?: () => number;
  /**
   * True once the caller is closing: a contended attempt then refuses at once
   * instead of waiting out its bound.
   */
  cancelled?: () => boolean;
}

/**
 * Every process opens the host memory ledger with no busy timeout, and each
 * live owner writes its own grant whenever its buffers grow or trim, so any
 * other open can meet SQLITE_BUSY for a few milliseconds. This repeats
 * `attempt` while it throws SQLITE_BUSY, in 25 ms steps, for at most five
 * seconds, and never blocks the event loop. On Windows a rollback journal that
 * another writer is removing (HostMemoryJournalPending) is the same contention
 * and is waited out the same way. Every other error refuses at once.
 *
 * `attempt` receives whether an earlier attempt met contention. A busy write
 * may have committed, so an attempt that writes must observe the ledger again
 * before it writes and must not repeat a compare-and-set blindly. State that
 * the caller read before the first attempt must be read again inside a
 * contended attempt, since time has passed.
 */
export async function waitOutHostMemoryContention<T>(
  attempt: (contended: boolean) => T,
  cancelledMessage: string,
  timing: HostMemoryContentionTiming = {},
): Promise<T> {
  const now = timing.now ?? (() => performance.now());
  const wait =
    timing.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const cancelled = timing.cancelled ?? (() => false);
  const deadline = now() + HOST_MEMORY_CONTENTION_MS;
  let contended = false;
  for (;;) {
    try {
      return attempt(contended);
    } catch (error) {
      if (!hostMemoryBusy(error) || now() >= deadline) throw error;
      contended = true;
      if (cancelled()) throw new Error(cancelledMessage, { cause: error });
      await wait(HOST_MEMORY_RETRY_MS);
      if (cancelled()) throw new Error(cancelledMessage, { cause: error });
    }
  }
}

/** SQLITE_BUSY, or (Windows) another writer removing the rollback journal at that moment. */
export function hostMemoryBusy(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'SQLITE_BUSY' || code === HOST_MEMORY_JOURNAL_PENDING;
}
