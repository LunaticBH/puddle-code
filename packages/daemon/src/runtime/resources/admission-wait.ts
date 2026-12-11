import type { RuntimeBufferBudget } from './budget.js';

/** How long one read may wait for its owner's grant change to resolve. */
export const READ_ADMISSION_WAIT_MS = 5000;

/**
 * Reserve read work, yielding only while the enclosing grant change is
 * unresolved: another owner's ledger write met at that moment is waited out
 * rather than refusing the read. `waitForAdmission` is false for definitive
 * exhaustion, which still refuses at once. A read replays nothing, and the
 * wait is bounded well inside the controller's request timeout.
 */
export async function reserveWhenAdmitted(
  budget: Pick<RuntimeBufferBudget, 'reserve' | 'waitForAdmission'>,
  bytes: number,
  timing: { now?: () => number } = {},
): Promise<(() => void) | null> {
  const now = timing.now ?? (() => performance.now());
  const deadline = now() + READ_ADMISSION_WAIT_MS;
  for (;;) {
    const release = budget.reserve(bytes);
    if (release) return release;
    if (now() >= deadline || !(await budget.waitForAdmission(bytes))) return null;
  }
}
