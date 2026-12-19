/**
 * An agent's context reply (memory and history M12b): the user and assistant
 * text around the message a link names, from at most two pages the caller
 * read (two transcript pages of 200 entries, or two archive pages of 40
 * messages). Pure, and bounded by those pages.
 *
 * - Only user and assistant text is shown: never tool input or output,
 *   thinking, commands, attachments or images. A message with no text left
 *   (thinking or images only, off the active branch, or an archive message
 *   with no prose) counts in `left_out` only when it lies between the first
 *   and the last message shown, so the count never names messages far away.
 * - Chat records of one assistant response (one `message_id`) are one message.
 * - The anchor is the first message at or after the link's place. `hit` marks
 *   the message the link names, when one holds it.
 * - All texts together keep to `contextTextBytes` of JSON-escaped UTF-8: each
 *   message gets an equal share of what remains, smallest first, so short ones
 *   stay whole and long ones are cut at a code point boundary, with `cut`.
 * - When unsure whether more exists, `more_before` and `more_after` are true:
 *   an agent is never told a chat ended when it may not have.
 */
import {
  AGENT_HISTORY_LIMITS,
  AGENT_HISTORY_VERSION,
  type AgentHistoryContextResponse,
  type AgentHistoryMessage,
  type HistoryArchivePage,
  type HistoryLink,
  type TranscriptEntry,
} from '@puddle/shared';
import type { TranscriptPage } from '../../sessions/transcript/pages.js';
import { agentTitle } from './search-reply.js';

type ChatLink = Extract<HistoryLink, { kind: 'chat' }>;
type ArchiveLink = Extract<HistoryLink, { kind: 'archive' }>;

/** The pages of a chat link: `earlier` before its cursor (absent when `before` is 0), `later` from it. */
export interface ChatContextPages {
  source: 'chat';
  link: ChatLink;
  title: string | null;
  earlier: Pick<TranscriptPage, 'entries' | 'older'> | null;
  later: Pick<TranscriptPage, 'entries' | 'tail'>;
}

/** The pages of an archive link: `earlier` before its message, `later` from it (from 1 with no message). */
export interface ArchiveContextPages {
  source: 'archive';
  link: ArchiveLink;
  earlier: HistoryArchivePage | null;
  later: HistoryArchivePage;
}

export type AgentContextPages = ChatContextPages | ArchiveContextPages;

/** A message that may be shown, or a message with no text (`null` text). */
interface Item {
  role: 'user' | 'assistant';
  at: string | null;
  texts: string[];
  cut: boolean;
  hit: boolean;
  /** At or after the link's place. */
  later: boolean;
  /** Archive message number, for `more_after`. */
  number: number | null;
}

type Row = { kept: Item } | { dropped: true };

const blank = (text: string) => text.trim() === '';
const time = (value: string | null) =>
  value !== null && value.length <= AGENT_HISTORY_LIMITS.timeChars ? value : null;

export function agentContextReply(
  pages: AgentContextPages,
  before: number,
  after: number,
): AgentHistoryContextResponse {
  return pages.source === 'chat'
    ? chatReply(pages, before, after)
    : archiveReply(pages, before, after);
}

