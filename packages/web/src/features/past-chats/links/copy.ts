import { formatHistoryLink, type TranscriptEntry } from '@puddle/shared';
import type { ChatItem, ChatTurn } from '../../chat/state/turns';

/**
 * Copy link in the read-only conversation view (memory and history M10c).
 * Pure. Only a message the history index holds a row for is offered: a user or
 * assistant message with text that is not blank (the index's own rule,
 * `chatTexts` in the daemon's `history/index/text.ts`) and a record uuid the
 * link grammar accepts. Any other entry would resolve as `moved` by design.
 */

/** The conversation a link names. */
export interface CopyIds {
  profile: string;
  agent: string;
  ref: string;
}

type MessageEntry = Extract<TranscriptEntry, { kind: 'message' }>;

/** The entry's link, or null when the grammar refuses it. Never throws. */
export function copyableLink({
  entry,
  ...ids
}: CopyIds & { entry: TranscriptEntry }): string | null {
  if (entry.uuid === null) return null;
  try {
    return formatHistoryLink({ kind: 'chat', ...ids, message: entry.uuid });
  } catch {
    return null;
  }
}

function qualifying(entry: TranscriptEntry, ids: CopyIds): string | null {
  if (entry.kind !== 'message' || (entry.role !== 'user' && entry.role !== 'assistant'))
    return null;
  if (!entry.parts.some((part) => part.type === 'text' && part.text.trim() !== '')) return null;
  return copyableLink({ ...ids, entry });
}

/** An item's message entries, in their order. A folded continue message is one too. */
function messagesOf(item: ChatItem): readonly MessageEntry[] {
  if (item.kind === 'message') return item.entries;
  if (item.kind === 'event' && item.folded) return [item.folded];
  return [];
}

const itemsOf = (turns: readonly ChatTurn[]) => turns.flatMap((turn) => turn.items);

function firstIn(entries: readonly MessageEntry[], ids: CopyIds): string | null {
  for (const entry of entries) {
    const link = qualifying(entry, ids);
    if (link !== null) return link;
  }
  return null;
}

function lastIn(entries: readonly MessageEntry[], ids: CopyIds): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const link = qualifying(entries[index]!, ids);
    if (link !== null) return link;
  }
  return null;
}

/**
 * The link to copy for the reading item (`ChatReader`'s `readingItem()`): its
 * own messages first to last, then earlier items from the nearest, each from
 * its last entry, then later items from the nearest, each from its first.
 * A missing or null reading item starts at the first item. Null when none
 * qualifies.
 */
export function linkToCopy({
  turns,
  readingItem,
  ...ids
}: CopyIds & { turns: readonly ChatTurn[]; readingItem: string | null }): string | null {
  const items = itemsOf(turns);
  if (items.length === 0) return null;
  const found = readingItem === null ? -1 : items.findIndex((item) => item.id === readingItem);
  const at = found < 0 ? 0 : found;
  const own = firstIn(messagesOf(items[at]!), ids);
  if (own !== null) return own;
  for (let index = at - 1; index >= 0; index -= 1) {
    const link = lastIn(messagesOf(items[index]!), ids);
    if (link !== null) return link;
  }
  for (let index = at + 1; index < items.length; index += 1) {
    const link = firstIn(messagesOf(items[index]!), ids);
    if (link !== null) return link;
  }
  return null;
}

/** Whether any message in the window can be linked to. */
export function canCopy(turns: readonly ChatTurn[], ids: CopyIds): boolean {
  return itemsOf(turns).some((item) => firstIn(messagesOf(item), ids) !== null);
}
