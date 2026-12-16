/**
 * How an export upload ends (X2: F1, F6, F21, F25, F3, F24 and F27), through
 * the import route and a real history worker built from source, with an
 * injected clock and timers so no test waits for real time. A slot's six-hour
 * bound is idle time from the last staged byte, a stalled upload ends at its
 * own idle bound, a request that ends before it is staged frees the profile at
 * once, an upload must declare its length, the free space is checked as the
 * bytes pass, and no failure carries a path, a browser file name or export
 * text. Every export here is synthetic.
 */
import {
  createWriteStream,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { historyImportSchema } from '@puddle/shared';
import type { EventTimers } from '../../src/history/import/events.js';
import { STAGED_IMPORT_MS } from '../../src/history/import/service.js';
import { receiveExportUpload, UPLOAD_IDLE_MS } from '../../src/history/import/upload.js';
import { ApiError } from '../../src/http/errors.js';
import { historyApiError } from '../../src/http/routes/history/errors.js';
import { historyPaths } from '../../src/history/paths.js';
import { chat } from '../helpers/history-archive.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';
import {
  BOUNDARY,
  fieldHead,
  fileHead,
  importWorld,
  multipart,
  P1,
  streamedBody,
  TAIL,
  type ImportWorld,
} from '../helpers/history-imports.js';

const harness = historyWorkerHarness();
const worlds: ImportWorld[] = [];
const scratch: string[] = [];
const cleanups: Array<() => void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const world of worlds.splice(0)) {
    await world.imports.close();
    world.dispose();
  }
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HOUR = 60 * 60 * 1000;
const MiB = 1024 * 1024;

/** A clock the test moves by hand. */
function manualTime(): { now: () => number; advance(ms: number): void } {
  let at = 1_800_000_000_000;
  return { now: () => at, advance: (ms) => (at += ms) };
}

/** Timers the test fires by hand, counting the ones armed and not yet cleared. */
function manualTimers(): EventTimers & {
  live(): number;
  fire(): void;
  delays: number[];
} {
  const armed = new Map<number, () => void>();
  const delays: number[] = [];
  let next = 0;
  return {
    delays,
    set: (callback, ms) => {
      next++;
      armed.set(next, callback);
      delays.push(ms);
      return next;
    },
    clear: (handle) => armed.delete(handle as number),
    live: () => armed.size,
    fire: () => {
      for (const [handle, callback] of [...armed]) {
        armed.delete(handle);
        callback();
      }
    },
  };
}

/** Timers that never fire, for tests that move only the clock. */
const silentTimers: EventTimers = { set: () => 0, clear: () => {} };

/** A synthetic export of `n` chats, with `padding` bytes of an extra member the reader never opens. */
async function exportOf(n: number, padding = 0): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-history-ends-'));
  scratch.push(dir);
  const path = join(dir, 'export.zip');
  const zip = new ZipFile();
  zip.addBuffer(
    Buffer.from(JSON.stringify(Array.from({ length: n }, (_, i) => chat(i + 1)))),
    'conversations.json',
  );
  if (padding > 0) zip.addBuffer(randomBytes(padding), 'notes/padding.bin', { compress: false });
  zip.end();
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(path);
    out.on('close', () => resolve());
    out.on('error', reject);
    zip.outputStream.on('error', reject).pipe(out);
  });
  return readFileSync(path);
}

/** `bytes` sent in `pieces` pulls, calling `onPull` with the pull's number before each. */
function sliced(
  bytes: Buffer,
  pieces: number,
  onPull: (n: number) => void,
): ReadableStream<Uint8Array> {
  const size = Math.ceil(bytes.length / pieces);
  let n = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (n * size >= bytes.length) {
        controller.close();
        return;
      }
      n++;
      onPull(n);
      controller.enqueue(bytes.subarray((n - 1) * size, n * size));
    },
  });
}

