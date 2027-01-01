import type { EventStore } from '../../db/stores/events.js';
import {
  PASSIVE_EVENTS,
  type CancelledRedecision,
  type RedecisionStore,
} from '../../db/stores/auto-continue-redecisions.js';
import { ownerTyped } from './passive-input.js';

/**
 * Whether the owner used a session (SPEC §5, "Auto-continue"; K13): typed in
 * one of its terminals, answered a prompt, or caused a session event of his
 * own (a resume, a stop, an archive, a switch by hand). A second decision
 * stored for the session is cancelled at once, durably, so Puddle never types
 * into a session its owner has used since the limit, also after a restart.
 *
 * The check on each keystroke is a set lookup (`hasPending`), and only a hit
 * writes. Events cancel a microtask later, outside the transaction that may
 * have recorded them. The time of the latest use per session is kept in memory
 * too, so a decision under way can tell that the owner arrived meanwhile.
 * What the terminal sends on its own (its replies to the program's queries,
 * focus reports and pointer motion, `passive-input.ts`) is not typing.
 *
 * Automatic continue's own act records events too (a stop, a resume, a
 * switch). While it runs (`during`) the session's events are not the owner's.
 * His typing and prompt answers still are, and anything else he does meanwhile
 * changes what the act rechecks before each step.
 *
 * Each cancelled entry's notice promised a retry, so `onWithdrawn` is told,
 * once per use that cancelled something, and says it will not happen.
 */

/** Uses kept in memory are this recent at most: a decision under way takes minutes. */
const KEPT_MS = 60 * 60_000;
const KEPT_SESSIONS = 4096;

export interface OwnerActivityDeps {
  redecisions: Pick<RedecisionStore, 'hasPending' | 'cancelSession'> &
    Partial<Pick<RedecisionStore, 'completedStop' | 'rebootEnded'>>;
  events?: Pick<EventStore, 'onRecord'>;
  now?: () => number;
}

export class OwnerActivity {
  /**
   * Told of the entries a use cancelled, so the owner learns that the retry
   * their notice promised will not happen (K13 review). Set once the
   * coordinator exists.
   */
  onWithdrawn?: (
    sessionId: string,
    cancelled: CancelledRedecision[],
    reason: 'input' | 'event',
  ) => void;
  private readonly last = new Map<string, number>();
  /** Sessions automatic continue is acting on, with how many acts. */
  private readonly acting = new Map<string, number>();
  private readonly unsubscribe: (() => unknown) | null;

  constructor(private readonly deps: OwnerActivityDeps) {
    this.unsubscribe =
      deps.events?.onRecord((sessionId, type) => {
        if (PASSIVE_EVENTS.includes(type) || this.acting.has(sessionId)) return;
        // A finished huddle run's cleanup ends the chat's extra shells too (A8).
        if (type === 'runtime_shell_exited' && deps.redecisions.completedStop?.(sessionId)) return;
        // So does a reboot, recorded from the lost owner's final journal (K26.13).
        if (type === 'runtime_shell_exited' && deps.redecisions.rebootEnded?.(sessionId)) return;
        this.used(sessionId);
        queueMicrotask(() => this.cancel(sessionId, 'event'));
      }) ?? null;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** What a viewer sent to one of the session's terminals, before it is forwarded. */
  input(sessionId: string, data: string): void {
    if (!ownerTyped(data)) return;
    this.used(sessionId);
    this.cancel(sessionId, 'input');
  }

  /** An answer to the agent's permission prompt, sent for the owner. */
  answered(sessionId: string): void {
    this.used(sessionId);
    this.cancel(sessionId, 'input');
  }

  /** Runs automatic continue's act on the session: the events it records are not the owner's. */
  async during<T>(sessionId: string, act: () => Promise<T>): Promise<T> {
    this.acting.set(sessionId, (this.acting.get(sessionId) ?? 0) + 1);
    try {
      return await act();
    } finally {
      const left = (this.acting.get(sessionId) ?? 1) - 1;
      if (left > 0) this.acting.set(sessionId, left);
      else this.acting.delete(sessionId);
    }
  }

  /** Whether the owner used the session at or after `at`, as far as this daemon saw. */
  since(sessionId: string, at: number): boolean {
    const used = this.last.get(sessionId);
    return used !== undefined && used >= at;
  }

  close(): void {
    this.unsubscribe?.();
  }

  private used(sessionId: string): void {
    const now = this.now();
    this.last.delete(sessionId);
    this.last.set(sessionId, now);
    if (this.last.size <= KEPT_SESSIONS / 2) return;
    for (const [id, at] of this.last) if (now - at > KEPT_MS) this.last.delete(id);
    while (this.last.size > KEPT_SESSIONS) this.last.delete(this.last.keys().next().value!);
  }

  private cancel(sessionId: string, reason: 'input' | 'event'): void {
    if (!this.deps.redecisions.hasPending(sessionId)) return;
    let cancelled: CancelledRedecision[];
    try {
      cancelled = this.deps.redecisions.cancelSession(sessionId, reason, new Date(this.now()));
    } catch (error) {
      // The decision itself checks again before it acts.
      console.warn(
        `auto-continue: cancel failed (${error instanceof Error ? error.name : 'unknown'})`,
      );
      return;
    }
    if (cancelled.length === 0) return;
    try {
      this.onWithdrawn?.(sessionId, cancelled, reason);
    } catch (error) {
      // Never in the way of the owner's input, or of a microtask.
      console.warn(
        `auto-continue: withdrawal notice failed (${error instanceof Error ? error.name : 'unknown'})`,
      );
    }
  }
}
