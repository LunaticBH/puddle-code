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
import { wsManager } from '../../lib/transport/ws';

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
      if (statuses.get(event.session) === event.status) return;
      statuses.set(event.session, event.status);
      if (statuses.size > 2048) statuses.delete(statuses.keys().next().value!);
      refreshCatalogue();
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
