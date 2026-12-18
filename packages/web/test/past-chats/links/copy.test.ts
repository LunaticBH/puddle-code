import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '@puddle/shared';
import { chatEntry as e } from '../../../src/dev/preview/chat';
import { buildTurns } from '../../../src/features/chat/state/turns';
import { canCopy, copyableLink, linkToCopy } from '../../../src/features/past-chats/links/copy';

// Copy link in the conversation view (memory and history M10c): only a user or assistant
// message with text that is not blank and a uuid the grammar accepts, as the index's own rule.
const ids = { profile: '0000000001', agent: 'claude-code', ref: 'preview-links' } as const;
const uuid = (n: number) => `0000abcd-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const link = (n: number) => `puddle://chat/0000000001/claude-code/preview-links?m=${uuid(n)}`;
const withUuid = <T extends TranscriptEntry>(entry: T, value: string | null): T => ({
  ...entry,
  uuid: value,
});

describe('copyableLink', () => {
  it('formats a chat link, or answers null for what the grammar refuses', () => {
    expect(copyableLink({ ...ids, entry: withUuid(e.user('x', 1, 'Hello'), uuid(1)) })).toBe(
      link(1),
    );
    expect(copyableLink({ ...ids, entry: withUuid(e.user('x', 1, 'Hello'), null) })).toBeNull();
    expect(
      copyableLink({ ...ids, entry: withUuid(e.user('x', 1, 'Hello'), uuid(1).toUpperCase()) }),
    ).toBeNull();
    expect(
      copyableLink({ ...ids, ref: '..', entry: withUuid(e.user('x', 1, 'Hi'), uuid(1)) }),
    ).toBeNull();
  });
});

describe('linkToCopy and canCopy', () => {
  it('takes user and assistant text with a lowercase uuid, and nothing else', () => {
    const qualifying = [
      withUuid(e.user('u', 1, 'A question'), uuid(1)),
      withUuid(e.assistant('a', 2, 'An answer', 'msg-a'), uuid(2)),
    ];
    for (const entry of qualifying) {
      const turns = buildTurns([entry], []);
      expect(canCopy(turns, ids)).toBe(true);
      expect(linkToCopy({ turns, readingItem: null, ...ids })).toBe(
        link(Number(entry.uuid!.at(-1))),
      );
    }
    const blank = withUuid(e.assistant('b', 1, '  \n ', 'msg-b'), uuid(3));
    const thinking = withUuid(e.thinking('t', 1, 'Thinking it over', 'msg-t'), uuid(4));
    const toolCall = withUuid(e.toolCall('c', 1, 'tool-1', 'Read', 'README.md', 'msg-c'), uuid(5));
    const toolResult = withUuid(e.toolResult('r', 2, 'tool-1', 'Text'), uuid(6));
    const command = withUuid(e.command('m', 1, '/cost', null), uuid(7));
    const image = withUuid(
      {
        ...e.user('i', 1, ''),
        parts: [{ type: 'image', media_type: 'image/png', bytes: 10 }],
      } as TranscriptEntry,
      uuid(8),
    );
    const offset = withUuid(e.user('o4096', 1, 'Text with no record uuid'), null);
    const upper = withUuid(e.user('U', 1, 'Upper'), uuid(9).toUpperCase());
    const long = withUuid(e.user('L', 1, 'Long'), 'a'.repeat(128));
    for (const entry of [
      blank,
      thinking,
      toolCall,
      toolResult,
      command,
      image,
      offset,
      upper,
      long,
    ]) {
      const turns = buildTurns([entry], []);
      expect(canCopy(turns, ids), entry.id).toBe(false);
      expect(linkToCopy({ turns, readingItem: null, ...ids }), entry.id).toBeNull();
      expect(linkToCopy({ turns, readingItem: turns[0]?.items[0]?.id ?? null, ...ids })).toBeNull();
    }
  });

  it('searches the reading item, then earlier items from the nearest, then later ones', () => {
    const entries = [
      withUuid(e.user('q1', 1, 'First question'), uuid(1)),
      withUuid(e.assistant('a1', 2, 'First answer', 'msg-1'), uuid(2)),
      withUuid(e.toolCall('c1', 3, 'tool-1', 'Read', 'README.md', 'msg-1b'), uuid(3)),
      withUuid(e.toolResult('r1', 4, 'tool-1', 'Text'), uuid(4)),
      withUuid(e.user('q2', 5, 'Second question'), uuid(5)),
      withUuid(e.assistant('a2', 6, ' ', 'msg-2'), uuid(6)),
      withUuid(e.user('q3', 7, 'Third question'), uuid(7)),
    ];
    const turns = buildTurns(entries, []);
    const items = turns.flatMap((turn) => turn.items.map((item) => item.id));
    expect(items).toEqual(['q1', 'a1', 'c1', 'q2', 'a2', 'q3']);
    const at = (readingItem: string | null) => linkToCopy({ turns, readingItem, ...ids });
    expect(at('q2')).toBe(link(5));
    // A tool call at the reading line copies the message above it.
    expect(at('c1')).toBe(link(2));
    // A blank reply takes the nearest earlier item first.
    expect(at('a2')).toBe(link(5));
    expect(at(null)).toBe(link(1));
    expect(at('gone')).toBe(link(1));
    // With nothing earlier that qualifies, a later item.
    const later = buildTurns(
      [
        withUuid(e.toolCall('c0', 1, 'tool-0', 'Read', 'a.md', 'msg-0'), uuid(10)),
        withUuid(e.toolResult('r0', 2, 'tool-0', 'Text'), uuid(11)),
        withUuid(e.user('q9', 3, 'Later question'), uuid(12)),
      ],
      [],
    );
    expect(linkToCopy({ turns: later, readingItem: 'c0', ...ids })).toBe(link(12));
  });

  it('takes the last entry of an earlier item and the first of a later one', () => {
    const entries = [
      withUuid(e.assistant('a1-x', 1, 'Part one', 'msg-1'), uuid(1)),
      withUuid(e.assistant('a1-y', 2, 'Part two', 'msg-1'), uuid(2)),
      withUuid(e.toolCall('c1', 3, 'tool-1', 'Read', 'README.md', 'msg-2'), uuid(3)),
      withUuid(e.assistant('a3-x', 4, 'Part three', 'msg-3'), uuid(4)),
      withUuid(e.assistant('a3-y', 5, 'Part four', 'msg-3'), uuid(5)),
    ];
    const turns = buildTurns(entries, []);
    const items = turns.flatMap((turn) => turn.items.map((item) => item.id));
    expect(items).toEqual(['a1-x', 'c1', 'a3-x']);
    expect(linkToCopy({ turns, readingItem: 'c1', ...ids })).toBe(link(2));
    expect(linkToCopy({ turns, readingItem: 'a3-x', ...ids })).toBe(link(4));
    const onlyLater = buildTurns(entries.slice(2), []);
    expect(linkToCopy({ turns: onlyLater, readingItem: 'c1', ...ids })).toBe(link(4));
  });

  it('is false for an empty window and never throws', () => {
    expect(canCopy([], ids)).toBe(false);
    expect(linkToCopy({ turns: [], readingItem: null, ...ids })).toBeNull();
    const turns = buildTurns([withUuid(e.user('q', 1, 'Hi'), uuid(1))], []);
    expect(canCopy(turns, { ...ids, agent: 'Not An Agent' })).toBe(false);
    expect(linkToCopy({ turns, readingItem: 'q', ...ids, ref: '' })).toBeNull();
  });
});
