import type { TerminalTabView } from '@puddle/shared';

/**
 * How a session tab should land once navigation reaches the layout that owns
 * it. `pin` says whether the gesture meant permanent or preview. `view` is
 * present only for a native switch: it carries the source tab's stored view
 * (undefined meaning the default), so a switch into another project's layout
 * still opens the conversation in the view the owner was reading (28.46).
 */
export interface PendingOpen {
  session: string;
  pin: boolean;
  view?: { stored: TerminalTabView | undefined };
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
