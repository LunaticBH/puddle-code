import type { TranscriptMessagePart } from '@puddle/shared';
import { CHAT_STORE_MESSAGES, type ChatStoreSnapshot } from './state/chat-store';
import type { ChatItem } from './state/turns';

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
  earlier: 'Show earlier messages',
  loadingEarlier: 'Loading earlier messages…',
  newer: 'Show newer messages',
});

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
  | { kind: 'thinking'; text: string | null }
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
    } else if (part.type === 'thinking') segments.push({ kind: 'thinking', text: part.text });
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

function switchCause(cause: 'clear' | 'resume' | 'fork' | null): string {
  return cause === null ? '' : ` after /${cause}`;
}

/**
 * One line of secondary text for an item that is not prose: tool activity,
 * commands, markers, errors, notices, placement events and records the chat
 * cannot show. Until C13 gives them disclosures this line is all they show,
 * so nothing in the conversation disappears without a trace.
 */
export function secondaryLine(item: ChatItem): string {
  switch (item.kind) {
    case 'message':
      return item.role === 'user' ? 'You' : 'Claude';
    case 'activity': {
      const names: string[] = [];
      const running: string[] = [];
      for (const tool of item.tools) {
        const name = tool.call?.name ?? 'a tool';
        if (!names.includes(name)) names.push(name);
        if (tool.call && tool.result === null && !running.includes(name)) running.push(name);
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
      if (item.entry.error === 'rate_limit') return 'Usage limit reached';
      const head = item.entry.message_head ? firstLine(item.entry.message_head) : '';
      if (head) return head;
      return item.entry.error === 'authentication_failed' ? 'Not logged in' : 'Claude hit an error';
    }
    case 'notice':
      return firstLine(item.entry.text_head) || (item.entry.notice === 'task' ? 'Task' : 'Queued');
    case 'unknown':
      return `${item.count} ${item.type} ${plural(item.count, 'record', 'records')} not shown. The terminal holds ${plural(item.count, 'it', 'them')}.`;
    case 'oversized':
      return `A record of ${(item.entry.bytes / (1024 * 1024)).toFixed(1)} MiB is too large to show. The terminal holds it.`;
    case 'event': {
      const event = item.event;
      switch (event.marker) {
        case 'switched_from':
          return `Continued from an earlier conversation${switchCause(event.cause)}`;
        case 'switched_to':
          return `Continued in a new conversation${switchCause(event.cause)}`;
        case 'account_switch':
          return `Continued on ${event.to ?? 'another account'}`;
        case 'resumed':
          return 'Resumed';
      }
    }
  }
}
