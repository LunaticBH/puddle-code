import type { SessionStatus } from '@puddle/shared';
import { SWITCH_WATCH_WINDOW_MS } from './switch-watch.js';

/**
 * The longest a hold shows, whatever happens: past it the session's real
 * status shows again, read lazily with no timer. Two switch watch windows
 * cover the first launch's and the model fallback's launch.
 */
export const SWITCH_HOLD_MAX_MS = 2 * SWITCH_WATCH_WINDOW_MS;

interface Hold {
  shown: SessionStatus;
  since: number;
  /** The model fallback's launch is under way: only its verdict ends the hold. */
  relaunch: boolean;
}

export interface SwitchHoldDeps {
  /** The model fallback watches the session's bound launch, inside its window. */
  fallbackArmed(id: string): boolean;
  /** The switch watch still follows the session's switch. */
  watching(id: string): boolean;
  now?: () => number;
}

/**
 * An account switch in progress, kept shown across the model fallback's
 * launch (SPEC §5, "A switch in progress"; K4). With a stored model or effort,
 * a target that ends at once is launched once more on the same account
 * without them, and the switch watch counts that launch as part of the same
 * switch. Without this the switch's in-progress state ended at the first
 * launch's bind, so the chat showed a stopped session, Resume and the limit
 * banner in the middle of the switch.
 *
 * - When a switch ends its in-progress state while the fallback still watches
 *   its launch, the status it showed is remembered (`ended`). If the session
 *   is already `exited`, the hold starts at once, otherwise at its exit
 *   status (`exited`), before the gateway sends that status.
 * - A hold whose fallback no longer watches, without launching again, ends at
 *   once (`sweep`): the plain failed switch shows `exited` as before.
 * - The fallback's launch turns it into a relaunch hold (`relaunching`), which
 *   ends only with the switch watch's verdict or the launch's failure
 *   (`settled`): ready, failed, stopped, archived or past the window.
 *
 * Memory only, so a restart never leaves one set, and `close` clears all at
 * shutdown. No timer here: the switch watch's one timer per fallback launch
 * gives a relaunch hold its verdict at the window when no event does and no
 * exit was seen (after an exit the verdict waits for the owner's record), and
 * a hold older than `SWITCH_HOLD_MAX_MS` is also dropped when read, as a last
 * bound. The caller announces every hold that ends.
 */
export class SwitchHold {
  /** The status each switch showed, while the fallback may still launch again. */
  private readonly candidates = new Map<string, SessionStatus>();
  private readonly holds = new Map<string, Hold>();
  private closed = false;

  constructor(private readonly deps: SwitchHoldDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** A switch's in-progress state ended with the session at `status`. */
  ended(id: string, shown: SessionStatus, status: SessionStatus | undefined): void {
    if (this.closed || !this.backed(id)) return void this.candidates.delete(id);
    this.candidates.set(id, shown);
    if (status === 'exited') this.start(id, shown, false);
  }

  /** The session's exit status, before anyone sends it. */
  exited(id: string): void {
    const shown = this.candidates.get(id);
    if (this.closed || shown === undefined || this.holds.has(id) || !this.backed(id)) return;
    this.start(id, shown, false);
  }

  /**
   * The fallback launches again in a watched switch. `current` is the status
   * an in-progress switch shows, for an exit seen while it was still running.
   * True when a hold started here, which the caller announces.
   */
  relaunching(id: string, current: SessionStatus | undefined): boolean {
    if (this.closed) return false;
    const held = this.holds.get(id);
    const shown = held?.shown ?? this.candidates.get(id) ?? current;
    this.candidates.delete(id);
    if (shown === undefined) return false;
    this.start(id, shown, true);
    return held === undefined && current === undefined;
  }

  /** The fallback's launch ended with a verdict or failed. True when a hold ended. */
  settled(id: string): boolean {
    this.candidates.delete(id);
    return this.holds.delete(id);
  }

  /**
   * After the fallback looked at `id`, or at every session without one: a
   * hold or remembered status it no longer backs ends. The ids of the holds
   * that ended.
   */
  sweep(id?: string): string[] {
    const ended: string[] = [];
    const ids =
      id === undefined ? [...new Set([...this.candidates.keys(), ...this.holds.keys()])] : [id];
    for (const each of ids) {
      if (this.backed(each)) continue;
      this.candidates.delete(each);
      const held = this.holds.get(each);
      if (held && !held.relaunch) {
        this.holds.delete(each);
        ended.push(each);
      }
    }
    return ended;
  }

  /** The status a held switch shows, or undefined. */
  shown(id: string): SessionStatus | undefined {
    const held = this.holds.get(id);
    if (!held) return undefined;
    if (this.now() - held.since > SWITCH_HOLD_MAX_MS) {
      this.holds.delete(id);
      return undefined;
    }
    return held.shown;
  }

  close(): void {
    this.closed = true;
    this.candidates.clear();
    this.holds.clear();
  }

  private backed(id: string): boolean {
    try {
      return this.deps.fallbackArmed(id) && this.deps.watching(id);
    } catch {
      return false;
    }
  }

  private start(id: string, shown: SessionStatus, relaunch: boolean): void {
    const held = this.holds.get(id);
    this.holds.set(id, { shown, since: held?.since ?? this.now(), relaunch });
  }
}
