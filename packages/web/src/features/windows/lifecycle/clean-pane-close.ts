import {
  desktopPaneCloseReview,
  type DesktopWorkspaceContent,
  type UiStateSnapshot,
} from '@puddle/shared';

interface ClosingOwner {
  loaded(): boolean;
  locked(): boolean;
  get(): UiStateSnapshot;
}

/**
 * Close a pane window whose Workspace is not mounted (it shows a renderer-only
 * route, memory and history M10b) when nothing in its working set needs
 * review, with the same test main applies after its checkpoint. False when
 * something does: the Workspace's review must run.
 */
export async function closeCleanPane(
  owner: ClosingOwner | null,
  capture: (snapshot: UiStateSnapshot) => Pick<DesktopWorkspaceContent, 'buffers' | 'views'>,
  complete: (() => Promise<void>) | undefined,
): Promise<boolean> {
  if (!owner?.loaded() || owner.locked()) throw new Error('This pane is not ready to close');
  const snapshot = owner.get();
  if (desktopPaneCloseReview({ snapshot, ...capture(snapshot) }).required) return false;
  if (!complete) throw new Error('This desktop shell cannot complete pane close review');
  await complete();
  return true;
}
