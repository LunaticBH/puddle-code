import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ProjectMemoryAgent,
  ProjectMemoryFileReply,
  ProjectMemoryList,
  ProjectMemoryPlace,
  ProjectMemoryReadOnlyReason,
  ProjectMemoryWriteReply,
  ProjectMemoryWriteRequest,
} from '@puddle/shared';
import { accountProbeRunning } from '../agents/accounts/probes.js';
import type { ProfileSharedConfig } from '../agents/accounts/shared-config.js';
import type { AdapterRegistry } from '../agents/registry.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { ProjectStore } from '../db/stores/projects.js';
import type { RepoStore } from '../db/stores/repos.js';
import { nodeArchiveFs, type ArchiveFs } from '../history/files.js';
import type { PuddlePaths } from '../paths.js';
import type { AccountActivityDeps } from '../sessions/account-activity.js';
import type { ConversationShare } from '../sessions/conversation-share.js';
import { findEntry } from './entries.js';
import { fileGone, mapped, placeGone, unreachable } from './errors.js';
import { listPlace } from './listing.js';
import { busyAmong, liveItems, type LiveSources } from './live.js';
import {
  agentAccounts,
  findPlace,
  projectPlaces,
  type AgentPlaces,
  type PlacesDeps,
  type ProjectPlaces,
  type ResolvedPlace,
} from './places.js';
import { MEMORY_TEXT, decodeRead, readBounded } from './read.js';
import { replaceMemoryFile } from './write.js';

/**
 * Project memory (memory and history M18a, SPEC §5 "Project memory"): every
 * folder that holds one project's auto memory now, one file's text, and the
 * replacement of one existing file's text while no session could be using it.
 *
 * Nothing is created, deleted or kept between requests. The places, the
 * guard's answers and the live folder keys are made again for every request,
 * always outside the store lock, so no git process runs while adoption is
 * held off. No log line, error message or `details` holds a path, a key, a
 * file name, file text or an account label.
 */

export type ProjectMemoryFs = ArchiveFs & Pick<typeof fsp, 'opendir' | 'realpath' | 'chmod'>;

export const nodeProjectMemoryFs: ProjectMemoryFs = {
  ...nodeArchiveFs,
  opendir: fsp.opendir,
  realpath: fsp.realpath,
  chmod: fsp.chmod,
};

export interface ProjectMemoryDeps {
  paths: Pick<PuddlePaths, 'home' | 'profilesDir' | 'profileSharedDir' | 'profileSessionsDir'>;
  projects: Pick<ProjectStore, 'get'>;
  repos: Pick<RepoStore, 'get'>;
  accounts: Pick<AccountStore, 'list'>;
  adapters: Pick<AdapterRegistry, 'list'>;
  sharedConfig: Pick<ProfileSharedConfig, 'isEnabled'>;
  activity: AccountActivityDeps;
  share: Pick<ConversationShare, 'runUnderStoreLock'>;
  /** Whether a probe runs in the account's config folder. `accountProbeRunning` by default. */
  probeRunning?: (configDir: string) => boolean;
  /** Whether the account's login terminal runs. Absent: never. */
  loginRunning?: (accountId: number) => boolean;
  /** The daemon's working folder, where most probes run. `process.cwd` by default. */
  cwd?: () => string;
  /** The live folder keys' clock (V15). 2,000 by default. */
  liveKeyClockMs?: number;
  fs?: ProjectMemoryFs;
  platform?: NodeJS.Platform;
  /** Tests only: runs after the temporary file is written and before the second read. */
  beforeFinalCheck?: () => Promise<void>;
}

/** The live folder keys' clock, once per request. */
export const LIVE_KEY_CLOCK_MS = 2_000;

export class ProjectMemory {
  private readonly fs: ProjectMemoryFs;
  private readonly platform: NodeJS.Platform;
  private readonly live: LiveSources;
  private readonly placesDeps: PlacesDeps;

  constructor(private readonly deps: ProjectMemoryDeps) {
    this.fs = deps.fs ?? nodeProjectMemoryFs;
    this.platform = deps.platform ?? process.platform;
    this.live = {
      activity: deps.activity,
      home: deps.paths.home,
      probeRunning: deps.probeRunning ?? accountProbeRunning,
      loginRunning: deps.loginRunning ?? (() => false),
      cwd: deps.cwd ?? (() => process.cwd()),
    };
    this.placesDeps = {
      paths: deps.paths,
      projects: deps.projects,
      repos: deps.repos,
      accounts: deps.accounts,
      adapters: deps.adapters,
      sharedConfig: deps.sharedConfig,
      live: this.live,
      liveKeyClockMs: deps.liveKeyClockMs ?? LIVE_KEY_CLOCK_MS,
      fs: this.fs,
      // Path rules follow the host: an injected platform chooses only the name,
      // read identity, permission and rename rules, so a test can take them on
      // any host.
      platform: process.platform,
    };
  }

