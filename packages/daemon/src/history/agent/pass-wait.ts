/**
 * An agent request's wait for a running index pass (memory and history F1).
 *
 * The index reads transcripts only in a pass, and an agent's demand starts
 * one only now and then (S9 as amended by F1). A search that answered at once
 * while its pass ran would read the index as it stood before, and report
 * `building`. So an agent search, and a context call on a chat link, first
 * waits up to `AGENT_PASS_WAIT_MS` for a pass that runs or is about to run.
 *
 * - The wait holds no slot of any lane: the owner's work never waits on it,
 *   and other agents' requests keep their own clocks.
 * - With no pass running or waiting it keeps nothing and returns null, so the
 *   caller goes on synchronously as before.
 * - It ends at the pass's end, at its bound (both resolve), at its request's
 *   abort (`history_worker_cancelled`), or when the search service refuses it
 *   for a pause, shutdown or profile deletion. Every exit clears its one timer,
 *   its one abort listener and its pass-end listener, and drops its entry.
 *
 * Nothing here logs.
 */
import { HistoryError } from '../errors.js';
import type { HistoryClock } from '../worker/host.js';

/** How long an agent request waits for a running index pass (F1). */
export const AGENT_PASS_WAIT_MS = 5_000;

export interface PassSource {
  onPassEnd(profile: string, listener: () => void): (() => void) | null;
}

interface Entry {
  leave(): void;
  reject(error: Error): void;
}

export class AgentPassWaits {
  private readonly waits = new Map<string, Set<Entry>>();

  constructor(
    private readonly clock: HistoryClock,
    private readonly boundMs: number = AGENT_PASS_WAIT_MS,
  ) {}

  /**
   * Null, synchronously and with nothing kept, when no pass runs or waits. Else a
   * promise that resolves when the pass ends or the bound passes, and rejects on
   * abort or refuse.
   */
  wait(profile: string, source: PassSource, signal?: AbortSignal): Promise<void> | null {
    if (signal?.aborted === true)
      return Promise.reject(new HistoryError('history_worker_cancelled'));
    let settle: ((error: Error | null) => void) | null = null;
    let ended = false;
    const remove = source.onPassEnd(profile, () => {
      if (settle) settle(null);
      else ended = true;
    });
    if (remove === null) return null;
    return new Promise<void>((resolve, reject) => {
      let left = false;
      let timer: unknown = null;
      const onAbort = () => entry.reject(new HistoryError('history_worker_cancelled'));
      const entry: Entry = {
        leave: () => {
          if (left) return;
          left = true;
          if (timer !== null) this.clock.clearTimeout(timer);
          timer = null;
          signal?.removeEventListener('abort', onAbort);
          remove();
          const set = this.waits.get(profile);
          set?.delete(entry);
          if (set?.size === 0) this.waits.delete(profile);
        },
        reject: (error) => {
          if (left) return;
          entry.leave();
          reject(error);
        },
      };
      settle = (error) => {
        if (error) {
          entry.reject(error);
          return;
        }
        if (left) return;
        entry.leave();
        resolve();
      };
      // The source told its end while it was being asked: nothing to wait for.
      if (ended) {
        left = true;
        remove();
        resolve();
        return;
      }
      const set = this.waits.get(profile) ?? new Set<Entry>();
      set.add(entry);
      this.waits.set(profile, set);
      timer = this.clock.setTimeout(() => {
        timer = null;
        settle?.(null);
      }, this.boundMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Rejects every wait of `profile`, or of every profile, with `error()`. */
  refuse(profile: string | null, error: () => Error): void {
    const sets =
      profile === null ? [...this.waits.values()] : [this.waits.get(profile) ?? new Set<Entry>()];
    for (const set of sets) for (const entry of [...set]) entry.reject(error());
  }

  /** Waits held. Counts only, for tests. */
  get size(): number {
    let held = 0;
    for (const set of this.waits.values()) held += set.size;
    return held;
  }
}
