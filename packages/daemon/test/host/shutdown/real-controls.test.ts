import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type {
  HostShutdownAttempt,
  HostShutdownReply,
  HostShutdownReview,
  RuntimeResponse,
  RuntimeState,
  SessionStatus,
} from '@puddle/shared';
import { HostShutdown } from '../../../src/host/shutdown/attempt.js';
import { HostShutdownReviewer } from '../../../src/host/shutdown/review.js';
import { RuntimeControls } from '../../../src/runtime/controller/controls.js';
import { RuntimeConnectionLost } from '../../../src/runtime/transport/client.js';
import {
  runtimeBindingIdentity,
  type RuntimeConnections,
} from '../../../src/runtime/transport/connections.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

// Shut down composed with the real RuntimeControls queue and a real runtime store. Only the
// owner's transport is a double, so the durable stop intent and the single send are the real ones.

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  vi.useRealTimers();
});

function fixture() {
  const f = runtimeDatabase('interactive');
  const id = f.binding.runtime_id;
  const row = () => f.runtimes.get(id)!;
  f.runtimes.observe(
    id,
    {
      cursor: 0,
      sessionId: f.session.id,
      conversationId: null,
      state: 'running',
      segment: { id, start_cursor: 0, agent_session_ref: null },
    },
    () => {},
  );
  const placement = f.runtimes.placementBinding(id);
  // Only the fields the controls and the removal inspection read; the decoder validates the rest.
  const state = {
    identity: runtimeBindingIdentity(row()),
    build: row().build,
    protocol: { major: row().protocol_major, minor: row().protocol_minor },
    state: 'running',
    binding: { session_id: placement.session_id, segment_id: placement.segment_id },
    terminals: [{ term: 'agent', generation: randomUUID(), exit_code: null }],
    agent: null,
    persistence_pending: false,
    journal: { cursor: 0, persistence_pending: false },
    history: {
      current: { id: placement.segment_id, agent_session_ref: null },
      gap: false,
      pending_checkpoints: 0,
    },
  } as unknown as RuntimeState;
  let onStop: () => Promise<RuntimeResponse> = async () => {
    f.runtimes.finish(id, 'exited', () => {});
    return { t: 'ok', id: randomUUID() } as RuntimeResponse;
  };
  const client = {
    state: { binding: { session_id: placement.session_id, segment_id: placement.segment_id } },
    request: vi.fn(async (request: { t: string }): Promise<RuntimeResponse> => {
      if (request.t === 'inspect')
        return { t: 'state', id: randomUUID(), state } as RuntimeResponse;
      if (request.t === 'stop') return onStop();
      throw new Error(`Unexpected runtime request ${request.t}`);
    }),
  };
  const connections = { get: () => client } as unknown as RuntimeConnections;
  const controls = new RuntimeControls(f.runtimes, connections, f.reconciler);
  let status: SessionStatus = 'waiting_input';
  const session = (sessionId: string) => {
    try {
      return { ...f.sessions.get(sessionId), status };
    } catch {
      return null;
    }
  };
  const killed = vi.fn<(id: string) => void>();
  const shutdown = new HostShutdown({
    reviewer: new HostShutdownReviewer({
      runtimes: f.runtimes,
      controls,
      session,
      work: () => ({ kernels: 0, programmes: 0, compilations: 0, terminals: 0 }),
      supervisor: async () => 'systemd',
      connector: async () => 'absent',
    }),
    runtimes: f.runtimes,
    controls,
    session,
    spawned: (owner) => f.runtimes.huddleSpawnedSessions(owner),
    killed,
    fence: () => ({ drain: async () => {}, lift: () => {} }),
    notify: { stopping: () => {}, cancelled: () => {} },
  });
  cleanups.push(async () => {
    await shutdown.close();
    await controls.close();
    await f.reconciler.close();
    f.db.close();
  });
  const channel = {};
  const run = (command: Parameters<HostShutdown['execute']>[0]) =>
    shutdown.execute(command, () => true, channel);
  const review = async (): Promise<HostShutdownReview> => {
    const reply = await run({ action: 'review' });
    if (reply.kind !== 'review') throw new Error(`Expected a review, got ${reply.kind}`);
    return reply.review;
  };
  const start = (reviewed: HostShutdownReview) =>
    run({
      action: 'stop-sessions',
      review_id: reviewed.review_id,
      fingerprint: reviewed.fingerprint,
      attempt_id: randomUUID(),
      consented: reviewed.owners.filter((owner) => owner.working).map((o) => o.session_id),
    });
  const status_ = async (reply: HostShutdownReply): Promise<HostShutdownAttempt> => {
    if (reply.kind !== 'attempt') throw new Error(`Expected an attempt, got ${reply.kind}`);
    const current = await run({ action: 'status', attempt_id: reply.attempt.attempt_id });
    if (current.kind !== 'attempt') throw new Error('status unavailable');
    return current.attempt;
  };
  const sent = (t: string) => client.request.mock.calls.filter(([request]) => request.t === t);
  return {
    ...f,
    id,
    client,
    killed,
    review,
    start,
    status: status_,
    sent,
    setStatus(next: SessionStatus) {
      status = next;
    },
    setStop(next: () => Promise<RuntimeResponse>) {
      onStop = next;
    },
  };
}

