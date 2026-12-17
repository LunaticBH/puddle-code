import { describe, expect, it } from 'vitest';
import { sha256Hex, type TranscriptEvent } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../../src/dev/preview/chat';
import { buildTurns } from '../../../src/features/chat/state/turns';
import { revealedItem, shownPlan } from '../../../src/features/chat/reveal/item';

/** The item that holds a revealed entry, and what a shown reveal does (memory and history M10a). */

const PROMPT = 'Continue.';
const turns = buildTurns(
  [
    e.user('u1', 1, 'Question'),
    e.thinking('t1', 2, 'Ponder', 'm1'),
    e.assistant('a1', 3, 'First part', 'm1'),
    e.assistant('a1b', 4, 'Second part', 'm1'),
    e.toolCall('call', 5, 'tool-1', 'Read', 'README.md', 'm1'),
    e.toolResult('result', 6, 'tool-1', 'text'),
    e.command('cmd', 7, '/cost', null),
    e.command('cmd-out', 8, null, null, 'Total cost'),
    e.unknown('x1', 9, 'mystery'),
    e.unknown('x2', 10, 'mystery'),
    e.marker('mark', 11, 'interrupted'),
    e.error('err', 12),
    e.notice('note', 13, 'task', 'A task finished'),
    e.oversized('big', 14),
    e.user('folded', 16, PROMPT),
  ],
  [
    {
      id: 7,
      at: fixtureAt(15.5),
      marker: 'account_switch',
      from: 'work',
      to: 'home',
      continue_sha256: sha256Hex(PROMPT),
    } as TranscriptEvent,
  ],
);

describe('revealed item', () => {
  it('finds the item that holds an entry, for every item kind', () => {
    const found = (entry: string) => {
      const item = revealedItem(turns, entry);
      return item ? `${item.kind}:${item.id}` : null;
    };
    expect(found('u1')).toBe('message:u1');
    expect(found('t1')).toBe('message:t1');
    expect(found('a1b')).toBe('message:t1');
    expect(found('call')).toBe('activity:call');
    expect(found('result')).toBe('activity:call');
    expect(found('cmd')).toBe('command:cmd');
    expect(found('cmd-out')).toBe('command:cmd');
    expect(found('x2')).toBe('unknown:x1');
    expect(found('mark')).toBe('marker:mark');
    expect(found('err')).toBe('error:err');
    expect(found('note')).toBe('notice:note');
    expect(found('big')).toBe('oversized:big');
    expect(found('folded')).toBe('event:e7');
  });

  it('finds nothing for an entry no item holds', () => {
    expect(revealedItem(turns, 'absent')).toBeNull();
    expect(revealedItem([], 'u1')).toBeNull();
  });
});

describe('shown plan', () => {
  it('scrolls, highlights and announces a found item, with no line', () => {
    const item = revealedItem(turns, 'u1');
    expect(shownPlan(item)).toEqual({
      line: null,
      scroll: true,
      highlight: true,
      announce: true,
      following: false,
      scrolledAway: true,
      hold: true,
    });
  });

  it('gives the failed line key for no item: no scroll, highlight or announcement, Latest offered', () => {
    const plan = shownPlan(null);
    expect(plan).toEqual({
      line: 'failed',
      scroll: false,
      highlight: false,
      announce: false,
      following: false,
      scrolledAway: true,
      hold: true,
    });
    // A key, never text.
    expect(plan.line).not.toMatch(/\s/);
  });

  it('claims nothing for an item the pane could not scroll to (a pane with no height)', () => {
    const item = revealedItem(turns, 'u1');
    expect(item).not.toBeNull();
    // The message is not on screen, so "Showing the requested message." is never said.
    expect(shownPlan(item, false)).toEqual(shownPlan(null));
    expect(shownPlan(item, true)).toEqual(shownPlan(item));
  });
});
