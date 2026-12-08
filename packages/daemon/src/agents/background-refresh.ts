/**
 * Values that are slow to read (an agent process, a history scan), kept per
 * key and refreshed behind the reader (roadmap responsiveness, D3). A read
 * answers at once from the last result and says how old it is. A refresh
 * starts one run per key at a time, never on a timer: only a reader starts
 * one. Provider-neutral: what a run does belongs to the caller.
 *
 * A failed run is kept for its own time to live, so a failing item is not
 * asked again on every read, and the last good value stays beside it with
 * its capture time. Clearing a key drops its value and any run in flight:
 * a result that arrives afterwards is discarded, and the key's next run
 * starts only once the dropped one has ended. The map is bounded and
 * evicts the least recently used key.
 */

export interface CachedReading<V> {
  /** The last value a run returned, or undefined before the first success. */
  value: V | undefined;
  /** When `value` was read, in epoch milliseconds, or null without one. */
  capturedAt: number | null;
  /** When the last run ended, or null before the first. */
  checkedAt: number | null;
  /** Whether the last run failed. `value` is then older than `checkedAt`. */
  failed: boolean;
  /** Whether the last run ended within its time to live. */
  fresh: boolean;
  /** Whether a run is in flight. */
  running: boolean;
}

export interface BackgroundRefreshOptions {
  successTtlMs: number;
  failureTtlMs: number;
  maxKeys: number;
  now?: () => number;
}

interface Entry<V> {
  value: V | undefined;
  capturedAt: number | null;
  checkedAt: number | null;
  failed: boolean;
}

interface Run<V> {
  promise: Promise<CachedReading<V>>;
}

export class BackgroundRefresh<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private readonly running = new Map<string, Run<V>>();
  /** Cleared runs still in flight, per key: a key's next run waits for them. */
  private readonly draining = new Map<string, Promise<void>>();
  private readonly now: () => number;

  constructor(private readonly options: BackgroundRefreshOptions) {
    this.now = options.now ?? Date.now;
  }

  /** What there is for `key` now. Never starts a run. */
  read(key: string): CachedReading<V> {
    const entry = this.entries.get(key);
    if (entry) {
      // Recency: a key that is read stays when others are evicted.
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    const ttl = entry?.failed ? this.options.failureTtlMs : this.options.successTtlMs;
    return {
      value: entry?.value,
      capturedAt: entry?.capturedAt ?? null,
      checkedAt: entry?.checkedAt ?? null,
      failed: entry?.failed ?? false,
      fresh: entry?.checkedAt != null && this.now() - entry.checkedAt < ttl,
      running: this.running.has(key),
    };
  }

  /**
   * Starts a run for `key` unless one is in flight (its promise is returned)
   * or the last one is still fresh (null). The promise never rejects: it
   * resolves with the reading once the run has ended.
   */
  refresh(key: string, run: () => Promise<V>): Promise<CachedReading<V>> | null {
    const pending = this.running.get(key);
    if (pending) return pending.promise;
    if (this.read(key).fresh) return null;
    // Registered before the run starts, so even a run that throws at once is the key's own.
    const token = {} as Run<V>;
    this.running.set(key, token);
    // A cleared run may still be alive (an agent process): the new one waits for it.
    const drain = this.draining.get(key);
    token.promise = drain
      ? drain.then(() => this.settle(key, token, run))
      : this.settle(key, token, run);
    return token.promise;
  }

  private async settle(
    key: string,
    token: Run<V>,
    run: () => Promise<V>,
  ): Promise<CachedReading<V>> {
    // Cleared while it waited for an older run to end: it never starts.
    if (this.running.get(key) !== token) return this.read(key);
    let outcome: { ok: true; value: V } | { ok: false };
    try {
      outcome = { ok: true, value: await run() };
    } catch {
      outcome = { ok: false };
    }
    // A clear (or a newer run after it) owns the key now: drop this result.
    if (this.running.get(key) !== token) return this.read(key);
    this.running.delete(key);
    const at = this.now();
    const previous = this.entries.get(key);
    this.store(
      key,
      outcome.ok
        ? { value: outcome.value, capturedAt: at, checkedAt: at, failed: false }
        : {
            value: previous?.value,
            capturedAt: previous?.capturedAt ?? null,
            checkedAt: at,
            failed: true,
          },
    );
    return this.read(key);
  }

  /** The fresh reading, or the one the run in flight (or a new run) ends with. */
  async current(key: string, run: () => Promise<V>): Promise<CachedReading<V>> {
    return (await this.refresh(key, run)) ?? this.read(key);
  }

  /**
   * Forgets `key`: its value and any run in flight, whose result is then
   * dropped. That run is not stopped, so the key's next run starts only once
   * it has ended: one run per key at a time holds across a clear.
   */
  clear(key: string): void {
    this.entries.delete(key);
    const run = this.running.get(key);
    if (!run) return;
    this.running.delete(key);
    const before = this.draining.get(key);
    const drain = Promise.all([before, run.promise]).then(() => undefined);
    this.draining.set(key, drain);
    void drain.then(() => {
      if (this.draining.get(key) === drain) this.draining.delete(key);
    });
  }

  private store(key: string, entry: Entry<V>): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.options.maxKeys) {
      this.entries.delete(this.entries.keys().next().value!);
    }
  }
}
