/**
 * The agent history routes (application 28.83, memory and history M12b).
 * The guards, codes, reply header and probe run against a real M12a grant
 * store and a stub search service. The searches and context reads run over
 * the real index service, its builder, the real worker and a real index of
 * synthetic transcripts and a synthetic Claude app export, as the link
 * routes' own tests do. No log line or error reply may carry a token, a
 * reply key or a marker planted in a ref, a title or a text.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_HISTORY_ERRORS,
  AGENT_HISTORY_LIMITS,
  AGENT_HISTORY_REPLY_HEADER,
  agentHistoryContextResponseSchema,
  agentHistorySearchResponseSchema,
  formatHistoryLink,
  parseHistoryLink,
  type AgentHistoryErrorCode,
} from '@puddle/shared';
import { CHAT_TRANSCRIPT_AGENTS } from '../../src/agents/chat-transcripts.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import type { AgentConversation } from '../../src/db/stores/conversations.js';
import { ApiError } from '../../src/http/errors.js';
import { agentHistoryRoutes } from '../../src/http/routes/agent-history.js';
import { historySearchRoutes } from '../../src/http/routes/history/search.js';
import { HistoryArchive } from '../../src/history/archive/service.js';
import { AgentLinkGone } from '../../src/history/agent/errors.js';
import { AgentHistoryLimited, AgentRequestLimits } from '../../src/history/agent/limits.js';
import { agentSearchReply } from '../../src/history/agent/search-reply.js';
import { HistoryError } from '../../src/history/errors.js';
import type { IndexClock } from '../../src/history/index/builder.js';
import { HistoryIndexService } from '../../src/history/index/service.js';
import { HistoryResolver } from '../../src/history/resolve.js';
import { HistorySearch } from '../../src/history/search-service.js';
import { indexArchiveSourcesContract } from '../../src/history/worker/tasks/index-contracts.js';
import { RuntimeProgrammeTurns } from '../../src/runtime/controller/programme-turns.js';
import type { RuntimeTurnCaller } from '../../src/runtime/controller/turns/caller.js';
import type { HistoryGrant } from '../../src/security/history-grants.js';
import {
  TranscriptService,
  TranscriptServiceError,
} from '../../src/sessions/transcript/service.js';
import { uuidFor } from '../helpers/claude-export.js';
import { ClaudeTranscriptBuilder, textBlock } from '../helpers/claude-transcript.js';
import { archiveWorld, chat, NOW, type ArchiveWorld } from '../helpers/history-archive.js';
import { grantWorld, type GrantWorld } from '../helpers/history-grants.js';
import { AGENT, indexWorld, type IndexWorld } from '../helpers/history-index.js';
import { testIndexExecContract } from '../helpers/history-index-tasks.js';
import { historyWorkerHarness, manualClock } from '../helpers/history-worker.js';
import { expectLoopDelayGate, gateLoopDelay } from '../helpers/loop-delay.js';

const harness = historyWorkerHarness();
const PORT = 41_234;
const HOST = `127.0.0.1:${String(PORT)}`;
const refFor = (n: number) => `REFMARK-${String(n).padStart(4, '0')}`;
const recordFor = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const logged: string[] = [];
/** Error replies: never a marker, a token or a reply key. */
const errors: string[] = [];
const cleanups: Array<() => unknown> = [];
const worlds: GrantWorld[] = [];
beforeEach(() => {
  logged.length = 0;
  errors.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of cleanups.splice(0).reverse()) await step();
  const secrets = worlds.flatMap((world) => [...world.secrets]);
  for (const world of worlds.splice(0)) await world.dispose();
  const leaks = [...logged, ...errors].filter(
    (text) =>
      /REFMARK|TITLEMARK|TEXTMARK|EXCERPTMARK|puddle:\/\/|10000000-0000|needle/.test(text) ||
      secrets.some((secret) => text.includes(secret)),
  );
  expect(leaks).toEqual([]);
});

function grants(): GrantWorld {
  const world = grantWorld(PORT);
  worlds.push(world);
  return world;
}

interface Reply {
  status: number;
  text: string;
  body: unknown;
  header: string | null;
  retryAfter: string | null;
  cache: string | null;
}

async function send(app: Hono, path: string, headers: Record<string, string>, method = 'GET') {
  const response = await app.request(path, { method, headers });
  const text = await response.text();
  if (response.status !== 200) errors.push(text);
  return {
    status: response.status,
    text,
    body: JSON.parse(text) as unknown,
    header: response.headers.get(AGENT_HISTORY_REPLY_HEADER),
    retryAfter: response.headers.get('retry-after'),
    cache: response.headers.get('cache-control'),
  } satisfies Reply;
}

const code = (reply: Reply) => (reply.body as { error: { code: string } }).error.code;

