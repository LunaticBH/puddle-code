import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  frontendShutdownReviewSchema,
  type FrontendShutdownReview,
  type HostShutdownServicesResult,
} from '@puddle/shared';
import { FrontendShutdown } from '../../../src/lib/host/shutdown/engine.js';
import type { Transport } from '../../../src/lib/transport/transport.js';
import { frontendShutdownFixture, servicesResult } from '../../helpers/frontend-shutdown.js';

import { versionFixture } from '../../../../shared/test/helpers/version.js';
/**
 * Shut down on a local Windows home (P5b), on every OS: the real private host control in a
 * temporary home with the daemon half faked, and the home's operations a stand-in that
 * records each helper argv. No helper, supervisor, task or process is reached.
 */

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

type Action = HostShutdownServicesResult['actions'][number];
const planned = (connector: boolean): Action[] => [
  ...(connector ? [{ name: 'stop-connector' as const, state: 'planned' as const }] : []),
  { name: 'stop-daemon', state: 'planned' },
  { name: 'stop-supervisor', state: 'planned' },
];

/** What the Windows helper answers: a review with its plan, then the stop's journal. */
async function windowsFixture(
  options: Parameters<typeof frontendShutdownFixture>[0] & { connector?: boolean } = {},
) {
  const f = await frontendShutdownFixture({ hostPlatform: 'win32', ...options });
  const supervisor = options.windowsMarker === 'detached' ? 'windows_detached' : 'windows_task';
  const connector = options.connector ?? false;
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      supervisor,
      journal: 'absent',
      actions: planned(connector),
      connector: connector ? 'running' : 'absent',
      daemon: 'running',
    });
  f.helper.stop = (attempt) =>
    servicesResult(attempt, {
      supervisor,
      actions: planned(connector).map((action) => ({ ...action, state: 'finished' })),
      connector: connector ? 'stopped' : 'absent',
      daemon: 'stopped',
    });
  // A Windows daemon still reports its supervisor as unknown, for older CLIs.
  const review = f.daemon.review.bind(f.daemon);
  f.daemon.review = () => {
    const reply = review();
    if (reply.kind === 'review') reply.review.supervisor = 'unknown';
    return reply;
  };
  return { ...f, supervisor };
}

it('stops a task home through its own helper, never a POSIX command', async () => {
  const f = await windowsFixture({ connector: true });
  const pause = vi.spyOn(f.authority, 'pause');
  expect(await f.engine.status(false)).toEqual({
    stopped_on_request: false,
    daemon_stop: 'windows',
  });
  const review = frontendShutdownReviewSchema.parse(await f.engine.review(allowed, live()));
  expect(review).toMatchObject({
    daemon_stop: 'windows',
    windows_start: 'sign_in',
    supervisor: 'unknown',
    connector: 'running',
  });
  const body = request(review);
  expect(await f.engine.start(body, allowed, live())).toEqual({ attempt_id: body.attempt_id });
  await f.engine.settled();
  expect(f.helperCalls.map((call) => [call.verb, call.attempt])).toEqual([
    ['inspect', expect.any(String)],
    ['inspect', body.attempt_id],
    ['stop', body.attempt_id],
  ]);
  // Argv to the selected release's helper, with the timeouts every host has.
  expect(f.windows.runSelectedHelper.mock.calls.map(([args, ms]) => [args[0], ms])).toEqual([
    ['--inspect-shutdown', 30_000],
    ['--inspect-shutdown', 30_000],
    ['--stop-services', 360_000],
  ]);
  expect(f.exec).not.toHaveBeenCalled();
  expect(f.transport.readFile).not.toHaveBeenCalled();
  // services-stopping on the attempt's own channel, still open while the helper ran.
  const [stop] = f.daemon.sent('stop-sessions');
  expect(f.daemon.sent('services-stopping').map((entry) => entry.channel)).toEqual([stop!.channel]);
  expect(f.helperCalls[2]!.attemptOpen).toBe(true);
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
  expect(pause).toHaveBeenCalledOnce();
  expect(await f.engine.status(false)).toEqual({
    stopped_on_request: true,
    daemon_stop: 'windows',
  });
});

it('says a detached home starts again only when Puddle is opened', async () => {
  const f = await windowsFixture({ windowsMarker: 'detached' });
  const review = await f.engine.review(allowed, live());
  expect(review).toMatchObject({ daemon_stop: 'windows', windows_start: 'launch' });
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'stopped',
    stopped: expect.arrayContaining([{ what: 'daemon' }]),
  });
  // No connector step was planned, so none is reported.
  expect(f.engine.progress(body.attempt_id)!.stopped).not.toContainEqual({ what: 'connector' });
});

