import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HUDDLE_OPERATION_PAGE_LIMITS,
  HUDDLE_RUNTIME_CAPABILITIES,
  type HuddleWorkerRequest,
} from '@puddle/shared';
import { HuddleAgentDispatcher } from '../../../src/huddle/operations/dispatch/service.js';
import { HuddleOperationMailbox } from '../../../src/runtime/huddle/operations/mailbox.js';
import { spawnMailboxFixture } from '../../helpers/huddle/spawn-mailbox.js';
import { agentGraphSnapshot } from '../../helpers/huddle/agent-graph.js';
import { huddleLedgerFixture, runningHuddleInvocation } from '../../helpers/huddle/ledger.js';
import { huddleSpawnReceipt } from '../../../src/huddle/operations/spawns/receipt.js';

// The validators read retained revisions from a real home. The dispatcher's
// paging is what this file tests, so they accept every candidate here.
vi.mock('../../../src/huddle/operations/dispatch/authority.js', () => ({
  validateHuddleOperation: () => {},
  validateHuddleSpawn: () => {},
  validateHuddleLifecycle: () => {},
}));

const PROJECT = 'abcdef1234';
type Kind = 'ask' | 'spawn' | 'lifecycle';
type Fake = Record<string, unknown> & {
  state: string;
  active: boolean;
  cleanup?: { state: string };
  result?: unknown;
};
interface Row {
  ordinal: number;
  kind: Kind;
  operation: Fake & { scope: { operationId: string; owner: { runtime_id: string } } };
}
const LANE = { 'operation-page': 'ask', 'spawn-page': 'spawn', 'lifecycle-page': 'lifecycle' };
const OPEN = ['prepared', 'dispatched', 'unknown'];

/** Owner pages as the real mailboxes serve them, by kind, cursor and the quiet rule. */
class FakeOwner extends EventEmitter {
  rows: Row[] = [];
  pages: Array<{ t: string; after: number; unsettled?: true }> = [];
  others: Array<{ t: string; operationId?: string }> = [];
  state: {
    observation: number;
    identity: { project_id: string };
    capabilities: Record<string, number | undefined>;
  };
  constructor(
    readonly id: string,
    quiet: boolean,
    project = PROJECT,
  ) {
    super();
    const capabilities: Record<string, number | undefined> = { ...HUDDLE_RUNTIME_CAPABILITIES };
    if (!quiet) delete capabilities.quietPaging;
    this.state = { observation: 1, identity: { project_id: project }, capabilities };
  }
  add(kind: Kind, fields: Partial<Fake> = {}) {
    const operation = {
      scope: { operationId: randomUUID(), owner: { runtime_id: this.id } },
      request: {},
      deadline: Date.now() + 3_600_000,
      active: false,
      state: 'completed',
      ...(kind === 'ask' ? { result: { turn: { status: 'completed' }, receipt: 'r' } } : {}),
      ...(kind === 'spawn' ? { result: { agent: {} }, cleanup: { state: 'retained' } } : {}),
      ...(kind === 'lifecycle' ? { result: { agent: {} } } : {}),
      ...fields,
    } as Row['operation'];
    const row = { ordinal: this.rows.length + 1, kind, operation };
    this.rows.push(row);
    return row;
  }
  /** A ledger write: the real owner persists and sends its new observation version. */
  bump() {
    this.state.observation++;
    this.emit('changed', this.state.observation);
  }
  request = vi.fn(async (value: Record<string, unknown> & { t: string }) => {
    await Promise.resolve();
    const lane = LANE[value.t as keyof typeof LANE] as Kind | undefined;
    if (lane) {
      const unsettled = value.unsettled === true;
      if (unsettled && this.state.capabilities.quietPaging !== 1)
        throw new Error('Owner has no quiet paging capability');
      this.pages.push({
        t: value.t,
        after: value.after as number,
        ...(unsettled ? { unsettled: true as const } : {}),
      });
      const records = this.rows
        .filter(
          (row) =>
            row.kind === lane &&
            row.ordinal > (value.after as number) &&
            (!unsettled ||
              OPEN.includes(row.operation.state) ||
              row.operation.cleanup?.state === 'pending'),
        )
        .slice(0, HUDDLE_OPERATION_PAGE_LIMITS.records)
        .map(({ ordinal, operation }) => ({ ordinal, operation: structuredClone(operation) }));
      return {
        t: value.t,
        id: randomUUID(),
        page: { records, next: records.at(-1)?.ordinal ?? value.after },
      };
    }
    const operationId = (value.scope as { operationId?: string } | undefined)?.operationId;
    this.others.push({ t: value.t, operationId });
    if (value.t === 'spawn-cleanup-settle') {
      const row = this.rows.find((item) => item.operation.scope.operationId === operationId)!;
      row.operation.cleanup = { state: 'confirmed' };
      return { t: 'spawn-cleaned', id: randomUUID(), operationId, outcome: value.outcome };
    }
    return { t: 'accepted', id: randomUUID() };
  });
}