const EMPTY_SEARCH = {
  v: 1,
  conversations: [],
  coverage: { known: 0, searched: 0, building: false },
  incomplete: false,
  trimmed: false,
};
const EMPTY_CONTEXT = {
  v: 1,
  source: 'chat',
  title: null,
  title_cut: false,
  messages: [],
  more_before: false,
  more_after: false,
  left_out: 0,
  trimmed: false,
};

/** The routes alone, over a real grant store and a stub search service. */
function stub(
  over: {
    store?: Pick<GrantWorld['grants'], 'lookup' | 'isCurrent' | 'port'>;
    search?: () => Promise<unknown>;
    context?: () => Promise<unknown>;
    admit?: () => void;
  } = {},
) {
  const world = grants();
  let now = 1_000_000;
  const limits = new AgentRequestLimits(() => now);
  const calls = { admit: 0, search: 0, context: 0, enter: 0, lookup: 0 };
  let held = false;
  const store = over.store ?? world.grants;
  const app = new Hono();
  app.route(
    '/agent-history',
    agentHistoryRoutes({
      grants: {
        lookup: (token) => {
          calls.lookup += 1;
          return store.lookup(token);
        },
        isCurrent: (grant) => store.isCurrent(grant),
        port: () => store.port(),
      },
      admission: {
        enter: () => {
          calls.enter += 1;
          if (held) throw new ApiError(503, 'host_maintenance', 'held');
          return () => undefined;
        },
      },
      historySearch: {
        agentAdmit: (profile, runtime) => {
          calls.admit += 1;
          over.admit?.();
          return limits.admit(profile, runtime);
        },
        agentSearch: () => {
          calls.search += 1;
          return (over.search?.() ?? Promise.resolve(EMPTY_SEARCH)) as never;
        },
        agentContext: () => {
          calls.context += 1;
          return (over.context?.() ?? Promise.resolve(EMPTY_CONTEXT)) as never;
        },
      },
    }),
  );
  return {
    world,
    app,
    calls,
    hold: (value: boolean) => (held = value),
    advance: (ms: number) => (now += ms),
    get: (path: string, headers: Record<string, string> = {}, method = 'GET') =>
      send(app, path, { host: HOST, ...headers }, method),
  };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const SEARCH = '/agent-history/search?q=needle';
const CONTEXT_LINK = formatHistoryLink({
  kind: 'chat',
  profile: 'aaaaaaaaaa',
  agent: 'claude-code',
  ref: 'ref',
  message: recordFor(1),
});

describe('the agent history guards (M12b)', () => {
  it('accepts only the loopback names with the daemon port', async () => {
    const s = stub();
    const { token } = await s.world.runtime('aaaaaaaaaa');
    for (const host of [
      `127.0.0.1:${String(PORT)}`,
      `localhost:${String(PORT)}`,
      `[::1]:${String(PORT)}`,
    ])
      expect((await s.get(SEARCH, { host, ...bearer(token) })).status, host).toBe(200);
    for (const host of ['127.0.0.1', 'localhost:7434', `example.com:${String(PORT)}`, `[::1]`]) {
      const reply = await s.get(SEARCH, { host, ...bearer(token) });
      expect([reply.status, code(reply), reply.header], host).toEqual([
        403,
        'forbidden_host',
        null,
      ]);
    }
    const none = await send(s.app, SEARCH, bearer(token));
    expect([none.status, code(none)]).toEqual([403, 'forbidden_host']);
  });

  it('refuses every Origin before any token lookup', async () => {
    const s = stub();
    const { token } = await s.world.runtime('aaaaaaaaaa');
    for (const origin of ['null', '', `http://localhost:${String(PORT)}`, 'https://example.com']) {
      const reply = await s.get(SEARCH, { origin, ...bearer(token) });
      expect([reply.status, code(reply), reply.header], origin).toEqual([
        403,
        'forbidden_origin',
        null,
      ]);
    }
    expect(s.calls.lookup).toBe(0);
    expect(s.calls.search).toBe(0);
  });

  it('gives the same 401 body for no header, another scheme, an unknown, revoked or query token', async () => {
    const s = stub();
    const live = await s.world.runtime('aaaaaaaaaa');
    const gone = await s.world.runtime('aaaaaaaaaa');
    s.world.grants.retired(gone.id);
    await s.world.grants.settled();
    const replies = [
      await s.get(SEARCH),
      await s.get(SEARCH, { authorization: `Basic ${live.token}` }),
      await s.get(SEARCH, { authorization: live.token }),
      await s.get(SEARCH, bearer(`ph_${'0'.repeat(64)}`)),
      await s.get(SEARCH, bearer(live.reply)),
      await s.get(SEARCH, bearer(gone.token)),
      await s.get(`${SEARCH}&token=${live.token}`),
    ];
    for (const reply of replies) {
      expect(reply.status).toBe(401);
      expect(reply.text).toBe(replies[0]!.text);
      expect(reply.header).toBeNull();
      expect(reply.cache).toBe('no-store');
    }
    expect(code(replies[0]!)).toBe('history_grant_refused');
    expect(s.calls.search).toBe(0);
  });

  it('drops a reply whose grant was revoked while it ran, with the same 401 body', async () => {
    let finish!: (value: unknown) => void;
    let reached!: () => void;
    const started = new Promise<void>((resolve) => (reached = resolve));
    const s = stub({
      search: () =>
        new Promise((resolve) => {
          finish = resolve;
          reached();
        }),
    });
    const { id, token } = await s.world.runtime('aaaaaaaaaa');
    const refused = await s.get(SEARCH);
    const pending = s.get(SEARCH, bearer(token));
    await started;
    s.world.grants.retired(id);
    await s.world.grants.settled();
    finish({
      ...EMPTY_SEARCH,
      conversations: [
        {
          source: 'chat',
          title: null,
          title_cut: false,
          updated: null,
          hits: [{ role: 'user', at: null, excerpt: 'EXCERPTMARK', link: null }],
        },
      ],
    });
    const reply = await pending;
    expect(reply.status).toBe(401);
    expect(reply.text).toBe(refused.text);
    expect(reply.header).toBeNull();
  });

  it('answers 404 for other methods and paths, and 400 for repeated, unknown or bad keys', async () => {
    const s = stub();
    const { token, reply: key } = await s.world.runtime('aaaaaaaaaa');
    for (const [path, method] of [
      [SEARCH, 'POST'],
      ['/agent-history', 'GET'],
      ['/agent-history/', 'GET'],
      ['/agent-history/other', 'GET'],
      ['/agent-history/search/more', 'GET'],
    ] as const) {
      const reply = await s.get(path, bearer(token), method);
      expect([reply.status, code(reply), reply.header], `${method} ${path}`).toEqual([
        404,
        'not_found',
        null,
      ]);
    }
    for (const query of [
      'q=ab&q=cd',
      'q=ab&scope=all',
      'q=ab&limit=0',
      'q=ab&limit=11',
      'q=ab&limit=1e1',
      'q=ab&client=x',
    ]) {
      const reply = await s.get(`/agent-history/search?${query}`, bearer(token));
      expect([reply.status, code(reply), reply.header], query).toEqual([400, 'invalid_query', key]);
    }
    for (const query of [
      'link=x',
      `link=${encodeURIComponent(CONTEXT_LINK)}&before=11`,
      `link=${encodeURIComponent(CONTEXT_LINK)}&before=10&after=10`,
      `link=${encodeURIComponent('p'.repeat(2_049))}`,
      `link=${encodeURIComponent(CONTEXT_LINK)}&link=${encodeURIComponent(CONTEXT_LINK)}`,
      `link=${encodeURIComponent(CONTEXT_LINK)}&q=ab`,
    ]) {
      const reply = await s.get(`/agent-history/context?${query}`, bearer(token));
      expect([reply.status, code(reply), reply.header]).toEqual([400, 'invalid_query', key]);
    }
    expect(s.calls.admit + s.calls.search + s.calls.context + s.calls.enter).toBe(0);
  });

  it('answers 503 while admission is held and 429 with Retry-After when limited', async () => {
    const s = stub({
      admit: () => {
        if (limited) throw new AgentHistoryLimited(7);
      },
    });
    let limited = false;
    const { token, reply: key } = await s.world.runtime('aaaaaaaaaa');
    s.hold(true);
    const held = await s.get(SEARCH, bearer(token));
    expect([held.status, code(held), held.header]).toEqual([503, 'host_maintenance', key]);
    s.hold(false);
    limited = true;
    const refused = await s.get(SEARCH, bearer(token));
    expect([refused.status, code(refused), refused.header, refused.retryAfter]).toEqual([
      429,
      'history_agent_limited',
      key,
      '7',
    ]);
  });
});

describe('the agent history codes and the reply header (M12b)', () => {
  const thrown: Array<[AgentHistoryErrorCode, () => unknown]> = [
    ['history_query_empty', () => new HistoryError('history_query_empty')],
    ['history_link_gone', () => new AgentLinkGone()],
    ['history_busy', () => new HistoryError('history_busy')],
    ['history_busy', () => new TranscriptServiceError('transcript_busy')],
    ['history_busy', () => new TranscriptServiceError('transcript_cursor_stale')],
    // A withdrawal while the client is still connected.
    ['history_busy', () => new HistoryError('history_worker_cancelled')],
    ['history_slow', () => new HistoryError('history_slow')],
    ['history_unavailable', () => new HistoryError('history_unavailable')],
    ['history_unavailable', () => new HistoryError('history_archive_changed')],
    ['host_maintenance', () => new HistoryError('history_worker_draining')],
    ['internal', () => new Error('EXCERPTMARK in a message')],
  ];

  it.each(thrown)('answers %s with the reply key', async (expected, error) => {
    const s = stub({ search: () => Promise.reject(error()) });
    const { token, reply: key } = await s.world.runtime('aaaaaaaaaa');
    const reply = await s.get(SEARCH, bearer(token));
    expect([reply.status, code(reply), reply.header, reply.cache]).toEqual([
      AGENT_HISTORY_ERRORS[expected].status,
      expected,
      key,
      'no-store',
    ]);
    expect(reply.body).toEqual({
      v: 1,
      error: { code: expected, message: AGENT_HISTORY_ERRORS[expected].message },
    });
    expect(Buffer.byteLength(reply.text)).toBeLessThan(400);
    if (expected === 'internal') expect(logged).toEqual(['agent-history: unexpected Error']);
    else expect(logged).toEqual([]);
  });

  it('answers a search and a context call with the reply key, and every refusal without', async () => {
    const s = stub();
    const { token, reply: key } = await s.world.runtime('aaaaaaaaaa');
    const found = await s.get(SEARCH, bearer(token));
    expect([found.status, found.header, found.cache]).toEqual([200, key, 'no-store']);
    expect(found.body).toEqual(EMPTY_SEARCH);
    const context = await s.get(
      `/agent-history/context?link=${encodeURIComponent(CONTEXT_LINK)}`,
      bearer(token),
    );
    expect([context.status, context.header]).toEqual([200, key]);
    expect(context.body).toEqual(EMPTY_CONTEXT);
  });

  it('sends no body and no reply key to a client that left', async () => {
    let fail!: (error: unknown) => void;
    let reached!: () => void;
    const started = new Promise<void>((resolve) => (reached = resolve));
    const s = stub({
      search: () =>
        new Promise((_, reject) => {
          fail = reject;
          reached();
        }),
    });
    const { token } = await s.world.runtime('aaaaaaaaaa');
    const controller = new AbortController();
    const pending = s.app.request(SEARCH, {
      headers: { host: HOST, ...bearer(token) },
      signal: controller.signal,
    });
    await started;
    controller.abort();
    fail(new HistoryError('history_worker_cancelled'));
    const response = await pending;
    expect(response.status).toBe(499);
    expect(await response.text()).toBe('');
    expect(response.headers.get(AGENT_HISTORY_REPLY_HEADER)).toBeNull();
    expect(logged).toEqual([]);
  });

  it('keeps an interactive runtime’s grant through a programme ask (security review 2)', async () => {
    const s = stub();
    const runtime = await s.world.runtime('aaaaaaaaaa');
    const before = s.world.grants.lookup(runtime.token);
    expect(before).not.toBeNull();
    // An eligible interactive runtime, live and bound, with a stand-in owner connection.
    const binding = s.world.binding(runtime.id)!;
    const placement = { session_id: binding.active_session_id, segment_id: randomUUID() };
    const state = {
      protocol: { major: 1, minor: 0 },
      agent: { native_sync: 'full', control_ready: true, agent_session_ref: 'native-ref' },
      binding: placement,
      turn: null,
    };
    const sent: string[] = [];
    const client = {
      state,
      request: (message: { t: string }) => {
        sent.push(message.t);
        return Promise.resolve(message.t === 'inspect' ? { t: 'state', state } : { t: 'ok' });
      },
    };
    const turns = new RuntimeProgrammeTurns(
      {
        get: (id: string) => s.world.binding(id) ?? null,
        ownerOf: () => null,
        placementBinding: () => placement,
      } as never,
      { get: (id: string) => (id === runtime.id ? client : undefined) } as never,
      { pendingIds: () => [] } as never,
      {} as never,
      () => true,
    );
    const caller: RuntimeTurnCaller = {
      check: () => undefined,
      reserve: () => 1,
      read: () => ({ status: 'completed', reply: 'done' }) as never,
      checkCancellation: () => undefined,
      releaseUnused: () => undefined,
    };
    const answer = await turns.askFor(
      runtime.id,
      caller,
      'a programme prompt',
      new AbortController().signal,
    );
    expect(answer).toBe('done');
    expect(sent).toEqual(['inspect', 'start-turn']);
    // The ask neither rotated nor revoked the runtime's grant.
    const after = s.world.grants.lookup(runtime.token);
    expect(after).toEqual(before);
    expect(s.world.grants.isCurrent(after!)).toBe(true);
    const reply = await s.get('/agent-history/search?q=ab', bearer(runtime.token));
    expect([reply.status, reply.header]).toEqual([200, runtime.reply]);
  });

  it('answers each token of a rotation with its own reply key (T15)', async () => {
    const world = grants();
    const old: HistoryGrant = {
      profileId: 'aaaaaaaaaa',
      runtimeId: 'r1',
      generation: 1,
      reply: `phr_${'1'.repeat(64)}`,
    };
    const fresh: HistoryGrant = { ...old, generation: 2, reply: `phr_${'2'.repeat(64)}` };
    world.secrets.push(old.reply, fresh.reply);
    const tokens = new Map([
      [`ph_${'a'.repeat(64)}`, old],
      [`ph_${'b'.repeat(64)}`, fresh],
    ]);
    const s = stub({
      store: {
        lookup: (token) => tokens.get(token) ?? null,
        isCurrent: () => true,
        port: () => PORT,
      },
    });
    expect((await s.get(SEARCH, bearer(`ph_${'a'.repeat(64)}`))).header).toBe(old.reply);
    expect((await s.get(SEARCH, bearer(`ph_${'b'.repeat(64)}`))).header).toBe(fresh.reply);
  });

  it('answers the probe 400 with the reply key, before admission, limits or work (T28)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const s = stub({ search: () => gate.then(() => EMPTY_SEARCH) });
    const { token, reply: key } = await s.world.runtime('aaaaaaaaaa');
    for (let i = 0; i < 31; i += 1) {
      const probe = await s.get('/agent-history/search', bearer(token));
      expect([probe.status, code(probe), probe.header, probe.cache]).toEqual([
        400,
        'invalid_query',
        key,
        'no-store',
      ]);
      expect((probe.body as { v: number }).v).toBe(1);
    }
    expect(s.calls).toMatchObject({ admit: 0, search: 0, enter: 0 });
    // Two searches running fill this grant's running count: a third would answer 429.
    const running = [s.get(SEARCH, bearer(token)), s.get(SEARCH, bearer(token))];
    await vi.waitFor(() => expect(s.calls.search).toBe(2));
    expect((await s.get(SEARCH, bearer(token))).status).toBe(429);
    const probe = await s.get('/agent-history/search', bearer(token));
    expect([probe.status, probe.header]).toEqual([400, key]);
    release();
    for (const reply of await Promise.all(running)) expect(reply.status).toBe(200);
  });
});

