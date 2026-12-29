import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_ARCHIVE_LIMITS,
  historyArchiveListResponseSchema,
  historyArchivePageSchema,
  type HistoryArchiveListResponse,
} from '@puddle/shared';
import { ApiError } from '../../src/http/errors.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import { historyArchiveRoutes } from '../../src/http/routes/history/archive.js';
import { HistoryArchive, HISTORY_READ_WAIT_MS } from '../../src/history/archive/service.js';
import { HistoryError } from '../../src/history/errors.js';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import {
  antArtifactTag,
  assistant,
  conversation,
  human,
  textBlock,
  timeAt,
  toolResultBlock,
  uuidFor,
} from '../helpers/claude-export.js';
import { archiveWorld, chat, PROFILE, type ArchiveWorld } from '../helpers/history-archive.js';
import { historyWorkerHarness, manualClock } from '../helpers/history-worker.js';
import { startHistoryWorker } from '../helpers/history-worker-start.js';
import { untilCancelledContract } from '../helpers/history-worker-tasks.js';
import { expectLoopDelayGate, gateLoopDelay } from '../helpers/loop-delay.js';

/**
 * The archive read routes (application 28.78, memory and history M6) over an
 * archive M4's real import wrote, with the chat list and offsets rebuilds run
 * in a real history worker. No reply and no log line may carry a title, a
 * message's text or a host path: every chat here has marker words in both.
 */
const harness = historyWorkerHarness();

let world: ArchiveWorld | undefined;
const logged: string[] = [];
const replies: string[] = [];
beforeEach(() => {
  logged.length = 0;
  replies.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  // Nothing anywhere names a title, a message's text or a host path.
  const leaks = [...logged, ...replies].filter(
    (text) =>
      /TITLE-MARKER|TEXT-MARKER|SECRET-BODY/.test(text) ||
      (world !== undefined && text.includes(world.profilesDir)) ||
      text.includes(tmpdir()),
  );
  world?.dispose();
  world = undefined;
  expect(leaks).toEqual([]);
});

interface RouteWorld {
  w: ArchiveWorld;
  archive: HistoryArchive;
  clock: ReturnType<typeof manualClock>;
  stale: string[];
  get(path: string): Promise<Response>;
  json<T>(path: string): Promise<{ status: number; body: T }>;
}

function routes(w: ArchiveWorld, workers: HistoryWorkers): RouteWorld {
  const clock = manualClock();
  const stale: string[] = [];
  const archive = new HistoryArchive({
    profilesDir: w.profilesDir,
    workers,
    clock,
    removeStale: (profile) => {
      stale.push(profile);
      // Never settles: the list must not wait for it.
      return new Promise(() => {});
    },
  });
  const admission = new HostAdmission();
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  app.use('/api/*', (_c, next) => admission.run(next));
  app.route(
    '/api/profiles',
    historyArchiveRoutes({
      profiles: {
        get: (id: string) => {
          if (id !== PROFILE) throw ApiError.notFound('profile', id);
          return { id } as never;
        },
      },
      historyArchive: archive,
    }),
  );
  const get = async (path: string) => {
    const response = await app.request(`http://localhost/api/profiles/${PROFILE}/history${path}`);
    if (response.status >= 400) replies.push(await response.clone().text());
    return response;
  };
  return {
    w,
    archive,
    clock,
    stale,
    get,
    async json<T>(path: string) {
      const response = await get(path);
      return { status: response.status, body: (await response.json()) as T };
    },
  };
}

const code = async (response: Response) =>
  ((await response.clone().json()) as { error: { code: string } }).error.code;

const UUID = uuidFor(1);
const offsetsOf = (w: ArchiveWorld, uuid = UUID) => join(w.paths.conversations, `${uuid}.offsets`);

function link(target: string, path: string): void {
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
}

