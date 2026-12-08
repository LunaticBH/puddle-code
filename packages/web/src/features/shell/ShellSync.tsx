import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { listenForOtherWindows } from '../../lib/queries/window-invalidation';
import { useLocalSyncEngine } from './use-local-sync-engine';
import { useStatusCacheSync } from './use-status-cache-sync';

/**
 * The shell's background sync, mounted once per window. It draws nothing, so a read its hooks
 * watch (the local sync engine waits on several queries' `isFetching`) renders only this
 * component and never the shell around the workspace (roadmap responsiveness L4). It also reads
 * again a list another window on this origin changed (`window-invalidation.ts`).
 */
export function ShellSync(): null {
  const client = useQueryClient();
  useStatusCacheSync();
  useLocalSyncEngine();
  useEffect(() => listenForOtherWindows(client), [client]);
  return null;
}
