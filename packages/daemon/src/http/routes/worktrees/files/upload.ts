import busboy from 'busboy';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ATTACHMENT_LIMITS, UPLOADS_DIR, type UploadResponse } from '@puddle/shared';
import { ApiError } from '../../../errors.js';
import { wireRelative } from '../../../../host-path.js';
import { assertStorableName, containedPath } from '../worktree-shared.js';
import { admitFileTransfer } from './admission.js';
import { attachmentName, numberedName } from '../../../../worktrees/attachment-names.js';
import { checkUploadsDir, ensureUploadsDir, type UploadsDir } from './uploads-dir.js';

export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_FILES = 10_000;
const MAX_PATH_BYTES = 8 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;
/** A name with this many taken numbered siblings is refused rather than searched further. */
const MAX_NAME_ATTEMPTS = 1000;
export function uploadTooLarge(maxBytes = MAX_UPLOAD_BYTES): ApiError {
  return new ApiError(
    413,
    'upload_too_large',
    `The upload exceeds the ${maxBytes / (1024 * 1024)} MB per-request cap`,
  );
}

interface Staged {
  /** The name the browser sent, already reduced to a safe relative path or file name. */
  name: string;
  staged: string;
  size: number;
}

interface UploadPlan {
  maxBytes: number;
  maxFiles: number;
  maxFileBytes?: number;
  /**
   * A safe name for the browser's file name, or null to skip that part. A
   * thrown error refuses the whole request before any destination is written.
   */
  name(raw: string): string | null;
  /** Write every staged file to its destination; runs only after the whole body staged. */
  commit(files: Staged[], signal: AbortSignal): Promise<UploadResponse['files']>;
}

/** Stage bounded streams privately; malformed/cancelled bodies never touch destinations. */
async function receiveUpload(request: Request, plan: UploadPlan): Promise<UploadResponse['files']> {
  const { maxBytes, maxFiles } = plan;
  if (Number(request.headers.get('content-length')) > maxBytes) throw uploadTooLarge(maxBytes);
  const release = admitFileTransfer();
  let scratch: string | undefined;
  const abort = new AbortController();
  const signal = AbortSignal.any([request.signal, abort.signal]);
  let input: Readable | undefined;
  let parser: ReturnType<typeof busboy> | undefined;
  // Serial writes bound open descriptors. Each input chunk waits for all parts
  // except the last (which may need another chunk to finish).
  let writes = Promise.resolve();
  let priorWrites = writes;
  let failure: unknown;
  const fail = (error: unknown) => {
    failure ??= error;
    abort.abort(error);
    parser?.destroy(error instanceof Error ? error : new Error(String(error)));
  };
  try {
    signal.throwIfAborted();
    if (!request.body)
      throw ApiError.badRequest('nothing_uploaded', 'no files were present in the upload');
    try {
      parser = busboy({
        headers: { 'content-type': request.headers.get('content-type') ?? '' },
        preservePath: true,
        defParamCharset: 'utf8',
        highWaterMark: CHUNK_BYTES,
        fileHwm: CHUNK_BYTES,
        limits: {
          files: maxFiles,
          fields: 0,
          ...(plan.maxFileBytes !== undefined ? { fileSize: plan.maxFileBytes } : {}),
        },
      });
    } catch {
      throw ApiError.badRequest('invalid_upload', 'Expected a multipart form with a boundary');
    }
    parser.on('error', fail);
    parser.on('filesLimit', () =>
      fail(
        new ApiError(
          413,
          'upload_too_many_files',
          `An upload may contain at most ${maxFiles} files`,
        ),
      ),
    );
    scratch = await mkdtemp(join(tmpdir(), 'puddle-upload-'));
    const files: Staged[] = [];
    let pathBytes = 0;
    parser.on('file', (_field, file, info) => {
      file.on('error', fail);
      file.on('limit', () =>
        fail(
          new ApiError(
            413,
            'upload_too_large',
            `A file exceeds the ${(plan.maxFileBytes ?? 0) / (1024 * 1024)} MB per-file cap`,
          ),
        ),
      );
      let name: string | null;
      try {
        name = plan.name(info.filename);
      } catch (error) {
        fail(error);
        file.resume();
        return;
      }
      if (!name) {
        file.resume();
        return;
      }
      pathBytes += Buffer.byteLength(name);
      if (pathBytes > MAX_PATH_BYTES) {
        fail(
          new ApiError(
            413,
            'upload_too_many_files',
            'Upload paths exceed the metadata budget; use smaller batches',
          ),
        );
        file.resume();
        return;
      }
      const entry: Staged = { name, staged: join(scratch!, String(files.length)), size: 0 };
      files.push(entry);
      priorWrites = writes;
      writes = writes.then(async () => {
        signal.throwIfAborted();
        await pipeline(
          file,
          createWriteStream(entry.staged, { flags: 'wx', mode: 0o600, highWaterMark: CHUNK_BYTES }),
          { signal },
        );
        entry.size = (await stat(entry.staged)).size;
      });
      void writes.catch(fail);
    });
    input = Readable.fromWeb(request.body as import('node:stream/web').ReadableStream, {
      signal,
      highWaterMark: CHUNK_BYTES,
    });
    let bytes = 0;
    for await (const value of input) {
      const chunk = value as Buffer;
      bytes += chunk.length;
      if (bytes > maxBytes) throw uploadTooLarge(maxBytes);
      for (let start = 0; start < chunk.length; start += CHUNK_BYTES) {
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) =>
          parser!.write(chunk.subarray(start, start + CHUNK_BYTES), (error) =>
            error ? reject(error) : resolve(),
          ),
        );
        await priorWrites;
      }
    }
    await new Promise<void>((resolve, reject) => {
      parser!.once('error', reject);
      parser!.end((error?: Error | null) => (error ? reject(error) : resolve()));
    });
    await writes;
    if (failure) throw failure;
    if (!files.length)
      throw ApiError.badRequest('nothing_uploaded', 'no files were present in the upload');
    return await plan.commit(files, signal);
  } catch (error) {
    fail(error);
    throw failure;
  } finally {
    input?.destroy();
    parser?.destroy();
    await writes.catch(() => undefined);
    try {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    } finally {
      release();
    }
  }
}

