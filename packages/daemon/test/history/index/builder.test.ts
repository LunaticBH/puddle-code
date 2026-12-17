/**
 * The history index's demand window (memory and history M8b, roadmap D5):
 * nothing runs until a demand, the index is built one slice at a time for
 * 120 s after the last one, and everything the window started is gone when it
 * closes. A fake clock moves the window and the real worker does the work.
 * Every transcript here is synthetic.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_TRANSCRIPT_AGENTS } from '../../../src/agents/chat-transcripts.js';
import type { ConversationIndexRow } from '../../../src/db/stores/conversations.js';
import { profileDeletionHistory } from '../../../src/history/deletion.js';
import {
  INDEX_RECENT_PLACEMENTS,
  INDEX_WINDOW_MS,
  type IndexClock,
} from '../../../src/history/index/builder.js';
import { HistoryIndexService } from '../../../src/history/index/service.js';
import { HistorySearch } from '../../../src/history/search-service.js';
import type { HistoryTaskContract } from '../../../src/history/worker/contract.js';
import type { HistoryRunOptions } from '../../../src/history/worker/host.js';
import type { HistoryWorkers } from '../../../src/history/worker/pool.js';
import { releaseCollectionPause } from '../../../src/updates/maintenance/daemon.js';
import { ClaudeTranscriptBuilder, textBlock } from '../../helpers/claude-transcript.js';
import { AGENT, indexWorld, type IndexWorld } from '../../helpers/history-index.js';
import { testIndexCatchUpContract } from '../../helpers/history-index-tasks.js';
import { historyWorkerHarness, manualClock } from '../../helpers/history-worker.js';
import { threadIdContract, untilCancelledContract } from '../../helpers/history-worker-tasks.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';

const harness = historyWorkerHarness();
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A clock the test moves. Starts at a real date, so sweep numbers and archive times look real. */
function indexClock(): IndexClock & { advance(ms: number): void; pending(): number } {
  let now = Date.UTC(2026, 11, 16, 12);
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
    pending: () => timers.size,
  };
}

type Workers = Pick<
  HistoryWorkers,
  'run' | 'idle' | 'release' | 'releaseWhenIdle' | 'drainProfile'
>;

interface Setup {
  pool: HistoryWorkers;
  w: IndexWorld;
  clock: ReturnType<typeof indexClock>;
  service: HistoryIndexService;
  /** Contract names the service sent, in order. */
  runs: string[];
  /** Catch-up replies the service saw. */
  catchUps: Array<{ readBytes: number; opened: number; outcome: string; source: number | null }>;
  rows: ConversationIndexRow[];
  recent: number[];
  /**
   * The profile rows `profileExists` looks up, as the daemon's `profiles.get`
   * does: never the folder, so a test sees what the row guard alone protects.
   */
  profileRows: Set<string>;
  /** Writes a transcript and its catalogue row. Returns the transcript's path. */
  add(n: number, builder?: ClaudeTranscriptBuilder, title?: string): Promise<string>;
  ref(n: number): string;
  touch(n: number): void;
  /** Starts a fresh service on the same index: a daemon restart. */
  restart(): HistoryIndexService;
}

const refFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function setup(
  options: {
    pool?: HistoryWorkers;
    catchUpInput?: Record<string, unknown>;
    wrap?: (workers: Workers) => Workers;
    profile?: string;
  } = {},
): Setup {
  // The pool's own idle timer never fires: only the window gives a thread up.
  const pool = options.pool ?? harness.pool({ clock: manualClock() });
  const w = indexWorld(pool, options.profile ? { profile: options.profile } : {});
  cleanups.push(() => w.dispose());
  const clock = indexClock();
  const runs: string[] = [];
  const catchUps: Setup['catchUps'] = [];
  const rows: ConversationIndexRow[] = [];
  const recent: number[] = [];
  const profileRows = new Set([w.profile]);
  const base: Workers = {
    run: <I, O, P>(
      profile: string,
      contract: HistoryTaskContract<I, O, P>,
      input: I,
      runOptions?: HistoryRunOptions<P>,
    ) => {
      runs.push(contract.name);
      return pool.run(profile, contract, input, runOptions);
    },
    idle: (profile) => pool.idle(profile),
    release: (profile) => pool.release(profile),
    releaseWhenIdle: (profile) => pool.releaseWhenIdle(profile),
    drainProfile: (profile) => pool.drainProfile(profile),
  };
  const workers = options.wrap ? options.wrap(base) : base;
  const make = () => {
    const service = new HistoryIndexService({
      profilesDir: w.profilesDir,
      workers,
      catalogue: {
        conversations: {
          indexPage: (profile, after, limit) =>
            profile === w.profile ? rows.filter((row) => row.id > after).slice(0, limit) : [],
        },
        accounts: {
          list: (profile) =>
            profile === w.profile ? [{ id: 1, agent_type: AGENT, config_dir: w.configDir }] : [],
        },
        hasTranscript: (agent) => CHAT_TRANSCRIPT_AGENTS.includes(agent),
        home: join(w.top, 'home'),
        daemonCwd: join(w.top, 'daemon'),
        profilesDir: w.profilesDir,
      },
      recent: (profile, _since, limit) => (profile === w.profile ? recent.slice(0, limit) : []),
      profileExists: (id) => profileRows.has(id),
      clock,
      catchUp: {
        contract: testIndexCatchUpContract,
        ...(options.catchUpInput ? { input: options.catchUpInput } : {}),
      },
      onSlice: (reply) => {
        if (reply && typeof reply === 'object' && 'readBytes' in reply)
          catchUps.push(reply as Setup['catchUps'][number]);
      },
    });
    cleanups.push(() => service.close());
    return service;
  };
  let stamp = 0;
  const setupValue: Setup = {
    pool,
    w,
    clock,
    service: make(),
    runs,
    catchUps,
    rows,
    recent,
    profileRows,
    ref: refFor,
    async add(n, builder, title) {
      const ref = refFor(n);
      const b = builder ?? new ClaudeTranscriptBuilder(ref);
      if (!builder) b.user(`question ${n}`);
      const path = await w.write(ref, b);
      rows.push({
        id: n,
        agent_type: AGENT,
        agent_session_ref: ref,
        native_cwd: join(w.top, 'work', 'project'),
        native_title: title ?? null,
        preferred_account_id: 1,
        native_updated_at: new Date(Date.UTC(2026, 0, 1) + ++stamp * 1000).toISOString(),
      });
      rows.sort((a, b) => a.id - b.id);
      return path;
    },
    touch(n) {
      const row = rows.find((r) => r.id === n)!;
      row.native_updated_at = new Date(Date.UTC(2026, 0, 1) + ++stamp * 1000).toISOString();
    },
    restart: () => make(),
  };
  return setupValue;
}

/** Moves the clock and waits for what the timers started. */
async function advance(s: { clock: Setup['clock']; service: HistoryIndexService }, ms: number) {
  s.clock.advance(ms);
  await s.service.settled();
}

const historyDir = (w: IndexWorld) => join(w.profilesDir, w.profile, 'history');

