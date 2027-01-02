import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  agentSettingsSchema,
  type AgentSettings,
  type AgentSettingsRequest,
  type Session,
} from '@puddle/shared';
import { api } from '../transport/api';

const agentSettingsKey = (session: string) => ['agent-settings', session] as const;

/**
 * A session's stored model and effort (fork 64, chat-mode C29). When the row's
 * own values change (another window, or the migration's fallback clearing
 * them) the route is read again.
 */
export function useAgentSettings(session: Session, enabled: boolean) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: agentSettingsKey(session.id),
    queryFn: async ({ signal }) =>
      agentSettingsSchema.parse(
        await api('GET', `/api/sessions/${session.id}/agent-settings`, undefined, signal),
      ),
    enabled,
    retry: false,
  });
  const model = session.agent_model ?? null;
  const effort = session.agent_effort ?? null;
  useEffect(() => {
    const held = client.getQueryData<AgentSettings>(agentSettingsKey(session.id));
    if (held && (held.model !== model || held.effort !== effort))
      void client.invalidateQueries({ queryKey: agentSettingsKey(session.id) });
    // Only a change of the row's values reads again, never the reply itself.
  }, [client, session.id, model, effort]);
  return query;
}

/**
 * Stores the whole choice. Never retried: a lost reply may follow a stored
 * change, and the next read shows what the host holds.
 */
export function useUpdateAgentSettings(session: Session) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (request: AgentSettingsRequest): Promise<AgentSettings> =>
      agentSettingsSchema.parse(
        await api('PUT', `/api/sessions/${session.id}/agent-settings`, request),
      ),
    onSuccess: (settings) => client.setQueryData(agentSettingsKey(session.id), settings),
    onError: () => void client.invalidateQueries({ queryKey: agentSettingsKey(session.id) }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: ['project', session.project_id] });
    },
  });
}
