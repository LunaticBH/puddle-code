import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supportsApplicationFeature } from '@puddle/shared';
import {
  applySessionPrompt,
  applySessionStatus,
  applySessionRename,
  sessionPromptsOnConnection,
  sessionRefreshes,
} from '../../lib/queries/session-events';
import { useDaemonVersion } from '../../lib/queries/queries';
import { watchSidebar } from '../../lib/queries/worktree-updates';
import { overSsh } from '../../lib/transport/ssh-traffic';
import { requestTiming } from '../../lib/transport/request-timing';
import { applyAccountEvent } from '../../lib/queries/account-events';
import { missedEventsOnConnection } from '../../lib/queries/missed-events';
import { wsManager, type StatusEvent } from '../../lib/transport/ws';
import { shownStatus } from '../workspace/sessions/shown-status';

/** The most sessions whose last shown status is remembered. */
const REMEMBERED_STATUSES = 2048;

/**
 * Whether a status event changes the status its session shows, remembering it.
 * The project catalogue is refreshed only then. During an account switch the
 * session keeps the status it showed at the decision (fork 77, `shownStatus`),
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
  // SSH worktree change hints (upstream 28.44). Nothing is watched on a local host.
  const watches = supportsApplicationFeature(useDaemonVersion().data?.protocol, {
    major: 28,
    minor: 44,
  });
  useEffect(() => (watches ? watchSidebar(qc) : undefined), [qc, watches]);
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
    // A verified login (15.1) or an ended background usage read (fork 66).
    const offAccount = wsManager.onAccount((event) => void applyAccountEvent(qc, event));
    const refreshes = sessionRefreshes(qc);
    const invalidateSessions = (projectIds: string[], switched = false) => {
      refreshCatalogue();
      refreshes.invalidate(projectIds, !switched && overSsh() && requestTiming.link() !== 'fast');
    };
    const offSessionsChanged = wsManager.onSessionsChanged((event) =>
      invalidateSessions(event.project_ids),
    );
    const offSwitched = wsManager.onSessionSwitched((event) =>
      invalidateSessions([event.target_project], true),
    );
    return () => {
      clearTimeout(catalogueTimer);
      refreshes.dispose();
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