describe("a slot's bound is idle time from the last staged byte (F1, F6, F21)", () => {
  it('lets an upload that streams for longer than the bound run to the end, and a list during it removes nothing', async () => {
    const time = manualTime();
    const w = importWorld(harness.pool(), {
      product: true,
      coordinator: { clock: time.now, uploadTimers: silentTimers },
    });
    worlds.push(w);
    // Pieces of about 128 KiB, so the stream is read as it is pulled, not all at once.
    const body = multipart('3', [['a.zip', await exportOf(3, 1024 * 1024)]]);
    const sweeps: Array<Promise<unknown>> = [];
    const stagingSeen: number[] = [];
    // One hour between pulls, ten pulls: the upload takes longer than the six-hour bound.
    const stream = sliced(body, 10, (n) => {
      time.advance(HOUR);
      if (n === 9) {
        // A list in the ninth hour, more than six after the staging began: its stale sweep runs against the live upload.
        stagingSeen.push(w.staging().length);
        sweeps.push(w.imports.service.removeStale(P1));
      }
    });
    const reply = await w.post(stream, { length: body.length });
    expect(10 * HOUR).toBeGreaterThan(STAGED_IMPORT_MS);
    expect(reply.status).toBe(202);
    expect(await Promise.all(sweeps)).toEqual([{ removed: 0, failed: 0 }]);
    expect(stagingSeen).toEqual([1]);
    const final = await w.final(historyImportSchema.parse(await reply.json()).id);
    expect(final.import).toMatchObject({ state: 'completed', error: null });
    expect(w.staging()).toEqual([]);
  });

  it('expires a truly stopped upload and removes its staging', async () => {
    const time = manualTime();
    const w = importWorld(harness.pool(), {
      coordinator: { clock: time.now, uploadTimers: silentTimers },
    });
    worlds.push(w);
    const { body, length } = streamedBody(fieldHead('account_id', '3') + fileHead('a.zip'), MiB, {
      first: Buffer.from('PK\u0003\u0004'),
      stall: true,
    });
    const client = new AbortController();
    cleanups.push(() => client.abort());
    const pending = w.post(body, { signal: client.signal, length });
    await vi.waitFor(() => expect(w.staging()).toHaveLength(1));
    time.advance(STAGED_IMPORT_MS - 1);
    expect(await w.imports.service.removeStale(P1)).toEqual({ removed: 0, failed: 0 });
    expect(w.staging()).toHaveLength(1);
    time.advance(1);
    expect(await w.imports.service.removeStale(P1)).toEqual({ removed: 1, failed: 0 });
    expect(w.staging()).toEqual([]);
    expect(w.imports.service.status(P1).state).toBe('idle');
    client.abort();
    await pending.catch(() => undefined);
  });
});

describe('an upload that stops sending (F25)', () => {
  it(`ends with history_upload_idle after ${UPLOAD_IDLE_MS / 60_000} minutes without a byte, staging gone, one timer cleared at the end`, async () => {
    const time = manualTime();
    const timers = manualTimers();
    const w = importWorld(harness.pool(), {
      coordinator: { clock: time.now, uploadTimers: timers },
    });
    worlds.push(w);
    const { body, length } = streamedBody(fieldHead('account_id', '3') + fileHead('a.zip'), MiB, {
      first: Buffer.from('PK\u0003\u0004'),
      stall: true,
    });
    const pending = w.post(body, { length });
    await vi.waitFor(() => expect(w.staging()).toHaveLength(1));
    expect(timers.live()).toBe(1);
    expect(timers.delays).toEqual([UPLOAD_IDLE_MS]);
    // Fired early (a byte came a minute in): it arms itself again for what is left.
    time.advance(UPLOAD_IDLE_MS - 60_000);
    timers.fire();
    expect(timers.live()).toBe(1);
    expect(timers.delays.at(-1)).toBe(60_000);
    time.advance(60_000);
    timers.fire();
    const reply = await pending;
    expect(reply.status).toBe(408);
    expect(await reply.json()).toMatchObject({ error: { code: 'history_upload_idle' } });
    expect(w.staging()).toEqual([]);
    expect(w.imports.busy(P1)).toBe(false);
    expect(timers.live()).toBe(0);
    // The profile takes a new upload at once.
    const next = await w.post(multipart('3', [['a.zip', await exportOf(1)]]));
    expect(next.status).toBe(202);
    await w.final(historyImportSchema.parse(await next.json()).id);
    expect(timers.live()).toBe(0);
  });

  it("never counts the daemon's own work as the client going quiet (X2 review)", async () => {
    const time = manualTime();
    const timers = manualTimers();
    let probes = 0;
    let answer!: (free: number | null) => void;
    const w = importWorld(harness.pool(), {
      // Admission answers at once, the next probe stalls until the test answers it.
      freeBytes: () => {
        probes++;
        return probes === 2
          ? new Promise<number | null>((resolve) => (answer = resolve))
          : Promise.resolve(64 * 1024 * MiB);
      },
      coordinator: {
        clock: time.now,
        uploadTimers: timers,
        uploadCheckBytes: MiB,
      },
    });
    worlds.push(w);
    const body = multipart('3', [['a.zip', await exportOf(2, 3 * MiB)]]);
    const pending = w.post(
      sliced(body, 16, () => {}),
      { length: body.length },
    );
    await vi.waitFor(() => expect(probes).toBe(2));
    // The free-space probe hangs past the idle bound while the client has bytes waiting.
    time.advance(UPLOAD_IDLE_MS + 60_000);
    timers.fire();
    expect(timers.live()).toBe(1);
    answer(64 * 1024 * MiB);
    const reply = await pending;
    expect(reply.status).toBe(202);
    await w.final(historyImportSchema.parse(await reply.json()).id);
    expect(timers.live()).toBe(0);
  });

  it('frees the profile at once when the request ends before it is staged', async () => {
    let answer!: (free: number | null) => void;
    let asked = 0;
    const w = importWorld(harness.pool(), {
      freeBytes: () => {
        asked++;
        return asked === 1
          ? new Promise<number | null>((resolve) => (answer = resolve))
          : Promise.resolve(null);
      },
    });
    worlds.push(w);
    const { body, length } = streamedBody(fieldHead('account_id', '3') + fileHead('a.zip'), MiB, {
      first: Buffer.from('PK\u0003\u0004'),
    });
    const client = new AbortController();
    const pending = w.post(body, { signal: client.signal, length });
    await vi.waitFor(() => expect(asked).toBe(1));
    expect(w.imports.busy(P1)).toBe(true);
    client.abort();
    await pending.catch(() => undefined);
    // Freed before the free-space answer came back.
    expect(w.imports.busy(P1)).toBe(false);
    expect(w.staging()).toEqual([]);
    answer(64 * 1024 * MiB);
    const next = await w.post(multipart('3', [['a.zip', await exportOf(1)]]));
    expect(next.status).toBe(202);
    await w.final(historyImportSchema.parse(await next.json()).id);
  });
});

