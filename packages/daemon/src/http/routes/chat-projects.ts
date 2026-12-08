import { existsSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import {
  chatProjectsRootRefusal,
  createChatProjectRequestSchema,
  DEFAULT_CHAT_PROJECTS_ROOT,
  type Project,
} from '@puddle/shared';
import type { AdapterRegistry } from '../../agents/registry.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { ProjectStore } from '../../db/stores/projects.js';
import type { RepoStore } from '../../db/stores/repos.js';
import type { PuddlePaths } from '../../paths.js';
import type { ConversationCatalogue } from '../../sessions/conversation-catalogue.js';
import {
  chatFolderPath,
  chatProjectSlug,
  chatSeedFiles,
  createChatFolder,
  expandChatParent,
  forbiddenChatLocation,
  realLocation,
} from '../../worktrees/chat-project.js';
import { ApiError } from '../errors.js';
import { parseBody } from '../validate.js';

export interface ChatProjectRouteDeps {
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
}

function forbidden(): ApiError {
  return ApiError.badRequest(
    'chat_folder_forbidden',
    'Chat folders cannot go inside the Puddle home, an account folder or a .claude folder.',
  );
}

/**
 * POST /api/projects/chat (28.55, roadmap chat-mode C30). Local/SSH only: the
 * connector has no row for it and profile access refuses it to remote leases.
 * Every check runs before the first write. Only the configured root may be
 * created on the way, and the new folder itself is created exclusively.
 */
export function chatProjectRoutes(deps: ChatProjectRouteDeps): Hono {
  const home = deps.homeDir ?? homedir;
  return new Hono().post('/chat', async (c) => {
    const body = await parseBody(c, createChatProjectRequestSchema);
    deps.profiles.get(body.profile_id);
    if (deps.projects.list(body.profile_id).some((project) => project.name === body.name))
      throw ApiError.conflict('project_exists', 'A project with this name already exists.');

    const configured = body.parent === undefined;
    const raw =
      body.parent ??
      deps.profiles.getSettings(body.profile_id).chatProjectsRoot ??
      DEFAULT_CHAT_PROJECTS_ROOT;
    const refusal = chatProjectsRootRefusal(raw);
    if (refusal) throw ApiError.badRequest('invalid_parent', refusal);
    const parent = expandChatParent(raw, home());
    const target = chatFolderPath(parent, chatProjectSlug(body.name));
    const roots = [
      deps.paths.home,
      join(home(), '.claude'),
      ...deps.accounts.list().map((account) => account.config_dir),
    ];
    if (forbiddenChatLocation(realLocation(target), roots)) throw forbidden();
    // Each agent's seed is checked before anything is created (C31).
    const seed = chatSeedFiles(deps.adapters.list());

    if (configured) {
      await mkdir(parent, { recursive: true });
    } else if (!existsSync(parent) || !statSync(parent).isDirectory()) {
      throw ApiError.badRequest('parent_missing', 'The parent folder does not exist.');
    }
    // Again on real paths, now that the parent exists: a link swapped in above
    // the new folder must not move it into a forbidden place.
    const real = realLocation(target);
    if (forbiddenChatLocation(real, roots)) throw forbidden();

    const folder = await createChatFolder(real, body.name, seed);
    let project: Project;
    try {
      project = deps.projects.transaction(() => {
        const repo = deps.repos.create({
          path: folder.path,
          default_base_branch: '',
          onboarding_notes: null,
          fetch_enabled: false,
        });
        return deps.projects.create(
          {
            profile_id: body.profile_id,
            repo_id: repo.id,
            name: body.name,
            abbrev: body.abbrev,
            colour: body.colour,
          },
          'chat',
        );
      });
    } catch (error) {
      await folder.remove().catch(() => undefined);
      throw error;
    }
    deps.catalogue.reconcileWatchers();
    deps.catalogue.refreshProject(project.id);
    return c.json(project, 201);
  });
}
