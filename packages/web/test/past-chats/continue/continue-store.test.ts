import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryContinue } from '@puddle/shared';
import { ApiError } from '../../../src/lib/transport/api';
import type { HistoryEvent } from '../../../src/lib/transport/ws';
import {
  ContinueStore,
  continueView,
  dismissOnContinueAgain,
  openOnDone,
  type ContinueDeps,
  type ContinueRow,
  type ContinueSnapshot,
  type ContinueView,
} from '../../../src/features/past-chats/continue/continue-store';

const PROFILE = 'aaaaaaaaaa';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const SESSION = '11111111-1111-4111-8111-111111111111';

const STARTED = '2026-12-19T10:00:00.000Z';
const ENDED = '2026-12-19T10:05:00.000Z';

function running(id: string, uuid: string, change: Partial<HistoryContinue> = {}): HistoryContinue {
  return {
    id,
    uuid,
    name: 'n',
    account_id: 1,
    state: 'running',
    step: 'building',
    built: null,
    progress: null,
    project_id: null,
    session_id: null,
    launch: null,
    error: null,
    folder_left: false,
    started_at: STARTED,
    ended_at: null,
    ...change,
  };
}

function done(id: string, uuid: string, change: Partial<HistoryContinue> = {}): HistoryContinue {
  return running(id, uuid, {
    state: 'done',
    step: 'starting',
    built: { parts: 3, tokens: 120 },
    project_id: 'cccccccccc',
    session_id: SESSION,
    launch: { state: 'started' },
    ended_at: ENDED,
    ...change,
  });
}

function failed(id: string, uuid: string): HistoryContinue {
  return running(id, uuid, {
    state: 'failed',
    step: 'removing',
    error: { code: 'continue_failed', status: 500 },
    ended_at: ENDED,
  });
}

function cancelled(id: string, uuid: string): HistoryContinue {
  return running(id, uuid, { state: 'cancelled', step: 'removing', ended_at: ENDED });
}

const ID = {
  a1: 'a100000000000001',
  a0: 'a000000000000000',
  b1: 'b100000000000001',
  b0: 'b000000000000000',
  x9: 'f900000000000009',
};
const a1 = running(ID.a1, A);
const a0 = done(ID.a0, A);
const b1 = running(ID.b1, B);
const b0 = done(ID.b0, B);

/** The snapshot every view case starts from. */
const BASE: ContinueSnapshot = {
  chat: A,
  looked: true,
  running: null,
  last: null,
  held: null,
  heldUuid: null,
  heldName: null,
  heldState: null,
  starting: false,
  startingUuid: null,
  unsure: false,
  refusal: null,
  cancel: null,
  connected: true,
  lookFailed: false,
};
const held = (id: string, uuid = A): Partial<ContinueSnapshot> => ({
  held: id,
  heldUuid: uuid,
  heldName: 'n',
});
const snap = (...changes: Array<Partial<ContinueSnapshot>>): ContinueSnapshot =>
  Object.assign({}, BASE, ...changes);

interface Pending<T> {
  resolve(value: T): void;
  reject(error: unknown): void;
}

