import type { Account, Project } from '@puddle/shared';
import type {
  AgentAdapter,
  MemoryLiveKey,
  MemoryPlaceKind,
  MemoryUnavailableReason,
} from '../agents/adapter.js';
import {
  realMemoryFolder,
  unreadableLog,
  type MemoryFolderCheck,
  type MemoryGuardFs,
} from '../agents/memory-places.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { ProjectStore } from '../db/stores/projects.js';
import type { RepoStore } from '../db/stores/repos.js';
import type { AdapterRegistry } from '../agents/registry.js';
import type { ProfileSharedConfig } from '../agents/accounts/shared-config.js';
import type { PuddlePaths } from '../paths.js';
import { nameOf } from './errors.js';
import { LIVE_FOLDER_LIMIT, distinctFolders, liveItems, type LiveSources } from './live.js';
import { memoryPlaceId } from './place-id.js';

/**
 * One request's places (memory and history M18a). Computed again for every
 * request and never kept: the place ids, the guard's answers and the live
 * folder keys all belong to the request that made them.
 */

export interface ResolvedPlace {
  readonly id: string;
  readonly kind: MemoryPlaceKind;
  readonly accountId: number | null;
  readonly accountIds: readonly number[];
  readonly dir: string;
  readonly real: string;
  readonly namedByPuddle: boolean;
}

export interface AgentPlaces {
  readonly adapter: AgentAdapter;
  readonly state: 'found' | 'unavailable';
  readonly reason: MemoryUnavailableReason | null;
  readonly places: readonly ResolvedPlace[];
  readonly refused: number;
  /** Each live folder's key answer, taken before any lock. */
  readonly keys: ReadonlyMap<string, MemoryLiveKey>;
  /** More than 32 distinct live folders: every item reads as unknown. */
  readonly overflow: boolean;
}

export interface ProjectPlaces {
  readonly project: Project;
  readonly sharedConfig: boolean;
  readonly agents: readonly AgentPlaces[];
}

export interface PlacesDeps {
  readonly paths: Pick<PuddlePaths, 'profilesDir' | 'profileSharedDir' | 'profileSessionsDir'>;
  readonly projects: Pick<ProjectStore, 'get'>;
  readonly repos: Pick<RepoStore, 'get'>;
  readonly accounts: Pick<AccountStore, 'list'>;
  readonly adapters: Pick<AdapterRegistry, 'list'>;
  readonly sharedConfig: Pick<ProfileSharedConfig, 'isEnabled'>;
  readonly live: LiveSources;
  readonly liveKeyClockMs: number;
  readonly fs: MemoryGuardFs;
  readonly platform: NodeJS.Platform;
}

/** The agent's accounts of the profile, in `AccountStore.list` order. */
export function agentAccounts(
  deps: Pick<PlacesDeps, 'accounts'>,
  profileId: string,
  agentType: string,
): Account[] {
  return deps.accounts.list(profileId).filter((account) => account.agent_type === agentType);
}

export async function projectPlaces(deps: PlacesDeps, projectId: string): Promise<ProjectPlaces> {
  const project = deps.projects.get(projectId);
  const repo = deps.repos.get(project.repo_id);
  const on = deps.sharedConfig.isEnabled(project.profile_id);
  const controller = new AbortController();
  const clock = setTimeout(() => controller.abort(), deps.liveKeyClockMs);
  const agents: AgentPlaces[] = [];
  const unreadable = unreadableLog();
  try {
    for (const adapter of deps.adapters.list()) {
      if (!adapter.memoryPlaces) continue;
      const accounts = agentAccounts(deps, project.profile_id, adapter.id);
      const folders = distinctFolders(liveItems(deps.live, adapter, accounts));
      const overflow = folders.length > LIVE_FOLDER_LIMIT;
      const liveFolders = overflow ? [] : folders;
      let answer;
      try {
        answer = await adapter.memoryPlaces({
          repoPath: repo.path,
          profilesDir: deps.paths.profilesDir,
          sharedDir: deps.paths.profileSharedDir(project.profile_id, adapter.id),
          sharedConfigOn: on,
          storeRoot: deps.paths.profileSessionsDir(project.profile_id, adapter.id),
          accounts: accounts.map((account) => ({ id: account.id, config_dir: account.config_dir })),
          liveFolders,
          signal: controller.signal,
          platform: deps.platform,
        });
      } catch (error) {
        console.error(`project memory: places failed (${nameOf(error)})`);
        answer = { state: 'unavailable', reason: 'git_failed' } as const;
      }
      if (answer.state === 'unavailable') {
        agents.push(unavailable(adapter, answer.reason));
        continue;
      }
      const keys = new Map<string, MemoryLiveKey>();
      liveFolders.forEach((folder, index) => keys.set(folder, answer.liveKeys[index] ?? 'unknown'));
      // An adapter cannot widen the guard: every place is checked again here.
      const places: ResolvedPlace[] = [];
      let refused = answer.refused;
      for (const place of answer.places) {
        let check: MemoryFolderCheck;
        try {
          check = await realMemoryFolder(deps.paths.profilesDir, place.dir, deps.platform, deps.fs);
        } catch (error) {
          // Could not look in it: refused, never absent, and the other places stay.
          unreadable(error);
          check = { state: 'refused' };
        }
        if (check.state !== 'ok') {
          if (check.state === 'refused') refused++;
          continue;
        }
        places.push({
          id: memoryPlaceId(
            project.profile_id,
            adapter.id,
            place.kind,
            place.accountId,
            answer.key,
          ),
          kind: place.kind,
          accountId: place.accountId,
          accountIds: [...place.accountIds],
          dir: place.dir,
          real: check.real,
          namedByPuddle: place.namedByPuddle,
        });
      }
      agents.push({ adapter, state: 'found', reason: null, places, refused, keys, overflow });
    }
  } finally {
    clearTimeout(clock);
  }
  return { project, sharedConfig: on, agents };
}

function unavailable(adapter: AgentAdapter, reason: MemoryUnavailableReason): AgentPlaces {
  return {
    adapter,
    state: 'unavailable',
    reason,
    places: [],
    refused: 0,
    keys: new Map(),
    overflow: false,
  };
}

/** The place with this id among the request's places, and its agent. */
export function findPlace(
  computed: ProjectPlaces,
  placeId: string,
): { agent: AgentPlaces; place: ResolvedPlace } | null {
  for (const agent of computed.agents) {
    const place = agent.places.find((candidate) => candidate.id === placeId);
    if (place) return { agent, place };
  }
  return null;
}
