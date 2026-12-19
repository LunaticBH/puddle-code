/**
 * An import route world for the memory and history M5 tests: a narrow Hono app
 * with the daemon's error envelope, host admission around `/api`, the import
 * routes over a temporary profiles folder, and a real history worker built
 * from source. Multipart bodies are built by hand so a test can stream, stall
 * or count what the route read. Nothing touches the real home.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import type { Account } from '@puddle/shared';
import { ApiError } from '../../src/http/errors.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import { historyImportRoutes } from '../../src/http/routes/history/imports.js';
import {
  HistoryImports,
  type HistoryEvent,
  type HistoryImportsOptions,
} from '../../src/history/import/coordinator.js';
import { historyPaths } from '../../src/history/paths.js';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import type { ImportInput } from '../../src/history/import/run.js';
import { testImportContract } from './history-worker-tasks.js';

export const P1 = 'a1b2c3d4e5';
export const P2 = 'f6a7b8c9d0';
/** Account 3 belongs to P1, account 4 to P2. */
export const ACCOUNTS: Record<number, Pick<Account, 'id' | 'profile_id' | 'label'>> = {
  3: { id: 3, profile_id: P1, label: 'Account three' },
  4: { id: 4, profile_id: P2, label: 'Account four' },
};

export const BOUNDARY = 'puddle-test-boundary';

export function fieldHead(name: string, value: string): string {
  return `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
}

export function fileHead(filename: string, index = 1): string {
  return (
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="f${index}"; ` +
    `filename="${filename}"\r\nContent-Type: application/zip\r\n\r\n`
  );
}

export const TAIL = `\r\n--${BOUNDARY}--\r\n`;

/** A whole multipart body: the account field, then each part. */
export function multipart(account: string | null, parts: Array<[string, Uint8Array]>): Buffer {
  const chunks: Buffer[] = [];
  if (account !== null) chunks.push(Buffer.from(fieldHead('account_id', account)));
  parts.forEach(([name, bytes], index) => {
    if (index > 0) chunks.push(Buffer.from('\r\n'));
    chunks.push(Buffer.from(fileHead(name, index + 1)), Buffer.from(bytes));
  });
  chunks.push(Buffer.from(parts.length ? TAIL : `--${BOUNDARY}--\r\n`));
  return Buffer.concat(chunks);
}

export interface Pulled {
  bytes: number;
}

/**
 * A body that sends `head`, then `size` bytes of `fill` in 64 KiB chunks as the
 * reader pulls them, then `tail`. `pulled.bytes` counts what was handed over,
 * and `length` is the whole body's, for its Content-Length (X2).
 * With `stall`, it sends `head` and the first chunk and then waits for ever.
 */
export function streamedBody(
  head: string,
  size: number,
  options: { fill?: number; first?: Uint8Array; tail?: string; stall?: boolean } = {},
): { body: ReadableStream<Uint8Array>; pulled: Pulled; length: number } {
  const pulled: Pulled = { bytes: 0 };
  let sent = 0;
  let stage: 'head' | 'fill' | 'tail' | 'done' = 'head';
  const chunk = Buffer.alloc(64 * 1024, options.fill ?? 0x41);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (stage === 'head') {
        stage = 'fill';
        const first = Buffer.from(head);
        pulled.bytes += first.length;
        controller.enqueue(first);
        if (options.first) {
          pulled.bytes += options.first.length;
          sent += options.first.length;
          controller.enqueue(options.first);
        }
        return;
      }
      if (stage === 'fill') {
        if (options.stall && sent > 0) return new Promise<void>(() => {});
        const next = Math.min(chunk.length, size - sent);
        if (next > 0) {
          sent += next;
          pulled.bytes += next;
          controller.enqueue(chunk.subarray(0, next));
          return;
        }
        stage = 'tail';
      }
      if (stage === 'tail') {
        stage = 'done';
        controller.enqueue(Buffer.from(options.tail ?? TAIL));
        return;
      }
      controller.close();
    },
  });
  const length =
    Buffer.byteLength(head) +
    Math.max(size, options.first?.length ?? 0) +
    Buffer.byteLength(options.tail ?? TAIL);
  return { body, pulled, length };
}

