import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { FrontendShutdownReview, HostShutdownServicesResult } from '@puddle/shared';
import { frontendShutdownFixture, servicesResult } from '../../helpers/frontend-shutdown.js';

const allowed = () => true;
const live = () => new AbortController().signal;

function request(review: FrontendShutdownReview, attempt_id = randomUUID()) {
  return {
    review_id: review.review_id,
    fingerprint: review.fingerprint,
    attempt_id,
    consented: review.owners.filter((owner) => owner.working).map((owner) => owner.session_id),
  };
}

const detached = (
  attempt: string,
  fields: Partial<HostShutdownServicesResult> = {},
): HostShutdownServicesResult =>
  servicesResult(attempt, {
    supervisor: 'nohup',
    journal: 'present',
    actions: [{ name: 'stop-daemon', state: 'started' }],
    connector: 'absent',
    daemon: 'running',
    ...fields,
  });

/**
 * P4: a host whose installer chose nohup. The helper's first stop records the intent, the
 * engine sends exit-daemon once on the attempt's channel, and the second stop only proves.
 */
async function fixture(connector: 'running' | 'absent' = 'absent') {
  const f = await frontendShutdownFixture({ marker: 'nohup\n' });
  let exited = false;
  f.daemon.onExit = () => {
    exited = true;
  };
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      supervisor: 'nohup',
      journal: 'absent',
      actions: [],
      daemon: 'running',
      connector,
    });
  let stops = 0;
  f.helper.stop = (attempt) => {
    stops++;
    if (stops === 1) return detached(attempt, { connector });
    return exited
      ? detached(attempt, {
          actions: [{ name: 'stop-daemon', state: 'finished' }],
          connector,
          daemon: 'stopped',
        })
      : detached(attempt, { connector, daemon: 'unconfirmed' });
  };
  return { ...f, exited: () => exited, stops: () => stops };
}

it('reports a nohup daemon as detached in status and review', async () => {
  const f = await fixture('running');
  expect(await f.engine.status(false)).toEqual({
    stopped_on_request: false,
    daemon_stop: 'detached',
  });
  expect(await f.engine.review(allowed, live())).toMatchObject({
    availability: 'ready',
    daemon_stop: 'detached',
    connector: 'running',
  });
});

it('records the intent, sends exit-daemon once on the attempt channel, then proves the stop', async () => {
  const f = await fixture();
  const pause = vi.spyOn(f.authority, 'pause');
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.helperCalls.map((call) => call.verb)).toEqual(['inspect', 'inspect', 'stop', 'stop']);
  const [stop] = f.daemon.sent('stop-sessions');
  const exits = f.daemon.sent('exit-daemon');
  expect(exits.map((entry) => entry.channel)).toEqual([stop!.channel]);
  // services-stopping, then the first helper stop, then the exit, then the proof.
  const order = f.daemon.commands.map((entry) => entry.command.action);
  expect(order.indexOf('services-stopping')).toBeLessThan(order.indexOf('exit-daemon'));
  expect(f.helperCalls[2]!.attemptOpen).toBe(true);
  expect(f.exited()).toBe(true);
  expect(f.engine.progress(body.attempt_id)).toEqual({
    attempt_id: body.attempt_id,
    phase: 'stopped',
    stopped: [
      ...f.daemon.sessions.map((session_id) => ({ what: 'session', session_id })),
      { what: 'daemon' },
    ],
    not_stopped: [],
  });
  expect(f.daemon.sent('abandon')).toEqual([]);
  expect(pause).toHaveBeenCalledOnce();
  expect(await f.engine.status(false)).toMatchObject({ stopped_on_request: true });
});

it('leaves a connector no manager supervises running and never names a connector step', async () => {
  const f = await fixture('running');
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  const phases: string[] = [];
  const stop = f.helper.stop;
  f.helper.stop = (attempt) => {
    phases.push(f.engine.progress(body.attempt_id)!.phase);
    return stop(attempt);
  };
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(phases).toEqual(['stopping_daemon', 'stopping_daemon']);
  const progress = f.engine.progress(body.attempt_id)!;
  expect(progress.phase).toBe('stopped');
  expect([...progress.stopped, ...progress.not_stopped]).not.toContainEqual(
    expect.objectContaining({ what: 'connector' }),
  );
});

it('sends no exit when the first helper reply is lost', async () => {
  const f = await fixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  f.helper.stop = () => 'lost';
  const inspect = f.helper.inspect;
  f.helper.inspect = (attempt) =>
    attempt === body.attempt_id && f.helperCalls.some((call) => call.verb === 'stop')
      ? detached(attempt, { refusal: 'attempt_exists', daemon: 'unconfirmed' })
      : inspect(attempt);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('exit-daemon')).toEqual([]);
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toHaveLength(1);
  // Nothing was sent, so the daemon is reported as left running, never as a stop sent.
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'changed' }],
  });
  // The journal's recorded intent is withdrawn once, after the observation settled.
  expect(f.helperCalls.map((call) => call.verb).slice(-2)).toEqual(['inspect', 'withdraw']);
  expect(f.helperCalls.filter((call) => call.verb === 'withdraw')).toHaveLength(1);
  // The fence is withdrawn on the attempt's own channel, once.
  expect(f.daemon.sent('abandon')).toHaveLength(1);
});

