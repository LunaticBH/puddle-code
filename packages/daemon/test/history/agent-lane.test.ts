/**
 * The agent lane of the search service (memory and history M12b), against a
 * stand-in worker whose start and end each test controls, as the search
 * service's own test does. Proves the order of events: an agent never takes
 * an owner's slot, never runs ahead of an owner request that waits, steps
 * back when one arrives, and every wait ends within its clock.
 */
import type { AgentConversation } from '../../src/db/stores/conversations.js';
import { describe, expect, it } from 'vitest';
import { AGENT_LANE } from '../../src/history/agent/gate.js';
import { AgentHistoryLimited } from '../../src/history/agent/limits.js';
import { HistoryError } from '../../src/history/errors.js';
import type { IndexCoverage } from '../../src/history/index/builder.js';
import { HistorySearch, SEARCH_RUNNING, SEARCH_WAITING } from '../../src/history/search-service.js';
import { manualClock } from '../helpers/history-worker.js';

interface Call {
  contract: string;
  input: { q?: string; exclude?: string[]; hits?: number; scope?: string };
  signal: AbortSignal | undefined;
  start(): void;
  finish(value?: unknown): void;
  started: boolean;
  settled: boolean;
}

const PROFILE = '0123456789';
const RECORD = '1a2b3c4d-0000-4000-8000-000000000001';

function reply(over: Record<string, unknown> = {}) {
  return {
    conversations: [],
    counts: { waiting: 0, parked: 0, known: 4 },
    cut: false,
    partial: false,
    reset: false,
    ...over,
  };
}

const conversation: AgentConversation = {
  id: 7,
  profile_id: PROFILE,
  agent_type: 'claude-code',
  agent_session_ref: 'ref-7',
  native_cwd: '/work/project',
  native_title: 'A chat',
  parent_conversation_id: null,
  preferred_account_id: null,
  native_created_at: null,
  native_updated_at: null,
  last_seen_at: '2026-01-01T00:00:00.000Z',
  missing_scan_count: 0,
  missing: false,
};

function setup(over: { own?: number | null | (() => number | null) } = {}) {
  const calls: Call[] = [];
  const demands: { now: boolean; repass: boolean }[] = [];
  const time = manualClock();
  const events: string[] = [];
  const pageHolds: Array<() => void> = [];
  let holdPages = false;
  const workers = {
    run(
      _profile: string,
      contract: { name: string },
      input: unknown,
      options: { signal?: AbortSignal; onStart?: () => void } = {},
    ) {
      return new Promise((resolve, reject) => {
        const call: Call = {
          contract: contract.name,
          input: input as Call['input'],
          signal: options.signal,
          started: false,
          settled: false,
          start() {
            call.started = true;
            events.push(`start ${call.contract} ${call.input.q ?? ''}`);
            options.onStart?.();
          },
          finish(value = reply()) {
            call.settled = true;
            resolve(value);
          },
        };
        options.signal?.addEventListener('abort', () => {
          if (call.started) return;
          call.settled = true;
          reject(new HistoryError('history_worker_cancelled'));
        });
        calls.push(call);
      });
    },
  };
  const rules = {
    hasTranscript: () => true,
    home: '/home',
    daemonCwd: '/daemon',
    profilesDir: '/profiles',
  };
  const search = new HistorySearch({
    profilesDir: '/profiles',
    workers: workers as never,
    index: {
      demand(_profile, options) {
        demands.push({ now: options?.now ?? false, repass: options?.repass ?? true });
        return true;
      },
      coverage: () =>
        ({
          known: 4,
          caughtUp: 4,
          parked: 0,
          waiting: 0,
          building: false,
          stopped: 'caught_up',
        }) as IndexCoverage,
    },
    sessions: { linkedPlacements: () => new Map(), projectConversations: () => [] },
    links: {
      resolver: {
        resolve: () => Promise.reject(new Error('not used')),
        cursor: async (_profile, _link, signal, { ready }) => {
          events.push('cursor');
          await ready(signal);
          events.push('lookup');
          return { cursor: 'c1', conversation };
        },
      },
      conversations: { getByRef: () => conversation },
      catalogue: {
        ...rules,
        conversations: { indexPage: () => [] },
        accounts: { list: () => [] },
      },
      transcripts: {
        pageForConversation: (_conversation, query, options) => {
          events.push(`page ${options?.lane ?? 'owner'} ${query.before ? 'before' : 'after'}`);
          const page = {
            entries: [],
            older: null,
            newer: 'n',
            pending: false,
            tail: {},
            rebranch: false,
          };
          if (!holdPages) return Promise.resolve(page as never);
          return new Promise((resolve) => pageHolds.push(() => resolve(page as never)));
        },
      },
    },
    agentConversation: () =>
      typeof over.own === 'function' ? over.own() : over.own === undefined ? 7 : over.own,
    clock: time,
    waitMs: 2_000,
    now: () => 1_000_000,
  });
  return {
    search,
    calls,
    demands,
    time,
    events,
    holdPages: () => (holdPages = true),
    releasePages: () => pageHolds.splice(0).forEach((go) => go()),
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof HistoryError ? error.code : String(error)),
  );

