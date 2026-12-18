import { describe, expect, it, vi } from 'vitest';
import { uiStateSnapshotSchema, type DesktopBufferSnapshot } from '@puddle/shared';
import { closeCleanPane } from '../../../src/features/windows/lifecycle/clean-pane-close';

const snapshot = uiStateSnapshotSchema.parse({});
const owner = (locked = false, loaded = true) => ({
  loaded: () => loaded,
  locked: () => locked,
  get: () => snapshot,
});
// The close analysis reads only a buffer's session, path and root.
const draft = {
  session: '11111111-1111-4111-8111-111111111111',
  path: 'README.md',
} as unknown as DesktopBufferSnapshot;

describe('closeCleanPane', () => {
  it('completes the close when nothing needs review', async () => {
    const complete = vi.fn(async () => undefined);
    await expect(
      closeCleanPane(owner(), () => ({ buffers: [], views: {} }), complete),
    ).resolves.toBe(true);
    expect(complete).toHaveBeenCalledOnce();
  });

  it('leaves a draft to the Workspace review', async () => {
    const complete = vi.fn(async () => undefined);
    await expect(
      closeCleanPane(owner(), () => ({ buffers: [draft], views: {} }), complete),
    ).resolves.toBe(false);
    expect(complete).not.toHaveBeenCalled();
  });

  it('refuses a frozen or unloaded working set', async () => {
    const complete = vi.fn(async () => undefined);
    const capture = () => ({ buffers: [], views: {} });
    await expect(closeCleanPane(owner(true), capture, complete)).rejects.toThrow(
      'This pane is not ready to close',
    );
    await expect(closeCleanPane(owner(false, false), capture, complete)).rejects.toThrow(
      'This pane is not ready to close',
    );
    await expect(closeCleanPane(null, capture, complete)).rejects.toThrow(
      'This pane is not ready to close',
    );
    expect(complete).not.toHaveBeenCalled();
  });
});
