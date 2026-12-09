import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { frontendShutdownReviewSchema, type FrontendShutdownReview } from '@puddle/shared';
import { ShutdownRouteError } from '../../../src/lib/host/shutdown/engine.js';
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

it('answers only after the daemon accepted, and holds that channel until the daemon is proven stopped', async () => {
  const f = await frontendShutdownFixture();
  const pause = vi.spyOn(f.authority, 'pause');
  const review = frontendShutdownReviewSchema.parse(await f.engine.review(allowed, live()));
  expect(review).toMatchObject({ daemon_stop: 'service', connector: 'running' });
  const body = request(review);
  const accepted = await f.engine.start(body, allowed, live());
  expect(accepted).toEqual({ attempt_id: body.attempt_id });
  // The daemon had the attempt before the reply, and was asked once.
  expect(f.daemon.attempt?.attempt_id).toBe(body.attempt_id);
  expect(f.daemon.sent('stop-sessions')).toHaveLength(1);
  await f.engine.settled();
  const [stop] = f.daemon.sent('stop-sessions');
  // Step 0 preflight, then one services stop, on the same attempt id.
  expect(f.helperCalls.map((call) => [call.verb, call.attempt])).toEqual([
    ['inspect', expect.any(String)],
    ['inspect', body.attempt_id],
    ['stop', body.attempt_id],
  ]);
  // services-stopping travelled on the attempt's own channel, still open while the helper ran.
  expect(f.daemon.sent('services-stopping').map((entry) => entry.channel)).toEqual([stop!.channel]);
  expect(f.helperCalls[2]!.released).not.toContain(stop!.channel);
  expect(f.helperCalls[2]!.attemptOpen).toBe(true);
  await vi.waitFor(() => expect(f.daemon.released).toContain(stop!.channel));
  expect(f.daemon.sent('abandon')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toEqual({
    attempt_id: body.attempt_id,
    phase: 'stopped',
    stopped: [
      ...f.daemon.sessions.map((session_id) => ({ what: 'session', session_id })),
      { what: 'connector' },
      { what: 'daemon' },
    ],
    not_stopped: [],
  });
  // Paused only after the proof, and never before the helper returned.
  expect(pause).toHaveBeenCalledOnce();
  expect(pause.mock.invocationCallOrder[0]!).toBeGreaterThan(
    f.exec.mock.invocationCallOrder.at(-1)!,
  );
  expect(await f.engine.status(false)).toEqual({
    stopped_on_request: true,
    daemon_stop: 'service',
  });
});

it('leaves nothing stopped when the browser leaves before the daemon accepted', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  let release!: () => void;
  f.daemon.acceptance = new Promise<void>((resolve) => {
    release = resolve;
  });
  const browser = new AbortController();
  const body = request(review);
  const pending = f.engine.start(body, allowed, browser.signal);
  await vi.waitFor(() => expect(f.daemon.sent('stop-sessions')).toHaveLength(1));
  browser.abort();
  await expect(pending).rejects.toThrow();
  // The daemon sees the attempt's channel close before it would have accepted.
  await vi.waitFor(() => expect(f.daemon.released).toHaveLength(2));
  release();
  await f.engine.settled();
  await new Promise((resolve) => setImmediate(resolve));
  expect(f.daemon.attempt).toBeNull();
  expect(f.engine.progress(body.attempt_id)).toBeNull();
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
  expect(f.daemon.sent('services-stopping')).toEqual([]);
});

it('allows one shut down at a time', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  let release!: () => void;
  f.daemon.acceptance = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = f.engine.start(request(review), allowed, live());
  await vi.waitFor(() => expect(f.daemon.sent('stop-sessions')).toHaveLength(1));
  await expect(f.engine.start(request(review), allowed, live())).rejects.toMatchObject({
    status: 409,
    code: 'shutdown_busy',
  });
  release();
  await first;
  await f.engine.settled();
  expect(f.daemon.sent('stop-sessions')).toHaveLength(1);
});

