import { randomUUID } from 'node:crypto';

/**
 * Where the owner saw a usage limit. A `screen` match can come from model
 * output that prints the phrase, so only `hook` (a classified native turn
 * failure) and `status_row` may ever drive an automatic switch. Nothing
 * produces `status_row` yet.
 */
export type RuntimeLimitSource = 'screen' | 'status_row' | 'hook';

/** Owner-internal until the daemon observes it (account switching P9b). */
export interface RuntimeLimit {
  id: string;
  segment_id: string;
  observed_at: string;
  source: RuntimeLimitSource;
}

const STRENGTH: Record<RuntimeLimitSource, number> = { screen: 0, status_row: 1, hook: 2 };

/** One replaceable limit condition per owner, beside attention, never a history. */
export class RuntimeLimitState {
  private current: RuntimeLimit | null = null;
  constructor(private readonly changed: (limit: RuntimeLimit | null) => void) {}

  get(): RuntimeLimit | null {
    return this.current ? { ...this.current } : null;
  }

  /** Stronger evidence replaces it under a new id. Weaker or equal evidence is kept. */
  reached(segment: string, source: RuntimeLimitSource): void {
    if (this.current?.segment_id === segment && STRENGTH[this.current.source] >= STRENGTH[source])
      return;
    this.current = {
      id: randomUUID(),
      segment_id: segment,
      observed_at: new Date().toISOString(),
      source,
    };
    this.changed(this.get());
  }

  clear(): void {
    if (!this.current) return;
    this.current = null;
    this.changed(null);
  }
}
