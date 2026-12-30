import { z } from 'zod';
import { ViewStateStore } from '../editor/tabs/view-state-store';
import type { ChatItem, ChatTurn } from './state/turns';
import type { ChatAnchor } from './scroll-anchor';

/**
 * The chat's saved reading position (chat-mode C15, roadmap 3.7): the cursor
 * of the line of the first item at the reading line, that item's id and its
 * offset from the reading line, or "at the newest message". A named view
 * store, so it joins desktop recovery and window handoff (`chat:<key>`) and,
 * in a browser, survives a reload in the same tab. Restoring reads the pages
 * before and after that cursor, so no wire shape is needed (3.1 choice 4).
 */

export const chatViewStates = new ViewStateStore<unknown>(500, 'chat', true);

const positionSchema = z.union([
  z.strictObject({
    format: z.literal(1),
    atBottom: z.literal(false),
    cursor: z.string().min(1).max(1024),
    item: z.string().min(1).max(256),
    offset: z.number().finite().min(-1_000_000).max(1_000_000),
  }),
  z.strictObject({
    format: z.literal(1),
    atBottom: z.literal(true),
    cursor: z.null(),
    item: z.null(),
    offset: z.literal(0),
  }),
]);

export type ChatViewPosition = z.infer<typeof positionSchema>;

const AT_BOTTOM: ChatViewPosition = Object.freeze({
  format: 1,
  atBottom: true,
  cursor: null,
  item: null,
  offset: 0,
}) as ChatViewPosition;

/** The saved position for `key`, or null when none was saved or it does not parse. */
export function readChatView(key: string): ChatViewPosition | null {
  const parsed = positionSchema.safeParse(chatViewStates.get(key));
  return parsed.success ? parsed.data : null;
}

export function saveChatView(key: string, position: ChatViewPosition): void {
  chatViewStates.set(key, position);
}

/** The cursor of the line an item starts on, or null for a placement event. */
function cursorOf(item: ChatItem): string | null {
  switch (item.kind) {
    case 'message':
    case 'command':
    case 'unknown':
      return item.entries[0]?.cursor ?? null;
    case 'activity': {
      const first = item.tools[0];
      return first?.call?.cursor ?? first?.result?.cursor ?? null;
    }
    case 'marker':
    case 'error':
    case 'notice':
    case 'recap':
    case 'oversized':
      return item.entry.cursor;
    case 'event':
      return null;
  }
}

/** Each item's line cursor by item id. Placement events have none. */
export function itemCursors(turns: readonly ChatTurn[]): Map<string, string> {
  const cursors = new Map<string, string>();
  for (const turn of turns)
    for (const item of turn.items) {
      const cursor = cursorOf(item);
      if (cursor !== null) cursors.set(item.id, cursor);
    }
  return cursors;
}

/**
 * The position to save: at the newest message, or the first anchor whose item
 * starts a line. Null when nothing can be saved (no anchor has a line).
 */
export function chatPositionOf({
  atBottom,
  anchors,
  cursors,
}: {
  atBottom: boolean;
  anchors: readonly ChatAnchor[];
  cursors: ReadonlyMap<string, string>;
}): ChatViewPosition | null {
  if (atBottom) return AT_BOTTOM;
  for (const anchor of anchors) {
    const cursor = cursors.get(anchor.id);
    if (cursor !== undefined)
      return { format: 1, atBottom: false, cursor, item: anchor.id, offset: anchor.top };
  }
  return null;
}