function chatReply(
  pages: ChatContextPages,
  before: number,
  after: number,
): AgentHistoryContextResponse {
  const rows: Row[] = [];
  const add = (entries: readonly TranscriptEntry[], later: boolean) => {
    let group: { id: string; item: Item } | null = null;
    for (const entry of entries) {
      if (entry.kind !== 'message') continue;
      const texts = entry.parts.flatMap((part) =>
        part.type === 'text' && !blank(part.text) ? [part.text] : [],
      );
      if (entry.branch === true || texts.length === 0) {
        rows.push({ dropped: true });
        continue;
      }
      const cut = entry.parts.some((part) => part.type === 'text' && part.cut);
      const hit = entry.uuid !== null && entry.uuid === pages.link.message;
      // Records of one response join, across any record with no text between them.
      if (group !== null && entry.message_id === group.id && entry.role === group.item.role) {
        group.item.texts.push(...texts);
        group.item.cut ||= cut;
        group.item.hit ||= hit;
        continue;
      }
      const item: Item = {
        role: entry.role,
        at: time(entry.at),
        texts,
        cut,
        hit,
        later,
        number: null,
      };
      rows.push({ kept: item });
      group = entry.message_id === null ? null : { id: entry.message_id, item };
    }
    return group;
  };
  // The pages join where the link's cursor is: a response that spans it stays one message.
  const tail = add(pages.earlier?.entries ?? [], false);
  addAfter(rows, pages.later.entries, tail, pages.link.message, add);
  const { title, title_cut } = agentTitle(pages.title);
  return select(rows, before, after, {
    title,
    title_cut,
    source: 'chat',
    // No earlier page was read when `before` is 0: unsure, so true.
    earlierMore: pages.earlier === null || pages.earlier.older !== null,
    laterMore: () => pages.later.tail === null,
  });
}

/**
 * The later page's entries, continuing the earlier page's last group when the
 * first of them belongs to it, so it is one message, marked as at the link.
 */
function addAfter(
  rows: Row[],
  entries: readonly TranscriptEntry[],
  open: { id: string; item: Item } | null,
  message: string,
  add: (entries: readonly TranscriptEntry[], later: boolean) => unknown,
): void {
  if (open === null) {
    add(entries, true);
    return;
  }
  let index = 0;
  for (; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.kind !== 'message') break;
    if (entry.message_id !== open.id || entry.role !== open.item.role) break;
    const texts = entry.parts.flatMap((part) =>
      part.type === 'text' && !blank(part.text) ? [part.text] : [],
    );
    if (entry.branch === true || texts.length === 0) break;
    open.item.texts.push(...texts);
    open.item.cut ||= entry.parts.some((part) => part.type === 'text' && part.cut);
    open.item.hit ||= entry.uuid !== null && entry.uuid === message;
    open.item.later = true;
  }
  add(entries.slice(index), true);
}

function archiveReply(
  pages: ArchiveContextPages,
  before: number,
  after: number,
): AgentHistoryContextResponse {
  const n = pages.link.message;
  const rows: Row[] = [];
  const add = (page: HistoryArchivePage | null, later: boolean) => {
    for (const message of page?.messages ?? []) {
      const role =
        message.sender === 'human' ? 'user' : message.sender === 'assistant' ? 'assistant' : null;
      const prose = message.parts.filter((part) => part.type === 'prose' && !blank(part.text));
      if (role === null || prose.length === 0) {
        rows.push({ dropped: true });
        continue;
      }
      rows.push({
        kept: {
          role,
          at: time(message.time),
          texts: prose.map((part) => part.text),
          cut: message.rest !== null || prose.some((part) => part.shown < part.length),
          hit: n !== null && message.number === n,
          later: later && (n === null || message.number >= n),
          number: message.number,
        },
      });
    }
  };
  add(pages.earlier, false);
  add(pages.later, true);
  const first = pages.earlier ?? pages.later;
  const chat = pages.later.chat;
  const { title, title_cut } = agentTitle(chat.title, chat.title_cut);
  return select(rows, n === null ? 0 : before, after, {
    title,
    title_cut,
    source: 'archive',
    earlierMore: first.first !== null && first.first > 1,
    laterMore: (shown) => {
      const last = shown.at(-1)?.number ?? pages.later.last ?? 0;
      return last < pages.later.total;
    },
  });
}

