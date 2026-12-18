import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PANE_CLOSE_RETURN_LIMIT_MS,
  cancelPaneClose,
  registerPaneClose,
  registerPaneCloseAway,
  requestPaneClose,
} from '../../../src/features/windows/lifecycle/pane-close';

// A pane window showing a renderer-only route (memory and history M10b) has no Workspace, so no
// pane-close handler. Closing it must still work (M10b review).

const cleanups: (() => void)[] = [];
afterEach(() => {
  cancelPaneClose();
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

function away(clean: boolean, route: string | null = '/project/0000000002') {
  const value = {
    route: vi.fn(() => route),
    closeClean: vi.fn(async () => clean),
    navigate: vi.fn(async () => undefined),
  };
  cleanups.push(registerPaneCloseAway(value));
  return value;
}

describe('requestPaneClose with no Workspace', () => {
  it('still asks to wait when the window is not on a renderer-only route', () => {
    away(true, null);
    expect(() => requestPaneClose(vi.fn())).toThrow(
      'Wait for this pane to finish loading before closing it',
    );
  });

  it('closes at once when nothing needs review, leaving the route as it is', async () => {
    const target = away(true);
    const report = vi.fn();
    requestPaneClose(report);
    await vi.waitFor(() => expect(target.closeClean).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(target.navigate).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('returns to its project and runs the Workspace review once it registers', async () => {
    const target = away(false);
    const report = vi.fn();
    requestPaneClose(report);
    await vi.waitFor(() => expect(target.navigate).toHaveBeenCalledWith('/project/0000000002'));
    const review = vi.fn(async () => undefined);
    cleanups.push(registerPaneClose(review));
    await vi.waitFor(() => expect(review).toHaveBeenCalledOnce());
    expect(report).not.toHaveBeenCalled();
  });

  it('gives up with a report when the Workspace never registers', async () => {
    vi.useFakeTimers();
    away(false);
    const report = vi.fn();
    requestPaneClose(report);
    await vi.advanceTimersByTimeAsync(PANE_CLOSE_RETURN_LIMIT_MS);
    expect(report).toHaveBeenCalledWith(new Error('This pane is not ready to close'));
    // The attempt has ended, so another close may start.
    const review = vi.fn(async () => undefined);
    cleanups.push(registerPaneClose(review));
    requestPaneClose(report);
    await vi.waitFor(() => expect(review).toHaveBeenCalledOnce());
  });

  it('runs no review after a checkpoint cancels the wait', async () => {
    const target = away(false);
    requestPaneClose(vi.fn());
    await vi.waitFor(() => expect(target.navigate).toHaveBeenCalled());
    cancelPaneClose();
    const review = vi.fn(async () => undefined);
    cleanups.push(registerPaneClose(review));
    await Promise.resolve();
    await Promise.resolve();
    expect(review).not.toHaveBeenCalled();
  });
});
