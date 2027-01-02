import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  Account,
  AccountUsage,
  PeerAccess,
  AgentType,
  CreateSessionRequest,
  DaemonConfig,
  DaemonConfigPatch,
  FsDirsResponse,
  HostInfo,
  LoginResponse,
  Profile,
  ProfileSettings,
  Project,
  CreateProjectRequest,
  CreateChatProjectRequest,
  PatchProjectRequest,
  ProjectDetail,
  ScratchpadEntry,
  CreateScratchpadRequest,
  PatchScratchpadRequest,
  SavedLayout,
  CreateLayoutRequest,
  PatchLayoutRequest,
  UiStateResponse,
  RepoBranchesResponse,
  RepoWithOrphans,
  RepoWorktreesResponse,
  Session,
  SessionEnvResponse,
  ClearSessionEnvResponse,
  SessionPortsResponse,
  UiStateSnapshot,
  VersionResponse,
  HistorySkillReport,
} from '@puddle/shared';
import { api, ApiError } from '../transport/api';
import { historySkillReportKey, historySkillReportStale } from './history-skill-queries';
import { markProfileParityStale } from './parity-queries';
import { overSsh } from '../transport/ssh-traffic';
import {
  expandSessions,
  FORK_OVERVIEW_QUERY,
  mergeForkColumns,
  readPeerVersion,
  type PeerVersionResponse,
  type WorkspaceOverview,
  type SessionOverview,
} from '@puddle/shared';
import { focusAwareInterval } from './poll-focus';
import { projectListCache } from './project-cache';
import { projectCacheScope } from './project-scope';
import { invalidateEverywhere, setEverywhere } from './window-invalidation';
import { deletionFilesLeft } from '../../features/settings/sections/profile-deletion';

/** TanStack Query hooks per daemon resource. Types come from @puddle/shared. */

export function useProfiles() {
  return useQuery({
    queryKey: ['profiles'],
    queryFn: ({ signal }) => api<Profile[]>('GET', '/api/profiles', undefined, signal),
  });
}

const profileSettingsQuery = (profileId: string | undefined) => ({
  queryKey: ['profile-settings', profileId],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api<ProfileSettings>('GET', `/api/profiles/${profileId}/settings`, undefined, signal),
});

export function useProfileSettings(profileId: string | undefined) {
  return useQuery({ ...profileSettingsQuery(profileId), enabled: profileId !== undefined });
}

/**
 * The settings the window already holds, never read for this observer: for a
 * surface mounted on demand, such as a menu, that must open with what it shows
 * and send no request (peer agents X22 review). Other observers keep the entry
 * fresh on the host's invalidations.
 */
export const passiveProfileSettingsQuery = (profileId: string | undefined) => ({
  ...profileSettingsQuery(profileId),
  enabled: false,
});

export function usePassiveProfileSettings(profileId: string | undefined) {
  return useQuery(passiveProfileSettingsQuery(profileId));
}

export function useAccounts(
  profileId: string | undefined,
  options: { refetchOnWindowFocus?: boolean; refetchOnReconnect?: boolean } = {},
) {
  return useQuery({
    queryKey: ['accounts', profileId],
    queryFn: ({ signal }) =>
      api<Account[]>('GET', `/api/accounts?profile=${profileId}`, undefined, signal),
    enabled: profileId !== undefined,
    // D5 opt-in: another frontend or client may change this list, and no event says so. Other
    // windows on this origin hear of this window's own changes at once (window-invalidation.ts).
    // An observer that must not read on a return or a reconnect passes false (M17a).
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? true,
    ...(options.refetchOnReconnect === undefined
      ? {}
      : { refetchOnReconnect: options.refetchOnReconnect }),
  });
}

export function useAccountUsage(accountId: number | undefined) {
  return useQuery({
    queryKey: ['account-usage', accountId],
    queryFn: ({ signal }) =>
      api<AccountUsage>('GET', `/api/accounts/${accountId}/usage`, undefined, signal),
    enabled: accountId !== undefined,
    staleTime: 15_000,
  });
}

