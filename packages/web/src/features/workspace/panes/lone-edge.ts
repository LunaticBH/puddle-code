import type { TabRef, TerminalTabView } from '@puddle/shared';

type TerminalRef = Extract<TabRef, { type: 'terminal' }>;

/**
 * Whether a pane shows its tab as the thin top edge, with no chip (SPEC §8).
 * Only a pane holding one tab does, and not when that tab is an agent tab
 * that offers the chat (K20). Its Chat and Terminal toggle is an essential
 * action (HUMANS.md), and the edge's hover tray only shows once the pointer
 * crosses the pane's top edge, over the chat's header or the terminal's
 * screen, so a click there reached those instead. Such a tab keeps its chip,
 * with the toggle visible in it, as in a pane with more tabs.
 */
export function showsLoneEdge(
  tabs: readonly TabRef[],
  viewOf: (ref: TerminalRef) => TerminalTabView | null,
): boolean {
  const tab = tabs[0];
  if (tabs.length !== 1 || tab === undefined) return false;
  return tab.type !== 'terminal' || viewOf(tab) === null;
}
