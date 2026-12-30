/**
 * Past-chat links (application 28.90, memory and history M9b) through the
 * routes, over the real index service, its builder, the real worker and a
 * real index built from synthetic transcripts and a synthetic Claude app
 * export. The catalogue is a stand-in the test fills. No reply, error or log
 * line may carry a marker planted in a ref, a title, a message or a path.
 */
import { renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatHistoryLink,
  historyResolveResponseSchema,
  transcriptPageSchema,
  type HistoryResolveResponse,
} from '@puddle/shared';
import { CHAT_TRANSCRIPT_AGENTS } from '../../src/agents/chat-transcripts.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { codex } from '../../src/agents/codex/index.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import type { AgentConversation } from '../../src/db/stores/conversations.js';
import { ApiError } from '../../src/http/errors.js';
import { historyLinkRoutes } from '../../src/http/routes/history/links.js';
import { HistoryArchive } from '../../src/history/archive/service.js';
import { profileDeletionHistory } from '../../src/history/deletion.js';
import type { IndexClock } from '../../src/history/index/builder.js';
import { HistoryIndexService } from '../../src/history/index/service.js';
import { nodeSourceFs, type SourceFs } from '../../src/history/index/sources.js';
import { HistoryResolver, RESOLVE_PRIORITY_MS } from '../../src/history/resolve.js';
import { HistorySearch } from '../../src/history/search-service.js';
import type { HistoryTaskContract } from '../../src/history/worker/contract.js';
import type { HistoryRunOptions } from '../../src/history/worker/host.js';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import { indexLookupContract } from '../../src/history/worker/tasks/index-contracts.js';
import { TranscriptService } from '../../src/sessions/transcript/service.js';
import { uuidFor } from '../helpers/claude-export.js';
import { ClaudeTranscriptBuilder } from '../helpers/claude-transcript.js';
import { archiveWorld, chat, type ArchiveWorld } from '../helpers/history-archive.js';
import { AGENT, indexWorld, type IndexWorld } from '../helpers/history-index.js';
import {
  testIndexCatchUpContract,
  testIndexLookupContract,
  testIndexQueryContract,
} from '../helpers/history-index-tasks.js';
import { historyWorkerHarness, manualClock } from '../helpers/history-worker.js';
import { startHistoryWorker } from '../helpers/history-worker-start.js';
import { untilCancelledContract } from '../helpers/history-worker-tasks.js';
import { expectLoopDelayGate, gateLoopDelay } from '../helpers/loop-delay.js';

const harness = historyWorkerHarness();
const PLACEMENT = { project: 'aaaaaaaaaa', session: '00000000-0000-4000-8000-0000000000aa' };
/** Refs carry a marker: no log line or error may show one. */
const refFor = (n: number) => `REFMARK-${String(n).padStart(4, '0')}`;
const recordFor = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const logged: string[] = [];
const replies: string[] = [];
const cleanups: Array<() => unknown> = [];
const dirs: string[] = [];
beforeEach(() => {
  logged.length = 0;
  replies.length = 0;
  dirs.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of cleanups.splice(0).reverse()) await step();
  // A reply may hold a ref it was asked about, never a marker of text, a title or a path.
  const leaks = [
    ...logged.filter((text) => /REFMARK|TITLEMARK|TEXTMARK|10000000-0000/.test(text)),
    ...[...logged, ...replies].filter(
      (text) =>
        /TITLEMARK|TEXTMARK/.test(text) ||
        dirs.some((dir) => text.includes(dir)) ||
        text.includes(tmpdir()),
    ),
  ];
  expect(leaks).toEqual([]);
});

/** A clock the test moves. */
function indexClock(): IndexClock & { advance(ms: number): void } {
  let now = Date.UTC(2026, 11, 17, 12);
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    now: () => now,
    setTimeout(callback, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at);
        if (due.length === 0) break;
        const [id, timer] = due[0]!;
        timers.delete(id);
        now = Math.max(now, timer.at);
        timer.callback();
      }
      now = until;
    },
  };
}

