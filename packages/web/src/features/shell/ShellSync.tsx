import { useLocalSyncEngine } from './use-local-sync-engine';
import { useStatusCacheSync } from './use-status-cache-sync';

/**
 * The shell's background sync, mounted once per window. It draws nothing, so a read its hooks
 * watch (the local sync engine waits on several queries' `isFetching`) renders only this
 * component and never the shell around the workspace (roadmap responsiveness L4).
 */
export function ShellSync(): null {
  useStatusCacheSync();
  useLocalSyncEngine();
  return null;
}