export function useRepos(enabled = true) {
  return useQuery({
    queryKey: ['repos'],
    queryFn: ({ signal }) => api<RepoWithOrphans[]>('GET', '/api/repos', undefined, signal),
    enabled,
    // D5 opt-in: another frontend or client may change this list, and no event says so. Other
    // windows on this origin hear of this window's own changes at once (window-invalidation.ts).
    refetchOnWindowFocus: true,
  });
}

/**
 * The projects query's options, shared by `useProjects` and
 * `fetchProfileProjects` so both read and write one cache entry. All
 * projects when profileId is undefined (the "everyone" view).
 */
function projectsQuery(profileId: string | undefined) {
  const scope = projectCacheScope();
  return {
    queryKey: ['projects', profileId ?? 'all', scope],
    initialData: () => projectListCache.read(scope, profileId),
    initialDataUpdatedAt: 0,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const projects = await api<Project[]>(
        'GET',
        profileId === undefined ? '/api/projects' : `/api/projects?profile=${profileId}`,
        undefined,
        signal,
      );
      if (!signal.aborted && projectCacheScope() === scope)
        projectListCache.write(scope, projects, profileId);
      return projects;
    },
    // D5 opt-in: another frontend or client may change this list, and no event says so. Other
    // windows on this origin hear of this window's own changes at once (window-invalidation.ts).
    refetchOnWindowFocus: true,
  };
}

/** All projects when profileId is undefined (the "everyone" view). */
export function useProjects(profileId: string | undefined, enabled = true) {
  return useQuery({ ...projectsQuery(profileId), enabled });
}

/**
 * One fresh read of a profile's projects through the same cache entry, for
 * the conversation view's "Open the chat" (memory and history M10b). A
 * cached or retained list is not enough to say a conversation has a chat.
 */
export function fetchProfileProjects(qc: QueryClient, profileId: string): Promise<Project[]> {
  return qc.fetchQuery({ ...projectsQuery(profileId), staleTime: 0 });
}

/**
 * `placeholderData` keeps the PREVIOUS project's detail on screen while the next
 * one is in flight, so switching projects never unmounts the workspace: without
 * it the loading gate replaced the whole shell for the length of one fetch,
 * which tore down every open terminal (they re-attach, but the flash cost their
 * viewport) and — worse — pulled the sidebar out from under a double-click
 * mid-gesture. Consumers must therefore check `project.id` before trusting the
 * data for the project in the URL; `Workspace` does.
 */
export function useProjectDetail(projectId: string | undefined) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ['project', projectId],
    queryFn: async ({ signal, queryKey }) => {
      const mode = !overSsh()
        ? ''
        : client.getQueryData(queryKey)
          ? `?overview=list&${FORK_OVERVIEW_QUERY}=1`
          : `?overview=open&${FORK_OVERVIEW_QUERY}=1`;
      const result = await api<ProjectDetail | WorkspaceOverview>(
        'GET',
        `/api/projects/${projectId}${mode}`,
        undefined,
        signal,
      );
      if (!('overview' in result)) return result;
      // The fork fields chat, the switch and the peer view read come in `fork` (fork 120).
      const sessions = mergeForkColumns(expandSessions(result.overview), result.overview);
      const profile = result.project.profile_id;
      if (!signal.aborted && result.project.id === projectId && overSsh()) {
        const seed = (key: string[], data: unknown) => {
          if (
            data &&
            client.getQueryData(key) === undefined &&
            !client.isFetching({ queryKey: key })
          )
            client.setQueryData(key, data);
        };
        seed(['profile-settings', profile], result.settings);
        seed(['projects', profile, projectCacheScope()], result.projects);
      }
      return { project: result.project, sessions };
    },
    enabled: projectId !== undefined,
    placeholderData: (previous) => previous,
  });
}

/** Activation-driven native catalogue refresh; discovery continues asynchronously. */
export function refreshProjectConversations(projectId: string): Promise<void> {
  return api<void>('POST', `/api/projects/${projectId}/conversations/refresh`);
}

export function useSessions(projectId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['sessions', projectId],
    queryFn: ({ signal }) =>
      api<Session[]>('GET', `/api/sessions?project=${projectId}`, undefined, signal),
    enabled: enabled && projectId !== undefined,
  });
}