describe('the demand window', () => {
  it('runs nothing before the first demand: no worker, folder, timer or file', async () => {
    const s = setup();
    await s.add(1);
    await s.service.settled();
    expect(s.pool.threads()).toBe(0);
    expect(s.runs).toEqual([]);
    expect(s.clock.pending()).toBe(0);
    expect(existsSync(historyDir(s.w))).toBe(false);
    expect(s.service.inspect()).toEqual({ windows: 0, last: 0, ending: 0, sent: 0 });
    expect(s.service.coverage(s.w.profile)).toEqual({
      known: 0,
      caughtUp: 0,
      parked: 0,
      building: false,
      stopped: null,
    });
  });

  it('starts the worker and the builder on a demand, and catches every source up', async () => {
    const s = setup();
    await s.add(1);
    await s.add(2);
    s.service.demand(s.w.profile);
    expect(s.service.coverage(s.w.profile).building).toBe(true);
    expect(s.clock.pending()).toBe(1);
    await s.service.settled();
    expect(s.pool.threads()).toBe(1);
    expect(s.service.coverage(s.w.profile)).toEqual({
      known: 2,
      caughtUp: 2,
      parked: 0,
      building: false,
      stopped: 'caught_up',
    });
    expect((await s.w.query('question')).rows).toHaveLength(2);
  });

  it('closes 120 s after the last demand, closing the file and ending the thread; a demand at 119 s extends it', async () => {
    const s = setup();
    await s.add(1);
    s.service.demand(s.w.profile);
    await s.service.settled();
    await advance(s, 119_000);
    s.service.demand(s.w.profile);
    await advance(s, 2_000);
    // Past the first deadline, inside the second: still open.
    expect(s.pool.threads()).toBe(1);
    expect(s.clock.pending()).toBe(1);
    expect(s.service.inspect().windows).toBe(1);
    await advance(s, INDEX_WINDOW_MS - 2_000 - 1);
    expect(s.service.inspect().windows).toBe(1);
    await advance(s, 1);
    expect(s.runs.at(-1)).toBe('history-index-close');
    expect(s.pool.threads()).toBe(0);
    expect(s.clock.pending()).toBe(0);
    expect(s.service.inspect()).toEqual({ windows: 0, last: 1, ending: 0, sent: 0 });
    expect(s.service.coverage(s.w.profile)).toMatchObject({
      building: false,
      stopped: 'caught_up',
    });
    // Nothing holds the index: its folder moves, on Windows too.
    const index = join(historyDir(s.w), 'index');
    renameSync(index, `${index}-moved`);
    renameSync(`${index}-moved`, index);
  });

  it('resumes from each watermark in a later window and reads no byte already indexed', async () => {
    const s = setup();
    const path = await s.add(1);
    s.service.demand(s.w.profile);
    await s.service.settled();
    await advance(s, INDEX_WINDOW_MS);
    expect(s.service.inspect().windows).toBe(0);
    const added = new ClaudeTranscriptBuilder(refFor(1));
    added.user('appendedmarker line');
    const text = added.jsonl();
    appendFileSync(path, text);
    s.touch(1);
    s.catchUps.length = 0;
    s.service.demand(s.w.profile);
    await s.service.settled();
    const read = s.catchUps.reduce((sum, reply) => sum + reply.readBytes, 0);
    // The new bytes and the 256 bytes the prefix check hashes, no more.
    expect(read).toBeGreaterThanOrEqual(Buffer.byteLength(text));
    expect(read).toBeLessThanOrEqual(Buffer.byteLength(text) + 256);
    expect((await s.w.query('appendedmarker')).rows).toHaveLength(1);
  });

  it('checks every source once in a daemon run first window, then only changed and recent ones', async () => {
    const s = setup();
    for (let n = 1; n <= 6; n++) await s.add(n);
    s.service.demand(s.w.profile);
    await s.service.settled();
    await advance(s, INDEX_WINDOW_MS);
    // A restarted daemon checks all six once, though no catalogue time moved.
    await s.service.close();
    const second = s.restart();
    const opened = () => s.catchUps.reduce((sum, reply) => sum + reply.opened, 0);
    s.catchUps.length = 0;
    second.demand(s.w.profile);
    await second.settled();
    const checked = new Set(s.catchUps.filter((r) => r.opened > 0).map((r) => r.source));
    expect(checked.size).toBe(6);
    s.clock.advance(INDEX_WINDOW_MS);
    await second.settled();
    // Its next window: one changed conversation and one recent placement, nothing else.
    s.touch(2);
    s.recent.push(5);
    s.catchUps.length = 0;
    second.demand(s.w.profile);
    await second.settled();
    const touched = new Set(s.catchUps.filter((r) => r.opened > 0).map((r) => r.source));
    expect(touched.size).toBe(2);
    expect(opened()).toBeLessThanOrEqual(4);
  });

  it('catches up a line appended 10 s before a demand, with no catalogue change, in that window', async () => {
    const s = setup();
    const path = await s.add(1);
    s.recent.push(1);
    s.service.demand(s.w.profile);
    await s.service.settled();
    const added = new ClaudeTranscriptBuilder(refFor(1));
    added.user('latemarker line');
    appendFileSync(path, added.jsonl());
    await advance(s, 10_000);
    s.service.demand(s.w.profile);
    await s.service.settled();
    expect((await s.w.query('latemarker')).rows).toHaveLength(1);
  });

  it('lets a read queued during a build wait for at most one slice', async () => {
    const events: string[] = [];
    let readQueued = false;
    let triggered: Promise<unknown> | null = null;
    let s: Setup | null = null;
    s = setup({
      wrap: (workers) => ({
        ...workers,
        run: (profile, contract, input, runOptions) => {
          const slices = events.filter((e) => e === 'slice').length;
          const started = workers.run(profile, contract, input, {
            ...runOptions,
            onStart: () => {
              events.push('slice');
              runOptions?.onStart?.();
            },
          });
          if (!readQueued && slices === 6) {
            readQueued = true;
            events.push('read-queued');
            triggered = s!.pool.run(
              s!.w.profile,
              threadIdContract,
              {},
              {
                onStart: () => events.push('read'),
              },
            );
          }
          return started;
        },
      }),
    });
    for (let n = 1; n <= 24; n++) await s.add(n);
    s.service.demand(s.w.profile);
    await s.service.settled();
    await triggered;
    const queued = events.indexOf('read-queued');
    const served = events.indexOf('read');
    expect(queued).toBeGreaterThanOrEqual(0);
    expect(served).toBeGreaterThan(queued);
    // At most the slice sent alongside the read starts before it.
    expect(
      events.slice(queued + 1, served).filter((e) => e === 'slice').length,
    ).toBeLessThanOrEqual(1);
  });

  it('waits behind a long import without failing, and still closes on time', async () => {
    const s = setup();
    await s.add(1);
    const longTask = { ...untilCancelledContract, long: true };
    const importing = new AbortController();
    let started = false;
    const running = s.pool
      .run(
        s.w.profile,
        longTask,
        {},
        { signal: importing.signal, onProgress: () => (started = true) },
      )
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(started).toBe(true));
    s.service.demand(s.w.profile);
    await new Promise((resolve) => setImmediate(resolve));
    expect(s.service.coverage(s.w.profile).building).toBe(true);
    await advance(s, INDEX_WINDOW_MS);
    expect(s.service.inspect().windows).toBe(0);
    expect(s.clock.pending()).toBe(0);
    expect(s.service.coverage(s.w.profile)).toMatchObject({
      building: false,
      stopped: 'window_closed',
    });
    // The import was never touched by the window.
    expect(s.runs).toEqual(['history-index-open']);
    importing.abort();
    await running;
  });

  it('keeps no title, message or path in its coverage', async () => {
    const s = setup();
    const b = new ClaudeTranscriptBuilder(refFor(1));
    b.user('zqmessagemarker text');
    b.assistant([textBlock('zqreplymarker')]);
    await s.add(1, b, 'zqtitlemarker');
    s.rows[0]!.native_cwd = join(s.w.top, 'zqpathmarker');
    s.service.demand(s.w.profile);
    await s.service.settled();
    expect((await s.w.query('zqmessagemarker')).rows).toHaveLength(1);
    const shown = JSON.stringify([s.service.coverage(s.w.profile), s.service.inspect()]);
    for (const marker of ['zqmessagemarker', 'zqreplymarker', 'zqtitlemarker', 'zqpathmarker'])
      expect(shown).not.toContain(marker);
    expect(shown).not.toContain(s.w.top);
  });

  it('does nothing for an id with no profile, or a malformed one', async () => {
    const s = setup();
    s.service.demand('fedcba9876');
    s.service.demand('../escape');
    await s.service.settled();
    expect(s.runs).toEqual([]);
    expect(s.clock.pending()).toBe(0);
    expect(existsSync(join(s.w.profilesDir, 'fedcba9876'))).toBe(false);
  });

  it('leaves no timer, listener or map entry after 1,000 demand and close cycles', async () => {
    // A stand-in worker: a thousand real threads would only measure thread starts.
    const clock = indexClock();
    const listeners = new Set<AbortSignal>();
    const replies: Record<string, unknown> = {
      'history-index-open': { state: 'ready', rebuilt: null },
      'history-index-chat-sources': { state: 'ready', added: 0, changed: 0, removed: 0 },
      'history-index-archive-sources': {
        state: 'ready',
        added: 0,
        changed: 0,
        reindex: 0,
        removed: 0,
        next: null,
      },
      'history-index-catch-up': {
        state: 'ready',
        source: null,
        outcome: 'none',
        rows: 0,
        more: false,
        waiting: 0,
        parked: 0,
        known: 0,
      },
      'history-index-close': { closed: true },
    };
    const service = new HistoryIndexService({
      profilesDir: '/unused',
      workers: {
        run: async (_profile, contract, _input, options) => {
          const signal = options?.signal;
          if (signal) listeners.add(signal);
          await new Promise((resolve) => setImmediate(resolve));
          if (signal) listeners.delete(signal);
          return replies[contract.name] as never;
        },
        idle: () => true,
        release: async () => {},
        releaseWhenIdle: async () => {},
        drainProfile: async () => {},
      },
      catalogue: {
        conversations: { indexPage: () => [] },
        accounts: { list: () => [] },
        hasTranscript: () => true,
        home: '/home',
        daemonCwd: '/cwd',
        profilesDir: '/unused',
      },
      recent: () => [],
      profileExists: (id) => id === '0123456789',
      clock,
    });
    const before = process.listenerCount('exit');
    for (let i = 0; i < 1_000; i++) {
      service.demand('0123456789');
      await service.settled();
      clock.advance(INDEX_WINDOW_MS);
      await service.settled();
    }
    expect(clock.pending()).toBe(0);
    expect(listeners.size).toBe(0);
    expect(service.inspect()).toEqual({ windows: 0, last: 1, ending: 0, sent: 0 });
    expect(process.listenerCount('exit')).toBe(before);
    await service.close();
  });
});

