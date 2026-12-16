/**
 * `history-import` progress, coalesced on the daemon's side (memory and
 * history M5, roadmap section 4.2): at most one event per import each
 * `HISTORY_EVENT_INTERVAL_MS`, so four a second, and the newest state is never
 * lost. A state that arrives within the interval waits for one timer, which
 * then sends the newest state held. The final state is sent at once and
 * cancels the timer. No timer runs while no import is running.
 */

export const HISTORY_EVENT_INTERVAL_MS = 250;

export interface EventTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: EventTimers = {
  set: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref?.();
    return timer;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

interface Slot<T> {
  /** When the last event of this key was sent. */
  sentAt: number;
  pending: T | null;
  timer: unknown;
}

export class CoalescedEvents<T> {
  private readonly slots = new Map<string, Slot<T>>();
  private readonly clock: () => number;
  private readonly timers: EventTimers;

  constructor(
    private readonly send: (value: T) => void,
    options: { clock?: () => number; timers?: EventTimers } = {},
  ) {
    this.clock = options.clock ?? (() => performance.now());
    this.timers = options.timers ?? realTimers;
  }

  /** A running state: sent now, or held for the end of the interval. */
  progress(key: string, value: T): void {
    const now = this.clock();
    const slot = this.slots.get(key);
    if (!slot) {
      this.slots.set(key, { sentAt: now, pending: null, timer: null });
      this.emit(value);
      return;
    }
    const due = slot.sentAt + HISTORY_EVENT_INTERVAL_MS;
    if (slot.timer === null && now >= due) {
      slot.sentAt = now;
      this.emit(value);
      return;
    }
    slot.pending = value;
    if (slot.timer !== null) return;
    slot.timer = this.timers.set(() => this.flush(key), Math.max(0, due - now));
  }

  /** The final state: sent at once, and the key forgotten. */
  final(key: string, value: T): void {
    const slot = this.slots.get(key);
    if (slot?.timer != null) this.timers.clear(slot.timer);
    this.slots.delete(key);
    this.emit(value);
  }

  /** Timers held, for tests. */
  pendingTimers(): number {
    let count = 0;
    for (const slot of this.slots.values()) if (slot.timer !== null) count++;
    return count;
  }

  private flush(key: string): void {
    const slot = this.slots.get(key);
    if (!slot) return;
    slot.timer = null;
    if (slot.pending === null) return;
    const value = slot.pending;
    slot.pending = null;
    slot.sentAt = this.clock();
    this.emit(value);
  }

  private emit(value: T): void {
    try {
      this.send(value);
    } catch {
      // A listener's failure is its own.
    }
  }
}