function harness(
  owners: FakeOwner[],
  options: {
    /** Runs before a host acknowledgement is recorded. A throw fails that acknowledgement. */
    beforeAcknowledge?: (operationId: string) => void;
  } = {},
) {
  const connections = Object.assign(new EventEmitter(), {
    getHuddle: (id: string) => owners.find((owner) => owner.id === id),
  });
  const reconciler = new EventEmitter();
  const acknowledged: string[] = [];
  const observed: string[] = [];
  const cancelled: string[] = [];
  const dispatcher = new HuddleAgentDispatcher({
    home: '/unused',
    runtimes: {
      live: () => owners.map((owner) => ({ runtime_id: owner.id })),
      get: (id: string) => ({ runtime_id: id }),
      stopRequested: () => false,
    } as never,
    connections: connections as never,
    reconciler: reconciler as never,
    turns: {
      acknowledge: (scope: { operationId: string }) => {
        options.beforeAcknowledge?.(scope.operationId);
        acknowledged.push(scope.operationId);
      },
      observe: () => ({}),
      cancel: () => {},
      unused: () => false,
    } as never,
    spawns: {
      observe: (scope: { operationId: string }) => {
        observed.push(scope.operationId);
        return null;
      },
      cancel: async (scope: { operationId: string }) => {
        cancelled.push(scope.operationId);
        return { state: 'stopped' };
      },
    } as never,
    lifecycle: { observe: () => null } as never,
  });
  return {
    dispatcher,
    reconciler,
    acknowledged,
    observed,
    cancelled,
    /** A chat event, a runtime state observation or another huddle's change in a project. */
    project(id = PROJECT) {
      reconciler.emit('changed', id);
    },
    async settle() {
      await vi.advanceTimersByTimeAsync(30_000);
    },
  };
}

