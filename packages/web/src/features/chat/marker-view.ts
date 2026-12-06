import type { TranscriptEvent } from '@puddle/shared';
import type { ChatItem, ChatTurn } from './state/turns';

/**
 * What the chat's markers say (chat-mode C12, roadmap 3.4). Pure, so the
 * wording is tested without a DOM. A marker is a placement event Puddle
 * recorded (a native switch, an account switch, a resume) or a compaction the
 * transcript holds. Accounts are named by their labels only, never by id or
 * email, and a deleted account by a fixed phrase.
 */

/** Which glyph a marker shows. `Markers.tsx` maps these to icons. */
export type MarkerGlyph =
  'clear' | 'resume' | 'fork' | 'switch' | 'account' | 'resumed' | 'compaction' | 'summary';

export interface MarkerView {
  glyph: MarkerGlyph;
  text: string;
  /** When it happened, for the tooltip, or null when the transcript gave no time. */
  at: string | null;
}

const causeText = (cause: 'clear' | 'resume' | 'fork' | null) =>
  cause === null ? '' : ` after /${cause}`;

/** One line for a placement event. */
export function eventText(event: TranscriptEvent): string {
  switch (event.marker) {
    case 'switched_from':
      return `Continued from an earlier conversation${causeText(event.cause)}`;
    case 'switched_to':
      return `Continued in a new conversation${causeText(event.cause)}`;
    case 'account_switch': {
      // Both sides deleted says only that it moved, since two identical phrases name nothing.
      if (event.from === null && event.to === null) return 'Moved to another account';
      const from = event.from ?? 'another account';
      const to = event.to ?? 'another account';
      return `Moved from ${from} to ${to}`;
    }
    case 'resumed':
      return 'Resumed';
  }
}

function eventGlyph(event: TranscriptEvent): MarkerGlyph {
  switch (event.marker) {
    case 'switched_from':
    case 'switched_to':
      return event.cause ?? 'switch';
    case 'account_switch':
      return 'account';
    case 'resumed':
      return 'resumed';
  }
}

/**
 * How a divider item shows: a placement event or a compaction. Null for any
 * other item, which keeps its ordinary line.
 */
export function markerView(item: ChatItem): MarkerView | null {
  if (item.kind === 'event')
    return { glyph: eventGlyph(item.event), text: eventText(item.event), at: item.event.at };
  if (item.kind === 'marker' && item.entry.marker === 'compaction')
    return { glyph: 'compaction', text: 'Conversation compacted', at: item.entry.at };
  if (item.kind === 'marker' && item.entry.marker === 'compact_summary')
    return {
      glyph: 'summary',
      text: 'Summary of the earlier conversation',
      at: item.entry.at,
    };
  return null;
}

/** Whether a turn is a divider whose items all show as markers. */
export function isMarkerTurn(turn: ChatTurn): boolean {
  return turn.role === 'divider' && turn.items.every((item) => markerView(item) !== null);
}

/** At most this many conflict copy labels are named, as on a page. */
const COPY_NAMES = 8;

/**
 * The note that copies of the conversation from before its accounts shared
 * one store are kept beside it (`conflict_copies`), or null when there are
 * none. They are never opened, so the note only names them.
 */
export function conflictCopiesNote(copies: readonly string[], truncated: boolean): string | null {
  if (copies.length === 0 && !truncated) return null;
  const names = copies.slice(0, COPY_NAMES).join(', ');
  const more = truncated || copies.length > COPY_NAMES;
  if (!names) return 'Earlier copies of this conversation are kept beside it.';
  const list = more ? `${names} and more` : names;
  return copies.length === 1 && !more
    ? `An earlier copy of this conversation is kept beside it: ${list}.`
    : `Earlier copies of this conversation are kept beside it: ${list}.`;
}

/**
 * The tooltip time of a marker in the reader's own locale, or null. `at` is
 * an ISO time from the transcript or the audit trail.
 */
export function markerTitle(view: MarkerView): string | null {
  if (view.at === null) return null;
  const time = Date.parse(view.at);
  if (Number.isNaN(time)) return null;
  return new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
