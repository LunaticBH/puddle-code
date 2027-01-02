import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  controlRequestSchema,
  controlResponseSchema,
  frontendShutdownPostSchema,
  frontendShutdownProgressSchema,
  frontendShutdownRequestSchema,
  frontendShutdownReviewSchema,
  frontendStatusSchema,
  HOST_SHUTDOWN_FEATURE,
  hostMaintenanceCommandSchema,
  hostShutdownCommandSchema,
  hostShutdownReplySchema,
  hostShutdownRestoreResultSchema,
  hostShutdownReviewSchema,
  hostShutdownServicesResultSchema,
  onlineHostUpdateRequestSchema,
  WINDOWS_SHUTDOWN_FEATURE,
  wsServerMessageSchema,
  type HostShutdownReview,
  supportsForkFeature,
  SELF_PROTOCOL,
} from '../src/index.js';
import { HostControlClient } from '../src/node/host-control.js';

import { forkPeer, versionFixture } from './helpers/version.js';
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});

const review = (): HostShutdownReview => ({
  availability: 'ready',
  refusal: null,
  pending_attempt_id: null,
  review_id: randomUUID(),
  fingerprint: 'a'.repeat(64),
  owners: [
    {
      session_id: randomUUID(),
      profile_id: '0123456789',
      project_id: 'abcdef0123',
      kind: 'agent',
      title: 'Fix the tests',
      status: 'running',
      working: true,
      agent_hint: null,
      huddle_lifecycle: null,
      blocker: null,
    },
  ],
  daemon_work: { kernels: 1, programmes: 0, compilations: 2, terminals: 0 },
  supervisor: 'systemd',
  connector: 'running',
});

