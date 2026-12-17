/**
 * The search route (application 28.79, memory and history M9a) over a real
 * index built by the real worker from synthetic transcripts. The index
 * service's window is a stand-in that answers `demand` as told, so each test
 * decides whether a window is open. No reply, error or log line may carry a
 * marker planted in the query, a title, a message or a path.
 */
import { renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { historySearchResponseSchema, type HistorySearchResponse } from '@puddle/shared';
import { ApiError } from '../../src/http/errors.js';
import { historySearchRoutes } from '../../src/http/routes/history/search.js';
import type { IndexCoverage } from '../../src/history/index/builder.js';
import { HistorySearch } from '../../src/history/search-service.js';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import { ClaudeTranscriptBuilder } from '../helpers/claude-transcript.js';
import { indexWorld, type IndexWorld } from '../helpers/history-index.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';
import { untilCancelledContract } from '../helpers/history-worker-tasks.js';

const harness = historyWorkerHarness();
const OWN_PROJECT = 'aaaaaaaaaa';
const OTHER_PROJECT = 'bbbbbbbbbb';
const PLACEMENT = '00000000-0000-4000-8000-0000000000aa';
const refFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const logged: string[] = [];
const replies: string[] = [];
const worlds: IndexWorld[] = [];
beforeEach(() => {
  logged.length = 0;
  replies.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(async () => {
  vi.restoreAllMocks();
  const dirs = worlds.map((w) => w.profilesDir);
  for (const w of worlds.splice(0).reverse()) await w.dispose();
  // Nothing names a marker or a host path.
  const leaks = [...logged, ...replies].filter(
    (text) =>
      /QMARK|TITLEMARK|TEXTMARK/.test(text) ||
      dirs.some((dir) => text.includes(dir)) ||
      text.includes(tmpdir()),
  );
  expect(leaks).toEqual([]);
});

interface Route {
  w: IndexWorld;
  pool: HistoryWorkers;
  search: HistorySearch;
  demanded: Array<{ now: boolean }>;
  window: { open: boolean };
  /** The name of each task handed to the worker, in order. */
  calls: string[];
  get(query: string, profile?: string): Promise<{ status: number; body: unknown }>;
}

/** Conversation n holds one user message `texts[n - 1]`, titled `title n TITLEMARK`. */
async function route(texts: string[], projectIds: number[] = []): Promise<Route> {
  const pool = harness.pool();
  const calls: string[] = [];
  const run = pool.run.bind(pool);
  pool.run = ((profile, contract, input, options) => {
    calls.push(contract.name);
    return run(profile, contract, input, options);
  }) as HistoryWorkers['run'];
  const w = indexWorld(pool);
  worlds.push(w);
  const sources = [];
  for (const [at, text] of texts.entries()) {
    const n = at + 1;
    const builder = new ClaudeTranscriptBuilder(refFor(n));
    builder.user(text);
    await w.write(refFor(n), builder);
    sources.push({
      id: n,
      ref: refFor(n),
      title: `title ${n} TITLEMARK`,
      updated: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(),
    });
  }
  await w.sources(sources);
  await w.catchUpAll(texts.length + 8);
  const demanded: Array<{ now: boolean }> = [];
  const window = { open: true };
  const search = new HistorySearch({
    profilesDir: w.profilesDir,
    workers: pool,
    index: {
      demand: (_profile, options) => {
        demanded.push({ now: options?.now ?? false });
        return window.open;
      },
      // A daemon just started: the service knows nothing yet.
      coverage: () =>
        ({
          known: 0,
          caughtUp: 0,
          parked: 0,
          waiting: 0,
          building: false,
          stopped: null,
        }) as IndexCoverage,
    },
    sessions: {
      linkedPlacements: (_profile, ids) =>
        new Map(
          ids
            .filter((id) => id === 1)
            .map((id) => [id, { project: OWN_PROJECT, session: PLACEMENT }]),
        ),
      projectConversations: (_profile, _project, limit) => projectIds.slice(0, limit),
    },
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  app.route(
    '/api/profiles',
    historySearchRoutes({
      profiles: {
        get: (id: string) => {
          if (id !== w.profile) throw ApiError.notFound('profile', id);
          return { id } as never;
        },
      },
      projects: {
        get: (id: string) => {
          if (id === OWN_PROJECT) return { id, profile_id: w.profile } as never;
          if (id === OTHER_PROJECT) return { id, profile_id: 'ffffffffff' } as never;
          throw ApiError.notFound('project', id);
        },
      },
      historySearch: search,
    }),
  );
  const get = async (query: string, profile = w.profile) => {
    const response = await app.request(
      `http://localhost/api/profiles/${profile}/history/search?${query}`,
    );
    const text = await response.text();
    replies.push(text);
    return { status: response.status, body: JSON.parse(text) as unknown };
  };
  return { w, pool, search, demanded, window, calls, get };
}

const ok = (body: unknown): HistorySearchResponse => historySearchResponseSchema.parse(body);

/**
 * Resolves once the search service has handed a search to the worker, where
 * it waits behind the held thread: the worker's queue took it synchronously
 * in `run` (M9a review, in place of a fixed sleep).
 */
async function handedIn(r: Route): Promise<void> {
  await vi.waitFor(
    () => {
      if (!r.calls.some((name) => name === 'history-index-search'))
        throw new Error('the search is not handed in yet');
    },
    { timeout: 10_000, interval: 5 },
  );
}
const code = (body: unknown) => (body as { error: { code: string } }).error.code;

describe('the search route (M9a)', () => {
  it('finds, links and reads back through the real worker, with the counts it read', async () => {
    const r = await route(['alpha needle TEXTMARK', 'beta needle', 'gamma nothing']);
    const { status, body } = await r.get('q=needle');
    expect(status).toBe(200);
    const reply = ok(body);
    expect(reply.conversations).toHaveLength(2);
    const targets = reply.conversations.map((c) => c.hits[0]!.target);
    expect(targets).toContainEqual(
      expect.objectContaining({ kind: 'session', project: OWN_PROJECT, session: PLACEMENT }),
    );
    expect(targets).toContainEqual(
      expect.objectContaining({ kind: 'conversation', agent: 'claude-code', ref: refFor(2) }),
    );
    for (const c of reply.conversations)
      for (const hit of c.hits)
        expect(hit.marks.map(([s, l]) => hit.snippet.slice(s, s + l))).toEqual(['needle']);
    // A service that knew nothing yet still reports the index's real counts.
    expect(reply.coverage).toEqual({
      known: 3,
      caught_up: 3,
      parked: 0,
      building: false,
      stopped: null,
    });
    expect(reply).toMatchObject({ cut: false, partial: false, project_cut: false });
    // Titles reach only the reply's own field. Clear them before the leak check.
    replies.length = 0;
  });

  it('refuses a short query before any worker call, and reads a NUL as a space', async () => {
    const r = await route(['hello world']);
    const run = vi.spyOn(r.pool, 'run');
    for (const q of ['', 'a', '%20b%20', '%00a%00', '%01%02'])
      expect((await r.get(`q=${q}`)).status, q).toBe(400);
    expect(run).not.toHaveBeenCalled();
    expect(r.demanded).toEqual([]);
    const nul = await r.get('q=hel%00lo');
    expect(nul.status).toBe(200);
    expect(ok(nul.body).conversations).toHaveLength(0);
    const found = await r.get('q=hello%00');
    expect(ok(found.body).conversations).toHaveLength(1);
    replies.length = 0;
  });

  it('answers 400 history_query_empty when no word has a token', async () => {
    const r = await route(['hello world']);
    const reply = await r.get('q=---');
    expect(reply.status).toBe(400);
    expect(code(reply.body)).toBe('history_query_empty');
  });

  it('refuses repeated and unknown keys and bad values', async () => {
    const r = await route(['hello world']);
    for (const query of [
      'q=hello&q=world',
      'q=hello&scope=all&scope=chats',
      'q=hello&page=2',
      'q=hello&scope=everything',
      'q=hello&limit=21',
      'q=hello&limit=0',
      'q=hello&limit=1.5',
      'q=hello&client=a%20b',
      `q=hello&client=${'a'.repeat(33)}`,
      `q=${'x'.repeat(201)}`,
      'q=hello&project=QMARK',
    ]) {
      const reply = await r.get(query);
      expect(reply.status, query).toBe(400);
      expect(code(reply.body)).toBe('invalid_query');
    }
  });

  it('answers 404 for an unknown profile and for a project of another profile or none', async () => {
    const r = await route(['hello world']);
    expect((await r.get('q=hello', 'ffffffffff')).status).toBe(404);
    expect((await r.get(`q=hello&project=${OTHER_PROJECT}`)).status).toBe(404);
    expect((await r.get('q=hello&project=cccccccccc')).status).toBe(404);
    expect(r.demanded).toEqual([]);
  });

  it('narrows to a project by its conversations and leaves archive chats out', async () => {
    const r = await route(['hello one', 'hello two', 'hello three'], [2]);
    const reply = ok((await r.get(`q=hello&project=${OWN_PROJECT}`)).body);
    expect(reply.conversations).toHaveLength(1);
    expect(reply.conversations[0]!.hits[0]!.target).toMatchObject({ ref: refFor(2) });
    replies.length = 0;
  });

  it('answers 503 history_busy with no worker call when no window opens', async () => {
    const r = await route(['hello world']);
    r.window.open = false;
    const run = vi.spyOn(r.pool, 'run');
    const reply = await r.get('q=hello');
    expect(reply.status).toBe(503);
    expect(code(reply.body)).toBe('history_busy');
    expect(run).not.toHaveBeenCalled();
  });

  it('plants markers in the query and finds none of them in any log or error', async () => {
    const r = await route(['hello world']);
    await r.get('q=QMARK%20hello');
    await r.get('q=QMARK&scope=QMARK');
    await r.get('q=QMARK&q=QMARK');
    expect(logged.filter((line) => line.includes('QMARK'))).toEqual([]);
    expect(replies.filter((reply) => reply.includes('QMARK'))).toEqual([]);
  });

  it('ends a profile during a search cleanly, and its folder can be renamed straight after', async () => {
    const r = await route(['hello world']);
    // The thread is held, so this search waits in the worker's queue.
    const held = r.pool.run(r.w.profile, untilCancelledContract, {}).catch(() => 'cancelled');
    const pending = r.get('q=hello');
    await handedIn(r);
    const release = await r.search.end(r.w.profile);
    const answered = await pending;
    expect(answered.status).toBe(503);
    expect(code(answered.body)).toBe('host_maintenance');
    // Refused while ending.
    expect((await r.get('q=hello')).status).toBe(503);
    await r.pool.drainProfile(r.w.profile);
    expect(await held).toBe('cancelled');
    const moved = `${r.w.profilesDir}-moved`;
    renameSync(r.w.profilesDir, moved);
    renameSync(moved, r.w.profilesDir);
    release();
    expect(r.search.inspect()).toEqual({ searches: 0, keys: 0, slots: 0 });
  });

  it('a host pause answers a waiting search at once, drains, and starts no thread after it', async () => {
    const r = await route(['hello world']);
    const held = r.pool.run(r.w.profile, untilCancelledContract, {}).catch(() => 'cancelled');
    const pending = r.get('q=hello');
    await handedIn(r);
    const hold = r.search.pause();
    const answered = await pending;
    expect(answered.status).toBe(503);
    expect(code(answered.body)).toBe('history_busy');
    await hold.drain(5_000);
    await r.pool.drainProfile(r.w.profile);
    expect(await held).toBe('cancelled');
    const threads = r.pool.threads();
    expect((await r.get('q=hello')).status).toBe(503);
    expect(r.pool.threads()).toBe(threads);
    hold.release();
    expect((await r.get('q=hello')).status).toBe(200);
    replies.length = 0;
  });
});