/**
 * A service on a stand-in worker: every catch-up reply comes from `reply`, and
 * each slice moves the clock by `stepMs`. Coverage events are recorded.
 */
function standIn(reply: () => Record<string, unknown>, stepMs = 0) {
  const clock = indexClock();
  const listeners = new Set<AbortSignal>();
  const events: Array<{ at: number; coverage: Record<string, unknown> }> = [];
  const replies: Record<string, unknown> = {
    'history-index-open': { state: 'ready', rebuilt: null },
    'history-index-chat-sources': { state: 'ready', added: 0, changed: 0, removed: 0 },
    'history-index-archive-sources': {
      state: 'ready',
      added: 0,
      changed: 0,
      reindex: 0,
      removed: 0,
      next: null,
    },
    'history-index-close': { closed: true },
  };
  let catchUps = 0;
  const service = new HistoryIndexService({
    profilesDir: '/unused',
    workers: {
      run: async (_profile, contract, _input, options) => {
        const signal = options?.signal;
        if (signal) listeners.add(signal);
        await new Promise((resolve) => setImmediate(resolve));
        if (signal) listeners.delete(signal);
        if (contract.name === 'history-index-catch-up') {
          catchUps += 1;
          // Moves the clock without firing the window's timer mid-slice.
          if (stepMs > 0) clock.advance(stepMs);
          return reply() as never;
        }
        return replies[contract.name] as never;
      },
      idle: () => true,
      release: async () => {},
      releaseWhenIdle: async () => {},
      drainProfile: async () => {},
    },
    catalogue: {
      conversations: { indexPage: () => [] },
      accounts: { list: () => [] },
      hasTranscript: () => true,
      home: '/home',
      daemonCwd: '/cwd',
      profilesDir: '/unused',
    },
    recent: () => [],
    profileExists: (id) => id === '0123456789',
    clock,
    onCoverage: (_profile, coverage) => events.push({ at: clock.now(), coverage: { ...coverage } }),
  });
  cleanups.push(() => service.close());
  return { clock, service, events, listeners, catchUps: () => catchUps };
}