/**
 * Every session on the daemon, whatever the profile (trusted shared box). The
 * profile-keyed layout tree can hold tabs from any project the viewer opened,
 * so tab labels, status dots, restore-time pruning, and the cross-project
 * sidebar (which filters per project) all derive from this one list. Keyed
 * under `['sessions', …]` so the live status/rename sync patches it too.
 */
const allSessionsQuery = {
  queryKey: ['sessions', 'all'],
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const result = await api<Session[] | SessionOverview>(
      'GET',
      overSsh() ? `/api/sessions?overview=list&${FORK_OVERVIEW_QUERY}=1` : '/api/sessions',
      undefined,
      signal,
    );
    return Array.isArray(result) ? result : mergeForkColumns(expandSessions(result), result);
  },
};

export function useAllSessions(enabled = true) {
  return useQuery({ ...allSessionsQuery, enabled });
}

/**
 * One value derived from the same list and cache entry: the component renders again only when
 * that value changes, not on every status patch to any session (roadmap responsiveness L5).
 * Pass a stable `select`.
 */
export function useAllSessionsSelect<T>(select: (sessions: Session[]) => T, enabled = true) {
  return useQuery({ ...allSessionsQuery, enabled, select });
}

/**
 * The same derived value for a view that must not read on mount (peer agents X22): it takes
 * the list the window already holds and follows its pushed status patches. Only an empty cache
 * reads, once. Pass a stable `select`.
 */
/** The session list without a refetch when an observer mounts over a cached list. */
export const passiveSessionsQuery = { ...allSessionsQuery, refetchOnMount: false } as const;

export function usePassiveSessionsSelect<T>(select: (sessions: Session[]) => T, enabled = true) {
  return useQuery({ ...passiveSessionsQuery, enabled, select });
}

/**
 * Imperative fetch of the same list, through the same cache entry — for code
 * outside the hook tree (the waiting-input notifier, whose session may not be
 * in any mounted query's cache).
 */
export function fetchAllSessions(qc: QueryClient): Promise<Session[]> {
  // A notification already missed the cached lists. Status patches can keep an
  // incomplete list fresh, so its timestamp cannot satisfy this lookup.
  return qc.fetchQuery({ ...allSessionsQuery, staleTime: 0 });
}

export function useConfig() {
  return useQuery({
    queryKey: ['config'],
    queryFn: ({ signal }) => api<DaemonConfig>('GET', '/api/config', undefined, signal),
  });
}

export function useRepoBranches(repoId: number | undefined) {
  return useQuery({
    queryKey: ['repo-branches', repoId],
    queryFn: ({ signal }) =>
      api<RepoBranchesResponse>('GET', `/api/repos/${repoId}/branches`, undefined, signal),
    enabled: repoId !== undefined,
    staleTime: 30_000,
  });
}

/**
 * The new-session dialogue's lean worktree list (roadmap responsiveness L5). Under the
 * repository's worktree prefix, so every invalidation of that prefix reaches it too.
 */
export function worktreeListKey(repoId: number | undefined) {
  return ['repo-worktrees', repoId, 'list'] as const;
}

/**
 * After a prune or a branch delete: the reply is the full list as it is now, and the lean list
 * may still name a removed directory, so it is marked stale and read again when next shown.
 */
export function settleWorktreeChange(
  qc: QueryClient,
  repoId: number | undefined,
  res: RepoWorktreesResponse,
): void {
  qc.setQueryData(['repo-worktrees', repoId], res);
  void qc.invalidateQueries({ queryKey: worktreeListKey(repoId), exact: true });
}

/** Every git worktree currently checked out for a repo (SPEC §4, join_worktree). */
export function useRepoWorktrees(repoId: number | undefined, staleTime = 10_000) {
  return useQuery({
    queryKey: ['repo-worktrees', repoId],
    queryFn: ({ signal }) =>
      api<RepoWorktreesResponse>('GET', `/api/repos/${repoId}/worktrees`, undefined, signal),
    enabled: repoId !== undefined,
    staleTime,
  });
}

/**
 * Prune (remove) a worktree of a repo (SPEC §8). The branch is kept, so there
 * is no confirmation. Refreshes the worktree list and the project (a session
 * may now be "worktree missing").
 */