describe('host shut down wire shapes (fork 67)', () => {
  it('carries each command over private host control', () => {
    const attempt_id = randomUUID();
    for (const command of [
      { action: 'review' },
      {
        action: 'stop-sessions',
        review_id: randomUUID(),
        fingerprint: 'f'.repeat(64),
        attempt_id,
        consented: [randomUUID()],
      },
      { action: 'status', attempt_id },
      { action: 'services-stopping', attempt_id },
      { action: 'abandon', attempt_id },
    ]) {
      const request = { t: 'host-shutdown', request_id: randomUUID(), command };
      expect(controlRequestSchema.parse(request)).toEqual(request);
    }
    const result = { kind: 'review', review: review() };
    const response = { t: 'host-shutdown-result', request_id: randomUUID(), result };
    expect(controlResponseSchema.parse(response)).toEqual(response);
  });

  it('rejects unknown fields and unbounded inputs', () => {
    expect(() =>
      hostShutdownCommandSchema.parse({ action: 'review', stop_working: true }),
    ).toThrow();
    expect(() =>
      hostShutdownCommandSchema.parse({
        action: 'stop-sessions',
        review_id: randomUUID(),
        fingerprint: 'f'.repeat(129),
        attempt_id: randomUUID(),
        consented: [],
      }),
    ).toThrow();
    expect(() =>
      hostShutdownCommandSchema.parse({
        action: 'stop-sessions',
        review_id: randomUUID(),
        fingerprint: 'f',
        attempt_id: randomUUID(),
        consented: Array.from({ length: 1025 }, () => randomUUID()),
      }),
    ).toThrow();
    const long = review();
    long.owners[0]!.title = 'x'.repeat(257);
    expect(() => hostShutdownReviewSchema.parse(long)).toThrow();
    const extra = { ...review(), path: '/home/someone/.puddle' };
    expect(() => hostShutdownReviewSchema.parse(extra)).toThrow();
  });

  it('answers attempts and bounded errors', () => {
    const attempt = {
      kind: 'attempt',
      attempt: {
        attempt_id: randomUUID(),
        phase: 'incomplete',
        owners: [{ session_id: randomUUID(), outcome: 'not_stopped', reason: 'unconsented_work' }],
      },
    };
    expect(hostShutdownReplySchema.parse(attempt)).toEqual(attempt);
    expect(hostShutdownReplySchema.parse({ kind: 'error', code: 'changed' })).toEqual({
      kind: 'error',
      code: 'changed',
    });
    expect(() => hostShutdownReplySchema.parse({ kind: 'error', code: 'nope' })).toThrow();
  });

  it('keeps every shut down action out of the remote maintenance bridge', () => {
    const attempt_id = randomUUID();
    for (const command of [
      {
        action: 'stop-sessions',
        review_id: randomUUID(),
        fingerprint: 'f',
        attempt_id,
        consented: [],
      },
      { action: 'status', attempt_id },
      { action: 'services-stopping', attempt_id },
      { action: 'abandon', attempt_id },
    ]) {
      expect(hostShutdownCommandSchema.safeParse(command).success).toBe(true);
      expect(hostMaintenanceCommandSchema.safeParse(command).success).toBe(false);
      expect(onlineHostUpdateRequestSchema.safeParse(command).success).toBe(false);
    }
  });

  it('adds optional fields to the frontend status, readable by older clients', () => {
    const old = { instance: randomUUID(), refreshId: null, upstream: 'ready' };
    expect(frontendStatusSchema.parse(old)).toEqual(old);
    const current = { ...old, stopped_on_request: true, daemon_stop: 'attached' };
    expect(frontendStatusSchema.parse(current)).toEqual(current);
    expect(() => frontendStatusSchema.parse({ ...old, daemon_stop: 'nohup' })).toThrow();
  });

  it('names a detached daemon and its exit command (P4)', () => {
    const old = { instance: randomUUID(), refreshId: null, upstream: 'ready' };
    const status = { ...old, daemon_stop: 'detached' };
    expect(frontendStatusSchema.parse(status)).toEqual(status);
    const attempt_id = randomUUID();
    const request = {
      t: 'host-shutdown',
      request_id: randomUUID(),
      command: { action: 'exit-daemon', attempt_id },
    };
    expect(controlRequestSchema.parse(request)).toEqual(request);
    expect(() =>
      hostShutdownCommandSchema.parse({ action: 'exit-daemon', attempt_id, pid: 1 }),
    ).toThrow();
    expect(hostMaintenanceCommandSchema.safeParse(request.command).success).toBe(false);
    expect(onlineHostUpdateRequestSchema.safeParse(request.command).success).toBe(false);
  });

  it('names a connector restore that is pending, or that the launching start attempted', () => {
    const old = { instance: randomUUID(), refreshId: null, upstream: 'ready' };
    for (const connector_restore of ['restored', 'failed']) {
      const status = { ...old, connector_restore };
      expect(frontendStatusSchema.parse(status)).toEqual(status);
    }
    for (const connector_restore of ['none', 'not_needed', 'pending'])
      expect(() => frontendStatusSchema.parse({ ...old, connector_restore })).toThrow();
    const progress = {
      attempt_id: randomUUID(),
      phase: 'incomplete',
      stopped: [{ what: 'connector' }],
      not_stopped: [{ what: 'daemon', reason: 'service_unconfirmed' }],
      connector_restore: 'pending',
    };
    expect(frontendShutdownProgressSchema.parse(progress)).toEqual(progress);
    expect(() =>
      frontendShutdownProgressSchema.parse({ ...progress, connector_restore: 'restored' }),
    ).toThrow();
  });

  it('defines the frontend route shapes', () => {
    expect(
      frontendShutdownReviewSchema.parse({ ...review(), daemon_stop: 'service' }),
    ).toBeTruthy();
    expect(() => frontendShutdownReviewSchema.parse(review())).toThrow();
    expect(() =>
      frontendShutdownRequestSchema.parse({
        review_id: randomUUID(),
        fingerprint: 'f',
        attempt_id: randomUUID(),
        consented: [],
        keep_working: true,
      }),
    ).toThrow();
    const progress = {
      attempt_id: randomUUID(),
      phase: 'incomplete',
      stopped: [{ what: 'session', session_id: randomUUID() }],
      not_stopped: [{ what: 'connector', reason: 'service_reply_lost' }],
    };
    expect(frontendShutdownProgressSchema.parse(progress)).toEqual(progress);
  });

  it('defines the two host-wide WS notices', () => {
    const attempt_id = randomUUID();
    for (const t of ['host-stopping', 'host-stopping-cancelled'])
      expect(wsServerMessageSchema.parse({ t, attempt_id })).toEqual({ t, attempt_id });
    expect(() => wsServerMessageSchema.parse({ t: 'host-stopping' })).toThrow();
  });
});

