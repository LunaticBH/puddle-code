import { expect, it, vi } from 'vitest';
import {
  SWITCH_SETTLE_WAIT_MS,
  runtimeSwitchSettled,
} from '../../../src/runtime/controller/switch-settled.js';

/**
 * A runtime moved by a native switch: its first refresh can leave it pending
 * (a storage or adoption retry), as the reconciler does before its own
 * scheduled retry settles it. The injected wait is the only lateness, and it
 * stands for that retry.
 */
function fixture() {
  let pending = true;
  let connected = true;
  let clock = 0;
  const refresh = vi.fn(async () => {});
  const request = vi.fn(async () => ({
    t: 'state' as const,
    id: 1,
    state: { binding: { session_id: 'target', segment_id: 'segment-2' } },
  }));
  const deps = {
    reconciler: { refresh, pendingIds: () => (pending ? ['owner'] : []) },
    connections: { get: () => (connected ? { request } : null) },
    runtimes: {
      get: () => ({ active_session_id: 'target', active_segment_id: 'segment-2' }),
    },
  } as never;
  return {
    deps,
    refresh,
    request,
    settle: () => (pending = false),
    disconnect: () => (connected = false),
    reconnect: () => (connected = true),
    now: () => clock,
    advance: (ms: number) => (clock += ms),
  };
}

it('waits for a runtime its first refresh left pending, then reads its binding', async () => {
  const f = fixture();
  const wait = vi.fn(async (ms: number) => {
    f.advance(ms);
    if (wait.mock.calls.length === 2) f.settle();
  });
  await expect(
    runtimeSwitchSettled(f.deps, 'owner', () => true, { wait, now: f.now }),
  ).resolves.toBe(true);
  // One refresh only: the reconciler's own retries settle it, never ours.
  expect(f.refresh).toHaveBeenCalledOnce();
  expect(wait).toHaveBeenCalledTimes(2);
  expect(f.request).toHaveBeenCalledOnce();
});

it('waits for a connection that is momentarily absent', async () => {
  const f = fixture();
  f.settle();
  f.disconnect();
  const wait = vi.fn(async (ms: number) => {
    f.advance(ms);
    f.reconnect();
  });
  await expect(
    runtimeSwitchSettled(f.deps, 'owner', () => true, { wait, now: f.now }),
  ).resolves.toBe(true);
  expect(wait).toHaveBeenCalledOnce();
});

it('answers no once its bound ends while the runtime stays pending, without inspecting it', async () => {
  const f = fixture();
  const wait = vi.fn(async (ms: number) => {
    f.advance(ms);
  });
  await expect(
    runtimeSwitchSettled(f.deps, 'owner', () => true, { wait, now: f.now }),
  ).resolves.toBe(false);
  expect(f.now()).toBeGreaterThanOrEqual(SWITCH_SETTLE_WAIT_MS);
  expect(f.refresh).toHaveBeenCalledOnce();
  expect(f.request).not.toHaveBeenCalled();
});

it('stops waiting at once when the service closes', async () => {
  const f = fixture();
  let open = true;
  const wait = vi.fn(async () => {
    open = false;
  });
  await expect(
    runtimeSwitchSettled(f.deps, 'owner', () => open, { wait, now: f.now }),
  ).resolves.toBe(false);
  expect(wait).toHaveBeenCalledOnce();
  expect(f.request).not.toHaveBeenCalled();
});

it('reads a settled runtime at once, without waiting', async () => {
  const f = fixture();
  f.settle();
  const wait = vi.fn(async () => {});
  await expect(
    runtimeSwitchSettled(f.deps, 'owner', () => true, { wait, now: f.now }),
  ).resolves.toBe(true);
  expect(wait).not.toHaveBeenCalled();
});