const catchUpReply = (fields: Record<string, unknown>) => ({
  state: 'ready',
  source: null,
  outcome: 'none',
  rows: 0,
  more: false,
  waiting: 0,
  parked: 0,
  known: 0,
  ...fields,
});

describe('coverage and demand (M9a)', () => {
  const P = '0123456789';

  it('answers whether a window is open after the demand', async () => {
    const s = standIn(() => catchUpReply({}));
    expect(s.service.demand('fedcba9876')).toBe(false);
    expect(s.service.demand('../x')).toBe(false);
    expect(s.service.demand(P)).toBe(true);
    expect(s.service.demand(P)).toBe(true);
    await s.service.settled();
    const hold = s.service.pause();
    expect(s.service.demand(P)).toBe(false);
    await hold.drain(30_000);
    hold.release();
    expect(s.service.demand(P)).toBe(true);
    await s.service.settled();
    const release = await s.service.end(P);
    expect(s.service.demand(P)).toBe(false);
    release();
    expect(s.service.demand(P)).toBe(true);
    await s.service.settled();
    await s.service.close();
    expect(s.service.demand(P)).toBe(false);
  });

  it('starts a pass at once on demand now, whatever the repass time says', async () => {
    const s = standIn(() => catchUpReply({}));
    s.service.demand(P);
    await s.service.settled();
    const passes = s.catchUps();
    s.service.demand(P);
    await s.service.settled();
    expect(s.catchUps()).toBe(passes);
    s.service.demand(P, { now: true });
    await s.service.settled();
    expect(s.catchUps()).toBe(passes + 1);
  });

  it('keeps parked sources through the end of a window', async () => {
    const s = standIn(() => catchUpReply({ known: 5, waiting: 0, parked: 2 }));
    s.service.demand(P);
    await s.service.settled();
    expect(s.service.coverage(P)).toMatchObject({ known: 5, caughtUp: 3, parked: 2 });
    s.clock.advance(INDEX_WINDOW_MS);
    await s.service.settled();
    expect(s.service.coverage(P)).toMatchObject({ known: 5, caughtUp: 3, parked: 2 });
    // The next window starts from the last coverage, parked included.
    s.service.demand(P);
    expect(s.service.coverage(P)).toMatchObject({ known: 5, caughtUp: 3, parked: 2 });
    await s.service.settled();
  });

  it('tells coverage at most once a second while building, always at the end, never after it', async () => {
    let left = 12;
    const s = standIn(
      () =>
        left-- > 0
          ? catchUpReply({ outcome: 'indexed', known: 20, waiting: left + 1 })
          : catchUpReply({ known: 20 }),
      300,
    );
    s.service.demand(P);
    await s.service.settled();
    const building = s.events.filter((event) => event.coverage.building === true);
    expect(building.length).toBeGreaterThan(1);
    for (let i = 1; i < building.length; i++)
      expect(building[i]!.at - building[i - 1]!.at).toBeGreaterThanOrEqual(1_000);
    const before = s.events.length;
    s.clock.advance(INDEX_WINDOW_MS);
    await s.service.settled();
    // The window's end is always told.
    expect(s.events.length).toBe(before + 1);
    expect(s.events.at(-1)!.coverage).toMatchObject({ building: false, known: 20, caughtUp: 20 });
    const end = s.events.at(-1)!.at;
    // The next window starts at once: its first progress is within the second.
    left = 2;
    s.service.demand(P);
    await s.service.settled();
    const next = s.events.filter((event) => event.at > end && event.coverage.building === true);
    for (const event of next) expect(event.at - end).toBeGreaterThanOrEqual(1_000);
    s.clock.advance(INDEX_WINDOW_MS);
    await s.service.settled();
    const after = s.events.length;
    s.clock.advance(INDEX_WINDOW_MS * 3);
    await s.service.settled();
    expect(s.events.length).toBe(after);
    expect(s.clock.pending()).toBe(0);
    // Deleting the profile drops its throttle time.
    expect(s.service.inspect().sent).toBe(1);
    (await s.service.end(P))();
    expect(s.service.inspect().sent).toBe(0);
  });

  it('leaves no timer after 1,000 cycles with a coverage listener', async () => {
    const s = standIn(() => catchUpReply({}));
    for (let i = 0; i < 1_000; i++) {
      s.service.demand(P);
      await s.service.settled();
      s.clock.advance(INDEX_WINDOW_MS);
      await s.service.settled();
    }
    expect(s.clock.pending()).toBe(0);
    expect(s.listeners.size).toBe(0);
    expect(s.events.length).toBeGreaterThanOrEqual(1_000);
    expect(s.service.inspect()).toEqual({ windows: 0, last: 1, ending: 0, sent: 1 });
  });
});

