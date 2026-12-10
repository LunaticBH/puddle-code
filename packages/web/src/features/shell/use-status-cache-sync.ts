import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  applySessionPrompt,
  applySessionStatus,
  applySessionRename,
  sessionPromptsOnConnection,
} from '../../lib/queries/session-events';
import { applyAccountEvent } from '../../lib/queries/account-events';
import { missedEventsOnConnection } from '../../lib/queries/missed-events';
import { wsManager, type StatusEvent } from '../../lib/transport/ws';
import { shownStatus } from '../workspace/sessions/shown-status';

/** The most sessions whose last shown status is remembered. */
const REMEMBERED_STATUSES = 2048;

/**
 * Whether a status event changes the status its session shows, remembering it.
 * The project catalogue is refreshed only then. During an account switch the
 * session keeps the status it showed at the decision (28.67, `shownStatus`),
 * so the old owner's stop and the new one's start ask for no refresh, and the
 * dashboard's counts stay as they were until the switch's own
 * `sessions-changed`. The event that ends a switch refreshes too, even on the
 * status it held: a held model fallback (K4) ends with a status event alone,
 * after the switch's `sessions-changed` read the stored `exited` (K5 review).
 */
export function statusShownChanged(
  statuses: Map<string, string>,
  event: Pick<StatusEvent, 'session' | 'status' | 'account_switching'>,
): boolean {
  const shown = shownStatus(event);
  // A held status is remembered with a mark, so its end is a change.
  const remembered = event.account_switching === undefined ? shown : `${shown} held`;
  const previous = statuses.get(event.session);
  if (previous === remembered) return false;
  statuses.set(event.session, remembered);
  if (statuses.size > REMEMBERED_STATUSES) statuses.delete(statuses.keys().next().value!);
  // Entering a switch on the shown status changes nothing the counts read.
  // Nor does a switch the page sees first: the catalogue it loaded holds the
  // status from before the switch (K6).
  if (previous === shown || (previous === undefined && event.account_switching !== undefined))
    return false;
  return true;
}

/** Patches live status and rename broadcasts into every cached session list. */
export function useStatusCacheSync() {
  const qc = useQueryClient();
  useEffect(() => {
    let catalogueTimer: ReturnType<typeof setTimeout> | undefined;
    const statuses = new Map<string, string>();
    const refreshCatalogue = () => {
      if (catalogueTimer) return;
      catalogueTimer = setTimeout(() => {
        catalogueTimer = undefined;
        void qc.invalidateQueries({ queryKey: ['project-catalogue'] }, { cancelRefetch: false });
      }, 250);
    };
    const offStatus = wsManager.onStatus((event) => {
      applySessionStatus(qc, event);
      if (statusShownChanged(statuses, event)) refreshCatalogue();
    });
    const offRenamed = wsManager.onRenamed((event) => applySessionRename(qc, event));
    const offPrompt = wsManager.onPrompt((event) => applySessionPrompt(qc, event));
    const offPromptConnection = wsManager.onConnectionChange(sessionPromptsOnConnection(qc));
    const offMissed = wsManager.onConnectionChange(missedEventsOnConnection(qc));
    // A verified login (15.1) or an ended background usage read (28.56).
    const offAccount = wsManager.onAccount((event) => void applyAccountEvent(qc, event));
    const invalidateSessions = (projectIds: string[]) => {
      refreshCatalogue();
      void qc.invalidateQueries({ queryKey: ['sessions'] });
      for (const projectId of projectIds) {
        void qc.invalidateQueries({ queryKey: ['project', projectId] });
      }
    };
    const offSessionsChanged = wsManager.onSessionsChanged((event) =>
      invalidateSessions(event.project_ids),
    );
    const offSwitched = wsManager.onSessionSwitched((event) =>
      invalidateSessions([event.target_project]),
    );
    return () => {
      clearTimeout(catalogueTimer);
      offStatus();
      offRenamed();
      offPrompt();
      offPromptConnection();
      offMissed();
      offAccount();
      offSessionsChanged();
      offSwitched();
    };
  }, [qc]);
}