export function usePruneWorktree(repoId: number | undefined, projectId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (path: string) =>
      api<RepoWorktreesResponse>(
        'DELETE',
        `/api/repos/${repoId}/worktrees?path=${encodeURIComponent(path)}`,
      ),
    onSuccess: (res) => {
      settleWorktreeChange(qc, repoId, res);
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });
}

/**
 * Delete an orphaned local branch of a repo (SPEC §8): only branches with no
 * worktree; `confirm` is required by the daemon for a purely-local branch
 * (deleting it discards unpushed commits).
 */
export function useDeleteBranch(repoId: number | undefined, projectId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, confirm }: { name: string; confirm?: boolean }) => {
      const qs = new URLSearchParams({ name });
      if (confirm) qs.set('confirm', '1');
      return api<RepoWorktreesResponse>('DELETE', `/api/repos/${repoId}/branches?${qs.toString()}`);
    },
    onSuccess: (res) => {
      settleWorktreeChange(qc, repoId, res);
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });
}

export function useDirSuggestions(prefix: string) {
  return useQuery({
    queryKey: ['fs-dirs', prefix],
    queryFn: ({ signal }) =>
      api<FsDirsResponse>(
        'GET',
        `/api/fs/dirs?prefix=${encodeURIComponent(prefix)}`,
        undefined,
        signal,
      ),
    enabled: prefix.startsWith('/') || prefix.startsWith('~'), // ~ expands on the host
    placeholderData: (previous) => previous, // keep the list steady while typing
    staleTime: 10_000,
  });
}

/**
 * The one fetcher of the `['version']` query: the daemon's version response with its protocol
 * read as two counters (docs/roadmap/fork-protocol-counter.md 5.1), so every gate fed by the
 * cache reads a normalised peer whichever caller fills it first.
 */
export async function fetchDaemonVersion(
  signal?: AbortSignal,
): Promise<PeerVersionResponse<VersionResponse>> {
  return readPeerVersion(await api<VersionResponse>('GET', '/api/version', undefined, signal));
}

/**
 * The daemon's app + protocol version, for feature-detecting within a major
 * (PROTOCOL.md rule 3): a newer UI on an older daemon checks `protocol.minor` for official
 * features and `protocol.fork` for fork features, and hides what the daemon cannot do.
 */
export function useDaemonVersion() {
  return useQuery({
    queryKey: ['version'],
    queryFn: ({ signal }) => fetchDaemonVersion(signal),
    staleTime: Infinity, // changes only with a daemon swap, which reloads the UI
  });
}

export function useHostInfo(enabled = true) {
  return useQuery({
    queryKey: ['host'],
    enabled,
    queryFn: ({ signal }) => api<HostInfo>('GET', '/api/host', undefined, signal),
    staleTime: Infinity, // the box does not change under a running daemon
  });
}

/** The machine's label: the user's display-name customisation, else its hostname. */
export function hostLabel(host: HostInfo | undefined): string | undefined {
  return host ? host.displayName || host.hostname : undefined;
}

export function useAgents(options: { cached?: boolean } = {}) {
  return useQuery({
    queryKey: ['agents'],
    queryFn: ({ signal }) => api<AgentType[]>('GET', '/api/agents', undefined, signal),
    // The adapter set changes only with a daemon upgrade, but `available`
    // tracks whether each agent's CLI is on PATH — so installing one mid-session
    // must show up without a daemon restart or a reload. A view that mounts it
    // (the New agent dialog) reads it again once it is 30 s old. A return to the
    // window reads nothing (D5). `cached` takes whatever list is held and reads
    // one only when none is, for a view that needs adapter metadata alone.
    staleTime: options.cached ? Infinity : 30_000,
  });
}

/* -- Mutations ---------------------------------------------------------- */

export function useCreateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; branch_prefix?: string }) =>
      api<Profile>('POST', '/api/profiles', body),
    onSuccess: () => void invalidateEverywhere(qc, ['profiles']),
  });
}

