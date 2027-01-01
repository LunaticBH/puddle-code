import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { HostShutdownAttempt, HostShutdownReply, HostShutdownReview } from '@puddle/shared';
import { ApiError } from '../../../src/http/errors.js';
import { HostShutdown } from '../../../src/host/shutdown/attempt.js';
import { shutdownFixture, type Kind } from '../../helpers/host-shutdown.js';

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function fixture(kinds: Kind[]) {
  const sessionsStopped = vi.fn<() => void>();
  const f = shutdownFixture(kinds);
  const fences: Array<{ lifted: boolean; drain: ReturnType<typeof vi.fn> }> = [];
  let drain: () => Promise<void> = async () => {};
  const notices: string[] = [];
  const killed = vi.fn<(id: string) => void>();
  const shutdown = new HostShutdown({
    reviewer: f.reviewer,
    runtimes: f.runtimes,
    controls: { stop: f.stop, huddles: { stop: f.huddleStop } },
    session: (id) => f.sessions.get(id) ?? null,
    spawned: (id) => f.spawned.get(id) ?? [],
    killed,
    fence: () => {
      const fence = { lifted: false, drain: vi.fn(() => drain()) };
      fences.push(fence);
      return {
        drain: fence.drain,
        lift: () => {
          fence.lifted = true;
        },
      };
    },
    notify: {
      stopping: (id) => notices.push(`stopping ${id}`),
      cancelled: (id) => notices.push(`cancelled ${id}`),
    },
    sessionsStopped,
  });
  const channel = {};
  const run = (command: Parameters<HostShutdown['execute']>[0], on: object = channel) =>
    shutdown.execute(command, () => true, on);
  const review = async (): Promise<HostShutdownReview> => {
    const reply = await run({ action: 'review' });
    if (reply.kind !== 'review') throw new Error(`Expected a review, got ${reply.kind}`);
    return reply.review;
  };
  const start = async (reviewed: HostShutdownReview, consented?: string[]) =>
    run({
      action: 'stop-sessions',
      review_id: reviewed.review_id,
      fingerprint: reviewed.fingerprint,
      attempt_id: randomUUID(),
      consented:
        consented ?? reviewed.owners.filter((owner) => owner.working).map((o) => o.session_id),
    });
  const settle = async (reply: HostShutdownReply): Promise<HostShutdownAttempt> => {
    if (reply.kind !== 'attempt')
      throw new Error(`Expected an attempt, got ${JSON.stringify(reply)}`);
    let current = reply.attempt;
    await vi.waitFor(async () => {
      const status = await run({ action: 'status', attempt_id: reply.attempt.attempt_id });
      if (status.kind !== 'attempt') throw new Error('status unavailable');
      current = status.attempt;
      expect(current.phase).not.toBe('stopping');
    });
    return current;
  };
  return {
    ...f,
    shutdown,
    fences,
    notices,
    killed,
    sessionsStopped,
    channel,
    run,
    review,
    start,
    settle,
    setDrain(next: () => Promise<void>) {
      drain = next;
    },
  };
}

it('stops huddles, then agents, then terminals, and holds the launch fence', async () => {
  const f = fixture(['terminal', 'agent', 'huddle']);
  const reviewed = await f.review();
  const reply = await f.start(reviewed);
  expect(reply).toMatchObject({ kind: 'attempt', attempt: { phase: 'stopping' } });
  const attempt = await f.settle(reply);
  expect(attempt.phase).toBe('sessions_stopped');
  expect(attempt.owners.map((owner) => owner.outcome)).toEqual(['stopped', 'stopped', 'stopped']);
  expect(f.huddleStop).toHaveBeenCalledBefore(f.stop);
  expect(f.stop.mock.calls.map(([session]) => session)).toEqual([
    f.rows[1]!.active_session_id,
    f.rows[0]!.active_session_id,
  ]);
  // Killed events as SessionService.kill records them: agents and terminals, never huddles.
  expect(f.killed.mock.calls.map(([id]) => id).sort()).toEqual(
    [f.rows[0]!.active_session_id, f.rows[1]!.active_session_id].sort(),
  );
  expect(f.fences).toHaveLength(1);
  expect(f.fences[0]!.drain).toHaveBeenCalledOnce();
  expect(f.fences[0]!.lifted).toBe(false);
  expect(f.notices).toEqual([]);
});

