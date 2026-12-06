import { describe, expect, it } from 'vitest';
import type { TranscriptEvent } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import {
  conflictCopiesNote,
  eventText,
  isMarkerTurn,
  markerTitle,
  markerView,
} from '../../src/features/chat/marker-view';
import { secondaryLine } from '../../src/features/chat/presentation';
import { buildTurns } from '../../src/features/chat/state/turns';

const at = fixtureAt(10);
/** An event without its row number and time, member by member. */
type EventBody = TranscriptEvent extends infer E
  ? E extends TranscriptEvent
    ? Omit<E, 'id' | 'at'>
    : never
  : never;
const event = (value: EventBody, id = 1): TranscriptEvent =>
  ({ id, at, ...value }) as TranscriptEvent;

describe('chat markers', () => {
  it('names switches by their cause and accounts by their labels', () => {
    expect(eventText(event({ marker: 'switched_to', cause: 'clear' }))).toBe(
      'Continued in a new conversation after /clear',
    );
    expect(eventText(event({ marker: 'switched_from', cause: 'fork' }))).toBe(
      'Continued from an earlier conversation after /fork',
    );
    expect(eventText(event({ marker: 'switched_from', cause: null }))).toBe(
      'Continued from an earlier conversation',
    );
    expect(eventText(event({ marker: 'account_switch', from: 'Work', to: 'Home' }))).toBe(
      'Moved from Work to Home',
    );
    expect(eventText(event({ marker: 'account_switch', from: 'Work', to: null }))).toBe(
      'Moved from Work to another account',
    );
    expect(eventText(event({ marker: 'account_switch', from: null, to: 'Home' }))).toBe(
      'Moved from another account to Home',
    );
    expect(eventText(event({ marker: 'account_switch', from: null, to: null }))).toBe(
      'Moved to another account',
    );
    expect(eventText(event({ marker: 'resumed' }))).toBe('Resumed');
  });

  it('gives each divider item a glyph, a line and its time, and none to other items', () => {
    const turns = buildTurns(
      [
        e.user('u1', 1, 'Before'),
        e.assistant('a1', 2, 'Answer', 'm1'),
        e.marker('k1', 3, 'compaction'),
        e.marker('k2', 4, 'compact_summary', 'Synthetic summary'),
        e.user('u2', 20, 'After'),
      ],
      [
        event({ marker: 'switched_from', cause: 'resume' }, 1),
        event({ marker: 'account_switch', from: 'Work', to: 'Home' }, 2),
      ],
    );
    const dividers = turns.filter((turn) => turn.role === 'divider');
    expect(dividers.every(isMarkerTurn)).toBe(true);
    const views = dividers.flatMap((turn) => turn.items.map(markerView));
    expect(views.map((view) => view && [view.glyph, view.text])).toEqual([
      ['compaction', 'Conversation compacted'],
      ['summary', 'Summary of the earlier conversation'],
      ['resume', 'Continued from an earlier conversation after /resume'],
      ['account', 'Moved from Work to Home'],
    ]);
    expect(views[2]!.at).toBe(at);
    // The summary text stays out of the line until it gets a disclosure (C13).
    expect(JSON.stringify(views)).not.toContain('Synthetic summary');
    const user = turns.find((turn) => turn.role === 'user')!;
    expect(markerView(user.items[0]!)).toBeNull();
    expect(isMarkerTurn(user)).toBe(false);
    // The pane's ordinary line says the same as the marker.
    expect(secondaryLine(dividers[1]!.items[0]!)).toBe(
      'Continued from an earlier conversation after /resume',
    );
  });

  it('gives an interruption no marker of its own', () => {
    const [, turn] = buildTurns([e.user('u', 0, 'Go'), e.marker('i', 1, 'interrupted')]);
    expect(markerView(turn!.items[0]!)).toBeNull();
  });

  it('shows the time in the tooltip only when it can be read', () => {
    expect(markerTitle({ glyph: 'resumed', text: 'Resumed', at })).toMatch(/\d/);
    expect(markerTitle({ glyph: 'resumed', text: 'Resumed', at: null })).toBeNull();
    expect(markerTitle({ glyph: 'resumed', text: 'Resumed', at: 'not a time' })).toBeNull();
  });

  it('names conflict copies, at most eight, and says when more exist', () => {
    expect(conflictCopiesNote([], false)).toBeNull();
    expect(conflictCopiesNote(['work'], false)).toBe(
      'An earlier copy of this conversation is kept beside it: work.',
    );
    expect(conflictCopiesNote(['home', 'work'], false)).toBe(
      'Earlier copies of this conversation are kept beside it: home, work.',
    );
    expect(conflictCopiesNote(['work'], true)).toBe(
      'Earlier copies of this conversation are kept beside it: work and more.',
    );
    expect(conflictCopiesNote([], true)).toBe(
      'Earlier copies of this conversation are kept beside it.',
    );
    const many = Array.from({ length: 9 }, (_, index) => `copy-${index}`);
    expect(conflictCopiesNote(many, false)).toMatch(/copy-7 and more\.$/);
  });
});
