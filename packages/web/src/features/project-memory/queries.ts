import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { ProjectMemoryList, ProjectMemoryWriteReply } from '@puddle/shared';
import { listProjectMemory } from './requests';

/**
 * The memory list's query (memory and history M18b). It reads once each time
 * the view becomes enabled and when the owner presses Read again: no retry, no
 * read on a return to the window or on a reconnect, no polling. The app's
 * outage rule (`lib/queries/missed-events.ts`) still reads a failed list again
 * once while the view is open, and a host resumed from Shut down reads every
 * query again. Nothing here crosses windows: `project-memory` is not a shared
 * root, because memory files also change outside Puddle.
 */
export function projectMemoryKey(projectId: string) {
  return ['project-memory', projectId] as const;
}

export function projectMemoryQuery(projectId: string, enabled: boolean) {
  return {
    queryKey: projectMemoryKey(projectId),
    queryFn: ({ signal }: { signal: AbortSignal }) => listProjectMemory(projectId, signal),
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  } as const;
}

export function useProjectMemory(projectId: string, enabled: boolean) {
  return useQuery(projectMemoryQuery(projectId, enabled));
}

/** Puts a save's size and time on the listed file. Sends nothing. */
export function patchListedFile(
  client: QueryClient,
  projectId: string,
  placeId: string,
  name: string,
  reply: ProjectMemoryWriteReply,
): void {
  client.setQueryData<ProjectMemoryList>(projectMemoryKey(projectId), (list) => {
    if (!list) return list;
    return {
      ...list,
      agents: list.agents.map((agent) => {
        if (!agent.places.some((place) => place.id === placeId)) return agent;
        return {
          ...agent,
          places: agent.places.map((place) =>
            place.id !== placeId
              ? place
              : {
                  ...place,
                  files: place.files.map((file) =>
                    file.name === name
                      ? { ...file, size: reply.size, mtime_ms: reply.mtime_ms }
                      : file,
                  ),
                },
          ),
        };
      }),
    };
  });
}
