import { describe, expect, it } from 'vitest';
import type { TranscriptMessagePart } from '@puddle/shared';
import { chatEntry as e } from '../../src/dev/preview/chat';
import {
  CHAT_PANE_TEXT,
  FADE_ITEM_LIMIT,
  enteringItems,
  chatPaneNotice,
  messageSegments,
  secondaryLine,
  showsNewer,
} from '../../src/features/chat/presentation';
import { CHAT_STORE_MESSAGES, EMPTY_CHAT_SNAPSHOT } from '../../src/features/chat/state/chat-store';
import { buildTurns, type ChatItem } from '../../src/features/chat/state/turns';

const snapshot = (extra: Partial<typeof EMPTY_CHAT_SNAPSHOT>) => ({
  ...EMPTY_CHAT_SNAPSHOT,
  ...extra,
});
const text = (value: string, cut = false): TranscriptMessagePart => ({
  type: 'text',
  text: value,
  bytes: value.length,
  cut,
});
/** The single item of the last turn the entries build. */
const itemOf = (...entries: Parameters<typeof buildTurns>[0]): ChatItem =>
  buildTurns(entries).at(-1)!.items.at(-1)!;

describe('the chat pane notice', () => {
  it('says the conversation is loading before the first page', () => {
    expect(chatPaneNotice(snapshot({ status: 'idle' }))).toBe(CHAT_PANE_TEXT.loading);
    expect(chatPaneNotice(snapshot({ status: 'loading' }))).toBe(CHAT_PANE_TEXT.loading);
    expect(chatPaneNotice(snapshot({ status: 'pending' }))).toBe(CHAT_PANE_TEXT.pending);
  });

  it("shows the store's fixed wording when the conversation cannot be shown", () => {
    for (const status of ['unavailable', 'error'] as const) {
      expect(chatPaneNotice(snapshot({ status, error: CHAT_STORE_MESSAGES.unsupported }))).toBe(
        CHAT_STORE_MESSAGES.unsupported,
      );
      expect(chatPaneNotice(snapshot({ status, error: null }))).toBe(
        CHAT_STORE_MESSAGES.loadFailed,
      );
    }
  });

  it('says an empty conversation is empty, and says nothing over shown messages', () => {
    expect(chatPaneNotice(snapshot({ status: 'ready' }))).toBe(CHAT_PANE_TEXT.empty);
    expect(chatPaneNotice(snapshot({ status: 'ready', entries: [e.user('u', 0, 'Hi')] }))).toBe(
      null,
    );
    // A failed later pull keeps the shown messages; its wording shows elsewhere.
    expect(
      chatPaneNotice(
        snapshot({
          status: 'ready',
          error: CHAT_STORE_MESSAGES.newerFailed,
          entries: [e.user('u', 0, 'Hi')],
        }),
      ),
    ).toBe(null);
  });

  it('offers show newer only when shown messages stop short of the end', () => {
    const entries = [e.user('u', 0, 'Hi')];
    expect(showsNewer(snapshot({ status: 'ready', entries, atEnd: false }))).toBe(true);
    expect(showsNewer(snapshot({ status: 'ready', entries, atEnd: true }))).toBe(false);
    expect(showsNewer(snapshot({ status: 'ready', atEnd: false }))).toBe(false);
    expect(showsNewer(snapshot({ status: 'pending', entries, atEnd: false }))).toBe(false);
    expect(showsNewer(snapshot({ status: 'loading', atEnd: false }))).toBe(false);
  });
});

describe('message segments', () => {
  it('joins adjacent text parts into one Markdown source', () => {
    expect(messageSegments([text('First'), text('Second')])).toEqual([
      { kind: 'text', text: 'First\n\nSecond', cut: false },
    ]);
  });

  it('keeps thinking and images in place and splits the text around them', () => {
    expect(
      messageSegments([
        text('Before'),
        { type: 'thinking', text: 'hmm', bytes: 3, cut: false },
        { type: 'thinking', text: 'more', bytes: 9, cut: true },
        { type: 'image', media_type: 'image/png', bytes: 10 },
        text('After', true),
      ]),
    ).toEqual([
      { kind: 'text', text: 'Before', cut: false },
      { kind: 'thinking', text: 'hmm', cut: false },
      { kind: 'thinking', text: 'more', cut: true },
      { kind: 'image', media_type: 'image/png' },
      { kind: 'text', text: 'After', cut: true },
    ]);
  });

  it('marks joined text as cut when any part of it was cut', () => {
    expect(messageSegments([text('a', true), text('b')])).toEqual([
      { kind: 'text', text: 'a\n\nb', cut: true },
    ]);
  });
});

