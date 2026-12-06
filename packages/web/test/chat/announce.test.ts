import { describe, expect, it } from 'vitest';
import type { TranscriptEntry, TranscriptTail } from '@puddle/shared';
import { chatEntry as e } from '../../src/dev/preview/chat';
import {
  CHAT_ANNOUNCEMENTS,
  chatAnnouncement,
  type ChatAnnouncement,
} from '../../src/features/chat/announce';
import {
  EMPTY_CHAT_SNAPSHOT,
  type ChatStoreSnapshot,
} from '../../src/features/chat/state/chat-store';

/**
 * The polite announcements of a live chat (roadmap 3.7): "Claude replied" once
 * per completed reply that arrives while the chat is open, and "Usage limit
 * reached" once per limit. Never for what the first load shows.
 */

const tail = (fields: Partial<TranscriptTail> = {}): TranscriptTail => ({
  last_kind: 'assistant_text',
  last_at: null,
  open_tools: [],
  last_error: null,
  ...fields,
});

function snapshot(
  entries: TranscriptEntry[],
  fields: Partial<ChatStoreSnapshot> = {},
): ChatStoreSnapshot {
  return {
    ...EMPTY_CHAT_SNAPSHOT,
    status: 'ready',
    entries,
    atEnd: true,
    tail: tail(),
    ...fields,
  };
}

/** Feeds snapshots in order and collects the texts announced. */
function run(snapshots: ChatStoreSnapshot[]): (string | null)[] {
  let state: ChatAnnouncement['state'] = null;
  return snapshots.map((next) => {
    const result = chatAnnouncement(state, next);
    state = result.state;
    return result.text;
  });
}

const q1 = e.user('u1', 1, 'Question');
const a1 = e.assistant('a1', 2, 'Answer', 'm1');
const q2 = e.user('u2', 3, 'Again');
const a2 = e.assistant('a2', 4, 'Second answer', 'm2');

describe('chat announcements', () => {
  it('stays quiet on the first load and announces each reply that arrives later', () => {
    expect(
      run([
        snapshot([], { status: 'loading', tail: null }),
        snapshot([q1, a1]),
        snapshot([q1, a1, q2], { tail: tail({ last_kind: 'user_message' }) }),
        snapshot([q1, a1, q2, a2]),
        // The same reply again (another render, a reload) is not news.
        snapshot([q1, a1, q2, a2]),
      ]),
    ).toEqual([null, null, null, CHAT_ANNOUNCEMENTS.replied, null]);
  });

  it('waits until the reply is complete and the window reaches the end', () => {
    expect(
      run([
        snapshot([q1]),
        snapshot([q1, a1], {
          tail: tail({ open_tools: [{ tool_id: 't', name: 'Bash', at: null }] }),
        }),
        snapshot([q1, a1], { atEnd: false }),
        snapshot([q1, a1]),
      ]),
    ).toEqual([null, null, null, CHAT_ANNOUNCEMENTS.replied]);
  });

  it('announces a usage limit once until it clears', () => {
    const limited = tail({
      last_kind: 'error',
      last_error: { error: 'rate_limit', resets_at: null, at: null },
    });
    const limit = e.error('x1', 5);
    expect(
      run([
        snapshot([q1, a1]),
        snapshot([q1, a1, limit], { tail: limited }),
        snapshot([q1, a1, limit], { tail: limited }),
        snapshot([q1, a1, limit, q2], { tail: tail({ last_kind: 'user_message' }) }),
        snapshot([q1, a1, limit, q2, a2], { tail: limited }),
      ]),
    ).toEqual([null, CHAT_ANNOUNCEMENTS.limit, null, null, CHAT_ANNOUNCEMENTS.limit]);
  });

  it('treats a replaced window like a first load: a reset or a native switch is not a reply', () => {
    const older = e.assistant('a0', 0, 'An old answer', 'm0');
    expect(
      run([
        snapshot([q1, a1], { generation: 1, ref: 'ref-1' }),
        // A reset reloads the newest page of the same conversation.
        snapshot([q1, older], { generation: 2, ref: 'ref-1' }),
        // A resume or /clear into another conversation.
        snapshot([q2, a2], { generation: 3, ref: 'ref-2' }),
        // A reply that then arrives in the new window is news again.
        snapshot([q2, a2, q1], {
          generation: 3,
          ref: 'ref-2',
          tail: tail({ last_kind: 'user_message' }),
        }),
        snapshot([q2, a2, q1, a1], { generation: 3, ref: 'ref-2' }),
      ]),
    ).toEqual([null, null, null, null, CHAT_ANNOUNCEMENTS.replied]);
  });

  it('keeps a limit shown before a replaced window from being announced again', () => {
    const limited = tail({
      last_kind: 'error',
      last_error: { error: 'rate_limit', resets_at: null, at: null },
    });
    const limit = e.error('x1', 5);
    expect(
      run([
        snapshot([q1, a1], { generation: 1 }),
        snapshot([q1, a1, limit], { generation: 1, tail: limited }),
        snapshot([q1, a1, limit], { generation: 2, tail: limited }),
      ]),
    ).toEqual([null, CHAT_ANNOUNCEMENTS.limit, null]);
  });

  it('says nothing about a limit the first load already shows', () => {
    const limited = tail({
      last_kind: 'error',
      last_error: { error: 'rate_limit', resets_at: null, at: null },
    });
    expect(run([snapshot([q1, e.error('x1', 2)], { tail: limited })])).toEqual([null]);
  });
});
