import type { TranscriptEvent } from '@puddle/shared';
import type { ChatItem, ChatTurn } from './state/turns';
import { moveMarkerText, type MoveSwitchPairs } from '../peers/peer-view';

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
  /** More for the tooltip: the continue message a switch (fork 77) or a Resume (fork 78) sent. */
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
    // Peer starts (fork 108, X12), sent only to a page that asks with `peers=1`.
    case 'peer_started': {
      const on = [event.provider, event.account].filter((part) => part !== null).join(', ');
      return `Started ${event.title ?? 'a chat'}${on === '' ? '' : ` on ${on}`}`;
    }
    case 'peer_started_by':
      return `Started by ${event.caller_title ?? 'another chat'}`;
    // A move (fork 117, X16), sent only to a page that asks with `peers=2`.
    // Its wording is X22's (`peers/peer-view.ts`). With no chat around it
    // the line names only the target. `PeerMoveMarker` adds the source.
    case 'peer_move':
      return moveMarkerText(event, { source: null, current: true });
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
      // A switch (fork 77) or a Resume (fork 78) that sent a continue message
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
 * The tooltip line of a switch that sent its continue message (fork 77): the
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

/**
 * The placement events the chat draws (X54): all of them but the account
 * switches a finished continue draws as its own line (`moveSwitchPairs`).
 * The turns are built from these, so a paired switch never folds the moved
 * chat's first message, which stays a message. The same array comes back
 * when nothing is paired, so memoised readers keep it.
 */
export function drawnEvents(
  events: readonly TranscriptEvent[],
  pairs: MoveSwitchPairs,
): readonly TranscriptEvent[] {
  if (pairs.hidden.size === 0) return events;
  return events.filter((event) => !pairs.hidden.has(event.id));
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