describe('secondary lines', () => {
  it('names the tools of an activity group once each and says which still run', () => {
    const item = itemOf(
      e.user('u', 0, 'Go'),
      e.toolCall('c1', 1, 't1', 'Read', 'a.md', 'm'),
      e.toolCall('c2', 2, 't2', 'Read', 'b.md', 'm'),
      e.toolCall('c3', 3, 't3', 'Bash', 'ls', 'm'),
      e.toolResult('r1', 4, 't1', 'ok'),
      e.toolResult('r2', 5, 't2', 'ok'),
    );
    expect(secondaryLine(item)).toBe('Used Read, Bash. Running Bash');
    const done = itemOf(
      e.user('u', 0, 'Go'),
      e.toolCall('c1', 1, 't1', 'Read', 'a.md', 'm'),
      e.toolResult('r1', 2, 't1', 'ok'),
    );
    expect(secondaryLine(done)).toBe('Used Read');
  });

  it('shortens a long list of tool names', () => {
    const entries = [e.user('u', 0, 'Go')];
    ['A', 'B', 'C', 'D', 'E'].forEach((name, index) => {
      entries.push(e.toolCall(`c${index}`, index + 1, `t${index}`, name, null, 'm'));
      entries.push(e.toolResult(`r${index}`, index + 10, `t${index}`, 'ok'));
    });
    expect(secondaryLine(itemOf(...entries))).toBe('Used A, B, C and 2 more');
  });

  it('describes commands, markers, errors, notices and records it cannot show', () => {
    expect(secondaryLine(itemOf(e.command('c', 0, '/cost', 'today')))).toBe('/cost today');
    expect(secondaryLine(itemOf(e.marker('k', 0, 'compaction')))).toBe('Conversation compacted');
    expect(secondaryLine(itemOf(e.user('u', 0, 'Go'), e.marker('i', 1, 'interrupted')))).toBe(
      'Interrupted',
    );
    expect(secondaryLine(itemOf(e.user('u', 0, 'Go'), e.error('x', 1, { resets_at: null })))).toBe(
      'Usage limit reached',
    );
    // A limit on one model says which (fork 81, K19).
    expect(
      secondaryLine(itemOf(e.user('u', 0, 'Go'), e.error('x', 1, { limit_model: 'Fable' }))),
    ).toBe('Fable limit reached');
    expect(
      secondaryLine(
        itemOf(
          e.user('u', 0, 'Go'),
          e.error('x', 1, { error: 'server_error', message_head: 'Overloaded' }),
        ),
      ),
    ).toBe('Overloaded');
    expect(
      secondaryLine(itemOf(e.user('u', 0, 'Go'), e.notice('n', 1, 'task', 'Build done\nmore'))),
    ).toBe('Build done');
    expect(
      secondaryLine(
        itemOf(e.user('u', 0, 'Go'), e.unknown('x1', 1, 'novel'), e.unknown('x2', 2, 'novel')),
      ),
    ).toBe('2 novel records not shown. The terminal holds them.');
    expect(secondaryLine(itemOf(e.user('u', 0, 'Go'), e.unknown('x1', 1, 'novel')))).toBe(
      '1 novel record not shown. The terminal holds it.',
    );
    expect(secondaryLine(itemOf(e.user('u', 0, 'Go'), e.oversized('o', 1)))).toBe(
      'A record of 9.0 MiB is too large to show. The terminal holds it.',
    );
  });

  it('describes placement events by label, never by id', () => {
    const at = '2026-12-06T09:00:00.000Z';
    expect(
      secondaryLine({
        kind: 'event',
        id: 'e1',
        event: { id: 1, at, marker: 'account_switch', from: 'Work', to: 'Home' },
      }),
    ).toBe('Moved from Work to Home');
    expect(
      secondaryLine({
        kind: 'event',
        id: 'e2',
        event: { id: 2, at, marker: 'account_switch', from: null, to: null },
      }),
    ).toBe('Moved to another account');
    expect(
      secondaryLine({
        kind: 'event',
        id: 'e2b',
        event: { id: 4, at, marker: 'account_switch', from: null, to: 'Home' },
      }),
    ).toBe('Moved from another account to Home');
    expect(
      secondaryLine({ kind: 'event', id: 'e3', event: { id: 3, at, marker: 'resumed' } }),
    ).toBe('Resumed');
    expect(
      secondaryLine({
        kind: 'event',
        id: 'e4',
        event: { id: 4, at, marker: 'switched_to', cause: 'clear' },
      }),
    ).toBe('Continued in a new conversation after /clear');
  });
});