describe('the declared length and the free space (F24)', () => {
  it('refuses an upload without Content-Length with 411 before anything is staged or read', async () => {
    const w = importWorld(harness.pool());
    worlds.push(w);
    const head = fieldHead('account_id', '3') + fileHead('a.zip');
    const { body, pulled } = streamedBody(head, MiB, { first: Buffer.from('PK\u0003\u0004') });
    const reply = await w.post(body);
    expect(reply.status).toBe(411);
    expect(await reply.json()).toMatchObject({ error: { code: 'length_required' } });
    // Only what the stream queued on its own when it was made, never a read by the route.
    expect(pulled.bytes).toBeLessThanOrEqual(Buffer.byteLength(head) + 4);
    expect(w.staging()).toEqual([]);
    expect(readdirSync(join(w.profilesDir, P1))).toEqual([]);
    expect(w.imports.busy(P1)).toBe(false);
  });

  it('stops before the floor with history_import_storage_full as the bytes pass, staging removed', async () => {
    const floor = 256 * MiB;
    const probes: number[] = [];
    let sent = { bytes: 0 };
    // Room for the whole body at admission. Then another writer takes all but 4 MiB above the
    // floor, and the volume loses what the upload sends.
    const w = importWorld(harness.pool(), {
      freeBytes: async () => {
        probes.push(probes.length);
        return probes.length === 1 ? 8 * 1024 * MiB : floor + 4 * MiB - sent.bytes;
      },
      coordinator: { floorBytes: floor, uploadCheckBytes: MiB },
    });
    worlds.push(w);
    const { body, pulled, length } = streamedBody(
      fieldHead('account_id', '3') + fileHead('a.zip'),
      64 * MiB,
      { first: Buffer.from('PK\u0003\u0004') },
    );
    sent = pulled;
    const reply = await w.post(body, { length });
    expect(reply.status).toBe(507);
    expect(await reply.json()).toMatchObject({ error: { code: 'storage_full' } });
    expect(probes.length).toBeGreaterThan(1);
    // Stopped within the 4 MiB of room, plus what was in flight: never near the 64 MiB.
    expect(pulled.bytes).toBeLessThan(8 * MiB);
    expect(w.staging()).toEqual([]);
    expect(w.imports.busy(P1)).toBe(false);
  });
});

