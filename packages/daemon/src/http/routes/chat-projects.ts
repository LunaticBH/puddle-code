import { Hono } from 'hono';
import { createChatProjectRequestSchema } from '@puddle/shared';
import {
  createChatProject,
  type ChatProjectServiceDeps,
} from '../../worktrees/chat-project-service.js';
import { parseBody } from '../validate.js';

export type ChatProjectRouteDeps = ChatProjectServiceDeps;

/**
 * POST /api/projects/chat (fork 65, roadmap chat-mode C30). Local/SSH only: the
 * connector has no row for it and profile access refuses it to remote leases.
 * The checks, the folder and the rows live in `worktrees/chat-project-service.ts`.
 */
export function chatProjectRoutes(deps: ChatProjectRouteDeps): Hono {
  return new Hono().post('/chat', async (c) => {
    const body = await parseBody(c, createChatProjectRequestSchema);
    const project = await createChatProject(deps, body);
    return c.json(project, 201);
  });
}