/**
 * Upload into `rel` under `root`, keeping the browser's relative paths and overwriting.
 *
 * Windows also splits a multipart filename on `\` (legal inside a POSIX name,
 * so it would otherwise smuggle `..` past the segment filter) and refuses the
 * whole batch with 400 `invalid_name` before any destination is written when a
 * name cannot be stored there (application 28.60).
 */
export async function uploadFiles(
  request: Request,
  root: string,
  rel: string,
  maxBytes = MAX_UPLOAD_BYTES,
  platform: NodeJS.Platform = process.platform,
): Promise<UploadResponse> {
  const files = await receiveUpload(request, {
    maxBytes,
    maxFiles: MAX_FILES,
    name: (raw) => {
      const name = raw
        .split(platform === 'win32' ? /[\\/]/ : '/')
        .filter((part) => part !== '' && part !== '.' && part !== '..')
        .join('/');
      if (!name) return null;
      if (platform === 'win32') assertStorableName(name);
      return name;
    },
    commit: async (staged, signal) => {
      // Resolve every destination before the first write: a part that escapes
      // the root (a `..` in `rel` can make a later part do so) must refuse the
      // whole request, not land after earlier parts have overwritten files.
      const targets = staged.map((entry) => {
        const path = wireRelative(rel ? `${rel}/${entry.name}` : entry.name, platform);
        return { entry, path, dest: containedPath(root, path, platform) };
      });
      const written: UploadResponse['files'] = [];
      for (const { entry, path, dest } of targets) {
        signal.throwIfAborted();
        await mkdir(dirname(dest), { recursive: true });
        signal.throwIfAborted();
        // Finish each accepted file before observing cancellation between files.
        // Opening with w preserves existing symlinks, hard links and file mode;
        // a rename or copyFile would change those overwrite semantics.
        await pipeline(createReadStream(entry.staged), createWriteStream(dest));
        written.push({ path, size: entry.size });
      }
      return written;
    },
  });
  return { files };
}

/** Copy a staged file to the first free numbered name in `dir`, created exclusively. */
async function createUnique(dir: UploadsDir, name: string, staged: string): Promise<string> {
  for (let n = 1; n <= MAX_NAME_ATTEMPTS; n++) {
    const candidate = numberedName(name, n);
    let handle;
    try {
      handle = await dir.create(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    try {
      await pipeline(createReadStream(staged), handle.createWriteStream());
    } catch (error) {
      await dir.remove(candidate);
      throw error;
    }
    return candidate;
  }
  throw ApiError.conflict('upload_name_taken', 'Every numbered name for this attachment is taken');
}

export interface AttachmentLimits {
  fileBytes: number;
  requestBytes: number;
  files: number;
}

/**
 * Attachments (protocol 28.52, chat mode C26): files land flat in the
 * worktree's own `uploads/` under sanitised names and never overwrite
 * anything. `uploads` is checked before the body is read. `prepare` (the git
 * exclusion, which may wait for the Git lock) runs only once the whole request
 * staged, and `uploads` is created and checked again after it, then around
 * every exclusive create. A request that fails partway removes the files it
 * already wrote, so the reply never hides a written file.
 */
export async function uploadAttachments(
  request: Request,
  root: string,
  options: { prepare(): Promise<void>; limits?: Partial<AttachmentLimits> },
): Promise<UploadResponse> {
  const limits = {
    fileBytes: ATTACHMENT_LIMITS.fileBytes,
    requestBytes: ATTACHMENT_LIMITS.requestBytes,
    files: ATTACHMENT_LIMITS.files,
    ...options.limits,
  };
  if (Number(request.headers.get('content-length')) > limits.requestBytes)
    throw uploadTooLarge(limits.requestBytes);
  await checkUploadsDir(root);
  const files = await receiveUpload(request, {
    maxBytes: limits.requestBytes,
    maxFiles: limits.files,
    maxFileBytes: limits.fileBytes,
    // A part with no file name (an empty file input) carries nothing to attach.
    name: (raw) => (raw === '' ? null : attachmentName(raw)),
    commit: async (staged, signal) => {
      signal.throwIfAborted();
      await checkUploadsDir(root);
      await options.prepare();
      signal.throwIfAborted();
      const dir = await ensureUploadsDir(root);
      const names: string[] = [];
      try {
        for (const entry of staged) {
          signal.throwIfAborted();
          names.push(await createUnique(dir, entry.name, entry.staged));
        }
      } catch (error) {
        // Every name here was created exclusively by this request.
        for (const name of names) await dir.remove(name);
        throw error;
      }
      return staged.map((entry, index) => ({
        path: `${UPLOADS_DIR}/${names[index]}`,
        size: entry.size,
      }));
    },
  });
  return { files };
}