  list(projectId: string): Promise<ProjectMemoryList> {
    return mapped('list', async () => {
      const computed = await projectPlaces(this.placesDeps, projectId);
      const agents: ProjectMemoryAgent[] = [];
      for (const agent of computed.agents) {
        const places: ProjectMemoryPlace[] = [];
        for (const place of agent.places) {
          const listing = await listPlace(this.fs, place.real, this.platform);
          if (listing === null) continue;
          places.push({
            id: place.id,
            kind: place.kind,
            account_id: place.accountId,
            path: place.dir,
            named_by_puddle: place.namedByPuddle,
            busy: this.placeBusy(computed, agent, place),
            files: listing.files,
            not_shown: listing.notShown,
            not_shown_more: listing.notShownMore,
            cut: listing.cut,
          });
        }
        agents.push({
          agent_type: agent.adapter.id,
          state: agent.state,
          reason: agent.reason,
          places,
          refused: agent.refused,
        });
      }
      return { project_id: computed.project.id, shared_config: computed.sharedConfig, agents };
    });
  }

  read(projectId: string, placeId: string, name: string): Promise<ProjectMemoryFileReply> {
    return mapped('read', async () => {
      const computed = await projectPlaces(this.placesDeps, projectId);
      const { agent, place } = matched(computed, placeId);
      const entry = await findEntry(this.fs, place.real, name, this.platform);
      const empty = { place: place.id, name: entry.name, size: 0, mtime_ms: 0 };
      if (entry.kind !== 'file')
        return closed(empty, [entry.kind === 'link' ? 'link' : 'not_file']);
      const path = join(place.real, entry.name);
      if (!MEMORY_TEXT.test(entry.name)) {
        const stat = await this.lstatFile(path);
        return closed({ ...empty, size: stat.size, mtime_ms: stat.mtimeMs }, ['not_md']);
      }
      const read = await readBounded(this.fs, path, this.platform);
      if (read.state === 'missing') throw fileGone();
      if (read.state === 'unsafe') return closed(empty, ['not_file']);
      const decoded = decodeRead(read);
      const reasons: ProjectMemoryReadOnlyReason[] = [...decoded.reasons];
      if (this.placeBusy(computed, agent, place)) reasons.push('busy');
      return {
        place: place.id,
        name: entry.name,
        size: read.size,
        mtime_ms: read.mtimeMs,
        text: decoded.text,
        shown_bytes: decoded.shownBytes,
        sha256: decoded.sha256,
        read_only: reasons,
        editable: reasons.length === 0,
      };
    });
  }

  write(
    projectId: string,
    placeId: string,
    name: string,
    request: ProjectMemoryWriteRequest,
  ): Promise<ProjectMemoryWriteReply> {
    return mapped('write', async () => {
      // Outside the lock: this runs git, and adoption must not wait for it.
      const computed = await projectPlaces(this.placesDeps, projectId);
      const { agent, place } = matched(computed, placeId);
      return this.deps.share.runUnderStoreLock(computed.project.profile_id, agent.adapter.id, () =>
        replaceMemoryFile(
          {
            fs: this.fs,
            platform: this.platform,
            busy: () => this.placeBusy(computed, agent, place),
            beforeFinalCheck: this.deps.beforeFinalCheck,
          },
          { profilesDir: this.deps.paths.profilesDir, dir: place.dir, name },
          request,
        ),
      );
    });
  }

  /**
   * The live session rule (V15), now and synchronously. The relevant accounts
   * are the place's own for an account place, and every account of the agent
   * in the profile for a store or shared place, including accounts whose
   * folders the guard refused.
   */
  private placeBusy(computed: ProjectPlaces, agent: AgentPlaces, place: ResolvedPlace): boolean {
    const accounts = agentAccounts(this.deps, computed.project.profile_id, agent.adapter.id);
    const relevant = new Set(
      place.kind === 'account' ? place.accountIds : accounts.map((account) => account.id),
    );
    const items = liveItems(this.live, agent.adapter, accounts);
    return busyAmong(items, relevant, agent.keys, agent.overflow);
  }

  private async lstatFile(path: string) {
    try {
      return await this.fs.lstat(path);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') throw fileGone();
      throw error;
    }
  }
}

/** The request's place with this id. An agent git could not answer makes a miss a 503. */
function matched(
  computed: ProjectPlaces,
  placeId: string,
): { agent: AgentPlaces; place: ResolvedPlace } {
  const found = findPlace(computed, placeId);
  if (found) return found;
  if (computed.agents.some((agent) => agent.reason === 'git_failed')) throw unreachable();
  throw placeGone();
}

function closed(
  base: { place: string; name: string; size: number; mtime_ms: number },
  reasons: ProjectMemoryReadOnlyReason[],
): ProjectMemoryFileReply {
  return {
    ...base,
    text: null,
    shown_bytes: 0,
    sha256: null,
    read_only: reasons,
    editable: false,
  };
}