describe('items that fade in (C15)', () => {
  it('fades only items added after the last one shown in the same window', () => {
    const previous = { generation: 2, items: ['a', 'b', 'c'] };
    expect(enteringItems(previous, 2, ['a', 'b', 'c', 'd', 'e'])).toEqual(['d', 'e']);
    // An older page above, or trimming at the top, fades nothing.
    expect(enteringItems(previous, 2, ['x', 'y', 'a', 'b', 'c'])).toEqual([]);
    expect(enteringItems(previous, 2, ['b', 'c', 'd'])).toEqual(['d']);
  });

  it('fades nothing on the first window, a replaced window or a lost last item', () => {
    expect(enteringItems(null, 1, ['a', 'b'])).toEqual([]);
    expect(enteringItems({ generation: 1, items: ['a'] }, 2, ['a', 'b'])).toEqual([]);
    expect(enteringItems({ generation: 1, items: ['a', 'b'] }, 1, ['a', 'c'])).toEqual([]);
    expect(enteringItems({ generation: 1, items: [] }, 1, ['a'])).toEqual([]);
  });

  it('fades at most a bounded number of items at once', () => {
    const items = Array.from({ length: 100 }, (_, index) => `i${index}`);
    expect(enteringItems({ generation: 1, items: ['i0'] }, 1, items)).toHaveLength(FADE_ITEM_LIMIT);
  });
});

describe('secondary lines in a view with no terminal (memory and history M10b)', () => {
  it('says a record is not shown without naming a terminal or a chat', () => {
    const lines = [
      [
        secondaryLine(
          itemOf(e.user('u', 0, 'Go'), e.unknown('x1', 1, 'novel'), e.unknown('x2', 2, 'novel')),
          false,
        ),
        '2 novel records not shown.',
      ],
      [
        secondaryLine(itemOf(e.user('u', 0, 'Go'), e.unknown('x1', 1, 'novel')), false),
        '1 novel record not shown.',
      ],
      [
        secondaryLine(itemOf(e.user('u', 0, 'Go'), e.oversized('o', 1)), false),
        'A record of 9.0 MiB is too large to show.',
      ],
    ];
    for (const [line, expected] of lines) {
      expect(line).toBe(expected);
      expect(line).not.toMatch(/terminal|chat/i);
    }
  });

  it('keeps every other line and the default wording unchanged', () => {
    const unknown = itemOf(e.user('u', 0, 'Go'), e.unknown('x1', 1, 'novel'));
    expect(secondaryLine(unknown)).toBe('1 novel record not shown. The terminal holds it.');
    expect(secondaryLine(unknown, true)).toBe(secondaryLine(unknown));
    const command = itemOf(e.user('u', 0, 'Go'), e.command('c', 1, '/cost', null));
    expect(secondaryLine(command, false)).toBe(secondaryLine(command));
  });

  it('has a cut note that names no terminal', () => {
    expect(CHAT_PANE_TEXT.cutHere).toBe('Shown in part.');
    expect(CHAT_PANE_TEXT.cut).toBe('Shown in part. The terminal holds all of it.');
  });
});
