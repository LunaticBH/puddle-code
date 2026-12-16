/**
 * The export upload (memory and history M5, roadmap D9): one multipart
 * request streamed with `busboy` straight into the import's staging folder,
 * never held in memory. The form is one `account_id` field, then 1 to 8 file
 * parts.
 *
 * - The account is checked before the staging folder is made, so a refused
 *   account writes nothing.
 * - Each part is written as `part-<n>.zip`, mode 0600 and created
 *   exclusively. The browser's file name is never read.
 * - A ninth part, a part past the part cap and a body past the total cap are
 *   `history_import_too_large` as soon as the bytes pass it, and the rest of
 *   the body is not read.
 * - The first four bytes of each part must be a ZIP signature, checked as they
 *   arrive. The worker's own check stays the authority.
 * - Writes are serial and each input chunk waits for them, so at most a few
 *   64 KiB chunks are held at once whatever the part's size.
 * - Each input chunk is handed to `received` before it is parsed, which the
 *   caller uses to refresh the import's idle deadline and to count bytes for
 *   its storage check. A throw there ends the upload.
 * - No byte for `idleMs` ends the upload with `history_upload_idle`. One
 *   unref'd timer per upload, which reads the clock and arms itself again for
 *   what is left, cleared when the upload ends (X2). Only time spent waiting
 *   for the client counts: while the daemon works on a chunk (a probe, the
 *   parser, a staging write) the timer arms itself again (X2 review).
 * - Every failure leaves as a typed error with a fixed message: a form busboy
 *   cannot read is 400 `invalid_upload`, a file system error
 *   `history_import_failed` (or a storage stop), and any other error
 *   `history_import_failed`, logged by its kind alone. No path, browser file
 *   name or export text reaches an error or a log (X2).
 *
 * The caller owns the staging folder and removes it on every failure.
 */
import busboy from 'busboy';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError } from '../../http/errors.js';
import { isStorageFull } from '../../storage/errors.js';
import { HistoryError, isHistoryError } from '../errors.js';
import type { EventTimers } from './events.js';

export interface UploadLimits {
  parts: number;
  partBytes: number;
  totalBytes: number;
}

export interface ExportUploadOptions {
  limits: UploadLimits;
  /** Ends the upload at once: a host pause, a cancel or a profile deletion. */
  signal: AbortSignal;
  /** Checks the `account_id` field. Throws to refuse the upload. */
  account(raw: string): void;
  /** Makes the staging folder, once, when the first part starts. Resolves to its path. */
  staging(): Promise<string>;
  /** Each input chunk's size, before it is parsed. Throws to end the upload. */
  received?(bytes: number): void | Promise<void>;
  /** How long the upload may go without a byte. `UPLOAD_IDLE_MS` when absent. */
  idleMs?: number;
  timers?: EventTimers;
  clock?: () => number;
}

/** How long an upload may go without a byte before it is ended (X2). */
export const UPLOAD_IDLE_MS = 10 * 60 * 1000;

const realTimers: EventTimers = {
  set: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref?.();
    return timer;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ExportUpload {
  parts: string[];
  bytes: number;
}

const CHUNK_BYTES = 64 * 1024;
/** Local file header, end of central directory (an empty ZIP) and a spanned archive's marker. */
const ZIP_SIGNATURES = ['504b0304', '504b0506', '504b0708'];

const tooLarge = (limit: keyof UploadLimits) =>
  new HistoryError('history_import_too_large', { limit });

/** Passes bytes through once the first four are a ZIP signature. */
function zipSignature(): Transform {
  let head = Buffer.alloc(0);
  let checked = false;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      if (checked) return callback(null, chunk);
      head = Buffer.concat([head, chunk]);
      if (head.length < 4) return callback();
      checked = true;
      if (!ZIP_SIGNATURES.includes(head.subarray(0, 4).toString('hex'))) {
        return callback(new HistoryError('history_import_not_zip'));
      }
      const out = head;
      head = Buffer.alloc(0);
      callback(null, out);
    },
    flush(callback: TransformCallback) {
      callback(checked ? null : new HistoryError('history_import_not_zip'));
    },
  });
}