it('rechecks browser authority after the preflight and sends nothing once it lapsed', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  let browser = true;
  const inspect = f.helper.inspect;
  f.helper.inspect = (attempt) => {
    browser = false;
    return inspect(attempt);
  };
  await expect(f.engine.start(request(review), () => browser, live())).rejects.toThrow();
  expect(f.daemon.sent('stop-sessions')).toEqual([]);
});

it('ends a refused preflight before anything is stopped', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      refusal: 'update_in_progress',
      journal: 'absent',
      actions: [],
      daemon: 'unknown',
      connector: 'unknown',
    });
  const body = request(review);
  await expect(f.engine.start(body, allowed, live())).rejects.toMatchObject({
    status: 409,
    code: 'shutdown_refused',
  });
  expect(f.daemon.sent('stop-sessions')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toEqual({
    attempt_id: body.attempt_id,
    phase: 'refused',
    stopped: [],
    not_stopped: [{ what: 'daemon', reason: 'update_in_progress' }],
  });
});

it('shows a review refused by the helper before confirmation', async () => {
  const f = await frontendShutdownFixture();
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      refusal: 'busy',
      journal: 'absent',
      actions: [],
      daemon: 'unknown',
      connector: 'unknown',
    });
  expect(await f.engine.review(allowed, live())).toMatchObject({
    availability: 'refused',
    refusal: 'busy',
    connector: 'running',
    daemon_stop: 'service',
  });
  // Only the helper can tell a stopped connector from an absent one.
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      journal: 'absent',
      actions: [],
      daemon: 'running',
      connector: 'stopped',
    });
  expect(await f.engine.review(allowed, live())).toMatchObject({
    availability: 'ready',
    connector: 'stopped',
  });
  // A host whose services cannot be identified is not offered the services step.
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, { refusal: 'service_unknown', journal: 'absent', actions: [] });
  expect(await f.engine.review(allowed, live())).toMatchObject({
    availability: 'ready',
    daemon_stop: 'unsupported',
  });
});

it('observes a lost services reply without a second stop, and keeps the daemon reachable', async () => {
  const f = await frontendShutdownFixture();
  const pause = vi.spyOn(f.authority, 'pause');
  const review = await f.engine.review(allowed, live());
  f.helper.stop = () => 'lost';
  f.helper.inspect = (attempt) =>
    attempt === body.attempt_id && f.helperCalls.some((call) => call.verb === 'stop')
      ? servicesResult(attempt, {
          refusal: 'attempt_exists',
          actions: [
            { name: 'stop-connector', state: 'finished' },
            { name: 'stop-daemon', state: 'started' },
            { name: 'restore-connector', state: 'planned' },
          ],
          daemon: 'unconfirmed',
        })
      : servicesResult(attempt, { journal: 'absent', actions: [], daemon: 'running' });
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  // The journal is read a bounded number of times while the stop stays unsettled.
  expect(f.helperCalls.map((call) => call.verb)).toEqual([
    'inspect',
    'inspect',
    'stop',
    ...Array<string>(6).fill('inspect'),
  ]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    stopped: expect.arrayContaining([{ what: 'connector' }]),
    not_stopped: [{ what: 'daemon', reason: 'service_reply_lost' }],
    connector_restore: 'pending',
  });
  // The fence is withdrawn on the attempt's own channel, once.
  const [stop] = f.daemon.sent('stop-sessions');
  expect(f.daemon.sent('abandon').map((entry) => entry.channel)).toEqual([stop!.channel]);
  expect(pause).not.toHaveBeenCalled();
  expect((await f.engine.status(false)).stopped_on_request).toBe(false);
});

it('reports a helper that ran nothing as left running, never as a lost reply', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  // The selected release's capabilities cannot be read once the sessions have stopped.
  const run = f.exec.getMockImplementation()!;
  f.exec.mockImplementation(async (command: string) => {
    const reviewed = f.helperCalls.some(
      (call) => call.verb === 'inspect' && call.attempt === body.attempt_id,
    );
    if (reviewed && command.includes('HOST_CAPABILITIES.json'))
      return { code: 1, stdout: '', stderr: '' };
    return run(command);
  });
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  // No stop ran, so there is no journal to observe.
  expect(f.helperCalls.map((call) => call.verb)).toEqual(['inspect', 'inspect']);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'changed' }],
  });
  expect(f.daemon.sent('abandon')).toHaveLength(1);
  expect((await f.engine.status(false)).stopped_on_request).toBe(false);
});

