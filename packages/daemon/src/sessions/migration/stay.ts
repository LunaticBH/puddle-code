import { ApiError } from '../../http/errors.js';

/**
 * A switch that failed after the stop and before the target's launch resumes
 * the session on its original account, without the continue prompt (SPEC §5,
 * "Account migration"). The answer is always a conflict that says what
 * happened. ApiError messages are fixed text, so they may be repeated. Any
 * other error may hold a path or output, so only a fixed reason is given.
 */
export async function resumeOnSource(
  error: unknown,
  attempt: {
    /** Throws when resuming on the source is not allowed now. */
    check(): void;
    resume(): Promise<unknown>;
    /** Records the resume once it succeeded. */
    record(): void;
  },
): Promise<never> {
  try {
    attempt.check();
  } catch {
    // Authority went, the session changed or something else owns it: the
    // original answer stands and nothing more is launched.
    throw error;
  }
  try {
    await attempt.resume();
  } catch (failure) {
    const kind = failure instanceof Error ? failure.name : typeof failure;
    console.warn(`resume on the original account after a failed switch failed (${kind})`);
    throw answer(
      error,
      'The switch was not done, and the session could not be resumed on the original account. Choose Resume to start it again.',
    );
  }
  attempt.record();
  throw answer(error, 'The switch was not done and the session continues on the original account.');
}

function answer(error: unknown, outcome: string): ApiError {
  const reason = error instanceof ApiError ? error.message : 'The conversation could not be moved.';
  const code = error instanceof ApiError ? error.code : 'migration_unsupported';
  return ApiError.conflict(code, `${reason.replace(/\.?$/, '.')} ${outcome}`);
}
