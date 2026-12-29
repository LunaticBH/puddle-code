/**
 * The history index's demand window (memory and history M8b, roadmap D5):
 * nothing runs until a demand, the index is built one slice at a time for
 * 120 s after the last one, and everything the window started is gone when it
 * closes. A fake clock moves the window and the real worker does the work.
 * Every transcript here is synthetic.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { getEventListeners } from 'node:events';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_TRANSCRIPT_AGENTS } from '../../../src/agents/chat-transcripts.js';
import type { ConversationIndexRow } from '../../../src/db/stores/conversations.js';
import { profileDeletionHistory } from '../../../src/history/deletion.js';
import {
  INDEX_PRIORITY_WAITING,
  INDEX_RECENT_PLACEMENTS,
  INDEX_WINDOW_MS,
  IndexBuilder,
  type IndexClock,
} from '../../../src/history/index/builder.js';
import { INDEX_SOURCE_PAGE } from '../../../src/history/worker/tasks/index-contracts.js';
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
import { startHistoryWorker } from '../../helpers/history-worker-start.js';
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
  /** The profile's accounts the catalogue lists. A test may add one mid-pass. */
  accounts: Array<{ id: number; agent_type: string; config_dir: string }>;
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
  const accounts = [{ id: 1, agent_type: AGENT, config_dir: w.configDir }];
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
          list: (profile) => (profile === w.profile ? [...accounts] : []),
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
    accounts,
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

  it('starts a pass on an agent demand only when none runs and the last began 60 s ago (F1)', async () => {
    const s = standIn(() => catchUpReply({}));
    expect(s.service.demand(P, { repass: false })).toBe(true);
    await s.service.settled();
    // A new window's first agent demand starts its first pass.
    expect(s.catchUps()).toBe(1);
    // Agent demands every 2 s up to 58 s start none and keep the window open.
    for (let at = 2_000; at <= 58_000; at += 2_000) {
      s.clock.advance(2_000);
      expect(s.service.demand(P, { repass: false })).toBe(true);
      await s.service.settled();
    }
    expect(s.catchUps()).toBe(1);
    // At 60 s after the pass began, one more.
    s.clock.advance(2_000);
    expect(s.service.demand(P, { repass: false })).toBe(true);
    await s.service.settled();
    expect(s.catchUps()).toBe(2);
    // The owner's own rule is unchanged: within 10 s of that pass, none.
    s.clock.advance(9_000);
    expect(s.service.demand(P)).toBe(true);
    await s.service.settled();
    expect(s.catchUps()).toBe(2);
  });

  it('never queues an agent pass behind a running one', async () => {
    let service: HistoryIndexService | null = null;
    let first = true;
    const s = standIn(() => {
      if (first) {
        first = false;
        // 61 s into the owner's running pass.
        service!.demand(P, { repass: false });
      }
      return catchUpReply({});
    }, 61_000);
    service = s.service;
    s.service.demand(P);
    await s.service.settled();
    expect(s.catchUps()).toBe(1);
  });

  it('runs a pass asked for while its loop was ending (F1 review)', async () => {
    // A demand that lands after the loop's last step returned but before the
    // loop let go of its handle. The wrapper makes it at exactly that moment.
    const proto = IndexBuilder.prototype as unknown as { drive(): Promise<void> };
    const drive = proto.drive;
    let strand = true;
    proto.drive = async function (this: IndexBuilder) {
      await drive.call(this);
      if (strand) {
        strand = false;
        this.demand(true);
      }
    };
    cleanups.push(() => {
      proto.drive = drive;
    });
    const s = standIn(() => catchUpReply({}));
    s.service.demand(P, { repass: false });
    await s.service.settled();
    expect(strand).toBe(false);
    // The pass asked for in that gap ran, and nothing is left asked for.
    expect(s.catchUps()).toBe(2);
    expect(s.service.onPassEnd(P, () => {})).toBeNull();
    // An agent demand a minute later still starts its pass.
    s.clock.advance(60_000);
    expect(s.service.demand(P, { repass: false })).toBe(true);
    await s.service.settled();
    expect(s.catchUps()).toBe(3);
    expect(s.service.onPassEnd(P, () => {})).toBeNull();
  });

  it('calls a pass-end listener once, when the pass ends, with building already false', async () => {
    const s = standIn(() => catchUpReply({ known: 2 }));
    expect(s.service.onPassEnd(P, () => {})).toBeNull();
    s.service.demand(P);
    const seen: boolean[] = [];
    const remove = s.service.onPassEnd(P, () => seen.push(s.service.coverage(P).building));
    expect(remove).not.toBeNull();
    let removedCalls = 0;
    const removed = s.service.onPassEnd(P, () => (removedCalls += 1));
    removed!();
    removed!();
    await s.service.settled();
    expect(seen).toEqual([false]);
    expect(removedCalls).toBe(0);
    remove!();
    expect(s.service.onPassEnd(P, () => {})).toBeNull();
    // The builder holds nothing after the pass.
    const held = (s.service as unknown as { windows: Map<string, { passEndsHeld: number }> })
      .windows;
    expect(held.get(P)!.passEndsHeld).toBe(0);
  });

  it('calls pass-end listeners at once when the window ends', async () => {
    for (const stop of ['pause', 'end', 'close'] as const) {
      const s = standIn(() => catchUpReply({}));
      s.service.demand(P);
      let called = 0;
      expect(s.service.onPassEnd(P, () => (called += 1))).not.toBeNull();
      const done =
        stop === 'pause'
          ? s.service.pause().drain(30_000)
          : stop === 'end'
            ? s.service.end(P)
            : s.service.close();
      expect(called).toBe(1);
      expect(s.service.onPassEnd(P, () => {})).toBeNull();
      await done;
      expect(called).toBe(1);
    }
  });

  it('says whether a window is open', async () => {
    const s = standIn(() => catchUpReply({}));
    expect(s.service.windowOpen(P)).toBe(false);
    s.service.demand(P);
    expect(s.service.windowOpen(P)).toBe(true);
    await s.service.settled();
    expect(s.service.windowOpen(P)).toBe(true);
    const hold = s.service.pause();
    expect(s.service.windowOpen(P)).toBe(false);
    await hold.drain(30_000);
    hold.release();
    s.service.demand(P);
    await s.service.settled();
    expect(s.service.windowOpen(P)).toBe(true);
    const ending = s.service.end(P);
    expect(s.service.windowOpen(P)).toBe(false);
    const release = await ending;
    expect(s.service.windowOpen(P)).toBe(false);
    release();
    s.service.demand(P);
    expect(s.service.windowOpen(P)).toBe(true);
    await s.service.settled();
    await s.service.close();
    expect(s.service.windowOpen(P)).toBe(false);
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

/**
 * A service on a stand-in worker for priorities (M9b): every request is
 * recorded with its input, a test scripts the replies of the catch-ups that
 * name a `chat`, the pass has `passLeft` indexed slices before it is caught up,
 * and `hold(name)` makes the next request of that name wait until released.
 */
function priorityStandIn(ids: number[] = [1, 2, 3]) {
  const clock = indexClock();
  const sent: Array<{ name: string; input: Record<string, unknown> }> = [];
  const holds = new Map<string, { promise: Promise<void>; reached: boolean }>();
  const script = {
    chat: [] as Array<Record<string, unknown>>,
    passLeft: 0,
    sources: null as Record<string, unknown> | null,
  };
  const rows: ConversationIndexRow[] = ids.map((id) => ({
    id,
    agent_type: AGENT,
    agent_session_ref: refFor(id),
    native_cwd: join(process.platform === 'win32' ? 'C:\\work' : '/work', 'project'),
    native_title: null,
    preferred_account_id: 1,
    native_updated_at: '2026-01-01T00:00:00.000Z',
  }));
  const accounts = [{ id: 1, agent_type: AGENT, config_dir: '/unused/one' }];
  const service = new HistoryIndexService({
    profilesDir: '/unused',
    workers: {
      run: async (_profile, contract, input, options) => {
        sent.push({ name: contract.name, input: input as Record<string, unknown> });
        options?.onStart?.();
        const held = holds.get(contract.name);
        if (held && !held.reached) {
          held.reached = true;
          await held.promise;
        }
        await new Promise((resolve) => setImmediate(resolve));
        const request = input as { chat?: number };
        switch (contract.name) {
          case 'history-index-open':
            return { state: 'ready', rebuilt: null } as never;
          case 'history-index-chat-sources':
            return (script.sources ?? {
              state: 'ready',
              added: 0,
              changed: 0,
              removed: 0,
            }) as never;
          case 'history-index-archive-sources':
            return {
              state: 'ready',
              added: 0,
              changed: 0,
              reindex: 0,
              removed: 0,
              next: null,
            } as never;
          case 'history-index-catch-up':
            if (request.chat !== undefined)
              return catchUpReply({ outcome: 'indexed', ...(script.chat.shift() ?? {}) }) as never;
            if (script.passLeft > 0) {
              script.passLeft -= 1;
              return catchUpReply({ outcome: 'indexed', waiting: 1, known: 3 }) as never;
            }
            return catchUpReply({ known: 3 }) as never;
          default:
            return { closed: true } as never;
        }
      },
      idle: () => true,
      release: async () => {},
      releaseWhenIdle: async () => {},
      drainProfile: async () => {},
    },
    catalogue: {
      conversations: {
        indexPage: (_profile, after, limit) => rows.filter((row) => row.id > after).slice(0, limit),
      },
      accounts: { list: () => [...accounts] },
      hasTranscript: (agent) => agent === AGENT,
      home: '/home',
      daemonCwd: '/cwd',
      profilesDir: '/unused',
    },
    recent: () => [],
    profileExists: (id) => id === '0123456789',
    clock,
  });
  cleanups.push(() => service.close());
  return {
    clock,
    service,
    sent,
    script,
    rows,
    accounts,
    /** Holds the next request named `name` until the returned release. */
    hold(name: string): () => void {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => (release = resolve));
      holds.set(name, { promise, reached: false });
      return release;
    },
    reached: (name: string) => holds.get(name)?.reached === true,
    /** What was sent from `from` on, as names with the chat or source ids they named. */
    names(from = 0): string[] {
      return sent.slice(from).map(({ name, input }) => {
        const short = name.replace('history-index-', '');
        if (name === 'history-index-catch-up')
          return input.chat === undefined ? short : `${short}:${String(input.chat)}`;
        if (name === 'history-index-chat-sources') {
          const sources = (input.sources as Array<{ id: number }>).map((s) => s.id).join(',');
          return input.last === true ? `${short}:last` : `${short}:[${sources}]`;
        }
        return short;
      });
    },
  };
}

describe('one source first (M9b)', () => {
  const P = '0123456789';

  it('serves a priority ahead of the pass next slice, and the pass gets a slice between two', async () => {
    const s = priorityStandIn();
    s.script.passLeft = 2;
    const release = s.hold('history-index-open');
    s.service.demand(P);
    await vi.waitFor(() => expect(s.reached('history-index-open')).toBe(true));
    const first = s.service.prioritise(P, 2, 10_000);
    const second = s.service.prioritise(P, 3, 10_000);
    release();
    expect(await first).toBe('caught_up');
    expect(await second).toBe('caught_up');
    await s.service.settled();
    expect(s.names()).toEqual([
      'open',
      // The first priority before the pass's next slice, its own slices never through the hook.
      'chat-sources:[2]',
      'catch-up:2',
      'chat-sources:last',
      // The pass got one slice before the second.
      'chat-sources:[3]',
      'catch-up:3',
      'archive-sources',
      'catch-up',
      'catch-up',
      'catch-up',
    ]);
    // Inside the pass's span the first used its sweep and accounts, with no recheck.
    // The second came after the last page had settled: a fresh, larger sweep.
    const pages = s.sent.filter((entry) => entry.name === 'history-index-chat-sources');
    expect(pages[0]!.input.sweep).toBe(pages[1]!.input.sweep);
    expect(pages[0]!.input.accounts).toEqual(pages[1]!.input.accounts);
    expect(pages[2]!.input.sweep as number).toBeGreaterThan(pages[1]!.input.sweep as number);
    for (const page of [pages[0]!, pages[2]!]) {
      expect(page.input.last).toBe(false);
      expect(page.input).not.toHaveProperty('recheck');
    }
  });

  it('runs a small loop with no pass running, and a demand during it still gets its full pass', async () => {
    const s = priorityStandIn();
    s.service.demand(P);
    await s.service.settled();
    let from = s.sent.length;
    expect(await s.service.prioritise(P, 2, 10_000)).toBe('caught_up');
    await s.service.settled();
    expect(s.names(from)).toEqual(['open', 'chat-sources:[2]', 'catch-up:2']);
    // Outside a pass a priority takes a fresh sweep.
    const sweeps = s.sent
      .filter((entry) => entry.name === 'history-index-chat-sources')
      .map((entry) => entry.input.sweep as number);
    expect(sweeps[1]).toBeGreaterThan(sweeps[0]!);

    from = s.sent.length;
    const release = s.hold('history-index-catch-up');
    const word = s.service.prioritise(P, 3, 60_000);
    await vi.waitFor(() => expect(s.reached('history-index-catch-up')).toBe(true));
    // Past the repass time, so the demand asks for a pass.
    s.clock.advance(10_000);
    s.service.demand(P);
    release();
    expect(await word).toBe('caught_up');
    await s.service.settled();
    expect(s.names(from)).toEqual([
      'open',
      'chat-sources:[3]',
      'catch-up:3',
      // The demand that came meanwhile gets its full pass.
      'open',
      'chat-sources:last',
      'archive-sources',
      'catch-up',
    ]);
  });

  it('maps each catch-up outcome to its word, and calls a deferred source once', async () => {
    const cases: Array<[Array<Record<string, unknown>>, string, number]> = [
      [[{ more: true }, {}], 'caught_up', 2],
      [[{ outcome: 'reset', more: true }, { outcome: 'reset' }], 'caught_up', 2],
      [[{ outcome: 'refused' }], 'not_a_source', 1],
      [[{ outcome: 'deferred', more: true }], 'unavailable', 1],
      [[{ outcome: 'missing' }], 'unavailable', 1],
      [[{ outcome: 'removed', more: true }], 'unavailable', 1],
      [[{ outcome: 'none' }], 'unavailable', 1],
      [[{ state: 'index_full' }], 'not_done', 1],
      [[{ state: 'storage_low' }], 'not_done', 1],
      [[{ more: true }, { state: 'unavailable' }], 'not_done', 2],
    ];
    for (const [replies, word, calls] of cases) {
      const s = priorityStandIn();
      s.service.demand(P);
      await s.service.settled();
      s.script.chat = [...replies];
      expect(await s.service.prioritise(P, 2, 10_000), JSON.stringify(replies)).toBe(word);
      await s.service.settled();
      expect(s.names().filter((name) => name === 'catch-up:2').length).toBe(calls);
    }
  });

  it('leaves coverage as the last pass reported it while a small loop runs, and through a window end', async () => {
    const s = priorityStandIn();
    // The pass stops at a full index.
    s.script.sources = { state: 'index_full', added: 0, changed: 0, removed: 0 };
    s.service.demand(P);
    await s.service.settled();
    expect(s.service.coverage(P)).toMatchObject({ building: false, stopped: 'index_full' });
    s.script.sources = null;
    const release = s.hold('history-index-catch-up');
    // Released before the service closes, should an assertion below fail.
    cleanups.push(release);
    const word = s.service.prioritise(P, 2, 10_000);
    await vi.waitFor(() => expect(s.reached('history-index-catch-up')).toBe(true));
    // A priority's small loop is not a build, and does not hide why the index stopped.
    expect(s.service.coverage(P)).toMatchObject({ building: false, stopped: 'index_full' });
    // The window ends while the small loop runs: the stop reason stays.
    s.clock.advance(INDEX_WINDOW_MS);
    release();
    expect(await word).toBe('not_done');
    await s.service.settled();
    expect(s.service.coverage(P)).toMatchObject({ building: false, stopped: 'index_full' });
  });

  it('is not a source when the page does not hold exactly that conversation, and sends no page', async () => {
    const s = priorityStandIn([1, 3]);
    s.service.demand(P);
    await s.service.settled();
    const from = s.sent.length;
    // No row 2: the page after 1 holds row 3, another conversation.
    expect(await s.service.prioritise(P, 2, 10_000)).toBe('not_a_source');
    // A row the source rules refuse.
    s.rows[1]!.native_cwd = '/home';
    expect(await s.service.prioritise(P, 3, 10_000)).toBe('not_a_source');
    await s.service.settled();
    expect(s.names(from).filter((name) => name.startsWith('chat-sources'))).toEqual([]);
    expect(s.names(from).filter((name) => name.startsWith('catch-up'))).toEqual([]);
  });

  it('answers not_done when the source page fails, and sends no catch-up', async () => {
    const s = priorityStandIn();
    s.service.demand(P);
    await s.service.settled();
    const from = s.sent.length;
    s.script.sources = { state: 'index_full', added: 0, changed: 0, removed: 0 };
    expect(await s.service.prioritise(P, 2, 10_000)).toBe('not_done');
    await s.service.settled();
    expect(s.names(from)).toEqual(['open', 'chat-sources:[2]']);
  });

  it('resolves not_done on its timeout and on an abort, lets the slice in flight finish and sends nothing more', async () => {
    for (const how of ['timeout', 'abort'] as const) {
      const s = priorityStandIn();
      s.service.demand(P);
      await s.service.settled();
      const from = s.sent.length;
      s.script.chat = [{ more: true }, { more: true }];
      const release = s.hold('history-index-catch-up');
      const abort = new AbortController();
      const word = s.service.prioritise(P, 2, 100, abort.signal);
      await vi.waitFor(() => expect(s.reached('history-index-catch-up')).toBe(true));
      if (how === 'timeout') s.clock.advance(100);
      else abort.abort();
      expect(await word, how).toBe('not_done');
      release();
      await s.service.settled();
      expect(s.names(from), how).toEqual(['open', 'chat-sources:[2]', 'catch-up:2']);
      // Only the window's own timer is left.
      expect(s.clock.pending(), how).toBe(1);
      expect(s.service.prioritiesHeld(), how).toBe(0);
    }
  });

  it('answers at once for an aborted signal, a refused window and a full line, sending nothing', async () => {
    const s = priorityStandIn();
    const aborted = new AbortController();
    aborted.abort();
    s.service.demand(P);
    await s.service.settled();
    const from = s.sent.length;
    expect(await s.service.prioritise(P, 2, 10_000, aborted.signal)).toBe('not_done');
    const hold = s.service.pause();
    expect(await s.service.prioritise(P, 2, 10_000)).toBe('not_done');
    await hold.drain(30_000);
    expect(await s.service.prioritise(P, 2, 10_000)).toBe('not_done');
    hold.release();
    expect(await s.service.prioritise('fedcba9876', 2, 10_000)).toBe('not_done');
    expect(s.names(from)).toEqual([]);
    // The line is bounded: past it a priority is not done at once.
    const release = s.hold('history-index-open');
    s.service.demand(P);
    await vi.waitFor(() => expect(s.reached('history-index-open')).toBe(true));
    const waiting = Array.from({ length: INDEX_PRIORITY_WAITING }, () =>
      s.service.prioritise(P, 2, 10_000),
    );
    expect(await s.service.prioritise(P, 2, 10_000)).toBe('not_done');
    release();
    expect(await Promise.all(waiting)).toEqual(Array(INDEX_PRIORITY_WAITING).fill('caught_up'));
  });

  it('resolves the waiting priorities not_done when the window ends, and sends nothing for them', async () => {
    const s = priorityStandIn();
    const release = s.hold('history-index-open');
    s.service.demand(P);
    await vi.waitFor(() => expect(s.reached('history-index-open')).toBe(true));
    const words = [2, 3, 1].map((id) => s.service.prioritise(P, id, 10_000));
    const ended = s.service.end(P);
    expect(await Promise.all(words)).toEqual(['not_done', 'not_done', 'not_done']);
    release();
    (await ended)();
    expect(s.names()).toEqual(['open']);
    expect(s.service.prioritiesHeld()).toBe(0);
  });

  it('leaves no timer, listener or entry after 1,000 priorities', async () => {
    const s = priorityStandIn();
    s.service.demand(P);
    await s.service.settled();
    const signals: AbortSignal[] = [];
    for (let i = 0; i < 1_000; i++) {
      const abort = new AbortController();
      signals.push(abort.signal);
      const word = s.service.prioritise(P, 2, 10_000, abort.signal);
      if (i % 3 === 0) abort.abort();
      if (i % 3 === 1) s.clock.advance(10_000);
      await word;
      await s.service.settled();
    }
    s.clock.advance(INDEX_WINDOW_MS);
    await s.service.settled();
    expect(s.clock.pending()).toBe(0);
    expect(s.service.prioritiesHeld()).toBe(0);
    expect(signals.every((signal) => getEventListeners(signal, 'abort').length === 0)).toBe(true);
  });

  it('keeps a source a priority sends during a pass, and the recorded accounts do not flip', async () => {
    // Two catalogue pages: the priority arrives between them, just before the last.
    const count = INDEX_SOURCE_PAGE + 1;
    const priorities: Array<Promise<string>> = [];
    const pages: Array<Record<string, unknown>> = [];
    const s: Setup = setup({
      wrap: (workers) => ({
        ...workers,
        run: async (profile, contract, input, runOptions) => {
          if (contract.name === 'history-index-chat-sources')
            pages.push(input as Record<string, unknown>);
          const reply = await workers.run(profile, contract, input, runOptions);
          const page = input as { last?: boolean; sources?: unknown[] };
          if (
            contract.name === 'history-index-open' ||
            (contract.name === 'history-index-chat-sources' &&
              page.last === false &&
              (page.sources?.length ?? 0) > 1)
          ) {
            // An account added after the pass read its accounts: a fresh read would differ.
            if (contract.name !== 'history-index-open')
              s.accounts.push({ id: 2, agent_type: AGENT, config_dir: s.w.configDir });
            priorities.push(s.service.prioritise(s.w.profile, count, 10_000));
          }
          return reply;
        },
      }),
    });
    for (let n = 1; n <= count; n++) {
      if (n === count) await s.add(n);
      else
        s.rows.push({
          id: n,
          agent_type: AGENT,
          agent_session_ref: refFor(n),
          native_cwd: join(s.w.top, 'work', 'project'),
          native_title: null,
          preferred_account_id: 1,
          native_updated_at: '2026-01-01T00:00:00.000Z',
        });
    }
    s.rows.sort((a, b) => a.id - b.id);
    s.service.demand(s.w.profile);
    await s.service.settled();
    expect(await Promise.all(priorities)).toEqual(['caught_up', 'caught_up']);
    const sources = (await s.w.query(null)).sources;
    // Without the pass's sweep the last page would have marked it gone.
    expect(sources.find((source) => source.key === String(count))).toMatchObject({
      state: 'live',
    });
    expect((await s.w.query('question')).rows).toHaveLength(1);
    // Every page, the priorities' included, named the pass's sweep and accounts.
    expect(pages.map((page) => page.last)).toEqual([false, false, false, true]);
    for (const page of pages) {
      expect(page.sweep).toBe(pages[3]!.sweep);
      expect(page.accounts).toEqual(pages[0]!.accounts);
    }
  });

  it('calls a deferred source once, so its tries rise by one', async () => {
    const faults: Record<string, unknown> = {};
    const s = setup({ catchUpInput: faults });
    await s.add(1);
    s.service.demand(s.w.profile);
    await s.service.settled();
    faults.faults = [{ call: 'locate', suffix: s.w.configDir, code: 'EMFILE' }];
    expect(await s.service.prioritise(s.w.profile, 1, 10_000)).toBe('unavailable');
    expect((await s.w.query(null)).sources[0]).toMatchObject({ key: '1', tries: 1, dirty: 1 });
    delete faults.faults;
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
      // The worker starts before the window: its one-off start is gated by
      // its own case in `worker/stop.test.ts`, not by this build's gate.
      const worker = await startHistoryWorker(s.pool, s.w.profile);
      const { verdict } = await gateLoopDelay(async () => {
        s.service.demand(s.w.profile);
        await s.service.settled();
      });
      await worker.expectSameWorker();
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
      // The search window needs no start: the build's worker still serves
      // this profile (the window and the pool idle on manual clocks).
      await worker.expectSameWorker();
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