it('reads a lost services reply again until the helper settled, never stopping twice', async () => {
  const f = await frontendShutdownFixture();
  const pause = vi.spyOn(f.authority, 'pause');
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  f.helper.stop = () => 'lost';
  let reads = 0;
  f.helper.inspect = (attempt) => {
    if (attempt !== body.attempt_id || !f.helperCalls.some((call) => call.verb === 'stop'))
      return servicesResult(attempt, { journal: 'absent', actions: [], daemon: 'running' });
    reads++;
    // Over SSH only the local client timed out: the host helper is still stopping the daemon.
    return reads === 1
      ? servicesResult(attempt, {
          refusal: 'attempt_exists',
          actions: [
            { name: 'stop-connector', state: 'finished' },
            { name: 'stop-daemon', state: 'started' },
            { name: 'restore-connector', state: 'planned' },
          ],
          daemon: 'unconfirmed',
        })
      : servicesResult(attempt, { refusal: 'attempt_exists' });
  };
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.helperCalls.map((call) => call.verb)).toEqual([
    'inspect',
    'inspect',
    'stop',
    'inspect',
    'inspect',
  ]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({ phase: 'stopped' });
  expect(f.daemon.sent('abandon')).toEqual([]);
  expect(pause).toHaveBeenCalledOnce();
});

it('never runs the services step once its channel was lost with the services reply', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  f.daemon.stoppingPolls = Number.POSITIVE_INFINITY;
  const body = request(review);
  await f.engine.start(body, allowed, live());
  const channel = f.connections.at(-1)!;
  const send = channel.hostShutdown.bind(channel);
  vi.spyOn(channel, 'hostShutdown').mockImplementation(async (command) => {
    const reply = await send(command);
    // The reply arrived, and the channel dropped with it: the daemon lifted its fence.
    if (command.action === 'services-stopping') channel.close();
    return reply;
  });
  f.daemon.stoppingPolls = 0;
  await f.engine.settled();
  expect(f.daemon.sent('services-stopping')).toHaveLength(1);
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'changed' }],
  });
});

it("sends nothing when the frontend's own connection is lost before the stop", async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  const inspect = f.helper.inspect;
  f.helper.inspect = (attempt) => {
    f.authority.setTransportAvailable(false);
    return inspect(attempt);
  };
  const body = request(review);
  await expect(f.engine.start(body, allowed, live())).rejects.toMatchObject({
    status: 503,
    code: 'shutdown_unavailable',
  });
  expect(f.daemon.sent('stop-sessions')).toEqual([]);
  expect(f.connections).toHaveLength(1);
  expect(f.engine.progress(body.attempt_id)).toBeUndefined();
});

it("withdraws an unaccepted stop when the frontend's own connection changes", async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  let release!: () => void;
  f.daemon.acceptance = new Promise<void>((resolve) => {
    release = resolve;
  });
  const body = request(review);
  const pending = f.engine.start(body, allowed, live());
  await vi.waitFor(() => expect(f.daemon.sent('stop-sessions')).toHaveLength(1));
  f.authority.setTransportAvailable(false);
  await expect(pending).rejects.toMatchObject({ status: 503 });
  const [stop] = f.daemon.sent('stop-sessions');
  await vi.waitFor(() => expect(f.daemon.released).toContain(stop!.channel));
  release();
  await f.engine.settled();
  await new Promise((resolve) => setImmediate(resolve));
  expect(f.daemon.attempt).toBeNull();
  expect(f.engine.progress(body.attempt_id)).toBeNull();
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
});

it('answers changed when the daemon rejects an abandon for an attempt it does not know', async () => {
  const f = await frontendShutdownFixture();
  await expect(f.engine.abandon(randomUUID(), allowed, live())).rejects.toMatchObject({
    status: 409,
    code: 'shutdown_changed',
  });
  expect(f.daemon.sent('abandon')).toHaveLength(1);
});