export function usePatchProfileSettings(profileId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api<ProfileSettings>('PATCH', `/api/profiles/${profileId}/settings`, patch),
    onSuccess: (settings) => {
      const before = qc.getQueryData<ProfileSettings>(['profile-settings', profileId]);
      const report = qc.getQueryData<HistorySkillReport>(historySkillReportKey(profileId));
      setEverywhere(qc, ['profile-settings', profileId], settings);
      // Shared config and transcript retention show in the parity report.
      void markProfileParityStale(qc, profileId);
      // The history skill report follows the setting and shared config in every window (fork 94,
      // T14). The second test covers a settings cache another read already moved while the PATCH
      // ran, which would otherwise leave the report old and its lines hidden.
      if (
        historySkillReportStale(before, settings) ||
        (report !== undefined && report.enabled !== (settings.historySkill === true))
      )
        void invalidateEverywhere(qc, historySkillReportKey(profileId));
    },
  });
}

export function usePatchProfile() {
  const qc = useQueryClient();
  return useMutation({
    // Send only the fields present; JSON.stringify drops the undefined ones.
    mutationFn: ({
      id,
      ...patch
    }: {
      id: string;
      name?: string;
      branch_prefix?: string;
      icon?: string | null;
      icon_colour?: string | null;
    }) => api<Profile>('PATCH', `/api/profiles/${id}`, patch),
    onSuccess: () => void invalidateEverywhere(qc, ['profiles']),
  });
}

export function usePatchAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...patch
    }: {
      id: number;
      label?: string;
      skip_permissions_default?: boolean;
      /** fork 105, local/SSH (peer agents X22). */
      peer_access?: PeerAccess;
      /** fork 105, local/SSH. Null clears the note. */
      peer_note?: string | null;
    }) => api<Account>('PATCH', `/api/accounts/${id}`, patch),
    onSuccess: (account) => {
      void invalidateEverywhere(qc, ['accounts', account.profile_id]);
      void qc.invalidateQueries({ queryKey: ['account-usage', account.id] });
      void markProfileParityStale(qc, account.profile_id);
    },
  });
}

export function useDeleteProfile() {
  const qc = useQueryClient();
  return useMutation({
    // `history` only after the host named the profile's conversations (fork 87). That
    // refusal is the dialog's second state, not a failure, so it resolves instead of
    // reaching the global error toast.
    mutationFn: async ({
      id,
      history = false,
    }: {
      id: string;
      history?: boolean;
      /**
       * Whether a dialog is still there to say files were left, and forgets
       * the profile on its Done. Read when the host answers (X3 review).
       */
      showsLeftover?: () => boolean;
    }): Promise<{ deleted: true; filesLeft: boolean } | { deleted: false; refusal: ApiError }> => {
      try {
        const body = await api<unknown>(
          'DELETE',
          `/api/profiles/${id}${history ? '?history=delete' : ''}`,
        );
        return { deleted: true, filesLeft: deletionFilesLeft(body) };
      } catch (error) {
        if (error instanceof ApiError && error.code === 'profile_has_history')
          return { deleted: false, refusal: error };
        throw error;
      }
    },
    onSuccess: (result, variables) => profileDeletionSettled(qc, result, variables.showsLeftover),
  });
}

/**
 * What a profile deletion's reply does to this window's cache. It runs at the
 * hook, so it runs even when the dialog that asked has gone. Files left
 * behind keep the profile until the dialog's Done only while that dialog is
 * still there to say so (X3). Otherwise the profile is forgotten at once, and
 * the window falls back to the picker once the list is read again.
 */
export function profileDeletionSettled(
  qc: QueryClient,
  result: { deleted: true; filesLeft: boolean } | { deleted: false },
  showsLeftover?: () => boolean,
) {
  if (!result.deleted) return;
  if (result.filesLeft && showsLeftover?.()) return;
  forgetDeletedProfile(qc);
}

/** Drops everything cached under a deleted profile. */
export function forgetDeletedProfile(qc: QueryClient) {
  qc.clear(); // everything under the profile is gone
  void invalidateEverywhere(qc, ['profiles']);
}

export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api<void>('DELETE', `/api/accounts/${id}`),
    onSuccess: () => {
      void invalidateEverywhere(qc, ['accounts']);
      // Only the account id is known here, so every profile's report is marked.
      void markProfileParityStale(qc);
    },
  });
}

