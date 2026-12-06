import type { LayoutNode, TabRef, TerminalTabView } from '@puddle/shared';
import { allLeaves, tabRefKey } from './layout/layout-tree';

type TerminalRef = Extract<TabRef, { type: 'terminal' }>;

/**
 * Sessions whose terminal stays warm (chat-mode C6): the chat tab each pane
 * shows. The real TUI keeps running behind the chat, so its terminal stays
 * attached in the hidden parking area with its input encoder registered,
 * one click from the chat. Background tabs and other projects' parked
 * terminals still pause. `viewOf` decides what a tab shows, including what an
 * absent `view` means.
 */
export function warmTerminalSessions(
  tree: LayoutNode,
  viewOf: (ref: TerminalRef) => TerminalTabView,
): ReadonlySet<string> {
  const warm = new Set<string>();
  for (const leaf of allLeaves(tree)) {
    const active = leaf.tabs.find((tab) => tabRefKey(tab) === leaf.activeKey);
    if (active?.type === 'terminal' && viewOf(active) === 'chat') warm.add(active.session);
  }
  return warm;
}

/** A kept-alive terminal pauses only when no pane shows it and it is not warm. */
export function keepAlivePaused({ adopted, warm }: { adopted: boolean; warm: boolean }): boolean {
  return !adopted && !warm;
}
