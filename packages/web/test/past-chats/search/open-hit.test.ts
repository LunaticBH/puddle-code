import { describe, expect, it } from 'vitest';
import type { HistorySearchResponse, HistorySearchTarget } from '@puddle/shared';
import { hitDestination, openableHits } from '../../../src/features/past-chats/search/open-hit';

const UUID = '00000000-0000-4000-8000-000000000001';
const session: HistorySearchTarget = {
  kind: 'session',
  project: '0000000002',
  session: '00000000-0000-4000-8000-0000000000c1',
  cursor: 'l20',
};
const conversation: HistorySearchTarget = {
  kind: 'conversation',
  agent: 'claude-code',
  ref: 'preview-conversation',
  cursor: 'l50',
};
const refused: HistorySearchTarget = { ...conversation, ref: '..' };

describe('where a search hit opens (memory and history M11a)', () => {
  it('opens a session with a chat reveal, the cursor never in the path', () => {
    expect(hitDestination(session, false)).toEqual({
      path: '/project/0000000002/session/00000000-0000-4000-8000-0000000000c1',
      state: { chatReveal: { session: '00000000-0000-4000-8000-0000000000c1', cursor: 'l20' } },
    });
  });

  it('opens a conversation only with links and a ref the view accepts', () => {
    expect(hitDestination(conversation, true)).toEqual({
      path: '/conversation/claude-code/preview-conversation',
      state: { conversationReveal: 'l50' },
    });
    expect(hitDestination(conversation, false)).toBeNull();
    expect(hitDestination(refused, true)).toBeNull();
    expect(hitDestination({ ...conversation, ref: 'has space' }, true)).toBeNull();
  });

  it('opens an archived chat at its message, or at its start for none', () => {
    expect(hitDestination({ kind: 'archive', uuid: UUID, message: 4200 }, false)).toEqual({
      path: `/archive/${UUID}`,
      state: { archiveReveal: 4200 },
    });
    expect(hitDestination({ kind: 'archive', uuid: UUID, message: null }, false)).toEqual({
      path: `/archive/${UUID}`,
    });
  });

  it('lists the hits that open, in reply order', () => {
    const hit = (target: HistorySearchTarget) => ({
      role: 'user' as const,
      at: null,
      snippet: 'x',
      marks: [],
      target,
    });
    const reply: HistorySearchResponse = {
      conversations: [
        {
          kind: 'chat',
          title: null,
          title_cut: false,
          updated: null,
          hits: [hit(session), hit(refused)],
        },
        {
          kind: 'chat',
          title: 'b',
          title_cut: false,
          updated: null,
          hits: [hit(conversation), hit({ kind: 'archive', uuid: UUID, message: 2 })],
        },
      ],
      coverage: { known: 1, caught_up: 1, parked: 0, building: false, stopped: 'caught_up' },
      cut: false,
      partial: false,
      project_cut: false,
    };
    const open = openableHits(reply, true);
    expect(open.map((entry) => [entry.conversation, entry.hit])).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(open[1]!.destination.path).toBe('/conversation/claude-code/preview-conversation');
    expect(openableHits(reply, false).map((entry) => [entry.conversation, entry.hit])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(openableHits(null, true)).toEqual([]);
  });
});