function select(
  rows: Row[],
  before: number,
  after: number,
  context: {
    title: string | null;
    title_cut: boolean;
    source: 'chat' | 'archive';
    earlierMore: boolean;
    laterMore: (shown: Item[]) => boolean;
  },
): AgentHistoryContextResponse {
  const kept: { item: Item; row: number }[] = [];
  rows.forEach((row, index) => {
    if ('kept' in row) kept.push({ item: row.kept, row: index });
  });
  // The anchor: the first message at or after the link's place. With none, the
  // messages before it end the reply.
  let anchor = kept.findIndex(({ item }) => item.later);
  if (anchor === -1) anchor = kept.length;
  let start = Math.max(0, anchor - before);
  let end = Math.min(kept.length, anchor < kept.length ? anchor + 1 + after : anchor);
  let trimmedBefore = false;
  let trimmedAfter = false;
  let trimmed = false;
  const build = (): AgentHistoryContextResponse => {
    const shown = kept.slice(start, end);
    const leftOut =
      shown.length === 0
        ? 0
        : rows
            .slice(shown[0]!.row, shown[shown.length - 1]!.row + 1)
            .filter((row) => 'dropped' in row).length;
    const texts = fitTexts(shown.map(({ item }) => item.texts.join('\n\n')));
    const messages: AgentHistoryMessage[] = shown.map(({ item }, index) => ({
      role: item.role,
      at: item.at,
      text: texts[index]!.text,
      cut: item.cut || texts[index]!.cut,
      hit: item.hit,
    }));
    return {
      v: AGENT_HISTORY_VERSION,
      source: context.source,
      title: context.title,
      title_cut: context.title_cut,
      messages,
      more_before: context.earlierMore || start > 0 || trimmedBefore,
      more_after:
        context.laterMore(shown.map(({ item }) => item)) || end < kept.length || trimmedAfter,
      left_out: leftOut,
      trimmed,
    };
  };
  let body = build();
  // A guard only: with the text budget, valid pages never reach it.
  while (Buffer.byteLength(JSON.stringify(body)) > AGENT_HISTORY_LIMITS.replyBytes) {
    const lower = anchor - start;
    const upper = end - 1 - anchor;
    if (upper <= 0 && lower <= 0) break;
    if (upper >= lower) {
      end -= 1;
      trimmedAfter = true;
    } else {
      start += 1;
      trimmedBefore = true;
    }
    trimmed = true;
    body = build();
  }
  return body;
}

/** UTF-8 bytes of one UTF-16 unit (or a pair) as `JSON.stringify` writes it inside a string. */
function escapedUnitBytes(text: string, index: number): { bytes: number; units: number } {
  const code = text.charCodeAt(index);
  if (code === 0x22 || code === 0x5c) return { bytes: 2, units: 1 };
  if (code < 0x20) {
    const short = code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
    return { bytes: short ? 2 : 6, units: 1 };
  }
  if (code < 0x80) return { bytes: 1, units: 1 };
  if (code < 0x800) return { bytes: 2, units: 1 };
  if (code >= 0xd800 && code <= 0xdbff) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) return { bytes: 4, units: 2 };
    return { bytes: 6, units: 1 };
  }
  if (code >= 0xdc00 && code <= 0xdfff) return { bytes: 6, units: 1 };
  return { bytes: 3, units: 1 };
}

/** JSON-escaped UTF-8 bytes of `text`, without its quotes. */
export function escapedBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text)) - 2;
}

/** The head of `text` within `budget` escaped bytes, never inside a code point. */
function headWithin(text: string, budget: number): string {
  let used = 0;
  let index = 0;
  while (index < text.length) {
    const unit = escapedUnitBytes(text, index);
    if (used + unit.bytes > budget) break;
    used += unit.bytes;
    index += unit.units;
  }
  return text.slice(0, index);
}

/** Shares the text budget: an equal share of what remains, smallest first. */
function fitTexts(texts: string[]): { text: string; cut: boolean }[] {
  const out = texts.map((text) => ({ text, cut: false }));
  const order = texts
    .map((text, index) => ({ index, bytes: escapedBytes(text) }))
    .sort((a, b) => a.bytes - b.bytes);
  let remaining = AGENT_HISTORY_LIMITS.contextTextBytes;
  order.forEach(({ index, bytes }, position) => {
    const share = Math.floor(remaining / (order.length - position));
    if (bytes <= share) {
      remaining -= bytes;
      return;
    }
    const head = headWithin(texts[index]!, share);
    out[index] = { text: head, cut: true };
    remaining -= escapedBytes(head);
  });
  return out;
}