// One fixture per test: each runs a real host control in a temporary home, which takes
// several seconds on Windows, so a loop of them would not fit one test's timeout.
it.each([
  ['an older daemon', { fork: 66 }],
  ['no marker', { windowsMarker: null }],
  ['a none marker', { windowsMarker: 'none' }],
  ['a nohup marker', { windowsMarker: 'nohup' }],
  // The selected release predates the Windows helper verbs.
  ['an older release', { release: { fork: 73 } }],
  // An official release at the same application minor has no fork counter.
  ['an official release', { release: { version: '0.6.4', fork: null } }],
])('refuses %s', async (_name, options: Parameters<typeof windowsFixture>[0] & {}) => {
  const f = await windowsFixture(options);
  expect(await f.engine.status(false)).toEqual({
    stopped_on_request: false,
    daemon_stop: 'unsupported',
  });
  if (options.fork === undefined) {
    const review = await f.engine.review(allowed, live());
    expect(review.daemon_stop).toBe('unsupported');
    expect(review).not.toHaveProperty('windows_start');
    await expect(f.engine.start(request(review), allowed, live())).rejects.toMatchObject({
      status: 409,
      code: 'shutdown_refused',
    });
  }
  expect(f.windows.runSelectedHelper).not.toHaveBeenCalled();
  expect(f.daemon.sent('stop-sessions')).toEqual([]);
  expect(f.exec).not.toHaveBeenCalled();
  expect(f.transport.readFile).not.toHaveBeenCalled();
});

it.each([
  [
    'a helper refusal',
    { refusal: 'unsupported_supervision' as const, supervisor: 'windows_task' as const },
  ],
  [
    'an unknown service',
    { refusal: 'service_unknown' as const, supervisor: 'windows_task' as const },
  ],
  ['no Windows marker read', { refusal: null, supervisor: 'unknown' as const }],
])('hides the stop after %s', async (_name, fields) => {
  const f = await windowsFixture();
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      ...fields,
      journal: 'absent',
      actions: fields.refusal ? [] : planned(false),
      connector: fields.refusal ? 'unknown' : 'absent',
      daemon: fields.refusal ? 'unknown' : 'running',
    });
  const review = await f.engine.review(allowed, live());
  expect(review.daemon_stop).toBe('unsupported');
  expect(review).not.toHaveProperty('windows_start');
  await expect(f.engine.start(request(review), allowed, live())).rejects.toMatchObject({
    status: 409,
    code: 'shutdown_refused',
  });
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
  expect(f.daemon.sent('stop-sessions')).toEqual([]);
});

it('hides the stop when the helper cannot be read', async () => {
  const f = await windowsFixture();
  f.helper.inspect = () => 'lost';
  const review = await f.engine.review(allowed, live());
  expect(review.daemon_stop).toBe('unsupported');
  expect(review).not.toHaveProperty('windows_start');
});

it.each(['started', 'planned'] as const)(
  'reports a supervisor %s, not exited, as incomplete, the daemon stopped and nothing abandoned',
  async (state) => {
    const f = await windowsFixture();
    const pause = vi.spyOn(f.authority, 'pause');
    f.helper.stop = (attempt) =>
      servicesResult(attempt, {
        supervisor: 'windows_task',
        actions: [
          { name: 'stop-daemon', state: 'finished' },
          { name: 'stop-supervisor', state },
        ],
        connector: 'absent',
        daemon: 'stopped',
      });
    const review = await f.engine.review(allowed, live());
    const body = request(review);
    await f.engine.start(body, allowed, live());
    await f.engine.settled();
    expect(f.engine.progress(body.attempt_id)).toEqual({
      attempt_id: body.attempt_id,
      phase: 'incomplete',
      stopped: [
        ...f.daemon.sessions.map((session_id) => ({ what: 'session', session_id })),
        { what: 'daemon' },
      ],
      not_stopped: [],
    });
    // The daemon is gone: there is nothing to withdraw, and this frontend knows it stopped.
    expect(f.daemon.sent('abandon')).toEqual([]);
    expect(pause).toHaveBeenCalledOnce();
    // Every window reads this, not only the one whose dialog followed the attempt (fork 75).
    expect(await f.engine.status(false)).toEqual({
      stopped_on_request: true,
      supervisor_left: true,
      daemon_stop: 'windows',
    });
    expect(f.helperCalls.filter((call) => call.verb === 'stop')).toHaveLength(1);
  },
);