describe('stopping a build', () => {
  /**
   * A setup whose catch-up holds at its first line until cancelled. It returns
   * once the worker has reported that line, so the slice is running, not queued.
   */
  async function held(): Promise<Setup & { slicesAtStop(): number }> {
    let reached = false;
    const s = setup({
      catchUpInput: { holdAt: 0 },
      wrap: (workers) => ({
        ...workers,
        run: (profile, contract, input, runOptions) =>
          workers.run(profile, contract, input, {
            ...runOptions,
            onProgress: (progress) => {
              if (contract.name === testIndexCatchUpContract.name) reached = true;
              runOptions?.onProgress?.(progress);
            },
          }),
      }),
    });
    await s.add(1);
    s.service.demand(s.w.profile);
    await vi.waitFor(() => expect(reached).toBe(true), { timeout: 20_000 });
    const count = s.runs.length;
    return { ...s, slicesAtStop: () => count };
  }

  it('stops within one slice on shutdown', async () => {
    const s = await held();
    await s.service.close();
    expect(s.runs.length).toBe(s.slicesAtStop());
    expect(s.clock.pending()).toBe(0);
    s.service.demand(s.w.profile);
    expect(s.runs.length).toBe(s.slicesAtStop());
  });

  it('stops within one slice for an update pause, and does not rebuild on resume', async () => {
    const s = await held();
    const hold = s.service.pause();
    await hold.drain(30_000);
    expect(s.runs.length).toBe(s.slicesAtStop());
    expect(s.service.coverage(s.w.profile)).toMatchObject({ building: false, stopped: 'paused' });
    s.service.demand(s.w.profile);
    expect(s.runs.length).toBe(s.slicesAtStop());
    hold.release();
    await s.service.settled();
    expect(s.runs.length).toBe(s.slicesAtStop());
    expect(s.clock.pending()).toBe(0);
  });

  it('closes the file and ends a thread busy with other work before an update pause reports drained', async () => {
    const s = setup();
    await s.add(1);
    s.service.demand(s.w.profile);
    await s.service.settled();
    // The window built and left the index open. Other work (an import or an
    // archive read) now holds the profile's thread when the pause begins.
    const other = new AbortController();
    let started = false;
    const running = s.pool
      .run(
        s.w.profile,
        untilCancelledContract,
        {},
        { signal: other.signal, onProgress: () => (started = true) },
      )
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 20_000 });
    const hold = s.service.pause();
    let drained = false;
    const draining = hold.drain(30_000).then(() => (drained = true));
    await new Promise((resolve) => setImmediate(resolve));
    // The other work's own pause ends it, as the imports' pause does beside the index.
    other.abort();
    await running;
    await draining;
    expect(drained).toBe(true);
    // The pool's own idle timer never fires here: the pause gave the thread up.
    expect(s.pool.threads()).toBe(0);
    expect(s.runs).not.toContain('history-index-close');
    // Nothing holds the index: its folder moves, on Windows too.
    const index = join(historyDir(s.w), 'index');
    renameSync(index, `${index}-moved`);
    renameSync(`${index}-moved`, index);
    hold.release();
    expect(s.clock.pending()).toBe(0);
  });

  it('leaves a running build alone through a release collection pause', async () => {
    const s = setup();
    for (let n = 1; n <= 3; n++) await s.add(n);
    const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
    s.service.demand(s.w.profile);
    const collection = await releaseCollectionPause({
      clients: [inert],
      historyIndex: s.service,
      upkeep: inert,
      retention: inert,
      programmes: inert,
      compilation: inert,
      catalogue: inert,
      markers: inert,
      sessions: inert,
      controls: inert,
      notebooks: inert,
      notifications: inert,
      cleanup: inert,
      connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
      reconciler: inert,
      refreshAccounts: () => {},
    })();
    await s.service.settled();
    collection.release();
    expect(s.service.coverage(s.w.profile)).toMatchObject({ known: 3, caughtUp: 3 });
  });

  it('closes the file and ends the worker before a deleted profile folder is moved, on Windows too', async () => {
    const s = await held();
    const history = profileDeletionHistory({
      profilesDir: s.w.profilesDir,
      removals: { countConversations: () => 0 },
      historyIndex: s.service,
    });
    const release = await history.end(s.w.profile);
    expect(s.pool.threads()).toBe(0);
    // A demand while the deletion holds the profile does nothing, though its row is still there.
    s.service.demand(s.w.profile);
    expect(s.service.inspect().windows).toBe(0);
    const dir = join(s.w.profilesDir, s.w.profile);
    const aside = join(s.w.profilesDir, `.deleting-0000000000000000-${s.w.profile}`);
    renameSync(dir, aside);
    // The route deletes the row and only then releases (routes/profiles.ts).
    s.profileRows.delete(s.w.profile);
    release();
    // A demand racing the deletion after that finds no row: no folder comes back.
    s.service.demand(s.w.profile);
    await s.service.settled();
    expect(existsSync(dir)).toBe(false);
    expect(s.service.inspect().windows).toBe(0);
    renameSync(aside, dir);
  });

  it('guards a deletion by the row and the hold, not by the folder', async () => {
    const s = await held();
    const history = profileDeletionHistory({
      profilesDir: s.w.profilesDir,
      removals: { countConversations: () => 0 },
      historyIndex: s.service,
    });
    const release = await history.end(s.w.profile);
    const dir = join(s.w.profilesDir, s.w.profile);
    const aside = join(s.w.profilesDir, `.deleting-0000000000000000-${s.w.profile}`);
    renameSync(dir, aside);
    // Released with the row still there (a deletion that failed after its rename):
    // the missing folder alone does not refuse the demand, so the route must
    // delete the row before it releases.
    release();
    s.service.demand(s.w.profile);
    expect(s.service.inspect().windows).toBe(1);
    await s.service.close();
    await s.pool.drainProfile(s.w.profile);
    rmSync(dir, { recursive: true, force: true });
    renameSync(aside, dir);
  });

  it('never treats a deletion leftover as a profile', async () => {
    const s = setup();
    const leftover = `.deleting-0000000000000000-${s.w.profile}`;
    mkdirSync(join(s.w.profilesDir, leftover), { recursive: true });
    s.service.demand(leftover);
    await s.service.settled();
    expect(s.runs).toEqual([]);
  });
});

