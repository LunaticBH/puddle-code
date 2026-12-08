import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Profile, Project, Session } from '@puddle/shared';
import { useSessionTitleRenderer } from '../profile/use-session-title';
import { useCurrentProfileId } from '../profile/profile-store';
import type { InventoryNames } from './inventory';

/**
 * Names for the dialog from what the window already holds: every session on the host, the
 * projects and profiles it has listed. Reads nothing, so the dialog never waits for them.
 */
export function useInventoryNames(): { names: InventoryNames; sessions: Session[] | undefined } {
  const client = useQueryClient();
  const currentProfile = useCurrentProfileId();
  const render = useSessionTitleRenderer();
  return useMemo(() => {
    const sessions = client.getQueryData<Session[]>(['sessions', 'all']);
    const byId = new Map((sessions ?? []).map((session) => [session.id, session]));
    const projects = new Map<string, Project>();
    for (const [, data] of client.getQueriesData<Project[]>({ queryKey: ['projects'] }))
      if (Array.isArray(data)) for (const project of data) projects.set(project.id, project);
    const profiles = new Map(
      (client.getQueryData<Profile[]>(['profiles']) ?? []).map((profile) => [
        profile.id,
        profile.name,
      ]),
    );
    const names: InventoryNames = {
      currentProfile,
      session: (id) => {
        const session = byId.get(id);
        return session ? render(session) : null;
      },
      project: (id) => {
        const project = projects.get(id);
        return project ? { name: project.name, profile: project.profile_id } : null;
      },
      profile: (id) => profiles.get(id) ?? null,
    };
    return { names, sessions };
  }, [client, currentProfile, render]);
}