const owner = (search: HistorySearch, q = 'owner words') =>
  search.search(PROFILE, { q, scope: 'all', limit: 20 });
const agent = (search: HistorySearch, q = 'agent words') =>
  search.agentSearch(PROFILE, 'runtime-1', { q, limit: 10 });
const chatLink = {
  kind: 'chat' as const,
  profile: PROFILE,
  agent: 'claude-code',
  ref: 'ref-7',
  message: RECORD,
};

describe('the agent lane (M12b)', () => {
  it('cancels a running agent search when an owner search arrives, and the owner starts in its clock', async () => {
    const { search, calls, time } = setup();
    const agentAnswer = code(agent(search));
    await flush();
    expect(calls).toHaveLength(1);
    calls[0]!.start();
    const ownerAnswer = code(owner(search));
    await flush();
    expect(await agentAnswer).toBe('history_busy');
    expect(calls[0]!.signal?.aborted).toBe(true);
    // The owner's search is handed in while the cancelled one ends.
    expect(calls).toHaveLength(2);
    time.advance(1_500);
    calls[1]!.start();
    calls[1]!.finish();
    calls[0]!.finish();
    expect(await ownerAnswer).toBe('ok');
    expect(search.inspectAgents()).toEqual({ slots: 0, waiters: 0, limits: 0 });
  });

  it('withdraws a queued agent search, runs the owner first, then the agent inside its clock', async () => {
    const { search, calls, time, events } = setup();
    const agentAnswer = agent(search);
    await flush();
    expect(calls).toHaveLength(1);
    const ownerAnswer = owner(search);
    await flush();
    // Withdrawn from the worker: its first hand-off was aborted before it started.
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(calls[0]!.settled).toBe(true);
    expect(calls).toHaveLength(2);
    time.advance(500);
    calls[1]!.start();
    await flush();
    // The owner started: the agent is handed in again, behind it.
    expect(calls).toHaveLength(3);
    expect(calls[2]!.contract).toBe('history-index-search');
    calls[1]!.finish();
    time.advance(1_000);
    calls[2]!.start();
    calls[2]!.finish();
    await ownerAnswer;
    expect((await agentAnswer).v).toBe(1);
    expect(events).toEqual([
      'start history-index-search owner words',
      'start history-index-search agent words',
    ]);
    expect(time.pending()).toBe(0);
  });

  it('never takes an owner slot and never makes an owner search busy', async () => {
    const { search, calls } = setup();
    const agents = Array.from({ length: AGENT_LANE.running + AGENT_LANE.waiting }, () =>
      code(agent(search)),
    );
    // The lane is full: the next agent operation is refused at once.
    expect(await code(agent(search))).toBe('history_busy');
    expect(await code(search.agentContext(PROFILE, 'runtime-1', chatLink, 4, 5))).toBe(
      'history_busy',
    );
    const owners = Array.from({ length: SEARCH_RUNNING + SEARCH_WAITING }, (_, i) =>
      code(owner(search, `owner ${String(i)}`)),
    );
    await flush();
    // Every owner search was admitted beside the agent work.
    expect(search.inspect().searches).toBe(
      SEARCH_RUNNING + SEARCH_WAITING + AGENT_LANE.running + AGENT_LANE.waiting,
    );
    const ownerCalls = calls.filter((call) => call.input.q?.startsWith('owner'));
    expect(ownerCalls).toHaveLength(SEARCH_RUNNING);
    // The one agent search handed in first was withdrawn by the owner's arrival.
    expect(
      calls.filter((call) => call.input.q === 'agent words' && !call.signal?.aborted),
    ).toHaveLength(0);
    await search.close();
    expect(new Set(await Promise.all(owners))).toEqual(new Set(['history_busy']));
    expect(new Set(await Promise.all(agents))).toEqual(new Set(['history_busy']));
  });

  it('answers history_busy when the gate holds an agent past its clock, leaving no timer', async () => {
    const { search, calls, time } = setup();
    const ownerAnswer = code(owner(search));
    await flush();
    const agentAnswer = code(agent(search));
    const contextAnswer = code(search.agentContext(PROFILE, 'runtime-2', chatLink, 4, 5));
    await flush();
    // Neither reached the worker: the owner's search waits there unstarted.
    expect(calls).toHaveLength(1);
    expect(search.inspectAgents().waiters).toBe(1);
    time.advance(2_000);
    expect(await agentAnswer).toBe('history_busy');
    expect(await ownerAnswer).toBe('history_busy');
    await flush();
    // The context call took its lane slot after the search left, then waited its own clock.
    time.advance(2_000);
    expect(await contextAnswer).toBe('history_busy');
    expect(time.pending()).toBe(0);
    expect(search.inspectAgents()).toEqual({ slots: 0, waiters: 0, limits: 0 });
  });

  it('reaches a context lookup at once with no owner request: its own work never counts', async () => {
    const { search, events, demands } = setup();
    const answer = await search.agentContext(PROFILE, 'runtime-1', chatLink, 4, 5);
    expect(answer.v).toBe(1);
    expect(events).toEqual(['cursor', 'lookup', 'page agent before', 'page agent after']);
    expect(search.inspectLinks().links).toBe(0);
    // The resolver is stubbed here: the search service itself makes no demand for a context call.
    expect(demands).toEqual([]);
  });

  it('demands without a repass, leaves out its own conversation and searches every source', async () => {
    const { search, calls, demands } = setup();
    const answer = agent(search);
    await flush();
    expect(demands).toEqual([{ now: false, repass: false }]);
    expect(calls[0]!.input).toMatchObject({ scope: 'all', exclude: ['7'], hits: 3 });
    calls[0]!.start();
    calls[0]!.finish(reply({ reset: true }));
    await answer;
    // A reset reply asks for nothing more.
    expect(demands).toHaveLength(1);
    const none = setup({ own: null });
    const other = agent(none.search);
    await flush();
    expect(none.calls[0]!.input.exclude).toBeUndefined();
    none.calls[0]!.start();
    none.calls[0]!.finish();
    await other;
  });

  it('keeps no lane slot when reading its own conversation throws', async () => {
    let broken = true;
    const { search, calls } = setup({
      own: () => {
        if (broken) throw new Error('database is locked');
        return 7;
      },
    });
    // More failed reads than the lane holds: each must give its slot back.
    for (let i = 0; i <= AGENT_LANE.running + AGENT_LANE.waiting; i += 1)
      expect(await code(agent(search))).toBe('Error: database is locked');
    expect(search.inspectAgents().slots).toBe(0);
    expect(calls).toHaveLength(0);
    broken = false;
    const answer = agent(search);
    await flush();
    expect(calls).toHaveLength(1);
    calls[0]!.start();
    calls[0]!.finish();
    expect((await answer).v).toBe(1);
  });

  it('answers gate waiters busy on pause and drains a context mid-page in its deadline', async () => {
    const { search, time, holdPages, releasePages } = setup();
    holdPages();
    const context = code(search.agentContext(PROFILE, 'runtime-1', chatLink, 0, 5));
    await flush();
    const ownerAnswer = code(owner(search));
    await flush();
    const waiting = code(agent(search));
    await flush();
    const hold = search.pause();
    expect(await waiting).toBe('history_busy');
    expect(await ownerAnswer).toBe('history_busy');
    const drained = hold.drain(1_000);
    releasePages();
    await drained;
    expect(await context).toBe('history_busy');
    expect(await code(agent(search))).toBe('history_busy');
    hold.release();
    expect(time.pending()).toBe(0);
  });

  it('ends a profile: refuses agent work, ends its waiters and forgets its rate entries', async () => {
    const { search, calls } = setup();
    search.agentAdmit(PROFILE, 'runtime-1').release();
    expect(search.inspectAgents().limits).toBe(2);
    const ownerAnswer = code(owner(search));
    await flush();
    const waiting = code(agent(search));
    await flush();
    const ended = search.end(PROFILE);
    expect(await waiting).toBe('history_worker_draining');
    expect(await ownerAnswer).toBe('history_worker_draining');
    const release = await ended;
    expect(search.inspectAgents()).toEqual({ slots: 0, waiters: 0, limits: 0 });
    expect(await code(agent(search))).toBe('history_worker_draining');
    expect(await code(search.agentContext(PROFILE, 'runtime-1', chatLink, 4, 5))).toBe(
      'history_worker_draining',
    );
    release();
    expect(calls.every((call) => call.settled || call.signal?.aborted)).toBe(true);
  });

  it('never lets agent searches supersede each other', async () => {
    const { search, calls } = setup();
    const first = agent(search, 'first words');
    const second = agent(search, 'second words');
    await flush();
    calls[0]!.start();
    calls[0]!.finish();
    expect((await first).v).toBe(1);
    await flush();
    calls[1]!.start();
    calls[1]!.finish();
    expect((await second).v).toBe(1);
  });

  it('keeps the request limits, so a third running request of one runtime is refused', () => {
    const { search } = setup();
    const one = search.agentAdmit(PROFILE, 'runtime-1');
    search.agentAdmit(PROFILE, 'runtime-1');
    expect(() => search.agentAdmit(PROFILE, 'runtime-1')).toThrow(AgentHistoryLimited);
    one.release();
    search.agentAdmit(PROFILE, 'runtime-1');
  });
});