describe('sharing the history threads', () => {
  it('serves a list read on a third profile within one slice while one imports and another builds', async () => {
    const pool = harness.pool({ clock: manualClock() });
    const events: string[] = [];
    let triggered: Promise<unknown> | null = null;
    const s = setup({
      pool,
      profile: 'bbbbbbbbbb',
      wrap: (workers) => ({
        ...workers,
        run: (profile, contract, input, runOptions) => {
          const slices = events.filter((e) => e === 'slice').length;
          const result = workers.run(profile, contract, input, {
            ...runOptions,
            onStart: () => {
              events.push('slice');
              runOptions?.onStart?.();
            },
          });
          if (triggered === null && slices === 6) {
            events.push('read-queued');
            triggered = pool.run(
              'cccccccccc',
              threadIdContract,
              {},
              {
                onStart: () => events.push('read'),
              },
            );
          }
          return result;
        },
      }),
    });
    for (let n = 1; n <= 24; n++) await s.add(n);
    const importing = new AbortController();
    let started = false;
    const running = pool
      .run(
        'aaaaaaaaaa',
        { ...untilCancelledContract, long: true },
        {},
        { signal: importing.signal, onProgress: () => (started = true) },
      )
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(started).toBe(true));
    s.service.demand(s.w.profile);
    await s.service.settled();
    await triggered;
    const queued = events.indexOf('read-queued');
    const served = events.indexOf('read');
    expect(served).toBeGreaterThan(queued);
    expect(
      events.slice(queued + 1, served).filter((e) => e === 'slice').length,
    ).toBeLessThanOrEqual(1);
    expect(pool.threads()).toBeLessThanOrEqual(2);
    importing.abort();
    await running;
  });
});