it('forgets a supervisor left behind once Puddle runs again', async () => {
  const f = await windowsFixture();
  f.helper.stop = (attempt) =>
    servicesResult(attempt, {
      supervisor: 'windows_task',
      actions: [
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'started' },
      ],
      connector: 'absent',
      daemon: 'stopped',
    });
  const review = await f.engine.review(allowed, live());
  await f.engine.start(request(review), allowed, live());
  await f.engine.settled();
  const [stop] = f.daemon.sent('stop-sessions');
  await vi.waitFor(() => expect(f.daemon.released).toContain(stop!.channel));
  f.authority.setTransportAvailable(false);
  f.setAvailable(false);
  f.authority.setTransportAvailable(true);
  expect(await f.engine.status(false)).toMatchObject({ supervisor_left: true });
  // A probe finds the daemon answering again: neither fact is reported any more.
  f.setAvailable(true);
  const status = await f.engine.status(true);
  expect(status).toMatchObject({ stopped_on_request: false });
  expect(status).not.toHaveProperty('supervisor_left');
});

it('never reports a supervisor left after a stop that finished', async () => {
  const f = await windowsFixture();
  const review = await f.engine.review(allowed, live());
  await f.engine.start(request(review), allowed, live());
  await f.engine.settled();
  expect(await f.engine.status(false)).toEqual({
    stopped_on_request: true,
    daemon_stop: 'windows',
  });
});

it('reports a helper that could not read the release as left running, never a lost reply', async () => {
  const f = await windowsFixture();
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  // The capabilities file is held, for example by a scan, once the sessions have stopped.
  const read = f.windows.readSelectedFile.getMockImplementation()!;
  f.windows.readSelectedFile.mockImplementation(async (name: string) => {
    if (f.helperCalls.some((call) => call.attempt === body.attempt_id)) throw new Error('EBUSY');
    return read(name);
  });
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.helperCalls.map((call) => [call.verb, call.attempt])).toEqual([
    ['inspect', expect.any(String)],
    ['inspect', body.attempt_id],
  ]);
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'changed' }],
  });
  expect(f.daemon.sent('abandon')).toHaveLength(1);
  expect((await f.engine.status(false)).stopped_on_request).toBe(false);
});

it('abandons once when the daemon cannot be proven stopped', async () => {
  const f = await windowsFixture();
  const pause = vi.spyOn(f.authority, 'pause');
  f.helper.stop = (attempt) =>
    servicesResult(attempt, {
      supervisor: 'windows_task',
      actions: [
        { name: 'stop-daemon', state: 'started' },
        { name: 'stop-supervisor', state: 'planned' },
      ],
      connector: 'absent',
      daemon: 'unconfirmed',
    });
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.engine.progress(body.attempt_id)).toMatchObject({
    phase: 'incomplete',
    not_stopped: [{ what: 'daemon', reason: 'service_unconfirmed' }],
  });
  expect(f.daemon.sent('abandon')).toHaveLength(1);
  expect(pause).not.toHaveBeenCalled();
  expect((await f.engine.status(false)).stopped_on_request).toBe(false);
});

it.each(['finished', 'started'] as const)(
  'observes a lost helper through its journal, never a second stop (supervisor %s)',
  async (supervisor) => {
    const f = await windowsFixture();
    f.helper.stop = () => 'lost';
    const inspect = f.helper.inspect;
    let reads = 0;
    f.helper.inspect = (attempt) => {
      if (f.helperCalls.every((call) => call.verb !== 'stop')) return inspect(attempt);
      reads++;
      return servicesResult(attempt, {
        supervisor: 'windows_task',
        refusal: 'attempt_exists',
        actions: [
          { name: 'stop-daemon', state: 'finished' },
          { name: 'stop-supervisor', state: supervisor },
        ],
        connector: 'absent',
        daemon: 'stopped',
      });
    };
    const review = await f.engine.review(allowed, live());
    const body = request(review);
    await f.engine.start(body, allowed, live());
    await f.engine.settled();
    expect(f.helperCalls.filter((call) => call.verb === 'stop')).toHaveLength(1);
    expect(reads).toBe(1);
    expect(f.engine.progress(body.attempt_id)).toMatchObject({
      phase: supervisor === 'finished' ? 'stopped' : 'incomplete',
      stopped: expect.arrayContaining([{ what: 'daemon' }]),
      not_stopped: [],
    });
    expect(f.daemon.sent('abandon')).toEqual([]);
  },
);

it('reports stopped when the stop reply is lost and observation proves the supervisor gone', async () => {
  const f = await windowsFixture();
  f.helper.stop = () => 'lost';
  const inspect = f.helper.inspect;
  let reads = 0;
  f.helper.inspect = (attempt) => {
    if (f.helperCalls.every((call) => call.verb !== 'stop')) return inspect(attempt);
    reads++;
    // First read: the helper still holds its exclusion, so nothing is proven yet. Then the
    // daemon reports the supervisor's proven exit for a stop its journal records as started.
    return servicesResult(attempt, {
      supervisor: 'windows_task',
      refusal: 'attempt_exists',
      actions: [
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: reads === 1 ? 'started' : 'finished' },
      ],
      connector: 'absent',
      daemon: reads === 1 ? 'unconfirmed' : 'stopped',
    });
  };
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toHaveLength(1);
  expect(reads).toBe(2);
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
});

