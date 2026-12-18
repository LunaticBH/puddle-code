import { describe, expect, it, vi } from 'vitest';
import { uiStateSnapshotSchema, type UiStateSnapshot } from '@puddle/shared';
import { activateWindowTab } from '../../../src/features/windows/lifecycle/activate-tab';
import { tabRefKey } from '../../../src/features/workspace/layout/layout-tree';

const terminal = { type: 'terminal' as const, session: '11111111-1111-4111-8111-111111111111' };
const other = { type: 'terminal' as const, session: '22222222-2222-4222-8222-222222222222' };

function owner(update: (patch: Partial<UiStateSnapshot>) => void = () => undefined) {
  const snapshot = uiStateSnapshotSchema.parse({
    layout_tree: {
      kind: 'leaf',
      id: 'leaf',
      tabs: [terminal, other],
      activeKey: tabRefKey(other),
      previewKey: null,
    },
  });
  return { get: () => snapshot, update: vi.fn(update) };
}

describe('activateWindowTab', () => {
  it('makes the tab active, then returns a window on a renderer-only route to its project', () => {
    const calls: string[] = [];
    const held = owner((patch) => {
      calls.push('update');
      expect(patch.layout_tree).toMatchObject({ activeKey: tabRefKey(terminal) });
    });
    activateWindowTab(held, terminal, '/project/0000000002', (route) => calls.push(route));
    expect(calls).toEqual(['update', '/project/0000000002']);
  });

  it('leaves the route alone when the window shows its project', () => {
    const navigate = vi.fn();
    const held = owner();
    activateWindowTab(held, terminal, null, navigate);
    expect(held.update).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('refuses a missing tab before the route changes', () => {
    const navigate = vi.fn();
    const held = owner();
    expect(() =>
      activateWindowTab(
        held,
        { type: 'terminal', session: '33333333-3333-4333-8333-333333333333' },
        '/project/0000000002',
        navigate,
      ),
    ).toThrow('The tab is no longer in this window');
    expect(navigate).not.toHaveBeenCalled();
    expect(held.update).not.toHaveBeenCalled();
  });

  it('refuses a frozen working set before the route changes', () => {
    // M10b review: a window frozen for a transfer may show a conversation.
    const navigate = vi.fn();
    const held = owner(() => {
      throw new Error('Window transfer is pending');
    });
    expect(() => activateWindowTab(held, terminal, '/project/0000000002', navigate)).toThrow(
      'Window transfer is pending',
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});