describe('agent search replies (M12b)', () => {
  const profile = 'aaaaaaaaaa';
  const coverage = { known: 3, caught_up: 2, parked: 0, building: true, stopped: null };

  it('stays under 64 KiB with ten long CJK titles and snippets', () => {
    const reply = agentSearchReply(
      profile,
      {
        conversations: Array.from({ length: 10 }, (_, n) => ({
          source: {
            kind: 'chat' as const,
            key: String(n + 1),
            agent: AGENT,
            ref: `ref-${String(n)}`,
            title: '漢'.repeat(1_000),
            updated: null,
          },
          hits: Array.from({ length: 3 }, () => ({
            role: 'assistant' as const,
            at: null,
            snippet: '字'.repeat(300),
            marks: [],
            target: { kind: 'chat' as const, cursor: 'c', record: recordFor(1) },
          })),
        })),
        counts: { waiting: 1, parked: 0, known: 3 },
        cut: false,
        partial: true,
        reset: false,
      },
      coverage,
    );
    expect(reply.trimmed).toBe(false);
    expect(reply.incomplete).toBe(true);
    expect(reply.coverage).toEqual({ known: 3, searched: 2, building: true });
    expect(reply.conversations[0]!.title).toHaveLength(200);
    expect(reply.conversations[0]!.title_cut).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThan(AGENT_HISTORY_LIMITS.replyBytes);
    for (const hit of reply.conversations.flatMap((c) => c.hits))
      expect(parseHistoryLink(hit.link!)).not.toBeNull();
  });

  it('drops whole hits from the end when escaped control characters pass the bound', () => {
    const reply = agentSearchReply(
      profile,
      {
        conversations: Array.from({ length: 10 }, (_, n) => ({
          source: {
            kind: 'archive' as const,
            key: uuidFor(n + 1),
            agent: null,
            ref: null,
            title: '\u0002'.repeat(1_000),
            updated: null,
          },
          hits: Array.from({ length: 3 }, (_, i) => ({
            role: 'user' as const,
            at: null,
            snippet: '\u0001'.repeat(300),
            marks: [],
            target: { kind: 'archive' as const, message: i === 0 ? null : i },
          })),
        })),
        counts: { waiting: 0, parked: 0, known: 10 },
        cut: false,
        partial: false,
        reset: false,
      },
      coverage,
    );
    expect(reply.trimmed).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(
      AGENT_HISTORY_LIMITS.replyBytes,
    );
    for (const conversation of reply.conversations)
      for (const hit of conversation.hits) expect(hit.excerpt).toHaveLength(300);
    // An archive hit with no message links the chat itself, with no `m`.
    const links = reply.conversations[0]!.hits.map((hit) => hit.link);
    expect(links[0]).toBe(
      formatHistoryLink({ kind: 'archive', profile, uuid: uuidFor(1), message: null }),
    );
    expect(links[1]).toBe(
      formatHistoryLink({ kind: 'archive', profile, uuid: uuidFor(1), message: 1 }),
    );
  });

  it('gives a chat hit no link when its record, agent or ref is missing', () => {
    const reply = agentSearchReply(
      profile,
      {
        conversations: [
          {
            source: {
              kind: 'chat',
              key: '1',
              agent: AGENT,
              ref: 'ref',
              title: null,
              updated: null,
            },
            hits: [
              {
                role: 'user',
                at: null,
                snippet: 'a',
                marks: [],
                target: { kind: 'chat', cursor: 'c', record: null },
              },
            ],
          },
          {
            source: { kind: 'chat', key: '2', agent: null, ref: null, title: null, updated: null },
            hits: [
              {
                role: 'user',
                at: null,
                snippet: 'b',
                marks: [],
                target: { kind: 'chat', cursor: 'c', record: recordFor(1) },
              },
            ],
          },
        ],
        counts: { waiting: 0, parked: 0, known: 2 },
        cut: false,
        partial: false,
        reset: false,
      },
      coverage,
    );
    expect(reply.conversations.map((c) => c.hits[0]!.link)).toEqual([null, null]);
  });
});

