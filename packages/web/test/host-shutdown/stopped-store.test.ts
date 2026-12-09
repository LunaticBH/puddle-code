import { describe, expect, it, vi } from 'vitest';
import type { FrontendStatus } from '@puddle/shared';
import {
  HostStoppedStore,
  VISIBLE_PROBE_MS,
  droppedHostStopped,
} from '../../src/features/host-shutdown/stopped-store';

const ATTEMPT = '00000000-0000-4000-8000-000000000050';
const status = (fields: Partial<FrontendStatus>): FrontendStatus => ({
  instance: '00000000-0000-4000-8000-000000000001',
  refreshId: null,
  upstream: 'upstream_unavailable',
  ...fields,
});

function harness(reads: Array<FrontendStatus | null> = []) {
  let now = 1_000_000;
  const deps = {
    readStatus: vi.fn(async (_probe: boolean) => (reads.length ? reads.shift()! : null)),
    connected: vi.fn(() => false),
    hold: vi.fn(),
    release: vi.fn(),
    refresh: vi.fn(async () => true),
    now: () => now,
  };
  const store = new HostStoppedStore(deps);
  return {
    store,
    deps,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('a dropped socket is confirmed once', () => {
  it('decides from the notice and the single status read', () => {
    expect(droppedHostStopped(false, status({ stopped_on_request: true }))).toBe(true);
    expect(droppedHostStopped(true, status({}))).toBe(true);
    expect(droppedHostStopped(true, null)).toBe(true);
    expect(droppedHostStopped(true, status({ upstream: 'ready' }))).toBe(false);
    expect(droppedHostStopped(false, status({}))).toBe(false);
    expect(droppedHostStopped(false, null)).toBe(false);
  });

  it('shows the stopped state after host-stopping and holds reconnection', async () => {
    const { store, deps } = harness([status({})]);
    store.notice({ stopping: true, attempt_id: ATTEMPT });
    expect(store.snapshot().phase).toBe('stopping');
    expect(await store.confirmDrop()).toBe(true);
    expect(store.snapshot().phase).toBe('stopped');
    expect(deps.readStatus).toHaveBeenCalledExactlyOnceWith(false);
    expect(deps.hold).toHaveBeenCalledOnce();
    // Already stopped: nothing more is read.
    expect(await store.confirmDrop()).toBe(true);
    expect(deps.readStatus).toHaveBeenCalledOnce();
  });

  it('forgets the notice when its own frontend still reaches the daemon', async () => {
    const { store, deps } = harness([status({ upstream: 'ready' })]);
    store.notice({ stopping: true, attempt_id: ATTEMPT });
    expect(await store.confirmDrop()).toBe(false);
    expect(store.snapshot().phase).toBe('running');
    expect(deps.hold).not.toHaveBeenCalled();
  });

  it('reads stopped_on_request when the window missed the notice', async () => {
    const { store } = harness([status({ stopped_on_request: true })]);
    expect(await store.confirmDrop()).toBe(true);
    expect(store.snapshot().phase).toBe('stopped');
  });

  it('is an ordinary lost connection otherwise, or when the socket came back meanwhile', async () => {
    const lost = harness([status({})]);
    expect(await lost.store.confirmDrop()).toBe(false);
    expect(lost.store.snapshot().phase).toBe('running');
    const back = harness([status({ stopped_on_request: true })]);
    back.deps.connected.mockReturnValue(true);
    expect(await back.store.confirmDrop()).toBe(false);
    expect(back.store.snapshot().phase).toBe('running');
  });

  it('shares one read between overlapping confirmations', async () => {
    const { store, deps } = harness([status({ stopped_on_request: true })]);
    const [first, second] = await Promise.all([store.confirmDrop(), store.confirmDrop()]);
    expect([first, second]).toEqual([true, true]);
    expect(deps.readStatus).toHaveBeenCalledOnce();
  });
});

describe('the notices', () => {
  it('treats a cancellation as idempotent, alone or repeated, and only for its attempt', () => {
    const { store } = harness();
    store.notice({ stopping: false, attempt_id: ATTEMPT });
    expect(store.snapshot().phase).toBe('running');
    store.notice({ stopping: true, attempt_id: ATTEMPT });
    store.notice({ stopping: false, attempt_id: '00000000-0000-4000-8000-000000000051' });
    expect(store.snapshot().phase).toBe('stopping');
    store.notice({ stopping: false, attempt_id: ATTEMPT });
    store.notice({ stopping: false, attempt_id: ATTEMPT });
    expect(store.snapshot().phase).toBe('running');
  });

  it('notifies subscribers of each change and nothing else', () => {
    const { store } = harness();
    const listener = vi.fn();
    const dispose = store.subscribe(listener);
    store.notice({ stopping: true, attempt_id: ATTEMPT });
    store.notice({ stopping: true, attempt_id: ATTEMPT });
    expect(listener).toHaveBeenCalledOnce();
    dispose();
    store.stopped();
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe('Start Puddle', () => {
  it('resumes without a refresh when the probe finds the daemon answering', async () => {
    const { store, deps } = harness([status({ upstream: 'ready', stopped_on_request: true })]);
    store.stopped();
    expect(await store.start()).toBe('resumed');
    expect(deps.readStatus).toHaveBeenCalledExactlyOnceWith(true);
    expect(deps.release).toHaveBeenCalledOnce();
    expect(deps.refresh).not.toHaveBeenCalled();
    expect(store.snapshot()).toEqual({
      phase: 'running',
      startFailed: false,
      starting: false,
      supervisorLeft: false,
    });
  });

  it('runs the existing refresh only when the daemon is really down', async () => {
    const { store, deps } = harness([status({ stopped_on_request: true })]);
    store.stopped();
    expect(await store.start()).toBe('refreshing');
    expect(deps.refresh).toHaveBeenCalledOnce();
    expect(deps.release).not.toHaveBeenCalled();
  });

  it('stays stopped and says so when the refresh fails, and shares one Start', async () => {
    const { store, deps } = harness([status({}), status({})]);
    deps.refresh.mockResolvedValue(false);
    store.stopped();
    const [first, second] = await Promise.all([store.start(), store.start()]);
    expect([first, second]).toEqual(['failed', 'failed']);
    expect(deps.readStatus).toHaveBeenCalledOnce();
    expect(store.snapshot()).toEqual({
      phase: 'stopped',
      startFailed: true,
      starting: false,
      supervisorLeft: false,
    });
  });

  it('remembers a Windows supervisor that did not exit, whichever stop came first', async () => {
    // The socket's drop can confirm the stop before the attempt reports its supervisor.
    const { store, deps } = harness([status({}), status({ upstream: 'ready' })]);
    store.stopped();
    store.stopped({ supervisorLeft: true });
    expect(store.snapshot().supervisorLeft).toBe(true);
    // A later plain stop does not forget it, and hold runs once.
    store.stopped();
    expect(store.snapshot().supervisorLeft).toBe(true);
    expect(deps.hold).toHaveBeenCalledOnce();
    deps.refresh.mockResolvedValue(false);
    expect(await store.start()).toBe('failed');
    expect(store.snapshot()).toMatchObject({ startFailed: true, supervisorLeft: true });
    // Puddle running again clears it.
    expect(await store.start()).toBe('resumed');
    expect(store.snapshot().supervisorLeft).toBe(false);
  });

  it.each([
    ['a window whose dialog was closed, or a reload', false],
    ['another window told the host was stopping', true],
  ])(
    'learns a supervisor left behind from the one status read of a drop: %s',
    async (_name, noticed) => {
      const { store, deps } = harness([
        status({ stopped_on_request: true, daemon_stop: 'windows', supervisor_left: true }),
      ]);
      if (noticed) store.notice({ stopping: true, attempt_id: ATTEMPT });
      expect(await store.confirmDrop()).toBe(true);
      expect(store.snapshot()).toEqual({
        phase: 'stopped',
        startFailed: false,
        starting: false,
        supervisorLeft: true,
      });
      // The read a drop already makes: nothing more is read for it.
      expect(deps.readStatus).toHaveBeenCalledExactlyOnceWith(false);
    },
  );

  it('reads no supervisor left from a status without the field', async () => {
    const { store } = harness([status({ stopped_on_request: true })]);
    expect(await store.confirmDrop()).toBe(true);
    expect(store.snapshot().supervisorLeft).toBe(false);
  });
});

describe('a stopped window that becomes visible', () => {
  it('probes at most once in 30 s and resumes when the daemon answers', async () => {
    const { store, deps, advance } = harness([status({}), status({ upstream: 'ready' })]);
    await store.visible();
    expect(deps.readStatus).not.toHaveBeenCalled();
    store.stopped();
    await store.visible();
    await store.visible();
    expect(deps.readStatus).toHaveBeenCalledOnce();
    advance(VISIBLE_PROBE_MS - 1);
    await store.visible();
    expect(deps.readStatus).toHaveBeenCalledOnce();
    advance(1);
    await store.visible();
    expect(deps.readStatus).toHaveBeenCalledTimes(2);
    expect(store.snapshot().phase).toBe('running');
    expect(deps.release).toHaveBeenCalledOnce();
    expect(deps.refresh).not.toHaveBeenCalled();
  });
});
