import { describe, expect, it } from 'vitest';
import type { TabRef } from '@puddle/shared';
import { makeLeaf, makeSplit } from '../../src/features/workspace/layout/layout-tree';
import { keepAlivePaused, warmTerminalSessions } from '../../src/features/workspace/warm-terminals';
import { attachGeometry, replayGrid } from '../../src/features/terminal/attach-geometry';

/**
 * Warm terminals (chat-mode C6): a session shown as a chat keeps its terminal
 * attached in the hidden parking area, and that hidden terminal observes the
 * PTY without claiming its size until it is really fitted.
 */

const term = (session: string, view?: 'chat' | 'terminal'): TabRef =>
  view ? { type: 'terminal', session, view } : { type: 'terminal', session };
const stored = (ref: Extract<TabRef, { type: 'terminal' }>) => ref.view ?? 'terminal';

describe('warm terminal sessions', () => {
  it('warms the chat tab each pane shows, and nothing else', () => {
    const tree = makeSplit('row', [
      makeLeaf([term('a', 'chat'), term('b', 'chat')], 'term:a'),
      makeLeaf([term('c'), term('d', 'terminal')], 'term:c'),
      makeLeaf([term('e', 'chat'), { type: 'editor', tab: { session: 'e', path: 'x' } }], 'term:e'),
    ]);
    expect([...warmTerminalSessions(tree, stored)].sort()).toEqual(['a', 'e']);
  });

  it('asks the caller what an absent view means', () => {
    const tree = makeLeaf([term('a')], 'term:a');
    expect([...warmTerminalSessions(tree, stored)]).toEqual([]);
    expect([...warmTerminalSessions(tree, () => 'chat')]).toEqual(['a']);
  });

  it('never pauses a warm terminal a pane has not adopted', () => {
    expect(keepAlivePaused({ adopted: false, warm: true })).toBe(false);
    expect(keepAlivePaused({ adopted: true, warm: false })).toBe(false);
    expect(keepAlivePaused({ adopted: false, warm: false })).toBe(true);
  });
});

describe('attach geometry', () => {
  const hidden = { clientWidth: 0, clientHeight: 0 };
  const shown = { clientWidth: 800, clientHeight: 400 };

  it('observes from a container with no size when the host supports it', () => {
    expect(attachGeometry(true, hidden)).toEqual({ observe: true });
    expect(attachGeometry(true, null)).toEqual({ observe: true });
    expect(attachGeometry(true, { clientWidth: 800, clientHeight: 0 })).toEqual({ observe: true });
  });

  it('claims the size from a fitted container and from older hosts', () => {
    expect(attachGeometry(true, shown)).toEqual({ observe: false });
    // A host older than fork 56 refuses an attach without a size.
    expect(attachGeometry(false, hidden)).toEqual({ observe: false });
  });

  it('takes the replay size only while observing', () => {
    expect(replayGrid(true, { cols: 132, rows: 43 })).toEqual({ cols: 132, rows: 43 });
    expect(replayGrid(true, undefined)).toBeNull();
    expect(replayGrid(false, { cols: 132, rows: 43 })).toBeNull();
  });
});
