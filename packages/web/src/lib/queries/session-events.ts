import type { Query, QueryClient } from '@tanstack/react-query';
import type { ProjectDetail, Session } from '@puddle/shared';
import type { PromptEvent, RenameEvent, StatusEvent } from '../transport/ws';

/** Apply pushed observations without downloading every session again. */
function patchSessions(client: QueryClient, patch: (session: Session) => Session): void {
  for (const [key, data] of client.getQueriesData<Session[]>({ queryKey: ['sessions'] })) {
    if (data) client.setQueryData(key, data.map(patch));
  }
  for (const [key, data] of client.getQueriesData<ProjectDetail>({ queryKey: ['project'] })) {
    if (data) client.setQueryData(key, { ...data, sessions: data.sessions.map(patch) });
  }
}

/**
 * A `status` push. Each one says whether an account switch runs (fork 77), so
 * its absence ends one: the cached row keeps `account_switching` only while
 * the newest status carries it.
 */
export function applySessionStatus(client: QueryClient, event: StatusEvent): void {
  patchSessions(client, (session) => {
    if (session.id !== event.session) return session;
    const { account_switching: _ended, ...rest } = session;
    return {
      ...rest,
      status: event.status,
      last_activity_at: event.last_activity_at,
      ...(event.account_switching === undefined
        ? {}
        : { account_switching: event.account_switching }),
    };
  });
}

/**
 * An `agent-prompt` push (fork 60). Absent means unknown, so the field is
 * removed rather than set to null, which would read as "none open".
 */
export function applySessionPrompt(client: QueryClient, event: PromptEvent): void {
  patchSessions(client, (session) => {
    if (session.id !== event.session) return session;
    if (event.pending_prompt !== undefined)
      return { ...session, pending_prompt: event.pending_prompt };
    const { pending_prompt: _unknown, ...rest } = session;
    return rest;
  });
}

/**
 * A connection listener for the cached `pending_prompt` fields. The daemon
 * announces each prompt change once, so one missed while the socket was down
 * would stay cached, open or "none open". Losing the socket makes every cached
 * prompt unknown, and the first connection after that reads the sessions again.
 */
export function sessionPromptsOnConnection(client: QueryClient): (connected: boolean) => void {
  let lost = false;
  return (connected) => {
    if (!connected) {
      lost = true;
      patchSessions(client, (session) => {
        if (!('pending_prompt' in session)) return session;
        const { pending_prompt: _unknown, ...rest } = session;
        return rest;
      });
      return;
    }
    if (!lost) return;
    lost = false;
    void client.invalidateQueries({ queryKey: ['sessions'] });
    void client.invalidateQueries({ queryKey: ['project'] });
  };
}

export function applySessionRename(client: QueryClient, event: RenameEvent): void {
  patchSessions(client, (session) =>
    session.id === event.session
      ? {
          ...session,
          title: event.title,
          // Omitted by older hosts; omission must preserve the cached observation.
          agent_title: 'agent_title' in event ? event.agent_title : session.agent_title,
          osc_title: 'osc_title' in event ? event.osc_title : session.osc_title,
        }
      : session,
  );
}

// A changed event can arrive after the host took a snapshot for an in-flight
// read. Let it finish, then take one fresh snapshot for the whole burst.
export function sessionRefreshes(client: QueryClient) {
  const waiting = new Map<Query, ReturnType<typeof setTimeout>>();
  return {
    invalidate(projectIds: string[], coalesce: boolean) {
      const keys = [['sessions'], ...projectIds.map((id) => ['project', id])];
      for (const queryKey of keys) {
        if (!coalesce) {
          void client.invalidateQueries({ queryKey });
          continue;
        }
        for (const query of client.getQueryCache().findAll({ queryKey })) {
          if (waiting.has(query)) continue;
          const timer = setTimeout(async () => {
            if (query.state.fetchStatus === 'fetching') await query.promise?.catch(() => {});
            if (!waiting.delete(query) || client.getQueryCache().get(query.queryHash) !== query)
              return;
            void client.invalidateQueries(
              { queryKey: query.queryKey, exact: true },
              { cancelRefetch: false },
            );
          }, 300);
          waiting.set(query, timer);
        }
      }
    },
    dispose() {
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
