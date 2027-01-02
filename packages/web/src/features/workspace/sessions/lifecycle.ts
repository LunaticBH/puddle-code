import type { Session } from '@puddle/shared';
import { shownStatus } from './shown-status';

/**
 * Session eligibility only; callers retain transport, pending and presentation
 * state. While an account switch runs (fork 77) the session reads by the status
 * it had when the switch was decided, and is never offered Resume: Puddle is
 * already starting it on the other account.
 */
export function sessionLifecycle(
  session: Pick<Session, 'status' | 'worktree_missing' | 'conversation_missing'> &
    Partial<Pick<Session, 'kind' | 'account_switching'>>,
) {
  const status = shownStatus(session);
  const switching = session.account_switching !== undefined;
  const live = status === 'starting' || status === 'running' || status === 'waiting_input';
  const archived = status === 'archived';
  const resumeUnavailable = session.worktree_missing
    ? 'Worktree directory is gone — resume unavailable'
    : session.conversation_missing
      ? 'Native conversation is missing — resume unavailable'
      : undefined;
  return {
    live,
    archived,
    resumable:
      session.kind !== 'huddle' &&
      !switching &&
      (status === 'exited' || status === 'interrupted') &&
      !resumeUnavailable,
    resumeUnavailable,
  };
}
