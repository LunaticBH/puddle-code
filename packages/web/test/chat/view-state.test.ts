import { beforeEach, describe, expect, it, vi } from 'vitest';
import { uiStateSnapshotSchema } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import { buildTurns } from '../../src/features/chat/state/turns';
import { desktopContentState } from '../../src/features/windows/state/content-state';
import {
  chatPositionOf,
  itemCursors,
  readChatView,
  saveChatView,
} from '../../src/features/chat/view-state';

const mode = vi.hoisted(() => ({ desktop: true }));
vi.mock('../../src/features/profile/profile-store', () => ({
  currentProfileId: () => '1234567890',
}));
vi.mock('../../src/features/windows/window-context', () => ({
  desktopWindowContext: () => (mode.desktop ? {} : null),
}));
const content = desktopContentState('1234567890');

beforeEach(() => {
  mode.desktop = true;
  content.restore({ snapshot: uiStateSnapshotSchema.parse({}), buffers: [], views: {} });
});

describe('chat view state', () => {
  it("maps each item to the cursor of its first entry's line", () => {
    const turns = buildTurns(
      [
        e.user('q0', 0, 'Question'),
        e.assistant('a1', 1, 'Answer', 'm1'),
        e.toolCall('c2', 2, 'tool-1', 'Read', '/srv/a.ts', 'm1'),
        e.toolResult('r3', 3, 'tool-1', 'text'),
        e.marker('k4', 4, 'compaction'),
      ],
      [{ id: 1, at: fixtureAt(4.5), marker: 'resumed' }],
    );
    const cursors = itemCursors(turns);
    const items = turns.flatMap((turn) => turn.items);
    expect(items.map((item) => cursors.get(item.id) ?? null)).toEqual([
      'l0',
      'l1',
      'l2',
      'l4',
      // A placement event has no line of its own.
      null,
    ]);
  });

  it('saves the first anchored item that has a line, with its offset', () => {
    const cursors = new Map([
      ['a1', 'l1'],
      ['q2', 'l2'],
    ]);
    expect(
      chatPositionOf({
        atBottom: false,
        anchors: [
          { id: 'event-1', top: -12 },
          { id: 'q2', top: 40 },
        ],
        cursors,
      }),
    ).toEqual({ format: 1, atBottom: false, cursor: 'l2', item: 'q2', offset: 40 });
    expect(chatPositionOf({ atBottom: true, anchors: [{ id: 'a1', top: 0 }], cursors })).toEqual({
      format: 1,
      atBottom: true,
      cursor: null,
      item: null,
      offset: 0,
    });
    expect(chatPositionOf({ atBottom: false, anchors: [], cursors })).toBeNull();
  });

  it('writes the position into the desktop recovery snapshot under the chat key', () => {
    const position = {
      format: 1,
      atBottom: false,
      cursor: 'l7',
      item: 'u7',
      offset: -3.5,
    } as const;
    saveChatView('pane-key', position);
    expect(content.capture().views).toEqual({ 'chat:pane-key': position });
    expect(readChatView('pane-key')).toEqual(position);
  });

  it('keeps a position in the browser without desktop state', () => {
    mode.desktop = false;
    saveChatView('browser-key', { format: 1, atBottom: true, cursor: null, item: null, offset: 0 });
    expect(readChatView('browser-key')?.atBottom).toBe(true);
    expect(content.view('chat:browser-key')).toBeUndefined();
  });

  it('ignores malformed or obsolete saved positions', () => {
    for (const value of [
      { format: 2, atBottom: false, cursor: 'l1', item: 'u1', offset: 0 },
      { format: 1, atBottom: false, cursor: null, item: 'u1', offset: 0 },
      { format: 1, atBottom: false, cursor: 'l1', item: 'u1', offset: Number.NaN },
      { format: 1, atBottom: false, cursor: 'x'.repeat(2000), item: 'u1', offset: 0 },
      'l1',
      null,
    ]) {
      content.restore({
        snapshot: uiStateSnapshotSchema.parse({}),
        buffers: [],
        views: { 'chat:bad': value },
      });
      expect(readChatView('bad')).toBeNull();
    }
  });
});
