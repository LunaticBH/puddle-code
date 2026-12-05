import { requestAuthority } from '../../security/middleware.js';
import { existsSync } from 'node:fs';
import { Hono } from 'hono';
import {
  createSessionRequestSchema,
  handoffSessionRequestSchema,
  migrateSessionRequestSchema,
  patchSessionRequestSchema,
  sessionStatusSchema,
  restartSessionRuntimeRequestSchema,
  type ClearSessionEnvResponse,
  type MigrationPreflight,
  type Session,
  type SessionEnvResponse,
  type SessionPortsResponse,
} from '@puddle/shared';
import type { PortScanner } from '../../ports/scanner.js';
import type { SessionService } from '../../sessions/service.js';
import { gitSummary } from '../../worktrees/inspect.js';
import { ApiError } from '../errors.js';
import { parseBody } from '../validate.js';

export function sessionRoutes(deps: { service: SessionService; scanner: PortScanner }): Hono {
  return (
    new Hono()
      .get('/', (c) => {
        const project = c.req.query('project');
        const profile = c.req.query('profile');
        const statusRaw = c.req.query('status');
        const status =
          statusRaw !== undefined ? sessionStatusSchema.safeParse(statusRaw) : undefined;
        if (status && !status.success) {
          throw ApiError.badRequest('invalid_status', `unknown status '${statusRaw}'`);
        }
        return c.json(
          deps.service.list({
            project_id: project,
            profile_id: profile,
            status: status?.data,
          }),
        );
      })
      .post('/', async (c) => {
        const body = await parseBody(c, createSessionRequestSchema);
        return c.json(await deps.service.create(body), 201);
      })
      .get('/:id', async (c) => {
        const session = deps.service.get(c.req.param('id'));
        // Computed on read, single-session GET only (SPEC §6/§8): too
        // expensive to run per row on the list endpoint.
        const git_summary = existsSync(session.worktree_path)
          ? await gitSummary(session.worktree_path, session.base_branch)
          : null;
        return c.json<Session>({ ...session, git_summary });
      })
      .patch('/:id', async (c) => {
        const body = await parseBody(c, patchSessionRequestSchema);
        return c.json(deps.service.rename(c.req.param('id'), body.title));
      })
      .post('/:id/resume', async (c) => c.json(await deps.service.resume(c.req.param('id'))))
      .get('/:id/runtime', async (c) =>
        c.json(await deps.service.inspectRuntime(c.req.param('id'), requestAuthority(c))),
      )
      .post('/:id/runtime/restart', async (c) => {
        const body = await parseBody(c, restartSessionRuntimeRequestSchema);
        return c.json(
          await deps.service.restartRuntime(c.req.param('id'), body, requestAuthority(c)),
        );
      })
      .get('/:id/migrate/preflight', async (c) =>
        c.json<MigrationPreflight>(
          await deps.service.migrationPreflight(c.req.param('id'), requestAuthority(c)),
        ),
      )
      .post('/:id/migrate', async (c) => {
        const body = await parseBody(c, migrateSessionRequestSchema);
        return c.json(
          await deps.service.migrate(
            c.req.param('id'),
            body.account_id,
            requestAuthority(c),
            body.expected_preflight,
          ),
        );
      })
      // Tier 2: returns the NEW session, not the one in the path (SPEC §5).
      .post('/:id/handoff', async (c) => {
        const body = await parseBody(c, handoffSessionRequestSchema);
        return c.json(await deps.service.handoff(c.req.param('id'), body.account_id));
      })
      .post('/:id/kill', async (c) =>
        c.json(await deps.service.kill(c.req.param('id'), requestAuthority(c))),
      )
      // Archive is now a reversible hide with no options (SPEC §4) — the worktree
      // and conversation are kept, so there is nothing to confirm or force.
      .post('/:id/archive', async (c) =>
        c.json(await deps.service.archive(c.req.param('id'), requestAuthority(c))),
      )
      .post('/:id/unarchive', async (c) => c.json(await deps.service.unarchive(c.req.param('id'))))
      .get('/:id/ports', async (c) => {
        const id = c.req.param('id');
        deps.service.get(id); // 404 for an unknown session
        const ports = await deps.scanner.scan(id);
        return c.json<SessionPortsResponse>({ ports, scanned_at: new Date().toISOString() });
      })
      .get('/:id/env', (c) =>
        c.json<SessionEnvResponse>(deps.service.capturedEnv(c.req.param('id'))),
      )
      .delete('/:id/env', async (c) =>
        c.json<ClearSessionEnvResponse>(
          await deps.service.clearCapturedEnv(c.req.param('id'), requestAuthority(c)),
        ),
      )
  );
}