export interface ImportWorld {
  app: Hono;
  imports: HistoryImports;
  admission: HostAdmission;
  events: HistoryEvent[];
  profilesDir: string;
  /** Entries under the profile's `imports/` folder. */
  staging(profile?: string): string[];
  /** Resolves with the final `history-import` event of `id`. */
  final(id: string): Promise<Extract<HistoryEvent, { t: 'history-import' }>>;
  post(
    body: BodyInit,
    options?: { profile?: string; signal?: AbortSignal; length?: number },
  ): Promise<Response>;
  dispose(): void;
}

export function importWorld(
  workers: HistoryWorkers,
  options: {
    faults?: Record<string, unknown>;
    product?: boolean;
    limits?: HistoryImportsOptions['limits'];
    freeBytes?: HistoryImportsOptions['freeBytes'];
    /** The clock, upload timers and storage check (X2), and a running continue (M16c). */
    coordinator?: Pick<
      HistoryImportsOptions,
      | 'clock'
      | 'uploadTimers'
      | 'uploadIdleMs'
      | 'floorBytes'
      | 'uploadCheckBytes'
      | 'continueRunning'
    >;
  } = {},
): ImportWorld {
  const profilesDir = mkdtempSync(join(tmpdir(), 'puddle-history-routes-'));
  for (const profile of [P1, P2]) mkdirSync(join(profilesDir, profile));
  const events: HistoryEvent[] = [];
  const waiters = new Map<
    string,
    (event: Extract<HistoryEvent, { t: 'history-import' }>) => void
  >();
  const finals = new Map<string, Extract<HistoryEvent, { t: 'history-import' }>>();
  const imports = new HistoryImports({
    profilesDir,
    workers,
    admission: async () => {},
    ...(options.freeBytes ? { freeBytes: options.freeBytes } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...options.coordinator,
    emit: (event) => {
      events.push(event);
      if (event.t !== 'history-import' || event.import.state === 'running') return;
      finals.set(event.import.id, event);
      waiters.get(event.import.id)?.(event);
    },
    ...(options.product
      ? {}
      : {
          service: {
            contract: testImportContract,
            taskInput: (input: ImportInput) =>
              ({ ...input, faults: options.faults ?? {} }) as ImportInput,
          },
        }),
  });
  const admission = new HostAdmission();
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json(
          {
            error: {
              code: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
          },
          err.status as 400,
        )
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  app.use('/api/*', (_c, next) => admission.run(next));
  app.route(
    '/api/profiles',
    historyImportRoutes({
      profiles: {
        get: (id: string) => {
          if (id !== P1 && id !== P2) throw ApiError.notFound('profile', id);
          return { id } as never;
        },
      },
      accounts: {
        get: (id: number) => {
          const account = ACCOUNTS[id];
          if (!account) throw ApiError.notFound('account', id);
          return account as Account;
        },
      },
      historyImports: imports,
    }),
  );
  return {
    app,
    imports,
    admission,
    events,
    profilesDir,
    staging(profile = P1) {
      try {
        return readdirSync(historyPaths(profilesDir, profile).imports);
      } catch {
        return [];
      }
    },
    final(id) {
      const seen = finals.get(id);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve) => waiters.set(id, resolve));
    },
    post(body, request = {}) {
      return app.request(
        new Request(`http://localhost/api/profiles/${request.profile ?? P1}/history/imports`, {
          method: 'POST',
          body,
          headers: {
            'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
            // A whole body declares its own length, as a browser's does (X2).
            ...(request.length !== undefined
              ? { 'content-length': String(request.length) }
              : body instanceof Uint8Array
                ? { 'content-length': String(body.length) }
                : {}),
          },
          ...(request.signal ? { signal: request.signal } : {}),
          ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
        } as RequestInit),
      );
    },
    dispose() {
      rmSync(profilesDir, { recursive: true, force: true });
    },
  };
}
