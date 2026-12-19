import type { Context } from 'hono';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  PROJECT_MEMORY_LIMITS,
  projectMemoryPlaceIdSchema,
  projectMemoryWriteRequestSchema,
} from '@puddle/shared';
import { BAD_PLACE } from '../../project-memory/errors.js';
import type { ProjectMemory } from '../../project-memory/service.js';
import { ApiError } from '../errors.js';
import { hexIdParam, parseBody } from '../validate.js';

/**
 * Project memory (application 28.87, memory and history M18a, SPEC §6).
 * Local and SSH only: `security/profile-access.ts` refuses these paths to a
 * remote lease and the connector has no row for them.
 *
 * The file name is the path segment as Hono decodes it. An escape Hono cannot
 * decode stays literal text, so it can only ever match an entry of that
 * literal name, which is a real listed entry.
 */

/** JSON can spell one byte as six (`\u0000`), so the raw body may be six times the text. */
const BODY_BYTES = 6 * PROJECT_MEMORY_LIMITS.readBytes + 16 * 1024;

export function projectMemoryRoutes(memory: ProjectMemory): Hono {
  return new Hono()
    .use(
      '/:id/memory/*',
      bodyLimit({
        maxSize: BODY_BYTES,
        onError: (c) =>
          c.json(
            { error: { code: 'invalid_request', message: 'The text is longer than 256 KiB.' } },
            413,
          ),
      }),
    )
    .get('/:id/memory', async (c) => {
      const id = hexIdParam(c);
      return c.json(await memory.list(id));
    })
    .get('/:id/memory/:place/:name', async (c) => {
      const id = hexIdParam(c);
      return c.json(await memory.read(id, placeParam(c), c.req.param('name')));
    })
    .put('/:id/memory/:place/:name', async (c) => {
      const id = hexIdParam(c);
      const place = placeParam(c);
      const body = await parseBody(c, projectMemoryWriteRequestSchema);
      return c.json(await memory.write(id, place, c.req.param('name'), body));
    });
}

function placeParam(c: Context): string {
  const parsed = projectMemoryPlaceIdSchema.safeParse(c.req.param('place'));
  if (!parsed.success) throw ApiError.badRequest('invalid_request', BAD_PLACE);
  return parsed.data;
}
