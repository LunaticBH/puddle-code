/**
 * K23 review: the waits between capture attempts after a typed line, 30
 * seconds in all. An agent its launch snapshot alone identifies (Antigravity)
 * may open its conversation only at the owner's first prompt, long after the
 * launch window.
 */
export const SNAPSHOT_INPUT_BURST_MS: readonly number[] = [1000, 2000, 4000, 8000, 15000];

export interface SnapshotCaptureOptions {
  /**
   * One capture attempt. Resolves true while the placement still waits for
   * its ref, false once it has one or can never take one here. A rejection
   * counts as still waiting.
   */
  attempt(sessionId: string): Promise<boolean>;
  /** Waits between a burst's attempts; the first attempt runs at once. */
  delays?: readonly number[];
}

/**
 * Short bursts of capture attempts for the independent backend, where no
 * lifecycle channel names such an agent's conversation. A burst ends at the
 * first capture, an ineligible placement or its last delay, and a new one for
 * the same placement starts the delays again. At most one timer runs per
 * placement, and none while no burst runs.
 */
export class SnapshotCapture {
  private closed = false;
  private readonly bursts = new Map<string, { generation: number; timer?: NodeJS.Timeout }>();
  private generation = 0;
  private readonly delays: readonly number[];

  constructor(private readonly options: SnapshotCaptureOptions) {
    this.delays = options.delays ?? SNAPSHOT_INPUT_BURST_MS;
  }

  /** After a typed line: attempt now, then after each delay. */
  burst(sessionId: string): void {
    if (this.closed) return;
    this.cancel(sessionId);
    const generation = ++this.generation;
    this.bursts.set(sessionId, { generation });
    this.step(sessionId, generation, 0);
  }

  /** On a status change: one attempt, leaving any running burst as it is. */
  once(sessionId: string): void {
    if (this.closed) return;
    void this.options.attempt(sessionId).catch(() => true);
  }

  cancel(sessionId: string): void {
    const burst = this.bursts.get(sessionId);
    if (burst?.timer) clearTimeout(burst.timer);
    this.bursts.delete(sessionId);
  }

  close(): void {
    this.closed = true;
    for (const id of [...this.bursts.keys()]) this.cancel(id);
  }

  private step(sessionId: string, generation: number, index: number): void {
    const current = () => !this.closed && this.bursts.get(sessionId)?.generation === generation;
    void this.options
      .attempt(sessionId)
      .catch(() => true)
      .then((waiting) => {
        if (!current()) return;
        const delay = this.delays[index];
        if (!waiting || delay === undefined) {
          this.bursts.delete(sessionId);
          return;
        }
        const timer = setTimeout(() => {
          if (current()) this.step(sessionId, generation, index + 1);
        }, delay);
        timer.unref?.();
        this.bursts.set(sessionId, { generation, timer });
      });
  }
}
