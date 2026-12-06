/**
 * Focus follows a deliberate switch between chat and terminal (chat-mode C7),
 * and nothing else: a pane whose view changes because a setting changed or
 * the daemon version settled must not take focus. The toggle, the hotkey and
 * the palette mark the pane here; the pane consumes the mark once its new
 * view has mounted.
 */
const pending = new Set<string>();

export function requestViewFocus(leafId: string): void {
  pending.add(leafId);
}

/** True once for a marked pane, then forgotten. */
export function takeViewFocus(leafId: string): boolean {
  return pending.delete(leafId);
}