it('reads the supervisor marker again after a failed read, outside the status request', async () => {
  const f = await frontendShutdownFixture();
  const readFile = vi.mocked(f.transport.readFile);
  await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(1));
  readFile.mockRejectedValueOnce(new Error('ssh dropped'));
  // A new control generation reads it once more, without a browser waiting.
  f.authority.setTransportAvailable(false);
  f.authority.setTransportAvailable(true);
  await vi.waitFor(() => expect(f.authority.state).toBe('ready'));
  await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
  // The failure answered that read only: the next status reads the marker again.
  expect(await f.engine.status(false)).toMatchObject({ daemon_stop: 'service' });
  expect(readFile).toHaveBeenCalledTimes(3);
  expect(await f.engine.status(false)).toMatchObject({ daemon_stop: 'service' });
  expect(readFile).toHaveBeenCalledTimes(3);
});

it("reports the launching start's connector restore until a new shut down is accepted", async () => {
  const quiet = await frontendShutdownFixture({ engine: { connectorRestore: 'not_needed' } });
  expect(await quiet.engine.status(false)).not.toHaveProperty('connector_restore');
  const f = await frontendShutdownFixture({ engine: { connectorRestore: 'failed' } });
  expect(await f.engine.status(false)).toMatchObject({ connector_restore: 'failed' });
  const review = await f.engine.review(allowed, live());
  await f.engine.start(request(review), allowed, live());
  expect(await f.engine.status(false)).not.toHaveProperty('connector_restore');
  await f.engine.settled();
});

it('treats a rejected services step as the end of the attempt, never running the helper', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  f.daemon.servicesStopping = { kind: 'error', code: 'rejected' };
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'changed' }],
  });
});

it('leaves the services running when a session survived', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  f.daemon.settleAs = 'incomplete';
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('services-stopping')).toEqual([]);
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toEqual({
    attempt_id: body.attempt_id,
    phase: 'incomplete',
    stopped: [{ what: 'session', session_id: f.daemon.sessions[1] }],
    not_stopped: [
      { what: 'session', session_id: f.daemon.sessions[0], reason: 'unconsented_work' },
    ],
  });
});

it('answers unavailable when the daemon is lost mid-attempt, and never stops services blind', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  f.daemon.stoppingPolls = Number.POSITIVE_INFINITY;
  // The daemon goes away while it answers the first status read.
  f.daemon.onStatus = () => void f.stopControl();
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.daemon.sent('status')).toHaveLength(1);
  expect(f.engine.progress(body.attempt_id)).toBeNull();
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
  expect(f.daemon.sent('services-stopping')).toEqual([]);
});

it('stops an SSH-attached daemon through its lease after suspending it', async () => {
  const lease = {
    ensureRunning: vi.fn(async () => {}),
    suspend: vi.fn(),
    suspended: false,
    stop: vi.fn(async () => true),
  };
  const f = await frontendShutdownFixture({ marker: 'nohup\n', engine: { lease } });
  // The helper still checks updates and removal first, then names the supervisor.
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      refusal: 'unsupported_supervision',
      supervisor: 'nohup',
      journal: 'absent',
      actions: [],
      daemon: 'unknown',
      connector: 'unknown',
    });
  const review = await f.engine.review(allowed, live());
  expect(review.daemon_stop).toBe('attached');
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(lease.suspend.mock.invocationCallOrder[0]!).toBeLessThan(
    lease.stop.mock.invocationCallOrder[0]!,
  );
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'stopped',
    stopped: expect.arrayContaining([{ what: 'daemon' }]),
  });
});

// One fixture per test: each runs a real host control in a temporary home, which takes
// several seconds on Windows, so several in one test would not fit its timeout.
it('offers nothing on an older daemon', async () => {
  const older = await frontendShutdownFixture({ minor: 56 });
  expect(await older.engine.status(false)).toEqual({
    stopped_on_request: false,
    daemon_stop: 'unsupported',
  });
  await expect(
    older.engine.start(
      { review_id: randomUUID(), fingerprint: 'f', attempt_id: randomUUID(), consented: [] },
      allowed,
      live(),
    ),
  ).rejects.toBeInstanceOf(ShutdownRouteError);
  expect(older.daemon.commands).toEqual([]);
  expect(older.exec).not.toHaveBeenCalled();
});

