/**
 * Request limits of the agent history routes (memory and history M12b,
 * contract S8 and T3), counted when a request is admitted, from stored times,
 * with no timer.
 *
 * - Keyed by runtime id, not by token, so a token's rotation keeps the counts.
 * - At most `runningPerGrant` requests of one runtime run at once: the next is
 *   refused at once and never waits.
 * - At most `perGrant` admitted requests of one runtime and `perProfile` of one
 *   profile in any `windowMs`. Only admitted requests are recorded, so an agent
 *   that backs off recovers.
 * - Runtime and profile entries share one map of at most `tracked` entries,
 *   oldest use first. Each admission sweeps at most eight of the stalest, so
 *   memory stays bounded by the requests themselves.
 *
 * Nothing here logs or holds a token: an entry is a key, its times and a count.
 */

export const AGENT_HISTORY_RATE = {
  windowMs: 60_000,
  perGrant: 30,
  perProfile: 60,
  runningPerGrant: 2,
  tracked: 1_024,
} as const;

/** Entries looked at by one admission's sweep. */
const SWEEP = 8;

/** A request over a limit: answer 429 with `Retry-After`. */
export class AgentHistoryLimited extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('history_agent_limited');
    this.name = 'AgentHistoryLimited';
  }
}

interface Entry {
  /** Admission times inside the window, oldest first. */
  times: number[];
  /** Admitted and not released. Only runtime entries count it. */
  running: number;
  /** The profile a runtime entry belongs to, or its own id for a profile entry. */
  profile: string;
}

const runtimeKey = (runtime: string) => `r\u0000${runtime}`;
const profileKey = (profile: string) => `p\u0000${profile}`;

export class AgentRequestLimits {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Admits one request of `runtime` in `profile`, or throws
   * `AgentHistoryLimited`. The ticket's `release` is idempotent.
   */
  admit(profile: string, runtime: string): { release(): void } {
    const now = this.now();
    const floor = now - AGENT_HISTORY_RATE.windowMs;
    const rk = runtimeKey(runtime);
    const pk = profileKey(profile);
    this.sweep(floor, rk, pk);
    let own = this.entries.get(rk);
    let shared = this.entries.get(pk);
    if (own) prune(own, floor);
    if (shared) prune(shared, floor);
    if (own && own.running >= AGENT_HISTORY_RATE.runningPerGrant) throw new AgentHistoryLimited(1);
    let wait = 0;
    if (own && own.times.length >= AGENT_HISTORY_RATE.perGrant) wait = retry(own, now);
    if (shared && shared.times.length >= AGENT_HISTORY_RATE.perProfile)
      wait = Math.max(wait, retry(shared, now));
    if (wait > 0) throw new AgentHistoryLimited(wait);
    const needed = (own ? 0 : 1) + (shared ? 0 : 1);
    if (this.entries.size + needed > AGENT_HISTORY_RATE.tracked) throw new AgentHistoryLimited(60);
    own ??= { times: [], running: 0, profile };
    shared ??= { times: [], running: 0, profile };
    own.times.push(now);
    shared.times.push(now);
    own.running += 1;
    // Delete, then set: map order stays oldest use first for the sweep.
    this.entries.delete(rk);
    this.entries.set(rk, own);
    this.entries.delete(pk);
    this.entries.set(pk, shared);
    const entry = own;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        // After `forget` the entry is gone: nothing changes and nothing is recreated.
        if (this.entries.get(rk) === entry) entry.running -= 1;
      },
    };
  }

  /** Profile deletion: drops the profile's entry and its runtimes' entries. */
  forget(profile: string): void {
    for (const [key, entry] of [...this.entries])
      if (entry.profile === profile) this.entries.delete(key);
  }

  /** Entries tracked. For tests. */
  size(): number {
    return this.entries.size;
  }

  /** Deletes up to `SWEEP` of the stalest other entries that hold no recent time and nothing running. */
  private sweep(floor: number, ...skip: string[]): void {
    let looked = 0;
    // Deleting the entry being visited is safe while a Map is iterated.
    for (const [key, entry] of this.entries) {
      if (looked >= SWEEP) break;
      if (skip.includes(key)) continue;
      looked += 1;
      prune(entry, floor);
      if (entry.times.length === 0 && entry.running === 0) this.entries.delete(key);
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
  const seconds = Math.ceil((entry.times[0]! + AGENT_HISTORY_RATE.windowMs - now) / 1000);
  return Math.min(60, Math.max(1, seconds));
}
