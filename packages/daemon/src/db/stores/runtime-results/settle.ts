import type { Db } from '../../db.js';

const SETTLED = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

/**
 * In-process settle event for retained turn results (peer agents X30).
 *
 * `noted` is called by the store inside the transaction that writes a settled
 * result. The event fires in a microtask, after the outermost synchronous
 * transaction has committed or rolled back, and only when the committed row
 * reads settled. Nothing is queued while nobody waits on that turn, so it adds
 * no work to puddlang or huddle turns. A missed event is harmless: waiters keep
 * a fallback read of their own.
 */
export class RuntimeResultSettles {
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly pending = new Set<string>();
  private queued = false;

  constructor(private readonly db: Db) {}

  /** Resolves when a settled result for this turn commits. Never settles after `signal` aborts. */
  next(runtimeId: string, turn: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      if (signal.aborted) return;
      const key = keyOf(runtimeId, turn);
      const remove = () => {
        signal.removeEventListener('abort', remove);
        const set = this.waiters.get(key);
        if (!set) return;
        set.delete(wake);
        if (set.size === 0) this.waiters.delete(key);
      };
      const wake = () => {
        remove();
        resolve();
      };
      let set = this.waiters.get(key);
      if (!set) this.waiters.set(key, (set = new Set()));
      set.add(wake);
      signal.addEventListener('abort', remove, { once: true });
    });
  }

  /** Number of open waiters, for tests and idle checks. */
  waiting(): number {
    let count = 0;
    for (const set of this.waiters.values()) count += set.size;
    return count;
  }

  noted(runtimeId: string, turn: number): void {
    const key = keyOf(runtimeId, turn);
    if (!this.waiters.has(key)) return;
    this.pending.add(key);
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => this.flush());
  }

  private flush(): void {
    this.queued = false;
    const keys = [...this.pending];
    this.pending.clear();
    // A synchronous transaction cannot still be open here. A manual BEGIN held
    // across an await could be: then the waiters' fallback read finds it.
    if (!this.db.open || this.db.inTransaction) return;
    const read = this.db.prepare(
      "SELECT json_extract(result, '$.status') AS status FROM runtime_turns WHERE runtime_id = ? AND turn = ?",
    );
    for (const key of keys) {
      const set = this.waiters.get(key);
      if (!set) continue;
      const [runtimeId, turn] = parseKey(key);
      let status: unknown;
      try {
        status = (read.get(runtimeId, turn) as { status: unknown } | undefined)?.status;
      } catch {
        continue; // The fallback read will report the failure.
      }
      if (typeof status !== 'string' || !SETTLED.has(status)) continue; // Rolled back.
      for (const wake of [...set]) wake();
    }
  }
}

const keyOf = (runtimeId: string, turn: number) => `${turn}:${runtimeId}`;
function parseKey(key: string): [string, number] {
  const at = key.indexOf(':');
  return [key.slice(at + 1), Number(key.slice(0, at))];
}

const shared = new WeakMap<Db, RuntimeResultSettles>();

/** One settle source per open database, shared by every store and caller in this process. */
export function resultSettles(db: Db): RuntimeResultSettles {
  let settles = shared.get(db);
  if (!settles) shared.set(db, (settles = new RuntimeResultSettles(db)));
  return settles;
}
