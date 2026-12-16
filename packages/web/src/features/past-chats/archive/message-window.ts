import type { HistoryArchiveMessage, HistoryArchivePage } from '@puddle/shared';

/**
 * The most messages the viewer keeps in the page at once. Paging further
 * drops whole pages from the far end, so a chat of 5,000 messages never puts
 * 5,000 messages in the DOM. A dropped page comes back by paging towards it.
 */
export const VIEWER_MESSAGES_KEPT = 600;

export type PageReply = Pick<HistoryArchivePage, 'total' | 'first' | 'last' | 'messages'>;

interface MessagePage {
  messages: HistoryArchiveMessage[];
}

export interface MessageWindow {
  pages: MessagePage[];
  /** Messages in the chat, from the last reply. */
  total: number;
}

export function emptyWindow(): MessageWindow {
  return { pages: [], total: 0 };
}

export function messagesIn(window: MessageWindow): HistoryArchiveMessage[] {
  return window.pages.flatMap((page) => page.messages);
}

const count = (pages: MessagePage[]) => pages.reduce((sum, page) => sum + page.messages.length, 0);

function firstNumber(window: MessageWindow): number | null {
  return window.pages[0]?.messages[0]?.number ?? null;
}

function lastNumber(window: MessageWindow): number | null {
  return window.pages.at(-1)?.messages.at(-1)?.number ?? null;
}

/**
 * Adds a page after or before what the window holds, never holding a message
 * twice, then drops whole pages from the other end past the bound.
 */
export function withPage(
  window: MessageWindow,
  reply: PageReply,
  side: 'after' | 'before',
): MessageWindow {
  const first = firstNumber(window);
  const last = lastNumber(window);
  const messages = reply.messages.filter((entry) =>
    side === 'after'
      ? last === null || entry.number > last
      : first === null || entry.number < first,
  );
  if (messages.length === 0) return { ...window, total: reply.total };
  const pages =
    side === 'after' ? [...window.pages, { messages }] : [{ messages }, ...window.pages];
  while (pages.length > 1 && count(pages) > VIEWER_MESSAGES_KEPT) {
    if (side === 'after') pages.shift();
    else pages.pop();
  }
  return { pages, total: reply.total };
}

/**
 * The query of the chat's last page when a page asked from a message past
 * the end came back empty although the chat has messages: a stale reference,
 * after a re-import made the chat shorter. Null otherwise.
 */
export function pastEnd(reply: PageReply): { before: number } | null {
  return reply.messages.length === 0 && reply.total > 0 ? { before: reply.total + 1 } : null;
}

/** The query of the page after the window, or null at the chat's end. */
export function nextQuery(window: MessageWindow): { from: number } | null {
  const last = lastNumber(window);
  return last !== null && last < window.total ? { from: last + 1 } : null;
}

/** The query of the page before the window, or null at message 1. */
export function previousQuery(window: MessageWindow): { before: number } | null {
  const first = firstNumber(window);
  return first !== null && first > 1 ? { before: first } : null;
}

/**
 * Adds the parts a `?from=<number>&part=<rest.part>` page returned to that
 * message, which keeps its place. Only parts from the asked index on are
 * taken, so an answer that repeats one is not shown twice.
 */
export function withRest(window: MessageWindow, number: number, reply: PageReply): MessageWindow {
  const more = reply.messages.find((entry) => entry.number === number);
  if (!more) return window;
  const pages = window.pages.map((page) => ({
    messages: page.messages.map((entry) => {
      if (entry.number !== number || entry.rest === null) return entry;
      const expected = entry.rest.part;
      const skip = Math.max(0, expected - more.first_part);
      return { ...entry, parts: [...entry.parts, ...more.parts.slice(skip)], rest: more.rest };
    }),
  }));
  return { pages, total: reply.total };
}