interface Links {
  w: IndexWorld;
  a: ArchiveWorld | null;
  pool: HistoryWorkers;
  index: HistoryIndexService;
  search: HistorySearch;
  archive: HistoryArchive;
  clock: ReturnType<typeof indexClock>;
  waitClock: ReturnType<typeof manualClock>;
  /** Contract names handed to the worker, in order. */
  runs: string[];
  rows: AgentConversation[];
  placements: Map<number, { project: string; session: string }>;
  /** Holds every task of a contract before it reaches the worker, until released. */
  hold(name: string): { reached: Promise<void>; release(): void };
  /** Replaces the lookup with the test lookup, with these extra inputs. */
  lookupWith: Record<string, unknown> | null;
  /** Writes a transcript and its catalogue row. */
  add(
    n: number,
    builder: ClaudeTranscriptBuilder,
    row?: Partial<AgentConversation>,
  ): Promise<string>;
  /** Indexes every source now, as a finished pass would. */
  indexAll(): Promise<void>;
  sourceFs: { fs: SourceFs };
  resolve(link: string, profile?: string): Promise<{ status: number; body: unknown }>;
  resolveRaw(query: string, profile?: string): Promise<{ status: number; body: unknown }>;
  page(
    agent: string,
    ref: string,
    query?: string,
    profile?: string,
  ): Promise<{ status: number; body: unknown }>;
}

function three(n: number): ClaudeTranscriptBuilder {
  const builder = new ClaudeTranscriptBuilder(refFor(n));
  builder.user(`first question TEXTMARK ${n}`, { uuid: recordFor(n * 10 + 1) });
  builder.user(`second question ${n}`, { uuid: recordFor(n * 10 + 2) });
  builder.user(`third question ${n}`, { uuid: recordFor(n * 10 + 3) });
  return builder;
}

