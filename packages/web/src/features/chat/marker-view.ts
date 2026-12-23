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
  /** More for the tooltip: the continue message a switch (28.67) or a Resume (28.68) sent. */
  detail?: string;
}

/** The most characters of a folded continue message the tooltip quotes. */
const FOLDED_CHARS = 120;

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
      // The line names only the move, which no later event revokes, so it
      // reads the same from its first paint (K17 review). The continue message
      // folds in only as the tooltip: the switch records its digest before the
      // target starts, and a failed switch drops it again (K4).
      // Both sides deleted says only that it moved, since two identical phrases name nothing.
      if (event.from === null && event.to === null) return 'Moved to another account';
      const from = event.from ?? 'another account';
      const to = event.to ?? 'another account';
      return `Moved from ${from} to ${to}`;
    }
    case 'resumed':
      return 'Resumed';
    // Peer starts (28.98, X12), sent only to a page that asks with `peers=1`.
    case 'peer_started': {
      const on = [event.provider, event.account].filter((part) => part !== null).join(', ');
      return `Started ${event.title ?? 'a chat'}${on === '' ? '' : ` on ${on}`}`;
    }
    case 'peer_started_by':
      return `Started by ${event.caller_title ?? 'another chat'}`;
    // A move (28.107, X16), sent only to a page that asks with `peers=2`,
    // which no page asks yet. X22 owns its final wording and its Cancel.
    case 'peer_move':
      return moveText(event);
  }
}

const MOVE_ENDED = {
  failed: 'failed',
  dropped: 'was dropped',
  cancelled: 'was cancelled',
} as const;

function moveText(event: Extract<TranscriptEvent, { marker: 'peer_move' }>): string {
  const to = event.account ?? 'another account';
  const continues = event.move_kind === 'continue';
  switch (event.status) {
    case 'pending':
    case 'running':
    case 'stopping_source':
      return continues
        ? `Moving to ${to} after this turn. This chat stops and resumes there`
        : `Handing over to ${to} after this turn${event.stops_source ? ', then this chat stops' : ''}`;
    case 'done':
      return continues
        ? `Moved to ${to}`
        : `Handed over to ${event.new_chat_title ?? 'a new chat'} on ${to}`;
    default:
      return `The move to ${to} ${MOVE_ENDED[event.status]}`;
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
    case 'peer_started':
    case 'peer_started_by':
      return 'fork';
    case 'peer_move':
      return 'account';
  }
}

/**
 * How a divider item shows: a placement event or a compaction. Null for any
 * other item, which keeps its ordinary line.
 */
export function markerView(item: ChatItem): MarkerView | null {
  if (item.kind === 'event')
    return {
      glyph: eventGlyph(item.event),
      text: eventText(item.event),
      at: item.event.at,
      // A switch (28.67) or a Resume (28.68) that sent a continue message
      // quotes it once Claude wrote it. The line itself never changes.
      ...(item.folded ? { detail: foldedDetail(item.folded) } : {}),
    };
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

/**
 * The tooltip line of a switch that sent its continue message (28.67): the
 * message as Claude received it, on one line and cut at a bound.
 */
function foldedDetail(entry: Extract<ChatItem, { kind: 'message' }>['entries'][number]): string {
  const text = entry.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const shown = text.length > FOLDED_CHARS ? `${text.slice(0, FOLDED_CHARS - 1)}…` : text;
  return `Puddle sent “${shown}”`;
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
  const time = view.at === null ? Number.NaN : Date.parse(view.at);
  const when = Number.isNaN(time)
    ? null
    : new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  if (view.detail === undefined) return when;
  return when === null ? view.detail : `${when}\n${view.detail}`;
}
