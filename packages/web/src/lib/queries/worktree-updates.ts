import type { QueryClient } from '@tanstack/react-query';
import { wsManager } from '../transport/ws';
import { overSsh } from '../transport/ssh-traffic';
import { focusAwareInterval } from './poll-focus';

const kinds = new Set([
  'wt-tree',
  'wt-git-status',
  'wt-diff',
  'git-repositories',
  'git-original',
  'wt-log',
]);
const watched = new Set<string>();

export function worktreeInterval(session: string | undefined, root?: string) {
  const normal = focusAwareInterval(10000);
  const safety = focusAwareInterval(45000);
  return () => (session && !root && watched.has(session) ? safety() : normal());
}

// A new query observer can share a previous workspace's recently validated
// result. Mutation invalidations and server change hints still win immediately.
export function sidebarCache() {
  return overSsh() ? { staleTime: 15000, gcTime: 10 * 60_000 } : {};
}

export function watchSidebar(client: QueryClient) {
  if (!overSsh()) return;
  const cache = client.getQueryCache();
  let previous = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    timer = undefined;
    const ids = new Set<string>();
    for (const query of cache.getAll()) {
      const [kind, session] = query.queryKey;
      if (
        typeof session === 'string' &&
        kinds.has(String(kind)) &&
        query.isActive() &&
        /^[a-f0-9-]{36}$/.test(session) &&
        !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(session)
      )
        ids.add(session);
      if (ids.size >= 8) break;
    }
    const sessions = [...ids].sort();
    if (previous === sessions.join(',')) return;
    previous = sessions.join(',');
    wsManager.watchWorktrees(sessions);
  };
  const schedule = () => {
    timer ??= setTimeout(update, 120);
  };
  const offQueries = cache.subscribe((event) => {
    if (
      event.type === 'observerAdded' ||
      event.type === 'observerRemoved' ||
      event.type === 'observerOptionsUpdated'
    )
      schedule();
  });
  const offChanges = wsManager.onWorktreeEvent((event) => {
    if (event.t === 'worktrees-watched') {
      watched.clear();
      for (const id of event.sessions) watched.add(id);
    } else {
      void client.invalidateQueries(
        { predicate: (q) => q.queryKey[1] === event.session && kinds.has(String(q.queryKey[0])) },
        { cancelRefetch: false },
      );
    }
  });
  const offConnection = wsManager.onConnectionChange((connected) => {
    watched.clear();
    previous = '';
    if (connected) schedule();
  });
  schedule();
  return () => {
    offQueries();
    offChanges();
    offConnection();
    clearTimeout(timer);
    watched.clear();
    if (previous) wsManager.watchWorktrees([]);
  };
}
