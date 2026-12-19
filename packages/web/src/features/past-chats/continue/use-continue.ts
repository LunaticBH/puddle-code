import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { invalidateEverywhere } from '../../../lib/queries/window-invalidation';
import { wsManager } from '../../../lib/transport/ws';
import { ContinueStore, type ContinueSnapshot } from './continue-store';
import { cancelContinue, dropContinuePreflights, readContinues, startContinue } from './queries';

/**
 * One continue store per profile for this window's lifetime, so a start in
 * flight and the continue this window follows outlive the dialog (W10).
 */
const stores = new Map<string, ContinueStore>();

function continueStoreFor(profileId: string, client: QueryClient): ContinueStore {
  let store = stores.get(profileId);
  if (!store) {
    store = new ContinueStore(profileId, {
      start: (uuid, body) => startContinue(profileId, uuid, body),
      list: () => readContinues(profileId),
      cancel: (id) => cancelContinue(profileId, id),
      listen: (listener) => wsManager.onHistory(listener),
      onConnection: (listener) => wsManager.onConnectionChange(listener),
      isConnected: () => wsManager.isConnected(),
      invalidate: (key) => void invalidateEverywhere(client, key),
      removeQueries: (key) => dropContinuePreflights(client, key),
    });
    stores.set(profileId, store);
  }
  return store;
}

/**
 * A mounted dialog body's hold on the profile's continue: it reads the
 * host's state once on mount and follows events until it unmounts.
 * Unmounting never cancels anything.
 */
export function useContinue(
  profileId: string,
  uuid: string,
): { store: ContinueStore; snapshot: ContinueSnapshot } {
  const client = useQueryClient();
  const store = continueStoreFor(profileId, client);
  useEffect(() => {
    store.attach(uuid);
    return () => store.detach();
  }, [store, uuid]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { store, snapshot };
}
