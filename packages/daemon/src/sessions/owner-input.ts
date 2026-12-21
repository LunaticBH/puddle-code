import type { OwnerActivity } from './migration/owner-activity.js';
import type { SessionService } from './service.js';

/**
 * The gateway's `ownerInput`: what the owner sent to one of a session's
 * terminals, before it is forwarded. Automatic continue hears of it first
 * (K13), then the session service, which clears an unattended mark (A7) and
 * starts a ref capture for a typed agent line (K23 review).
 */
export function ownerInputHandler(deps: {
  activity: Pick<OwnerActivity, 'input'>;
  service: Pick<SessionService, 'observeInput'>;
}): (sessionId: string, data: string, term: string) => void {
  return (sessionId, data, term) => {
    deps.activity.input(sessionId, data);
    deps.service.observeInput(sessionId, data, term);
  };
}