export function useCreateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      profile_id: string;
      agent_type: string;
      label: string;
      skip_permissions_default?: boolean;
      import_dir?: string;
    }) => api<Account>('POST', '/api/accounts', body),
    onSuccess: (account) => {
      void invalidateEverywhere(qc, ['accounts', account.profile_id]);
      void markProfileParityStale(qc, account.profile_id);
    },
  });
}

export function useLoginAccount() {
  return useMutation({
    mutationFn: ({ accountId, signal }: { accountId: number; signal?: AbortSignal }) =>
      api<LoginResponse>('POST', `/api/accounts/${accountId}/login`, undefined, signal),
  });
}

export function useCreateRepo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { path: string; default_base_branch?: string; onboarding_notes?: string }) =>
      api<RepoWithOrphans>('POST', '/api/repos', body),
    onSuccess: () => void invalidateEverywhere(qc, ['repos']),
  });
}

export function usePatchRepo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: number } & Record<string, unknown>) =>
      api<RepoWithOrphans>('PATCH', `/api/repos/${id}`, patch),
    onSuccess: () => void invalidateEverywhere(qc, ['repos']),
  });
}

export function useFetchRepo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (repoId: number) => api<RepoWithOrphans>('POST', `/api/repos/${repoId}/fetch`),
    onSuccess: () => void invalidateEverywhere(qc, ['repos']),
  });
}

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateProjectRequest) => api<Project>('POST', '/api/projects', body),
    onSuccess: () => {
      void invalidateEverywhere(qc, ['projects']);
      void invalidateEverywhere(qc, ['project-catalogue']);
    },
  });
}

/**
 * Create a chat project (fork 65, local/SSH only): the host makes and registers
 * a fresh folder. Never retried, since a lost reply may follow a folder that
 * now exists, and a second try would answer 409 `chat_folder_exists`.
 */
export function useCreateChatProject() {
  const qc = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (body: CreateChatProjectRequest) =>
      api<Project>('POST', '/api/projects/chat', body),
    onSuccess: () => {
      void invalidateEverywhere(qc, ['projects']);
      void invalidateEverywhere(qc, ['project-catalogue']);
      void invalidateEverywhere(qc, ['repos']);
    },
  });
}

/** Edit appearance and/or archive a project (archive is a reversible hide, SPEC §11). */
export function usePatchProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: PatchProjectRequest & { id: string }) =>
      api<Project>('PATCH', `/api/projects/${id}`, patch),
    onSuccess: (project) => {
      setEverywhere<ProjectDetail>(qc, ['project', project.id], (detail) =>
        detail ? { ...detail, project } : detail,
      );
      void invalidateEverywhere(qc, ['projects']);
      void invalidateEverywhere(qc, ['project-catalogue']);
    },
  });
}

/**
 * Scratchpad entries visible in the current context: profile-scoped ones plus
 * the current project's own (SPEC §11). Keyed by (profile, project) so
 * switching project refetches the project-scoped slice.
 */
export function useScratchpad(profileId: string | undefined, projectId: string | undefined) {
  return useQuery({
    queryKey: ['scratchpad', profileId, projectId ?? 'none'],
    queryFn: ({ signal }) =>
      api<ScratchpadEntry[]>(
        'GET',
        `/api/scratchpad?profile=${profileId}${projectId ? `&project=${projectId}` : ''}`,
        undefined,
        signal,
      ),
    enabled: profileId !== undefined,
  });
}

export function useCreateScratchpad() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateScratchpadRequest) =>
      api<ScratchpadEntry>('POST', '/api/scratchpad', body),
    onSuccess: () => void invalidateEverywhere(qc, ['scratchpad']),
  });
}

export function usePatchScratchpad() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: number } & PatchScratchpadRequest) =>
      api<ScratchpadEntry>('PATCH', `/api/scratchpad/${id}`, patch),
    onSuccess: () => void invalidateEverywhere(qc, ['scratchpad']),
  });
}

export function useDeleteScratchpad() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api<void>('DELETE', `/api/scratchpad/${id}`),
    onSuccess: () => void invalidateEverywhere(qc, ['scratchpad']),
  });
}

/**
 * Saved layouts visible in the current context (SPEC §11): profile-scoped ones
 * plus the current project's own — the same keying as the Scratchpad. Without
 * a project (the dashboard), every layout of the profile.
 */