/** Lets queued promise work run, without any timer. */
async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('the chat list', () => {
  it('orders newest first, pages with a cursor and says the total', async () => {
    world = archiveWorld();
    const conversations = Array.from({ length: 12 }, (_, i) => chat(i + 1, { messages: 3 }));
    // Two chats tie on both dates: the uuid orders them.
    conversations[6] = chat(7, { extra: { created_at: timeAt(0), updated_at: timeAt(90) } });
    conversations[7] = chat(8, { extra: { created_at: timeAt(0), updated_at: timeAt(90) } });
    await world.importExport({ conversations });
    const r = routes(world, harness.pool());
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const { status, body } = await r.json<HistoryArchiveListResponse>(
        `/archive?limit=5${cursor ? `&cursor=${cursor}` : ''}`,
      );
      expect(status).toBe(200);
      const parsed = historyArchiveListResponseSchema.parse(body);
      expect(parsed).toMatchObject({ total: 12, matched: 12, rebuilt: null });
      expect(parsed.chats.length).toBeLessThanOrEqual(5);
      seen.push(...parsed.chats.map((c) => c.uuid));
      cursor = parsed.next;
      pages++;
    } while (cursor !== null);
    expect(pages).toBe(3);
    expect(seen).toEqual([7, 8, 12, 11, 10, 9, 6, 5, 4, 3, 2, 1].map((n) => uuidFor(n)));
    expect(r.stale).toEqual([PROFILE, PROFILE, PROFILE]);
    const first = (await r.json<HistoryArchiveListResponse>('/archive?limit=1')).body.chats[0]!;
    expect(first).toMatchObject({
      uuid: uuidFor(7),
      title: 'TITLE-MARKER 7',
      title_cut: false,
      messages: 2,
      artifacts: 0,
      account: { id: 3, label: 'Account three' },
      continued: [],
      superseded: 0,
    });
    // A cursor this archive never gave, and limits out of range.
    expect(await code(await r.get('/archive?cursor=bm90LWEtY3Vyc29y'))).toBe('invalid_range');
    expect((await r.get('/archive?limit=0')).status).toBe(400);
    expect((await r.get(`/archive?limit=${HISTORY_ARCHIVE_LIMITS.listChats + 1}`)).status).toBe(
      400,
    );
    expect((await r.get('/archive?other=1')).status).toBe(400);
  });

  it('matches q without case and as plain text, never as a pattern', async () => {
    world = archiveWorld();
    const titles = ['Plan A', 'PLAN b', 'plans.* here', 'a+b (c)', '100% sure', 'Other'];
    await world.importExport({
      conversations: titles.map((title, i) => chat(i + 1, { title })),
    });
    const r = routes(world, harness.pool());
    const match = async (q: string) => {
      const { status, body } = await r.json<HistoryArchiveListResponse>(
        `/archive?q=${encodeURIComponent(q)}`,
      );
      expect(status, q).toBe(200);
      expect(body.total).toBe(6);
      expect(body.matched).toBe(body.chats.length);
      return body.chats.map((c) => c.title).sort();
    };
    expect(await match('plan')).toEqual(['PLAN b', 'Plan A', 'plans.* here']);
    expect(await match('.*')).toEqual(['plans.* here']);
    expect(await match('(C)')).toEqual(['a+b (c)']);
    expect(await match('%')).toEqual(['100% sure']);
    expect(await match('nothing')).toEqual([]);
    expect((await r.get('/archive?q=')).status).toBe(400);
    expect(
      (await r.get(`/archive?q=${'x'.repeat(HISTORY_ARCHIVE_LIMITS.queryChars + 1)}`)).status,
    ).toBe(400);
  });

  it('rebuilds a missing manifest, keeps a corrupt one beside and refuses a newer one', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const r = routes(world, harness.pool());
    const manifest = join(world.paths.claudeApp, 'manifest.jsonl');
    rmSync(manifest);
    let reply = await r.json<HistoryArchiveListResponse>('/archive');
    expect(reply.status).toBe(200);
    expect(reply.body.rebuilt).toMatchObject({
      reason: 'missing',
      lost: ['account_ids', 'continued_projects'],
    });
    expect(reply.body.total).toBe(2);
    expect(existsSync(manifest)).toBe(true);
    expect((await r.json<HistoryArchiveListResponse>('/archive')).body.rebuilt).toBeNull();

    writeFileSync(manifest, 'not json at all\n');
    reply = await r.json<HistoryArchiveListResponse>('/archive');
    expect(reply.body.rebuilt).toMatchObject({ reason: 'corrupt' });
    expect(reply.body.total).toBe(2);
    const kept = readdirSync(world.paths.claudeApp).filter((n) =>
      n.startsWith('manifest.corrupt-'),
    );
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(world.paths.claudeApp, kept[0]!), 'utf8')).toBe('not json at all\n');

    const newer = `${JSON.stringify({ version: 2, chats: 0 })}\n`;
    writeFileSync(manifest, newer);
    const refused = await r.get('/archive');
    expect(refused.status).toBe(409);
    expect(await code(refused)).toBe('history_archive_newer');
    expect(readFileSync(manifest, 'utf8')).toBe(newer);
  });

  it('answers an empty list for a profile with no archive, creating nothing', async () => {
    world = archiveWorld();
    const r = routes(world, harness.pool());
    const before = world.tree();
    const { status, body } = await r.json<HistoryArchiveListResponse>('/archive');
    expect(status).toBe(200);
    expect(body).toEqual({ chats: [], total: 0, matched: 0, next: null, rebuilt: null });
    expect(world.tree()).toEqual(before);
  });
});

