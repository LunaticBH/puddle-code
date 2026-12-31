import type { Session } from '@puddle/shared';
import { orderSessions } from '../session-order';
import type { SessionGroup } from './types';
import { shownStatus } from '../shown-status';

export function sessionSearchTerms(query: string) {
  return query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
}

export function filterSessionGroups(
  source: SessionGroup[],
  terms: string[],
  renderTitle: (session: Session) => string,
  accountLabel: ReadonlyMap<number, string>,
  /** More text a row is found by: the fork's peer caller title (peer agents X22). */
  extraText?: (session: Session) => string,
) {
  if (terms.length === 0) return source;
  return source
    .map((group) => ({
      ...group,
      sessions: group.sessions.filter((session) => {
        const details = [
          group.name,
          group.abbrev,
          renderTitle(session),
          session.branch,
          session.kind,
          session.agent_type,
          session.detected_agent_type,
          session.account_id === null ? '' : accountLabel.get(session.account_id),
          extraText?.(session),
        ]
          .join(' ')
          .toLocaleLowerCase();
        return terms.every((term) => details.includes(term));
      }),
    }))
    .filter((group) => group.sessions.length > 0);
}

export function sessionActivitySections(filteredGroups: SessionGroup[], activityGroups: boolean) {
  const waiting = activityGroups
    ? orderSessions(
        filteredGroups.flatMap(({ sessions }) =>
          sessions.filter((session) => shownStatus(session) === 'waiting_input'),
        ),
        [],
      )
    : [];
  const displayedGroups = activityGroups
    ? filteredGroups.map((group) => ({
        ...group,
        sessions: group.sessions.filter((session) => shownStatus(session) !== 'waiting_input'),
      }))
    : filteredGroups;
  return { waiting, displayedGroups };
}