it('offers nothing under a none marker', async () => {
  // Nothing records how a daemon under a none marker was started, so nothing could start it.
  const none = await frontendShutdownFixture({ marker: 'none\n' });
  expect((await none.engine.status(false)).daemon_stop).toBe('unsupported');
});

it('offers nothing to a Windows home with no marker', async () => {
  // A Windows home with no supervision marker is never offered a stop, and no POSIX read
  // or command reaches it (windows.test.ts has the Windows cases).
  const windows = await frontendShutdownFixture({ hostPlatform: 'win32', windowsMarker: null });
  expect((await windows.engine.status(false)).daemon_stop).toBe('unsupported');
  expect(windows.transport.readFile).not.toHaveBeenCalled();
  expect(windows.exec).not.toHaveBeenCalled();
});

it('offers nothing with an older helper', async () => {
  const helper = await frontendShutdownFixture({ application: { major: 28, minor: 56 } });
  const review = await helper.engine.review(allowed, live());
  await expect(helper.engine.start(request(review), allowed, live())).rejects.toMatchObject({
    status: 409,
    code: 'shutdown_refused',
  });
  // The older helper is never given a flag it does not know.
  expect(helper.exec.mock.calls.some(([command]) => command.includes('-shutdown'))).toBe(false);
  expect(helper.daemon.sent('stop-sessions')).toEqual([]);
});

it('probes a stopped host once per request and resumes only when it answers', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  await f.engine.start(request(review), allowed, live());
  await f.engine.settled();
  const [stop] = f.daemon.sent('stop-sessions');
  await vi.waitFor(() => expect(f.daemon.released).toContain(stop!.channel));
  // The daemon is gone: the frontend's own channel drops and nothing reopens it.
  f.authority.setTransportAvailable(false);
  f.setAvailable(false);
  f.authority.setTransportAvailable(true);
  const opens = f.opens();
  expect(await f.engine.status(false)).toMatchObject({ stopped_on_request: true });
  expect(f.opens()).toBe(opens);
  expect(await f.engine.status(true)).toMatchObject({ stopped_on_request: true });
  expect(f.opens()).toBe(opens + 1);
  expect(f.authority.state).not.toBe('ready');
  f.setAvailable(true);
  expect(await f.engine.status(true)).toMatchObject({ stopped_on_request: false });
  expect(f.opens()).toBe(opens + 2);
  expect(f.authority.state).toBe('ready');
});

it('abandons an earlier attempt only before its services step', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  f.daemon.stoppingPolls = Number.POSITIVE_INFINITY;
  const body = request(review);
  await f.engine.start(body, allowed, live());
  // This frontend's own attempt is still in its sessions step: abandon is sent once.
  expect(await f.engine.abandon(body.attempt_id, allowed, live())).toEqual({
    attempt_id: body.attempt_id,
  });
  expect(f.daemon.sent('abandon')).toHaveLength(1);
  await f.engine.settled();
  expect(f.engine.progress(body.attempt_id)).toMatchObject({ phase: 'incomplete' });
  expect(f.daemon.sent('services-stopping')).toEqual([]);
});

it('refuses to abandon its own attempt once the services step began', async () => {
  const f = await frontendShutdownFixture();
  const review = await f.engine.review(allowed, live());
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const body = request(review);
  const exec = f.exec.getMockImplementation()!;
  f.exec.mockImplementation(async (command: string) => {
    if (command.includes('--stop-services')) {
      entered();
      await held;
    }
    return exec(command);
  });
  await f.engine.start(body, allowed, live());
  await started;
  await expect(f.engine.abandon(body.attempt_id, allowed, live())).rejects.toMatchObject({
    status: 409,
    code: 'shutdown_services_started',
  });
  release();
  await f.engine.settled();
  expect(f.daemon.sent('abandon')).toEqual([]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({ phase: 'stopped' });
});