async function settled(
  f: ReturnType<typeof fixture>,
  reply: HostShutdownReply,
  step: () => Promise<void> = async () => {},
): Promise<HostShutdownAttempt> {
  for (let pass = 0; pass < 200; pass++) {
    const attempt = await f.status(reply);
    if (attempt.phase !== 'stopping') return attempt;
    await step();
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('The attempt did not settle');
}

it('refuses unconsented work inside the real stop queue with no intent and no send', async () => {
  const f = fixture();
  const reviewed = await f.review();
  expect(reviewed.owners[0]).toMatchObject({ kind: 'agent', working: false, blocker: null });
  // A turn starts after the review: the runtime fingerprint does not see it.
  f.setStatus('running');
  const attempt = await settled(f, await f.start(reviewed));
  expect(attempt.owners[0]).toMatchObject({ outcome: 'not_stopped', reason: 'unconsented_work' });
  expect(f.runtimes.stopRequested(f.id)).toBe(false);
  expect(f.sent('stop')).toHaveLength(0);
  expect(f.killed).not.toHaveBeenCalled();
  expect(f.runtimes.get(f.id)!.state).toBe('running');
});

it('persists the stop intent before the single send and records the killed event', async () => {
  const f = fixture();
  const intentAtSend: boolean[] = [];
  f.setStop(async () => {
    intentAtSend.push(f.runtimes.stopRequested(f.id));
    f.runtimes.finish(f.id, 'exited', () => {});
    return { t: 'ok', id: randomUUID() } as RuntimeResponse;
  });
  const attempt = await settled(f, await f.start(await f.review()));
  expect(attempt).toMatchObject({ phase: 'sessions_stopped', owners: [{ outcome: 'stopped' }] });
  expect(intentAtSend).toEqual([true]);
  expect(f.sent('stop')).toHaveLength(1);
  expect(f.killed).toHaveBeenCalledExactlyOnceWith(f.session.id);
});

it('reports a lost acknowledgement as unconfirmed and never sends the stop again', async () => {
  // setImmediate stays real so the polling below can yield to the attempt's loop.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const f = fixture();
  f.setStop(async () => {
    throw new RuntimeConnectionLost();
  });
  const reply = await f.start(await f.review());
  // The real stop waits 15 s on the injected clock for a clean exit that never comes.
  const attempt = await settled(f, reply, () => vi.advanceTimersByTimeAsync(1000));
  expect(attempt.owners[0]).toMatchObject({ outcome: 'not_stopped', reason: 'stop_unconfirmed' });
  expect(f.runtimes.stopRequested(f.id)).toBe(true);
  expect(f.sent('stop')).toHaveLength(1);
  // Neither status nor a later attempt on the same owner resends it.
  await vi.advanceTimersByTimeAsync(60_000);
  await f.status(reply);
  const again = await f.review();
  expect(again.owners[0]!.blocker).toBe('stop_pending');
  const second = await settled(f, await f.start(again), () => vi.advanceTimersByTimeAsync(1000));
  expect(second.owners[0]).toMatchObject({ outcome: 'not_stopped', reason: 'stop_pending' });
  expect(f.sent('stop')).toHaveLength(1);
  expect(f.killed).not.toHaveBeenCalled();
});

it('lists only the live agent placements a huddle owner spawned', () => {
  const f = fixture();
  // The spawn mapping's own owner reference is reused here: only the query is under test.
  f.db
    .prepare(
      `INSERT INTO huddle_runtime_spawns
      (owner_runtime_id, operation_id, execution_id, invocation_id, intent, session_id, runtime_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(f.id, randomUUID(), randomUUID(), randomUUID(), '{}', f.session.id, f.id);
  expect(f.runtimes.huddleSpawnedSessions(f.id)).toEqual([f.session.id]);
  expect(f.runtimes.huddleSpawnedSessions(randomUUID())).toEqual([]);
  f.runtimes.finish(f.id, 'exited', () => {});
  expect(f.runtimes.huddleSpawnedSessions(f.id)).toEqual([]);
});