// Account switching K26.16: sessions stay stopped after a shut down, so what
// would continue one at the next start is withdrawn once every session stopped,
// and never after an incomplete attempt.
it('withdraws pending continues once every session is stopped, and not otherwise', async () => {
  const done = fixture(['agent']);
  expect((await done.settle(await done.start(await done.review()))).phase).toBe('sessions_stopped');
  expect(done.sessionsStopped).toHaveBeenCalledOnce();
  const partial = fixture(['agent', 'terminal']);
  partial.states.get(partial.rows[0]!.active_session_id)!.journal.persistence_pending = true;
  expect((await partial.settle(await partial.start(await partial.review()))).phase).toBe(
    'incomplete',
  );
  expect(partial.sessionsStopped).not.toHaveBeenCalled();
});

it('answers changed for a different fingerprint or an unknown review, before stopping anything', async () => {
  const f = fixture(['agent']);
  const reviewed = await f.review();
  expect(await f.start({ ...reviewed, fingerprint: 'b'.repeat(64) })).toEqual({
    kind: 'error',
    code: 'changed',
  });
  expect(await f.start({ ...reviewed, review_id: randomUUID() })).toEqual({
    kind: 'error',
    code: 'changed',
  });
  const state = f.states.get(f.rows[0]!.active_session_id)!;
  state.terminals.push({ ...state.terminals[0]!, term: 'shell-1', generation: randomUUID() });
  expect(await f.start(reviewed)).toEqual({ kind: 'error', code: 'changed' });
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.fences).toHaveLength(0);
});

it('refuses a session that started working after the review, and still stops the others', async () => {
  const f = fixture(['agent', 'agent', 'terminal']);
  const [later, consented, terminal] = f.rows;
  f.sessions.get(consented!.active_session_id)!.status = 'running';
  const reviewed = await f.review();
  expect(reviewed.owners.filter((owner) => owner.working)).toHaveLength(1);
  const gate = deferred();
  const stop = f.stop.getMockImplementation()!;
  f.stop.mockImplementationOnce(async (...args) => {
    await gate.promise;
    return stop(...args);
  });
  const reply = await f.start(reviewed);
  // After acceptance: one agent starts a turn, a terminal gains an agent in its foreground.
  f.sessions.get(later!.active_session_id)!.status = 'running';
  f.sessions.get(terminal!.active_session_id)!.detected_agent_type = 'codex';
  gate.release();
  const attempt = await f.settle(reply);
  const outcome = (id: string) => attempt.owners.find((owner) => owner.session_id === id);
  expect(outcome(later!.active_session_id)).toEqual({
    session_id: later!.active_session_id,
    outcome: 'not_stopped',
    reason: 'unconsented_work',
  });
  expect(outcome(terminal!.active_session_id)).toMatchObject({ reason: 'unconsented_work' });
  expect(outcome(consented!.active_session_id)).toMatchObject({ outcome: 'stopped' });
  expect(attempt.phase).toBe('incomplete');
  expect(f.requested.has(later!.runtime_id)).toBe(false);
  expect(f.requested.has(terminal!.runtime_id)).toBe(false);
  expect(f.killed).toHaveBeenCalledOnce();
  // Nothing was left to fence: the daemon is not stopped after an incomplete attempt.
  expect(f.fences).toHaveLength(0);
});

