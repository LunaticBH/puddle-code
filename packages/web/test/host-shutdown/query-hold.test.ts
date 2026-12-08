import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, onlineManager } from '@tanstack/react-query';
import { createQueryHold } from '../../src/features/host-shutdown/query-hold';

type SetOnline = (online: boolean) => void;

function harness() {
  const client = new QueryClient();
  client.mount();
  const browser: { setOnline: SetOnline | null; cleanups: number; installs: number } = {
    setOnline: null,
    cleanups: 0,
    installs: 0,
  };
  const listen = (setOnline: SetOnline) => {
    browser.installs += 1;
    browser.setOnline = setOnline;
    return () => {
      browser.cleanups += 1;
      browser.setOnline = null;
    };
  };
  onlineManager.setEventListener(listen);
  const hold = createQueryHold({ client, online: onlineManager, listen });
  return { client, hold, browser };
}

/** A mutation as a mounted useMutation builds it: options taken when it last rendered. */
function mutation(client: QueryClient, options: ReturnType<QueryClient['defaultMutationOptions']>) {
  return client.getMutationCache().build(client, options);
}

afterEach(() => {
  onlineManager.setEventListener(() => undefined);
  onlineManager.setOnline(true);
});

describe('the stopped window query hold', () => {
  it('fails a write started while held at once instead of pausing it', async () => {
    const { client, hold } = harness();
    hold.hold();
    const send = vi.fn(async () => {
      throw new Error('upstream unavailable');
    });
    const write = mutation(client, client.defaultMutationOptions({ mutationFn: send }));
    await expect(write.execute(undefined)).rejects.toThrow('upstream unavailable');
    expect(send).toHaveBeenCalledTimes(1);
    expect(write.state.isPaused).toBe(false);
    hold.release();
  });

  it('never sends a write that paused while held when Puddle starts again', async () => {
    const { client, hold } = harness();
    // Options read before the hold, as a component that has not rendered since.
    const stale = client.defaultMutationOptions({ mutationFn: vi.fn(async () => 'sent') });
    hold.hold();
    const write = mutation(client, stale);
    void write.execute(undefined).catch(() => undefined);
    await Promise.resolve();
    expect(write.state.isPaused).toBe(true);

    expect(hold.release()).toBe(1);
    await client.resumePausedMutations();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stale.mutationFn).not.toHaveBeenCalled();
    expect(client.getMutationCache().getAll()).not.toContain(write);
    expect(onlineManager.isOnline()).toBe(true);
  });

  it('keeps writes and reads as they were once released', () => {
    const { client, hold } = harness();
    const before = client.getDefaultOptions();
    hold.hold();
    expect(client.defaultMutationOptions({}).networkMode).toBe('always');
    expect(hold.release()).toBe(0);
    expect(client.getDefaultOptions()).toEqual(before);
    expect(client.defaultMutationOptions({}).networkMode).toBeUndefined();
  });

  it('does not let a browser online event lift the hold', () => {
    const { hold, browser } = harness();
    const before = browser.setOnline;
    hold.hold();
    expect(browser.cleanups).toBe(1);
    expect(browser.setOnline).toBeNull();
    expect(onlineManager.isOnline()).toBe(false);
    // The old browser callback is gone: only the release brings the network back.
    expect(before).not.toBeNull();
    hold.release();
    expect(browser.installs).toBe(2);
    expect(onlineManager.isOnline()).toBe(true);
  });

  it('holds once and releases once', () => {
    const { client, hold, browser } = harness();
    hold.hold();
    hold.hold();
    expect(browser.cleanups).toBe(1);
    hold.release();
    hold.release();
    expect(browser.installs).toBe(2);
    expect(client.defaultMutationOptions({}).networkMode).toBeUndefined();
  });
});
