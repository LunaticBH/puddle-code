/**
 * The request flood guard of the agent peer routes (peer agents X11, roadmap
 * 3.6, "Request flood guard"). It is not an owner limit and has no setting.
 * It keeps one looping agent from flooding the daemon with cheap reads.
 *
 * - Keyed by the caller's placement, so a token's rotation keeps the counts.
 * - Only cheap requests reach it: the probe, whoami, guide, peers, chats, a
 *   chat's status, the asks list, reply, observe, and a wait that returns at
 *   once. Starts, asks, set, move, relay, stop, cancel, ack, report and a wait
 *   that stays open never do, so it never refuses real work.
 * - At most `perMinute` cheap requests of one caller in any `windowMs`. One
 *   more is refused with the seconds until the oldest leaves the window.
 * - At most `running` cheap requests of one caller at once. The next waits for
 *   a slot, in order, and is never refused for it. A request whose client
 *   leaves stops waiting.
 * - Entries share one map of at most `tracked` callers, oldest use first. Each
 *   admission sweeps at most eight of the stalest, so memory stays bounded by
 *   the requests themselves. Counting uses stored times, with no timer.
 *
 * Nothing here holds a token or a request: an entry is a key, its times, a
 * count and the waiters' wake-up functions.
 */

export const PEER_FLOOD = {
  windowMs: 60_000,
  perMinute: 600,
  running: 32,
  tracked: 1_024,
} as const;

/** Entries looked at by one admission's sweep. */
const SWEEP = 8;

/** A cheap request over the per-minute bound: answer 429 with `Retry-After`. */
export class PeerRateLimited extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('rate_limited');
    this.name = 'PeerRateLimited';
  }
}

/** The client left while its request waited for a slot. */
export class PeerSlotAbandoned extends Error {
  constructor() {
    super('peer request abandoned');
    this.name = 'PeerSlotAbandoned';
  }
}

interface Entry {
  /** Admission times inside the window, oldest first. */
  times: number[];
  /** Holding a slot and not released. */
  running: number;
  /** Waiting for a slot, in arrival order. */
  waiting: Array<() => void>;
}

export interface PeerSlot {
  /** Idempotent: frees the slot for the next waiter. */
  release(): void;
}

export class PeerFloodGuard {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Admits one cheap request of `caller`. Throws `PeerRateLimited` over the
   * per-minute bound, else resolves with a slot once one is free. Rejects with
   * `PeerSlotAbandoned` when `signal` aborts while it waits.
   */
  admit(caller: string, signal?: AbortSignal): Promise<PeerSlot> {
    const now = this.now();
    const floor = now - PEER_FLOOD.windowMs;
    this.sweep(floor, caller);
    let entry = this.entries.get(caller);
    if (entry) prune(entry, floor);
    if (entry && entry.times.length >= PEER_FLOOD.perMinute)
      return Promise.reject(new PeerRateLimited(retry(entry, now)));
    if (!entry && this.entries.size >= PEER_FLOOD.tracked)
      return Promise.reject(new PeerRateLimited(60));
    if (signal?.aborted) return Promise.reject(new PeerSlotAbandoned());
    entry ??= { times: [], running: 0, waiting: [] };
    entry.times.push(now);
    // Delete, then set: map order stays oldest use first for the sweep.
    this.entries.delete(caller);
    this.entries.set(caller, entry);
    const own = entry;
    if (own.running < PEER_FLOOD.running) {
      own.running += 1;
      return Promise.resolve(this.slot(caller, own));
    }
    return new Promise<PeerSlot>((resolve, reject) => {
      const wake = () => {
        signal?.removeEventListener('abort', abandon);
        own.running += 1;
        resolve(this.slot(caller, own));
      };
      const abandon = () => {
        const at = own.waiting.indexOf(wake);
        if (at >= 0) own.waiting.splice(at, 1);
        reject(new PeerSlotAbandoned());
      };
      own.waiting.push(wake);
      signal?.addEventListener('abort', abandon, { once: true });
    });
  }

  /** Callers tracked. For tests. */
  size(): number {
    return this.entries.size;
  }

  private slot(caller: string, entry: Entry): PeerSlot {
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        entry.running -= 1;
        const next = entry.waiting.shift();
        if (next) next();
        else if (entry.running === 0 && entry.times.length === 0)
          if (this.entries.get(caller) === entry) this.entries.delete(caller);
      },
    };
  }

  /** Deletes up to `SWEEP` of the stalest other entries that hold no recent time, slot or waiter. */
  private sweep(floor: number, skip: string): void {
    let looked = 0;
    // Deleting the entry being visited is safe while a Map is iterated.
    for (const [key, entry] of this.entries) {
      if (looked >= SWEEP) break;
      if (key === skip) continue;
      looked += 1;
      prune(entry, floor);
      if (entry.times.length === 0 && entry.running === 0 && entry.waiting.length === 0)
        this.entries.delete(key);
    }
  }
}

function prune(entry: Entry, floor: number): void {
  let drop = 0;
  while (drop < entry.times.length && entry.times[drop]! <= floor) drop += 1;
  if (drop > 0) entry.times.splice(0, drop);
}

/** Whole seconds until the oldest time leaves the window, 1 to 60. */
function retry(entry: Entry, now: number): number {
  const seconds = Math.ceil((entry.times[0]! + PEER_FLOOD.windowMs - now) / 1000);
  return Math.min(60, Math.max(1, seconds));
}