describe('HostControlClient.hostShutdown', () => {
  it('refuses older hosts, profile channels and update-only channels before sending', async () => {
    const open = vi.fn(async () => new PassThrough());
    const host = new HostControlClient(open, false);
    cleanups.push(() => host.close());
    host.version = versionFixture({ fork: 66, version: '0.4.0' });
    await expect(host.hostShutdown({ action: 'review' })).rejects.toThrow('unavailable');
    const profile = new HostControlClient(open, false, undefined, '0123456789');
    cleanups.push(() => profile.close());
    profile.version = versionFixture({ fork: 67, version: '0.4.0' });
    await expect(profile.hostShutdown({ action: 'review' })).rejects.toThrow('unavailable');
    expect(open).not.toHaveBeenCalled();
  });
});

describe('HostControlClient.peer', () => {
  it('normalises the version it holds and keeps the version raw', () => {
    const host = new HostControlClient(
      vi.fn(async () => new PassThrough()),
      false,
    );
    cleanups.push(() => host.close());
    expect(host.peer).toBeNull();
    host.version = { version: '0.5.29', protocol: { major: 28, minor: 109 } };
    expect(host.version.protocol).toEqual({ major: 28, minor: 109 });
    expect(host.peer).toEqual({ major: 28, minor: 36, fork: 109 });
    host.version = { version: '0.6.4', protocol: { major: 28, minor: 120 } };
    expect(host.peer).toEqual({ major: 28, minor: 46, fork: 0 });
    host.version = versionFixture({ version: '0.6.1000' });
    expect(host.peer).toEqual(SELF_PROTOCOL);
  });
});

describe('HostControlClient.pause', () => {
  afterEach(() => vi.useRealTimers());

  it('opens no channel while paused until an explicit establishment or resume', async () => {
    vi.useFakeTimers();
    const open = vi.fn(async (): Promise<PassThrough> => {
      throw new Error('daemon stopped');
    });
    const client = new HostControlClient(open, true);
    cleanups.push(() => client.close());
    client.pause();
    await vi.advanceTimersByTimeAsync(30_000);
    client.setTransportAvailable(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(open).not.toHaveBeenCalled();
    // The explicit probe makes exactly one attempt and leaves the client paused.
    await expect(client.establish()).rejects.toThrow('daemon stopped');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(open).toHaveBeenCalledOnce();
    client.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(open).toHaveBeenCalledTimes(3);
  });
});

describe('frontend abandon body', () => {
  it('names only the earlier attempt', () => {
    const abandon = { abandon: randomUUID() };
    expect(frontendShutdownPostSchema.parse(abandon)).toEqual(abandon);
    const request = {
      review_id: randomUUID(),
      fingerprint: 'f',
      attempt_id: randomUUID(),
      consented: [],
    };
    expect(frontendShutdownPostSchema.parse(request)).toEqual(request);
    expect(() => frontendShutdownPostSchema.parse({ ...abandon, consented: [] })).toThrow();
    expect(() => frontendShutdownPostSchema.parse({ abandon: 'not-a-uuid' })).toThrow();
  });
});

describe('host helper output', () => {
  it('is strict, bounded and carries no service evidence', () => {
    const result = {
      attempt_id: randomUUID(),
      refusal: null,
      supervisor: 'systemd',
      journal: 'present',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'started' },
        { name: 'restore-connector', state: 'skipped' },
      ],
      connector: 'stopped',
      daemon: 'unconfirmed',
    };
    expect(hostShutdownServicesResultSchema.parse(result)).toEqual(result);
    for (const refusal of ['service_unknown', 'attempt_exists', 'busy'])
      expect(hostShutdownServicesResultSchema.parse({ ...result, refusal }).refusal).toBe(refusal);
    expect(() => hostShutdownServicesResultSchema.parse({ ...result, pid: 1 })).toThrow();
    // fork 74 raised the bound to four actions for Windows' stop-supervisor: a fifth is refused.
    expect(() =>
      hostShutdownServicesResultSchema.parse({
        ...result,
        actions: [...result.actions, result.actions[0], result.actions[1]],
      }),
    ).toThrow();
    expect(() =>
      hostShutdownServicesResultSchema.parse({
        ...result,
        actions: [{ name: 'disable-daemon', state: 'planned' }],
      }),
    ).toThrow();
    for (const connector_restore of ['none', 'restored', 'not_needed', 'failed'])
      expect(hostShutdownRestoreResultSchema.parse({ connector_restore })).toEqual({
        connector_restore,
      });
    expect(() =>
      hostShutdownRestoreResultSchema.parse({
        connector_restore: 'none',
        attempt_id: randomUUID(),
      }),
    ).toThrow();
  });
});