it('sends no exit and withdraws nothing when the helper ran nothing', async () => {
  const f = await fixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  // The selected release's capabilities cannot be read once the sessions have stopped.
  const run = f.exec.getMockImplementation()!;
  let refused = 0;
  f.exec.mockImplementation(async (command: string) => {
    const reviewed = f.helperCalls.some(
      (call) => call.verb === 'inspect' && call.attempt === body.attempt_id,
    );
    if (reviewed && command.includes('HOST_CAPABILITIES.json')) {
      refused++;
      return { code: 1, stdout: '', stderr: '' };
    }
    return run(command);
  });
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.helperCalls.map((call) => call.verb)).toEqual(['inspect', 'inspect']);
  // Nothing was recorded, so nothing is observed or withdrawn: the one refused stop only.
  expect(refused).toBe(1);
  expect(f.daemon.sent('exit-daemon')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'changed' }],
  });
  expect(f.daemon.sent('abandon')).toHaveLength(1);
  expect(f.exited()).toBe(false);
});

it('reports a helper refusal observed after a lost first reply, withdrawing nothing', async () => {
  const f = await fixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  f.helper.stop = () => 'lost';
  const inspect = f.helper.inspect;
  f.helper.inspect = (attempt) =>
    attempt === body.attempt_id && f.helperCalls.some((call) => call.verb === 'stop')
      ? detached(attempt, {
          refusal: 'update_in_progress',
          journal: 'absent',
          actions: [],
          daemon: 'running',
        })
      : inspect(attempt);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('exit-daemon')).toEqual([]);
  expect(f.helperCalls.filter((call) => call.verb === 'withdraw')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'update_in_progress' }],
  });
});

it('sends no exit when the helper refused to record one', async () => {
  const f = await fixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  f.helper.stop = (attempt) =>
    detached(attempt, { refusal: 'service_unknown', journal: 'absent', actions: [] });
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('exit-daemon')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'unavailable' }],
  });
});

it('ends the attempt on a refused exit, without proving or resending', async () => {
  const f = await fixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  f.daemon.exitDaemon = { kind: 'error', code: 'rejected' };
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('exit-daemon')).toHaveLength(1);
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toHaveLength(1);
  // The refused exit was never dispatched: the journal records that, once.
  expect(f.helperCalls.filter((call) => call.verb === 'withdraw')).toHaveLength(1);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'changed' }],
  });
  expect((await f.engine.status(false)).stopped_on_request).toBe(false);
});

it('proves a stop whose exit reply was lost, and never sends the exit again', async () => {
  const f = await fixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  await f.engine.start(body, allowed, live());
  const channel = f.connections.at(-1)!;
  const send = channel.hostShutdown.bind(channel);
  vi.spyOn(channel, 'hostShutdown').mockImplementation(async (command) => {
    const reply = await send(command);
    // The daemon accepted and closed before its reply arrived.
    if (command.action === 'exit-daemon') {
      channel.close();
      throw new Error('The channel closed');
    }
    return reply;
  });
  await f.engine.settled();
  expect(f.daemon.sent('exit-daemon')).toHaveLength(1);
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toHaveLength(2);
  // An exit that may have been accepted is never withdrawn.
  expect(f.helperCalls.filter((call) => call.verb === 'withdraw')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'stopped',
    stopped: expect.arrayContaining([{ what: 'daemon' }]),
  });
});

it('reports a daemon that did not exit as unconfirmed, sending nothing more', async () => {
  const f = await fixture();
  f.daemon.onExit = null;
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('exit-daemon')).toHaveLength(1);
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toHaveLength(2);
  expect(f.helperCalls.filter((call) => call.verb === 'withdraw')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'service_unconfirmed' }],
  });
});

it('observes a lost proof through the journal, never sending the exit again', async () => {
  const f = await fixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  const stop = f.helper.stop;
  f.helper.stop = (attempt) => (f.stops() === 0 ? stop(attempt) : 'lost');
  f.helper.inspect = (attempt) =>
    attempt === body.attempt_id && f.helperCalls.some((call) => call.verb === 'stop')
      ? detached(attempt, {
          refusal: 'attempt_exists',
          daemon: f.exited() ? 'stopped' : 'unconfirmed',
        })
      : servicesResult(attempt, {
          supervisor: 'nohup',
          journal: 'absent',
          actions: [],
          daemon: 'running',
          connector: 'absent',
        });
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('exit-daemon')).toHaveLength(1);
  expect(f.helperCalls.map((call) => call.verb)).toEqual([
    'inspect',
    'inspect',
    'stop',
    'stop',
    'inspect',
  ]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({ phase: 'stopped' });
});
