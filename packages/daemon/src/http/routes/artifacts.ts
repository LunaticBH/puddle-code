import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { artifactChatSchema, type ArtifactChatReply } from '@puddle/shared';
import { startArtifactChat, type ArtifactChatDeps } from '../../sessions/artifacts/chat.js';
import { hexIdParam, parseBody } from '../validate.js';

/**
 * Artifact chats (application 28.88, artifacts and schedules A3, SPEC §6).
 * Local and SSH only: `security/profile-access.ts` refuses the path to a
 * remote lease, since no rule there names it, and the connector has no row.
 */

/** The longest valid body fits in 64 KiB even when JSON spells every character in six bytes. */
const BODY_BYTES = 64 * 1024;

export function artifactChatRoutes(deps: ArtifactChatDeps): Hono {
  return new Hono()
    .use(
      '/:id/artifacts/chats',
      bodyLimit({
        maxSize: BODY_BYTES,
        onError: (c) =>
          c.json({ error: { code: 'invalid_request', message: 'The request is too large.' } }, 413),
      }),
    )
    .post('/:id/artifacts/chats', async (c) => {
      const id = hexIdParam(c);
      const body = await parseBody(c, artifactChatSchema);
      const session = await startArtifactChat(deps, id, body);
      return c.json({ session } satisfies ArtifactChatReply, 201);
    });
}