describe('Shut down on a native Windows host (fork 74)', () => {
  it('is a feature of fork 74, after the reviewed Shut down itself', () => {
    expect(WINDOWS_SHUTDOWN_FEATURE).toEqual({ fork: 74 });
    expect(supportsForkFeature(SELF_PROTOCOL, WINDOWS_SHUTDOWN_FEATURE)).toBe(true);
    expect(
      supportsForkFeature(forkPeer(HOST_SHUTDOWN_FEATURE.fork), WINDOWS_SHUTDOWN_FEATURE),
    ).toBe(false);
  });

  it('names a Windows daemon stop and how Puddle starts again, on the frontend only', () => {
    const old = { instance: randomUUID(), refreshId: null, upstream: 'ready' };
    const status = { ...old, daemon_stop: 'windows' };
    expect(frontendStatusSchema.parse(status)).toEqual(status);
    for (const windows_start of ['sign_in', 'launch'] as const) {
      const reviewed = { ...review(), daemon_stop: 'windows', windows_start };
      expect(frontendShutdownReviewSchema.parse(reviewed)).toEqual(reviewed);
    }
    // Optional, so a review without it still parses.
    expect(
      frontendShutdownReviewSchema.parse({ ...review(), daemon_stop: 'service' }),
    ).toBeTruthy();
    expect(() =>
      frontendShutdownReviewSchema.parse({
        ...review(),
        daemon_stop: 'windows',
        windows_start: 'boot',
      }),
    ).toThrow();
  });

  it('says a supervisor was left after the stop, in a field older pages strip (fork 75)', () => {
    const old = { instance: randomUUID(), refreshId: null, upstream: 'ready' };
    const status = {
      ...old,
      stopped_on_request: true,
      daemon_stop: 'windows',
      supervisor_left: true,
    };
    expect(frontendStatusSchema.parse(status)).toEqual(status);
    expect(frontendStatusSchema.parse({ ...old, supervisor_left: false })).toEqual({
      ...old,
      supervisor_left: false,
    });
    expect(() => frontendStatusSchema.parse({ ...old, supervisor_left: 'yes' })).toThrow();
    // The status object is not strict: a fork 74 page's schema drops the field it does not know.
    const older = frontendStatusSchema.omit({ supervisor_left: true });
    expect(older.parse(status)).toEqual({
      ...old,
      stopped_on_request: true,
      daemon_stop: 'windows',
    });
  });

  it('marks a Windows connector Shut down leaves running in the frontend review (fork 75)', () => {
    const kept = {
      ...review(),
      connector: 'running',
      daemon_stop: 'windows',
      connector_kept: true,
    };
    expect(frontendShutdownReviewSchema.parse(kept)).toEqual(kept);
    expect(() => frontendShutdownReviewSchema.parse({ ...kept, connector_kept: false })).toThrow();
    // The daemon's own review never carries it.
    expect(() => hostShutdownReviewSchema.parse({ ...review(), connector_kept: true })).toThrow();
  });

  it("leaves the daemon's own review unchanged, which older CLIs parse strictly", () => {
    // A CLI from fork 67 parses the daemon's review with this schema: no new supervisor value.
    for (const supervisor of ['windows', 'windows_task', 'windows_detached', 'task'])
      expect(() => hostShutdownReviewSchema.parse({ ...review(), supervisor })).toThrow();
    expect(() =>
      hostShutdownReviewSchema.parse({ ...review(), windows_start: 'sign_in' }),
    ).toThrow();
  });

  it('carries the Windows supervisor and its own stop in the helper output, at most four actions', () => {
    const result = {
      attempt_id: randomUUID(),
      refusal: null,
      supervisor: 'windows_task',
      journal: 'present',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'started' },
      ],
      connector: 'stopped',
      daemon: 'stopped',
    };
    expect(hostShutdownServicesResultSchema.parse(result)).toEqual(result);
    const detached = { ...result, supervisor: 'windows_detached' };
    expect(hostShutdownServicesResultSchema.parse(detached)).toEqual(detached);
    const four = {
      ...result,
      actions: [...result.actions, { name: 'restore-connector', state: 'planned' }],
    };
    expect(hostShutdownServicesResultSchema.parse(four).actions).toHaveLength(4);
    expect(() =>
      hostShutdownServicesResultSchema.parse({
        ...four,
        actions: [...four.actions, { name: 'stop-daemon', state: 'planned' }],
      }),
    ).toThrow();
    for (const supervisor of ['windows', 'task', 'detached'])
      expect(() => hostShutdownServicesResultSchema.parse({ ...result, supervisor })).toThrow();
  });
});
