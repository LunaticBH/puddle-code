import { describe, expect, it } from 'vitest';
import type { HistoryIndexCoverage, HistorySearchResponse } from '@puddle/shared';
import { ApiError } from '../../../src/lib/transport/api';
import type { HistoryEvent } from '../../../src/lib/transport/ws';
import {
  HistorySearch,
  SEARCH_DEBOUNCE_MS,
  type HistorySearchRequest,
  type HistorySearchSource,
} from '../../../src/features/past-chats/search/search-controller';

const PROFILE = 'a1b2c3d4e5';

const coverage = (change: Partial<HistoryIndexCoverage> = {}): HistoryIndexCoverage => ({
  known: 10,
  caught_up: 10,
  parked: 0,
  building: false,
  stopped: 'caught_up',
  ...change,
});

const finish = coverage();
const waitingCoverage = coverage({ caught_up: 4, building: true, stopped: null });

const hit = {
  role: 'user' as const,
  at: null,
  snippet: 'a match',
  marks: [] as Array<[number, number]>,
  target: { kind: 'archive' as const, uuid: '00000000-0000-4000-8000-000000000001', message: 1 },
};

const reply = (
  change: Partial<HistorySearchResponse> = {},
  found = true,
): HistorySearchResponse => ({
  conversations: found
    ? [{ kind: 'archive', title: 'A chat', title_cut: false, updated: null, hits: [hit, hit] }]
    : [],
  coverage: coverage(),
  cut: false,
  partial: false,
  project_cut: false,
  ...change,
});

interface Load {
  request: HistorySearchRequest;
  signal: AbortSignal;
  resolve(value: HistorySearchResponse): void;
  reject(error: unknown): void;
}

interface Wait {
  ms: number;
  run(): void;
  cancelled: boolean;
  fired: boolean;
}

