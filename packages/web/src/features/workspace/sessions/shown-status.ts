import type { Session, SessionStatus } from '@puddle/shared';

/**
 * The status a session shows (28.67). While an account switch runs, the
 * session keeps the status it had when the switch was decided, so its glyph,
 * its chat line and its actions do not flicker through the old owner's stop
 * and the new one's start. Otherwise, and on an older host, its own status.
 */
export function shownStatus(
  session: Pick<Session, 'status'> & Partial<Pick<Session, 'account_switching'>>,
): SessionStatus {
  return session.account_switching ?? session.status;
}