describe('a chat, its blocks and artifacts', () => {
  async function chatWorld() {
    world = archiveWorld();
    const big = 'SECRET-BODY '.repeat(30_000);
    await world.importExport({
      conversations: [
        conversation({
          uuid: UUID,
          name: 'TITLE-MARKER one',
          created_at: timeAt(0),
          updated_at: timeAt(1),
          chat_messages: [
            human(1, [textBlock('TEXT-MARKER question')]),
            assistant(2, [
              textBlock(
                antArtifactTag(
                  { identifier: 'page', title: 'Page', type: 'text/html' },
                  '<script>alert(1)</script><p>hello</p>',
                ),
              ),
              toolResultBlock(big, { name: 'shell' }),
            ]),
          ],
        }),
      ],
    });
    return { r: routes(world, harness.pool()), big };
  }

  it('serves a page, a cut block whole through ranges, and refuses ranges outside one part', async () => {
    const { r, big } = await chatWorld();
    const first = historyArchivePageSchema.parse(await (await r.get(`/archive/${UUID}`)).json());
    // Message 2's raw bytes pass the page cap, so it starts a page of its own.
    expect(first).toMatchObject({ total: 2, first: 1, last: 1 });
    const response = await r.get(`/archive/${UUID}?from=2`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const page = historyArchivePageSchema.parse(await response.json());
    expect(page).toMatchObject({ total: 2, first: 2, last: 2 });
    const result = page.messages[0]!.parts.find((p) => p.type === 'tool-result')!;
    expect(result.length).toBe(big.length);
    expect(result.shown).toBeLessThan(result.length);
    let rest = '';
    for (let at = result.offset + result.shown; at < result.offset + result.length;) {
      const length = Math.min(
        HISTORY_ARCHIVE_LIMITS.rangeBytes,
        result.offset + result.length - at,
      );
      const block = await r.get(`/archive/${UUID}/block?offset=${at}&length=${length}`);
      expect(block.status).toBe(200);
      expect(block.headers.get('content-type')).toBe('application/octet-stream');
      expect(block.headers.get('x-content-type-options')).toBe('nosniff');
      expect(block.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(block.headers.get('x-puddle-part')).toBe('tool-result');
      rest += Buffer.from(await block.arrayBuffer()).toString('utf8');
      at += length;
    }
    expect(result.text + rest).toBe(big);
    for (const [query, expected] of [
      [`offset=0&length=10`, 'invalid_range'],
      [`offset=${result.offset - 3}&length=10`, 'invalid_range'],
      [`offset=${result.offset + result.length - 2}&length=10`, 'invalid_range'],
      [`offset=${result.offset}&length=0`, 'invalid_query'],
      [`offset=${result.offset}&length=${HISTORY_ARCHIVE_LIMITS.rangeBytes + 1}`, 'invalid_query'],
      [`offset=-1&length=10`, 'invalid_query'],
      [`offset=x&length=10`, 'invalid_query'],
      [`length=10`, 'invalid_query'],
    ] as const) {
      const refused = await r.get(`/archive/${UUID}/block?${query}`);
      expect(refused.status, query).toBe(400);
      expect(await code(refused), query).toBe(expected);
    }
    // Paging queries out of range.
    expect((await r.get(`/archive/${UUID}?from=0`)).status).toBe(400);
    expect((await r.get(`/archive/${UUID}?limit=101`)).status).toBe(400);
    for (const bad of ['from=1&before=2', 'part=1', 'before=2&part=0', 'before=0'])
      expect((await r.get(`/archive/${UUID}?${bad}`)).status, bad).toBe(400);
    // Backward from the end, and one message's parts from an index.
    const back = historyArchivePageSchema.parse(
      await (await r.get(`/archive/${UUID}?before=3`)).json(),
    );
    expect(back).toMatchObject({ first: 1, last: 2 });
    const parts = historyArchivePageSchema.parse(
      await (await r.get(`/archive/${UUID}?from=2&part=1`)).json(),
    );
    expect(parts.messages[0]!.first_part).toBe(1);
  });

  it('serves a <script> artifact as a plain-text download a browser never runs', async () => {
    const { r } = await chatWorld();
    const response = await r.get(`/archive/${UUID}/artifacts/1`);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'attachment; filename="artifact-1.txt"',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    const body = await response.text();
    expect(body).toContain('<script>alert(1)</script>');
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(body)));
  });

  it('refuses an invalid uuid on every route, a chat not archived, and bad artifact numbers', async () => {
    const { r } = await chatWorld();
    for (const bad of [
      'not-a-uuid',
      UUID.toUpperCase().replace(/0/g, 'A'),
      `${UUID}x`,
      'zzzzzzzz-0000-4000-8000-000000000001',
      '..%5C..',
    ])
      for (const suffix of ['', '/block?offset=0&length=1', '/artifacts/1']) {
        const response = await r.get(`/archive/${bad}${suffix}`);
        expect(response.status, `${bad}${suffix}`).toBe(400);
        expect(await code(response)).toBe('invalid_chat');
      }
    const absent = uuidFor(99);
    for (const suffix of ['', '/block?offset=0&length=1', '/artifacts/1']) {
      const response = await r.get(`/archive/${absent}${suffix}`);
      expect(response.status, suffix).toBe(404);
      expect(await code(response)).toBe('not_found');
    }
    for (const n of ['0', '-1', 'abc', '1.5', '01', '1e3', ' 1']) {
      const response = await r.get(`/archive/${UUID}/artifacts/${encodeURIComponent(n)}`);
      expect(response.status, n).toBe(400);
      expect(await code(response)).toBe('invalid_artifact');
    }
    const none = await r.get(`/archive/${UUID}/artifacts/9`);
    expect(none.status).toBe(404);
  });

  it('refuses links at claude-app, the conversations folder and the artifact folder', async () => {
    const { r } = await chatWorld();
    const w = world!;
    const detour = (path: string) => {
      const real = `${path}-real`;
      cpSync(path, real, { recursive: true });
      rmSync(path, { recursive: true, force: true });
      link(real, path);
      return () => {
        rmSync(path, { recursive: true, force: true });
        renameSync(real, path);
      };
    };
    const refused = async (label: string, paths: string[]) => {
      for (const path of paths) {
        const response = await r.get(path);
        expect(response.status, `${label} ${path}`).toBeGreaterThanOrEqual(400);
        expect(response.status, `${label} ${path}`).not.toBe(500);
      }
    };
    let undo = detour(w.paths.claudeApp);
    await refused('claude-app', [`/archive/${UUID}`, `/archive/${UUID}/artifacts/1`, '/archive']);
    undo();
    undo = detour(w.paths.conversations);
    await refused('conversations', [`/archive/${UUID}`, `/archive/${UUID}/artifacts/1`]);
    undo();
    undo = detour(join(w.paths.claudeApp, 'artifacts', UUID));
    await refused('artifacts', [`/archive/${UUID}/artifacts/1`]);
    undo();
    // Undone, every route reads again.
    expect((await r.get(`/archive/${UUID}`)).status).toBe(200);
    const artifact = await r.get(`/archive/${UUID}/artifacts/1`);
    expect(artifact.status).toBe(200);
    // Read to the end, so the stream closes its file.
    expect(await artifact.text()).toContain('<p>hello</p>');
  });

  it("answers 409 artifacts_held for a folder of another version's, never its body", async () => {
    const { r } = await chatWorld();
    const mark = join(world!.paths.artifacts, UUID, '.puddle-source');
    const own = readFileSync(mark, 'utf8');
    writeFileSync(mark, `sha256:${'0'.repeat(64)}\n`);
    const held = await r.get(`/archive/${UUID}/artifacts/1`);
    expect(held.status).toBe(409);
    expect(held.headers.get('content-type')).toMatch(/^application\/json/);
    const text = await held.text();
    expect(text).not.toContain('<p>hello</p>');
    expect(JSON.parse(text)).toEqual({
      error: {
        code: 'artifacts_held',
        message:
          "This chat's artifacts are held from another version of it. Import again to write them.",
      },
    });
    writeFileSync(mark, own);
    const served = await r.get(`/archive/${UUID}/artifacts/1`);
    expect(served.status).toBe(200);
    expect(await served.text()).toContain('<p>hello</p>');
  });
});

