import type { RuntimeBufferBudget } from '../resources/budget.js';

/** Preserve one connection's ordering while charging queued work to its owner's shared budget. */
export class RuntimeRequestQueue {
  private tail: Promise<void> = Promise.resolve();
  private admitted = 0;
  constructor(
    private readonly budget: RuntimeBufferBudget,
    private readonly connected: () => boolean,
    private readonly failed: () => void,
  ) {}

  get settled(): Promise<void> {
    return this.tail;
  }

  /** Admitted operations that have not finished, the running one included. */
  get depth(): number {
    return this.admitted;
  }

  enqueue(bytes: number, operation: () => Promise<void>): boolean {
    if (!this.connected()) return false;
    const release = this.budget.reserve(bytes);
    if (!release) return false;
    this.admitted++;
    this.tail = this.tail
      .then(async () => {
        if (this.connected()) await operation();
      })
      .finally(() => {
        this.admitted--;
        release();
      })
      .catch(this.failed);
    return true;
  }
}
