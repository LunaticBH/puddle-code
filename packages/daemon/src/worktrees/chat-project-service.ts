import { existsSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import {
  chatProjectsRootRefusal,
  DEFAULT_CHAT_PROJECTS_ROOT,
  type CreateChatProjectRequest,
  type Project,
} from '@puddle/shared';
import type { ChatProjectSeedFile } from '../agents/adapter.js';
import type { AdapterRegistry } from '../agents/registry.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import { newProjectId, type ProjectStore } from '../db/stores/projects.js';
import type { RepoStore } from '../db/stores/repos.js';
import { ApiError } from '../http/errors.js';
import type { PuddlePaths } from '../paths.js';
import type { ConversationCatalogue } from '../sessions/conversation-catalogue.js';
import {
  removeFolderBounded,
  type FolderIdentity,
  type FolderRemoval,
  type RemoveFolderOptions,
} from './chat-folder-removal.js';
import {
  chatFolderPath,
  chatProjectSlug,
  chatSeedFiles,
  checkChatFolderOptions,
  createChatFolder,
  expandChatParent,
  forbiddenChatLocation,
  forbiddenChatRoots,
  realLocation,
  type ChatFolderOptions,
} from './chat-project.js';

/**
 * Chat project creation (SPEC §11, "Chat projects"; memory and history M16a,
 * contract C1), in two halves so a caller can build into the folder between
 * them. `planChatProject` checks with no write. `prepareChatProject` makes
 * the folder and writes no row. `registerChatProject` writes the repository
 * and project rows in one transaction, and that transaction is the only
 * commit point: before it, the caller removes the prepared folder through the
 * bounded walk; after it, nothing is removed.
 *
 * Every check runs before the first write. Only the configured root may be
 * created on the way, and the new folder itself is created exclusively. No
 * lock is taken: races are settled by the exclusive folder create and the
 * `UNIQUE` constraints.
 */

export interface ChatProjectServiceDeps {
  paths: Pick<PuddlePaths, 'home'>;
  profiles: ProfileStore;
  projects: ProjectStore;
  repos: RepoStore;
  accounts: Pick<AccountStore, 'list'>;
  /** Each agent's `chatProjectSeed` (C31) is written into the new folder. */
  adapters: Pick<AdapterRegistry, 'list'>;
  catalogue: Pick<ConversationCatalogue, 'reconcileWatchers' | 'refreshProject'>;
  /** The host home for `~`; tests pass a temporary one. */
  homeDir?: () => string;
  /** Tests only: passed to every removal a prepared project makes. The daemon never sets it. */
  removal?: Pick<RemoveFolderOptions, 'fs' | 'sleep' | 'platform'>;
}

export interface ChatProjectPlan {
  readonly request: Readonly<CreateChatProjectRequest>;
  readonly slug: string;
  /** The parent came from the profile setting or the default. */
  readonly configured: boolean;
  /** `expandChatParent`'s result. */
  readonly parent: string;
  /** `chatFolderPath(parent, slug)`. */
  readonly target: string;
  /** `realLocation(target)` when planned. */
  readonly real: string;
  /** The places a chat folder may never go. */
  readonly roots: readonly string[];
  readonly seed: readonly ChatProjectSeedFile[];
}

export type PrepareChatProjectOptions = ChatFolderOptions;

export interface PreparedChatProject {
  /** Allocated now: no row holds it yet. */
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  /** The real path the folder was made at. */
  readonly folder: string;
  /** `dirname(folder)`, taken in the same step as `folder`. */
  readonly root: string;
  readonly request: Readonly<CreateChatProjectRequest>;
  /**
   * Removes `folder` and nothing else, through `removeFolderBounded`. A
   * second call returns the first call's promise. Never rejects before
   * register; throws at once after it.
   */
  remove(options?: Pick<RemoveFolderOptions, 'deadlineMs' | 'signal'>): Promise<FolderRemoval>;
}

type PreparedState =
  | { phase: 'prepared' }
  | { phase: 'removing' | 'removed'; removal: Promise<FolderRemoval> }
  | { phase: 'registered' };

/** Each prepared project's state, private to this module. */
const states = new WeakMap<PreparedChatProject, PreparedState>();

function forbidden(): ApiError {
  return ApiError.badRequest(
    'chat_folder_forbidden',
    'Chat folders cannot go inside the Puddle home, an account folder or a .claude folder.',
  );
}

/**
 * Every check before prepare's first write, with no write: the profile, a
 * taken name, the parent, a forbidden place, each adapter's chat seed and a
 * missing explicit parent. It never creates the configured root.
 */
export function planChatProject(
  deps: ChatProjectServiceDeps,
  input: CreateChatProjectRequest,
): ChatProjectPlan {
  const home = deps.homeDir ?? homedir;
  deps.profiles.get(input.profile_id);
  if (deps.projects.list(input.profile_id).some((project) => project.name === input.name))
    throw ApiError.conflict('project_exists', 'A project with this name already exists.');

  const configured = input.parent === undefined;
  const raw =
    input.parent ??
    deps.profiles.getSettings(input.profile_id).chatProjectsRoot ??
    DEFAULT_CHAT_PROJECTS_ROOT;
  const refusal = chatProjectsRootRefusal(raw);
  if (refusal) throw ApiError.badRequest('invalid_parent', refusal);
  const parent = expandChatParent(raw, home());
  const slug = chatProjectSlug(input.name);
  const target = chatFolderPath(parent, slug);
  const roots = forbiddenChatRoots(
    deps.paths.home,
    home(),
    deps.accounts.list().map((account) => account.config_dir),
  );
  const real = realLocation(target);
  if (forbiddenChatLocation(real, roots)) throw forbidden();
  // Each agent's seed is checked before anything is created (C31).
  const seed = chatSeedFiles(deps.adapters.list());
  if (!configured && (!existsSync(parent) || !statSync(parent).isDirectory()))
    throw ApiError.badRequest('parent_missing', 'The parent folder does not exist.');
  return { request: { ...input }, slug, configured, parent, target, real, roots, seed };
}

/**
 * Everything up to the folder, and no row: no view lists it and no watcher
 * sees it until register. The id is allocated last, once the folder exists.
 */
export async function prepareChatProject(
  deps: ChatProjectServiceDeps,
  input: CreateChatProjectRequest,
  options: PrepareChatProjectOptions = {},
): Promise<PreparedChatProject> {
  const plan = planChatProject(deps, input);
  checkChatFolderOptions(options);
  if (plan.configured) await mkdir(plan.parent, { recursive: true });
  // Again on real paths, now that the parent exists: a link swapped in above
  // the new folder must not move it into a forbidden place. The parent exists
  // and the target does not, so its parent is the parent's real location.
  const real = realLocation(plan.target);
  const root = dirname(real);
  if (forbiddenChatLocation(real, plan.roots)) throw forbidden();
  const folder = await createChatFolder(real, input.name, plan.seed, options);
  const id = newProjectId();
  return preparedProject(deps, plan, id, real, root, folder.identity);
}

function preparedProject(
  deps: ChatProjectServiceDeps,
  plan: ChatProjectPlan,
  id: string,
  folder: string,
  root: string,
  identity: FolderIdentity,
): PreparedChatProject {
  const prepared: PreparedChatProject = {
    id,
    name: plan.request.name,
    slug: plan.slug,
    folder,
    root,
    request: plan.request,
    remove(options) {
      const state = states.get(prepared)!;
      if (state.phase === 'registered')
        throw new Error('a registered chat project is never removed');
      if (state.phase !== 'prepared') return state.removal;
      const removal = removeFolderBounded(folder, {
        root,
        identity,
        deadlineMs: options?.deadlineMs,
        signal: options?.signal,
        ...deps.removal,
      }).catch((): FolderRemoval => ({ removed: false, cause: 'failed' }));
      states.set(prepared, { phase: 'removing', removal });
      void removal.then(() => states.set(prepared, { phase: 'removed', removal }));
      return removal;
    },
  };
  states.set(prepared, { phase: 'prepared' });
  return prepared;
}

/**
 * Writes the repository and project rows in one transaction: the commit
 * point. It never removes the folder when the transaction throws, because
 * only the caller knows its commit point. Once the transaction committed it
 * never throws: a catalogue that fails is logged with the project id and the
 * error's type only, and finds the project at its next scan.
 */
export function registerChatProject(
  deps: ChatProjectServiceDeps,
  prepared: PreparedChatProject,
): Project {
  const state = states.get(prepared);
  if (state?.phase !== 'prepared') throw new Error('chat project is not prepared');
  const { request } = prepared;
  const project = deps.projects.transaction(() => {
    const repo = deps.repos.create({
      path: prepared.folder,
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    return deps.projects.create(
      {
        profile_id: request.profile_id,
        repo_id: repo.id,
        name: request.name,
        abbrev: request.abbrev,
        colour: request.colour,
      },
      'chat',
      prepared.id,
    );
  });
  states.set(prepared, { phase: 'registered' });
  const refresh = (act: () => void) => {
    try {
      act();
    } catch (error) {
      const type = error instanceof Error ? error.constructor.name : typeof error;
      console.warn(`chat project ${project.id}: catalogue refresh failed: ${type}`);
    }
  };
  refresh(() => deps.catalogue.reconcileWatchers());
  refresh(() => deps.catalogue.refreshProject(project.id));
  return project;
}

/** Prepare, then register; a failed register removes the prepared folder first. */
export async function createChatProject(
  deps: ChatProjectServiceDeps,
  input: CreateChatProjectRequest,
): Promise<Project> {
  const prepared = await prepareChatProject(deps, input);
  try {
    return registerChatProject(deps, prepared);
  } catch (error) {
    await prepared.remove();
    throw error;
  }
}
