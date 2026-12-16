import { useEffect, useSyncExternalStore } from 'react';
import { wsManager } from '../../../lib/transport/ws';
import { ImportStore, type ImportSnapshot } from './import-store';
import { cancelImport, getImport, listImports, sendImport } from './requests';

/**
 * One import store per profile for this window's lifetime, so an upload and
 * its progress outlive the dialog and the page that started them.
 */
const stores = new Map<string, ImportStore>();

export function importStoreFor(profileId: string): ImportStore {
  let store = stores.get(profileId);
  if (!store) {
    store = new ImportStore(profileId, {
      send: (form, signal, progress) => sendImport(profileId, form, signal, progress),
      get: (id) => getImport(profileId, id),
      list: () => listImports(profileId),
      cancel: (id) => cancelImport(profileId, id),
      listen: (listener) => wsManager.onHistory(listener),
    });
    stores.set(profileId, store);
  }
  return store;
}

/**
 * A mounted archive view's hold on the profile's import: it looks once for a
 * running import on mount and follows events until it unmounts. Unmounting
 * never cancels anything.
 */
export function useImport(profileId: string): { store: ImportStore; snapshot: ImportSnapshot } {
  const store = importStoreFor(profileId);
  useEffect(() => {
    store.attach();
    return () => store.detach();
  }, [store]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { store, snapshot };
}