function host(options: { connected?: boolean } = {}) {
  const lists: Array<Pending<unknown>> = [];
  const starts: Array<Pending<HistoryContinue> & { uuid: string; name: string }> = [];
  const cancels: Array<Pending<void> & { id: string }> = [];
  const events = new Set<(event: HistoryEvent) => void>();
  const connections = new Set<(connected: boolean) => void>();
  const invalidated: Array<readonly unknown[]> = [];
  const removed: Array<readonly unknown[]> = [];
  let connected = options.connected ?? true;
  const deps: ContinueDeps = {
    start: (uuid, body) =>
      new Promise((resolve, reject) => starts.push({ uuid, name: body.name, resolve, reject })),
    list: () => new Promise((resolve, reject) => lists.push({ resolve, reject })),
    cancel: (id) => new Promise((resolve, reject) => cancels.push({ id, resolve, reject })),
    listen: (listener) => {
      events.add(listener);
      return () => events.delete(listener);
    },
    onConnection: (listener) => {
      connections.add(listener);
      return () => connections.delete(listener);
    },
    isConnected: () => connected,
    invalidate: (key) => invalidated.push(key),
    removeQueries: (key) => removed.push(key),
  };
  const store = new ContinueStore(PROFILE, deps);
  const emit = (
    id: string,
    state: HistoryContinue['state'],
    step: HistoryContinue['step'],
    progress: HistoryContinue['progress'] = null,
    profile = PROFILE,
  ) => {
    for (const listener of [...events])
      listener({ t: 'history-continue', profile_id: profile, id, state, step, progress });
  };
  const connection = (value: boolean) => {
    connected = value;
    for (const listener of [...connections]) listener(value);
  };
  /** Answers the newest look. */
  const answer = async (running: HistoryContinue | null, last: HistoryContinue | null) => {
    lists.at(-1)!.resolve({ running, last });
    await flush();
  };
  const requests = () => lists.length + starts.length + cancels.length;
  return {
    store,
    deps,
    lists,
    starts,
    cancels,
    events,
    connections,
    invalidated,
    removed,
    emit,
    connection,
    answer,
    requests,
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
const refused = (code: string, status = 409, details?: Record<string, unknown>) =>
  new ApiError(status, code, 'refused', details);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe('continueView, table-driven (D9)', () => {
  const cases: Array<
    [number, ContinueSnapshot, string | null, ContinueRow, (view: ContinueView) => void]
  > = [
    [1, snap({ looked: false, running: a1 }), null, 'Q1', () => undefined],
    [
      2,
      snap({ running: a1 }),
      null,
      'Q2',
      (view) => expect(view.kind === 'running' && view.operation).toBe(a1),
    ],
    [3, snap({ running: a1, starting: true, startingUuid: A }), null, 'Q2', () => undefined],
    [
      4,
      snap({ starting: true, startingUuid: A, last: a0 }),
      null,
      'Q3',
      (view) => expect(view.kind === 'form' && view.starting).toBe('this'),
    ],
    [5, snap({ starting: true, startingUuid: B, last: a0 }), null, 'Q7', () => undefined],
    [6, snap({ unsure: true, last: a0 }), null, 'Q4', () => undefined],
    [7, snap({ unsure: true, last: a0, running: a1 }), null, 'Q2', () => undefined],
    [
      8,
      snap(held(ID.x9), { heldState: 'running' }),
      null,
      'Q5',
      (view) => expect(view.kind === 'restart' && view.name).toBe('n'),
    ],
    [9, snap(held(ID.x9), { heldState: 'running', looked: false }), null, 'Q1', () => undefined],
    [10, snap(held(ID.x9), { heldState: 'running', unsure: true }), null, 'Q4', () => undefined],
    [11, snap(held(ID.x9), { heldState: 'done' }), null, 'Q8', () => undefined],
    [12, snap(held(ID.x9, B), { heldState: 'running' }), null, 'Q8', () => undefined],
    [
      13,
      snap(held(ID.x9), { heldState: 'running', last: b0 }),
      null,
      'Q6',
      (view) => expect(view.kind === 'replaced' && view.name).toBe('n'),
    ],
    [14, snap(held(ID.x9), { heldState: 'running', running: b1 }), null, 'Q6', () => undefined],
    [15, snap(held(ID.x9), { heldState: 'running', last: a0 }), null, 'Q6', () => undefined],
    [16, snap(held(ID.x9), { heldState: 'failed', last: b0 }), null, 'Q8', () => undefined],
    [
      17,
      snap({ last: a0 }),
      null,
      'Q7',
      (view) => expect(view.kind === 'ended' && view.operation).toBe(a0),
    ],
    [18, snap({ last: a0 }), ID.a0, 'Q8', () => undefined],
    [19, snap({ last: a0 }, held(ID.a0), { heldState: 'done' }), null, 'Q7', () => undefined],
    [20, snap({ last: b0 }), null, 'Q8', () => undefined],
    [21, snap(), null, 'Q8', () => undefined],
    [
      22,
      snap({ running: b1, starting: true, startingUuid: B }),
      null,
      'Q8',
      (view) => {
        expect(view.kind === 'form' && view.other).toBe(b1);
        expect(view.kind === 'form' && view.starting).toBe('other');
      },
    ],
  ];

  it.each(cases)('case %i gives its row', (_n, snapshot, dismissed, row, check) => {
    const view = continueView(snapshot, dismissed);
    expect(view.row).toBe(row);
    expect(view.lookFailed).toBe(false);
    check(view);
  });

  it('carries the look failure into every view', () => {
    for (const [, snapshot, dismissed] of cases)
      expect(continueView({ ...snapshot, lookFailed: true }, dismissed).lookFailed).toBe(true);
  });

  it('carries the refusal and looked on a form', () => {
    const view = continueView(snap({ refusal: { code: 'project_exists', details: null } }), null);
    expect(view).toMatchObject({ kind: 'form', looked: true, starting: null, other: null });
    expect(view.kind === 'form' && view.refusal?.code).toBe('project_exists');
  });
});

describe('continueView, exhaustive (D9)', () => {
  const kindOf: Record<ContinueRow, ContinueView['kind']> = {
    Q1: 'form',
    Q2: 'running',
    Q3: 'form',
    Q4: 'unsure',
    Q5: 'restart',
    Q6: 'replaced',
    Q7: 'ended',
    Q8: 'form',
  };
  const a1Done = done(ID.a1, A);

  it('gives exactly one stable view of the right kind for every input', () => {
    const rows = new Set<ContinueRow>();
    let count = 0;
    for (const chat of [A, null])
      for (const looked of [true, false])
        for (const runningOp of [null, a1, b1])
          for (const lastOp of [null, a0, b0, a1Done])
            for (const [heldId, heldUuid] of [
              [null, null],
              [ID.a1, A],
              [ID.a0, A],
              [ID.x9, A],
              [ID.x9, B],
            ] as const)
              for (const heldState of [null, 'running', 'done'] as const)
                for (const [starting, startingUuid] of [
                  [false, null],
                  [true, A],
                  [true, B],
                ] as const)
                  for (const unsure of [false, true])
                    for (const lookFailed of [false, true])
                      for (const dismissed of [null, ID.a0, ID.a1]) {
                        const s: ContinueSnapshot = {
                          ...BASE,
                          chat,
                          looked,
                          running: runningOp,
                          last: lastOp,
                          held: heldId,
                          heldUuid,
                          heldName: heldId === null ? null : 'n',
                          heldState,
                          starting,
                          startingUuid,
                          unsure,
                          lookFailed,
                        };
                        const view = continueView(s, dismissed);
                        expect(kindOf[view.row]).toBe(view.kind);
                        expect(view.lookFailed).toBe(lookFailed);
                        expect(continueView(s, dismissed)).toEqual(view);
                        rows.add(view.row);
                        count += 1;
                      }
    expect(count).toBe(2 * 2 * 3 * 4 * 5 * 3 * 3 * 2 * 2 * 3);
    expect([...rows].sort()).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8']);
  });
});

describe('the effects (D9)', () => {
  it('E1 opens only the done, started continue this dialog sent', () => {
    const path = `/project/cccccccccc/session/${SESSION}`;
    const ended = (operation: HistoryContinue) => continueView(snap({ last: operation }), null);
    expect(openOnDone(ID.a0, ended(a0))).toBe(path);
    expect(openOnDone(null, ended(a0))).toBeNull();
    expect(openOnDone(ID.x9, ended(a0))).toBeNull();
    expect(
      openOnDone(
        ID.a0,
        ended(
          done(ID.a0, A, {
            launch: { state: 'not_started', code: 'agent_launch_failed', status: 409 },
          }),
        ),
      ),
    ).toBeNull();
    expect(openOnDone(ID.a0, ended(failed(ID.a0, A)))).toBeNull();
    expect(openOnDone(ID.a0, ended(cancelled(ID.a0, A)))).toBeNull();
    expect(openOnDone(ID.a1, continueView(snap({ running: a1 }), null))).toBeNull();
  });

  it('E1 resolves the 202 id only, never a refusal, a lost reply or a second call', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, null);
    const first = h.store.start('n', 1);
    const second = h.store.start('n', 1);
    expect(h.starts).toHaveLength(1);
    await expect(second).resolves.toBeNull();
    h.starts[0]!.resolve(a1);
    await expect(first).resolves.toBe(ID.a1);

    const refusedStart = host();
    refusedStart.store.attach(A);
    await refusedStart.answer(null, null);
    const refusedPromise = refusedStart.store.start('n', 1);
    refusedStart.starts[0]!.reject(refused('project_exists'));
    await expect(refusedPromise).resolves.toBeNull();

    const lost = host();
    lost.store.attach(A);
    await lost.answer(null, null);
    const lostPromise = lost.store.start('n', 1);
    lost.starts[0]!.reject(new TypeError('network'));
    await expect(lostPromise).resolves.toBeNull();
    // The look after the lost start finds it running: it is held, while start resolved null.
    await lost.answer(a1, null);
    expect(lost.store.getSnapshot()).toMatchObject({ held: ID.a1, unsure: false });
    expect(continueView(lost.store.getSnapshot(), null).row).toBe('Q2');
  });

  it('E1 has the sent id before the settle notifies, when a look already read it done', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, null);
    let sent: string | null = null;
    const opened: Array<string | null> = [];
    // A subscriber stands for React: it renders and runs E1 as soon as it is notified.
    h.store.subscribe(() => {
      const s = h.store.getSnapshot();
      if (!s.starting) opened.push(openOnDone(sent, continueView(s, null)));
    });
    const start = h.store.start('n', 1, (id) => {
      sent = id;
    });
    // The continue ends, and a look reads it done, before the 202 is handled.
    h.emit(ID.a1, 'done', 'starting');
    await h.answer(null, done(ID.a1, A));
    expect(continueView(h.store.getSnapshot(), null).row).toBe('Q3');
    h.starts[0]!.resolve(a1);
    await expect(start).resolves.toBe(ID.a1);
    expect(opened).toEqual([`/project/cccccccccc/session/${SESSION}`]);

    // A refused or lost start records nothing.
    const refusedStart = host();
    refusedStart.store.attach(A);
    await refusedStart.answer(null, null);
    const onSent = vi.fn();
    const refusedPromise = refusedStart.store.start('n', 1, onSent);
    refusedStart.starts[0]!.reject(refused('project_exists'));
    await expect(refusedPromise).resolves.toBeNull();
    expect(onSent).not.toHaveBeenCalled();
  });

  it('E2 clears the held continue only by the clear rule and forget', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, a0);
    // A look of A's ended continue does not hold it: only a running one is held.
    expect(h.store.getSnapshot().held).toBeNull();

    // Held a0 read done, then a look with nothing: cleared.
    const doneHeld = host();
    doneHeld.store.attach(A);
    await doneHeld.answer(a1, null);
    doneHeld.emit(ID.a1, 'done', 'starting');
    await doneHeld.answer(null, done(ID.a1, A));
    expect(doneHeld.store.getSnapshot()).toMatchObject({ held: ID.a1, heldState: 'done' });
    doneHeld.store.checkAgain();
    await doneHeld.answer(null, null);
    expect(doneHeld.store.getSnapshot()).toMatchObject({
      held: null,
      heldUuid: null,
      heldName: null,
      heldState: null,
    });

    // Read failed, then a look with another chat's last: cleared.
    const failedHeld = host();
    failedHeld.store.attach(A);
    await failedHeld.answer(a1, null);
    failedHeld.store.checkAgain();
    await failedHeld.answer(null, failed(ID.a1, A));
    expect(failedHeld.store.getSnapshot().heldState).toBe('failed');
    failedHeld.store.checkAgain();
    await failedHeld.answer(null, b0);
    expect(failedHeld.store.getSnapshot().held).toBeNull();

    // Read running, then a look with nothing: kept, so the dialog can say Puddle restarted.
    const restarted = host();
    restarted.store.attach(A);
    await restarted.answer(a1, null);
    restarted.store.checkAgain();
    await restarted.answer(null, null);
    expect(restarted.store.getSnapshot()).toMatchObject({ held: ID.a1, heldState: 'running' });
    expect(continueView(restarted.store.getSnapshot(), null).row).toBe('Q5');
  });

  it('E2 forget clears this chat held continue and every refusal, sending nothing', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(a1, null);
    const sent = h.requests();
    h.store.forget();
    expect(h.store.getSnapshot()).toMatchObject({ held: null, heldUuid: null });
    expect(h.requests()).toBe(sent);

    // Hold B's continue, then forget while attached to A: kept.
    const other = host();
    other.store.attach(B);
    await other.answer(b1, null);
    other.store.detach();
    other.store.attach(A);
    await other.answer(b1, null);
    const start = other.store.start('n', 1);
    other.starts[0]!.reject(refused('history_continue_running'));
    await start;
    await other.answer(b1, null);
    expect(other.store.getSnapshot().refusal?.code).toBe('history_continue_running');
    const before = other.requests();
    other.store.forget();
    expect(other.store.getSnapshot()).toMatchObject({ held: ID.b1, heldUuid: B, refusal: null });
    expect(other.requests()).toBe(before);
  });

  it('E3 dismisses the last ended continue', () => {
    expect(dismissOnContinueAgain(snap({ last: a0 }), null)).toBe(ID.a0);
    expect(dismissOnContinueAgain(snap(), ID.b0)).toBe(ID.b0);
  });

  it('E3 from case 15, forget then the dismissed id gives the form', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(running(ID.x9, A), null);
    h.store.checkAgain();
    await h.answer(null, a0);
    expect(continueView(h.store.getSnapshot(), null).row).toBe('Q6');
    const dismissed = dismissOnContinueAgain(h.store.getSnapshot(), null);
    h.store.forget();
    expect(continueView(h.store.getSnapshot(), dismissed).row).toBe('Q8');
    expect(continueView(h.store.getSnapshot(), null).row).toBe('Q7');
  });

  it('E4 reads the projects again on the first done read only', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, done(ID.b0, B));
    expect(h.invalidated).toEqual([['projects'], ['project-catalogue'], ['repos']]);
    expect(h.removed).toEqual([['history-continue-preflight', PROFILE, B]]);
    h.store.checkAgain();
    await h.answer(null, done(ID.b0, B));
    h.store.detach();
    h.store.attach(A);
    await h.answer(null, done(ID.b0, B));
    expect(h.invalidated).toHaveLength(3);
    expect(h.removed).toHaveLength(1);
  });
});

