import { desktopTabKey, type DesktopPaneFocus, type UiStateSnapshot } from '@puddle/shared';
import { allLeaves, focusTab, tabRefKey } from '../../workspace/layout/layout-tree';

interface ActivationOwner {
  get(): UiStateSnapshot;
  update(patch: Partial<UiStateSnapshot>): void;
}

/**
 * Make one tab of this window's loaded working set active (`activate-tab`, a
 * notification click). A project or pane window showing a renderer-only route
 * passes the project route it returns to (memory and history M10b), else null.
 */
export function activateWindowTab(
  owner: ActivationOwner,
  ref: DesktopPaneFocus['ref'],
  returnRoute: string | null,
  navigate: (route: string) => void,
): void {
  const tree = owner.get().layout_tree;
  const key = desktopTabKey(ref);
  const leaf =
    tree && allLeaves(tree).find((leaf) => leaf.tabs.some((tab) => desktopTabKey(tab) === key));
  const tab = leaf?.tabs.find((tab) => desktopTabKey(tab) === key);
  if (!tree || !leaf || !tab) throw new Error('The tab is no longer in this window');
  // The update refuses a frozen working set, so it runs before the route
  // changes: a refused command leaves the window where it was. Both happen in
  // one synchronous run, so React renders them together and the Workspace
  // mounts with the tab already active.
  owner.update({ layout_tree: focusTab(tree, leaf.id, tabRefKey(tab)) });
  if (returnRoute !== null) navigate(returnRoute);
}
