/**
 * The agent lane's gate (memory and history M12b). Agent work of a profile
 * goes to its history worker only when no owner request of that profile
 * waits: an owner search admitted and not started, or an owner resolve in
 * flight. `ready` resolves at once when none waits, else waits until `wake`
 * finds none.
 *
 * The gate holds no timer: each caller's own wait clock aborts its signal.
 * A waiter leaves its set when it fires, when its signal aborts
 * (`history_worker_cancelled`) or when `refuse` ends it. An empty set is
 * deleted, so nothing is kept for a profile with no waiter.
 */
import { HistoryError } from '../errors.js';

/** Agent operations of one profile: one running, three more in line, the next refused. */
export const AGENT_LANE = { running: 1, waiting: 3 } as const;

interface Waiter {
  resolve(): void;
  reject(error: Error): void;
}

export class AgentGate {
  private readonly waiters = new Map<string, Set<Waiter>>();

  /** `ownerWaiting(profile)` counts the owner's requests of `profile` that wait now. */
  constructor(private readonly ownerWaiting: (profile: string) => number) {}

  /** Resolves when no owner request of `profile` waits. */
  ready(profile: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new HistoryError('history_worker_cancelled'));
    if (this.ownerWaiting(profile) === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let set = this.waiters.get(profile);
      if (!set) {
        set = new Set();
        this.waiters.set(profile, set);
      }
      const own = set;
      const leave = () => {
        signal.removeEventListener('abort', onAbort);
        own.delete(waiter);
        if (own.size === 0 && this.waiters.get(profile) === own) this.waiters.delete(profile);
      };
      const waiter: Waiter = {
        resolve: () => {
          leave();
          resolve();
        },
        reject: (error) => {
          leave();
          reject(error);
        },
      };
      const onAbort = () => waiter.reject(new HistoryError('history_worker_cancelled'));
      signal.addEventListener('abort', onAbort, { once: true });
      own.add(waiter);
    });
  }

  /** Lets `profile`'s waiters go when no owner request of it waits now. */
  wake(profile: string): void {
    const set = this.waiters.get(profile);
    if (!set || this.ownerWaiting(profile) !== 0) return;
    for (const waiter of [...set]) waiter.resolve();
  }

  /** Ends every waiter of `profile`, or of every profile, with `error()`. */
  refuse(profile: string | null, error: () => Error): void {
    for (const [name, set] of [...this.waiters]) {
      if (profile !== null && name !== profile) continue;
      for (const waiter of [...set]) waiter.reject(error());
    }
  }

  /** Waiters held, for tests: none is left once every wait has ended. */
  get size(): number {
    let count = 0;
    for (const set of this.waiters.values()) count += set.size;
    return count;
  }
}
