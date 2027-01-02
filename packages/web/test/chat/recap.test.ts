import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  sha256Hex,
  transcriptEntrySchema,
  type TranscriptEntry,
  type TranscriptEvent,
} from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import { secondaryLine } from '../../src/features/chat/presentation';
import { revealedItem } from '../../src/features/chat/reveal/item';
import { SecondaryItem } from '../../src/features/chat/SecondaryItem';
import { buildTurns, type ChatItem } from '../../src/features/chat/state/turns';
import { itemCursors } from '../../src/features/chat/view-state';

/**
 * Finding R4 (2026-12-29): after a switch the chat said "1 system:away_summary
 * record not shown. The terminal holds it." The daemon now projects Claude
 * Code's recap as a `recap` entry (fork 119). The chat draws it as a quiet note
 * with its text at its own place, and never as a message. Every text here is
 * made up.
 */

const RECAP =
  'Synthetic recap: two of the four files are written, the third waits on a fact from the second file, and the last one needs the word the owner gave.';

type Recap = Extract<TranscriptEntry, { kind: 'recap' }>;
const recap = (id: string, line: number, text = RECAP, cut = false): Recap =>
  transcriptEntrySchema.parse({
    id,
    cursor: `l${line}`,
    uuid: id,
    parent: null,
    at: fixtureAt(line),
    version: '2.1.303',
    branch: false,
    kind: 'recap',
    text,
    cut,
  }) as Recap;

type Secondary = Exclude<ChatItem, { kind: 'message' }>;
const render = (item: Secondary) => renderToStaticMarkup(createElement(SecondaryItem, { item }));

const PROMPT = 'Continue.';
const switchEvent: TranscriptEvent = {
  id: 7,
  at: fixtureAt(2.5),
  marker: 'account_switch',
  from: 'a',
  to: 'b',
  continue_sha256: sha256Hex(PROMPT),
};

describe('the recap note', () => {
  it('stands at its own place in the turn, and no row says a record is not shown', () => {
    const turns = buildTurns([
      e.user('u1', 1, 'Fix the build'),
      e.assistant('a1', 2, 'Working on it', 'm1'),
      recap('r1', 3),
      e.assistant('a2', 4, 'Picking up again.', 'm2'),
    ]);
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant']);
    const items = turns[1]!.items;
    expect(items.map((item) => [item.kind, item.id])).toEqual([
      ['message', 'a1'],
      ['recap', 'r1'],
      ['message', 'a2'],
    ]);
    const lines = items.map((item) => secondaryLine(item));
    expect(lines.some((line) => line.includes('not shown'))).toBe(false);
    expect(secondaryLine(items[1]!)).toBe(`Recap: ${RECAP}`);
  });

  it('draws as a muted wrapping line with its whole text, no box and no border', () => {
    const [turn] = buildTurns([recap('r1', 3)]);
    const html = render(turn!.items[0] as Secondary);
    expect(html).toContain(`Recap: ${RECAP}`);
    expect(html).toContain('data-chat-item-kind="recap"');
    expect(html).toContain('chat-secondary');
    expect(html).not.toContain('truncate');
    expect(html).not.toMatch(/\bborder\b|\bborder-|<details/);
  });

  it('says when the daemon cut it', () => {
    const [turn] = buildTurns([recap('r1', 3, 'A recap cut here', true)]);
    expect(secondaryLine(turn!.items[0]!)).toBe('Recap: A recap cut here…');
  });

  it('is never the owner or a reply: the continue message still folds into the marker across it', () => {
    const turns = buildTurns(
      [
        e.user('u1', 1, 'Fix the build'),
        e.assistant('a1', 2, 'Working on it', 'm1'),
        recap('r1', 3),
        e.user('u2', 4, PROMPT),
        e.assistant('a2', 5, 'Picking up where I stopped.', 'm2'),
      ],
      [switchEvent],
    );
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'divider', 'assistant']);
    const marker = turns[2]!.items[0] as Extract<ChatItem, { kind: 'event' }>;
    expect(marker.folded?.id).toBe('u2');
    expect(turns[3]!.items.map((item) => item.kind)).toEqual(['recap', 'message']);
    // No "You" turn: the recap opened Claude's side, as a notice does.
    expect(turns.filter((turn) => turn.role === 'user')).toHaveLength(1);
  });

  it('keeps its line cursor for the saved place and a reveal', () => {
    const turns = buildTurns([recap('r1', 3)]);
    expect(itemCursors(turns).get('r1')).toBe('l3');
    expect(revealedItem(turns, 'r1')?.kind).toBe('recap');
  });

  it('still says a record is not shown when an older daemon sends it as unknown', () => {
    const turns = buildTurns([e.unknown('x1', 3, 'system:away_summary')]);
    expect(secondaryLine(turns[0]!.items[0]!)).toBe(
      '1 system:away_summary record not shown. The terminal holds it.',
    );
  });
});