/** 250 completed asks and 250 spawns whose readiness is stored and cleanup retained. */
function settledOwner(quiet = true, project = PROJECT) {
  const owner = new FakeOwner(randomUUID(), quiet, project);
  for (let index = 0; index < 250; index++) {
    owner.add('ask');
    owner.add('spawn');
  }
  return owner;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('quiet dispatcher', () => {
  it('makes no page call on a project change while the owner observation is unchanged', async () => {
    vi.useFakeTimers();
    const owner = settledOwner();
    const h = harness([owner]);
    h.dispatcher.start();
    try {
      await h.settle();
      // The first sweep after attach reads every ask, so a lost acknowledgement is retried.
      expect(owner.pages[0]).toEqual({ t: 'operation-page', after: 0 });
      expect(h.acknowledged).toHaveLength(250);
      const before = owner.pages.length;
      for (let index = 0; index < 20; index++) h.project();
      await h.settle();
      expect(owner.pages.length).toBe(before);
      expect(owner.others).toEqual([]);
    } finally {
      await h.dispatcher.close();
    }
  });

  it('makes no owner page call for an ordinary chat event in the same project', async () => {
    vi.useFakeTimers();
    const idle = settledOwner();
    const busy = settledOwner();
    const h = harness([idle, busy]);
    h.dispatcher.start();
    try {
      await h.settle();
      const before = idle.pages.length;
      h.project(); // a chat's turn ended
      h.project('fedcba4321'); // another project
      busy.bump(); // the other huddle in the project wrote its ledger
      h.project(); // the reconciler then publishes that huddle's status
      await h.settle();
      expect(idle.pages.length).toBe(before);
      expect(busy.pages.at(-1)).toMatchObject({ unsettled: true });
    } finally {
      await h.dispatcher.close();
    }
  });

  it('scans once for a new operation, asking only for unsettled entries', async () => {
    vi.useFakeTimers();
    const owner = settledOwner();
    const h = harness([owner]);
    h.dispatcher.start();
    try {
      await h.settle();
      owner.pages.length = 0;
      const row = owner.add('spawn', { state: 'unknown', active: false, result: undefined });
      owner.bump();
      await h.settle();
      expect(owner.pages).toEqual([
        { t: 'operation-page', after: 0, unsettled: true },
        { t: 'spawn-page', after: 0, unsettled: true },
        { t: 'spawn-page', after: row.ordinal, unsettled: true },
        { t: 'lifecycle-page', after: 0, unsettled: true },
      ]);
      expect(h.observed).toEqual([row.operation.scope.operationId]);
    } finally {
      await h.dispatcher.close();
    }
  });

  it('resumes a sweep from its cursor across scans and project changes on a capable owner', async () => {
    vi.useFakeTimers();
    const owner = new FakeOwner(randomUUID(), true);
    for (let index = 0; index < 80; index++)
      owner.add('ask', { state: 'unknown', active: false, result: undefined });
    const h = harness([owner]);
    h.dispatcher.start();
    try {
      await h.settle();
      owner.pages.length = 0;
      owner.bump();
      // Four passes end the first scan. A chat event before the next one does not restart it.
      await vi.advanceTimersByTimeAsync(30);
      expect(owner.pages.map((page) => page.after)).toEqual([0, 16, 32, 48]);
      h.project();
      await h.settle();
      // The open asks may make the chat event worth one more sweep, after this one ends.
      expect(
        owner.pages
          .filter((page) => page.t === 'operation-page')
          .slice(0, 6)
          .map((page) => page.after),
      ).toEqual([0, 16, 32, 48, 64, 80]);
      expect(owner.pages.every((page) => page.unsettled)).toBe(true);
    } finally {
      await h.dispatcher.close();
    }
  });

  it('dispatches a spawn whose cleanup turns pending after the sweep passed its row', async () => {
    vi.useFakeTimers();
    const owner = settledOwner();
    const h = harness([owner]);
    h.dispatcher.start();
    try {
      await h.settle();
      const early = owner.rows.find((row) => row.kind === 'spawn')!;
      expect(early.ordinal).toBe(2);
      early.operation.cleanup = { state: 'pending' };
      owner.bump(); // the execution failed and requested its cleanup
      await h.settle();
      expect(h.cancelled).toEqual([early.operation.scope.operationId]);
      expect(owner.others).toEqual([
        { t: 'spawn-cleanup-settle', operationId: early.operation.scope.operationId },
      ]);
    } finally {
      await h.dispatcher.close();
    }
  });

  it.each([
    ['a project change', (h: ReturnType<typeof harness>) => h.project()],
    ['an owner change', (_h: ReturnType<typeof harness>, owner: FakeOwner) => owner.bump()],
  ])('retries a failed acknowledgement of a completed ask after %s', async (_name, wake) => {
    vi.useFakeTimers();
    const owner = settledOwner();
    const failing = owner.rows.find((row) => row.kind === 'ask')!.operation.scope.operationId;
    let attempts = 0;
    const h = harness([owner], {
      beforeAcknowledge: (id) => {
        if (id !== failing) return;
        attempts++;
        if (attempts === 1) throw new Error('database is locked');
      },
    });
    h.dispatcher.start();
    try {
      await h.settle();
      expect(attempts).toBe(1);
      expect(h.acknowledged).not.toContain(failing);
      // No change: the failure alone does not start a retry loop.
      await h.settle();
      expect(attempts).toBe(1);
      owner.pages.length = 0;
      wake(h, owner);
      await h.settle();
      expect(attempts).toBe(2);
      expect(h.acknowledged).toContain(failing);
      // The retry reads every ask, since a quiet page leaves out completed ones.
      expect(owner.pages[0]).toEqual({ t: 'operation-page', after: 0 });
      // Once acknowledged, a later project change is quiet again.
      const before = owner.pages.length;
      h.project();
      await h.settle();
      expect(owner.pages.length).toBe(before);
    } finally {
      await h.dispatcher.close();
    }
  });

  it('keeps full sweeps from cursor 0 on an owner without the capability', async () => {
    vi.useFakeTimers();
    const owner = settledOwner(false);
    const h = harness([owner]);
    h.dispatcher.start();
    try {
      await h.settle();
      owner.pages.length = 0;
      owner.bump();
      await h.settle();
      const asks = owner.pages.filter((page) => page.t === 'operation-page');
      const spawns = owner.pages.filter((page) => page.t === 'spawn-page');
      expect(asks[0]).toEqual({ t: 'operation-page', after: 0 });
      expect(spawns[0]).toEqual({ t: 'spawn-page', after: 0 });
      // Every settled row is read again: 250 of each kind, 16 to a page, then an empty page.
      expect(asks).toHaveLength(17);
      expect(spawns).toHaveLength(17);
      expect(owner.pages.some((page) => page.unsettled)).toBe(false);
      expect(h.acknowledged).toHaveLength(500);
    } finally {
      await h.dispatcher.close();
    }
  });
});

describe('quiet owner pages', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const close of cleanups.splice(0)) close();
  });

  it('returns only unsettled spawns, including a settled one whose cleanup turned pending', async () => {
    const f = spawnMailboxFixture();
    cleanups.push(() => f.close());
    const settled = f.begin(),
      dispatched = f.begin(),
      prepared = f.begin();
    const operation = f.spawns.claim(settled.message.id).operation;
    const agent = {
      runtimeId: randomUUID(),
      incarnation: randomUUID(),
      sessionId: randomUUID(),
      projectId: operation.request.projectId,
      worktree: operation.request.worktree,
    };
    f.spawns.settle(operation.scope, {
      agent,
      receipt: huddleSpawnReceipt(operation.scope, operation.request, agent),
    });
    await settled.waiting;
    f.spawns.claim(dispatched.message.id);
    const ids = (page: ReturnType<typeof f.spawns.page>) =>
      page.records.map((row) => row.operation.scope.operationId);
    expect(ids(f.spawns.page(0))).toEqual([
      settled.message.id,
      dispatched.message.id,
      prepared.message.id,
    ]);
    const quiet = f.spawns.page(0, true);
    expect(ids(quiet)).toEqual([dispatched.message.id, prepared.message.id]);
    expect(f.spawns.page(quiet.next, true)).toEqual({ records: [], next: quiet.next });

    // The run fails: the settled spawn's cleanup turns pending behind the cursor.
    f.ledger.interrupt(f.invocation.executionId, 'failed', 'fixture failure');
    for (const waiting of [dispatched, prepared]) waiting.abort.abort(new Error('fixture'));
    expect(ids(f.spawns.page(0, true))).toEqual([settled.message.id, dispatched.message.id]);
    expect(f.spawns.page(0, true).records[0]!.operation).toMatchObject({
      state: 'completed',
      cleanup: { state: 'pending' },
    });
    // The prepared spawn was cancelled unsent, so its cleanup is confirmed and it is settled.
    expect(f.spawns.describe(prepared.message.id)).toMatchObject({
      state: 'cancelled',
      cleanup: { state: 'confirmed' },
    });
  });

  it('returns only unsettled asks', async () => {
    const f = huddleLedgerFixture();
    cleanups.push(() => f.cleanup());
    const { invocation } = runningHuddleInvocation(f);
    const target = {
      runtimeId: randomUUID(),
      incarnation: randomUUID(),
      sessionId: randomUUID(),
      projectId: f.identity.projectId,
      worktree: f.home,
    };
    const { snapshot, bindings } = agentGraphSnapshot(f.identity.huddleId, target);
    snapshot.components.coder = snapshot.components.worker!;
    const activation = {
      id: randomUUID(),
      revision: invocation.revision,
      worktree: f.home,
      variables: {},
      bindings: { coder: bindings.worker },
      appliedAt: Date.now(),
    };
    const mailbox = new HuddleOperationMailbox(
      {
        runtime_id: f.identity.runtimeId,
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        profile_id: f.identity.profileId,
        project_id: f.identity.projectId,
        session_id: f.identity.sessionId,
        canonical_worktree_path: f.home,
      },
      f.ledger,
      { forExecution: () => ({ activation, snapshot }) },
      () => {},
    );
    const ask = (): HuddleWorkerRequest => ({
      type: 'request',
      id: randomUUID(),
      action: {
        kind: 'operation',
        operation: {
          op: 'ask',
          handle: { runtime_id: target.runtimeId, session_id: target.sessionId },
          request: { prompt: 'review' },
        },
      },
    });
    const abort = new AbortController();
    const [failed, dispatched, prepared] = [ask(), ask(), ask()];
    const waits = [failed, dispatched, prepared].map((message) =>
      mailbox.request(message, invocation, abort.signal).catch(() => {}),
    );
    const scope = mailbox.claim(failed.id).operation.scope;
    mailbox.unavailable(scope, true, 'fixture refusal');
    mailbox.claim(dispatched.id);
    const ids = (page: ReturnType<typeof mailbox.page>) =>
      page.records.map((row) => row.operation.scope.operationId);
    expect(ids(mailbox.page(0))).toEqual([failed.id, dispatched.id, prepared.id]);
    expect(ids(mailbox.page(0, true))).toEqual([dispatched.id, prepared.id]);
    abort.abort(new Error('fixture'));
    await Promise.all(waits);
  });
});
