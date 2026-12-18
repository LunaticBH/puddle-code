import type { DesktopWindowIdentity } from '@puddle/shared';

export type BackTarget =
  { kind: 'history' } | { kind: 'project'; route: string } | { kind: 'home' };

/**
 * Where the conversation view's Back goes (memory and history M10b): the
 * earlier history entry when there is one, else a project or pane window's
 * own project, else the dashboard. `idx` is react-router's history index.
 */
export function backTarget({
  idx,
  identity,
}: {
  idx: unknown;
  identity: DesktopWindowIdentity | null | undefined;
}): BackTarget {
  if (typeof idx === 'number' && idx > 0) return { kind: 'history' };
  if (identity && identity.kind !== 'host')
    return { kind: 'project', route: `/project/${identity.projectId}` };
  return { kind: 'home' };
}