export function useLayouts(profileId: string | undefined, projectId: string | undefined) {
  return useQuery({
    queryKey: ['layouts', profileId, projectId ?? 'none'],
    queryFn: ({ signal }) =>
      api<SavedLayout[]>(
        'GET',
        `/api/layouts?profile=${profileId}${projectId ? `&project=${projectId}` : ''}`,
        undefined,
        signal,
      ),
    enabled: profileId !== undefined,
  });
}

export function useCreateLayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateLayoutRequest) => api<SavedLayout>('POST', '/api/layouts', body),
    onSuccess: () => void invalidateEverywhere(qc, ['layouts']),
  });
}

export function usePatchLayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: number } & PatchLayoutRequest) =>
      api<SavedLayout>('PATCH', `/api/layouts/${id}`, patch),
    onSuccess: () => void invalidateEverywhere(qc, ['layouts']),
  });
}

export function useDeleteLayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api<void>('DELETE', `/api/layouts/${id}`),
    onSuccess: () => void invalidateEverywhere(qc, ['layouts']),
  });
}

function invalidateSessions(qc: ReturnType<typeof useQueryClient>, session: Session) {
  void qc.invalidateQueries({ queryKey: ['project-catalogue'] });
  // Invalidate the whole `sessions` namespace, not just this project's key: the
  // cross-project sidebar reads `['sessions', 'profile', profileId]`, which a
  // `['sessions', projectId]` prefix would NOT match — so a fresh session (or a
  // rename/archive/kill/migrate) never showed there until a reload. The mutation
  // only has `project_id`, so the `['sessions']` prefix is the clean fix; it
  // still covers the per-project list too.
  void qc.invalidateQueries({ queryKey: ['sessions'] });
  void qc.invalidateQueries({ queryKey: ['project', session.project_id] });
}

export function useCreateSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSessionRequest) => api<Session>('POST', '/api/sessions', body),
    retry: false,
    onSuccess: (session) => {
      // The launch reply already contains the authoritative row. Don't wait
      // another network round trip before the new tab can attach.
      const add = (rows: Session[]) =>
        rows.some((row) => row.id === session.id) ? rows : [...rows, session];
      qc.setQueryData<Session[]>(allSessionsQuery.queryKey, (rows) => rows && add(rows));
      qc.setQueryData<ProjectDetail>(
        ['project', session.project_id],
        (detail) => detail && { ...detail, sessions: add(detail.sessions) },
      );
      invalidateSessions(qc, session);
      // A new session may have made a worktree, which the kept list must show at once.
      void qc.invalidateQueries({ queryKey: ['repo-worktrees'] });
    },
  });
}

export function useSessionAction(action: 'resume' | 'kill') {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['session-action', action],
    mutationFn: (sessionId: string) => api<Session>('POST', `/api/sessions/${sessionId}/${action}`),
    onSuccess: (session) => invalidateSessions(qc, session),
  });
}

/**
 * Whether a `useSessionAction` request for this session is pending from any
 * control, so the chat's Resume and the pane's share one pending state. It
 * reads the mutation cache on its changes and runs nothing while idle.
 */
export function useSessionActionPending(action: 'resume' | 'kill', sessionId: string): boolean {
  return (
    useIsMutating({
      mutationKey: ['session-action', action],
      predicate: (mutation) => mutation.state.variables === sessionId,
    }) > 0
  );
}

/**
 * Tier-1 migration (SPEC §5/§6): move a session to another account of the same
 * (profile, agent) and resume it there. The conversation stays in the shared
 * store, so this only repoints `account_id` and resumes under the target.
 * `expectedPreflight` (fork 52) is the fingerprint of the preflight the owner reviewed: the
 * daemon answers 409 `migration_review_changed`, stopping nothing, when it no longer holds.
 * Never retried, since a lost reply may follow a switch that happened.
 */
export function useMigrateSession() {
  const qc = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({
      sessionId,
      accountId,
      expectedPreflight,
    }: {
      sessionId: string;
      accountId: number;
      expectedPreflight?: string;
    }) =>
      api<Session>('POST', `/api/sessions/${sessionId}/migrate`, {
        account_id: accountId,
        ...(expectedPreflight ? { expected_preflight: expectedPreflight } : {}),
      }),
    onSuccess: (session) => invalidateSessions(qc, session),
  });
}