/** A clock the index service's windows run on. */
function indexClock(): IndexClock & { advance(ms: number): void } {
  let now = Date.UTC(2026, 11, 18, 12);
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
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
  };
}

interface Real {
  w: IndexWorld;
  a: ArchiveWorld;
  g: GrantWorld;
  index: HistoryIndexService;
  /** The index service's clock: windows and repasses run on it. */
  clock: ReturnType<typeof indexClock>;
  rows: AgentConversation[];
  app: Hono;
  add(n: number, builder: ClaudeTranscriptBuilder): Promise<void>;
  indexAll(): Promise<void>;
  agent(path: string, token: string): Promise<Reply>;
  owner(query: string): Promise<{ status: number; body: unknown }>;
}

function real(): Real {
  const pool = harness.pool({ clock: manualClock() });
  const a = archiveWorld();
  cleanups.push(() => a.dispose());
  const w = indexWorld(pool, { profilesDir: a.profilesDir });
  cleanups.push(() => w.dispose());
  const g = grantWorld(PORT);
  worlds.push(g);
  const rows: AgentConversation[] = [];
  const catalogue = {
    conversations: {
      indexPage: (profile: string, after: number, limit: number) =>
        rows.filter((row) => row.profile_id === profile && row.id > after).slice(0, limit),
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
  const clock = indexClock();
  const index = new HistoryIndexService({
    profilesDir: w.profilesDir,
    workers: pool,
    catalogue,
    recent: () => [],
    profileExists: (id) => id === w.profile,
    clock,
  });
  const archive = new HistoryArchive({ profilesDir: w.profilesDir, workers: pool });
  const transcripts = new TranscriptService({
    sessions: {
      get: (id) => {
        throw ApiError.notFound('session', id);
      },
    },
    accounts: { get: () => ({ config_dir: w.configDir, label: 'one' }) },
    adapters: { has: (id) => id === claudeCode.id, get: () => claudeCode },
    events: { listTypes: () => [] },
    profilesDir: w.profilesDir,
  });
  const linked = () => new Map<number, { project: string; session: string }>();
  const search = new HistorySearch({
    profilesDir: w.profilesDir,
    workers: pool,
    index,
    sessions: { linkedPlacements: linked, projectConversations: () => [] },
    links: {
      resolver: new HistoryResolver({
        profilesDir: w.profilesDir,
        workers: pool,
        index,
        conversations,
        rules: catalogue,
        sessions: { linkedPlacements: linked },
        archive,
      }),
      conversations,
      catalogue,
      transcripts,
      archive,
    },
    agentConversation: (runtime) => g.binding(runtime)?.conversation_id ?? null,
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
  app.route('/agent-history', agentHistoryRoutes({ grants: g.grants, historySearch: search }));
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
          throw ApiError.notFound('project', id);
        },
      },
      historySearch: search,
    }),
  );
  let stamp = 0;
  return {
    w,
    a,
    g,
    index,
    clock,
    rows,
    app,
    async add(n, builder) {
      await w.write(refFor(n), builder);
      rows.push({
        id: n,
        profile_id: w.profile,
        agent_type: AGENT,
        agent_session_ref: refFor(n),
        native_cwd: join(w.top, 'work', `project-${String(n)}`),
        native_title: `title ${String(n)} TITLEMARK`,
        parent_conversation_id: null,
        preferred_account_id: 1,
        native_created_at: null,
        native_updated_at: new Date(Date.UTC(2026, 0, 1) + ++stamp * 1000).toISOString(),
        last_seen_at: '2026-01-01T00:00:00.000Z',
        missing_scan_count: 0,
        missing: false,
      });
    },
    async indexAll() {
      await w.sources(
        rows.map((row) => ({
          id: row.id,
          ref: row.agent_session_ref,
          title: null,
          updated: row.native_updated_at,
        })),
      );
      await w.run(indexArchiveSourcesContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        now: NOW,
        after: null,
      });
      await w.catchUpAll(rows.length * 4 + 16);
    },
    agent: (path, token) => send(app, path, { host: HOST, ...bearer(token) }),
    async owner(query) {
      const response = await app.request(
        `http://localhost/api/profiles/${w.profile}/history/search?${query}`,
      );
      return { status: response.status, body: (await response.json()) as unknown };
    },
  };
}

