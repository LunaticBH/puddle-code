import type { ChatItem, ChatTurn } from '../state/turns';
import type { ChatRevealLineKey } from './messages';

/** The ids of the transcript entries an item holds. */
function entryIds(item: ChatItem): string[] {
  switch (item.kind) {
    case 'message':
    case 'command':
    case 'unknown':
      return item.entries.map((entry) => entry.id);
    case 'activity':
      return item.tools.flatMap((tool) =>
        [tool.call?.id, tool.result?.id].filter((id): id is string => id !== undefined),
      );
    case 'marker':
    case 'error':
    case 'notice':
    case 'recap':
    case 'oversized':
      return [item.entry.id];
    case 'event':
      return item.folded ? [item.folded.id] : [];
  }
}

/** The item that holds a revealed entry, else null (memory and history M10a). */
export function revealedItem(turns: readonly ChatTurn[], entry: string): ChatItem | null {
  for (const turn of turns)
    for (const item of turn.items) if (entryIds(item).includes(entry)) return item;
  return null;
}

/** What a pane does with a `shown` reveal. It only applies the plan. */
export interface ChatShownPlan {
  /** The line to show, as a key, never text: `failed` when no item holds the entry. */
  line: Extract<ChatRevealLineKey, 'failed'> | null;
  scroll: boolean;
  highlight: boolean;
  announce: boolean;
  following: false;
  /** Latest is offered as the way back. */
  scrolledAway: true;
  /** The save hold is kept: the window is the one the store loaded around that message. */
  hold: true;
}

/**
 * `placed` is whether the pane put the item on screen. An item it could not
 * scroll to (a pane with no height at that moment) is planned as no item: the
 * pane never says the message is shown while it is not.
 */
export function shownPlan(item: ChatItem | null, placed = true): ChatShownPlan {
  const found = item !== null && placed;
  return {
    line: found ? null : 'failed',
    scroll: found,
    highlight: found,
    announce: found,
    following: false,
    scrolledAway: true,
    hold: true,
  };
}