describe('the snapshot changes (D8)', () => {
  it('a 202 holds the continue and shows it running, unless a look holds it already', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, null);
    const start = h.store.start('n', 1);
    expect(h.store.getSnapshot()).toMatchObject({ starting: true, startingUuid: A });
    h.starts[0]!.resolve(a1);
    await start;
    expect(h.store.getSnapshot()).toMatchObject({
      held: ID.a1,
      heldUuid: A,
      heldName: 'n',
      heldState: 'running',
      running: a1,
      starting: false,
      startingUuid: null,
    });

    // A look read it ended failed before the 202: the 202 keeps that.
    const late = host();
    late.store.attach(A);
    await late.answer(null, null);
    const lateStart = late.store.start('n', 1);
    late.store.checkAgain();
    await late.answer(null, failed(ID.a1, A));
    late.starts[0]!.resolve(a1);
    await lateStart;
    expect(late.store.getSnapshot()).toMatchObject({
      held: ID.a1,
      heldState: 'failed',
      running: null,
    });
  });

  it('a lost start is looked at once and never sent again', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, null);
    const start = h.store.start('n', 1);
    await expect(h.store.start('n', 1)).resolves.toBeNull();
    h.store.detach();
    h.store.attach(A);
    expect(h.store.getSnapshot()).toMatchObject({ starting: true, startingUuid: A });
    await h.answer(null, null);
    const looks = h.lists.length;
    h.starts[0]!.reject(new ApiError(502, 'unknown', 'no envelope'));
    await start;
    expect(h.store.getSnapshot().unsure).toBe(true);
    expect(h.lists).toHaveLength(looks + 1);
    await h.answer(null, null);
    expect(continueView(h.store.getSnapshot(), null).row).toBe('Q4');
    expect(h.starts).toHaveLength(1);
  });

  it('a refusal is kept, and history_continue_running looks exactly once', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, null);
    const looks = h.lists.length;
    const start = h.store.start('n', 1);
    h.starts[0]!.reject(refused('chat_folder_exists', 409, { leftover: true }));
    await start;
    expect(h.store.getSnapshot().refusal).toEqual({
      code: 'chat_folder_exists',
      details: { leftover: true },
    });
    expect(h.lists).toHaveLength(looks);

    const busy = host();
    busy.store.attach(A);
    await busy.answer(null, null);
    const busyLooks = busy.lists.length;
    const busyStart = busy.store.start('n', 1);
    busy.starts[0]!.reject(refused('history_continue_running'));
    await busyStart;
    expect(busy.lists).toHaveLength(busyLooks + 1);
  });

  it('a 202 after detach holds the continue, leaves running null and asks nothing', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, null);
    const start = h.store.start('n', 1);
    h.store.detach();
    const sent = h.requests();
    h.starts[0]!.resolve(a1);
    await start;
    expect(h.store.getSnapshot()).toMatchObject({ held: ID.a1, running: null, chat: null });
    expect(h.requests()).toBe(sent);
  });

  it('a refusal or a lost reply after detach or on another chat sets nothing and asks nothing', async () => {
    for (const error of [refused('project_exists'), new TypeError('network')]) {
      const h = host();
      h.store.attach(A);
      await h.answer(null, null);
      const start = h.store.start('n', 1);
      h.store.detach();
      const sent = h.requests();
      h.starts[0]!.reject(error);
      await start;
      expect(h.store.getSnapshot()).toMatchObject({ refusal: null, unsure: false });
      expect(h.requests()).toBe(sent);

      const moved = host();
      moved.store.attach(A);
      await moved.answer(null, null);
      const movedStart = moved.store.start('n', 1);
      moved.store.detach();
      moved.store.attach(B);
      await moved.answer(null, null);
      const movedSent = moved.requests();
      moved.starts[0]!.reject(error);
      await movedStart;
      expect(moved.store.getSnapshot()).toMatchObject({ refusal: null, unsure: false });
      expect(moved.requests()).toBe(movedSent);
    }
  });

  it('attach resets the attachment, and Check again reads once', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(null, null);
    const start = h.store.start('n', 1);
    h.starts[0]!.reject(new TypeError('network'));
    await start;
    await h.answer(null, a0);
    expect(h.store.getSnapshot()).toMatchObject({ unsure: true, looked: true, last: a0 });
    h.store.detach();
    h.store.attach(A);
    expect(h.store.getSnapshot()).toMatchObject({
      looked: false,
      running: null,
      last: null,
      unsure: false,
      refusal: null,
      lookFailed: false,
    });
    await h.answer(null, null);

    const again = host();
    again.store.attach(A);
    await again.answer(null, null);
    const againStart = again.store.start('n', 1);
    again.starts[0]!.reject(new TypeError('network'));
    await againStart;
    await again.answer(null, null);
    const looks = again.lists.length;
    again.store.checkAgain();
    expect(again.lists).toHaveLength(looks + 1);
    await again.answer(b1, null);
    expect(again.store.getSnapshot().unsure).toBe(true);
    again.store.checkAgain();
    await again.answer(a1, null);
    expect(again.store.getSnapshot()).toMatchObject({ unsure: false, held: ID.a1 });
  });

  it('patches progress without a request, and reads again on a step', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(a1, null);
    const looks = h.lists.length;
    const progress = { bytes_read: 10, bytes_total: 100, parts: 1 };
    h.emit(ID.a1, 'running', 'building', progress);
    expect(h.store.getSnapshot().running?.progress).toEqual(progress);
    expect(h.lists).toHaveLength(looks);

    const other = host();
    other.store.attach(A);
    await other.answer(b1, null);
    const otherLooks = other.lists.length;
    for (let i = 0; i < 10; i += 1)
      other.emit(ID.b1, 'running', 'building', { bytes_read: i, bytes_total: 10, parts: 0 });
    expect(other.lists).toHaveLength(otherLooks);

    h.emit(ID.a1, 'running', 'registering');
    expect(h.lists).toHaveLength(looks + 1);
  });

  it('follows the held state from events, and ignores another profile', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(a1, null);
    h.emit(ID.a1, 'cancelled', 'removing');
    expect(h.store.getSnapshot().heldState).toBe('cancelled');
    await h.answer(null, cancelled(ID.a1, A));
    const looks = h.lists.length;
    h.emit(ID.a1, 'running', 'building', null, 'bbbbbbbbbb');
    expect(h.lists).toHaveLength(looks);
    expect(h.store.getSnapshot().heldState).toBe('cancelled');
  });

  it('notes unknown ids while a look is held, and looks once more only when they are missing', async () => {
    const found = host();
    found.store.attach(A);
    for (let i = 0; i < 10; i += 1) found.emit(ID.b1, 'running', 'checking');
    expect(found.lists).toHaveLength(1);
    await found.answer(b1, null);
    expect(found.lists).toHaveLength(1);

    const missing = host();
    missing.store.attach(A);
    for (let i = 0; i < 10; i += 1) missing.emit(ID.b1, 'running', 'checking');
    await missing.answer(null, null);
    expect(missing.lists).toHaveLength(2);
    // Heard again while that one more look is held: still no third.
    missing.emit(ID.b1, 'running', 'checking');
    await missing.answer(null, null);
    expect(missing.lists).toHaveLength(2);
  });

  it('cancels once, and follows each reply', async () => {
    const h = host();
    h.store.attach(A);
    await h.answer(a1, null);
    h.store.cancel();
    h.store.cancel();
    expect(h.cancels.map((c) => c.id)).toEqual([ID.a1]);
    expect(h.store.getSnapshot().cancel).toBe('pending');
    h.cancels[0]!.resolve();
    await flush();
    h.store.cancel();
    expect(h.store.getSnapshot().cancel).toBe('pending');
    expect(h.cancels).toHaveLength(1);

    const late = host();
    late.store.attach(A);
    await late.answer(a1, null);
    late.store.cancel();
    late.cancels[0]!.reject(refused('history_continue_committed'));
    await flush();
    expect(late.store.getSnapshot().cancel).toBe('too_late');
    // A new 202 changes the held continue: its cancel starts afresh.
    late.emit(ID.a1, 'done', 'starting');
    await late.answer(null, done(ID.a1, A));
    const start = late.store.start('n', 1);
    late.starts[0]!.resolve(running('a200000000000002', A));
    await start;
    expect(late.store.getSnapshot().cancel).toBeNull();

    const gone = host();
    gone.store.attach(A);
    await gone.answer(a1, null);
    const looks = gone.lists.length;
    gone.store.cancel();
    gone.cancels[0]!.reject(refused('not_found', 404));
    await flush();
    expect(gone.store.getSnapshot().cancel).toBeNull();
    expect(gone.lists).toHaveLength(looks + 1);

    for (const error of [new TypeError('network'), refused('invalid_continue', 400)]) {
      const lost = host();
      lost.store.attach(A);
      await lost.answer(a1, null);
      const lostLooks = lost.lists.length;
      lost.store.cancel();
      lost.cancels[0]!.reject(error);
      await flush();
      expect(lost.store.getSnapshot().cancel).toBe('pending');
      expect(lost.lists).toHaveLength(lostLooks + 1);
      lost.store.cancel();
      expect(lost.cancels).toHaveLength(1);
    }

    const none = host();
    none.store.attach(A);
    await none.answer(null, null);
    none.store.cancel();
    expect(none.cancels).toHaveLength(0);

    for (const error of [refused('not_found', 404), new TypeError('network')]) {
      const detached = host();
      detached.store.attach(A);
      await detached.answer(a1, null);
      detached.store.cancel();
      detached.store.detach();
      const sent = detached.requests();
      detached.cancels[0]!.reject(error);
      await flush();
      expect(detached.requests()).toBe(sent);
    }
  });

  it('a look that fails sets lookFailed and asks nothing more by itself', async () => {
    const thrown = host();
    thrown.store.attach(A);
    thrown.lists[0]!.reject(new TypeError('network'));
    await flush();
    expect(thrown.store.getSnapshot()).toMatchObject({ lookFailed: true, looked: false });
    expect(thrown.lists).toHaveLength(1);

    const extra = host();
    extra.store.attach(A);
    extra.lists[0]!.resolve({ running: null, last: null, more: true });
    await flush();
    expect(extra.store.getSnapshot().lookFailed).toBe(true);
    expect(extra.lists).toHaveLength(1);
    extra.store.checkAgain();
    expect(extra.lists).toHaveLength(2);
    await extra.answer(null, null);
    expect(extra.store.getSnapshot().lookFailed).toBe(false);
    extra.connection(false);
    extra.connection(true);
    expect(extra.lists).toHaveLength(3);
  });

  it('reads once on each reconnect while attached, and never after detach', async () => {
    const h = host();
    h.store.attach(A);
    expect(h.lists).toHaveLength(1);
    await h.answer(null, null);
    h.connection(false);
    expect(h.store.getSnapshot().connected).toBe(false);
    expect(h.lists).toHaveLength(1);
    h.connection(true);
    expect(h.lists).toHaveLength(2);
    expect(h.store.getSnapshot().connected).toBe(true);

    const offline = host({ connected: false });
    offline.store.attach(A);
    expect(offline.store.getSnapshot().connected).toBe(false);
    offline.connection(true);
    expect(offline.lists).toHaveLength(2);

    h.store.detach();
    h.connection(false);
    h.connection(true);
    expect(h.lists).toHaveLength(2);
  });

  it('detach leaves no listener and no earlier attachment in the next view', async () => {
    for (const error of [new TypeError('network'), refused('project_exists')]) {
      const h = host();
      h.store.attach(A);
      await h.answer(b1, null);
      const start = h.store.start('n', 1);
      h.starts[0]!.reject(error);
      await start;
      h.store.detach();
      expect(h.events.size).toBe(0);
      expect(h.connections.size).toBe(0);
      expect(h.store.getSnapshot().chat).toBeNull();
      const view = continueView(h.store.getSnapshot(), null);
      expect(view).toMatchObject({ row: 'Q1', other: null, refusal: null });
      // The look in flight answers after detach: nothing changes.
      const before = h.store.getSnapshot();
      h.lists.at(-1)!.resolve({ running: a1, last: null });
      await flush();
      expect(h.store.getSnapshot()).toBe(before);
      expect(h.store.getSnapshot().running).toBeNull();
      h.store.attach(A);
      expect(h.store.getSnapshot().running).toBeNull();
      await h.answer(null, null);
    }
  });

  it('two windows converge on a cancel through the host event', async () => {
    const first = host();
    const second = host();
    for (const h of [first, second]) {
      h.store.attach(A);
      await h.answer(a1, null);
    }
    first.store.cancel();
    first.cancels[0]!.resolve();
    await flush();
    for (const h of [first, second]) {
      h.emit(ID.a1, 'cancelled', 'removing');
      await h.answer(null, cancelled(ID.a1, A));
      const view = continueView(h.store.getSnapshot(), null);
      expect(view.row).toBe('Q7');
      expect(h.store.getSnapshot().last?.state).toBe('cancelled');
    }
  });
});