it('retains an unsaved owner without asking it to stop', async () => {
  const f = fixture(['agent', 'terminal']);
  f.states.get(f.rows[0]!.active_session_id)!.journal.persistence_pending = true;
  const reviewed = await f.review();
  expect(reviewed.owners[0]!.blocker).toBe('unsaved');
  const attempt = await f.settle(await f.start(reviewed));
  expect(attempt.owners[0]).toMatchObject({ outcome: 'not_stopped', reason: 'unsaved' });
  expect(attempt.owners[1]).toMatchObject({ outcome: 'stopped' });
  expect(f.stop).toHaveBeenCalledOnce();
  expect(attempt.phase).toBe('incomplete');
});

it('reports an unconfirmed stop once and never sends it again', async () => {
  const f = fixture(['agent']);
  f.stop.mockImplementationOnce(async (session, _authorised, review) => {
    await review?.(f.states.get(session)!);
    f.requested.add(f.rows[0]!.runtime_id);
    throw ApiError.conflict('runtime_stop_unconfirmed', 'not confirmed');
  });
  const attempt = await f.settle(await f.start(await f.review()));
  expect(attempt.owners[0]).toMatchObject({ outcome: 'not_stopped', reason: 'stop_unconfirmed' });
  const again = await f.review();
  expect(again.owners[0]!.blocker).toBe('stop_pending');
  const second = await f.settle(await f.start(again));
  expect(second.owners[0]).toMatchObject({ outcome: 'not_stopped', reason: 'stop_pending' });
  expect(f.stop).toHaveBeenCalledOnce();
});

it('reports a huddle whose agents are not confirmed stopped as huddle cleanup', async () => {
  const f = fixture(['huddle']);
  f.huddleStop.mockImplementationOnce(async () => {
    f.requested.add(f.rows[0]!.runtime_id);
    throw ApiError.conflict('huddle_stop_unconfirmed', 'not confirmed');
  });
  const attempt = await f.settle(await f.start(await f.review()));
  expect(attempt.owners[0]).toMatchObject({ outcome: 'not_stopped', reason: 'huddle_cleanup' });
});

it('records an owner that exited after an earlier stop as stopped without stopping it', async () => {
  const f = fixture(['huddle', 'agent']);
  const reviewed = await f.review();
  // A huddle's stop-owned cleanup stops the agent it spawned.
  f.huddleStop.mockImplementationOnce(async () => {
    f.requested.add(f.rows[0]!.runtime_id);
    f.exit(f.rows[0]!.runtime_id);
    f.requested.add(f.rows[1]!.runtime_id);
    f.exit(f.rows[1]!.runtime_id);
  });
  const attempt = await f.settle(await f.start(reviewed));
  expect(attempt.owners.map((owner) => owner.outcome)).toEqual(['stopped', 'stopped']);
  expect(f.stop).not.toHaveBeenCalled();
  expect(attempt.phase).toBe('sessions_stopped');
});

it('leaves a huddle running when an agent it spawned started working after the review', async () => {
  const f = fixture(['huddle', 'agent', 'terminal']);
  const [huddle, spawned, terminal] = f.rows;
  f.spawned.set(huddle!.runtime_id, [spawned!.active_session_id]);
  const reviewed = await f.review();
  // A trigger asks the idle spawned agent: the huddle's stop-owned cleanup would end that turn.
  f.sessions.get(spawned!.active_session_id)!.status = 'running';
  const attempt = await f.settle(await f.start(reviewed));
  const outcome = (id: string) => attempt.owners.find((owner) => owner.session_id === id);
  expect(outcome(huddle!.active_session_id)).toEqual({
    session_id: huddle!.active_session_id,
    outcome: 'not_stopped',
    reason: 'unconsented_work',
  });
  expect(outcome(spawned!.active_session_id)).toMatchObject({ reason: 'unconsented_work' });
  expect(outcome(terminal!.active_session_id)).toMatchObject({ outcome: 'stopped' });
  expect(f.requested.has(huddle!.runtime_id)).toBe(false);
  expect(f.requested.has(spawned!.runtime_id)).toBe(false);
  expect(attempt.phase).toBe('incomplete');
});

