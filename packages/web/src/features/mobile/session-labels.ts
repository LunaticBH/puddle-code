import type { Session } from '@puddle/shared';
import { shownStatus } from '../workspace/sessions/shown-status';

// Both read the shown status, so a switch keeps the status the glyph shows (K5 review).

type Labelled = Pick<
  Session,
  'id' | 'status' | 'title' | 'agent_title' | 'osc_title' | 'agent_type'
> &
  Partial<Pick<Session, 'account_switching'>>;

/** The phone's session picker option: its title, then its status. */
export function phoneSessionOption(session: Labelled): string {
  const name = session.title ?? session.agent_title ?? session.osc_title ?? session.id.slice(0, 8);
  return `${name} · ${shownStatus(session)}`;
}

/** The line under the phone session dialogue's title: its status, then its agent. */
export function phoneSessionDescription(session: Labelled): string {
  const agent = session.agent_type ? ` · ${session.agent_type}` : ' · terminal';
  return `${shownStatus(session).replace('_', ' ')}${agent}`;
}
