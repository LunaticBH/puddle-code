import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import type { HistorySearchScope } from '@puddle/shared';
import { wsManager } from '../../../lib/transport/ws';
import { searchHistory } from './requests';
import { HistorySearch, type HistorySearchSnapshot } from './search-controller';

/** The snapshot shown with no controller: one object, so `getSnapshot` never makes a new one. */
const IDLE: HistorySearchSnapshot = Object.freeze({
  text: '',
  query: null,
  scope: 'all',
  project: null,
  state: 'idle',
  pending: false,
  reply: null,
  coverage: null,
  coverageStale: false,
  failure: null,
  active: null,
});
const idle = () => IDLE;
const noSubscribe = () => () => undefined;

export interface UseHistorySearchOptions {
  profileId: string | null;
  scope: HistorySearchScope;
  project: string | null;
  enabled: boolean;
}

/**
 * One past-chat search controller for the view that owns the field (memory
 * and history M11a). A change of profile, scope, project or `enabled` makes a
 * new controller, and the layout cleanup disposes the old one before any new
 * layout effect of the same commit runs, so the old one has stopped before the
 * new one sends. A controller React drops from its memo never started
 * anything. The view's own layout effect, keyed on the controller only, calls
 * `setQuery` with the current text.
 */
export function useHistorySearch({ profileId, scope, project, enabled }: UseHistorySearchOptions): {
  controller: HistorySearch | null;
  snapshot: HistorySearchSnapshot;
} {
  const controller = useMemo(
    () =>
      enabled && profileId
        ? new HistorySearch(
            { profileId, scope, project },
            {
              load: (request, signal) => searchHistory(profileId, request, signal),
              wait: (ms, run) => {
                const timer = setTimeout(run, ms);
                return () => clearTimeout(timer);
              },
              listen: (listener) => wsManager.onHistory(listener),
              connection: (listener) => wsManager.onConnectionChange(listener),
            },
          )
        : null,
    [profileId, scope, project, enabled],
  );
  useLayoutEffect(() => () => controller?.dispose(), [controller]);
  const snapshot = useSyncExternalStore(
    controller?.subscribe ?? noSubscribe,
    controller?.getSnapshot ?? idle,
    controller?.getSnapshot ?? idle,
  );
  return { controller, snapshot };
}