it('stops a huddle whose spawned agents are idle or consented', async () => {
  const f = fixture(['huddle', 'agent', 'agent']);
  const [huddle, idle, working] = f.rows;
  f.spawned.set(huddle!.runtime_id, [idle!.active_session_id, working!.active_session_id]);
  f.sessions.get(working!.active_session_id)!.status = 'running';
  const attempt = await f.settle(await f.start(await f.review()));
  expect(attempt.owners.map((owner) => owner.outcome)).toEqual(['stopped', 'stopped', 'stopped']);
});

it('reports an owner that exited by itself after the review as changed, not stopped', async () => {
  const f = fixture(['agent', 'terminal']);
  const reviewed = await f.review();
  const gate = deferred();
  const stop = f.stop.getMockImplementation()!;
  f.stop.mockImplementationOnce(async (...args) => {
    await gate.promise;
    return stop(...args);
  });
  // The agent is stopped first. The terminal exits by itself meanwhile, with no stop request.
  const reply = await f.start(reviewed);
  await vi.waitFor(() => expect(f.stop).toHaveBeenCalledOnce());
  f.exit(f.rows[1]!.runtime_id);
  gate.release();
  const attempt = await f.settle(reply);
  expect(attempt.owners[1]).toEqual({
    session_id: f.rows[1]!.active_session_id,
    outcome: 'not_stopped',
    reason: 'changed',
  });
  expect(f.killed).toHaveBeenCalledOnce();
  expect(attempt.phase).toBe('incomplete');
});

it('finishes every owner after the requesting channel closes, then lifts its fence', async () => {
  const f = fixture(['agent', 'agent', 'terminal']);
  const gate = deferred();
  const stop = f.stop.getMockImplementation()!;
  f.stop.mockImplementationOnce(async (...args) => {
    await gate.promise;
    return stop(...args);
  });
  const reply = await f.start(await f.review());
  await vi.waitFor(() => expect(f.stop).toHaveBeenCalledOnce());
  f.shutdown.release(f.channel);
  gate.release();
  const attempt = await f.settle(reply);
  expect(attempt.owners.map((owner) => owner.outcome)).toEqual(['stopped', 'stopped', 'stopped']);
  expect(f.stop).toHaveBeenCalledTimes(3);
  // No engine remains to send services-stopping, so no fence may outlive the attempt.
  expect(f.fences.every((fence) => fence.lifted)).toBe(true);
});

it('reports a launch drained by the fence as launched during shut down and lifts it', async () => {
  const f = fixture(['agent']);
  let launched = '';
  f.setDrain(async () => {
    launched = f.launchNew().active_session_id;
  });
  const attempt = await f.settle(await f.start(await f.review()));
  expect(attempt.phase).toBe('incomplete');
  expect(attempt.owners).toContainEqual({
    session_id: launched,
    outcome: 'not_stopped',
    reason: 'launched_during_shutdown',
  });
  expect(f.fences[0]!.lifted).toBe(true);
});

it('lifts the fence when the engine channel closes before services-stopping', async () => {
  const f = fixture(['agent']);
  const attempt = await f.settle(await f.start(await f.review()));
  expect(f.fences[0]!.lifted).toBe(false);
  f.shutdown.release({});
  expect(f.fences[0]!.lifted).toBe(false);
  f.shutdown.release(f.channel);
  expect(f.fences[0]!.lifted).toBe(true);
  expect(
    await f.run({ action: 'services-stopping', attempt_id: attempt.attempt_id }),
  ).toMatchObject({ kind: 'error', code: 'rejected' });
  expect(f.notices).toEqual([]);
});

