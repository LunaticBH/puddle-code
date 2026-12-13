import { ApiError } from '../../http/errors.js';

/** What `resumeOnSource` answers, and its code when the error has none. */
export interface ResumeWording {
  code: string;
  /** The reason when the error's own message may not be repeated. */
  fallback: string;
  resumed: string;
  failed: string;
  /** The log line's start when the resume itself failed. */
  log: string;
}

const SWITCH_WORDING: ResumeWording = {
  code: 'migration_unsupported',
  fallback: 'The conversation could not be moved.',
  resumed: 'The switch was not done and the session continues on the original account.',
  failed:
    'The switch was not done, and the session could not be resumed on the original account. Choose Resume to start it again.',
  log: 'resume on the original account after a failed switch failed',
};

/**
 * A switch that failed after the stop and before the target's launch resumes
 * the session on its original account, without the continue prompt (SPEC §5,
 * "Account migration"). A continue on the same account at a reset (K13) does
 * the same with its own `wording`. The answer is always a conflict that says
 * what happened. ApiError messages are fixed text, so they may be repeated.
 * Any other error may hold a path or output, so only a fixed reason is given.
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
  wording: ResumeWording = SWITCH_WORDING,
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
    console.warn(`${wording.log} (${kind})`);
    throw answer(error, wording.failed, wording);
  }
  attempt.record();
  throw answer(error, wording.resumed, wording);
}

function answer(error: unknown, outcome: string, wording: ResumeWording): ApiError {
  const reason = error instanceof ApiError ? error.message : wording.fallback;
  const code = error instanceof ApiError ? error.code : wording.code;
  return ApiError.conflict(code, `${reason.replace(/\.?$/, '.')} ${outcome}`);
}
