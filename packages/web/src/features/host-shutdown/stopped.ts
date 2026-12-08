import { useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { frontendStatusSchema } from '@puddle/shared';
import { api } from '../../lib/transport/api';
import { refreshController } from '../../lib/transport/frontend-refresh';
import { wsManager } from '../../lib/transport/ws';
import { HostStoppedStore, type HostStoppedState } from './stopped-store';

let resumed: (() => void) | null = null;
/** Set by Start Puddle before its refresh reloads the page. */
export const STARTED_KEY = 'puddle.shutdown.started';

/** The window's stopped state, wired to the socket, React Query and the frontend refresh. */
export const hostStopped = new HostStoppedStore({
  readStatus: async (probe) => {
    try {
      // A probe makes one host-control establishment in a stopped frontend: allow it time.
      const signal = AbortSignal.timeout(probe ? 15_000 : 5000);
      const path = probe ? '/frontend/status?probe=1' : '/frontend/status';
      return frontendStatusSchema.parse(await api('GET', path, undefined, signal));
    } catch {
      return null;
    }
  },
  connected: () => wsManager.isConnected(),
  hold: () => {
    wsManager.suspend();
    // Queries pause instead of failing against a stopped host. Nothing polls meanwhile.
    onlineManager.setOnline(false);
  },
  release: () => {
    onlineManager.setOnline(true);
    wsManager.resume();
    resumed?.();
  },
  refresh: () => {
    // The reloaded page names the connector this Start brought back.
    sessionStorage.setItem(STARTED_KEY, '1');
    return refreshController.refresh();
  },
  now: () => Date.now(),
});

/** What to do once a stopped window resumes, such as reading every query again. */
export function onHostResumed(callback: () => void): () => void {
  resumed = callback;
  return () => {
    if (resumed === callback) resumed = null;
  };
}

export function useHostStopped(): HostStoppedState {
  return useSyncExternalStore(hostStopped.subscribe, hostStopped.snapshot);
}
