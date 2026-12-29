import { describe, expect, it } from 'vitest';
import { sha256Hex, type TranscriptEntry, type TranscriptEvent } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import { moveSwitchPairs } from '../../src/features/peers/peer-view';
import {
  conflictCopiesNote,
  drawnEvents,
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
  it('says a continue stops the chat, and names a hand over and its end (X16, wording X22)', () => {
    const move = {
      marker: 'peer_move',
      move_id: '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a10',
      stops_source: true,
      account: 'Home',
      error: null,
      new_chat_title: null,
    } as const;
    expect(eventText(event({ ...move, move_kind: 'continue', status: 'pending' }))).toBe(
      'Moving to Home after this turn. This chat stops here and goes on there',
    );
    expect(
      eventText(event({ ...move, move_kind: 'hand_over', status: 'pending', stops_source: false })),
    ).toBe('Handing over to Home after this turn. This chat goes on too');
    expect(
      eventText(event({ ...move, move_kind: 'hand_over', status: 'done', new_chat_title: 'Next' })),
    ).toBe('Handed over to Next on Home');
    expect(
      eventText(
        event({ ...move, move_kind: 'hand_over', status: 'cancelled', account: null, error: 'x' }),
      ),
    ).toBe('The move to another account was cancelled');
  });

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

/**
 * K17: after an automatic switch the marker read "Moved from a to b" for
 * about 5 s, then "Continued on b" once the continue message reached the
 * transcript. The K17 review: wording the line from the event's digest only
 * moved the change, since a failed switch (K4) drops the digest from the same
 * event afterwards. The line now says only what no later event revokes, the
 * move, and folding the message in only adds the tooltip.
 */
describe('the account marker at first paint', () => {
  const PROMPT = 'Continue.';
  const move = (fields: Partial<Extract<TranscriptEvent, { marker: 'account_switch' }>> = {}) =>
    ({
      id: 7,
      at: fixtureAt(2.5),
      marker: 'account_switch',
      from: 'Work',
      to: 'Home',
      continue_sha256: sha256Hex(PROMPT),
      ...fields,
    }) as TranscriptEvent;
  const before = [e.user('u1', 1, 'Fix the build'), e.assistant('a1', 2, 'Working', 'm1')];
  const message = e.user('u2', 3, PROMPT);
  const reply = e.assistant('a2', 4, 'Picking up where I stopped.', 'm2');
  /** The marker's view and the pane's ordinary line, as one render shows them. */
  const marker = (entries: TranscriptEntry[], events: TranscriptEvent[]) => {
    const divider = buildTurns(entries, events).find((turn) => turn.role === 'divider')!;
    const item = divider.items[0]!;
    return { ...markerView(item)!, line: secondaryLine(item) };
  };

  it('reads "Moved" from its first paint when the switch sent a message', () => {
    // Each render the chat makes as the move happens live, then a reload.
    const renders = [
      marker(before, [move()]),
      marker([...before, message], [move()]),
      marker([...before, message, reply], [move()]),
    ];
    for (const view of renders) {
      expect(view.text).toBe('Moved from Work to Home');
      expect(view.line).toBe('Moved from Work to Home');
      expect(view.glyph).toBe('account');
    }
    // The tooltip quotes the message once it is in the transcript.
    expect(renders.map((view) => view.detail)).toEqual([
      undefined,
      'Puddle sent “Continue.”',
      'Puddle sent “Continue.”',
    ]);
    // A message seen before its event: the marker's first paint is still final.
    expect(buildTurns([...before, message], []).some((turn) => turn.role === 'divider')).toBe(
      false,
    );
    expect(marker([...before, message], [move()]).text).toBe('Moved from Work to Home');
  });

  it('keeps its line when the next message is not the one the switch sent', () => {
    // The owner typed first, or Claude Code wrote the message differently.
    const typed = e.user('u2', 3, 'Something else');
    expect(marker([...before, typed], [move()]).text).toBe('Moved from Work to Home');
    expect(marker([...before, typed], [move()]).detail).toBeUndefined();
    expect(marker(before, [move({ from: null, to: null })]).text).toBe('Moved to another account');
  });

  // K17 review: the switch failed after the marker's first paint. The page
  // pulls the same event again without its digest (K4), so the message no
  // longer folds and shows as sent. The line stays as it first read.
  it('keeps its line when a failed switch drops the digest from the same event', () => {
    const failed = move({ continue_sha256: undefined });
    expect(failed.id).toBe(move().id);
    const renders = [
      marker(before, [move()]),
      marker(before, [failed]),
      marker([...before, message], [move()]),
      marker([...before, message], [failed]),
      marker([...before, message, reply], [move()]),
      marker([...before, message, reply], [failed]),
    ];
    expect(new Set(renders.map((view) => view.text))).toEqual(new Set(['Moved from Work to Home']));
    expect(new Set(renders.map((view) => view.line))).toEqual(new Set(['Moved from Work to Home']));
    // Only the tooltip says whether the message folded in.
    expect(renders.map((view) => view.detail)).toEqual([
      undefined,
      undefined,
      'Puddle sent “Continue.”',
      undefined,
      'Puddle sent “Continue.”',
      undefined,
    ]);
    const gone = { from: null, to: null };
    expect(marker(before, [move(gone)]).text).toBe('Moved to another account');
    expect(marker(before, [move({ ...gone, continue_sha256: undefined })]).text).toBe(
      'Moved to another account',
    );
  });

  // X54: real run 7 drew two moved lines for one continue a chat asked for
  // itself. Its account line is not drawn, and the moved chat's first message
  // stays a message, whether its move marker came before or after it.
  it('draws one moved line for a continue a chat asked for, and keeps its first message', () => {
    const NOTE = '[Puddle] This chat moved itself. The note it left for itself follows. Go on.';
    const base = {
      marker: 'peer_move',
      move_id: '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a10',
      move_kind: 'continue',
      stops_source: true,
      account: 'Home',
      error: null,
      new_chat_title: null,
    } as const;
    const asked = { ...base, id: 6, at: fixtureAt(1.5), status: 'pending' } as const;
    const switched = move({ continue_sha256: sha256Hex(NOTE) });
    const bubble = e.user('u2', 3, NOTE);
    for (const doneAt of [2.75, 3.5]) {
      const done = { ...base, id: 8, at: fixtureAt(doneAt), status: 'done' } as const;
      const events = [asked, switched, done];
      const turns = buildTurns(
        [...before, bubble, reply],
        drawnEvents(events, moveSwitchPairs(events)),
      );
      const lines = turns
        .filter((turn) => turn.role === 'divider')
        .flatMap((turn) =>
          turn.items.map((item) =>
            item.kind === 'event' && item.event.marker === 'peer_move'
              ? `${item.event.marker} ${item.event.status}`
              : markerView(item)!.text,
          ),
        );
      // The asked marker and the move's own line, which `PeerMoveMarker`
      // draws with both accounts. No account line.
      expect(lines).toEqual(['peer_move pending', 'peer_move done']);
      expect(
        turns.some((turn) => turn.role === 'user' && turn.items.some((item) => item.id === 'u2')),
      ).toBe(true);
    }
    // With no move, the switch draws as before.
    expect(drawnEvents([switched], moveSwitchPairs([switched]))).toEqual([switched]);
  });

  it('reads "Moved" from its first paint, and after, when the switch sent nothing', () => {
    const plain = move({ continue_sha256: undefined });
    const renders = [
      marker(before, [plain]),
      marker([...before, message], [plain]),
      marker([...before, message, reply], [plain]),
    ];
    for (const view of renders) {
      expect(view.text).toBe('Moved from Work to Home');
      expect(view.line).toBe('Moved from Work to Home');
      expect(view.detail).toBeUndefined();
    }
  });
});
