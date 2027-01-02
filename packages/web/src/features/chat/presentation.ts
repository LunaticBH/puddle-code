import type { TranscriptMessagePart } from '@puddle/shared';
import { CHAT_STORE_MESSAGES, type ChatStoreSnapshot } from './state/chat-store';
import type { ChatItem } from './state/turns';
import { eventText } from './marker-view';

/**
 * What the chat says in words (chat-mode C9, SPEC §8). Pure, so the wording is
 * tested without a DOM. Every line is fixed text or text from the transcript
 * itself, never a server error message.
 */

export const CHAT_PANE_TEXT = Object.freeze({
  loading: 'Loading the conversation…',
  pending: 'The conversation is still loading. The terminal holds all of it.',
  empty: 'No messages yet. The terminal shows everything Claude does.',
  cut: 'Shown in part. The terminal holds all of it.',
  /** The cut note where no terminal is offered: a read-only conversation (memory and history M10b). */
  cutHere: 'Shown in part.',
  earlier: 'Show earlier messages',
  loadingEarlier: 'Loading earlier messages…',
  newer: 'Show newer messages',
  latest: 'Latest',
  latestLabel: 'Go to the newest message',
});

/** At most this many items fade in at once (C15). */
export const FADE_ITEM_LIMIT = 24;

/**
 * The items that fade in as they arrive (C15, 120 ms): those added after the
 * last item shown before, in the same window. The first window, a replaced
 * window (a reload, a restore, "Latest"), an older page above and trimming
 * fade nothing, so only live replies and newer pages move.
 */
export function enteringItems(
  previous: { generation: number; items: readonly string[] } | null,
  generation: number,
  items: readonly string[],
): string[] {
  if (previous === null || previous.generation !== generation) return [];
  const last = previous.items.at(-1);
  if (last === undefined) return [];
  const from = items.lastIndexOf(last);
  if (from === -1) return [];
  const seen = new Set(previous.items);
  return items
    .slice(from + 1)
    .filter((id) => !seen.has(id))
    .slice(0, FADE_ITEM_LIMIT);
}

/**
 * Whether the pane offers "Show newer messages": shown messages stop short of
 * the end because the newest side was trimmed while reading older ones.
 */
export function showsNewer(snapshot: ChatStoreSnapshot): boolean {
  return snapshot.status === 'ready' && snapshot.entries.length > 0 && !snapshot.atEnd;
}

/**
 * The one line the pane shows in place of the conversation, or null when it
 * shows messages. A failed later pull keeps the shown messages, and its
 * wording shows beneath them.
 */
export function chatPaneNotice(snapshot: ChatStoreSnapshot): string | null {
  switch (snapshot.status) {
    case 'idle':
    case 'loading':
      return CHAT_PANE_TEXT.loading;
    case 'pending':
      return snapshot.entries.length > 0 ? null : CHAT_PANE_TEXT.pending;
    case 'unavailable':
    case 'error':
      return snapshot.error ?? CHAT_STORE_MESSAGES.loadFailed;
    case 'ready':
      return snapshot.entries.length > 0 ? null : CHAT_PANE_TEXT.empty;
  }
}

export type MessageSegment =
  | { kind: 'text'; text: string; cut: boolean }
  | { kind: 'thinking'; text: string | null; cut: boolean }
  | { kind: 'image'; media_type: string | null };

/**
 * A message's parts in order. Adjacent text parts (the blocks of one response
 * that the turns joined) become one Markdown source, so a list or a table
 * split across blocks still renders whole. Joined text counts as cut when any
 * of its parts was cut.
 */
export function messageSegments(parts: readonly TranscriptMessagePart[]): MessageSegment[] {
  const segments: MessageSegment[] = [];
  for (const part of parts) {
    const last = segments.at(-1);
    if (part.type === 'text') {
      if (last?.kind === 'text') {
        last.text = `${last.text}\n\n${part.text}`;
        last.cut ||= part.cut;
      } else segments.push({ kind: 'text', text: part.text, cut: part.cut });
    } else if (part.type === 'thinking')
      segments.push({ kind: 'thinking', text: part.text, cut: part.cut });
    else segments.push({ kind: 'image', media_type: part.media_type });
  }
  return segments;
}

