import { canPreview, thumbnail } from './files/thumbnail.js';
import { mediaMime } from './media-mime.js';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { stat } from 'node:fs/promises';
import { directoryEntries } from './files/tree.js';
import { directoryZip, webFileStream } from './files/download.js';
import {
  MAX_UPLOAD_BYTES,
  uploadAttachments,
  uploadFiles,
  uploadTooLarge,
} from './files/upload.js';
import { attachmentRoot, uploadsExclusion } from './files/attachments.js';
import { Hono } from 'hono';
import { newFileContent } from '../../../notebooks/empty.js';
import {
  UPLOADS_DIR,
  putFileRequestSchema,
  type FileResponse,
  type PutFileResponse,
  type TreeResponse,
  type UploadResponse,
} from '@puddle/shared';
import { wireRelative } from '../../../host-path.js';
import { ApiError } from '../../errors.js';
import { parseBody } from '../../validate.js';
import {
  browseRoot,
  containedPath,
  containedWritePath,
  resolveWorktree,
  type WorktreeDeps,
} from './worktree-shared.js';
import { onDiskRelative } from './windows-paths.js';

/** Editor read cap: generous for source files, hostile to accidentally opening a media dump. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Binary sniffing looks for a NUL byte within this many leading bytes. */
const SNIFF_BYTES = 8 * 1024;