describe('failures carry no path, file name or export text (F27)', () => {
  it('answers a staging file error with history_import_failed and logs nothing of it', async () => {
    const w = importWorld(harness.pool());
    worlds.push(w);
    const logs = (['error', 'warn', 'log', 'info'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    cleanups.push(() => logs.forEach((spy) => spy.mockRestore()));
    const part = await exportOf(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const head = Buffer.from(fieldHead('account_id', '3') + fileHead('NAME-MARKER.zip', 1));
    const rest = Buffer.concat([
      Buffer.from(`\r\n--${BOUNDARY}\r\n`),
      Buffer.from(
        'Content-Disposition: form-data; name="f2"; filename="NAME-MARKER-2.zip"\r\n' +
          'Content-Type: application/zip\r\n\r\n',
      ),
      Buffer.from('PK\u0003\u0004TEXT-MARKER'),
      Buffer.from(TAIL),
    ]);
    let step = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        step++;
        if (step === 1) controller.enqueue(Buffer.concat([head, part]));
        else if (step === 2) {
          await gate;
          controller.enqueue(rest);
        } else controller.close();
      },
    });
    const pending = w.post(stream, { length: head.length + part.length + rest.length });
    await vi.waitFor(() => expect(w.staging()).toHaveLength(1));
    const dir = join(historyPaths(w.profilesDir, P1).imports, w.staging()[0]!);
    await vi.waitFor(() => expect(readdirSync(dir)).toContain('part-1.zip'));
    // Something already stands where the second part goes: its exclusive create fails.
    writeFileSync(join(dir, 'part-2.zip'), 'x');
    release();
    const reply = await pending;
    const text = await reply.text();
    expect(reply.status).toBe(500);
    expect(JSON.parse(text)).toMatchObject({ error: { code: 'history_import_failed' } });
    expect(w.staging()).toEqual([]);
    const seen = JSON.stringify([text, w.events, ...logs.map((spy) => spy.mock.calls)]);
    for (const marker of ['NAME-MARKER', 'TEXT-MARKER', w.profilesDir, dir, 'part-2']) {
      expect(seen).not.toContain(marker);
    }
  });

  it('answers an error the parser did not raise with 500 history_import_failed, logging only its kind (X2 review)', async () => {
    const logs = (['error', 'warn', 'log', 'info'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    cleanups.push(() => logs.forEach((spy) => spy.mockRestore()));
    const dir = mkdtempSync(join(tmpdir(), 'puddle-history-ends-'));
    scratch.push(dir);
    const body = multipart('3', [['NAME-MARKER.zip', await exportOf(1)]]);
    const request = new Request('http://127.0.0.1/upload', {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
        'content-length': String(body.length),
      },
      body,
    });
    let error: unknown;
    try {
      await receiveExportUpload(request, {
        limits: { parts: 8, partBytes: 64 * MiB, totalBytes: 64 * MiB },
        signal: new AbortController().signal,
        account: () => {},
        staging: async () => dir,
        timers: silentTimers,
        // A defect in a caller's callback, carrying text that must go nowhere.
        received: () => {
          throw new TypeError(`TEXT-MARKER ${dir}`);
        },
      });
    } catch (caught) {
      error = caught;
    }
    const answer = historyApiError(error) as ApiError;
    expect(answer).toBeInstanceOf(ApiError);
    expect([answer.status, answer.code]).toEqual([500, 'history_import_failed']);
    const logged = logs.flatMap((spy) => spy.mock.calls);
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).toContain('TypeError');
    for (const marker of ['NAME-MARKER', 'TEXT-MARKER', dir]) {
      expect(JSON.stringify([answer.message, logged])).not.toContain(marker);
    }
  });

  it('answers a form the parser cannot read with 400 invalid_upload, staging gone', async () => {
    const w = importWorld(harness.pool());
    worlds.push(w);
    // The form ends inside a part, with no closing boundary.
    const body = Buffer.concat([
      Buffer.from(fieldHead('account_id', '3') + fileHead('NAME-MARKER.zip')),
      Buffer.from('PK\u0003\u0004TEXT-MARKER'),
    ]);
    const reply = await w.post(body);
    const text = await reply.text();
    expect(reply.status).toBe(400);
    expect(JSON.parse(text)).toMatchObject({ error: { code: 'invalid_upload' } });
    for (const marker of ['NAME-MARKER', 'TEXT-MARKER', w.profilesDir]) {
      expect(text).not.toContain(marker);
    }
    expect(w.staging()).toEqual([]);
    expect(w.imports.busy(P1)).toBe(false);
  });
});
