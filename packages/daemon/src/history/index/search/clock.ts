/**
 * A search's time (memory and history M9a). SQLite cannot stop a statement,
 * so the budget is checked between statements, between rows of the probe and
 * between read-backs, never inside one. Every statement is bounded by its
 * shape instead, and the scale script times each of them.
 */
import { HistoryError } from '../../errors.js';

/** A whole search, from the moment the worker starts it. */
export const SEARCH_BUDGET_MS = 2_000;

/**
 * Told the name and time of each statement a search runs, and of each source
 * it locates (`locate`). Tests and the scale script count them.
 */
export type SearchObserver = (step: SearchStep, ms: number) => void;

export type SearchStep =
  | 'tokenise'
  /** Before the probe's first row, or its end when it has none. */
  | 'first'
  /** The probe's longest stride of `SEARCH_CLOCK_ROWS` rows, or its tail. */
  | 'stride'
  /** The whole probe, iterated and stopped by the clock. */
  | 'probe'
  | 'rank'
  | 'check'
  | 'mark'
  | 'counts'
  | 'locate';

export class SearchClock {
  private readonly started: number;

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly budget = SEARCH_BUDGET_MS,
  ) {
    this.started = now();
  }

  elapsed(): number {
    return this.now() - this.started;
  }

  /** Throws `history_slow` once the budget has passed. */
  check(): void {
    if (this.elapsed() > this.budget) throw new HistoryError('history_slow');
  }
}