/** Settles with `work`, or rejects with the abort reason once `signal` aborts. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error as Error);
      },
    );
  });
}

export async function receiveExportUpload(
  request: Request,
  options: ExportUploadOptions,
): Promise<ExportUpload> {
  const { limits } = options;
  if (Number(request.headers.get('content-length')) > limits.totalBytes) {
    throw tooLarge('totalBytes');
  }
  const abort = new AbortController();
  const signal = AbortSignal.any([request.signal, options.signal, abort.signal]);
  const clock = options.clock ?? Date.now;
  const timers = options.timers ?? realTimers;
  const idleMs = options.idleMs ?? UPLOAD_IDLE_MS;
  let lastByte = clock();
  // True while the daemon works on a chunk (a free-space probe, the parser, a
  // staging write). The client's bytes wait in the socket meanwhile, so that
  // time is never counted as the client going quiet (X2 review).
  let working = false;
  let idle: unknown = null;
  const watch = (ms: number) => {
    idle = timers.set(() => {
      idle = null;
      if (working) return watch(idleMs);
      const quiet = clock() - lastByte;
      if (quiet >= idleMs) fail(new HistoryError('history_upload_idle'));
      else watch(idleMs - quiet);
    }, ms);
  };
  let parser: ReturnType<typeof busboy> | undefined;
  let input: Readable | undefined;
  let failure: unknown;
  // Errors busboy raised: only these mean the form could not be read.
  const formErrors = new WeakSet<object>();
  const formError = (error: unknown) => {
    if (typeof error === 'object' && error !== null) formErrors.add(error);
    fail(error);
  };
  const fail = (error: unknown) => {
    failure ??= error;
    // The parser is destroyed in `finally`, never here: `fail` can run inside
    // one of busboy's own events, part way through a write it is processing.
    abort.abort(error);
  };
  let writes = Promise.resolve();
  let priorWrites = writes;
  let accepted = false;
  let staging: Promise<string> | null = null;
  const parts: string[] = [];
  try {
    signal.throwIfAborted();
    if (!request.body) throw ApiError.badRequest('nothing_uploaded', 'No export was uploaded');
    watch(idleMs);
    try {
      parser = busboy({
        headers: { 'content-type': request.headers.get('content-type') ?? '' },
        highWaterMark: CHUNK_BYTES,
        fileHwm: CHUNK_BYTES,
        limits: {
          files: limits.parts,
          fields: 1,
          fieldSize: 64,
          fileSize: limits.partBytes,
          parts: limits.parts + 1,
        },
      });
    } catch {
      throw ApiError.badRequest('invalid_upload', 'Expected a multipart form with a boundary');
    }
    parser.on('error', formError);
    parser.on('filesLimit', () => fail(tooLarge('parts')));
    parser.on('partsLimit', () => fail(tooLarge('parts')));
    parser.on('fieldsLimit', () =>
      fail(ApiError.badRequest('invalid_upload', 'The form holds one account_id field')),
    );
    parser.on('field', (name, value, info) => {
      if (name !== 'account_id' || accepted || parts.length > 0 || info.valueTruncated) {
        fail(ApiError.badRequest('invalid_upload', 'The form starts with one account_id field'));
        return;
      }
      try {
        options.account(value);
        accepted = true;
      } catch (error) {
        fail(error);
      }
    });
    parser.on('file', (_field, file) => {
      file.on('error', formError);
      file.on('limit', () => fail(tooLarge('partBytes')));
      if (!accepted) {
        fail(ApiError.badRequest('account_required', 'Choose the account the export came from'));
        file.resume();
        return;
      }
      const index = parts.length + 1;
      parts.push('');
      priorWrites = writes;
      writes = writes.then(async () => {
        signal.throwIfAborted();
        staging ??= options.staging();
        const path = join(await staging, `part-${index}.zip`);
        parts[index - 1] = path;
        signal.throwIfAborted();
        await pipeline(
          file,
          zipSignature(),
          createWriteStream(path, { flags: 'wx', mode: 0o600, highWaterMark: CHUNK_BYTES }),
          { signal },
        );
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
      working = true;
      bytes += chunk.length;
      if (bytes > limits.totalBytes) throw tooLarge('totalBytes');
      await untilAborted(Promise.resolve(options.received?.(chunk.length)), signal);
      for (let start = 0; start < chunk.length; start += CHUNK_BYTES) {
        signal.throwIfAborted();
        // A part that failed leaves its write callback pending for ever, so
        // every wait here also ends at the abort.
        await untilAborted(
          new Promise<void>((resolve, reject) =>
            parser!.write(chunk.subarray(start, start + CHUNK_BYTES), (error) => {
              if (error) formErrors.add(error);
              return error ? reject(error) : resolve();
            }),
          ),
          signal,
        );
        await untilAborted(priorWrites, signal);
      }
      lastByte = clock();
      working = false;
    }
    // The whole body has arrived: what is left is the daemon's own work.
    working = true;
    await untilAborted(
      new Promise<void>((resolve, reject) => {
        parser!.once('error', reject);
        parser!.end((error?: Error | null) => {
          if (error) formErrors.add(error);
          return error ? reject(error) : resolve();
        });
      }),
      signal,
    );
    await untilAborted(writes, signal);
    if (failure) throw failure;
    if (!accepted) {
      throw ApiError.badRequest('account_required', 'Choose the account the export came from');
    }
    if (parts.length === 0) throw ApiError.badRequest('nothing_uploaded', 'No export was uploaded');
    return { parts, bytes };
  } catch (error) {
    fail(error);
    throw publicFailure(failure, formErrors);
  } finally {
    if (idle !== null) timers.clear(idle);
    input?.destroy();
    parser?.destroy();
    await writes.catch(() => undefined);
  }
}

/**
 * A failure as the owner may see it (X2). Typed errors pass. An error busboy
 * raised is a form it could not read, a full volume a storage stop, an aborted
 * request a cancel and any other file system error `history_import_failed`.
 * Anything else is a defect: `history_import_failed` too, logged by its kind
 * alone (X2 review). The original error, which can name a path, goes nowhere.
 */
function publicFailure(error: unknown, formErrors: WeakSet<object>): unknown {
  if (isHistoryError(error) || error instanceof ApiError) return error;
  if (typeof error === 'object' && error !== null && formErrors.has(error)) {
    return ApiError.badRequest('invalid_upload', 'The upload is not a multipart form this accepts');
  }
  if (isStorageFull(error)) return new HistoryError('history_import_storage_full');
  const fields = (error ?? {}) as { name?: unknown; code?: unknown; syscall?: unknown };
  if (fields.name === 'AbortError') return new HistoryError('history_import_cancelled');
  if (typeof fields.syscall !== 'string' && typeof fields.code !== 'string') {
    console.warn(`History upload failed unexpectedly: ${errorKind(error)}`);
  }
  return new HistoryError('history_import_failed');
}

/** An error's constructor name when it is a plain identifier, never its message. */
function errorKind(error: unknown): string {
  const name: unknown = (error as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) ? name : 'unknown';
}