/**
 * Tier-2 cross-agent hand-off (SPEC §5). Unlike migrate this RETURNS A NEW
 * SESSION — one created in the source's worktree on a different agent — so the
 * source's own queries are invalidated too, for its new linking event.
 */
export function useHandoffSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, accountId }: { sessionId: string; accountId: number }) =>
      api<Session>('POST', `/api/sessions/${sessionId}/handoff`, { account_id: accountId }),
    onSuccess: (created, { sessionId }) => {
      invalidateSessions(qc, created);
      void qc.invalidateQueries({ queryKey: ['session', sessionId] });
    },
  });
}

/**
 * Archive is now a reversible hide (SPEC §4): the worktree and conversation are
 * kept, so there is nothing to force or confirm — a bare POST hides the session.
 */
export function useArchiveSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => api<Session>('POST', `/api/sessions/${sessionId}/archive`),
    onSuccess: (session) => invalidateSessions(qc, session),
  });
}

/** Reverse an archive: back to the active list, resumable if its worktree survives. */
export function useUnarchiveSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => api<Session>('POST', `/api/sessions/${sessionId}/unarchive`),
    onSuccess: (session) => invalidateSessions(qc, session),
  });
}

export function useRenameSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, title }: { sessionId: string; title: string }) =>
      api<Session>('PATCH', `/api/sessions/${sessionId}`, { title }),
    onSuccess: (session) => invalidateSessions(qc, session),
  });
}

export function usePatchConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: DaemonConfigPatch) => api<DaemonConfig>('PATCH', '/api/config', patch),
    onSuccess: (config, patch) => {
      setEverywhere(qc, ['config'], config);
      // The host label mirrors config.displayName; refetch so it updates live.
      if ('displayName' in patch) void qc.invalidateQueries({ queryKey: ['host'] });
    },
  });
}

/* -- Workspace ui_state (SPEC §11 reload semantics) ---------------------- */

export async function fetchProfileState(profileId: string): Promise<UiStateResponse | null> {
  try {
    return await api<UiStateResponse>('GET', `/api/profiles/${profileId}/state`);
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'no_state') return null;
    throw e;
  }
}

export function putProfileState(
  profileId: string,
  uiState: UiStateSnapshot,
): Promise<UiStateResponse> {
  return api<UiStateResponse>('PUT', `/api/profiles/${profileId}/state`, { ui_state: uiState });
}

/**
 * Ports strip (SPEC §9): polls only while `live` (the active session is
 * `running`/`waiting_input`) — no refresh button, the 5s interval IS the
 * refresh; background tabs stop polling entirely and an unfocused window
 * slows down (poll-focus.ts).
 */
export function useSessionPorts(sessionId: string | undefined, live: boolean) {
  return useQuery({
    queryKey: ['ports', sessionId],
    queryFn: ({ signal }) =>
      api<SessionPortsResponse>('GET', `/api/sessions/${sessionId}/ports`, undefined, signal),
    enabled: sessionId !== undefined && live,
    refetchInterval: focusAwareInterval(5_000),
    refetchIntervalInBackground: false,
  });
}

/**
 * Captured env strip (SPEC §4): the session's captured vars for display and
 * value-copying. Mirrors useSessionPorts: polls only while live, the 5s
 * interval is the refresh.
 */
export function useSessionEnv(sessionId: string | undefined, live: boolean) {
  return useQuery({
    queryKey: ['session-env', sessionId],
    queryFn: ({ signal }) =>
      api<SessionEnvResponse>('GET', `/api/sessions/${sessionId}/env`, undefined, signal),
    enabled: sessionId !== undefined && live,
    refetchInterval: focusAwareInterval(5_000),
    refetchIntervalInBackground: false,
  });
}

/** Clear a session's captured env: new shells and agent restarts stop receiving it. */
export function useClearSessionEnv() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      api<ClearSessionEnvResponse>('DELETE', `/api/sessions/${sessionId}/env`),
    onSuccess: (_res, sessionId) => {
      qc.setQueryData(['session-env', sessionId], { vars: [] } satisfies SessionEnvResponse);
    },
  });
}
