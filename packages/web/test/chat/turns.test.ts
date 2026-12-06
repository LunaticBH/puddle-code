import { describe, expect, it } from 'vitest';
import type { TranscriptEntry, TranscriptEvent } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import { buildTurns, type ChatItem, type ChatTurn } from '../../src/features/chat/state/turns';

const kinds = (turn: ChatTurn | undefined) => turn?.items.map((item) => item.kind);
const only = <K extends ChatItem['kind']>(item: ChatItem | undefined, kind: K) => {
  expect(item?.kind).toBe(kind);
  return item as Extract<ChatItem, { kind: K }>;
};

describe('chat turns', () => {
  it('starts a turn at each user message and keeps the assistant reply in one turn', () => {
    const turns = buildTurns([
      e.user('u1', 0, 'Hello'),
      e.assistant('a1', 1, 'Hi', 'm1'),
      e.user('u2', 2, 'Again'),
      e.assistant('a2', 3, 'Once more', 'm2'),
    ]);
    expect(turns.map((turn) => [turn.role, turn.id])).toEqual([
      ['user', 'u1'],
      ['assistant', 'a1'],
      ['user', 'u2'],
      ['assistant', 'a2'],
    ]);
  });

  it('joins the blocks of one message_id into one message', () => {
    const turns = buildTurns([
      e.user('u1', 0, 'Question'),
      e.thinking('t1', 1, 'Ponder', 'm1'),
      e.assistant('a1', 2, 'First part', 'm1'),
      e.assistant('a2', 3, 'Second part', 'm1'),
      e.assistant('b1', 4, 'Another response', 'm2'),
    ]);
    expect(turns).toHaveLength(2);
    const [joined, other] = turns[1]!.items;
    const message = only(joined, 'message');
    expect(message.message_id).toBe('m1');
    expect(message.parts.map((part) => part.type)).toEqual(['thinking', 'text', 'text']);
    expect(message.entries.map((entry) => entry.id)).toEqual(['t1', 'a1', 'a2']);
    expect(only(other, 'message').message_id).toBe('m2');
  });

  it('never joins messages without a message_id', () => {
    const turns = buildTurns([
      e.assistant('a1', 0, 'One', 'm1', { message_id: null }),
      e.assistant('a2', 1, 'Two', 'm1', { message_id: null }),
    ]);
    expect(kinds(turns[0])).toEqual(['message', 'message']);
  });

  it('puts a result beside its call in an earlier group without leaving an empty group', () => {
    const turns = buildTurns([
      e.user('u1', 0, 'Look'),
      e.toolCall('c1', 1, 'tool-1', 'Read', 'a.ts', 'm1'),
      e.assistant('a1', 2, 'While that runs.', 'm1'),
      e.toolResult('r1', 3, 'tool-1', 'a'),
    ]);
    const items = turns[1]!.items;
    expect(items.map((item) => item.kind)).toEqual(['activity', 'message']);
    for (const item of items) if (item.kind === 'activity') expect(item.tools).not.toHaveLength(0);
    const [tool] = only(items[0], 'activity').tools;
    expect(tool?.result?.id).toBe('r1');
  });

  it('folds parallel tool calls and their results into one activity group', () => {
    const turns = buildTurns([
      e.user('u1', 0, 'Look around'),
      e.assistant('a1', 1, 'Reading three files.', 'm1'),
      e.toolCall('c1', 2, 'tool-1', 'Read', 'a.ts', 'm1'),
      e.toolCall('c2', 3, 'tool-2', 'Read', 'b.ts', 'm1'),
      e.toolResult('r1', 4, 'tool-1', 'a'),
      e.toolCall('c3', 5, 'tool-3', 'Read', 'c.ts', 'm1'),
      e.toolResult('r3', 6, 'tool-3', 'c'),
      e.toolResult('r2', 7, 'tool-2', 'b'),
      e.assistant('a2', 8, 'Done.', 'm2'),
    ]);
    expect(turns).toHaveLength(2);
    expect(kinds(turns[1])).toEqual(['message', 'activity', 'message']);
    const group = only(turns[1]!.items[1], 'activity');
    expect(group.tools.map((tool) => [tool.call?.id, tool.result?.id])).toEqual([
      ['c1', 'r1'],
      ['c2', 'r2'],
      ['c3', 'r3'],
    ]);
  });

  it('keeps a result whose call is not in the window, and fills a subagent id from its result', () => {
    const turns = buildTurns([
      e.toolResult('r0', 0, 'tool-0', 'from an older page'),
      e.toolCall('c1', 1, 'tool-1', 'Agent', 'Explore', 'm1', { subagent: { agent_id: null } }),
      e.toolResult('r1', 2, 'tool-1', 'done', { agent_id: 'abc123' }),
    ]);
    const group = only(turns[0]!.items[0], 'activity');
    expect(group.tools.map((tool) => [tool.call?.id ?? null, tool.result?.id])).toEqual([
      [null, 'r0'],
      ['c1', 'r1'],
    ]);
    expect(group.tools[1]!.agent_id).toBe('abc123');
  });

  it('joins a command with its output, which arrives as a separate record', () => {
    const turns = buildTurns([
      e.command('c1', 0, '/cost', null),
      e.notice('n1', 1, 'task', 'unrelated'),
      e.command('c1-out', 2, null, null, 'Total: none'),
      e.command('c2-out', 3, null, null, 'Orphan output'),
    ]);
    expect(turns[0]!.role).toBe('user');
    const command = only(turns[0]!.items[0], 'command');
    expect(command.name).toBe('/cost');
    expect(command.output_head).toBe('Total: none');
    expect(command.entries.map((entry) => entry.id)).toEqual(['c1', 'c1-out']);
    expect(turns.flatMap((turn) => turn.items.map((item) => item.id))).toEqual([
      'c1',
      'n1',
      'c2-out',
    ]);
  });

  it('a compaction splits nothing above it', () => {
    const above: TranscriptEntry[] = [
      e.user('u1', 0, 'Before'),
      e.assistant('a1', 1, 'Reply', 'm1'),
      e.toolCall('c1', 2, 'tool-1', 'Bash', 'ls', 'm1'),
      e.unknown('x1', 3, 'mystery'),
    ];
    const below: TranscriptEntry[] = [
      e.marker('k1', 4, 'compaction'),
      e.marker('k2', 5, 'compact_summary', 'Summary of earlier turns'),
      e.toolResult('r1', 6, 'tool-1', 'late result'),
      e.unknown('x2', 7, 'mystery'),
      e.assistant('a2', 8, 'Continuing', 'm1'),
    ];
    const before = buildTurns(above);
    const after = buildTurns([...above, ...below]);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[before.length]!.role).toBe('divider');
    expect(kinds(after[before.length])).toEqual(['marker', 'marker']);
    expect(after[before.length + 1]!.role).toBe('assistant');
    // The late result and unknown do not reach back across the compaction.
    expect(kinds(after[before.length + 1])).toEqual(['activity', 'unknown', 'message']);
  });

  it('collapses unknowns of one type within a turn, even when not consecutive', () => {
    const turns = buildTurns([
      e.user('u1', 0, 'Go'),
      e.unknown('x1', 1, 'frame-thing'),
      e.assistant('a1', 2, 'Text', 'm1'),
      e.unknown('x2', 3, 'other-thing'),
      e.unknown('x3', 4, 'frame-thing', { bytes: 50 }),
      e.user('u2', 5, 'Next'),
      e.unknown('x4', 6, 'frame-thing'),
    ]);
    expect(kinds(turns[1])).toEqual(['unknown', 'message', 'unknown']);
    const first = only(turns[1]!.items[0], 'unknown');
    expect([first.type, first.count, first.bytes]).toEqual(['frame-thing', 2, 150]);
    expect(first.entries.map((entry) => entry.id)).toEqual(['x1', 'x3']);
    // A new turn starts its own count.
    expect(only(turns[3]!.items[0], 'unknown').count).toBe(1);
  });

  it('keeps every entry exactly once, in order', () => {
    const entries: TranscriptEntry[] = [
      e.user('u1', 0, 'Go'),
      e.thinking('t1', 1, null, 'm1'),
      e.toolCall('c1', 2, 'tool-1', 'Bash', 'ls', 'm1'),
      e.toolResult('r1', 3, 'tool-1', 'out', { interrupted: true }),
      e.marker('i1', 4, 'interrupted'),
      e.error('err1', 5),
      e.notice('n1', 6, 'queued', 'later'),
      e.oversized('o1', 7),
      e.command('c2', 8, '/compact', null),
    ];
    const seen = buildTurns(entries).flatMap((turn) =>
      turn.items.flatMap((item) => {
        switch (item.kind) {
          case 'message':
          case 'command':
          case 'unknown':
            return item.entries.map((entry) => entry.id);
          case 'activity':
            return item.tools.flatMap((tool) =>
              [tool.call?.id, tool.result?.id].filter((id): id is string => id !== undefined),
            );
          case 'event':
            return [];
          default:
            return [item.entry.id];
        }
      }),
    );
    expect(seen).toEqual(entries.map((entry) => entry.id));
  });

  it('places events by time as dividers without moving any entry', () => {
    const events: TranscriptEvent[] = [
      { id: 7, at: fixtureAt(1.5), marker: 'account_switch', from: 'work', to: 'personal' },
      { id: 9, at: fixtureAt(10), marker: 'resumed' },
    ];
    const turns = buildTurns(
      [e.user('u1', 0, 'One'), e.assistant('a1', 1, 'Two', 'm1'), e.user('u2', 2, 'Three')],
      events,
    );
    expect(turns.map((turn) => turn.id)).toEqual(['u1', 'a1', 'e7', 'u2', 'e9']);
    expect(turns[2]!.role).toBe('divider');
    expect(only(turns[2]!.items[0], 'event').event.marker).toBe('account_switch');
  });
});
