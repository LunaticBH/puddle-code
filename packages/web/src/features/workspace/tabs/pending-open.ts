import type { TerminalTabView } from '@puddle/shared';

/**
 * How a session tab should land once navigation reaches the layout that owns
 * it. `pin` says whether the gesture meant permanent or preview. `view` is
 * present only for a native switch: it carries the source tab's stored view
 * (undefined meaning the default), so a switch into another project's layout
 * still opens the conversation in the view the owner was reading (fork 56).
 */
export interface PendingOpen {
  session: string;
  pin: boolean;
  view?: { stored: TerminalTabView | undefined };
}

/**
 * Decide what a navigation to `session` does with a pending intent. `use` is
 * the intent this navigation applies (or ignores when it names another
 * session), and `keep` is what stays pending. An intent for the session being
 * navigated to waits while that session is not in the list yet: a new chat
 * navigates before the refetched list contains it, and consuming the intent
 * then would open the tab later without its view. Any navigation to another
 * session drops it, so a stale intent cannot pin a later open.
 */
export function takePendingOpen(
  intent: PendingOpen | null,
  session: string,
  present: boolean,
): { use: PendingOpen | null; keep: PendingOpen | null } {
  if (intent && intent.session === session && !present) return { use: null, keep: intent };
  return { use: intent, keep: null };
}

/** The `ensureSession` options for navigating to `session`, given a pending intent. */
export function pendingOpenOptions(
  intent: PendingOpen | null,
  session: string,
): { preview: boolean; view?: TerminalTabView | undefined } {
  if (intent?.session !== session) return { preview: true };
  return intent.view
    ? { preview: !intent.pin, view: intent.view.stored }
    : { preview: !intent.pin };
}
