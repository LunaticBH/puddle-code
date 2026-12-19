/**
 * Reading the Claude app archive (application 28.78, memory and history M6,
 * SPEC §6 "History archive"). Local and SSH only: the profile access
 * middleware refuses every path here for a remote lease, and the connector
 * has no row. Every id in a path is checked before any file is touched.
 *
 * - `GET /api/profiles/:id/history/archive?cursor=&q=&limit=`: a page of chats.
 * - `GET .../archive/:uuid?from=&limit=`: the chat's header and a page of messages.
 * - `GET .../archive/:uuid/block?offset=&length=`: raw bytes inside one part.
 * - `GET .../archive/:uuid/artifacts/:n`: a recovered artifact as plain text.
 *
 * The two raw replies carry text the export gave us, which may be HTML or
 * script, so they are served the strictest way the daemon serves untrusted
 * file text (`/download`): a download, never inline, with `nosniff`, a
 * sandboxing content security policy and no caching. The artifact is
 * `text/plain`, the block `application/octet-stream`. The block's
 * `x-puddle-part` header names the type of the part its range lies in, and a
 * prose range comes with the archive's escape removed (`readBlock`).
 */
import { Hono, type Context } from 'hono';
import type { ZodType } from 'zod';
import {
  HISTORY_ARCHIVE_PART_HEADER,
  historyArchiveArtifactNumberSchema,
  historyArchiveBlockQuerySchema,
  historyArchiveListQuerySchema,
  historyArchivePageQuerySchema,
  historyArchiveUuidSchema,
} from '@puddle/shared';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import type { HistoryArchive } from '../../../history/archive/service.js';
import { ApiError } from '../../errors.js';
import { hexIdParam } from '../../validate.js';
import { historyApiError } from './errors.js';

export interface HistoryArchiveRouteDeps {
  profiles: Pick<ProfileStore, 'get'>;
  historyArchive: Pick<HistoryArchive, 'list' | 'page' | 'block' | 'artifact'>;
}

/** Headers for archive text a browser must never run, sniff or keep. */
export function untrustedTextHeaders(type: string, name: string, size: number) {
  return {
    'content-type': type,
    'content-length': String(size),
    'content-disposition': `attachment; filename="${name}"`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  };
}

export async function mapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw historyApiError(error);
  }
}

export function query<T>(c: Context, schema: ZodType<T>): T {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw ApiError.badRequest('invalid_query', 'The query is not valid');
  return parsed.data;
}

export function chatUuid(c: Context): string {
  const parsed = historyArchiveUuidSchema.safeParse(c.req.param('uuid'));
  if (!parsed.success) throw ApiError.badRequest('invalid_chat', 'Not an archived chat id');
  return parsed.data;
}

export function historyArchiveRoutes(deps: HistoryArchiveRouteDeps): Hono {
  return new Hono()
    .get('/:id/history/archive', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const q = query(c, historyArchiveListQuerySchema);
      return c.json(await mapped(() => deps.historyArchive.list(profile, q)));
    })
    .get('/:id/history/archive/:uuid', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const uuid = chatUuid(c);
      const q = query(c, historyArchivePageQuerySchema);
      c.header('cache-control', 'no-store');
      // The header names the import account (28.85), or null when it cannot.
      return c.json(
        await mapped(() => deps.historyArchive.page(profile, uuid, q, { importAccount: true })),
      );
    })
    .get('/:id/history/archive/:uuid/block', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const uuid = chatUuid(c);
      const { offset, length } = query(c, historyArchiveBlockQuerySchema);
      const { bytes, type } = await mapped(() =>
        deps.historyArchive.block(profile, uuid, offset, length),
      );
      // A copy of at most 256 KiB, in a buffer of its own.
      return new Response(new Uint8Array(bytes), {
        headers: {
          ...untrustedTextHeaders('application/octet-stream', 'block.bin', bytes.length),
          [HISTORY_ARCHIVE_PART_HEADER]: type,
        },
      });
    })
    .get('/:id/history/archive/:uuid/artifacts/:n', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const uuid = chatUuid(c);
      const n = historyArchiveArtifactNumberSchema.safeParse(c.req.param('n'));
      if (!n.success) throw ApiError.badRequest('invalid_artifact', 'Not an artifact number');
      const { size, body } = await mapped(() =>
        deps.historyArchive.artifact(profile, uuid, n.data),
      );
      return new Response(body, {
        headers: untrustedTextHeaders('text/plain; charset=utf-8', `artifact-${n.data}.txt`, size),
      });
    });
}