/** The corpus the gate builds: 200 MiB, as the roadmap names it, on every platform. */
const GATE_CORPUS_BYTES = 200 * 1024 * 1024;

describe('the event loop', () => {
  it(
    'keeps the daemon thread within the loop-delay gate while a synthetic corpus is built and searched',
    { timeout: 420_000 },
    async (context) => {
      const s = setup();
      const template = new ClaudeTranscriptBuilder(refFor(1));
      for (let i = 0; i < 1_000; i++) {
        template.user(`question ${i} ${'lorem ipsum dolor sit amet '.repeat(20)}`);
        template.assistant([textBlock(`answer ${i} ${'consectetur adipiscing elit '.repeat(20)}`)]);
      }
      const text = template.jsonl();
      const files = Math.max(1, Math.ceil(GATE_CORPUS_BYTES / Buffer.byteLength(text)));
      for (let n = 1; n <= files; n++) {
        const path = await s.add(n, new ClaudeTranscriptBuilder(refFor(n)));
        writeFileSync(path, text.replaceAll(refFor(1), refFor(n)));
      }
      const { verdict } = await gateLoopDelay(async () => {
        s.service.demand(s.w.profile);
        await s.service.settled();
      });
      expect(s.service.coverage(s.w.profile)).toMatchObject({
        known: files,
        caughtUp: files,
        stopped: 'caught_up',
      });
      console.log(
        `index build loop delay (${files} transcripts, ${Math.round((files * Buffer.byteLength(text)) / 1024 / 1024)} MiB): ${verdict.summary}`,
      );
      expectLoopDelayGate(verdict, (note) => context.skip(note));
      // Searches over the built corpus (M9a): the roadmap's "th", and a word in every message.
      const search = new HistorySearch({
        profilesDir: s.w.profilesDir,
        workers: s.pool,
        index: s.service,
        sessions: { linkedPlacements: () => new Map(), projectConversations: () => [] },
      });
      const answers: string[] = [];
      const searched = await gateLoopDelay(async () => {
        for (const q of ['th', 'lorem', 'th', 'lorem']) {
          const reply = await search.search(s.w.profile, { q, scope: 'all', limit: 20 });
          answers.push(`${q}: ${reply.conversations.length}${reply.cut ? ' cut' : ''}`);
        }
      });
      await search.close();
      console.log(`index search loop delay (${answers.join(', ')}): ${searched.verdict.summary}`);
      expectLoopDelayGate(searched.verdict, (note) => context.skip(note));
    },
  );
});

it('names the recent placement count D5 gives', () => {
  expect(INDEX_RECENT_PLACEMENTS).toBe(64);
  expect(INDEX_WINDOW_MS).toBe(120_000);
});