function harness(scope: 'all' | 'chats' | 'archive' = 'archive', project: string | null = null) {
  const loads: Load[] = [];
  const waits: Wait[] = [];
  const listeners = new Set<(event: HistoryEvent) => void>();
  const connections = new Set<(connected: boolean) => void>();
  const starts = { listen: 0, connection: 0 };
  const source: HistorySearchSource = {
    load: (request, signal) =>
      new Promise((resolve, reject) => loads.push({ request, signal, resolve, reject })),
    wait: (ms, run) => {
      const wait: Wait = { ms, run, cancelled: false, fired: false };
      waits.push(wait);
      return () => {
        wait.cancelled = true;
      };
    },
    listen: (listener) => {
      starts.listen += 1;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connection: (listener) => {
      starts.connection += 1;
      connections.add(listener);
      return () => connections.delete(listener);
    },
  };
  const search = new HistorySearch({ profileId: PROFILE, scope, project }, source);
  const live = () => waits.filter((wait) => !wait.cancelled && !wait.fired);
  return {
    search,
    loads,
    waits,
    starts,
    listeners,
    connections,
    live,
    /** Runs every wait still pending, as the clock reaching it would. */
    fire() {
      for (const wait of live()) {
        wait.fired = true;
        wait.run();
      }
    },
    emit(event: HistoryEvent) {
      for (const listener of [...listeners]) listener(event);
    },
    index(value: HistoryIndexCoverage, profile = PROFILE) {
      for (const listener of [...listeners])
        listener({ t: 'history-index', profile_id: profile, coverage: value });
    },
    changed(profile = PROFILE) {
      for (const listener of [...listeners])
        listener({ t: 'history-changed', profile_id: profile });
    },
    drop() {
      for (const listener of [...connections]) listener(false);
    },
    snap: () => search.getSnapshot(),
  };
}

/** Lets settled promises run their handlers. */
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

/** Types a query, lets its debounce end, and answers it. */
async function shownReply(h: ReturnType<typeof harness>, text: string, body = reply()) {
  h.search.setQuery(text);
  h.fire();
  h.loads.at(-1)!.resolve(body);
  await flush();
}

describe('the past-chat search controller (memory and history M11a)', () => {
  it('starts nothing when made', () => {
    const h = harness();
    expect(h.loads).toHaveLength(0);
    expect(h.waits).toHaveLength(0);
    expect(h.starts).toEqual({ listen: 0, connection: 0 });
    expect(h.snap()).toMatchObject({ state: 'idle', text: '', query: null, reply: null });
  });

  it('waits for the debounce, then sends once with its scope, project, query and key', async () => {
    const h = harness('chats', '00000000c2');
    h.search.setQuery('  sour\u0007dough ');
    expect(h.loads).toHaveLength(0);
    expect(h.live().map((wait) => wait.ms)).toEqual([SEARCH_DEBOUNCE_MS]);
    expect(SEARCH_DEBOUNCE_MS).toBe(250);
    h.fire();
    expect(h.loads).toHaveLength(1);
    const { request } = h.loads[0]!;
    expect(request.q).toBe('sour dough');
    expect(request.scope).toBe('chats');
    expect(request.project).toBe('00000000c2');
    expect(request.client).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('sends one key for every request of one controller, and another for another', async () => {
    const h = harness();
    await shownReply(h, 'one');
    await shownReply(h, 'two');
    expect(h.loads[0]!.request.client).toBe(h.loads[1]!.request.client);
    const other = harness();
    await shownReply(other, 'one');
    expect(other.loads[0]!.request.client).not.toBe(h.loads[0]!.request.client);
  });

  it('a project left out is null, never the text "null"', () => {
    const h = harness('archive', null);
    h.search.setQuery('ab', { now: true });
    expect(h.loads[0]!.request.project).toBeNull();
  });

  it('sends at once with now', () => {
    const h = harness();
    h.search.setQuery('ab', { now: true });
    expect(h.loads).toHaveLength(1);
    expect(h.live()).toHaveLength(0);
  });

  it('sets searching in the same call when nothing is on screen', () => {
    const h = harness();
    h.search.setQuery('ab');
    expect(h.snap()).toMatchObject({ state: 'searching', text: 'ab', pending: false });
  });

  it('keeps a shown reply, marked pending, while new text waits and is sent', async () => {
    const h = harness();
    await shownReply(h, 'first');
    const before = h.snap().reply;
    h.search.setQuery('second');
    expect(h.snap()).toMatchObject({ state: 'results', pending: true, query: 'first' });
    expect(h.snap().reply).toBe(before);
    h.fire();
    expect(h.snap().pending).toBe(true);
    h.loads[1]!.resolve(reply({}, false));
    await flush();
    expect(h.snap()).toMatchObject({ state: 'none', pending: false, query: 'second' });
  });

  it('sends nothing under 2 characters or over 200, and clears to idle or too long', async () => {
    const h = harness();
    await shownReply(h, 'ab');
    h.search.setQuery('a');
    expect(h.snap()).toMatchObject({
      state: 'idle',
      text: 'a',
      reply: null,
      query: null,
      coverage: null,
      failure: null,
      active: null,
      pending: false,
    });
    h.search.setQuery(' \u0001 ');
    expect(h.snap().state).toBe('idle');
    h.search.setQuery('x'.repeat(201));
    expect(h.snap().state).toBe('too_long');
    h.search.setQuery(`${'x'.repeat(200)}   `);
    expect(h.snap().state).toBe('searching');
    h.search.setQuery('😀'.repeat(101));
    expect(h.snap().state).toBe('too_long');
    expect(h.loads).toHaveLength(1);
    expect(h.live()).toHaveLength(0);
  });

  it('aborts the request in flight and the wait when the field is cleared or too long', () => {
    const h = harness();
    h.search.setQuery('ab', { now: true });
    h.search.setQuery('a');
    expect(h.loads[0]!.signal.aborted).toBe(true);
    h.search.setQuery('cd');
    h.search.setQuery('x'.repeat(201));
    expect(h.live()).toHaveLength(0);
  });

  it('aborts per new query, and drops the older reply', async () => {
    const h = harness();
    h.search.setQuery('one', { now: true });
    h.search.setQuery('two', { now: true });
    expect(h.loads[0]!.signal.aborted).toBe(true);
    // The abort lost the race: the old reply still arrives.
    h.loads[0]!.resolve(reply());
    await flush();
    expect(h.snap()).toMatchObject({ state: 'searching', reply: null });
    h.loads[1]!.resolve(reply({}, false));
    await flush();
    expect(h.snap()).toMatchObject({ state: 'none', query: 'two' });
  });

  it('drops a reply that arrives after a newer one, whatever order', async () => {
    const h = harness();
    h.search.setQuery('one', { now: true });
    h.search.setQuery('two', { now: true });
    h.loads[1]!.resolve(reply({}, false));
    await flush();
    h.loads[0]!.resolve(reply());
    await flush();
    expect(h.snap()).toMatchObject({ state: 'none', query: 'two' });
  });

  it('ignores any rejection on an aborted signal', async () => {
    const h = harness();
    h.search.setQuery('one', { now: true });
    h.search.setQuery('two', { now: true });
    h.loads[0]!.reject(new ApiError(503, 'history_busy', 'busy'));
    await flush();
    expect(h.snap()).toMatchObject({ state: 'searching', failure: null });
  });

  it('drops a 409 on a request that is not the latest, and fails on the latest', async () => {
    const h = harness();
    h.search.setQuery('one', { now: true });
    h.search.setQuery('two', { now: true });
    h.loads[0]!.reject(new ApiError(409, 'history_superseded', 'superseded'));
    await flush();
    expect(h.snap().state).toBe('searching');
    h.loads[1]!.reject(new ApiError(409, 'history_superseded', 'superseded'));
    await flush();
    expect(h.snap().state).toBe('failed');
  });

  it('a trailing space changes the text only, and sends and aborts nothing', async () => {
    const h = harness();
    h.search.setQuery('ab');
    h.search.setQuery('ab ');
    expect(h.live()).toHaveLength(1);
    expect(h.snap().text).toBe('ab ');
    h.fire();
    h.search.setQuery('ab  ');
    expect(h.loads).toHaveLength(1);
    expect(h.loads[0]!.signal.aborted).toBe(false);
    h.loads[0]!.resolve(reply());
    await flush();
    h.search.setQuery('ab');
    expect(h.loads).toHaveLength(1);
    expect(h.snap()).toMatchObject({ text: 'ab', query: 'ab', pending: false });
  });

  it('a trailing space keeps the finish re-run flag', async () => {
    const h = harness();
    await shownReply(h, 'ab', reply({ coverage: waitingCoverage }));
    h.index(finish);
    expect(h.loads).toHaveLength(2);
    h.search.setQuery('ab ');
    h.loads[1]!.resolve(reply({ coverage: waitingCoverage }));
    await flush();
    h.index(finish);
    expect(h.loads).toHaveLength(2);
  });

  it('returning to the shown query aborts the newer one, and its late reply is dropped', async () => {
    const h = harness();
    await shownReply(h, 'first');
    h.search.setQuery('second', { now: true });
    h.search.setQuery('first');
    expect(h.loads[1]!.signal.aborted).toBe(true);
    expect(h.snap()).toMatchObject({ text: 'first', query: 'first', pending: false });
    h.loads[1]!.resolve(reply({}, false));
    await flush();
    expect(h.snap()).toMatchObject({ state: 'results', query: 'first' });
    // The same while the newer one still waits for its debounce.
    h.search.setQuery('third');
    h.search.setQuery('first ');
    expect(h.live()).toHaveLength(0);
    expect(h.loads).toHaveLength(2);
    expect(h.snap().pending).toBe(false);
  });

  it('starts listening with the first request of a query, once, and stops in all three cases', async () => {
    for (const end of ['short', 'long', 'dispose'] as const) {
      const h = harness();
      h.search.setQuery('ab');
      expect(h.starts).toEqual({ listen: 0, connection: 0 });
      h.fire();
      expect(h.starts).toEqual({ listen: 1, connection: 1 });
      h.loads[0]!.resolve(reply());
      await flush();
      h.search.setQuery('cd', { now: true });
      expect(h.starts).toEqual({ listen: 1, connection: 1 });
      if (end === 'short') h.search.setQuery('');
      else if (end === 'long') h.search.setQuery('x'.repeat(201));
      else h.search.dispose();
      expect(h.listeners.size).toBe(0);
      expect(h.connections.size).toBe(0);
    }
  });

  it('a failure clears the reply and keeps the coverage, and new text clears the failure', async () => {
    const h = harness();
    await shownReply(h, 'first', reply({ coverage: waitingCoverage }));
    h.search.setQuery('second', { now: true });
    h.loads[1]!.reject(new ApiError(503, 'history_busy', 'busy'));
    await flush();
    expect(h.snap()).toMatchObject({
      state: 'failed',
      reply: null,
      query: null,
      active: null,
      pending: false,
      coverage: waitingCoverage,
    });
    expect(h.live()).toHaveLength(0);
    h.search.setQuery('third');
    expect(h.snap()).toMatchObject({ state: 'searching', failure: null });
  });

  it('applies every rejection kind as failed, with no wait left behind', async () => {
    const kinds: unknown[] = [
      new ApiError(400, 'history_query_empty', ''),
      new ApiError(503, 'history_busy', ''),
      new ApiError(503, 'history_unavailable', ''),
      new ApiError(502, 'upstream_unavailable', ''),
      new ApiError(404, 'not_found', ''),
      new TypeError('Failed to fetch'),
      new SyntaxError('bad json'),
      new Error('parse'),
      'text',
    ];
    for (const error of kinds) {
      const h = harness();
      h.search.setQuery('ab', { now: true });
      h.loads[0]!.reject(error);
      await flush();
      expect(h.snap().state, String(error)).toBe('failed');
      expect(h.snap().failure).toBe(error);
      expect(h.live()).toHaveLength(0);
      expect(h.loads).toHaveLength(1);
    }
  });

  it('a query typed again after a failure or a clear is sent again', async () => {
    const h = harness();
    h.search.setQuery('ab', { now: true });
    h.loads[0]!.reject(new ApiError(503, 'history_busy', ''));
    await flush();
    h.search.setQuery('ab', { now: true });
    expect(h.loads).toHaveLength(2);
    h.loads[1]!.resolve(reply());
    await flush();
    h.search.setQuery('a');
    h.search.setQuery('ab', { now: true });
    expect(h.loads).toHaveLength(3);
  });

  describe('Retry', () => {
    it('sends the failed query once, at once', async () => {
      const h = harness();
      h.search.setQuery('ab', { now: true });
      h.loads[0]!.reject(new ApiError(503, 'history_busy', ''));
      await flush();
      h.search.retry();
      expect(h.loads).toHaveLength(2);
      expect(h.loads[1]!.request.q).toBe('ab');
      expect(h.snap()).toMatchObject({ state: 'searching', failure: null });
      expect(h.live()).toHaveLength(0);
    });

    it('sends the waiting query at once and cancels the wait', () => {
      const h = harness();
      h.search.setQuery('ab');
      h.search.retry();
      expect(h.loads).toHaveLength(1);
      expect(h.loads[0]!.request.q).toBe('ab');
      expect(h.live()).toHaveLength(0);
    });

    it('aborts the request in flight and sends it again', () => {
      const h = harness();
      h.search.setQuery('ab', { now: true });
      h.search.retry();
      expect(h.loads[0]!.signal.aborted).toBe(true);
      expect(h.loads.map((load) => load.request.q)).toEqual(['ab', 'ab']);
    });

    it('keeps a reply on screen, pending, and sends the shown query', async () => {
      const h = harness();
      await shownReply(h, 'ab', reply({ partial: true }));
      h.search.retry();
      expect(h.loads[1]!.request.q).toBe('ab');
      expect(h.snap()).toMatchObject({ state: 'results', pending: true });
    });

    it('does nothing idle or too long', () => {
      const h = harness();
      h.search.retry();
      h.search.setQuery('x'.repeat(201));
      h.search.retry();
      expect(h.loads).toHaveLength(0);
    });
  });

  it('after dispose every method does nothing and sends nothing', async () => {
    const h = harness();
    await shownReply(h, 'ab', reply({ coverage: waitingCoverage }));
    let heard = 0;
    h.search.subscribe(() => (heard += 1));
    h.search.dispose();
    h.search.setQuery('cd', { now: true });
    h.search.setQuery('ef');
    h.search.retry();
    h.search.moveActive(1, 2);
    h.search.setActive(1);
    h.search.clearActive();
    expect(h.loads).toHaveLength(1);
    expect(h.live()).toHaveLength(0);
    expect(h.listeners.size).toBe(0);
    expect(h.connections.size).toBe(0);
    expect(heard).toBe(0);
  });

  it('dispose aborts the request in flight and cancels the wait', () => {
    const h = harness();
    h.search.setQuery('ab', { now: true });
    h.search.setQuery('cd');
    h.search.dispose();
    expect(h.loads[0]!.signal.aborted).toBe(true);
    expect(h.live()).toHaveLength(0);
  });

  describe('events', () => {
    it('ignores another profile and every import event', async () => {
      const h = harness('all');
      await shownReply(h, 'ab', reply({ coverage: waitingCoverage }));
      h.index(finish, 'f0f0f0f0f0');
      h.changed('f0f0f0f0f0');
      h.emit({
        t: 'history-import',
        profile_id: PROFILE,
        import: {
          id: '0123456789abcdef',
          profile_id: PROFILE,
          account_id: 1,
          state: 'running',
          phase: 'reading',
          done: 0,
          total: null,
          bytes: 0,
          error: null,
        },
      });
      expect(h.loads).toHaveLength(1);
      expect(h.snap().coverage).toEqual(waitingCoverage);
    });

    it('history-index replaces the coverage and clears stale, sending nothing', async () => {
      const h = harness();
      await shownReply(h, 'ab');
      h.drop();
      expect(h.snap().coverageStale).toBe(true);
      const building = coverage({ building: true, stopped: null });
      h.index(building);
      expect(h.snap()).toMatchObject({ coverage: building, coverageStale: false });
      expect(h.loads).toHaveLength(1);
    });

    it('the coverage on screen is the last to arrive', async () => {
      const h = harness();
      h.search.setQuery('ab', { now: true });
      const early = coverage({ caught_up: 2, stopped: null });
      h.index(early);
      expect(h.snap().coverage).toEqual(early);
      h.loads[0]!.resolve(reply({ coverage: coverage({ caught_up: 3, stopped: null }) }));
      await flush();
      expect(h.snap().coverage!.caught_up).toBe(3);
      h.index(coverage({ caught_up: 1, stopped: null }));
      expect(h.snap().coverage!.caught_up).toBe(1);
    });

    it('a building reply with nothing waiting is complete', async () => {
      const h = harness();
      await shownReply(h, 'ab', reply({ coverage: coverage({ building: true }) }));
      h.index(finish);
      expect(h.loads).toHaveLength(1);
    });

    it('re-runs an incomplete reply once when the finish comes after it', async () => {
      for (const body of [
        reply({ coverage: waitingCoverage }),
        reply({ partial: true }),
        reply({ coverage: coverage({ known: 0, caught_up: 0, stopped: null }) }, false),
        reply({ coverage: coverage({ known: 0, caught_up: 0, stopped: 'paused' }) }, false),
        reply({ coverage: coverage({ known: 0, caught_up: 0, stopped: 'window_closed' }) }, false),
      ]) {
        const h = harness();
        await shownReply(h, 'ab', body);
        h.index(coverage({ building: true, stopped: null }));
        expect(h.loads).toHaveLength(1);
        h.index(finish);
        expect(h.loads).toHaveLength(2);
        expect(h.loads[1]!.request).toEqual(h.loads[0]!.request);
        expect(h.live()).toHaveLength(0);
        expect(h.snap().pending).toBe(true);
        h.loads[1]!.resolve(body);
        await flush();
        h.index(finish);
        expect(h.loads).toHaveLength(2);
      }
    });

    it('re-runs an incomplete reply once when the finish came while it was in flight', async () => {
      const h = harness();
      h.search.setQuery('ab', { now: true });
      h.index(finish);
      expect(h.loads).toHaveLength(1);
      h.loads[0]!.resolve(reply({ coverage: waitingCoverage }));
      await flush();
      expect(h.loads).toHaveLength(2);
      h.loads[1]!.resolve(reply({ coverage: waitingCoverage }));
      await flush();
      h.index(finish);
      expect(h.loads).toHaveLength(2);
    });

    it('does not re-run a complete reply, nor a known 0 reply the index finished', async () => {
      const h = harness();
      h.search.setQuery('ab', { now: true });
      h.index(finish);
      h.loads[0]!.resolve(reply({}, false));
      await flush();
      h.index(finish);
      const zero = harness();
      await shownReply(
        zero,
        'ab',
        reply({ coverage: coverage({ known: 0, caught_up: 0, stopped: 'caught_up' }) }, false),
      );
      zero.index(finish);
      expect(h.loads).toHaveLength(1);
      expect(zero.loads).toHaveLength(1);
    });

    it('new text resets the finish re-run', async () => {
      const h = harness();
      await shownReply(h, 'ab', reply({ coverage: waitingCoverage }));
      h.index(finish);
      h.loads[1]!.resolve(reply({ coverage: waitingCoverage }));
      await flush();
      await shownReply(h, 'cd', reply({ coverage: waitingCoverage }));
      h.index(finish);
      expect(h.loads.map((load) => load.request.q)).toEqual(['ab', 'ab', 'cd', 'cd']);
    });

    it('a finish while a newer query is in flight or waiting sends nothing for the shown one', async () => {
      const h = harness();
      await shownReply(h, 'ab', reply({ coverage: waitingCoverage }));
      h.search.setQuery('cd', { now: true });
      h.index(finish);
      expect(h.loads).toHaveLength(2);
      expect(h.loads[1]!.signal.aborted).toBe(false);
      const w = harness();
      await shownReply(w, 'ab', reply({ coverage: waitingCoverage }));
      w.search.setQuery('cd');
      w.index(finish);
      expect(w.loads).toHaveLength(1);
      expect(w.live()).toHaveLength(1);
    });

    it('history-changed re-runs for scopes all and archive', async () => {
      for (const scope of ['all', 'archive'] as const) {
        // In flight: abort it and send the same query at once.
        const flying = harness(scope);
        flying.search.setQuery('ab', { now: true });
        flying.changed();
        expect(flying.loads[0]!.signal.aborted).toBe(true);
        expect(flying.loads.map((load) => load.request.q)).toEqual(['ab', 'ab']);
        // A reply shown: send it.
        const shownOne = harness(scope);
        await shownReply(shownOne, 'ab');
        shownOne.changed();
        expect(shownOne.loads).toHaveLength(2);
        expect(shownOne.snap().pending).toBe(true);
        // A wait pending, a failure, idle: nothing.
        const waiting = harness(scope);
        waiting.search.setQuery('ab', { now: true });
        waiting.loads[0]!.resolve(reply());
        await flush();
        waiting.search.setQuery('cd');
        waiting.changed();
        expect(waiting.loads).toHaveLength(1);
        const failed = harness(scope);
        failed.search.setQuery('ab', { now: true });
        failed.loads[0]!.reject(new ApiError(503, 'history_busy', ''));
        await flush();
        failed.changed();
        expect(failed.loads).toHaveLength(1);
      }
    });

    it('history-changed never re-runs a chats search', async () => {
      const h = harness('chats', '00000000c2');
      h.search.setQuery('ab', { now: true });
      h.changed();
      expect(h.loads).toHaveLength(1);
      expect(h.loads[0]!.signal.aborted).toBe(false);
      h.loads[0]!.resolve(reply());
      await flush();
      h.changed();
      expect(h.loads).toHaveLength(1);
    });

    it('a dropped socket marks the coverage stale and sends nothing', async () => {
      const h = harness();
      h.search.setQuery('ab', { now: true });
      h.drop();
      expect(h.snap().coverageStale).toBe(false);
      h.loads[0]!.resolve(reply());
      await flush();
      h.drop();
      expect(h.snap().coverageStale).toBe(true);
      for (const listener of h.connections) listener(true);
      expect(h.snap().coverageStale).toBe(true);
      expect(h.loads).toHaveLength(1);
    });

    it('an idle view starts no work: 1,000 events after a complete reply send nothing', async () => {
      const h = harness('all');
      await shownReply(h, 'ab');
      const kinds = [
        finish,
        coverage({ building: true, stopped: null }),
        coverage({ caught_up: 2, stopped: 'window_closed' }),
        coverage({ stopped: 'index_full' }),
        coverage({ stopped: 'paused' }),
        coverage({ known: 0, caught_up: 0, stopped: null }),
      ];
      for (let i = 0; i < 1000; i += 1) h.index(kinds[i % kinds.length]!);
      expect(h.loads).toHaveLength(1);
      expect(h.live()).toHaveLength(0);
      const incomplete = harness('all');
      await shownReply(incomplete, 'ab', reply({ coverage: waitingCoverage }));
      for (let i = 0; i < 1000; i += 1) incomplete.index(kinds[i % kinds.length]!);
      expect(incomplete.loads).toHaveLength(2);
      incomplete.loads[1]!.resolve(reply({ coverage: waitingCoverage }));
      await flush();
      for (let i = 0; i < 1000; i += 1) incomplete.index(kinds[i % kinds.length]!);
      expect(incomplete.loads).toHaveLength(2);
      h.search.dispose();
      incomplete.search.dispose();
      for (const each of [h, incomplete]) {
        expect(each.live()).toHaveLength(0);
        expect(each.listeners.size + each.connections.size).toBe(0);
      }
    });
  });

  describe('the active hit', () => {
    it('moves within its bounds without wrapping, from the keys', () => {
      const h = harness();
      h.search.moveActive(1, 3);
      expect(h.snap().active).toEqual({ index: 0, from: 'keys' });
      h.search.moveActive(1, 3);
      h.search.moveActive(1, 3);
      h.search.moveActive(1, 3);
      expect(h.snap().active).toEqual({ index: 2, from: 'keys' });
      h.search.moveActive(-1, 3);
      expect(h.snap().active!.index).toBe(1);
      h.search.moveActive(-1, 3);
      h.search.moveActive(-1, 3);
      expect(h.snap().active!.index).toBe(0);
      h.search.clearActive();
      h.search.moveActive(-1, 3);
      expect(h.snap().active).toEqual({ index: 2, from: 'keys' });
      h.search.moveActive(1, 0);
      expect(h.snap().active).toBeNull();
    });

    it('a pointer sets it, and a repeat from the pointer emits nothing', () => {
      const h = harness();
      let heard = 0;
      h.search.subscribe(() => (heard += 1));
      h.search.setActive(1);
      expect(h.snap().active).toEqual({ index: 1, from: 'pointer' });
      h.search.setActive(1);
      expect(heard).toBe(1);
      h.search.moveActive(1, 3);
      h.search.setActive(2);
      expect(h.snap().active).toEqual({ index: 2, from: 'pointer' });
      expect(heard).toBe(3);
      h.search.clearActive();
      h.search.clearActive();
      expect(h.snap().active).toBeNull();
      expect(heard).toBe(4);
    });

    it('a reply clears it, and it is null whenever the reply is', async () => {
      const h = harness();
      await shownReply(h, 'ab');
      h.search.moveActive(1, 2);
      h.search.retry();
      expect(h.snap().active).not.toBeNull();
      h.loads[1]!.resolve(reply());
      await flush();
      expect(h.snap().active).toBeNull();
      h.search.moveActive(1, 2);
      h.search.setQuery('a');
      expect(h.snap()).toMatchObject({ reply: null, active: null });
    });
  });
});