it('refuses abandon from another channel once the services step began', async () => {
  const f = fixture(['agent']);
  const attempt = await f.settle(await f.start(await f.review()));
  const id = attempt.attempt_id;
  await f.run({ action: 'services-stopping', attempt_id: id });
  // "Cancel the earlier shut down" applies only before the services step.
  expect(await f.run({ action: 'abandon', attempt_id: id }, {})).toEqual({
    kind: 'error',
    code: 'rejected',
  });
  expect(f.fences[0]!.lifted).toBe(false);
  expect(f.notices).toEqual([`stopping ${id}`]);
  // The engine's own abandon, after its services step failed, still lifts it.
  expect(await f.run({ action: 'abandon', attempt_id: id })).toMatchObject({ kind: 'attempt' });
  expect(f.fences[0]!.lifted).toBe(true);
  expect(f.notices).toEqual([`stopping ${id}`, `cancelled ${id}`]);
});

it('announces host-stopping only on services-stopping, and the engine abandon lifts it', async () => {
  const f = fixture(['agent']);
  const attempt = await f.settle(await f.start(await f.review()));
  const id = attempt.attempt_id;
  // Only the attempt's own channel may announce its services step.
  expect(await f.run({ action: 'services-stopping', attempt_id: id }, {})).toMatchObject({
    kind: 'error',
    code: 'rejected',
  });
  expect(f.notices).toEqual([]);
  expect(await f.run({ action: 'services-stopping', attempt_id: id })).toMatchObject({
    kind: 'attempt',
  });
  await f.run({ action: 'services-stopping', attempt_id: id });
  expect(f.notices).toEqual([`stopping ${id}`]);
  expect(f.fences[0]!.lifted).toBe(false);
  // The engine abandons on its own channel when its services step failed.
  expect(await f.run({ action: 'abandon', attempt_id: id })).toMatchObject({ kind: 'attempt' });
  expect(f.fences[0]!.lifted).toBe(true);
  await f.run({ action: 'abandon', attempt_id: id });
  f.shutdown.release(f.channel);
  expect(f.notices).toEqual([`stopping ${id}`, `cancelled ${id}`]);
});

it('lifts the fence and withdraws host-stopping when the engine channel closes after it', async () => {
  const f = fixture(['agent']);
  const attempt = await f.settle(await f.start(await f.review()));
  const id = attempt.attempt_id;
  await f.run({ action: 'services-stopping', attempt_id: id });
  // The engine died, or its abandon reply was lost, while the daemon is still running.
  f.shutdown.release(f.channel);
  expect(f.fences[0]!.lifted).toBe(true);
  expect(f.notices).toEqual([`stopping ${id}`, `cancelled ${id}`]);
  // The host can review and launch again. A later abandon announces nothing more.
  expect((await f.review()).availability).toBe('ready');
  expect(await f.run({ action: 'abandon', attempt_id: id }, {})).toMatchObject({ kind: 'attempt' });
  expect(f.notices).toEqual([`stopping ${id}`, `cancelled ${id}`]);
  expect(await f.run({ action: 'services-stopping', attempt_id: id })).toMatchObject({
    kind: 'error',
    code: 'rejected',
  });
});

it('withdraws nothing when the channel closes because the daemon itself is stopping', async () => {
  const f = fixture(['agent']);
  const attempt = await f.settle(await f.start(await f.review()));
  await f.run({ action: 'services-stopping', attempt_id: attempt.attempt_id });
  await f.shutdown.close();
  f.shutdown.release(f.channel);
  expect(f.notices).toEqual([`stopping ${attempt.attempt_id}`]);
});

it('lifts the fence on abandon before services-stopping', async () => {
  const f = fixture(['agent']);
  const attempt = await f.settle(await f.start(await f.review()));
  await f.run({ action: 'abandon', attempt_id: attempt.attempt_id });
  expect(f.fences[0]!.lifted).toBe(true);
  expect(f.notices).toEqual([`cancelled ${attempt.attempt_id}`]);
  expect(
    await f.run({ action: 'services-stopping', attempt_id: attempt.attempt_id }),
  ).toMatchObject({ kind: 'error', code: 'rejected' });
});

