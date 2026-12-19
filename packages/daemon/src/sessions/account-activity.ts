import type { SessionStatus } from '@puddle/shared';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';

/** Session statuses that count as live. Exported for project memory's busy rule (M18a). */
export const LIVE_STATUSES: readonly SessionStatus[] = Object.freeze([
  'starting',
  'running',
  'waiting_input',
]);

export interface AccountActivityDeps {
  sessions: Pick<SessionStore, 'listByStatus'>;
  runtimes?: Pick<RuntimeStore, 'live'>;
}

/**
 * Whether a live session uses the account: a runtime owner bound to it in a
 * prepared or running state, or a session row on it in a live status. A row
 * whose status lags behind its owner, or the other way round, counts as live,
 * so the answer errs towards busy. Shared config uses it to defer writes a
 * running agent could race (SPEC §5, "Pre-launch apply").
 *
 * `exceptRow` leaves out the session row of a launch about to happen. Its
 * owner is never left out: a runtime restart runs the pre-launch step while
 * the session's own agent still runs.
 */
export function accountHasLiveSession(
  deps: AccountActivityDeps,
  accountId: number,
  exceptRow?: string,
): boolean {
  const owners = deps.runtimes?.live() ?? [];
  if (owners.some((owner) => owner.account_id === accountId)) return true;
  return deps.sessions
    .listByStatus([...LIVE_STATUSES])
    .some((session) => session.account_id === accountId && session.id !== exceptRow);
}
