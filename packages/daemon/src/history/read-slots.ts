/**
 * A small admission for history reads that use a profile's worker (memory
 * and history M9a): at most `running` handed to the worker and at most
 * `waiting` more in line on the daemon's thread, per key. Anything past that
 * is refused at once. Search uses it with 2 and 8. M9b uses it again with
 * other bounds.
 *
 * A slot is held from `take` until its `release`, which is idempotent. A
 * waiting slot that is released leaves the line. `refuse` rejects every slot
 * still in line. Nothing here holds a timer: the caller's wait clock does.
 */

export interface ReadSlot {
  /** Resolves when the slot may run. Rejects with the error `refuse` gave while it waited. */
  readonly ready: Promise<void>;
  /** Whether the slot runs now, rather than waits. */
  readonly running: boolean;
  /** Frees a running slot for the next in line, or leaves the line. */
  release(): void;
}

interface Waiter {
  start(): void;
  refuse(error: Error): void;
}

interface KeySlots {
  running: number;
  line: Waiter[];
}

export class ReadSlots {
  private readonly keys = new Map<string, KeySlots>();

  constructor(
    readonly runningLimit: number,
    readonly waitingLimit: number,
  ) {}

  /** A slot for `key`, running or in line, or null when both are full. */
  take(key: string): ReadSlot | null {
    let slots = this.keys.get(key);
    if (!slots) {
      slots = { running: 0, line: [] };
      this.keys.set(key, slots);
    }
    const own = slots;
    let state: 'running' | 'waiting' | 'done';
    let start!: () => void;
    let fail!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      start = resolve;
      fail = reject;
    });
    // A refused slot's promise may never be awaited.
    ready.catch(() => undefined);
    const waiter: Waiter = {
      start: () => {
        state = 'running';
        own.running += 1;
        start();
      },
      refuse: (error) => {
        state = 'done';
        fail(error);
      },
    };
    if (own.running < this.runningLimit) {
      state = 'running';
      own.running += 1;
      start();
    } else if (own.line.length < this.waitingLimit) {
      state = 'waiting';
      own.line.push(waiter);
    } else {
      this.forget(key);
      return null;
    }
    const slot: ReadSlot = {
      ready,
      get running() {
        return state === 'running';
      },
      release: () => {
        if (state === 'waiting') {
          state = 'done';
          own.line.splice(own.line.indexOf(waiter), 1);
          fail(new Error('left the line'));
        } else if (state === 'running') {
          state = 'done';
          own.running -= 1;
          own.line.shift()?.start();
        }
        this.forget(key);
      },
    };
    return slot;
  }

  /** Rejects every slot of `key` still in line, or of every key, with `error()`. */
  refuse(key: string | null, error: () => Error): void {
    for (const [name, slots] of [...this.keys]) {
      if (key !== null && name !== key) continue;
      for (const waiter of slots.line.splice(0)) waiter.refuse(error());
      this.forget(name);
    }
  }

  /** Running and waiting slots of `key`. For tests. */
  counts(key: string): { running: number; waiting: number } {
    const slots = this.keys.get(key);
    return { running: slots?.running ?? 0, waiting: slots?.line.length ?? 0 };
  }

  /** How many keys hold an entry. For tests: none is left once every slot is released. */
  get size(): number {
    return this.keys.size;
  }

  private forget(key: string): void {
    const slots = this.keys.get(key);
    if (slots && slots.running === 0 && slots.line.length === 0) this.keys.delete(key);
  }
}
