import { Hono } from 'hono';
import { requestAuthority } from '../../security/middleware.js';
import {
  compactSessions,
  FORK_OVERVIEW_QUERY,
  withForkColumns,
  type WorkspaceOverview,
  archiveRequestSchema,
  createProjectRequestSchema,
  patchProjectRequestSchema,
  type ProjectDetail,
} from '@puddle/shared';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { ProjectStore } from '../../db/stores/projects.js';
import type { RepoStore } from '../../db/stores/repos.js';
import type { SessionService } from '../../sessions/service.js';
import type { ConversationCatalogue } from '../../sessions/conversation-catalogue.js';
import type { WorktreeManager } from '../../worktrees/manager.js';
import { hexIdParam, parseBody } from '../validate.js';
import { projectCatalogue } from './project-catalogue.js';

export interface ProjectRouteDeps {
  projects: ProjectStore;
  profiles: ProfileStore;
  repos: RepoStore;
  service: SessionService;
  catalogue: ConversationCatalogue;
  worktrees: WorktreeManager;
}

export function projectRoutes(deps: ProjectRouteDeps): Hono {
  return new Hono()
    .get('/catalogue', (c) =>
      c.json(
        projectCatalogue(
          deps,
          (c.var as { remoteProfile?: string }).remoteProfile ?? c.req.query('profile'),
        ),
      ),
    )
    .get('/', (c) => {
      const profile = c.req.query('profile');
      return c.json(deps.projects.list(profile));
    })
    .post('/', async (c) => {
      const body = await parseBody(c, createProjectRequestSchema);
      deps.profiles.get(body.profile_id);
      deps.repos.get(body.repo_id);
      const project = deps.projects.create(body);
      deps.catalogue.reconcileWatchers();
      deps.catalogue.refreshProject(project.id);
      return c.json(project, 201);
    })
    .get('/:id', (c) => {
      const project = deps.projects.get(hexIdParam(c));
      // Fetch-on-project-open (SPEC §4): fire-and-forget, never blocks the UI.
      const repo = deps.repos.get(project.repo_id);
      void deps.worktrees
        .fetchRepo(repo, 'open')
        .catch((e) => console.warn(`open-fetch failed for ${repo.path}: ${(e as Error).message}`));
      const sessions = deps.service.list({ project_id: project.id });
      const mode = c.req.query('overview');
      if (
        (mode === 'open' || mode === 'list') &&
        !(c.var as { remoteProfile?: string }).remoteProfile
      ) {
        return c.json<WorkspaceOverview>({
          project,
          // The fork fields ride on the overview when asked for (fork 120).
          overview: withForkColumns(
            compactSessions(sessions),
            sessions,
            c.req.query(FORK_OVERVIEW_QUERY) === '1',
          ),
          ...(mode === 'open'
            ? {
                settings: deps.profiles.getSettings(project.profile_id),
                projects: deps.projects.list(project.profile_id),
              }
            : {}),
        });
      }
      return c.json<ProjectDetail>({ project, sessions });
    })
    .post('/:id/conversations/refresh', (c) => {
      const project = deps.projects.get(hexIdParam(c));
      if (!project.archived) deps.catalogue.refreshProject(project.id);
      return c.body(null, 204);
    })
    .patch('/:id', async (c) => {
      const id = hexIdParam(c);
      deps.projects.get(id); // 404 guard
      const body = await parseBody(c, patchProjectRequestSchema);
      let project =
        body.name !== undefined || body.abbrev !== undefined || body.colour !== undefined
          ? deps.projects.update(id, { name: body.name, abbrev: body.abbrev, colour: body.colour })
          : undefined;
      // Archive is a pure hide flag — reversible, retains every session and
      // worktree (distinct from POST /:id/archive, which archives the sessions).
      if (body.archived !== undefined) {
        project = deps.projects.setArchived(id, body.archived);
        deps.catalogue.reconcileWatchers();
        if (!body.archived) deps.catalogue.refreshProject(id);
      }
      return c.json(project ?? deps.projects.get(id));
    })
    .post('/:id/archive', async (c) => {
      const body = await parseBody(c, archiveRequestSchema);
      await deps.service.archiveProject(hexIdParam(c), body.force, requestAuthority(c));
      return c.body(null, 204);
    });
}