function contentDisposition(filename: string): string {
  return `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * The path a save answers with. Windows answers the case the file is stored
 * in, so a save typed as `Docs/notes.md` into an existing `docs/` names the
 * tree's own row; POSIX (where `onDiskRelative` is always null) answers the
 * request's own `rel`.
 */
async function savedPath(root: string, target: string, rel: string): Promise<string> {
  const onDisk = await onDiskRelative(root, target);
  return onDisk === null ? rel : wireRelative(onDisk);
}

/**
 * Browse, read, write, upload to, and download from a session's worktree
 * (SPEC §6/§8, Phase 3 file explorer). Mounted by `worktrees.ts`.
 */
export function worktreeFileRoutes(deps: WorktreeDeps): Hono {
  return new Hono()
    .get('/:sid/tree', async (c) => {
      // `?root=` (protocol 10.2): browse outside the worktree, read-only.
      const root = browseRoot(c, resolveWorktree(deps, c).root);
      const rel = c.req.query('path') ?? '';
      const dir = containedPath(root, rel);
      const metadata = await stat(dir).catch(() => null);
      if (!metadata) throw ApiError.notFound('path', rel || '.');
      if (!metadata.isDirectory())
        throw ApiError.badRequest('not_a_directory', `${rel || '.'} is not a directory`);
      const entries = await directoryEntries(dir, c.req.raw.signal);
      return c.json<TreeResponse>({ path: rel, entries });
    })

    .get('/:sid/file', (c) => {
      const root = browseRoot(c, resolveWorktree(deps, c).root);
      const rel = c.req.query('path') ?? '';
      const target = containedPath(root, rel);
      if (!existsSync(target)) throw ApiError.notFound('file', rel);
      const st = statSync(target);
      if (!st.isFile()) throw ApiError.badRequest('not_a_file', `${rel} is not a file`);
      if (st.size > MAX_FILE_BYTES) {
        throw new ApiError(
          413,
          'file_too_large',
          `${rel} is ${st.size} bytes; the cap is ${MAX_FILE_BYTES}`,
        );
      }
      const buf = readFileSync(target);
      const binary = buf.subarray(0, SNIFF_BYTES).includes(0);
      return c.json<FileResponse>({
        path: rel,
        content: binary ? null : buf.toString('utf8'),
        binary,
        size: st.size,
        mtime_ms: st.mtimeMs,
      });
    })

    .put('/:sid/file', async (c) => {
      // The file PUT accepts the browse override (10.4): an `external` tab is
      // a full editor, so its save must route to the same absolute file its
      // GET read. The fs mutation routes take it too, since 12.3.
      const root = browseRoot(c, resolveWorktree(deps, c).root);
      const rel = c.req.query('path') ?? '';
      const target = containedWritePath(root, rel);
      const body = await parseBody(c, putFileRequestSchema);

      const parent = dirname(target);
      if (!existsSync(parent) || !statSync(parent).isDirectory()) {
        throw ApiError.badRequest('not_a_directory', `parent directory of ${rel} does not exist`);
      }
      if (body.expected_mtime_ms === -1) {
        const content = newFileContent(target, body.content);
        try {
          writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          deps.compilation?.fileConflicted(target);
          throw ApiError.conflict('stale_file', `${rel} already exists`);
        }
        const st = statSync(target);
        deps.compilation?.fileChanged(target);
        return c.json<PutFileResponse>({
          path: await savedPath(root, target, rel),
          mtime_ms: st.mtimeMs,
          size: st.size,
        });
      }
      if (body.expected_mtime_ms !== undefined) {
        if (!existsSync(target)) {
          deps.compilation?.fileConflicted(target);
          throw ApiError.conflict('stale_file', `${rel} no longer exists`);
        }
        const current = statSync(target).mtimeMs;
        if (current !== body.expected_mtime_ms) {
          deps.compilation?.fileConflicted(target);
          throw ApiError.conflict(
            'stale_file',
            `${rel} changed on disk since it was loaded (current mtime_ms ${current})`,
          );
        }
      }
      const existing = existsSync(target) ? statSync(target) : null;
      const content = existing ? body.content : newFileContent(target, body.content);
      // A no-op save acknowledges this checked disk version without touching
      // mtime or emitting an OS write event which would rebuild eager sources.
      if (
        existing?.isFile() &&
        existing.size === Buffer.byteLength(content) &&
        readFileSync(target).equals(Buffer.from(content))
      ) {
        deps.compilation?.fileResolved(target);
        return c.json<PutFileResponse>({
          path: await savedPath(root, target, rel),
          mtime_ms: existing.mtimeMs,
          size: existing.size,
        });
      }
      // Single daemon process for v1: the stat-then-write above is not atomic
      // with this write, so a write landing in that gap is accepted as a rare
      // race rather than engineered around with file locks.
      writeFileSync(target, content, 'utf8');
      const st = statSync(target);
      deps.compilation?.fileChanged(target);
      return c.json<PutFileResponse>({
        path: await savedPath(root, target, rel),
        mtime_ms: st.mtimeMs,
        size: st.size,
      });
    })

    .post('/:sid/upload', async (c) => {
      const destinations = c.req.queries('destination');
      if (destinations !== undefined) {
        // fork 62: attachments, flat into the session's own uploads/ (chat mode C26).
        if (destinations.length !== 1 || destinations[0] !== UPLOADS_DIR)
          throw ApiError.badRequest('invalid_destination', `'destination' must be 'uploads'`);
        const target = attachmentRoot(deps, c);
        const exclusion = uploadsExclusion(deps, target);
        const result = await uploadAttachments(c.req.raw, target.root, {
          prepare: exclusion.prepare,
        });
        const tracked = exclusion.tracked();
        return c.json<UploadResponse>(
          { ...result, ...(tracked !== undefined ? { uploads_tracked: tracked } : {}) },
          201,
        );
      }
      const contentLength = Number(c.req.header('content-length') ?? '0');
      if (contentLength > MAX_UPLOAD_BYTES) throw uploadTooLarge();
      // `?root=` (12.3): a drop into the browse tree lands under that root, not
      // the worktree — the browse tree is the worktree tree, moved elsewhere.
      const root = browseRoot(c, resolveWorktree(deps, c).root);
      const rel = c.req.query('dir') ?? '';
      const dir = containedPath(root, rel);
      if (!(await stat(dir).catch(() => null))?.isDirectory()) {
        throw ApiError.badRequest('not_a_directory', `${rel || '.'} is not a directory`);
      }
      return c.json<UploadResponse>(await uploadFiles(c.req.raw, root, rel), 201);
    })

    .get('/:sid/media', async (c) => {
      // Serve a file's raw bytes for INLINE rendering (image/video/audio/pdf) —
      // the real content-type + `inline` disposition, unlike `/download`'s
      // always-`attachment` octet-stream. The web viewer fetches this through
      // the authed API and hands the element an object URL (SPEC §8).
      const root = browseRoot(c, resolveWorktree(deps, c).root);
      const rel = c.req.query('path') ?? '';
      const target = containedPath(root, rel);
      if (!existsSync(target)) throw ApiError.notFound('path', rel);
      const st = statSync(target, { bigint: true });
      if (!st.isFile()) throw ApiError.badRequest('not_a_file', `${rel} is not a file`);
      const name = basename(target);
      const size = Number(st.size);
      const tag = `"${st.dev}-${st.ino}-${st.size}-${st.mtimeNs}-${st.ctimeNs}"`;
      const match = c.req.header('if-match');
      if (match && match !== '*' && match !== tag) return new Response(null, { status: 412 });
      const mime = mediaMime(name);
      const preview = canPreview(mime, size);
      if (c.req.query('thumbnail') === '1') {
        const bytes =
          preview && match === tag ? await thumbnail(target, mime!, c.req.raw.signal) : null;
        if (!bytes) return new Response(null, { status: 204 });
        return new Response(bytes, {
          headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' },
        });
      }
      // SSH previews yield between bounded ranges. Ignore unsupported multi-range
      // requests and retain the ordinary complete response for older clients.
      const range = /^bytes=(\d+)-(\d+)$/.exec(c.req.header('range') ?? '');
      const start = range ? Number(range[1]) : 0;
      const end = range ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (size && range && (start > end || start >= size))
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
      const partial = !!range && size > 0;
      const stream = webFileStream(createReadStream(target, partial ? { start, end } : {}));
      return new Response(stream, {
        status: partial ? 206 : 200,
        headers: {
          'content-type': mediaMime(name) ?? 'application/octet-stream',
          'content-length': String(end - start + 1),
          'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
          'accept-ranges': 'bytes',
          ...(partial && !start && preview ? { 'x-puddle-thumbnail': 'jpeg' } : {}),
          'cache-control': 'private, no-store',
          etag: tag,
          ...(partial ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
        },
      });
    })

    .get('/:sid/download', async (c) => {
      const root = browseRoot(c, resolveWorktree(deps, c).root);
      const rel = c.req.query('path') ?? '';
      const target = containedPath(root, rel);
      const st = await stat(target).catch(() => null);
      if (!st) throw ApiError.notFound('path', rel);
      const name = basename(target) || 'worktree';

      if (st.isFile()) {
        const stream = webFileStream(createReadStream(target));
        return new Response(stream, {
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(st.size),
            'content-disposition': contentDisposition(name),
          },
        });
      }

      // Directory: stream a zip built from every non-.git, non-symlink file.
      // Pure-JS (yazl) deliberately — no native deps in the prebuilt tarball.
      const stream = directoryZip(target, c.req.raw.signal);
      return new Response(stream, {
        headers: {
          'content-type': 'application/zip',
          'content-disposition': contentDisposition(`${name}.zip`),
        },
      });
    });
}