/** The frontend's own authority, ready, with nothing behind it: daemonStop reads only. */
function readyAuthority() {
  return {
    state: 'ready' as const,
    generation: 'generation-1',
    version: versionFixture({ version: '0.4.37' }),
    peer: versionFixture({ version: '0.4.37' }).protocol,
    onChange: () => () => {},
    establish: async () => {},
    pause: () => {},
    resume: () => {},
  };
}

function sshTransport() {
  const exec = vi.fn(async () => ({ code: 1, stdout: '', stderr: '' }));
  const readFile = vi.fn(async (path: string) =>
    path.endsWith('/supervisor') ? 'systemd\n' : null,
  );
  const transport = {
    kind: 'ssh',
    label: 'fixture-host',
    exec,
    readFile,
    copyTo: async () => {},
    dispose() {},
  } as unknown as Transport;
  return { transport, exec, readFile };
}

it('refuses a Windows host over SSH by the platform its daemon reports', async () => {
  const windows = sshTransport();
  const daemonPlatform = vi.fn(async () => 'win32');
  const engine = new FrontendShutdown(windows.transport, readyAuthority() as never, {
    daemonPlatform,
  });
  expect((await engine.status(false)).daemon_stop).toBe('unsupported');
  expect((await engine.status(false)).daemon_stop).toBe('unsupported');
  // Read once for the connection, and nothing POSIX reached that host.
  expect(daemonPlatform).toHaveBeenCalledOnce();
  expect(windows.readFile).not.toHaveBeenCalled();
  expect(windows.exec).not.toHaveBeenCalled();

  // A POSIX host over SSH keeps its marker read.
  const linux = sshTransport();
  const posix = new FrontendShutdown(linux.transport, readyAuthority() as never, {
    daemonPlatform: async () => 'linux',
  });
  expect((await posix.status(false)).daemon_stop).toBe('service');

  // An unanswered platform read offers nothing and reads no marker: the host may be Windows.
  // It is asked again at the next read, so a POSIX host recovers once /api/host answers.
  const unknown = sshTransport();
  const failing = vi.fn(async (): Promise<string | undefined> => {
    throw new Error('not reachable yet');
  });
  const pending = new FrontendShutdown(unknown.transport, readyAuthority() as never, {
    daemonPlatform: failing,
  });
  expect((await pending.status(false)).daemon_stop).toBe('unsupported');
  expect(unknown.readFile).not.toHaveBeenCalled();
  expect(unknown.exec).not.toHaveBeenCalled();
  const asked = failing.mock.calls.length;
  failing.mockResolvedValue('linux');
  expect((await pending.status(false)).daemon_stop).toBe('service');
  expect(failing).toHaveBeenCalledTimes(asked + 1);
  expect(unknown.readFile).toHaveBeenCalledOnce();
  // Kept once answered.
  expect((await pending.status(false)).daemon_stop).toBe('service');
  expect(failing).toHaveBeenCalledTimes(asked + 1);
});

it('reads no marker over SSH when the platform read fails, then asks again', async () => {
  const windowsHost = sshTransport();
  const failing = vi.fn(async (): Promise<string | undefined> => {
    throw new Error('the tunnel is down');
  });
  const engine = new FrontendShutdown(windowsHost.transport, readyAuthority() as never, {
    daemonPlatform: failing,
  });
  expect((await engine.status(false)).daemon_stop).toBe('unsupported');
  failing.mockResolvedValue('win32');
  expect((await engine.status(false)).daemon_stop).toBe('unsupported');
  expect(windowsHost.readFile).not.toHaveBeenCalled();
  expect(windowsHost.exec).not.toHaveBeenCalled();
});

it('never offers a stop to a transport that reports Windows but is not local', async () => {
  const f = sshTransport();
  const host = {
    supervisorMarker: vi.fn(async () => 'task' as const),
    readSelectedFile: vi.fn(async () => null),
    runSelectedHelper: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
  };
  const transport = { ...f.transport, hostPlatform: 'win32' } as Transport;
  const engine = new FrontendShutdown(transport, readyAuthority() as never, { windows: host });
  expect((await engine.status(false)).daemon_stop).toBe('unsupported');
  expect(host.supervisorMarker).not.toHaveBeenCalled();
  expect(host.readSelectedFile).not.toHaveBeenCalled();
  expect(host.runSelectedHelper).not.toHaveBeenCalled();
  expect(f.readFile).not.toHaveBeenCalled();
  expect(f.exec).not.toHaveBeenCalled();
});
