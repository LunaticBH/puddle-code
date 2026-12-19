/**
 * The search service's admission on the daemon's thread (memory and history
 * M9a), against a stand-in worker whose start and end each test controls. The
 * real worker, index and route are in `index/search.test.ts` and the route's
 * own tests.
 */
import type { HistorySearchQuery } from '@puddle/shared';
import { describe, expect, it } from 'vitest';
import { HistoryError } from '../../src/history/errors.js';
import type { IndexCoverage } from '../../src/history/index/builder.js';
import {
  HistorySearch,
  SEARCH_RUNNING,
  SEARCH_WAITING,
  eventCoverage,
  wireCoverage,
} from '../../src/history/search-service.js';
import type { HistoryClock } from '../../src/history/worker/host.js';

interface Call {
  input: { q: string; conversations: string[] | null };
  signal: AbortSignal | undefined;
  start(): void;
  finish(value?: unknown): void;
  fail(error: Error): void;
  started: boolean;
  settled: boolean;
}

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

function manualClock() {
  const timers = new Map<number, { at: number; fn: () => void }>();
  let now = 0;
  let next = 1;
  const clock: HistoryClock = {
    setTimeout(fn, ms) {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id as number);
    },
  };
  return {
    clock,
    pending: () => timers.size,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.fn();
        }
      }
    },
  };
}

function setup(
  over: {
    demand?: boolean;
    queueFull?: boolean;
    coverage?: Partial<IndexCoverage>;
    placements?: Map<number, { project: string; session: string }>;
    projectIds?: number[];
  } = {},
) {
  const calls: Call[] = [];
  const demands: { profile: string; now: boolean }[] = [];
  const time = manualClock();
  const workers = {
    run(
      _profile: string,
      _contract: unknown,
      input: unknown,
      options: { signal?: AbortSignal; onStart?: () => void } = {},
    ) {
      if (over.queueFull) return Promise.reject(new HistoryError('history_busy'));
      return new Promise((resolve, reject) => {
        const call: Call = {
          input: input as Call['input'],
          signal: options.signal,
          started: false,
          settled: false,
          start() {
            call.started = true;
            options.onStart?.();
          },
          finish(value = reply()) {
            call.settled = true;
            resolve(value);
          },
          fail(error) {
            call.settled = true;
            reject(error);
          },
        };
        // The worker withdraws a queued request at once; a running one at its next check.
        options.signal?.addEventListener('abort', () => {
          if (!call.started) call.fail(new HistoryError('history_worker_cancelled'));
        });
        calls.push(call);
      });
    },
  };
  const search = new HistorySearch({
    profilesDir: '/profiles',
    workers: workers as never,
    index: {
      demand(profile, options) {
        demands.push({ profile, now: options?.now ?? false });
        return over.demand ?? true;
      },
      coverage: () =>
        ({
          known: 4,
          caughtUp: 4,
          parked: 0,
          waiting: 0,
          building: false,
          stopped: 'caught_up',
          ...over.coverage,
        }) as IndexCoverage,
    },
    sessions: {
      linkedPlacements: () => over.placements ?? new Map(),
      projectConversations: (_profile, _project, limit) => (over.projectIds ?? []).slice(0, limit),
    },
    clock: time.clock,
    waitMs: 2_000,
  });
  return { search, calls, demands, time };
}

const query = (over: Partial<HistorySearchQuery> = {}): HistorySearchQuery => ({
  q: 'needle',
  scope: 'all',
  limit: 20,
  ...over,
});

const PROJECT = '0123456789';
const SESSION = '00000000-0000-4000-8000-0000000000aa';

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof HistoryError ? error.code : String(error)),
  );