describe('the history worker', () => {
  it('rebuilds missing offsets in the worker, and answers history_busy while an import holds it', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1, { messages: 6 })] });
    const pool = harness.pool();
    const r = routes(world, pool);
    rmSync(offsetsOf(world));
    expect((await r.get(`/archive/${UUID}?from=4`)).status).toBe(200);
    expect(existsSync(offsetsOf(world))).toBe(true);

    // A long task holds the profile's worker, as an import does.
    const blocker = new AbortController();
    let started!: () => void;
    const holding = pool
      .run(
        PROFILE,
        untilCancelledContract,
        {},
        {
          signal: blocker.signal,
          onProgress: () => started(),
        },
      )
      .catch((error: unknown) => error);
    await new Promise<void>((resolve) => (started = resolve));
    rmSync(offsetsOf(world));
    let answered = false;
    const page = r.get(`/archive/${UUID}`).then((response) => {
      answered = true;
      return response;
    });
    const list = r.get('/archive');
    await settle();
    while (r.clock.pending() < 2) await settle(1);
    // Short of the bound, nothing has answered.
    r.clock.advance(HISTORY_READ_WAIT_MS - 1);
    await settle();
    expect(answered).toBe(false);
    r.clock.advance(1);
    for (const response of [await page, await list]) {
      expect(response.status).toBe(503);
      expect(await code(response)).toBe('history_busy');
    }
    expect(r.clock.pending()).toBe(0);
    blocker.abort();
    await holding;
    // Withdrawn, the reads never ran: the next request rebuilds and answers.
    expect(existsSync(offsetsOf(world))).toBe(false);
    expect((await r.get(`/archive/${UUID}`)).status).toBe(200);
    expect((await r.get('/archive')).status).toBe(200);
    expect(r.clock.pending()).toBe(0);
  });

  it('ends the reads of a profile before its folder goes: streams, queued rebuilds, new reads', async () => {
    world = archiveWorld();
    await world.importExport({
      conversations: [
        conversation({
          uuid: UUID,
          name: 'TITLE-MARKER ended',
          created_at: timeAt(0),
          updated_at: timeAt(1),
          chat_messages: [
            human(1, [textBlock('TEXT-MARKER one')]),
            assistant(2, [
              textBlock(antArtifactTag({ identifier: 'a', title: 'A', type: 'text/html' }, 'x')),
            ]),
          ],
        }),
      ],
    });
    const pool = harness.pool();
    const r = routes(world, pool);
    // An artifact download the client never reads holds its file open.
    const download = await r.get(`/archive/${UUID}/artifacts/1`);
    expect(download.status).toBe(200);
    const reader = download.body!.getReader();
    // A page whose rebuild waits behind a long task in the worker.
    const blocker = new AbortController();
    let started!: () => void;
    const holding = pool
      .run(
        PROFILE,
        untilCancelledContract,
        {},
        {
          signal: blocker.signal,
          onProgress: () => started(),
        },
      )
      .catch((error: unknown) => error);
    await new Promise<void>((resolve) => (started = resolve));
    rmSync(offsetsOf(world));
    const waiting = r.archive.page(PROFILE, UUID, {}).catch((error: unknown) => error);
    while (r.clock.pending() < 1) await settle(1);
    const release = await r.archive.end(PROFILE);
    // The stream is ended, the queued rebuild withdrawn, and nothing was written.
    await expect(reader.read()).rejects.toBeInstanceOf(HistoryError);
    expect(((await waiting) as HistoryError).code).toBe('history_worker_draining');
    expect(r.clock.pending()).toBe(0);
    expect(existsSync(offsetsOf(world))).toBe(false);
    // New reads of the profile are refused until the release.
    for (const path of [`/archive/${UUID}`, '/archive', `/archive/${UUID}/artifacts/1`]) {
      const refused = await r.get(path);
      expect(refused.status, path).toBe(503);
      expect(await code(refused)).toBe('host_maintenance');
    }
    release();
    blocker.abort();
    await holding;
    expect((await r.get(`/archive/${UUID}`)).status).toBe(200);
  });

  it('keeps the daemon thread within the event-loop delay gate while it lists and pages', async (context) => {
    world = archiveWorld();
    // Over 40 MiB: 4,000 messages of about 8.5 KiB and eighty 100 KB tool results.
    const messages = Array.from({ length: 4000 }, (_, i) =>
      (i % 2 ? assistant : human)(10_000 + i, [
        textBlock(`TEXT-MARKER ${i} ${'w'.repeat(8.5 * 1024)}`),
        ...(i % 50 === 0 ? [toolResultBlock('r'.repeat(100_000), { name: 'shell' })] : []),
      ]),
    );
    await world.importExport({
      conversations: [
        conversation({
          uuid: UUID,
          name: 'TITLE-MARKER long',
          created_at: timeAt(0),
          updated_at: timeAt(1),
          chat_messages: messages,
        }),
        ...Array.from({ length: 200 }, (_, i) => chat(i + 2)),
      ],
    });
    expect(statSync(world.chatPath(1)).size).toBeGreaterThan(40 * 1024 * 1024);
    const pool = harness.pool();
    const r = routes(world, pool);
    rmSync(offsetsOf(world));
    // The worker starts before the window: its one-off start is gated by its
    // own case in `worker/stop.test.ts`, not by these reads' gate.
    const worker = await startHistoryWorker(pool, PROFILE);
    const { result, verdict } = await gateLoopDelay(async () => {
      let pages = 0;
      for (
        let cursor: string | null = null, first = true;
        first || cursor !== null;
        first = false
      ) {
        const { body } = await r.json<HistoryArchiveListResponse>(
          `/archive?limit=50${cursor ? `&cursor=${cursor}` : ''}`,
        );
        cursor = body.next;
      }
      for (let from = 1; from <= 4000; pages++) {
        const response = await r.get(`/archive/${UUID}?from=${from}`);
        const page = historyArchivePageSchema.parse(await response.json());
        from = page.last! + 1;
      }
      return pages;
    });
    await worker.expectSameWorker();
    vi.restoreAllMocks();
    // The numbers for the acceptance record, on whichever system runs this.
    process.stdout.write(`[loop-delay ${process.platform}] ${result} pages: ${verdict.summary}\n`);
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  }, 300_000);
});