function setup(
  options: {
    archive?: boolean;
    catchUpInput?: Record<string, unknown>;
    adapters?: AgentAdapter[];
  } = {},
): Links {
  const pool = harness.pool({ clock: manualClock() });
  const a = options.archive ? archiveWorld() : null;
  if (a) cleanups.push(() => a.dispose());
  const w = indexWorld(pool, a ? { profilesDir: a.profilesDir } : {});
  cleanups.push(() => w.dispose());
  dirs.push(w.profilesDir);
  const clock = indexClock();
  const waitClock = manualClock();
  // The resolver's lookup wait has its own clock, so a test moves one bound at a time.
  const lookupClock = manualClock();
  const runs: string[] = [];
  const holds = new Map<string, { gate: Promise<void>; reach: () => void }>();
  const rows: AgentConversation[] = [];
  const placements = new Map<number, { project: string; session: string }>();
  const sourceFs = { fs: nodeSourceFs };
  const links = {} as Links;
  const workers: Pick<
    HistoryWorkers,
    'run' | 'idle' | 'release' | 'releaseWhenIdle' | 'drainProfile'
  > = {
    run: async <I, O, P>(
      profile: string,
      contract: HistoryTaskContract<I, O, P>,
      input: I,
      runOptions?: HistoryRunOptions<P>,
    ) => {
      runs.push(contract.name);
      const held = holds.get(contract.name);
      if (held) {
        held.reach();
        await held.gate;
      }
      if (contract.name === indexLookupContract.name && links.lookupWith)
        return pool.run(
          profile,
          testIndexLookupContract,
          { ...(input as object), ...links.lookupWith } as never,
          runOptions as never,
        ) as unknown as Promise<O>;
      return pool.run(profile, contract, input, runOptions);
    },
    idle: (profile) => pool.idle(profile),
    release: (profile) => pool.release(profile),
    releaseWhenIdle: (profile) => pool.releaseWhenIdle(profile),
    drainProfile: (profile) => pool.drainProfile(profile),
  };
  const catalogue = {
    conversations: {
      indexPage: (profile: string, after: number, limit: number) =>
        rows
          .filter((row) => row.profile_id === profile && row.id > after && !row.missing)
          .slice(0, limit),
    },
    accounts: {
      list: (profile: string) =>
        profile === w.profile ? [{ id: 1, agent_type: AGENT, config_dir: w.configDir }] : [],
    },
    hasTranscript: (agent: string) => CHAT_TRANSCRIPT_AGENTS.includes(agent),
    home: join(w.top, 'home'),
    daemonCwd: join(w.top, 'daemon'),
    profilesDir: w.profilesDir,
  };
  const conversations = {
    getByRef: (profile: string, agent: string, ref: string) =>
      rows.find(
        (row) =>
          row.profile_id === profile && row.agent_type === agent && row.agent_session_ref === ref,
      ),
  };
  const index = new HistoryIndexService({
    profilesDir: w.profilesDir,
    workers,
    catalogue,
    recent: () => [],
    profileExists: (id) => id === w.profile,
    clock,
    ...(options.catchUpInput
      ? { catchUp: { contract: testIndexCatchUpContract, input: options.catchUpInput } }
      : {}),
  });
  const archive = new HistoryArchive({ profilesDir: w.profilesDir, workers });
  const adapters = options.adapters ?? [claudeCode, codex];
  const transcripts = new TranscriptService({
    sessions: {
      get: (id) => {
        throw ApiError.notFound('session', id);
      },
    },
    accounts: { get: () => ({ config_dir: w.configDir, label: 'one' }) },
    adapters: {
      has: (id) => adapters.some((adapter) => adapter.id === id),
      get: (id) => adapters.find((adapter) => adapter.id === id)!,
    },
    events: { listTypes: () => [] },
    profilesDir: w.profilesDir,
    get sourceFs() {
      return sourceFs.fs;
    },
  });
  const linked = (_profile: string, ids: readonly number[]) =>
    new Map(ids.filter((id) => placements.has(id)).map((id) => [id, placements.get(id)!]));
  const search = new HistorySearch({
    profilesDir: w.profilesDir,
    workers,
    index,
    sessions: { linkedPlacements: linked, projectConversations: () => [] },
    clock: waitClock,
    links: {
      resolver: new HistoryResolver({
        profilesDir: w.profilesDir,
        workers,
        index,
        conversations,
        rules: catalogue,
        sessions: { linkedPlacements: linked },
        archive,
        clock: lookupClock,
      }),
      conversations,
      catalogue,
      transcripts,
    },
  });
  cleanups.push(async () => {
    await search.close();
    index.close();
    await index.settled();
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  app.route(
    '/api/profiles',
    historyLinkRoutes({
      profiles: {
        get: (id: string) => {
          if (id !== w.profile) throw ApiError.notFound('profile', id);
          return { id } as never;
        },
      },
      historySearch: search,
    }),
  );
  const request = async (path: string) => {
    const response = await app.request(`http://localhost${path}`);
    const text = await response.text();
    // A page holds the conversation's own text: errors and resolves never hold any.
    if (!path.includes('/conversations/') || response.status !== 200) replies.push(text);
    return { status: response.status, body: JSON.parse(text) as unknown };
  };
  let stamp = 0;
  Object.assign(links, {
    w,
    a,
    pool,
    index,
    search,
    archive,
    clock,
    waitClock,
    runs,
    rows,
    placements,
    lookupWith: null,
    sourceFs,
    hold(name: string) {
      let release!: () => void;
      let reach!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const reached = new Promise<void>((resolve) => (reach = resolve));
      holds.set(name, { gate, reach });
      return {
        reached,
        release: () => {
          holds.delete(name);
          release();
        },
      };
    },
    async add(n: number, builder: ClaudeTranscriptBuilder, row: Partial<AgentConversation> = {}) {
      const path = await w.write(refFor(n), builder);
      rows.push({
        id: n,
        profile_id: w.profile,
        agent_type: AGENT,
        agent_session_ref: refFor(n),
        native_cwd: join(w.top, 'work', 'project'),
        native_title: `title ${n} TITLEMARK`,
        parent_conversation_id: null,
        preferred_account_id: 1,
        native_created_at: null,
        native_updated_at: new Date(Date.UTC(2026, 0, 1) + ++stamp * 1000).toISOString(),
        last_seen_at: '2026-01-01T00:00:00.000Z',
        missing_scan_count: 0,
        missing: false,
        ...row,
      });
      rows.sort((x, y) => x.id - y.id);
      return path;
    },
    async indexAll() {
      await w.sources(
        rows
          .filter((row) => !row.missing)
          .map((row) => ({
            id: row.id,
            ref: row.agent_session_ref,
            title: null,
            updated: row.native_updated_at,
          })),
      );
      await w.catchUpAll(rows.length * 4 + 8);
    },
    resolve: (link: string, profile = w.profile) =>
      request(`/api/profiles/${profile}/history/resolve?link=${encodeURIComponent(link)}`),
    resolveRaw: (query: string, profile = w.profile) =>
      request(`/api/profiles/${profile}/history/resolve?${query}`),
    page: (agent: string, ref: string, query = '', profile = w.profile) =>
      request(
        `/api/profiles/${profile}/history/conversations/${agent}/${ref}/transcript${
          query ? `?${query}` : ''
        }`,
      ),
  });
  return links;
}

const chatLink = (l: Links, n: number, record: string) =>
  formatHistoryLink({
    kind: 'chat',
    profile: l.w.profile,
    agent: AGENT,
    ref: refFor(n),
    message: record,
  });
const archiveLink = (l: Links, n: number, message: number | null) =>
  formatHistoryLink({ kind: 'archive', profile: l.w.profile, uuid: uuidFor(n), message });
const ok = (body: unknown): HistoryResolveResponse => historyResolveResponseSchema.parse(body);
const code = (body: unknown) => (body as { error: { code: string } }).error.code;
const cursorOf = (reply: HistoryResolveResponse) => {
  if (reply.result !== 'target' || reply.target.kind === 'archive') throw new Error('no cursor');
  return reply.target.cursor;
};

/** What a mark would change: a source's state, where it reads from, and its deferrals. */
async function sources(l: Links) {
  await l.index.settled();
  return (
    await l.w.run(testIndexQueryContract, {
      profilesDir: l.w.profilesDir,
      profile: l.w.profile,
      match: null,
    })
  ).sources.map(({ id, state, position, tries }) => ({ id, state, position, tries }));
}

describe('resolving a chat link (M9b)', () => {
  it('resolves an indexed record to its placement, or to the conversation with none', async () => {
    const l = setup();
    await l.add(1, three(1));
    await l.add(2, three(2));
    await l.indexAll();
    l.placements.set(1, PLACEMENT);
    const placed = ok((await l.resolve(chatLink(l, 1, recordFor(12)))).body);
    expect(placed).toMatchObject({ result: 'target', target: { kind: 'session', ...PLACEMENT } });
    const loose = ok((await l.resolve(chatLink(l, 2, recordFor(22)))).body);
    expect(loose).toMatchObject({
      result: 'target',
      target: { kind: 'conversation', agent: AGENT, ref: refFor(2) },
    });
    // One lookup each, after a demand: no priority was needed.
    expect(l.runs.filter((name) => name === 'history-index-lookup')).toHaveLength(2);
  });

  it('resolves a record not indexed yet after prioritise caught its source up, inside the bound', async () => {
    const l = setup();
    await l.add(1, three(1));
    const started = performance.now();
    const reply = await l.resolve(chatLink(l, 1, recordFor(13)));
    expect(reply.status).toBe(200);
    expect(ok(reply.body)).toMatchObject({ result: 'target', target: { kind: 'conversation' } });
    expect(performance.now() - started).toBeLessThan(RESOLVE_PRIORITY_MS);
    // Two lookups around the builder's own work.
    expect(l.runs.filter((name) => name === 'history-index-lookup')).toHaveLength(2);
    expect(l.runs).toContain('history-index-chat-sources');
  });

  it('resolves a rewritten transcript on the first click: reset, rebuilt, found', async () => {
    const l = setup();
    const path = await l.add(1, three(1));
    await l.indexAll();
    const rewritten = new ClaudeTranscriptBuilder(refFor(1));
    rewritten.user('a much longer first question than it was before', { uuid: recordFor(11) });
    rewritten.user('second question 1', { uuid: recordFor(12) });
    rewritten.user('third question 1', { uuid: recordFor(13) });
    writeFileSync(`${path}.new`, rewritten.jsonl());
    renameSync(`${path}.new`, path);
    const reply = await l.resolve(chatLink(l, 1, recordFor(13)));
    expect(reply.status).toBe(200);
    const cursor = cursorOf(ok(reply.body));
    const { record } = await l.w.query(null, { key: '1', uuid: recordFor(13) });
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')).o).toBe(record!.offset);
  });

  it('is moved for a record that is not there, one of another conversation, and a refused one', async () => {
    const l = setup();
    await l.add(1, three(1));
    await l.add(2, three(2));
    await l.add(3, three(3), { native_cwd: join(l.w.profilesDir, l.w.profile, 'accounts', 'x') });
    await l.add(4, three(4), { missing: true });
    await l.indexAll();
    expect(ok((await l.resolve(chatLink(l, 1, recordFor(99)))).body)).toEqual({ result: 'moved' });
    expect(ok((await l.resolve(chatLink(l, 1, recordFor(22)))).body)).toEqual({ result: 'moved' });
    l.runs.length = 0;
    // Refused by the source rules, missing, or unknown: the worker receives nothing.
    for (const link of [
      chatLink(l, 3, recordFor(31)),
      chatLink(l, 4, recordFor(41)),
      chatLink(l, 5, recordFor(51)),
    ])
      expect(ok((await l.resolve(link)).body)).toEqual({ result: 'moved' });
    expect(l.runs).toEqual([]);
  });

  it('answers history_busy for a source not caught up in time, and marks nothing', async () => {
    const l = setup();
    await l.add(1, three(1));
    const held = l.hold('history-index-catch-up');
    const pending = l.resolve(chatLink(l, 1, recordFor(12)));
    await held.reached;
    l.clock.advance(RESOLVE_PRIORITY_MS);
    const reply = await pending;
    expect(reply.status).toBe(503);
    expect(code(reply.body)).toBe('history_busy');
    held.release();
    await l.index.settled();
  });

  it('answers history_unavailable for a passing read fault, a missing transcript and a deferred catch-up', async () => {
    const l = setup();
    const path = await l.add(1, three(1));
    await l.indexAll();
    const before = await sources(l);
    l.lookupWith = { failOpens: 'EMFILE' };
    const faulted = await l.resolve(chatLink(l, 1, recordFor(12)));
    expect(faulted.status).toBe(503);
    expect(code(faulted.body)).toBe('history_unavailable');
    l.lookupWith = null;
    expect(await sources(l)).toEqual(before);
    rmSync(path);
    const missing = await l.resolve(chatLink(l, 1, recordFor(12)));
    expect(missing.status).toBe(503);
    expect(code(missing.body)).toBe('history_unavailable');
    expect(await sources(l)).toEqual(before);
  });

  it('answers history_unavailable when the catch-up defers, and marks nothing', async () => {
    const l = setup({ catchUpInput: { faults: [{ call: 'locate', suffix: '', code: 'EMFILE' }] } });
    await l.add(1, three(1));
    const reply = await l.resolve(chatLink(l, 1, recordFor(12)));
    expect(reply.status).toBe(503);
    expect(code(reply.body)).toBe('history_unavailable');
    // Never gone or reset for a passing fault. That a priority calls a deferring
    // source once, its tries rising by one, is pinned in the builder's tests:
    // here the window's own pass defers it too.
    const [source] = await sources(l);
    expect(source!.state).toBe('live');
  });

  it('answers history_busy for a refused demand, and the worker receives nothing', async () => {
    const l = setup();
    await l.add(1, three(1));
    const hold = l.index.pause();
    const reply = await l.resolve(chatLink(l, 1, recordFor(12)));
    expect(reply.status).toBe(503);
    expect(code(reply.body)).toBe('history_busy');
    expect(l.runs).toEqual([]);
    hold.release();
  });

  it('holds the loop-delay gate while a resolve waits on a priority catch-up', async (context) => {
    const l = setup();
    const builder = new ClaudeTranscriptBuilder(refFor(1));
    for (let i = 0; i < 400; i += 1)
      builder.user(`line ${i} ${'words '.repeat(40)}`, { uuid: recordFor(1000 + i) });
    await l.add(1, builder);
    // The worker starts before the window: its one-off start is gated by its
    // own case in `worker/stop.test.ts`, not by this resolve's gate.
    const worker = await startHistoryWorker(l.pool, l.w.profile);
    const { result, verdict } = await gateLoopDelay(() =>
      l.resolve(chatLink(l, 1, recordFor(1399))),
    );
    await worker.expectSameWorker();
    expect(result.status).toBe(200);
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  });
});

describe('resolving an archive link (M9b)', () => {
  it('opens a message, the chat itself with no number, and is moved past the count or for no chat', async () => {
    const l = setup({ archive: true });
    await l.a!.importExport({ conversations: [chat(1, { messages: 4 })] });
    expect(ok((await l.resolve(archiveLink(l, 1, 3))).body)).toEqual({
      result: 'target',
      target: { kind: 'archive', uuid: uuidFor(1), message: 3 },
    });
    expect(ok((await l.resolve(archiveLink(l, 1, null))).body)).toEqual({
      result: 'target',
      target: { kind: 'archive', uuid: uuidFor(1), message: null },
    });
    expect(ok((await l.resolve(archiveLink(l, 1, 5))).body)).toEqual({ result: 'moved' });
    expect(ok((await l.resolve(archiveLink(l, 2, 1))).body)).toEqual({ result: 'moved' });
    // The archive branch needs no lookup.
    expect(l.runs).not.toContain('history-index-lookup');
  });

  it('is never moved for a passing fault', async () => {
    const l = setup({ archive: true });
    await l.a!.importExport({ conversations: [chat(1, { messages: 4 })] });
    const { HistoryError } = await import('../../src/history/errors.js');
    const page = vi.spyOn(l.archive, 'page');
    page.mockRejectedValueOnce(new HistoryError('history_path_unsafe'));
    const unsafe = await l.resolve(archiveLink(l, 1, 1));
    expect(unsafe.status).toBe(409);
    page.mockRejectedValueOnce(new HistoryError('history_archive_changed'));
    const changed = await l.resolve(archiveLink(l, 1, 1));
    expect(changed.status).toBe(503);
    expect(code(changed.body)).toBe('history_archive_changed');
  });
});

describe('the resolve route (M9b)', () => {
  it('answers another profile like an unknown one, and refuses a bad query before any work', async () => {
    const l = setup();
    await l.add(1, three(1));
    const other = 'fedcba9876';
    const foreign = formatHistoryLink({
      kind: 'chat',
      profile: other,
      agent: AGENT,
      ref: refFor(1),
      message: recordFor(11),
    });
    const crossed = await l.resolve(foreign);
    const unknown = await l.resolve(
      chatLink(l, 1, recordFor(11)).replace(l.w.profile, other),
      other,
    );
    expect(crossed.status).toBe(404);
    expect(crossed.body).toEqual(unknown.body);
    const link = encodeURIComponent(chatLink(l, 1, recordFor(11)));
    for (const query of [
      '',
      'link=',
      `link=${link}&link=${link}`,
      `link=${link}&other=1`,
      `link=${encodeURIComponent('puddle://chat/x')}`,
      `link=${encodeURIComponent(`puddle://${recordFor(1)}/src/a.ts`)}`,
    ]) {
      const reply = await l.resolveRaw(query);
      expect(reply.status, query).toBe(400);
    }
    expect(l.runs).toEqual([]);
  });

  it('lets one resolve run and four wait, refuses the sixth, and withdraws one that waits past the bound', async () => {
    const l = setup();
    await l.add(1, three(1));
    await l.indexAll();
    const held = l.hold('history-index-lookup');
    const link = chatLink(l, 1, recordFor(12));
    const first = l.resolve(link);
    await held.reached;
    const waiting = [1, 2, 3, 4].map(() => l.resolve(link));
    const sixth = await l.resolve(link);
    expect(sixth.status).toBe(503);
    expect(code(sixth.body)).toBe('history_busy');
    // Past the wait bound, those in line are withdrawn.
    l.waitClock.advance(2_000);
    for (const reply of await Promise.all(waiting)) {
      expect(reply.status).toBe(503);
      expect(code(reply.body)).toBe('history_busy');
    }
    held.release();
    expect((await first).status).toBe(200);
    expect(l.search.inspectLinks()).toEqual({ links: 0, slots: 0 });
  });

  it('never takes a search slot: a search answers while a resolve is held', async () => {
    const l = setup();
    await l.add(1, three(1));
    await l.indexAll();
    const held = l.hold('history-index-lookup');
    const resolving = l.resolve(chatLink(l, 1, recordFor(12)));
    await held.reached;
    const reply = await l.search.search(l.w.profile, { q: 'second', scope: 'all', limit: 20 });
    expect(reply.conversations).toHaveLength(1);
    held.release();
    expect((await resolving).status).toBe(200);
  });

  it('ends at once when the profile is deleted while it waits on prioritise, and the folder moves', async () => {
    const l = setup();
    await l.add(1, three(1));
    const held = l.hold('history-index-catch-up');
    const pending = l.resolve(chatLink(l, 1, recordFor(12)));
    await held.reached;
    const deletion = profileDeletionHistory({
      profilesDir: l.w.profilesDir,
      removals: { countConversations: () => 0 },
      historyArchive: l.archive,
      historyIndex: l.index,
      historySearch: l.search,
    });
    const ending = deletion.end(l.w.profile);
    const reply = await pending;
    expect(reply.status).toBe(503);
    expect(code(reply.body)).toBe('host_maintenance');
    held.release();
    const release = await ending;
    const moved = `${l.w.profilesDir}-moved`;
    renameSync(l.w.profilesDir, moved);
    renameSync(moved, l.w.profilesDir);
    release();
  });

  it('drains inside the deadline when the host pauses during a resolve', async () => {
    const l = setup();
    await l.add(1, three(1));
    const held = l.hold('history-index-catch-up');
    const pending = l.resolve(chatLink(l, 1, recordFor(12)));
    await held.reached;
    const hold = l.search.pause();
    const indexHold = l.index.pause();
    held.release();
    await expect(hold.drain(5_000)).resolves.toBeUndefined();
    await indexHold.drain(5_000);
    const reply = await pending;
    expect(reply.status).toBe(503);
    expect(code(reply.body)).toBe('history_busy');
    hold.release();
    indexHold.release();
  });
});

describe('the conversation page route (M9b)', () => {
  it('serves a conversation with no index file and no window, while an import holds the thread', async () => {
    const l = setup();
    await l.add(1, three(1));
    const thread = l.pool.run(l.w.profile, untilCancelledContract, {}).catch(() => 'cancelled');
    const reply = await l.page(AGENT, refFor(1));
    expect(reply.status).toBe(200);
    const page = transcriptPageSchema.parse(reply.body);
    expect(page.agent_session_ref).toBe(refFor(1));
    expect(page.events).toEqual([]);
    expect(page.entries.length).toBeGreaterThan(0);
    expect(l.index.inspect().windows).toBe(0);
    await l.pool.drainProfile(l.w.profile);
    expect(await thread).toBe('cancelled');
  });

  it('refuses with one body: home, accounts tree, no hook, missing, another profile, a link, a conflict copy', async () => {
    const copyRef = refFor(7);
    const copyName = `${copyRef}.jsonl.other.conflict`;
    const hooks = claudeCode.chatTranscript!;
    const copying: AgentAdapter = {
      ...claudeCode,
      chatTranscript: {
        ...hooks,
        locate: async (ref, account) => {
          const found = await hooks.locate(ref, account);
          return ref === copyRef && found ? join(found, '..', copyName) : found;
        },
      },
    };
    const l = setup({ adapters: [copying, codex] });
    await l.add(1, three(1), { native_cwd: join(l.w.top, 'home') });
    await l.add(2, three(2), { native_cwd: join(l.w.profilesDir, l.w.profile, 'accounts', 'a') });
    await l.add(3, three(3), { agent_type: 'codex' });
    await l.add(4, three(4), { missing: true });
    await l.add(5, three(5), { profile_id: 'fedcba9876' });
    await l.add(7, three(7));
    const copy = join(l.w.transcriptPath(copyRef), '..', copyName);
    writeFileSync(copy, three(7).jsonl());
    const cases: Array<[string, string]> = [
      [AGENT, refFor(1)],
      [AGENT, refFor(2)],
      ['codex', refFor(3)],
      [AGENT, refFor(4)],
      [AGENT, refFor(5)],
      [AGENT, refFor(6)],
      [AGENT, copyRef],
    ];
    if (process.platform !== 'win32') {
      // A link in the transcript's own place (Windows needs a privilege to make one).
      await l.add(8, three(8));
      const path = l.w.transcriptPath(refFor(8));
      renameSync(path, `${path}.real`);
      symlinkSync(`${path}.real`, path);
      cases.push([AGENT, refFor(8)]);
    }
    for (const [agent, ref] of cases) {
      const reply = await l.page(agent, ref);
      expect(reply.status, ref).toBe(404);
      expect(reply.body, ref).toEqual({
        error: { code: 'not_found', message: 'No such conversation' },
      });
    }
    // A request with the subagent field is 400, as are bad path parts.
    await l.add(9, three(9));
    expect((await l.page(AGENT, refFor(9), 'agent=ab12')).status).toBe(400);
    expect((await l.page('Bad', refFor(9))).status).toBe(400);
    expect((await l.page(AGENT, 'r'.repeat(129))).status).toBe(400);
    expect((await l.page(AGENT, refFor(9), 'before=a&after=b')).status).toBe(400);
    expect((await l.page(AGENT, refFor(9))).status).toBe(200);
  });

  it('answers 503, not 404, for a passing fault while locating', async () => {
    const l = setup();
    await l.add(1, three(1));
    l.sourceFs.fs = {
      ...nodeSourceFs,
      realpath: (async () => {
        throw Object.assign(new Error('injected'), { code: 'EMFILE' });
      }) as unknown as SourceFs['realpath'],
    };
    const reply = await l.page(AGENT, refFor(1));
    expect(reply.status).toBe(503);
    expect(code(reply.body)).toBe('history_busy');
  });

  it('ends cleanly when the profile is deleted during a page, and the folder moves', async () => {
    const l = setup();
    await l.add(1, three(1));
    let reached!: () => void;
    const at = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    l.sourceFs.fs = {
      ...nodeSourceFs,
      lstat: (async (...args: Parameters<SourceFs['lstat']>) => {
        reached();
        await gate;
        return nodeSourceFs.lstat(...args);
      }) as SourceFs['lstat'],
    };
    const pending = l.page(AGENT, refFor(1));
    await at;
    let searchEnding!: () => void;
    const searchEnded = new Promise<void>((resolve) => (searchEnding = resolve));
    const deletion = profileDeletionHistory({
      profilesDir: l.w.profilesDir,
      removals: { countConversations: () => 0 },
      historyArchive: l.archive,
      historyIndex: l.index,
      historySearch: {
        end: (profile) => {
          const ended = l.search.end(profile);
          searchEnding();
          return ended;
        },
      },
    });
    let ended = false;
    const ending = deletion.end(l.w.profile).then((done) => {
      ended = true;
      return done;
    });
    // The deletion reached the search's end, which has stopped the page but
    // must wait for it: the page is still in flight, held at its file read.
    await searchEnded;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(l.search.inspectLinks().links).toBe(1);
    expect(ended).toBe(false);
    release();
    expect((await pending).status).toBe(200);
    const done = await ending;
    expect((await l.page(AGENT, refFor(1))).status).toBe(503);
    const moved = `${l.w.profilesDir}-moved`;
    renameSync(l.w.profilesDir, moved);
    renameSync(moved, l.w.profilesDir);
    done();
  });
});