const MAX_TOOL_NAMES = 3;

function namesList(names: readonly string[]): string {
  if (names.length <= MAX_TOOL_NAMES) return names.join(', ');
  return `${names.slice(0, MAX_TOOL_NAMES).join(', ')} and ${names.length - MAX_TOOL_NAMES} more`;
}

const firstLine = (value: string) => value.split('\n', 1)[0]!.trim();

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/**
 * One line of secondary text for an item that is not prose: tool activity,
 * commands, markers, errors, notices, placement events and records the chat
 * cannot show. It is the closed line of their disclosure (C13), or all they
 * show when there is nothing more, so nothing disappears without a trace.
 * Tool activity's closed line is `activityHeadline` in `tool-summary.ts`.
 *
 * `terminal` false words a record the view cannot show without pointing at a
 * terminal the view does not have (memory and history M10b).
 */
export function secondaryLine(item: ChatItem, terminal = true): string {
  switch (item.kind) {
    case 'message':
      return item.role === 'user' ? 'You' : 'Claude';
    case 'activity': {
      const names: string[] = [];
      const running: string[] = [];
      for (const tool of item.tools) {
        const name = tool.call?.name ?? 'a tool';
        if (!names.includes(name)) names.push(name);
        if (tool.call && tool.result === null && !tool.stopped && !running.includes(name))
          running.push(name);
      }
      const used = `Used ${namesList(names)}`;
      return running.length > 0 ? `${used}. Running ${namesList(running)}` : used;
    }
    case 'command': {
      const name = item.name ?? 'Command output';
      return item.args ? `${name} ${firstLine(item.args)}` : name;
    }
    case 'marker':
      switch (item.entry.marker) {
        case 'compaction':
          return 'Conversation compacted';
        case 'compact_summary':
          return 'Summary of the earlier conversation';
        case 'interrupted':
          return 'Interrupted';
        case 'switched_from':
          return 'Continued from an earlier conversation';
        case 'switched_to':
          return 'Continued in a new conversation';
        case 'account_switch':
          return 'Continued on another account';
        case 'resumed':
          return 'Resumed';
        case 'conflict_copy':
          return 'An earlier copy of this conversation was kept';
      }
      return 'Marker';
    case 'error': {
      // A limit on one model says which (fork 81, K19).
      if (item.entry.error === 'rate_limit')
        return item.entry.limit_model === undefined
          ? 'Usage limit reached'
          : `${item.entry.limit_model} limit reached`;
      const head = item.entry.message_head ? firstLine(item.entry.message_head) : '';
      if (head) return head;
      return item.entry.error === 'authentication_failed' ? 'Not logged in' : 'Claude hit an error';
    }
    case 'notice':
      return firstLine(item.entry.text_head) || (item.entry.notice === 'task' ? 'Task' : 'Queued');
    case 'recap':
      // The whole recap, as one line that wraps (R4). A cut one ends in "…".
      return `Recap: ${item.entry.text.trim().replace(/\s+/g, ' ')}${item.entry.cut ? '…' : ''}`;
    case 'unknown':
      return terminal
        ? `${item.count} ${item.type} ${plural(item.count, 'record', 'records')} not shown. The terminal holds ${plural(item.count, 'it', 'them')}.`
        : `${item.count} ${item.type} ${plural(item.count, 'record', 'records')} not shown.`;
    case 'oversized': {
      const size = `A record of ${(item.entry.bytes / (1024 * 1024)).toFixed(1)} MiB is too large to show.`;
      return terminal ? `${size} The terminal holds it.` : size;
    }
    case 'event':
      return eventText(item.event);
  }
}
