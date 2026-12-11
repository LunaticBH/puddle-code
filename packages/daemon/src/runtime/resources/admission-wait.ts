import type { RuntimeBufferBudget } from './budget.js';

/** How long one connection's queued reads may wait, together, for a grant change. */
export const READ_ADMISSION_WAIT_MS = 5000;

/**
 * One owner connection's shared bound on read admission waits. The
 * connection runs its requests one after another, so a read that waits also
 * holds up the input, resize and stop requests queued behind it. The first
 * read that must wait opens the bound, every later read in the same backlog
 * spends what is left of it, and a read that finds it spent refuses at once.
 * A read that begins with nothing else queued delays nobody, so it starts a
 * fresh bound.
 */
export class ReadAdmissionWindow {
  private until: number | null = null;

  constructor(
    /** Requests this connection has admitted and not finished, this read included. */
    private readonly backlog: () => number,
    private readonly now: () => number = () => performance.now(),
  ) {}

  begin(): void {
    if (this.backlog() <= 1) this.until = null;
  }

  /** Opens the bound on the first wait; false once it is spent. */
  open(): boolean {
    this.until ??= this.now() + READ_ADMISSION_WAIT_MS;
    return this.now() < this.until;
  }
}

/**
 * Reserve read work, yielding only while the enclosing grant change is
 * unresolved: another owner's ledger write met at that moment is waited out
 * rather than refusing the read. `waitForAdmission` is false for definitive
 * exhaustion, which still refuses at once. A read replays nothing, and the
 * connection's shared window keeps the total wait of its queued reads within
 * one bound, well inside the controller's request timeout.
 */
export async function reserveWhenAdmitted(
  budget: Pick<RuntimeBufferBudget, 'reserve' | 'waitForAdmission'>,
  bytes: number,
  window: ReadAdmissionWindow,
): Promise<(() => void) | null> {
  window.begin();
  for (;;) {
    const release = budget.reserve(bytes);
    if (release) return release;
    if (!window.open() || !(await budget.waitForAdmission(bytes))) return null;
  }
}