it('stops starting owners after abandon and leaves them planned', async () => {
  const f = fixture(['agent', 'agent']);
  const gate = deferred();
  const stop = f.stop.getMockImplementation()!;
  f.stop.mockImplementationOnce(async (...args) => {
    await gate.promise;
    return stop(...args);
  });
  const reply = await f.start(await f.review());
  await vi.waitFor(() => expect(f.stop).toHaveBeenCalledOnce());
  if (reply.kind !== 'attempt') throw new Error('not accepted');
  await f.run({ action: 'abandon', attempt_id: reply.attempt.attempt_id });
  gate.release();
  const attempt = await f.settle(reply);
  expect(attempt.phase).toBe('incomplete');
  expect(attempt.owners[1]).toMatchObject({ outcome: 'planned', reason: null });
  expect(f.stop).toHaveBeenCalledOnce();
  expect(f.fences).toHaveLength(0);
});

it('refuses a second attempt while one is in progress and offers the earlier one', async () => {
  const f = fixture(['agent']);
  const gate = deferred();
  const stop = f.stop.getMockImplementation()!;
  f.stop.mockImplementationOnce(async (...args) => {
    await gate.promise;
    return stop(...args);
  });
  const reviewed = await f.review();
  const reply = await f.start(reviewed);
  if (reply.kind !== 'attempt') throw new Error('not accepted');
  const during = await f.review();
  expect(during).toMatchObject({
    availability: 'refused',
    refusal: 'shutdown_in_progress',
    pending_attempt_id: reply.attempt.attempt_id,
    owners: [],
  });
  expect(await f.start(reviewed)).toEqual({ kind: 'error', code: 'busy' });
  gate.release();
  await f.settle(reply);
  // The sessions are stopped and the fence is held for the services step.
  expect((await f.review()).refusal).toBe('shutdown_in_progress');
  await f.run({ action: 'abandon', attempt_id: reply.attempt.attempt_id });
  expect((await f.review()).availability).toBe('ready');
});

it('refuses a reused attempt id and answers unknown attempts', async () => {
  const f = fixture([]);
  const reviewed = await f.review();
  const attempt_id = randomUUID();
  const command = {
    action: 'stop-sessions' as const,
    review_id: reviewed.review_id,
    fingerprint: reviewed.fingerprint,
    attempt_id,
    consented: [],
  };
  const first = await f.settle(await f.run(command));
  expect(first.phase).toBe('sessions_stopped');
  await f.run({ action: 'abandon', attempt_id });
  expect(await f.run(command)).toEqual({ kind: 'error', code: 'rejected' });
  expect(await f.run({ action: 'status', attempt_id: randomUUID() })).toEqual({
    kind: 'error',
    code: 'unavailable',
  });
  expect(await f.run({ action: 'abandon', attempt_id: randomUUID() })).toEqual({
    kind: 'error',
    code: 'rejected',
  });
});

it('ends the loop with the daemon and lifts nothing it did not raise', async () => {
  const f = fixture(['agent', 'agent']);
  const gate = deferred();
  const stop = f.stop.getMockImplementation()!;
  f.stop.mockImplementationOnce(async (...args) => {
    await gate.promise;
    return stop(...args);
  });
  const reply = await f.start(await f.review());
  await vi.waitFor(() => expect(f.stop).toHaveBeenCalledOnce());
  const closed = f.shutdown.close();
  gate.release();
  await closed;
  expect(f.stop).toHaveBeenCalledOnce();
  expect(f.fences).toHaveLength(0);
  if (reply.kind !== 'attempt') throw new Error('not accepted');
  expect(await f.run({ action: 'review' })).toEqual({ kind: 'error', code: 'unavailable' });
});

it('refuses every command without authority', async () => {
  const f = fixture(['agent']);
  expect(await f.shutdown.execute({ action: 'review' }, () => false, f.channel)).toEqual({
    kind: 'error',
    code: 'rejected',
  });
  expect(f.inspect).not.toHaveBeenCalled();
});