describe('HistorySearch (memory and history M9a)', () => {
  it('answers history_busy with no worker call when the index service gives no window', async () => {
    const { search, calls } = setup({ demand: false });
    expect(await code(search.search('p', query()))).toBe('history_busy');
    expect(calls).toHaveLength(0);
  });

  it('hands two to the worker, lines up eight and refuses the eleventh', async () => {
    const { search, calls } = setup();
    const answers = Array.from({ length: SEARCH_RUNNING + SEARCH_WAITING }, () =>
      code(search.search('p', query())),
    );
    await flush();
    expect(calls).toHaveLength(SEARCH_RUNNING);
    expect(await code(search.search('p', query()))).toBe('history_busy');
    // Each one ending lets the next in line through, never more than two at once.
    for (let i = 0; i < SEARCH_RUNNING + SEARCH_WAITING; i++) {
      calls[i]!.start();
      calls[i]!.finish();
      await flush();
      expect(calls.filter((call) => !call.settled).length).toBeLessThanOrEqual(SEARCH_RUNNING);
    }
    expect(await Promise.all(answers)).toEqual(Array(10).fill('ok'));
    expect(search.inspect()).toEqual({ searches: 0, keys: 0, slots: 0 });
  });

  it('answers history_busy after the wait from admission, and the worker never runs it', async () => {
    const { search, calls, time } = setup();
    const answer = code(search.search('p', query()));
    await flush();
    expect(calls).toHaveLength(1);
    time.advance(1_999);
    await flush();
    expect(calls[0]!.signal?.aborted).toBe(false);
    time.advance(1);
    expect(await answer).toBe('history_busy');
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(calls[0]!.started).toBe(false);
    await flush();
    expect(search.inspect()).toEqual({ searches: 0, keys: 0, slots: 0 });
    expect(time.pending()).toBe(0);
  });

  it('counts the wait of a search in line from its admission, not from its hand-over', async () => {
    const { search, calls, time } = setup();
    const first = code(search.search('p', query()));
    const second = code(search.search('p', query()));
    const third = code(search.search('p', query()));
    await flush();
    calls[0]!.start();
    calls[1]!.start();
    time.advance(2_000);
    expect(await third).toBe('history_busy');
    calls[0]!.finish();
    calls[1]!.finish();
    expect(await first).toBe('ok');
    expect(await second).toBe('ok');
    await flush();
    expect(calls).toHaveLength(2);
  });

  it('answers history_busy at once when the worker queue is full, and frees the slot', async () => {
    const { search, time } = setup({ queueFull: true });
    expect(await code(search.search('p', query()))).toBe('history_busy');
    await flush();
    expect(search.inspect()).toEqual({ searches: 0, keys: 0, slots: 0 });
    expect(time.pending()).toBe(0);
  });

  it('supersedes by client key: the older answers 409, a started one keeps its slot until settled', async () => {
    const { search, calls } = setup();
    const first = code(search.search('p', query({ client: 'tab' })));
    await flush();
    calls[0]!.start();
    const second = code(search.search('p', query({ client: 'tab' })));
    expect(await first).toBe('history_superseded');
    expect(calls[0]!.signal?.aborted).toBe(true);
    await flush();
    // The second is handed in beside the started first: two at most.
    expect(calls).toHaveLength(2);
    const third = code(search.search('p', query({ client: 'tab' })));
    expect(await second).toBe('history_superseded');
    await flush();
    // The second was withdrawn before it started, so the third takes its place.
    expect(calls).toHaveLength(3);
    expect(calls[1]!.started).toBe(false);
    calls[0]!.fail(new HistoryError('history_worker_cancelled'));
    calls[2]!.start();
    calls[2]!.finish();
    expect(await third).toBe('ok');
    await flush();
    expect(search.inspect()).toEqual({ searches: 0, keys: 0, slots: 0 });
  });

  it('keeps different clients and profiles independent', async () => {
    const { search, calls } = setup();
    const a = code(search.search('p', query({ client: 'one' })));
    const b = code(search.search('p', query({ client: 'two' })));
    const c = code(search.search('q', query({ client: 'one' })));
    await flush();
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      call.start();
      call.finish();
    }
    expect(await Promise.all([a, b, c])).toEqual(['ok', 'ok', 'ok']);
  });

  it('a request that goes away is withdrawn, answered cancelled and frees its slot', async () => {
    const { search, calls } = setup();
    const controller = new AbortController();
    const answer = code(search.search('p', query(), controller.signal));
    await flush();
    controller.abort();
    expect(await answer).toBe('history_worker_cancelled');
    await flush();
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(search.inspect()).toEqual({ searches: 0, keys: 0, slots: 0 });
  });

  it('reports the counts the worker read, and never caught_up while a source waits', async () => {
    const { search, calls } = setup({ coverage: { stopped: 'caught_up', building: false } });
    const answer = search.search('p', query());
    await flush();
    calls[0]!.start();
    calls[0]!.finish(reply({ counts: { waiting: 3, parked: 1, known: 10 } }));
    const response = await answer;
    expect(response.coverage).toEqual({
      known: 10,
      caught_up: 6,
      parked: 1,
      building: false,
      stopped: null,
    });
    expect(
      wireCoverage({ known: 2, waiting: 0, parked: 0 }, { building: false, stopped: 'caught_up' }),
    ).toEqual({ known: 2, caught_up: 2, parked: 0, building: false, stopped: 'caught_up' });
    expect(
      eventCoverage({
        known: 5,
        caughtUp: 2,
        parked: 1,
        waiting: 2,
        building: true,
        stopped: null,
      } as IndexCoverage),
    ).toEqual({ known: 5, caught_up: 2, parked: 1, building: true, stopped: null });
  });

  it('builds session, conversation and archive targets, and asks for a pass after a reset', async () => {
    const cursor = 'c'.repeat(16);
    const { search, calls, demands } = setup({
      placements: new Map([[7, { project: PROJECT, session: SESSION }]]),
    });
    const hit = (target: unknown) => ({
      role: 'user',
      at: null,
      snippet: 'a needle here',
      marks: [[2, 8]],
      target,
    });
    const answer = search.search('p', query());
    await flush();
    calls[0]!.start();
    calls[0]!.finish(
      reply({
        reset: true,
        conversations: [
          {
            source: {
              kind: 'chat',
              key: '7',
              agent: 'claude-code',
              ref: 'r1',
              title: null,
              updated: null,
            },
            hits: [hit({ kind: 'chat', cursor })],
          },
          {
            source: {
              kind: 'chat',
              key: '8',
              agent: 'claude-code',
              ref: 'r2',
              title: 'T',
              updated: '2026-01-02T00:00:00Z',
            },
            hits: [hit({ kind: 'chat', cursor })],
          },
          {
            source: {
              kind: 'archive',
              key: '00000000-0000-4000-8000-000000000001',
              agent: null,
              ref: null,
              title: 'x'.repeat(1_000),
              updated: null,
            },
            hits: [hit({ kind: 'archive', message: 4 })],
          },
        ],
      }),
    );
    const response = await answer;
    expect(response.conversations.map((c) => c.hits[0]!.target)).toEqual([
      { kind: 'session', project: PROJECT, session: SESSION, cursor },
      { kind: 'conversation', agent: 'claude-code', ref: 'r2', cursor },
      { kind: 'archive', uuid: '00000000-0000-4000-8000-000000000001', message: 4 },
    ]);
    expect(response.conversations.map((c) => c.title_cut)).toEqual([false, false, true]);
    expect(demands.at(-1)).toEqual({ profile: 'p', now: true });
  });

  it("never puts a chat hit's record uuid into the owner's reply (M12b)", async () => {
    const record = '20000000-0000-4000-8000-000000000001';
    const { search, calls } = setup();
    const answer = search.search('p', query());
    await flush();
    calls[0]!.start();
    calls[0]!.finish(
      reply({
        conversations: [
          {
            source: {
              kind: 'chat',
              key: '8',
              agent: 'claude-code',
              ref: 'r2',
              title: null,
              updated: null,
            },
            hits: [
              {
                role: 'user',
                at: null,
                snippet: 'a needle',
                marks: [],
                target: { kind: 'chat', cursor: 'c'.repeat(16), record },
              },
            ],
          },
        ],
      }),
    );
    const response = await answer;
    expect(response.conversations[0]!.hits[0]!.target).toEqual({
      kind: 'conversation',
      agent: 'claude-code',
      ref: 'r2',
      cursor: 'c'.repeat(16),
    });
    expect(JSON.stringify(response)).not.toContain(record);
  });

  it('narrows to a project by its conversations and says when they were cut', async () => {
    const { search, calls } = setup({ projectIds: Array.from({ length: 2_001 }, (_, i) => i + 1) });
    const answer = search.search('p', query({ project: PROJECT }));
    await flush();
    expect(calls[0]!.input.conversations).toHaveLength(2_000);
    calls[0]!.start();
    calls[0]!.finish();
    expect((await answer).project_cut).toBe(true);
  });

  it('ends a profile: those in line answer draining, the running one is waited for', async () => {
    const { search, calls } = setup();
    const running = code(search.search('p', query()));
    const handed = code(search.search('p', query()));
    const waiting = code(search.search('p', query()));
    const other = code(search.search('q', query()));
    await flush();
    calls[0]!.start();
    let ended = false;
    const end = search.end('p').then((release) => {
      ended = true;
      return release;
    });
    expect(await handed).toBe('history_worker_draining');
    expect(await waiting).toBe('history_worker_draining');
    expect(await code(search.search('p', query()))).toBe('history_worker_draining');
    await flush();
    expect(ended).toBe(false);
    calls[0]!.finish();
    expect(await running).toBe('ok');
    const release = await end;
    release();
    const again = code(search.search('p', query()));
    await flush();
    calls.at(-1)!.start();
    calls.at(-1)!.finish();
    expect(await again).toBe('ok');
    calls[2]!.start();
    calls[2]!.finish();
    expect(await other).toBe('ok');
  });

  it('pauses: those not started answer busy now, the drain waits for the running one, release reopens', async () => {
    const { search, calls } = setup();
    const running = code(search.search('p', query()));
    const handed = code(search.search('p', query()));
    const waiting = code(search.search('p', query()));
    await flush();
    calls[0]!.start();
    const hold = search.pause();
    expect(await handed).toBe('history_busy');
    expect(await waiting).toBe('history_busy');
    expect(await code(search.search('p', query()))).toBe('history_busy');
    const drained = hold.drain(10_000);
    calls[0]!.finish();
    await drained;
    expect(await running).toBe('ok');
    const before = calls.length;
    await flush();
    // Nothing was handed in after the pause began.
    expect(calls).toHaveLength(before);
    hold.release();
    const after = code(search.search('p', query()));
    await flush();
    calls.at(-1)!.start();
    calls.at(-1)!.finish();
    expect(await after).toBe('ok');
  });

  it('closes: every search answers busy and the close waits for the worker to settle them', async () => {
    const { search, calls } = setup();
    const running = code(search.search('p', query()));
    await flush();
    calls[0]!.start();
    let closed = false;
    const close = search.close().then(() => (closed = true));
    expect(await running).toBe('history_busy');
    await flush();
    expect(closed).toBe(false);
    calls[0]!.fail(new HistoryError('history_worker_cancelled'));
    await close;
    expect(await code(search.search('p', query()))).toBe('history_busy');
    expect(search.inspect()).toEqual({ searches: 0, keys: 0, slots: 0 });
  });
});
