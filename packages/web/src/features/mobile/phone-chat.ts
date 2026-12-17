import type { LayoutNode, Session, TerminalTabView } from '@puddle/shared';
import { browserScope } from '../../lib/transport/browser-transport';
import { chatAgentSession, toggledTerminalView, type ChatAvailability } from '../chat/availability';
import { allLeaves } from '../workspace/layout/layout-tree';

/**
 * The chat in the local phone layout (chat-mode C20). The phone shows one
 * session at a time and has no tab of its own, so its Chat or Terminal choice
 * is kept per session in this browser tab's storage. Without a choice it
 * follows the session's desktop tab, so crossing the breakpoint keeps what
 * that tab showed, and then the client default.
 */

const sessionStore = () => sessionStorage;

export function phoneViewKey(session: string): string {
  return browserScope(`puddle.phone.view:${session}`);
}

export function loadPhoneView(
  key: string,
  storage: () => Storage = sessionStore,
): TerminalTabView | undefined {
  try {
    const value = storage().getItem(key);
    return value === 'chat' || value === 'terminal' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Undefined removes the choice, so the session follows its tab and the default again. */
export function storePhoneView(
  key: string,
  view: TerminalTabView | undefined,
  storage: () => Storage = sessionStore,
): void {
  try {
    if (view) storage().setItem(key, view);
    else storage().removeItem(key);
  } catch {
    /* The choice then lasts only as long as the page. */
  }
}

/**
 * The stored view of the session's desktop tab, the focused pane's first.
 * Undefined when no tab holds the session or its tab follows the default.
 */
export function phoneTabView(
  tree: LayoutNode,
  session: string,
  focusedLeaf: string,
): TerminalTabView | undefined {
  const leaves = allLeaves(tree);
  const ordered = [
    ...leaves.filter((leaf) => leaf.id === focusedLeaf),
    ...leaves.filter((leaf) => leaf.id !== focusedLeaf),
  ];
  for (const leaf of ordered)
    for (const tab of leaf.tabs)
      if (tab.type === 'terminal' && tab.session === session) return tab.view;
  return undefined;
}

/**
 * The phone choice to store for a chosen view: none when the session would
 * show that view anyway (its desktop tab's view, else the default), so a later
 * change of the default or the tab still applies. The switch and a chat reveal
 * (memory and history M10a) both store through it.
 */
export function storedPhoneView({
  view,
  tabView,
  defaultView,
}: {
  view: TerminalTabView;
  tabView: TerminalTabView | undefined;
  defaultView: TerminalTabView;
}): TerminalTabView | undefined {
  return view === (tabView ?? defaultView) ? undefined : view;
}

/** What the phone shows for a session: only the terminal where the chat is not offered. */
export function phoneTerminalView({
  availability,
  stored,
  tabView,
  defaultView,
}: {
  availability: ChatAvailability;
  stored: TerminalTabView | undefined;
  tabView: TerminalTabView | undefined;
  defaultView: TerminalTabView;
}): TerminalTabView {
  if (availability === 'unavailable') return 'terminal';
  return stored ?? tabView ?? defaultView;
}

/**
 * What the chat and terminal hotkey and palette command act on in the narrow
 * layout: the phone's own session, never a desktop tab hidden behind it. Null
 * where the chat is not offered, so the chord passes through to the terminal.
 */
export function phoneViewTarget({
  session,
  availability,
  view,
}: {
  session: string | null;
  availability: ChatAvailability;
  view: TerminalTabView;
}): { session: string; view: TerminalTabView; toggled: TerminalTabView } | null {
  if (session === null || availability === 'unavailable') return null;
  return { session, view, toggled: toggledTerminalView(view) };
}

/**
 * Whether the phone shows its own reconnecting line. Only a chat with a
 * composer says this itself, so a read-only (headless) chat keeps the line.
 */
export function phoneShowsReconnecting({
  connected,
  chat,
  availability,
}: {
  connected: boolean;
  chat: boolean;
  availability: ChatAvailability;
}): boolean {
  return !connected && !(chat && availability === 'interactive');
}

/**
 * The phone's session stays warm while the narrow layout shows its chat:
 * attached and unpaused in the parking area, its input encoder registered,
 * so the chat can send and the terminal is one tap away (`warm-terminals.ts`).
 */
export function phoneWarmSessions({
  narrow,
  session,
  view,
}: {
  narrow: boolean;
  session: string | null;
  view: TerminalTabView;
}): ReadonlySet<string> {
  return narrow && session !== null && view === 'chat' ? new Set([session]) : new Set();
}

/**
 * Whether the phone composer sends a whole message, as the chat does
 * (`sendTerminalMessage`): text with a line break goes only when Claude has
 * bracketed paste on, since without it each line would arrive as its own
 * message (C16b review). Shells and other agents keep plain input, because
 * they may never turn bracketed paste on.
 */
export function phoneComposerSendsMessages(
  session: Pick<Session, 'kind' | 'agent_type' | 'agent_mode'> | undefined,
): boolean {
  return chatAgentSession(session) && session?.agent_mode !== 'headless';
}