/** A conversation of five turns, the third question holding `word`. */
function five(n: number, word: string): ClaudeTranscriptBuilder {
  const builder = new ClaudeTranscriptBuilder(refFor(n));
  builder.user(`opening question TEXTMARK ${String(n)}`, { uuid: recordFor(n * 100 + 1) });
  builder.assistant([textBlock(`first answer ${String(n)}`)], { uuid: recordFor(n * 100 + 2) });
  builder.user(`the ${word} question ${String(n)}`, { uuid: recordFor(n * 100 + 3) });
  builder.assistant([textBlock(`second answer ${String(n)}`)], { uuid: recordFor(n * 100 + 4) });
  builder.user(`closing question ${String(n)}`, { uuid: recordFor(n * 100 + 5) });
  return builder;
}

const contextPath = (link: string, extra = '') =>
  `/agent-history/context?link=${encodeURIComponent(link)}${extra}`;

describe('agent searches and context reads over a real index (M12b)', () => {
  it('searches every source with links the grammar accepts, never the caller’s own conversation', async () => {
    const l = real();
    for (const n of [1, 2, 3]) await l.add(n, five(n, 'needle'));
    await l.a.importExport({
      conversations: [chat(1, { messages: 4, text: (i) => `needle archived ${String(i)}` })],
    });
    await l.indexAll();
    // Conversation 3's matching record has no uuid in the index.
    await l.w.run(testIndexExecContract, {
      profilesDir: l.w.profilesDir,
      profile: l.w.profile,
      sql: `UPDATE messages SET record_uuid = NULL WHERE record_uuid = '${recordFor(303)}'`,
    });
    const { id, token } = await l.g.runtime(l.w.profile, { conversation: 1 });
    void id;
    const reply = await l.agent('/agent-history/search?q=needle', token);
    expect(reply.status).toBe(200);
    const body = agentHistorySearchResponseSchema.parse(reply.body);
    expect(body.v).toBe(1);
    expect(reply.text).not.toMatch(/session|project|cursor|"ref"|account/);
    const chats = body.conversations.filter((c) => c.source === 'chat');
    const links = chats.flatMap((c) => c.hits.map((hit) => hit.link));
    // Conversation 1 is the caller's own: left out. Conversation 3's hit has no link.
    expect(links).toContain(null);
    const parsed = links.filter((link): link is string => link !== null).map(parseHistoryLink);
    expect(parsed).toEqual([
      { kind: 'chat', profile: l.w.profile, agent: AGENT, ref: refFor(2), message: recordFor(203) },
    ]);
    expect(reply.text).not.toContain(refFor(1));
    const archived = body.conversations.find((c) => c.source === 'archive')!;
    for (const hit of archived.hits) {
      const link = parseHistoryLink(hit.link!);
      expect(link).toMatchObject({ kind: 'archive', uuid: uuidFor(1) });
    }
    // A context call on its own conversation's link is answered.
    const own = await l.agent(
      contextPath(
        formatHistoryLink({
          kind: 'chat',
          profile: l.w.profile,
          agent: AGENT,
          ref: refFor(1),
          message: recordFor(103),
        }),
      ),
      token,
    );
    expect(own.status).toBe(200);
  });

  it('finds a note written after the last pass once a minute has gone, and counts without the caller’s chat (F1)', async () => {
    const l = real();
    for (const n of [1, 2, 3]) await l.add(n, five(n, 'needle'));
    await l.indexAll();
    const { token } = await l.g.runtime(l.w.profile, { conversation: 1 });
    const search = async (q: string) => {
      const reply = await l.agent(`/agent-history/search?q=${q}`, token);
      expect(reply.status).toBe(200);
      return agentHistorySearchResponseSchema.parse(reply.body);
    };
    // The window's first pass is waited for, and the caller's own chat is not counted.
    expect((await search('needle')).coverage).toEqual({ known: 2, searched: 2, building: false });
    // A note written since, in another chat, and a line in the caller's own.
    const later = (n: number, line: string) => {
      const builder = five(n, 'needle');
      builder.user(line, { uuid: recordFor(n * 100 + 6) });
      return builder;
    };
    await l.w.write(refFor(2), later(2, 'the kumquat note'));
    await l.w.write(refFor(1), later(1, 'one more line'));
    for (const row of l.rows.filter((r) => r.id === 1 || r.id === 2))
      row.native_updated_at = new Date(Date.UTC(2026, 0, 2) + row.id * 1000).toISOString();
    // Inside the minute after the last pass began, nothing new is read (S9's limit).
    l.clock.advance(30_000);
    expect((await search('kumquat')).conversations).toEqual([]);
    // A minute after it, an agent demand starts a pass and the search waits for it.
    l.clock.advance(30_000);
    const found = await search('kumquat');
    expect(found.conversations.map((c) => c.source)).toEqual(['chat']);
    expect(parseHistoryLink(found.conversations[0]!.hits[0]!.link!)).toMatchObject({
      ref: refFor(2),
    });
    expect(found.coverage).toEqual({ known: 2, searched: 2, building: false });
  });

  it('marks the linked message and gives its neighbours, and one 404 body for every link it cannot read', async () => {
    const l = real();
    for (const n of [1, 2]) await l.add(n, five(n, 'needle'));
    await l.a.importExport({ conversations: [chat(1, { messages: 4 })] });
    await l.indexAll();
    const { token } = await l.g.runtime(l.w.profile);
    const link = formatHistoryLink({
      kind: 'chat',
      profile: l.w.profile,
      agent: AGENT,
      ref: refFor(2),
      message: recordFor(203),
    });
    const reply = await l.agent(contextPath(link, '&before=1&after=1'), token);
    expect(reply.status).toBe(200);
    const body = agentHistoryContextResponseSchema.parse(reply.body);
    expect(body.messages.map((m) => [m.role, m.text, m.hit])).toEqual([
      ['assistant', 'first answer 2', false],
      ['user', 'the needle question 2', true],
      ['assistant', 'second answer 2', false],
    ]);
    expect(body).toMatchObject({
      source: 'chat',
      more_before: true,
      more_after: true,
      title_cut: false,
    });
    const archive = await l.agent(
      contextPath(
        formatHistoryLink({ kind: 'archive', profile: l.w.profile, uuid: uuidFor(1), message: 2 }),
      ),
      token,
    );
    expect(archive.status).toBe(200);
    expect(
      agentHistoryContextResponseSchema.parse(archive.body).messages.find((m) => m.hit)?.role,
    ).toBe('assistant');
    const gone = [
      await l.agent(contextPath(link.replace(l.w.profile, 'ffffffffff')), token),
      await l.agent(
        contextPath(
          formatHistoryLink({
            kind: 'chat',
            profile: l.w.profile,
            agent: AGENT,
            ref: refFor(9),
            message: recordFor(1),
          }),
        ),
        token,
      ),
      await l.agent(
        contextPath(
          formatHistoryLink({
            kind: 'archive',
            profile: l.w.profile,
            uuid: uuidFor(1),
            message: 9,
          }),
        ),
        token,
      ),
      await l.agent(
        contextPath(
          formatHistoryLink({
            kind: 'archive',
            profile: l.w.profile,
            uuid: uuidFor(5),
            message: 1,
          }),
        ),
        token,
      ),
    ];
    for (const refused of gone) {
      expect(refused.status).toBe(404);
      expect(refused.text).toBe(gone[0]!.text);
    }
    expect(code(gone[0]!)).toBe('history_link_gone');
  });

  it('leaves the owner’s search reply unchanged, with no record', async () => {
    const l = real();
    await l.add(1, five(1, 'needle'));
    await l.indexAll();
    const { token } = await l.g.runtime(l.w.profile);
    // The window's first pass runs once, so both owner replies read the same index.
    await l.owner('q=needle');
    await l.index.settled();
    const before = await l.owner('q=needle');
    expect((await l.agent('/agent-history/search?q=needle', token)).status).toBe(200);
    await l.index.settled();
    const after = await l.owner('q=needle');
    expect(after).toEqual(before);
    expect(JSON.stringify(after.body)).not.toContain('record');
  });

  it('keeps the event loop quiet through thirty agent requests over 64 KiB texts', async (context) => {
    const l = real();
    const builder = new ClaudeTranscriptBuilder(refFor(1));
    for (let i = 1; i <= 40; i += 1)
      builder.user(`needle ${String(i)} ${'w'.repeat(64 * 1024 - 32)}`, {
        uuid: recordFor(100 + i),
      });
    await l.add(1, builder);
    await l.indexAll();
    const { token } = await l.g.runtime(l.w.profile);
    const link = formatHistoryLink({
      kind: 'chat',
      profile: l.w.profile,
      agent: AGENT,
      ref: refFor(1),
      message: recordFor(120),
    });
    const { result, verdict } = await gateLoopDelay(async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 30; i += 1)
        statuses.push(
          (
            await l.agent(
              i % 3 === 0
                ? '/agent-history/search?q=needle'
                : contextPath(link, '&before=9&after=10'),
              token,
            )
          ).status,
        );
      return statuses;
    });
    expect(result).toEqual(Array.from({ length: 30 }, () => 200));
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  });
});
